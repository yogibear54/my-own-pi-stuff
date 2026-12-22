/**
 * FitInspector — Option 3 overlay TUI.
 *
 * Tabs: Plan / Gaps / Backlog. Detail pane wraps + scrolls + zooms, Request view
 * shows the full request, and `p` peeks behind the overlay.
 */

import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import {
	Markdown,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { TUI } from "@earendil-works/pi-tui";
import type { OverlayHandle, OverlayOptions } from "@earendil-works/pi-tui";
import type { CatalogItem } from "../../../utils/capability/catalog.ts";
import type { FitGap, FitItem, FitPlan } from "../../../utils/capability/planner.ts";
import { summarizeRequirement } from "../../../utils/capability/planner.ts";
import {
	listBacklog,
	nextBacklogStatus,
	promoteBacklogItem,
	updateBacklogStatus,
	type BacklogItem,
	type BacklogOptions,
} from "../../../utils/capability/backlog.ts";
import type {
	ResearchOutcome,
	ResearchStage,
} from "../../../utils/capability/research.ts";
import {
	clampScroll,
	pageStep,
	scrollMetrics,
	scrollStatusText,
	scrollWindow,
	thumbRow,
} from "./detail-pane.ts";

export type Tab = "plan" | "gaps" | "backlog";
export type Layout = "split" | "wide" | "detail";
export type Focus = "list" | "detail" | "request";

type Tone = "info" | "success" | "warning" | "error";

interface GapState {
	status: "idle" | "researching" | "ready" | "error";
	stages: string[];
	message?: string;
	error?: string;
	itemId?: string;
}

export interface FitInspectorOptions {
	tui: TUI;
	theme: Theme;
	request: string;
	source: FitPlan["source"];
	catalog: CatalogItem[];
	done: (result: FitPlan | undefined) => void;
	loadPlan: (signal: AbortSignal) => Promise<FitPlan>;
	runGapResearch?: (
		gap: FitGap,
		opts: { signal: AbortSignal; onStage: (stage: ResearchStage) => void },
	) => Promise<ResearchOutcome>;
	onPeekChange?: (hidden: boolean) => void;
	backlogOptions?: BacklogOptions;
}

const MIN_COLS = 60;
const MIN_ROWS = 16;

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function padTo(text: string, width: number): string {
	const w = width;
	const clipped = truncateToWidth(text, w);
	const vis = visibleWidth(clipped);
	return vis >= w ? clipped : clipped + " ".repeat(w - vis);
}

function wrapPlain(text: string, width: number): string[] {
	const out: string[] = [];
	const w = Math.max(4, width);
	for (const raw of text.split(/\r?\n/)) {
		if (!raw.trim()) {
			out.push("");
			continue;
		}
		const wrapped = wrapTextWithAnsi(raw, w);
		if (wrapped.length) out.push(...wrapped);
		else out.push("");
	}
	return out;
}

function fitItemLabel(item: FitItem): string {
	return item.kind === "skill"
		? `skills/${item.name}`
		: `extensions/${item.name}`;
}

function isEnter(data: string): boolean {
	return matchesKey(data, "enter") || matchesKey(data, "return");
}

function clampCursor(cursor: number, total: number): number {
	if (total <= 0) return 0;
	return Math.max(0, Math.min(cursor, total - 1));
}

export class FitInspector {
	private tui: TUI;
	private theme: Theme;
	private request: string;
	private source: FitPlan["source"];
	private catalog: CatalogItem[];
	private done: (result: FitPlan | undefined) => void;
	private loadPlan: (signal: AbortSignal) => Promise<FitPlan>;
	private runGapResearch?: FitInspectorOptions["runGapResearch"];
	private onPeekChange?: (hidden: boolean) => void;
	private backlogOptions?: BacklogOptions;

	private phase: "loading" | "review" | "error" = "loading";
	private errorMessage = "";
	private plan?: FitPlan;
	private abort = new AbortController();

	private tab: Tab = "plan";
	private layout: Layout = "split";
	private focus: Focus = "list";
	private planCursor = 0;
	private gapCursor = 0;
	private backlogCursor = 0;
	private applyArmed = false;
	private showHelp = false;
	private showRequest = false;
	private requestReturn: { tab: Tab; layout: Layout; focus: Focus } | undefined;
	private requestScroll = 0;

	private backlogItems: BacklogItem[] = [];
	private gapStates = new Map<string, GapState>();
	private gapControllers = new Map<string, AbortController>();
	private detailScrollByRow = new Map<string, number>();
	private lastDetailView = { visibleRows: 10, totalLines: 0 };

	private peeking = false;
	private peekTimer: ReturnType<typeof setTimeout> | undefined;
	private overlayHandle?: OverlayHandle;

	private toast: { text: string; tone: Tone } | undefined;
	private stateVersion = 0;
	private cache: { key: string; lines: string[] } | undefined;

	constructor(options: FitInspectorOptions) {
		this.tui = options.tui;
		this.theme = options.theme;
		this.request = options.request;
		this.source = options.source;
		this.catalog = options.catalog;
		this.done = options.done;
		this.loadPlan = options.loadPlan;
		this.runGapResearch = options.runGapResearch;
		this.onPeekChange = options.onPeekChange;
		this.backlogOptions = options.backlogOptions;
		this.refreshBacklog();
		void this.load();
	}

	private async load(): Promise<void> {
		try {
			const plan = await this.loadPlan(this.abort.signal);
			if (this.abort.signal.aborted) return;
			this.plan = plan;
			this.phase = "review";
			this.initGapStates();
			if (plan.mode !== "model" && plan.modelError) {
				this.setToast(`Keyword fallback: ${plan.modelError}`, "warning");
			}
			this.bump();
		} catch (err) {
			if (this.abort.signal.aborted) return;
			this.phase = "error";
			this.errorMessage = err instanceof Error ? err.message : String(err);
			this.bump();
		}
	}

	private initGapStates(): void {
		if (!this.plan) return;
		for (const gap of this.plan.gaps) {
			if (this.gapStates.get(gap.id)?.status === "researching") continue;
			const slug = gap.id.replace(/^gap-/, "");
			const existing = this.backlogItems.find(
				(b) =>
					b.id === slug ||
					b.slug === slug ||
					b.title.toLowerCase() === gap.requirement.toLowerCase(),
			);
			if (existing && ["ready", "building", "shipped"].includes(existing.status)) {
				this.gapStates.set(gap.id, {
					status: "ready",
					stages: [],
					itemId: existing.id,
					message: `Saved to ${existing.path}`,
				});
			} else if (!this.gapStates.has(gap.id)) {
				this.gapStates.set(gap.id, { status: "idle", stages: [] });
			}
		}
	}

	setOverlayHandle(handle: OverlayHandle): void {
		this.overlayHandle = handle;
	}

	/** Bounds for the overlay; read by the overlayOptions function. */
	overlayOptions(): OverlayOptions {
		const cols = this.tui.terminal.columns;
		const rows = this.tui.terminal.rows;
		const wide =
			this.showRequest || this.layout === "wide" || this.layout === "detail";
		const width = wide
			? Math.max(40, Math.min(120, cols - 2))
			: Math.max(40, Math.min(100, cols - 4));
		const maxHeight = wide
			? Math.max(12, rows - 2)
			: Math.max(12, rows - 4);
		return { anchor: "center", width, maxHeight, margin: 1 };
	}

	invalidate(): void {
		this.cache = undefined;
	}

	private bump(): void {
		this.stateVersion++;
		this.cache = undefined;
		this.tui.requestRender();
	}

	private setToast(text: string, tone: Tone = "info"): void {
		this.toast = { text, tone };
	}

	private refreshBacklog(): void {
		try {
			this.backlogItems = listBacklog(this.backlogOptions);
		} catch {
			this.backlogItems = [];
		}
		this.backlogCursor = clampCursor(this.backlogCursor, this.backlogItems.length);
	}

	private stopPeekTimer(): void {
		if (this.peekTimer) {
			clearTimeout(this.peekTimer);
			this.peekTimer = undefined;
		}
	}

	private restorePeek(): void {
		if (!this.peeking) return;
		this.peeking = false;
		this.stopPeekTimer();
		this.overlayHandle?.setHidden(false);
		this.overlayHandle?.focus();
		this.onPeekChange?.(false);
	}

	// ── State accessors ───────────────────────────────────────────────────

	private planGroups(): {
		enables: FitItem[];
		disables: FitItem[];
		keeps: FitItem[];
		gaps: FitGap[];
	} {
		const plan = this.plan;
		if (!plan) return { enables: [], disables: [], keeps: [], gaps: [] };
		return {
			enables: plan.items.filter((i) => i.action === "enable"),
			disables: plan.items.filter((i) => i.action === "disable"),
			keeps: plan.items.filter((i) => i.action === "keep"),
			gaps: plan.gaps,
		};
	}

	private planSelectables(): Array<
		{ type: "item"; item: FitItem } | { type: "gap"; gap: FitGap }
	> {
		const g = this.planGroups();
		return [
			...g.enables.map((item) => ({ type: "item" as const, item })),
			...g.disables.map((item) => ({ type: "item" as const, item })),
			...g.gaps.map((gap) => ({ type: "gap" as const, gap })),
		];
	}

	private focusedGap(): FitGap | undefined {
		if (!this.plan) return undefined;
		const gap = this.plan.gaps[clampCursor(this.gapCursor, this.plan.gaps.length)];
		return gap;
	}

	private focusedBacklog(): BacklogItem | undefined {
		return this.backlogItems[clampCursor(this.backlogCursor, this.backlogItems.length)];
	}

	private focusedPlanRow():
		| { type: "item"; item: FitItem }
		| { type: "gap"; gap: FitGap }
		| undefined {
		const all = this.planSelectables();
		if (all.length === 0) return undefined;
		return all[clampCursor(this.planCursor, all.length)];
	}

	private currentDetailKey(): string {
		if (this.tab === "plan") {
			const row = this.focusedPlanRow();
			if (!row) return "plan:none";
			return row.type === "item" ? `plan:item:${row.item.id}` : `plan:gap:${row.gap.id}`;
		}
		if (this.tab === "gaps") {
			const gap = this.focusedGap();
			return gap ? `gaps:${gap.id}` : "gaps:none";
		}
		const item = this.focusedBacklog();
		return item ? `backlog:${item.id || item.path}` : "backlog:none";
	}

	private selectedSummary(): { on: number; off: number; gaps: number } {
		const g = this.planGroups();
		return {
			on: g.enables.filter((i) => i.selected).length,
			off: g.disables.filter((i) => i.selected).length,
			gaps: g.gaps.filter((x) => x.investigate).length,
		};
	}

	private hasChanges(): boolean {
		const s = this.selectedSummary();
		return s.on + s.off + s.gaps > 0;
	}

	// ── Actions ───────────────────────────────────────────────────────────

	private switchTab(tab: Tab): void {
		if (this.tab === tab) return;
		this.tab = tab;
		this.focus = "list";
		if (this.layout === "detail") this.layout = "split";
		this.applyArmed = false;
		this.toast = undefined;
		if (tab === "backlog") this.refreshBacklog();
		if (tab === "gaps") this.initGapStates();
		this.bump();
	}

	private openRequestView(): void {
		this.requestReturn = { tab: this.tab, layout: this.layout, focus: this.focus };
		this.showRequest = true;
		this.focus = "request";
		this.requestScroll = 0;
		this.toast = undefined;
		this.bump();
	}

	private closeRequestView(): void {
		this.showRequest = false;
		if (this.requestReturn) {
			this.tab = this.requestReturn.tab;
			this.layout = this.requestReturn.layout;
			this.focus = this.requestReturn.focus;
		} else {
			this.focus = "list";
		}
		this.requestReturn = undefined;
		this.bump();
	}

	private cycleLayout(): void {
		const narrow = this.tui.terminal.columns < 72;
		if (narrow) {
			if (this.layout === "detail") {
				this.layout = "split";
				this.focus = "list";
			} else {
				this.layout = "detail";
				this.focus = "detail";
			}
			this.bump();
			return;
		}
		const order: Layout[] = ["split", "wide", "detail"];
		const next = order[(order.indexOf(this.layout) + 1) % order.length];
		this.layout = next;
		if (next === "detail") this.focus = "detail";
		else if (this.focus === "detail") this.focus = "list";
		this.bump();
	}

	private startPeek(): void {
		if (!this.overlayHandle) {
			this.setToast("Peek is unavailable here", "warning");
			this.bump();
			return;
		}
		this.peeking = true;
		this.overlayHandle.setHidden(true);
		this.onPeekChange?.(true);
		this.stopPeekTimer();
		// A hidden overlay does not receive input (keys go to the editor), so
		// peek is view-only and auto-restores after a short delay.
		this.peekTimer = setTimeout(() => {
			this.peekTimer = undefined;
			if (this.peeking) {
				this.restorePeek();
				this.bump();
			}
		}, 6000);
		this.bump();
	}

	private focusDetail(): void {
		if (this.tui.terminal.columns < 72) {
			this.layout = "detail";
			this.focus = "detail";
		} else if (this.layout === "detail") {
			this.focus = "detail";
		} else {
			this.focus = "detail";
		}
		this.toast = undefined;
		this.bump();
	}

	private backToDetailList(): void {
		if (this.layout === "detail") {
			this.layout = "split";
		}
		this.focus = "list";
		this.bump();
	}

	private moveListCursor(delta: number): void {
		if (!this.plan && this.tab === "plan") return;
		if (this.tab === "plan") {
			const total = this.planSelectables().length;
			this.planCursor = clampCursor(this.planCursor + delta, total);
		} else if (this.tab === "gaps") {
			const total = this.plan?.gaps.length ?? 0;
			this.gapCursor = clampCursor(this.gapCursor + delta, total);
		} else {
			this.backlogCursor = clampCursor(
				this.backlogCursor + delta,
				this.backlogItems.length,
			);
		}
		this.applyArmed = false;
		this.toast = undefined;
		this.bump();
	}

	private scrollDetailBy(delta: number): void {
		const key = this.currentDetailKey();
		const cur = this.detailScrollByRow.get(key) ?? 0;
		const next = clampScroll(
			cur + delta,
			this.lastDetailView.totalLines,
			this.lastDetailView.visibleRows,
		);
		this.detailScrollByRow.set(key, next);
		this.bump();
	}

	private scrollDetailTo(edge: "top" | "bottom"): void {
		const key = this.currentDetailKey();
		const { totalLines, visibleRows } = this.lastDetailView;
		const next =
			edge === "top"
				? 0
				: clampScroll(totalLines, totalLines, visibleRows);
		this.detailScrollByRow.set(key, next);
		this.bump();
	}

	private scrollRequestBy(delta: number): void {
		const { totalLines, visibleRows } = this.lastDetailView;
		this.requestScroll = clampScroll(
			this.requestScroll + delta,
			totalLines,
			visibleRows,
		);
		this.bump();
	}

	private scrollRequestTo(edge: "top" | "bottom"): void {
		const { totalLines, visibleRows } = this.lastDetailView;
		this.requestScroll =
			edge === "top" ? 0 : clampScroll(totalLines, totalLines, visibleRows);
		this.bump();
	}

	private togglePlanFocused(): void {
		if (this.tab !== "plan") return;
		const row = this.focusedPlanRow();
		if (!row) return;
		if (row.type === "item") {
			row.item.selected = !row.item.selected;
		} else {
			row.gap.investigate = !row.gap.investigate;
		}
		this.applyArmed = false;
		this.toast = undefined;
		this.bump();
	}

	private handleApplyKey(): void {
		if (this.tab !== "plan") return;
		if (!this.hasChanges()) {
			this.setToast("Nothing selected to apply", "warning");
			this.bump();
			return;
		}
		if (!this.applyArmed) {
			this.applyArmed = true;
			this.toast = undefined;
			this.bump();
			return;
		}
		const plan = this.plan;
		if (!plan) return;
		this.done(plan);
	}

	private startResearch(gap: FitGap, rerun = false): void {
		if (!this.runGapResearch) {
			this.setToast("Research is not configured", "warning");
			this.bump();
			return;
		}
		const existing = this.gapStates.get(gap.id);
		if (existing?.status === "researching") {
			if (rerun) {
				this.gapControllers.get(gap.id)?.abort();
				this.gapControllers.delete(gap.id);
			} else {
				this.cancelResearch(gap.id);
				return;
			}
		}
		const controller = new AbortController();
		this.gapControllers.set(gap.id, controller);
		const state: GapState = { status: "researching", stages: [] };
		this.gapStates.set(gap.id, state);
		this.toast = undefined;
		this.bump();

		this.runGapResearch(gap, {
			signal: controller.signal,
			onStage: (stage) => {
				if (controller.signal.aborted) return;
				if (!state.stages.includes(stage.message)) state.stages.push(stage.message);
				this.bump();
			},
		})
			.then((outcome) => {
				if (controller.signal.aborted || outcome.cancelled) {
					if (this.gapStates.get(gap.id)?.status === "researching") {
						this.gapStates.set(gap.id, { status: "idle", stages: [] });
					}
					this.bump();
					return;
				}
				if (outcome.error) {
					this.gapStates.set(gap.id, {
						status: "error",
						stages: state.stages,
						error: outcome.error,
					});
					this.setToast(`Research failed: ${outcome.error}`, "error");
					this.bump();
					return;
				}
				const warning = outcome.warning
					? ` — ${outcome.warning} (search-results draft)`
					: "";
				this.gapStates.set(gap.id, {
					status: "ready",
					stages: state.stages,
					itemId: outcome.item?.id,
					message:
						(outcome.item ? `Saved to ${outcome.item.path}` : "Proposal saved") +
						warning,
				});
				this.refreshBacklog();
				this.setToast(
					outcome.warning ? "Draft saved with warnings" : "Proposal saved to backlog",
					outcome.warning ? "warning" : "success",
				);
				this.bump();
			})
			.catch((err) => {
				if (controller.signal.aborted) return;
				this.gapStates.set(gap.id, {
					status: "error",
					stages: state.stages,
					error: err instanceof Error ? err.message : String(err),
				});
				this.bump();
			})
			.finally(() => {
				this.gapControllers.delete(gap.id);
			});
	}

	private cancelResearch(gapId: string): void {
		const controller = this.gapControllers.get(gapId);
		if (controller) {
			controller.abort();
			this.gapControllers.delete(gapId);
		}
		this.gapStates.set(gapId, { status: "idle", stages: [] });
		this.setToast("Research cancelled", "info");
		this.bump();
	}

	private cycleBacklogStatus(): void {
		const item = this.focusedBacklog();
		if (!item) return;
		if (item.error) {
			this.setToast("Cannot update a malformed backlog item", "warning");
			this.bump();
			return;
		}
		const next = nextBacklogStatus(item.status);
		try {
			const updated = updateBacklogStatus(item.id || item.slug, next, this.backlogOptions);
			if (!updated) {
				this.setToast("Backlog item not found", "warning");
			} else {
				this.setToast(`Status → ${next}`, "success");
			}
		} catch (err) {
			this.setToast(
				`Status update failed: ${err instanceof Error ? err.message : String(err)}`,
				"error",
			);
		}
		this.refreshBacklog();
		this.bump();
	}

	private promoteFocusedBacklog(): void {
		const item = this.focusedBacklog();
		if (!item) return;
		if (item.error) {
			this.setToast("Cannot promote a malformed backlog item", "warning");
			this.bump();
			return;
		}
		const res = promoteBacklogItem(item.id || item.slug, this.backlogOptions);
		if (res.ok) {
			this.setToast(
				`Scaffolded ${res.path ? res.path.replace(/^.*building\//, "building/") : "draft"}`,
				"success",
			);
		} else {
			this.setToast(res.reason ?? "Promote failed", "warning");
		}
		this.bump();
	}

	// ── Input ─────────────────────────────────────────────────────────────

	handleInput(data: string): void {
		if (this.peeking) {
			// Defensive: if the host does route input while hidden, restore and
			// swallow the key. In practice peek is view-only + timed.
			this.restorePeek();
			this.bump();
			return;
		}

		if (this.phase === "loading") {
			if (matchesKey(data, "escape") || matchesKey(data, "esc")) {
				this.abort.abort();
				this.done(undefined);
			}
			return;
		}

		if (this.phase === "error") {
			if (
				matchesKey(data, "escape") ||
				matchesKey(data, "esc") ||
				isEnter(data)
			) {
				this.done(undefined);
			}
			return;
		}

		if (this.showHelp) {
			this.showHelp = false;
			this.bump();
			return;
		}

		if (this.showRequest) {
			this.handleRequestInput(data);
			return;
		}

		// Global keys
		if (matchesKey(data, "?")) {
			this.showHelp = true;
			this.bump();
			return;
		}
		if (matchesKey(data, "v")) {
			this.openRequestView();
			return;
		}
		if (matchesKey(data, "p")) {
			this.startPeek();
			return;
		}
		if (matchesKey(data, "z")) {
			this.cycleLayout();
			return;
		}
		if (matchesKey(data, "tab")) {
			const order: Tab[] = ["plan", "gaps", "backlog"];
			this.switchTab(order[(order.indexOf(this.tab) + 1) % order.length]);
			return;
		}
		if (matchesKey(data, "shift+tab")) {
			const order: Tab[] = ["plan", "gaps", "backlog"];
			this.switchTab(order[(order.indexOf(this.tab) + 2) % order.length]);
			return;
		}
		if (matchesKey(data, "1")) return this.switchTab("plan");
		if (matchesKey(data, "2")) return this.switchTab("gaps");
		if (matchesKey(data, "3")) return this.switchTab("backlog");

		if (matchesKey(data, "escape") || matchesKey(data, "esc")) {
			this.handleEscape();
			return;
		}

		if (this.focus === "detail") {
			this.handleDetailInput(data);
			return;
		}

		// Focus === list
		if (matchesKey(data, "up") || matchesKey(data, "k")) {
			this.moveListCursor(-1);
			return;
		}
		if (matchesKey(data, "down") || matchesKey(data, "j")) {
			this.moveListCursor(1);
			return;
		}
		if (matchesKey(data, "pageUp")) {
			this.moveListCursor(-5);
			return;
		}
		if (matchesKey(data, "pageDown")) {
			this.moveListCursor(5);
			return;
		}
		if (matchesKey(data, "home") || matchesKey(data, "g")) {
			this.moveListCursor(-9999);
			return;
		}
		if (matchesKey(data, "end") || data === "G") {
			this.moveListCursor(9999);
			return;
		}
		if (
			matchesKey(data, "right") ||
			matchesKey(data, "l") ||
			isEnter(data)
		) {
			this.focusDetail();
			return;
		}

		if (this.tab === "plan") {
			if (matchesKey(data, "space")) {
				this.togglePlanFocused();
				return;
			}
			if (matchesKey(data, "i")) {
				const row = this.focusedPlanRow();
				if (row?.type === "gap") {
					row.gap.investigate = !row.gap.investigate;
					this.applyArmed = false;
					this.bump();
				}
				return;
			}
			if (matchesKey(data, "r")) {
				const row = this.focusedPlanRow();
				if (row?.type === "gap") {
					const gap = row.gap;
					const idx = this.plan?.gaps.findIndex((g) => g.id === gap.id) ?? -1;
					this.gapCursor = Math.max(0, idx);
					this.switchTab("gaps");
					this.startResearch(gap, false);
				}
				return;
			}
			if (matchesKey(data, "d")) {
				const disables = this.planGroups().disables;
				if (disables.length) {
					const selectAll = !disables.every((i) => i.selected);
					for (const i of disables) i.selected = selectAll;
					this.applyArmed = false;
					this.setToast(
						selectAll
							? `Selected all ${disables.length} disable recommendation(s)`
							: "Cleared all disable recommendations",
						"info",
					);
					this.bump();
				}
				return;
			}
			if (matchesKey(data, "a")) {
				this.handleApplyKey();
				return;
			}
		} else if (this.tab === "gaps") {
			const gap = this.focusedGap();
			if (!gap) return;
			if (matchesKey(data, "i")) {
				this.startResearch(gap, false);
				return;
			}
			if (matchesKey(data, "r")) {
				this.startResearch(gap, true);
				return;
			}
		} else if (this.tab === "backlog") {
			if (matchesKey(data, "s")) {
				this.cycleBacklogStatus();
				return;
			}
			if (matchesKey(data, "m")) {
				this.promoteFocusedBacklog();
				return;
			}
		}
	}

	private handleDetailInput(data: string): void {
		if (matchesKey(data, "up") || matchesKey(data, "k")) {
			this.scrollDetailBy(-1);
			return;
		}
		if (matchesKey(data, "down") || matchesKey(data, "j")) {
			this.scrollDetailBy(1);
			return;
		}
		if (matchesKey(data, "space")) {
			this.scrollDetailBy(pageStep(this.lastDetailView.visibleRows));
			return;
		}
		if (matchesKey(data, "b")) {
			this.scrollDetailBy(-pageStep(this.lastDetailView.visibleRows));
			return;
		}
		if (matchesKey(data, "g")) {
			this.scrollDetailTo("top");
			return;
		}
		if (data === "G") {
			this.scrollDetailTo("bottom");
			return;
		}
		if (
			matchesKey(data, "left") ||
			matchesKey(data, "h")
		) {
			this.backToDetailList();
			return;
		}
		// Tab-specific actions remain available while reading the detail pane.
		if (this.tab === "gaps") {
			const gap = this.focusedGap();
			if (gap && matchesKey(data, "i")) {
				this.startResearch(gap, false);
				return;
			}
			if (gap && matchesKey(data, "r")) {
				this.startResearch(gap, true);
				return;
			}
		} else if (this.tab === "backlog") {
			if (matchesKey(data, "s")) {
				this.cycleBacklogStatus();
				return;
			}
			if (matchesKey(data, "m")) {
				this.promoteFocusedBacklog();
				return;
			}
		}

		// Let global-ish keys still work while detail is focused.
		if (matchesKey(data, "?")) {
			this.showHelp = true;
			this.bump();
		} else if (matchesKey(data, "v")) {
			this.openRequestView();
		} else if (matchesKey(data, "p")) {
			this.startPeek();
		} else if (matchesKey(data, "z")) {
			this.cycleLayout();
		} else if (matchesKey(data, "tab")) {
			const order: Tab[] = ["plan", "gaps", "backlog"];
			this.switchTab(order[(order.indexOf(this.tab) + 1) % order.length]);
		} else if (matchesKey(data, "1")) {
			this.switchTab("plan");
		} else if (matchesKey(data, "2")) {
			this.switchTab("gaps");
		} else if (matchesKey(data, "3")) {
			this.switchTab("backlog");
		}
	}

	private handleRequestInput(data: string): void {
		if (
			matchesKey(data, "escape") ||
			matchesKey(data, "esc") ||
			matchesKey(data, "v")
		) {
			this.closeRequestView();
			return;
		}
		if (matchesKey(data, "up") || matchesKey(data, "k")) {
			this.scrollRequestBy(-1);
			return;
		}
		if (matchesKey(data, "down") || matchesKey(data, "j")) {
			this.scrollRequestBy(1);
			return;
		}
		if (matchesKey(data, "space")) {
			this.scrollRequestBy(pageStep(this.lastDetailView.visibleRows));
			return;
		}
		if (matchesKey(data, "b")) {
			this.scrollRequestBy(-pageStep(this.lastDetailView.visibleRows));
			return;
		}
		if (matchesKey(data, "g")) {
			this.scrollRequestTo("top");
			return;
		}
		if (data === "G") {
			this.scrollRequestTo("bottom");
			return;
		}
		if (matchesKey(data, "p")) {
			this.startPeek();
		}
	}

	private handleEscape(): void {
		if (this.applyArmed) {
			this.applyArmed = false;
			this.toast = undefined;
			this.bump();
			return;
		}
		if (this.focus === "detail") {
			this.backToDetailList();
			return;
		}
		if (this.tab === "gaps") {
			const gap = this.focusedGap();
			if (gap && this.gapStates.get(gap.id)?.status === "researching") {
				this.cancelResearch(gap.id);
				return;
			}
		}
		this.stopPeekTimer();
		this.done(undefined);
	}

	// ── Rendering ─────────────────────────────────────────────────────────

	private requestLinesForWidth(width: number): string[] {
		const text = this.request.trim() || "(no request text)";
		const hasMarkdown = /```|^#{1,3}\s/m.test(text);
		if (hasMarkdown) {
			return this.markdownLines(text, width);
		}
		return wrapPlain(text, width);
	}

	private markdownLines(text: string, width: number): string[] {
		const md = new Markdown(text, 0, 0, getMarkdownTheme());
		return Array.from(md.render(width)).map((l) => String(l));
	}

	private toneColor(tone: Tone): ThemeColor {
		switch (tone) {
			case "success":
				return "success";
			case "warning":
				return "warning";
			case "error":
				return "error";
			default:
				return "accent";
		}
	}

	private topBorder(title: string, width: number): string {
		const inner = Math.max(4, width - 4);
		const plainTitle = truncateToWidth(title, Math.max(4, inner - 4));
		const fill = Math.max(0, inner - visibleWidth(plainTitle) - 1);
		return (
			this.theme.fg("border", "╭─ ") +
			this.theme.bold(this.theme.fg("accent", plainTitle)) +
			this.theme.fg("border", ` ${"─".repeat(fill)}╮`)
		);
	}

	private bottomBorder(width: number): string {
		return this.theme.fg("border", `╰${"─".repeat(Math.max(2, width - 2))}╯`);
	}

	private fullDivider(width: number): string {
		return this.theme.fg("border", `├${"─".repeat(Math.max(2, width - 2))}┤`);
	}

	private splitDivider(width: number, leftW: number, rightW: number, top: boolean): string {
		const joint = top ? "┴" : "┼";
		return this.theme.fg(
			"border",
			`├${"─".repeat(leftW + 2)}${joint}${"─".repeat(rightW + 2)}┤`,
		);
	}

	render(width: number): string[] {
		const cols = this.tui.terminal.columns;
		const rows = this.tui.terminal.rows;
		const key = `${width}|${cols}|${rows}|${this.stateVersion}`;
		if (this.cache?.key === key) return this.cache.lines;
		const lines = this.renderLines(width, cols, rows);
		this.cache = { key, lines };
		return lines;
	}

	private renderLines(width: number, cols: number, rows: number): string[] {
		if (cols < MIN_COLS || rows < MIN_ROWS) {
			return [
				truncateToWidth(
					this.theme.fg(
						"warning",
						`terminal too small: need ${MIN_COLS}×${MIN_ROWS} (have ${cols}×${rows})`,
					),
					Math.max(1, width),
				),
			];
		}
		if (this.phase === "loading") return this.renderLoading(width);
		if (this.phase === "error") return this.renderError(width);
		if (this.showHelp) return this.renderHelp(width);
		return this.renderMain(width, cols, rows);
	}

	private renderLoading(width: number): string[] {
		const W = Math.max(40, width);
		const innerW = W - 4;
		const lines: string[] = [];
		lines.push(this.topBorder("Fit Inspector", W));
		lines.push("│ " + padTo("", innerW) + " │");
		lines.push(
			"│ " +
				padTo(
					this.theme.fg("accent", "⠋ Analyzing request…"),
					innerW,
				) +
				" │",
		);
		const reqLines = wrapPlain(
			`request: ${summarizeRequirement(this.request, 120) || "(none)"}`,
			innerW,
		).slice(0, 3);
		for (const l of reqLines) {
			lines.push("│ " + padTo(this.theme.fg("muted", l), innerW) + " │");
		}
		lines.push("│ " + padTo("", innerW) + " │");
		lines.push(
			"│ " +
				padTo(
					this.theme.fg("dim", "esc cancel"),
					innerW,
				) +
				" │",
		);
		lines.push(this.bottomBorder(W));
		return lines;
	}

	private renderError(width: number): string[] {
		const W = Math.max(40, width);
		const innerW = W - 4;
		const lines: string[] = [];
		lines.push(this.topBorder("Fit Inspector", W));
		lines.push("│ " + padTo("", innerW) + " │");
		for (const l of wrapPlain(
			this.theme.fg("error", `Could not build a plan: ${this.errorMessage}`),
			innerW,
		)) {
			lines.push("│ " + padTo(l, innerW) + " │");
		}
		lines.push("│ " + padTo("", innerW) + " │");
		lines.push("│ " + padTo(this.theme.fg("dim", "esc close"), innerW) + " │");
		lines.push(this.bottomBorder(W));
		return lines;
	}

	private renderHelp(width: number): string[] {
		const W = Math.max(40, width);
		const innerW = W - 4;
		const help = [
			"Plan tab",
			"  space      toggle focused enable/disable row or gap backlog mark",
			"  i          toggle gap backlog mark",
			"  a          arm apply; press again to confirm",
			"  d          toggle all disable recommendations (on/off)",
			"  r          on a gap row: start research (opens Gaps tab)",
			"  → / l / ⏎  focus detail pane (or open detail in narrow mode)",
			"  ↑↓ / j k   move cursor in list",
			"  z          cycle layout: split → wide → detail only → split",
			"",
			"Detail pane",
			"  ↑↓ / j k   scroll lines     space / b   page down / up",
			"  g / G      top / bottom     ← / h / esc back to list",
			"",
			"Anywhere",
			"  v          full Request view (v/esc back)",
			"  p          peek behind overlay for 6s (view-only, auto-returns)",
			"  1 2 3      Plan / Gaps / Backlog tabs",
			"  i / r      Gaps: start or cancel research / re-run",
			"  s / m      Backlog: cycle status / promote to building draft",
			"  ?          this help     esc        step back / close",
		];
		const lines: string[] = [];
		lines.push(this.topBorder("Fit Inspector · Help", W));
		for (const l of help) {
			lines.push("│ " + padTo(this.theme.fg("muted", truncateToWidth(l, innerW)), innerW) + " │");
		}
		lines.push(this.fullDivider(W));
		lines.push("│ " + padTo(this.theme.fg("dim", "any key closes help"), innerW) + " │");
		lines.push(this.bottomBorder(W));
		return lines;
	}

	private renderMain(width: number, cols: number, rows: number): string[] {
		const W = Math.max(40, width);
		const innerW = W - 4;
		const wide = this.showRequest || this.layout === "wide" || this.layout === "detail";
		const maxHeight = wide ? Math.max(12, rows - 2) : Math.max(12, rows - 4);
		const totalHeight = Math.min(maxHeight, rows);
		const bodyRows = Math.max(3, totalHeight - 7);

		const title = this.showRequest
			? "Fit Inspector · Request"
			: this.layout === "detail"
				? `Fit Inspector · ${this.tabTitleForDetail()}`
				: "Fit Inspector";

		const lines: string[] = [];
		lines.push(this.topBorder(title, W));
		lines.push(this.renderHeader(innerW));
		const split = this.isSplitLayout(cols);
		const { leftW, rightW } = this.splitWidths(W);
		lines.push(
			split ? this.splitDivider(W, leftW, rightW, false) : this.fullDivider(W),
		);

		const body = this.renderBody(W, innerW, bodyRows);
		lines.push(...body);

		lines.push(
			split ? this.splitDivider(W, leftW, rightW, true) : this.fullDivider(W),
		);
		const footer = this.footerLines(innerW, cols >= 72);
		lines.push("│ " + padTo(footer[0], innerW) + " │");
		lines.push("│ " + padTo(footer[1], innerW) + " │");
		lines.push(this.bottomBorder(W));
		return lines;
	}

	private tabTitleForDetail(): string {
		if (this.tab === "backlog") {
			const item = this.focusedBacklog();
			return item ? `Backlog › ${item.slug}` : "Backlog";
		}
		if (this.tab === "gaps") {
			const gap = this.focusedGap();
			return gap ? `Gaps › ${truncateToWidth(gap.requirement, 30)}` : "Gaps";
		}
		return "Detail";
	}

	private renderHeader(innerW: number): string {
		const g = this.planGroups();
		const tabDefs: Array<{ id: Tab; label: string }> = [
			{ id: "plan", label: "Plan" },
			{ id: "gaps", label: `Gaps (${g.gaps.length})` },
			{ id: "backlog", label: `Backlog (${this.backlogItems.length})` },
		];
		const tabs = tabDefs
			.map((t) =>
				t.id === this.tab
					? this.theme.fg("accent", this.theme.bold(`[${t.label}]`))
					: this.theme.fg("muted", ` ${t.label} `),
			)
			.join(" ");
		const tabsWidth = visibleWidth(tabs);
		const previewText = `request: ${summarizeRequirement(this.request, 34) || "(none)"} [v]`;
		const previewWidth = visibleWidth(previewText);
		const gap = innerW - tabsWidth - previewWidth;
		let line: string;
		if (gap >= 2) {
			line = tabs + " ".repeat(gap) + this.theme.fg("muted", previewText);
		} else if (innerW - tabsWidth >= 8) {
			const shortPreview = this.theme.fg(
				"muted",
				truncateToWidth(`request… [v]`, innerW - tabsWidth - 1),
			);
			const pad = Math.max(1, innerW - tabsWidth - visibleWidth(shortPreview));
			line = tabs + " ".repeat(pad) + shortPreview;
		} else {
			line = truncateToWidth(tabs, innerW);
		}
		return "│ " + padTo(line, innerW) + " │";
	}

	private isSplitLayout(cols: number): boolean {
		if (this.showRequest || this.layout === "detail") return false;
		return cols >= 72;
	}

	private splitWidths(W: number): { leftW: number; rightW: number } {
		const leftW = Math.max(20, Math.min(34, Math.floor((W - 7) * 0.36)));
		const rightW = W - 7 - leftW;
		return { leftW, rightW };
	}

	private renderBody(W: number, innerW: number, bodyRows: number): string[] {
		if (this.showRequest) {
			return this.renderSinglePane(
				W,
				innerW,
				bodyRows,
				this.requestLinesForWidth(innerW - 2),
				this.requestScroll,
				true,
				"request",
			);
		}

		const narrow = this.tui.terminal.columns < 72;
		if (this.layout === "detail") {
			const detail = this.detailLinesForFocused(innerW - 2);
			const key = this.currentDetailKey();
			const scroll = this.detailScrollByRow.get(key) ?? 0;
			return this.renderSinglePane(W, innerW, bodyRows, detail, scroll, true, key);
		}

		if (narrow) {
			// Single-pane list; cursor line centered.
			const list = this.buildListLines(this.tab, innerW);
			const start = clampScroll(
				list.cursorLine - Math.floor(bodyRows / 2),
				list.lines.length,
				bodyRows,
			);
			const win = scrollWindow(list.lines, start, bodyRows);
			const out: string[] = [];
			for (let i = 0; i < bodyRows; i++) {
				out.push("│ " + padTo(win[i] ?? "", innerW) + " │");
			}
			return out;
		}

		// Split layout
		const { leftW, rightW } = this.splitWidths(W);
		const leftLines = this.buildListLines(this.tab, leftW);
		const leftStart = clampScroll(
			leftLines.cursorLine - Math.floor(bodyRows / 2),
			leftLines.lines.length,
			bodyRows,
		);
		const leftWin = scrollWindow(leftLines.lines, leftStart, bodyRows);

		const contentW = Math.max(8, rightW - 2);
		const detailLines = this.detailLinesForFocused(contentW);
		const key = this.currentDetailKey();
		const scroll = this.detailScrollByRow.get(key) ?? 0;

		const overflow = detailLines.length > bodyRows;
		const visibleRows = overflow ? Math.max(1, bodyRows - 1) : bodyRows;
		const metrics = scrollMetrics(scroll, detailLines.length, visibleRows);
		const win = scrollWindow(detailLines, metrics.scrollTop, visibleRows);
		const thumb = thumbRow(metrics);
		this.lastDetailView = { visibleRows, totalLines: detailLines.length };

		const out: string[] = [];
		const sep = this.focus === "detail"
			? this.theme.fg("accent", "│")
			: this.theme.fg("border", "│");
		for (let i = 0; i < bodyRows; i++) {
			const left = padTo(leftWin[i] ?? "", leftW);
			let right: string;
			if (overflow && i === bodyRows - 1) {
				right =
					padTo(this.theme.fg("dim", scrollStatusText(metrics)), contentW) +
					" " +
					" ";
			} else {
				const line = win[i] ?? "";
				const thumbChar =
					thumb !== undefined && i === thumb
						? this.theme.fg(this.focus === "detail" ? "accent" : "muted", "▐")
						: " ";
				right = padTo(truncateToWidth(line, contentW), contentW) + " " + thumbChar;
			}
			out.push(
				"│ " +
					left +
					" " +
					sep +
					" " +
					padTo(right, rightW) +
					" │",
			);
		}
		return out;
	}

	private renderSinglePane(
		W: number,
		innerW: number,
		bodyRows: number,
		contentLines: string[],
		scrollTop: number,
		focused: boolean,
		key: string,
	): string[] {
		const contentW = Math.max(8, innerW - 2);
		const overflow = contentLines.length > bodyRows;
		const visibleRows = overflow ? Math.max(1, bodyRows - 1) : bodyRows;
		const metrics = scrollMetrics(scrollTop, contentLines.length, visibleRows);
		const win = scrollWindow(contentLines, metrics.scrollTop, visibleRows);
		const thumb = thumbRow(metrics);
		this.lastDetailView = { visibleRows, totalLines: contentLines.length };
		if (this.showRequest) {
			this.requestScroll = metrics.scrollTop;
		} else {
			this.detailScrollByRow.set(key, metrics.scrollTop);
		}

		const out: string[] = [];
		for (let i = 0; i < bodyRows; i++) {
			let content: string;
			let thumbChar = " ";
			if (overflow && i === bodyRows - 1) {
				content = padTo(this.theme.fg("dim", scrollStatusText(metrics)), contentW);
			} else {
				const line = win[i] ?? "";
				if (thumb !== undefined && i === thumb) {
					thumbChar = this.theme.fg(focused ? "accent" : "muted", "▐");
				}
				content = padTo(truncateToWidth(line, contentW), contentW);
			}
			out.push(
				"│ " + content + " " + thumbChar + " │",
			);
		}
		return out;
	}

	// ── List rendering ────────────────────────────────────────────────────

	private buildListLines(
		tab: Tab,
		width: number,
	): { lines: string[]; cursorLine: number } {
		if (width <= 0) width = 40;
		if (tab === "plan") return this.buildPlanList(width);
		if (tab === "gaps") return this.buildGapsList(width);
		return this.buildBacklogList(width);
	}

	private buildPlanList(width: number): { lines: string[]; cursorLine: number } {
		const g = this.planGroups();
		const all = this.planSelectables();
		const cursor = clampCursor(this.planCursor, all.length);
		const lines: string[] = [];
		let cursorLine = 0;
		let idx = 0;

		const header = (label: string, color: ThemeColor) => {
			lines.push(this.theme.fg(color, this.theme.bold(truncateToWidth(label, width))));
		};

		const rowText = (
			selected: boolean,
			label: string,
			desc: string,
			isCursor: boolean,
		): string => {
			const mark = isCursor
				? this.theme.fg("accent", "▸")
				: " ";
			const box = selected
				? this.theme.fg("success", "[x]")
				: this.theme.fg("muted", "[ ]");
			const base = `${mark} ${box} ${label}`;
			const baseW = visibleWidth(base);
			if (width >= 64 && desc) {
				const room = width - baseW - 2;
				if (room >= 12) {
					return (
						base +
						"  " +
						this.theme.fg("dim", truncateToWidth(oneLine(desc), room))
					);
				}
			}
			return truncateToWidth(base, width);
		};

		if (g.enables.length) {
			header(`ENABLE (${g.enables.length})`, "success");
			for (const item of g.enables) {
				if (idx === cursor) cursorLine = lines.length;
				const full = fitItemLabel(item);
				const label = visibleWidth(full) + 6 > width ? item.name : full;
				lines.push(
					rowText(
						item.selected,
						label,
						item.detail ?? item.reason,
						idx === cursor,
					),
				);
				idx++;
			}
		}

		if (g.disables.length) {
			if (lines.length) lines.push("");
			header(`DISABLE — optional (${g.disables.length})`, "warning");
			for (const item of g.disables) {
				if (idx === cursor) cursorLine = lines.length;
				const full = fitItemLabel(item);
				const label = visibleWidth(full) + 6 > width ? item.name : full;
				lines.push(
					rowText(
						item.selected,
						label,
						item.detail ?? item.reason,
						idx === cursor,
					),
				);
				idx++;
			}
		}

		if (g.gaps.length) {
			if (lines.length) lines.push("");
			header(`NEEDS SOMETHING NEW (${g.gaps.length})`, "warning");
			for (const gap of g.gaps) {
				if (idx === cursor) cursorLine = lines.length;
				const mark = idx === cursor ? this.theme.fg("accent", "▸") : " ";
				const box = gap.investigate
					? this.theme.fg("success", "[x]")
					: this.theme.fg("muted", "[ ]");
				const glyph = this.gapGlyph(gap);
				const base = `${mark} ${box} ${glyph.glyph} ${truncateToWidth(gap.requirement, Math.max(10, width - 8))}`;
				lines.push(base);
				idx++;
			}
		}

		if (all.length === 0) {
			lines.push(
				this.theme.fg("muted", truncateToWidth("Nothing to change — nothing relevant installed.", width)),
			);
		}

		const protectedCount = this.catalog.filter((c) => c.protected).length;
		if (protectedCount > 0) {
			lines.push("");
			lines.push(
				this.theme.fg("dim", truncateToWidth(`${protectedCount} protected kept`, width)),
			);
		}

		return { lines, cursorLine };
	}

	private buildGapsList(width: number): { lines: string[]; cursorLine: number } {
		const gaps = this.plan?.gaps ?? [];
		const cursor = clampCursor(this.gapCursor, gaps.length);
		const lines: string[] = [];
		let cursorLine = 0;
		if (gaps.length === 0) {
			lines.push(this.theme.fg("muted", truncateToWidth("No gaps detected for this request.", width)));
			return { lines, cursorLine };
		}
		gaps.forEach((gap, i) => {
			if (i === cursor) cursorLine = lines.length;
			const mark = i === cursor ? this.theme.fg("accent", "▸") : " ";
			const g = this.gapGlyph(gap);
			const base = `${mark} ${g.glyph} ${truncateToWidth(gap.requirement, Math.max(10, width - 4))}`;
			lines.push(base);
			if (gap.closest) {
				lines.push(
					"    " +
						this.theme.fg(
							"dim",
							truncateToWidth(`closest: ${gap.closest}`, Math.max(8, width - 4)),
						),
				);
			}
		});
		return { lines, cursorLine };
	}

	private buildBacklogList(width: number): { lines: string[]; cursorLine: number } {
		const items = this.backlogItems;
		const cursor = clampCursor(this.backlogCursor, items.length);
		const lines: string[] = [];
		let cursorLine = 0;
		if (items.length === 0) {
			lines.push(
				this.theme.fg(
					"muted",
					truncateToWidth("No ideas yet — press i on a gap to add one.", width),
				),
			);
			return { lines, cursorLine };
		}
		items.forEach((item, i) => {
			if (i === cursor) cursorLine = lines.length;
			const mark = i === cursor ? this.theme.fg("accent", "▸") : " ";
			const glyph = item.error ? "⚠" : this.statusGlyph(item.status);
			const color = item.error
				? "error"
				: item.status === "ready"
					? "success"
					: item.status === "researching"
						? "warning"
						: item.status === "rejected"
							? "error"
							: "muted";
			const glyphStyled = this.theme.fg(color, glyph);
			const metaText = ` ${item.kind} · ${item.error ? "error" : item.status}`;
			const showMeta = width >= 46;
			const metaW = showMeta ? Math.min(18, visibleWidth(metaText)) : 0;
			const titleW = Math.max(8, width - 4 - metaW);
			const title = truncateToWidth(item.title, titleW);
			const meta = this.theme.fg("dim", truncateToWidth(metaText, metaW));
			lines.push(`${mark} ${glyphStyled} ${title}${showMeta ? meta : ""}`);
		});
		return { lines, cursorLine };
	}

	private statusGlyph(status: string): string {
		switch (status) {
			case "researching":
				return "◐";
			case "ready":
				return "●";
			case "building":
				return "◍";
			case "rejected":
				return "✗";
			case "shipped":
				return "✓";
			default:
				return "◌";
		}
	}

	private gapGlyph(gap: FitGap): { glyph: string; color: ThemeColor } {
		const state = this.gapStates.get(gap.id);
		if (state?.status === "researching") return { glyph: "◐", color: "warning" };
		if (state?.status === "ready") return { glyph: "●", color: "success" };
		if (state?.status === "error") return { glyph: "⚠", color: "error" };
		return { glyph: "◌", color: "muted" };
	}

	// ── Detail rendering ──────────────────────────────────────────────────

	private detailLinesForFocused(width: number): string[] {
		const w = Math.max(8, width);
		if (this.tab === "plan") {
			const row = this.focusedPlanRow();
			if (!row) return [this.theme.fg("muted", "Nothing selected.")];
			if (row.type === "item") return this.itemDetailLines(row.item, w);
			return this.gapDetailLines(row.gap, w, false);
		}
		if (this.tab === "gaps") {
			const gap = this.focusedGap();
			if (!gap) return [this.theme.fg("muted", "No gaps detected.")];
			return this.gapDetailLines(gap, w, true);
		}
		const item = this.focusedBacklog();
		if (!item) return [this.theme.fg("muted", "No backlog items.")];
		return this.backlogDetailLines(item, w);
	}

	private itemDetailLines(item: FitItem, width: number): string[] {
		const t = this.theme;
		const out: string[] = [];
		out.push(
			...wrapPlain(
				t.bold(t.fg("accent", fitItemLabel(item))) +
					"  " +
					t.fg("muted", `${item.kind} · ${item.active ? "currently ON" : "currently OFF"}`),
				width,
			),
		);
		out.push("");
		const desc = item.detail?.trim() || "(no description)";
		out.push(...wrapPlain(desc, width));
		out.push("");
		out.push(...wrapPlain(`${t.fg("muted", "why:")} ${item.reason}`, width));
		out.push("");
		out.push(...wrapPlain(t.fg("dim", `source: ${item.source}`), width));
		out.push(t.fg("dim", `confidence: ${item.confidence}`));
		if (item.protected) {
			out.push(t.fg("warning", "protected — never proposed for disabling"));
		}
		if (item.action === "keep") {
			out.push(t.fg("dim", "already active; nothing to change"));
		}
		if (item.action === "disable") {
			out.push(t.fg("dim", "space toggles this recommendation · d toggles all"));
		}
		return out;
	}

	private gapDetailLines(gap: FitGap, width: number, researchTab: boolean): string[] {
		const t = this.theme;
		const out: string[] = [];
		out.push(...wrapPlain(t.bold(t.fg("accent", "GAP · ") + gap.requirement), width));
		out.push("");
		out.push(t.fg("muted", `closest: ${gap.closest ?? "none"}`));
		out.push("");
		out.push(...wrapPlain("No installed skill or extension covers this requirement.", width));
		out.push("");
		if (!researchTab) {
			out.push(
				...wrapPlain(
					gap.investigate
						? t.fg("success", "[x] will be added to the backlog when you apply")
						: t.fg("dim", "space or i marks this gap to be added to the backlog"),
					width,
				),
			);
			out.push(t.fg("dim", "r: research this gap now (opens Gaps tab)"));
			return out;
		}
		const state = this.gapStates.get(gap.id) ?? { status: "idle", stages: [] };
		const glyph = this.gapGlyph(gap);
		out.push(t.fg(glyph.color, `status: ${state.status}`));
		if (state.stages.length) {
			out.push("");
			for (const stage of state.stages) {
				out.push(t.fg("muted", `  ${stage}`));
			}
		}
		if (state.status === "researching") {
			out.push("");
			out.push(t.fg("dim", "⠋ researching… (esc cancel)"));
		}
		if (state.error) {
			out.push("");
			out.push(...wrapPlain(t.fg("error", `error: ${state.error}`), width));
		}
		if (state.message) {
			out.push("");
			out.push(...wrapPlain(t.fg("success", state.message), width));
		}
		out.push("");
		out.push(t.fg("dim", "i start / cancel research · r re-run · esc cancel/back"));
		return out;
	}

	private backlogDetailLines(item: BacklogItem, width: number): string[] {
		const t = this.theme;
		const out: string[] = [];
		out.push(...wrapPlain(t.bold(t.fg("accent", item.title)), width));
		out.push(
			t.fg(
				"muted",
				`${item.kind} · ${item.error ? "error" : item.status} · id ${item.id}`,
			),
		);
		out.push(...wrapPlain(t.fg("dim", `saved: ${item.path}`), width));
		out.push("");
		if (item.error) {
			out.push(...wrapPlain(t.fg("error", `invalid frontmatter: ${item.error}`), width));
			out.push("");
		}
		const body = item.body.trim();
		if (body) {
			try {
				out.push(...this.markdownLines(body, width));
			} catch {
				out.push(...wrapPlain(body, width));
			}
		}
		out.push("");
		out.push(t.fg("dim", "s status · m promote to building/ draft"));
		return out;
	}

	// ── Footer ────────────────────────────────────────────────────────────

	private footerLines(innerW: number, wide: boolean): [string, string] {
		if (this.showRequest) {
			const text = this.request;
			const meta = `source: ${this.source} · ${text.split(/\r?\n/).length} lines · ${text.length} chars`;
			return [
				this.theme.fg("muted", truncateToWidth(meta, innerW)),
				this.theme.fg(
					"dim",
					truncateToWidth("↑↓ scroll · space/b page · g/G top/bottom · v/esc back", innerW),
				),
			];
		}

		let line1 = "";
		if (this.toast) {
			line1 = this.theme.fg(
				this.toneColor(this.toast.tone),
				truncateToWidth(this.toast.text, innerW),
			);
		} else if (this.tab === "plan") {
			const s = this.selectedSummary();
			if (this.applyArmed) {
				line1 = this.theme.fg(
					"warning",
					truncateToWidth(
						`Apply +${s.on} −${s.off} · ${s.gaps} gap queued? press a again · esc back`,
						innerW,
					),
				);
			} else {
				const g = this.planGroups();
				const protectedKept = this.catalog.filter((c) => c.protected).length;
				const modeLabel =
					this.plan?.mode === "model"
						? "LLM plan"
						: this.plan?.modelError
							? "keyword fallback"
							: "keyword plan";
				line1 = this.theme.fg(
					"muted",
					truncateToWidth(
						`${s.on} on · ${s.off} off · ${s.gaps} gap` +
							(g.enables.length === 0 && g.disables.length === 0 && g.gaps.length === 0
								? " · nothing suggested"
								: "") +
							(protectedKept ? ` · ${protectedKept} protected kept` : "") +
							` · ${modeLabel}`,
						innerW,
					),
				);
			}
		} else if (this.tab === "gaps") {
			const gap = this.focusedGap();
			const state = gap ? this.gapStates.get(gap.id) : undefined;
			line1 = this.theme.fg(
				"muted",
				truncateToWidth(
					`Gaps: ${this.plan?.gaps.length ?? 0}` +
						(state ? ` · focused: ${state.status}` : ""),
					innerW,
				),
			);
		} else {
			line1 = this.theme.fg(
				"muted",
				truncateToWidth(`Backlog: ${this.backlogItems.length} item${this.backlogItems.length === 1 ? "" : "s"}`, innerW),
			);
		}

		let hint: string;
		if (this.focus === "detail") {
			hint =
				"↑↓ scroll · space/b page · g/G top/bottom · ← back · z layout · esc back";
		} else if (this.tab === "plan") {
			hint = wide
				? "space toggle · d disables · r research gap · → detail · z · v · p · a apply · 1/2/3 · ? · esc"
				: "space toggle · → detail · a apply · v · p · esc";
		} else if (this.tab === "gaps") {
			hint = "i research · r re-run · → detail · 1/2/3 tabs · z layout · v · p · esc back";
		} else {
			hint = "s status · m promote · → detail · 1/2/3 tabs · z layout · v · p · esc back";
		}
		if (this.applyArmed) {
			hint = "a confirm apply · esc back to review";
		}
		const line2 = this.theme.fg("dim", truncateToWidth(hint, innerW));
		return [line1, line2];
	}
}
