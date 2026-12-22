/**
 * Capability Planner
 *
 * LLM-first: the request plus the full capability catalog (all skills and
 * extensions, with descriptions/tags/active/protected state) are sent to the
 * model, which returns the plan (enable / optional disable / keep / gaps).
 *
 * A deterministic keyword matcher is the fallback when no model is available
 * or the model call fails. It also does clause-level gap detection so
 * uncovered parts of a request still surface as gaps.
 */

import type { CatalogItem } from "./catalog.ts";

export type ItemAction = "enable" | "disable" | "keep";
export type Confidence = "high" | "medium" | "low";
export type PlannerMode = "model" | "deterministic";

export interface FitItem {
	id: string;
	kind: "skill" | "extension";
	name: string;
	source: string;
	active: boolean;
	action: ItemAction;
	selected: boolean;
	reason: string;
	confidence: Confidence;
	protected?: boolean;
	detail?: string;
}

export interface FitGap {
	id: string;
	requirement: string;
	closest?: string;
	investigate: boolean;
}

export interface FitPlan {
	request: string;
	source: "arg" | "last-message" | "editor" | "empty";
	items: FitItem[];
	gaps: FitGap[];
	snapshot: string[];
	generatedAt: string;
	mode: PlannerMode;
	/** Why the deterministic fallback was used (when mode === "deterministic"). */
	modelError?: string;
}

export interface ModelSuggestion {
	enable?: string[];
	disable?: string[];
	keep?: string[];
	gaps?: Array<{ requirement: string; closest?: string }>;
	reasons?: Record<string, string>;
	confidence?: Record<string, Confidence>;
}

function collectIds(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: string[] = [];
	for (const entry of value) {
		if (typeof entry === "string") {
			out.push(entry);
			continue;
		}
		if (entry && typeof entry === "object") {
			const obj = entry as Record<string, unknown>;
			const id =
				obj.id ??
				obj.capability ??
				obj.capability_id ??
				obj.name ??
				obj.skill ??
				obj.extension;
			if (typeof id === "string") out.push(id);
		}
	}
	return out;
}

function collectGaps(
	value: unknown,
): Array<{ requirement: string; closest?: string }> | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: Array<{ requirement: string; closest?: string }> = [];
	for (const entry of value) {
		if (typeof entry === "string") {
			if (entry.trim()) out.push({ requirement: entry.trim() });
			continue;
		}
		if (entry && typeof entry === "object") {
			const obj = entry as Record<string, unknown>;
			const req =
				obj.requirement ??
				obj.need ??
				obj.description ??
				obj.title ??
				obj.gap;
			if (typeof req !== "string" || !req.trim()) continue;
			const closest =
				obj.closest ?? obj.closest_id ?? obj.closest_item;
			out.push({
				requirement: req.trim(),
				closest: typeof closest === "string" ? closest : undefined,
			});
		}
	}
	return out;
}

function unwrapPlan(raw: unknown): Record<string, unknown> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	const keys = [
		"enable", "enabled", "enables",
		"disable", "disabled", "disables",
		"keep", "kept", "keeps",
		"gaps", "capability_gaps", "missing",
	];
	if (keys.some((k) => k in obj)) return obj;
	for (const wrapper of ["plan", "result", "suggestion", "output", "data"]) {
		const inner = obj[wrapper];
		if (inner && typeof inner === "object" && !Array.isArray(inner)) {
			const found = unwrapPlan(inner);
			if (found) return found;
		}
	}
	return undefined;
}

/**
 * Normalize a model-returned JSON object into a ModelSuggestion. Accepts common
 * aliases/wrappers (enabled, disabled, plan, arrays of {id, reason}, gaps as
 * strings) and returns undefined when no plan fields are present.
 */
export function normalizeSuggestion(raw: unknown): ModelSuggestion | undefined {
	const obj = unwrapPlan(raw);
	if (!obj) return undefined;

	const enable = collectIds(obj.enable ?? obj.enabled ?? obj.enables);
	const disable = collectIds(obj.disable ?? obj.disabled ?? obj.disables);
	const keep = collectIds(obj.keep ?? obj.kept ?? obj.keeps);
	const gaps = collectGaps(obj.gaps ?? obj.capability_gaps ?? obj.missing);
	if (!enable && !disable && !keep && !gaps) return undefined;

	const suggestion: ModelSuggestion = {};
	if (enable) suggestion.enable = enable;
	if (disable) suggestion.disable = disable;
	if (keep) suggestion.keep = keep;
	if (gaps) suggestion.gaps = gaps;

	const reasonsRaw = obj.reasons ?? obj.reason;
	if (reasonsRaw && typeof reasonsRaw === "object" && !Array.isArray(reasonsRaw)) {
		const reasons: Record<string, string> = {};
		for (const [k, v] of Object.entries(reasonsRaw as Record<string, unknown>)) {
			if (typeof v === "string") reasons[k] = v;
			else if (Array.isArray(v)) reasons[k] = v.map(String).join("; ");
		}
		if (Object.keys(reasons).length) suggestion.reasons = reasons;
	}

	const confidenceRaw = obj.confidence ?? obj.confidences;
	if (confidenceRaw && typeof confidenceRaw === "object" && !Array.isArray(confidenceRaw)) {
		const confidence: Record<string, Confidence> = {};
		for (const [k, v] of Object.entries(confidenceRaw as Record<string, unknown>)) {
			if (v === "high" || v === "medium" || v === "low") confidence[k] = v;
		}
		if (Object.keys(confidence).length) suggestion.confidence = confidence;
	}

	return suggestion;
}

/** Classifier receives the request and the FULL catalog. */
export type ModelClassifier = (input: {
	request: string;
	catalog: CatalogItem[];
	reviewActive?: boolean;
}) => Promise<ModelSuggestion | undefined>;

const STOPWORDS = new Set([
	"a", "an", "the", "and", "or", "but", "with", "for", "then", "than",
	"to", "in", "on", "of", "at", "by", "from", "as", "is", "are", "was",
	"were", "be", "been", "being", "it", "its", "this", "that", "these",
	"those", "i", "me", "my", "we", "our", "you", "your", "they", "them",
	"use", "using", "used", "build", "make", "create", "modify", "add",
	"please", "want", "need", "help", "can", "could", "would", "should",
	"will", "do", "does", "did", "some", "any", "all", "into", "over",
	"after", "before", "when", "where", "what", "which", "how", "about",
	"up", "out", "off", "not", "no", "yes", "so", "if", "just", "also",
	"edit", "edits", "editing", "write", "writes", "writing", "written",
	"read", "reading", "file", "files", "code", "repo", "project", "task",
	"thing", "stuff",
]);

export function tokenize(text: string): string[] {
	const tokens: string[] = [];
	const lower = text.toLowerCase();
	// Latin/number words plus individual CJK characters.
	for (const match of lower.matchAll(/[a-z0-9]+|[\u3400-\u9fff]/g)) {
		const raw = match[0];
		if (raw.length < 2 && !/[\u3400-\u9fff]/.test(raw)) continue;
		// Light plural normalization so "pages" matches "page" on both sides.
		const tok =
			raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss")
				? raw.slice(0, -1)
				: raw;
		if (STOPWORDS.has(tok) || STOPWORDS.has(raw)) continue;
		tokens.push(tok);
	}
	return tokens;
}

function unique<T>(arr: T[]): T[] {
	return Array.from(new Set(arr));
}

interface Scored {
	item: CatalogItem;
	score: number;
	matched: string[];
	reasons: string[];
}

function scoreItem(
	item: CatalogItem,
	request: string,
	requestTokens: string[],
	orderedRequestTokens: string[],
): Scored {
	const nameText = `${item.name} ${item.group ?? ""}`.replace(/[-_/]/g, " ");
	const nameTokens = new Set(tokenize(nameText));
	const tagTexts = item.tags.map((t) => t.toLowerCase());
	const tagTokens = new Set(item.tags.flatMap((t) => tokenize(t)));
	const descTokens = new Set(tokenize(`${item.description} ${item.when ?? ""}`));
	const itemTokens = tokenize(
		`${nameText} ${item.tags.join(" ")} ${item.description} ${item.when ?? ""}`,
	);

	let score = 0;
	const matched: string[] = [];
	const reasons: string[] = [];

	// Two-word phrase matches are strong signals ("landing page", "code review").
	for (let i = 0; i + 1 < orderedRequestTokens.length; i++) {
		const a = orderedRequestTokens[i];
		const b = orderedRequestTokens[i + 1];
		for (let j = 0; j + 1 < itemTokens.length; j++) {
			if (itemTokens[j] === a && itemTokens[j + 1] === b) {
				score += 2;
				matched.push(`${a} ${b}`);
				reasons.push(`phrase "${a} ${b}"`);
				break;
			}
		}
	}

	for (const token of requestTokens) {
		if (tagTokens.has(token)) {
			score += 3;
			matched.push(token);
			reasons.push(`tag "${token}"`);
		}
		if (nameTokens.has(token)) {
			score += 2;
			matched.push(token);
			reasons.push(`name "${token}"`);
		}
		if (descTokens.has(token)) {
			score += 1;
			matched.push(token);
		}
	}

	// Multi-word tag phrases appearing verbatim in the request score higher.
	const lowerReq = request.toLowerCase();
	for (const tag of tagTexts) {
		if (tag.includes(" ") && lowerReq.includes(tag)) {
			score += 4;
			matched.push(tag);
			reasons.push(`tag phrase "${tag}"`);
		}
	}

	return { item, score, matched: unique(matched), reasons: unique(reasons) };
}

/**
 * Deterministic shortlist: top-scored items for the request plus all active and
 * protected items. Used as a compact catalog retry when the full catalog prompt
 * fails (context limits, empty responses, etc.).
 */
export function shortlistCatalog(
	request: string,
	catalog: CatalogItem[],
	limit = 60,
): CatalogItem[] {
	const ordered = tokenize(request);
	const tokens = unique(ordered);
	const scored = catalog
		.map((item) => scoreItem(item, request, tokens, ordered))
		.sort((a, b) => b.score - a.score);
	const picked = new Map<string, CatalogItem>();
	for (const s of scored) {
		if (s.score <= 0) break;
		picked.set(s.item.id, s.item);
		if (picked.size >= limit) break;
	}
	for (const c of catalog) {
		if (c.active || c.protected) picked.set(c.id, c);
	}
	return catalog.filter((c) => picked.has(c.id));
}

export function confidenceFor(score: number): Confidence {
	if (score >= 4) return "high";
	if (score >= 2) return "medium";
	return "low";
}

export function summarizeRequirement(request: string, max = 80): string {
	const collapsed = request.replace(/\s+/g, " ").trim();
	if (collapsed.length <= max) return collapsed;
	return collapsed.slice(0, max - 1).trimEnd() + "…";
}

export function slugify(text: string, max = 48): string {
	const slug = text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, max)
		.replace(/-+$/g, "");
	return slug || "capability-gap";
}

export interface BuildPlanOptions {
	request: string;
	source?: FitPlan["source"];
	catalog: CatalogItem[];
	classifier?: ModelClassifier;
	/** Explicitly skip the model (e.g. /fit --quick); no fallback warning. */
	noModel?: boolean;
	/** Also review active capabilities and recommend ones to disable. */
	reviewActive?: boolean;
	now?: Date;
	threshold?: number;
	maxCandidates?: number;
}

function basePlan(options: {
	request: string;
	source: FitPlan["source"];
	catalog: CatalogItem[];
	now: Date;
}): FitPlan {
	return {
		request: options.request,
		source: options.source,
		items: [],
		gaps: [],
		snapshot: options.catalog.filter((c) => c.active).map((c) => c.id),
		generatedAt: options.now.toISOString(),
		mode: "deterministic",
	};
}

function sortItems(items: FitItem[]): FitItem[] {
	const order: Record<ItemAction, number> = { enable: 0, disable: 1, keep: 2 };
	return items.sort((a, b) => {
		if (a.action !== b.action) return order[a.action] - order[b.action];
		return a.name.localeCompare(b.name);
	});
}

function planFromSuggestion(
	base: FitPlan,
	suggestion: ModelSuggestion,
	catalog: CatalogItem[],
	reviewActive = false,
): FitPlan | undefined {
	const hasAny = (["enable", "disable", "keep", "gaps"] as const).some((key) =>
		Array.isArray((suggestion as Record<string, unknown>)[key]),
	);
	if (!hasAny) return undefined;

	const byId = new Map(catalog.map((c) => [c.id, c]));
	const items = new Map<string, FitItem>();
	const reasonFor = (id: string, fallback: string) =>
		suggestion.reasons?.[id]?.trim() || fallback;
	const confidenceForId = (id: string, fallback: Confidence) =>
		suggestion.confidence?.[id] ?? fallback;

	const pushItem = (item: FitItem) => {
		if (!items.has(item.id)) items.set(item.id, item);
	};

	for (const id of suggestion.enable ?? []) {
		const cat = byId.get(id);
		if (!cat || cat.active) continue;
		pushItem({
			id: cat.id,
			kind: cat.kind,
			name: cat.name,
			source: cat.source,
			active: false,
			action: "enable",
			selected: true,
			reason: reasonFor(id, "selected by model analysis"),
			confidence: confidenceForId(id, "medium"),
			protected: cat.protected,
			detail: cat.description,
		});
	}

	for (const id of suggestion.keep ?? []) {
		const cat = byId.get(id);
		if (!cat || !cat.active) continue;
		pushItem({
			id: cat.id,
			kind: cat.kind,
			name: cat.name,
			source: cat.source,
			active: true,
			action: "keep",
			selected: false,
			reason: reasonFor(id, "already active and relevant"),
			confidence: confidenceForId(id, "medium"),
			protected: cat.protected,
			detail: cat.description,
		});
	}

	for (const id of suggestion.disable ?? []) {
		const cat = byId.get(id);
		if (!cat || !cat.active || cat.protected) continue;
		if (items.get(id)?.action === "keep") continue; // keep wins over disable
		pushItem({
			id: cat.id,
			kind: cat.kind,
			name: cat.name,
			source: cat.source,
			active: true,
			action: "disable",
			// In review-active mode disables are recommendations only; the user
			// explicitly ticks them (or presses d to toggle all).
			selected: !reviewActive,
			reason: reasonFor(id, "active but unrelated to this request"),
			confidence: confidenceForId(id, "medium"),
			protected: cat.protected,
			detail: cat.description,
		});
	}

	const gaps: FitGap[] = [];
	const seen = new Set<string>();
	for (const g of suggestion.gaps ?? []) {
		const requirement = summarizeRequirement((g.requirement ?? "").trim());
		if (!requirement) continue;
		const key = requirement.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		const closest = g.closest && byId.has(g.closest) ? g.closest : undefined;
		gaps.push({
			id: `gap-${slugify(requirement)}`,
			requirement,
			closest,
			investigate: false,
		});
	}

	base.items = sortItems(Array.from(items.values()));
	base.gaps = gaps;
	base.mode = "model";
	return base;
}

function splitRequirementClauses(request: string): string[] {
	const parts = request.split(
		/[,;.\n]+|\b(?:and then|then|and|with|plus|also)\b/i,
	);
	const out: string[] = [];
	for (const part of parts) {
		let cleaned = part.replace(/\s+/g, " ").trim();
		cleaned = cleaned.replace(/^(?:then|and|with|also|plus)\s+/i, "");
		cleaned = cleaned.replace(/^(?:a|an|the)\s+/i, "");
		cleaned = cleaned.trim();
		if (!cleaned) continue;
		if (tokenize(cleaned).length === 0) continue;
		out.push(cleaned);
	}
	return unique(out);
}

function deterministicPlan(
	base: FitPlan,
	trimmed: string,
	catalog: CatalogItem[],
	threshold: number,
	reviewActive = false,
): FitPlan {
	const orderedRequestTokens = tokenize(trimmed);
	const requestTokens = unique(orderedRequestTokens);
	const scored = catalog.map((item) =>
		scoreItem(item, trimmed, requestTokens, orderedRequestTokens),
	);

	const matched = scored
		.filter((s) => s.score >= threshold)
		.sort((a, b) => b.score - a.score);

	const items: FitItem[] = [];
	// Cap deterministic proposals so broad requests don't flood the review.
	const matchedEnable = matched.filter((s) => !s.item.active).slice(0, 8);
	const matchedKeep = matched.filter((s) => s.item.active).slice(0, 6);
	for (const s of [...matchedEnable, ...matchedKeep]) {
		const item = s.item;
		if (item.active) {
			items.push({
				id: item.id,
				kind: item.kind,
				name: item.name,
				source: item.source,
				active: true,
				action: "keep",
				selected: false,
				reason: `already active and relevant (${s.reasons.slice(0, 2).join(", ") || "matches request"})`,
				confidence: confidenceFor(s.score),
				protected: item.protected,
				detail: item.description,
			});
		} else {
			items.push({
				id: item.id,
				kind: item.kind,
				name: item.name,
				source: item.source,
				active: false,
				action: "enable",
				selected: true,
				reason: s.reasons.length
					? `matches request (${s.reasons.slice(0, 3).join(", ")})`
					: "matches request",
				confidence: confidenceFor(s.score),
				protected: item.protected,
				detail: item.description,
			});
		}
	}

	// Optional review-active mode: recommend turning off active, unprotected
	// capabilities that have no relevance to this request.
	if (reviewActive) {
		const already = new Set(items.map((i) => i.id));
		const disableCandidates = scored
			.filter(
				(s) =>
					s.item.active &&
					!s.item.protected &&
					s.score === 0 &&
					!already.has(s.item.id),
			)
			.sort((a, b) => a.item.name.localeCompare(b.item.name))
			.slice(0, 8);
		for (const s of disableCandidates) {
			items.push({
				id: s.item.id,
				kind: s.item.kind,
				name: s.item.name,
				source: s.item.source,
				active: true,
				action: "disable",
				selected: false,
				reason: "active but unrelated to this request (review-active)",
				confidence: "low",
				protected: false,
				detail: s.item.description,
			});
		}
	}

	// Requirement-level gaps: check each clause independently. A clause with no
	// catalog item clearing the threshold becomes a gap.
	const gaps: FitGap[] = [];
	const seenGaps = new Set<string>();
	const clauses = splitRequirementClauses(trimmed);
	for (const clause of clauses.length ? clauses : [trimmed]) {
		const ordered = tokenize(clause);
		if (ordered.length === 0) continue;
		const tokens = unique(ordered);
		const clauseScored = catalog
			.map((item) => scoreItem(item, clause, tokens, ordered))
			.sort((a, b) => b.score - a.score);
		const best = clauseScored[0];
		if (best && best.score >= threshold) continue;
		const requirement = summarizeRequirement(clause);
		const key = requirement.toLowerCase();
		if (!requirement || seenGaps.has(key)) continue;
		seenGaps.add(key);
		gaps.push({
			id: `gap-${slugify(requirement)}`,
			requirement,
			closest: best && best.score > 0 ? best.item.id : undefined,
			investigate: false,
		});
	}

	base.items = sortItems(items);
	base.gaps = gaps;
	base.mode = "deterministic";
	return base;
}

export async function buildPlan(options: BuildPlanOptions): Promise<FitPlan> {
	const {
		request,
		catalog,
		classifier,
		noModel = false,
		reviewActive = false,
		now = new Date(),
		threshold = 3,
	} = options;
	const source = options.source ?? (request.trim() ? "arg" : "empty");
	const base = basePlan({ request, source, catalog, now });

	const trimmed = request.trim();
	if (!trimmed) return base;

	if (noModel) {
		return deterministicPlan(base, trimmed, catalog, threshold, reviewActive);
	}

	if (!classifier) {
		base.modelError = "no model configured";
		return deterministicPlan(base, trimmed, catalog, threshold, reviewActive);
	}

	try {
		const suggestion = await classifier({ request: trimmed, catalog, reviewActive });
		if (suggestion) {
			const plan = planFromSuggestion(base, suggestion, catalog, reviewActive);
			if (plan) return plan;
			base.modelError = "model returned no usable plan";
		} else {
			base.modelError = "model returned no plan";
		}
	} catch (err) {
		base.modelError = err instanceof Error ? err.message : String(err);
	}

	return deterministicPlan(base, trimmed, catalog, threshold, reviewActive);
}

/**
 * Validate that a plan is safe to apply: known ids only and protected items
 * are never disabled.
 */
export function validatePlan(
	plan: FitPlan,
	catalog: CatalogItem[],
): { ok: boolean; errors: string[] } {
	const errors: string[] = [];
	const byId = new Map(catalog.map((c) => [c.id, c]));
	for (const item of plan.items) {
		const cat = byId.get(item.id);
		if (!cat) {
			errors.push(`unknown item: ${item.id}`);
			continue;
		}
		if (item.action === "disable" && (cat.protected || item.protected)) {
			errors.push(`refusing to disable protected item: ${item.id}`);
		}
	}
	return { ok: errors.length === 0, errors };
}
