/**
 * Capability Fit Extension
 *
 * /fit [request]  Analyse the request and open the Fit Inspector overlay:
 *                 enable proposals, optional disables, capability gaps,
 *                 full request view, scrollable detail, and in-place gap research.
 * /fit undo       Restore the active set from the last apply snapshot.
 * /fit backlog    List backlog ideas.
 * /fit apply|cancel  Non-TUI flow (also useful after a text-only plan).
 */

import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { UserMessage } from "@earendil-works/pi-ai";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
	AGENT,
	AGENT_GIT,
	buildCategories,
	setActive,
	type Category,
} from "../../utils/capability/core.ts";
import {
	scanCatalog,
	type CatalogItem,
} from "../../utils/capability/catalog.ts";
import {
	buildPlan,
	normalizeSuggestion,
	shortlistCatalog,
	summarizeRequirement,
	tokenize,
	validatePlan,
	type FitPlan,
	type ModelClassifier,
	type ModelSuggestion,
} from "../../utils/capability/planner.ts";
import { extractJsonCandidates, snippet } from "../../utils/capability/json.ts";
import {
	createBacklogStub,
	listBacklog,
} from "../../utils/capability/backlog.ts";
import { runResearch } from "../../utils/capability/research.ts";
import { FitInspector } from "./ui/fit-inspector.ts";

// ── Types ──────────────────────────────────────────────────────────────────

interface AppliedEntry {
	id: string;
	action: "enable" | "disable";
}
interface FailedEntry {
	id: string;
	reason: string;
}
interface ReceiptData {
	at: string;
	request?: string;
	undo?: boolean;
	applied: AppliedEntry[];
	failed: FailedEntry[];
	queuedGaps: string[];
}
interface SnapshotData {
	at: string;
	snapshot: string[];
}
interface PendingPlanEntry {
	plan?: FitPlan | null;
}

interface ApplyReport {
	ok: boolean;
	errors: string[];
	applied: AppliedEntry[];
	failed: FailedEntry[];
	queuedGaps: string[];
	snapshot: string[];
}

let pendingPlan: FitPlan | undefined;

/** Append a diagnostic line to ~/.pi/agent/capability-fit.log (best effort). */
function logFitError(scope: string, message: string): void {
	try {
		appendFileSync(
			join(AGENT, "capability-fit.log"),
			`${new Date().toISOString()} [${scope}] ${message.replace(/\s+/g, " ").slice(0, 2000)}\n`,
			"utf-8",
		);
	} catch {
		// logging must never break the feature
	}
}

// ── Helpers ────────────────────────────────────────────────────────────────

function lastUserText(ctx: ExtensionContext): string | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry: any = branch[i];
		if (entry?.type !== "message") continue;
		const msg = entry.message;
		if (!msg || msg.role !== "user") continue;
		const content = msg.content;
		if (typeof content === "string") return content.trim() || undefined;
		if (Array.isArray(content)) {
			const text = content
				.filter(
					(c: any) => c?.type === "text" && typeof c.text === "string",
				)
				.map((c: any) => c.text)
				.join("\n")
				.trim();
			if (text) return text;
		}
	}
	return undefined;
}

function lastCustomEntry<T>(
	ctx: ExtensionContext,
	customType: string,
): T | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry: any = branch[i];
		if (entry?.type === "custom" && entry.customType === customType) {
			return entry.data as T;
		}
	}
	return undefined;
}

function buildCategoriesByName(): Map<string, Category> {
	const categories = buildCategories(AGENT_GIT);
	return new Map(categories.map((c) => [c.name, c]));
}

async function completeText(
	ctx: ExtensionContext,
	args: { system: string; user: string; signal?: AbortSignal; maxTokens?: number },
): Promise<string> {
	const model = ctx.model;
	if (!model) throw new Error("No model selected");
	const userMessage: UserMessage = {
		role: "user",
		content: [{ type: "text", text: args.user }],
		timestamp: Date.now(),
	};
	let sessionId: string | undefined;
	try {
		sessionId = ctx.sessionManager.getSessionId();
	} catch {
		sessionId = undefined;
	}
	// Use the registry's complete(): it resolves auth AND applies provider
	// request transforms (e.g. x-opencode-session for opencode-go). Calling the
	// bare pi-ai complete() misses those headers and fails with MissingSessionID.
	const res = await ctx.modelRegistry.complete(
		model,
		{ systemPrompt: args.system, messages: [userMessage] },
		{
			...(sessionId ? { sessionId } : {}),
			...(args.signal ? { signal: args.signal } : {}),
			...(args.maxTokens ? { maxTokens: args.maxTokens } : {}),
		},
	);
	if (res.stopReason === "aborted") throw new Error("aborted");
	const parts = (res.content ?? []).map((c: any) => {
		if (c?.type === "text") return `text(${String(c.text ?? "").length})`;
		if (c?.type === "thinking") return `thinking(${String(c.thinking ?? "").length})`;
		return String(c?.type ?? "unknown");
	});
	if (res.stopReason === "error") {
		throw new Error(
			`model error${res.errorMessage ? `: ${res.errorMessage}` : ""} (parts: ${parts.join(",") || "none"})`,
		);
	}
	const text = (res.content ?? [])
		.filter(
			(c: any): c is { type: "text"; text: string } => c?.type === "text",
		)
		.map((c: any) => c.text)
		.join("\n");
	if (text.trim()) return text;
	// Some reasoning models put the only output in thinking blocks (or run out
	// of budget before emitting text). Try parsing that before giving up.
	const thinking = (res.content ?? [])
		.filter((c: any) => c?.type === "thinking" && typeof c.thinking === "string")
		.map((c: any) => c.thinking)
		.join("\n");
	if (thinking.trim()) return thinking;
	throw new Error(
		`empty model response (stopReason=${res.stopReason}, parts: ${parts.join(",") || "none"}${res.errorMessage ? `, error: ${res.errorMessage}` : ""})`,
	);
}

const CLASSIFIER_SYSTEM = [
	"You are the capability planner for the pi coding agent.",
	"You receive a user request and the full list of installed capabilities (skills and extensions).",
	"Decide which capabilities should be enabled, optionally disabled, and which parts of the request have no adequate installed capability (gaps).",
	"",
	"Rules:",
	"- enable: ids of INACTIVE capabilities that genuinely help with the request. Pick the smallest sufficient set (typically 1-6). Prefer specific skills/tools over generic ones. Do not include active items.",
	"- keep: optional list of ACTIVE ids that are relevant and should stay active.",
	"- disable: optional list of ACTIVE, unprotected ids that are clearly unrelated AND safe to turn off. Prefer an empty list. NEVER include PROTECTED items.",
	"- gaps: break the request into its concrete required capabilities. For each requirement that NO installed capability adequately covers, emit { \"requirement\": \"short phrase\", \"closest\": \"optional id\" }. Do not emit a gap when an installed capability covers that requirement (even if it is only being enabled/kept). If everything is covered, return gaps: [].",
	"- reasons: one short sentence per id explaining why.",
	"- confidence: high | medium | low per id.",
	"- Use exact ids from the list only. When unsure, leave an item out.",
	"",
	"Do not explain your reasoning. Output one JSON object only — no prose, no markdown fences.",
	"Return ONLY a JSON object:",
	'{ "enable": [ids], "disable": [ids], "keep": [ids], "gaps": [{ "requirement": "..." }], "reasons": { "id": "..." }, "confidence": { "id": "high|medium|low" } }',
].join("\n");

function catalogLine(c: CatalogItem): string {
	const desc = c.description.replace(/\s+/g, " ").trim().slice(0, 120);
	const flags = `${c.active ? "ON" : "off"}${c.protected ? "|PROTECTED" : ""}`;
	const tags = c.tags.length ? ` [${c.tags.join(",")}]` : "";
	const group = c.group ? ` (${c.group})` : "";
	return `- ${c.id} | ${c.kind} | ${flags} | ${c.name}${group}${desc ? ` — ${desc}` : ""}${tags}`;
}

function makeClassifier(
	ctx: ExtensionContext,
	signal?: AbortSignal,
	reviewActive = false,
): ModelClassifier {
	async function requestPlan(
		request: string,
		catalog: CatalogItem[],
		note: string,
	): Promise<ModelSuggestion> {
		const user = [
			`Request: ${request}`,
			note ? `\n${note}` : "",
			"",
			`Installed capabilities (${catalog.length}):`,
			...catalog.map(catalogLine),
		].join("\n");
		const text = await completeText(ctx, {
			system: CLASSIFIER_SYSTEM,
			user,
			signal,
		});
		const candidates = extractJsonCandidates(text);
		if (candidates.length === 0) {
			throw new Error(
				`model did not return parseable JSON (got: ${snippet(text)})`,
			);
		}
		let parsed: ModelSuggestion | undefined;
		for (const cand of [...candidates].reverse()) {
			parsed = normalizeSuggestion(cand);
			if (parsed) break;
		}
		if (!parsed) {
			const first = candidates[candidates.length - 1] as Record<string, unknown>;
			const keys =
				first && typeof first === "object"
					? Object.keys(first).slice(0, 8).join(",")
					: "?";
			throw new Error(
				`model JSON had no plan fields (keys: ${keys}; got: ${snippet(text)})`,
			);
		}
		return parsed;
	}

	return async ({ request, catalog }) => {
		if (!ctx.model) throw new Error("No model selected");
		let note = "";
		if (reviewActive) {
			const active = catalog.filter((c) => c.active);
			note = [
				"",
				"REVIEW-ACTIVE MODE: enabled. The user explicitly wants recommendations for which currently ACTIVE capabilities to turn OFF for this request.",
				"Review every active unprotected capability below. Put any that are not useful for this request (or would add noise) in `disable` with a short reason. Put relevant active ones in `keep`. Never include PROTECTED items. An empty disable list is fine if everything active is useful.",
				"Active capabilities:",
				...(active.length
					? active.map(
							(c) =>
								`- ${c.id} | ${c.kind} | ${c.protected ? "PROTECTED" : "unprotected"} | ${c.name} — ${c.description.slice(0, 80)}`,
						)
					: ["- (none)"]),
			].join("\n");
		}
		try {
			return await requestPlan(request, catalog, note);
		} catch (firstErr) {
			const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
			logFitError("classifier-full", firstMsg);
			// Don't retry auth/config/abort failures.
			if (/no model selected|no credentials|aborted|auth|401|403|api key/i.test(firstMsg)) {
				throw firstErr;
			}
			const compact = shortlistCatalog(request, catalog, 60);
			if (compact.length >= catalog.length) throw firstErr;
			try {
				return await requestPlan(
					request,
					compact,
					`Note: the catalog was shortened to the ${compact.length} most relevant candidates plus active/protected items because the full-catalog attempt failed (${snippet(firstMsg, 100)}).`,
				);
			} catch (secondErr) {
				const secondMsg = secondErr instanceof Error ? secondErr.message : String(secondErr);
				logFitError("classifier-compact", secondMsg);
				throw new Error(
					`full catalog: ${snippet(firstMsg, 120)} | compact retry: ${snippet(secondMsg, 120)}`,
				);
			}
		}
	};
}

function relatedForGap(gap: { requirement: string; closest?: string }, catalog: CatalogItem[]) {
	const tokens = new Set(tokenize(gap.requirement));
	const matches = catalog.filter((c) => {
		if (c.id === gap.closest) return true;
		const text = tokenize(`${c.name} ${c.description} ${c.tags.join(" ")}`);
		return text.some((t) => tokens.has(t));
	});
	return matches.slice(0, 8).map((c) => ({
		id: c.id,
		name: c.name,
		description: c.description,
	}));
}

// ── Apply / undo / pending ─────────────────────────────────────────────────

function applyPlan(pi: ExtensionAPI, plan: FitPlan): ApplyReport {
	const catalog = scanCatalog();
	const validation = validatePlan(plan, catalog);
	if (!validation.ok) {
		return {
			ok: false,
			errors: validation.errors,
			applied: [],
			failed: [],
			queuedGaps: [],
			snapshot: [],
		};
	}
	const cats = buildCategoriesByName();
	const snapshot = catalog.filter((c) => c.active).map((c) => c.id);
	const applied: AppliedEntry[] = [];
	const failed: FailedEntry[] = [];

	for (const item of plan.items) {
		if (!item.selected || item.action === "keep") continue;
		const catItem = catalog.find((c) => c.id === item.id);
		if (!catItem) {
			failed.push({ id: item.id, reason: "item no longer exists" });
			continue;
		}
		const category = cats.get(catItem.category);
		if (!category) {
			failed.push({ id: item.id, reason: "category not found" });
			continue;
		}
		const want = item.action === "enable";
		const res = setActive(category, catItem.relPath, want);
		if (res.ok) {
			if (res.changed) applied.push({ id: item.id, action: item.action });
			else failed.push({ id: item.id, reason: "skipped — already in that state" });
		} else {
			failed.push({ id: item.id, reason: res.reason ?? "toggle failed" });
		}
	}

	const queuedGaps: string[] = [];
	for (const gap of plan.gaps) {
		if (!gap.investigate) continue;
		try {
			const { item } = createBacklogStub({
				requirement: gap.requirement,
				request: plan.request,
				kind: "skill",
				status: "idea",
			});
			queuedGaps.push(item.id);
		} catch (err) {
			failed.push({
				id: gap.id,
				reason: `backlog write failed: ${err instanceof Error ? err.message : String(err)}`,
			});
		}
	}

	const at = new Date().toISOString();
	const receipt: ReceiptData = {
		at,
		request: plan.request,
		applied,
		failed,
		queuedGaps,
	};
	pi.appendEntry<SnapshotData>("fit-snapshot", { at, snapshot });
	pi.appendEntry<ReceiptData>("fit-receipt", receipt);

	return {
		ok: failed.length === 0,
		errors: [],
		applied,
		failed,
		queuedGaps,
		snapshot,
	};
}

function summarizeReport(report: ApplyReport, undo = false): string {
	const enabled = report.applied.filter((a) => a.action === "enable").length;
	const disabled = report.applied.filter((a) => a.action === "disable").length;
	const parts: string[] = [];
	if (undo) {
		parts.push(`restored ${report.applied.length} item(s)`);
	} else {
		parts.push(`${enabled} enabled`);
		parts.push(`${disabled} disabled`);
		if (report.queuedGaps.length) parts.push(`${report.queuedGaps.length} gap(s) queued`);
	}
	if (report.failed.length) {
		parts.push(
			`${report.failed.length} failed: ${report.failed
				.slice(0, 3)
				.map((f) => `${f.id} (${f.reason})`)
				.join(", ")}`,
		);
	}
	return parts.join(" · ");
}

function restoreSnapshot(
	ctx: ExtensionCommandContext,
): { changed: number; failed: FailedEntry[] } | undefined {
	const entry = lastCustomEntry<SnapshotData>(ctx, "fit-snapshot");
	if (!entry?.snapshot) return undefined;
	const catalog = scanCatalog();
	const cats = buildCategoriesByName();
	const want = new Set(entry.snapshot);
	let changed = 0;
	const failed: FailedEntry[] = [];
	for (const item of catalog) {
		const category = cats.get(item.category);
		if (!category) {
			failed.push({ id: item.id, reason: "category not found" });
			continue;
		}
		const res = setActive(category, item.relPath, want.has(item.id));
		if (!res.ok) failed.push({ id: item.id, reason: res.reason ?? "toggle failed" });
		else if (res.changed) changed++;
	}
	return { changed, failed };
}

function findPendingPlan(ctx: ExtensionCommandContext): FitPlan | undefined {
	if (pendingPlan) return pendingPlan;
	const entry = lastCustomEntry<PendingPlanEntry>(ctx, "fit-pending-plan");
	return entry?.plan ?? undefined;
}

function clearPendingPlan(pi: ExtensionAPI): void {
	pendingPlan = undefined;
	pi.appendEntry<PendingPlanEntry>("fit-pending-plan", { plan: null });
}

function planToMarkdown(plan: FitPlan): string {
	const enables = plan.items.filter((i) => i.action === "enable");
	const disables = plan.items.filter((i) => i.action === "disable");
	const modeNote =
		plan.mode === "model"
			? "Planner: model (full catalog)"
			: `Planner: keyword fallback${plan.modelError ? ` (${plan.modelError})` : ""}`;
	const lines: string[] = [
		"# Capability Fit plan",
		`Request: ${summarizeRequirement(plan.request, 140)}`,
		modeNote,
		"",
	];
	if (enables.length) {
		lines.push("## Enable");
		for (const i of enables) {
			lines.push(
				`- [${i.selected ? "x" : " "}] ${i.kind === "skill" ? "skills" : "extensions"}/${i.name} — ${i.reason} (${i.confidence})`,
			);
		}
		lines.push("");
	}
	if (disables.length) {
		lines.push("## Disable recommendations (optional)");
		for (const i of disables) {
			lines.push(
				`- [${i.selected ? "x" : " "}] ${i.kind === "skill" ? "skills" : "extensions"}/${i.name} — ${i.reason} (${i.confidence})`,
			);
		}
		lines.push("");
	}
	if (plan.gaps.length) {
		lines.push("## Needs something new");
		for (const g of plan.gaps) {
			lines.push(
				`- [${g.investigate ? "x" : " "}] ${g.requirement}${g.closest ? ` (closest: ${g.closest})` : ""}`,
			);
		}
		lines.push("");
	}
	if (!enables.length && !disables.length && !plan.gaps.length) {
		lines.push("Nothing to change — nothing relevant installed.", "");
	}
	lines.push("Non-interactive mode: run `/fit apply` or `/fit cancel`.");
	return lines.join("\n");
}

function backlogToMarkdown(): string {
	const items = listBacklog();
	if (!items.length) {
		return "Backlog is empty. Mark a gap in /fit to add an idea, or ask the agent to investigate one.";
	}
	const lines = ["# Capability Backlog", ""];
	for (const item of items) {
		const glyph = item.error
			? "⚠"
			: item.status === "ready"
				? "●"
				: item.status === "researching"
					? "◐"
					: "◌";
		lines.push(
			`- ${glyph} **${item.title}** (${item.kind} · ${item.error ? "error" : item.status}) — ${item.path}`,
		);
	}
	return lines.join("\n");
}

function helpText(): string {
	return [
		"Capability Fit",
		"",
		"/fit [request]   Analyse request (or last user message) and open the Fit Inspector",
		"/fit --quick ... Skip the model; use keyword matching instead",
		"/fit --review-active ... Also review active capabilities and recommend ones to turn off (alias --prune)",
		"/fit undo        Restore the active set from the last apply snapshot",
		"/fit backlog     List backlog ideas",
		"/fit apply       Apply the pending plan (non-TUI flow)",
		"/fit cancel      Discard the pending plan",
		"",
		"Inspector keys:",
		"  space toggle · i gap mark · r research gap · a apply (twice) · → detail",
		"  z layout (split → wide → detail) · v full request · p peek",
		"  ↑↓ scroll · space/b page · g/G top/bottom · ← back",
		"  1/2/3 tabs · s backlog status · m promote · r re-run research · ? help",
	].join("\n");
}

// ── Extension ──────────────────────────────────────────────────────────────

export default function capabilityFit(pi: ExtensionAPI) {
	pi.registerCommand("fit", {
		description:
			"Suggest skills/extensions for a request and review them in the Fit Inspector",
		handler: async (args, ctx) => {
			const raw = (args ?? "").trim();
			const sub = raw.split(/\s+/)[0]?.toLowerCase();

			if (sub === "help") {
				ctx.ui.notify(helpText(), "info");
				return;
			}

			if (sub === "cancel") {
				clearPendingPlan(pi);
				ctx.ui.notify("Pending fit plan discarded.", "info");
				return;
			}

			if (sub === "backlog") {
				ctx.ui.notify(backlogToMarkdown(), "info");
				return;
			}

			if (sub === "undo") {
				const result = restoreSnapshot(ctx);
				if (!result) {
					ctx.ui.notify("No fit snapshot found in this session.", "warning");
					return;
				}
				const report: ApplyReport = {
					ok: result.failed.length === 0,
					errors: [],
					applied: Array.from({ length: result.changed }, () => ({
						id: "(restored)",
						action: "enable" as const,
					})),
					failed: result.failed,
					queuedGaps: [],
					snapshot: [],
				};
				pi.appendEntry<ReceiptData>("fit-receipt", {
					at: new Date().toISOString(),
					undo: true,
					applied: report.applied,
					failed: report.failed,
					queuedGaps: [],
				});
				ctx.ui.notify(
					summarizeReport(report, true),
					result.failed.length ? "warning" : "info",
				);
				if (result.changed > 0) {
					if (ctx.mode === "tui") {
						await ctx.reload();
						return;
					}
					ctx.ui.notify("Applied. Run /reload or restart pi to load the restored set.", "info");
				}
				return;
			}

			if (sub === "apply") {
				const plan = findPendingPlan(ctx);
				if (!plan) {
					ctx.ui.notify("No pending fit plan. Run /fit <request> first.", "warning");
					return;
				}
				const report = applyPlan(pi, plan);
				clearPendingPlan(pi);
				if (report.errors.length) {
					ctx.ui.notify(report.errors.join("; "), "error");
					return;
				}
				ctx.ui.notify(
					summarizeReport(report),
					report.ok ? "info" : "warning",
				);
				if (report.applied.length > 0) {
					if (ctx.mode === "tui") {
						await ctx.reload();
						return;
					}
					ctx.ui.notify("Applied. Run /reload or restart pi to load the changes.", "info");
				}
				return;
			}

			// /fit [flags] [request]
			let request = raw;
			let source: FitPlan["source"] = "arg";
			let useModel = true;
			let reviewActive = false;
			while (true) {
				const m = /^(--quick|--no-model|--review-active|--prune)(?:\s+|$)/.exec(
					request,
				);
				if (!m) break;
				if (m[1] === "--quick" || m[1] === "--no-model") useModel = false;
				else reviewActive = true;
				request = request.slice(m[0].length);
			}
			if (!request.trim()) {
				const last = lastUserText(ctx);
				if (last) {
					request = last;
					source = "last-message";
				} else {
					source = "empty";
				}
			}
			if (!request.trim()) {
				ctx.ui.notify(
					"Usage: /fit <request> (or send a prompt first and run /fit). /fit help for keys.",
					"warning",
				);
				return;
			}

			const catalog = scanCatalog();

			// Non-interactive fallback
			if (ctx.mode !== "tui" || !ctx.hasUI) {
				const plan = await buildPlan({
					request,
					source,
					catalog,
					noModel: !useModel,
					reviewActive,
					classifier: useModel ? makeClassifier(ctx, undefined, reviewActive) : undefined,
				});
				pendingPlan = plan;
				pi.appendEntry<PendingPlanEntry>("fit-pending-plan", { plan });
				ctx.ui.notify(planToMarkdown(plan), "info");
				return;
			}

			let inspector: FitInspector | undefined;
			const result = await ctx.ui.custom<FitPlan | undefined>(
				(tui, theme, _kb, done) => {
					inspector = new FitInspector({
						tui,
						theme,
						request,
						source,
						catalog,
						done,
						loadPlan: (signal) =>
							buildPlan({
								request,
								source,
								catalog,
								noModel: !useModel,
								reviewActive,
								classifier: useModel
									? makeClassifier(ctx, signal, reviewActive)
									: undefined,
							}),
						runGapResearch: async (gap, opts) => {
							const outcome = await runResearch({
								gap,
								signal: opts.signal,
								onStage: opts.onStage,
								related: relatedForGap(gap, catalog),
								deps: {
									complete: ({ system, user, signal }) =>
										completeText(ctx, { system, user, signal }),
								},
							});
							if (outcome.error) logFitError("research", outcome.error);
							else if (outcome.warning) logFitError("research-warning", outcome.warning);
							return outcome;
						},
						onPeekChange: (hidden) => {
							ctx.ui.setStatus(
								"fit-peek",
								hidden ? "Fit hidden — view-only, returns in 6s" : undefined,
							);
						},
					});
					return inspector;
				},
				{
					overlay: true,
					overlayOptions: () =>
						inspector?.overlayOptions() ?? {
							anchor: "center",
							width: "90%",
							maxHeight: "90%",
							margin: 1,
						},
					onHandle: (handle) => inspector?.setOverlayHandle(handle),
					blocked: {
						kind: "permission",
						message: "Review capability changes",
					},
				},
			);

			if (!result) return;

			const report = applyPlan(pi, result);
			if (report.errors.length) {
				ctx.ui.notify(report.errors.join("; "), "error");
				return;
			}
			ctx.ui.notify(
				summarizeReport(report),
				report.ok ? "info" : "warning",
			);
			if (report.applied.length > 0) {
				await ctx.reload();
				return;
			}
		},
	});

	// Receipt renderer for applied/undone plans in the transcript.
	pi.registerEntryRenderer("fit-receipt", (entry, { expanded }, theme) => {
		const data = (entry.data ?? {}) as Partial<ReceiptData>;
		const applied = data.applied ?? [];
		const failed = data.failed ?? [];
		const gaps = data.queuedGaps ?? [];
		const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(
			new Text(
				theme.fg("accent", data.undo ? "↺ Fit undo" : "✓ Fit applied"),
				0,
				0,
			),
		);
		const enabled = applied.filter((a) => a.action === "enable").length;
		const disabled = applied.filter((a) => a.action === "disable").length;
		const summary = data.undo
			? `${applied.length} restored · ${failed.length} failed`
			: `${enabled} enabled · ${disabled} disabled · ${failed.length} failed · ${gaps.length} gap(s) queued`;
		box.addChild(new Text(theme.fg("muted", summary), 0, 0));
		for (const f of failed) {
			box.addChild(
				new Text(theme.fg("error", `failed: ${f.id} — ${f.reason}`), 0, 0),
			);
		}
		if (expanded) {
			for (const a of applied) {
				box.addChild(new Text(theme.fg("dim", `${a.action}: ${a.id}`), 0, 0));
			}
			for (const g of gaps) {
				box.addChild(new Text(theme.fg("dim", `backlog: ${g}`), 0, 0));
			}
		}
		return box;
	});
}
