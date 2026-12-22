/**
 * Gap Research Helper
 *
 * Investigates a capability gap online and drafts a backlog proposal. It never
 * installs, scaffolds, or enables anything — it only writes a backlog note.
 *
 * Search and model calls are injected so the flow is testable and so the
 * extension can supply pi-ai's complete() and the web-search/brave-search
 * skill scripts.
 */

import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { homedir } from "node:os";
import {
	listBacklog,
	saveBacklogItem,
	backlogPathFor,
	type BacklogItem,
	type BacklogKind,
	type BacklogOptions,
	type BacklogStatus,
} from "./backlog.ts";
import { defaultPaths } from "./core.ts";
import { extractJsonCandidates } from "./json.ts";
import { slugify, summarizeRequirement } from "./planner.ts";

const execFileAsync = promisify(execFile);

export interface SearchResult {
	title: string;
	url: string;
	snippet: string;
}

export interface ResearchOption {
	name: string;
	url?: string;
	verdict: "install" | "adapt" | "build" | "mcp" | "unknown";
	note?: string;
}

export interface ResearchDraft {
	kind: BacklogKind;
	title: string;
	options: ResearchOption[];
	recommendation: string;
	design: string;
	openQuestions: string[];
}

export interface ResearchStage {
	stage: "local" | "search" | "draft" | "save";
	message: string;
}

export interface ResearchDeps {
	search: (query: string, signal?: AbortSignal) => Promise<SearchResult[]>;
	complete: (args: {
		system: string;
		user: string;
		signal?: AbortSignal;
	}) => Promise<string>;
	now?: () => Date;
}

export interface ResearchGap {
	id?: string;
	requirement: string;
	closest?: string;
}

export interface RunResearchOptions {
	gap: ResearchGap;
	deps?: Partial<ResearchDeps>;
	signal?: AbortSignal;
	onStage?: (stage: ResearchStage) => void;
	backlog?: BacklogOptions;
	/** Existing catalog items near the gap, to avoid proposing duplicates. */
	related?: Array<{ id: string; name: string; description: string }>;
}

export interface ResearchOutcome {
	cancelled?: boolean;
	item?: BacklogItem;
	draft?: ResearchDraft;
	searchResults?: SearchResult[];
	searchErrors?: string[];
	/** Non-fatal issue (e.g. model unavailable, search-only draft saved). */
	warning?: string;
	error?: string;
}

function aborted(signal?: AbortSignal): boolean {
	return Boolean(signal?.aborted);
}

/** Parse the markdown output of brave-search/search.js into result records. */
export function parseSearchResults(output: string): SearchResult[] {
	const results: SearchResult[] = [];
	const blocks = output.split(/\n?---\s*Result\s+\d+\s*---\n?/);
	for (const block of blocks) {
		if (!block.trim()) continue;
		const title = /^Title:\s*(.+)$/m.exec(block)?.[1]?.trim() ?? "";
		const url = /^Link:\s*(.+)$/m.exec(block)?.[1]?.trim() ?? "";
		const snippet = /^Snippet:\s*([\s\S]*?)(?=\n[A-Z][a-z]+:|\n*$)/m.exec(block)?.[1]
			?.replace(/\s+/g, " ")
			.trim() ?? "";
		if (!url) continue;
		results.push({
			title: title.replace(/<\/?strong>/g, "") || url,
			url,
			snippet: snippet.replace(/<\/?strong>/g, ""),
		});
	}
	return results;
}

function resolveSearchScripts(): {
	brave?: string;
	webSearch?: string;
} {
	const home = process.env.HOME || homedir();
	const agentSkills = join(home, ".pi", "agent", "skills");
	const brave = join(agentSkills, "brave-search", "search.js");
	const webSearch = join(agentSkills, "web-search", "scripts", "search.js");
	return {
		brave: existsSync(brave) ? brave : undefined,
		webSearch: existsSync(webSearch) ? webSearch : undefined,
	};
}

async function runSearchScript(
	script: string,
	query: string,
	signal?: AbortSignal,
): Promise<SearchResult[]> {
	const { stdout } = await execFileAsync(
		process.execPath,
		[script, query, "-n", "5"],
		{
			cwd: dirname(script),
			timeout: 60_000,
			maxBuffer: 4 * 1024 * 1024,
			signal,
		},
	);
	return parseSearchResults(String(stdout));
}

/** Default online search: brave-search when configured, else web-search. */
export async function defaultSearch(
	query: string,
	signal?: AbortSignal,
): Promise<SearchResult[]> {
	const { brave, webSearch } = resolveSearchScripts();
	if (brave && process.env.BRAVE_API_KEY) {
		return runSearchScript(brave, query, signal);
	}
	if (webSearch) {
		return runSearchScript(webSearch, query, signal);
	}
	return [];
}

function draftPrompt(input: {
	gap: ResearchGap;
	searchResults: SearchResult[];
	searchErrors: string[];
	related: Array<{ id: string; name: string; description: string }>;
}): { system: string; user: string } {
	const system = [
		"You are a capability architect for the pi coding agent.",
		"Decide whether a missing capability should become a pi skill, a pi extension, both, or an MCP server.",
		"",
		"Background:",
		"- A pi skill is a folder with SKILL.md (YAML frontmatter name/description + workflow instructions). It teaches knowledge and procedures; it adds no new tools or commands.",
		"- A pi extension is a TypeScript module exporting a default function receiving ExtensionAPI. It can register tools, slash commands, event handlers, UI components, providers, and MCP servers.",
		"- An MCP server can supply external tools without writing an extension.",
		"- Prefer installing or adapting an existing project when a good one exists.",
		"",
		"Return ONLY a JSON object with this exact shape:",
		"{",
		'  "kind": "skill" | "extension" | "both" | "mcp",',
		'  "title": "short title for the proposal",',
		'  "options": [{ "name": "...", "url": "https://...", "verdict": "install" | "adapt" | "build" | "mcp", "note": "one line" }],',
		'  "recommendation": "markdown text explaining the recommended approach, why, and rough effort",',
		'  "design": "markdown text with a rough design sketch (tools/commands/hooks/data/permissions)",',
		'  "openQuestions": ["question 1", "question 2"]',
		"}",
		"If web results are empty or failed, say so and rely on general knowledge; do not invent URLs.",
	].join("\n");

	const lines = [
		`Requirement / gap: ${input.gap.requirement}`,
		input.gap.closest ? `Closest installed capability: ${input.gap.closest}` : "",
		"",
		"Related installed capabilities (avoid proposing duplicates):",
		...(input.related.length
			? input.related.map((r) => `- ${r.id}: ${r.name} — ${r.description.slice(0, 140)}`)
			: ["- (none)"]),
		"",
		"Web search results:",
		...(input.searchResults.length
			? input.searchResults.map(
					(r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet.slice(0, 240)}`,
				)
			: ["- (no results)"]),
		...(input.searchErrors.length
			? ["", "Search errors:", ...input.searchErrors.map((e) => `- ${e}`)]
			: []),
	];
	return { system, user: lines.filter((l) => l !== undefined).join("\n") };
}

function normalizeVerdict(v: unknown): ResearchOption["verdict"] {
	const s = String(v ?? "").toLowerCase();
	if (s === "install" || s === "adapt" || s === "build" || s === "mcp") return s;
	return "unknown";
}

function normalizeKind(v: unknown): BacklogKind {
	const s = String(v ?? "").toLowerCase();
	if (s === "extension" || s === "both" || s === "mcp" || s === "skill") return s;
	return "skill";
}

/** Turn model text into a validated draft, falling back to raw text on bad JSON. */
export function parseResearchDraft(
	text: string,
	fallback: {
		requirement: string;
		searchResults: SearchResult[];
	},
): ResearchDraft {
	let parsed: Record<string, unknown> | undefined;
	for (const cand of [...extractJsonCandidates(text)].reverse()) {
		if (!cand || typeof cand !== "object" || Array.isArray(cand)) continue;
		const obj = cand as Record<string, unknown>;
		const inner =
			obj.proposal && typeof obj.proposal === "object"
				? (obj.proposal as Record<string, unknown>)
				: obj.draft && typeof obj.draft === "object"
					? (obj.draft as Record<string, unknown>)
					: obj;
		if (
			"recommendation" in inner ||
			"kind" in inner ||
			"options" in inner ||
			"design" in inner ||
			"title" in inner
		) {
			parsed = inner;
			break;
		}
	}
	const title =
		typeof parsed?.title === "string" && parsed.title.trim()
			? parsed.title.trim()
			: summarizeRequirement(fallback.requirement, 60);

	if (parsed) {
		const options: ResearchOption[] = Array.isArray(parsed.options)
			? parsed.options
					.filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
					.map((o) => ({
						name: String(o.name ?? "Option"),
						url: typeof o.url === "string" && o.url ? o.url : undefined,
						verdict: normalizeVerdict(o.verdict),
						note: typeof o.note === "string" ? o.note : undefined,
					}))
			: [];
		const oq = parsed.openQuestions ?? parsed.open_questions;
		const openQuestions = Array.isArray(oq)
			? oq.map(String).filter(Boolean)
			: [];
		return {
			kind: normalizeKind(parsed.kind),
			title,
			options,
			recommendation:
				typeof parsed.recommendation === "string" ? parsed.recommendation : text.trim(),
			design: typeof parsed.design === "string" ? parsed.design : "",
			openQuestions,
		};
	}

	// Unstructured fallback: keep the model text as the recommendation and
	// list search results as raw options.
	return {
		kind: /\bextension\b|\btool\b|\bcommand\b/i.test(text) ? "extension" : "skill",
		title,
		options: fallback.searchResults.map((r) => ({
			name: r.title,
			url: r.url,
			verdict: "unknown" as const,
			note: r.snippet.slice(0, 160),
		})),
		recommendation: text.trim(),
		design: "",
		openQuestions: [],
	};
}

/**
 * Draft built without a model from search results, so research still produces a
 * useful backlog note when model synthesis is unavailable.
 */
export function fallbackDraft(
	requirement: string,
	searchResults: SearchResult[],
	reason: string,
): ResearchDraft {
	const lower = `${requirement} ${searchResults.map((r) => r.title).join(" ")}`.toLowerCase();
	const kind: BacklogKind =
		/mcp server|\bmcp\b/.test(lower)
			? "mcp"
			: /extension|\btool\b|\bcommand\b/.test(lower)
				? "extension"
				: "skill";
	return {
		kind,
		title: summarizeRequirement(requirement, 60),
		options: searchResults.map((r) => ({
			name: r.title,
			url: r.url,
			verdict: "unknown" as const,
			note: r.snippet.slice(0, 160),
		})),
		recommendation:
			`Automatic model synthesis was unavailable (${reason}). ` +
			(searchResults.length
				? "The search results above are listed for manual review; install, adapt, or build based on them."
				: "No search results were available either; review the requirement manually."),
		design: "",
		openQuestions: [
			"Review the options above and decide whether to install an existing option, adapt one, or build a skill/extension.",
		],
	};
}

export function renderResearchBody(
	requirement: string,
	draft: ResearchDraft,
	meta: { searchErrors?: string[] } = {},
): string {
	const optionsLines = draft.options.length
		? draft.options.map((o) => {
				const link = o.url ? `[${o.url}](${o.url})` : "no link";
				const note = o.note ? ` — ${o.note}` : "";
				return `- **${o.name}** — ${link} · ${o.verdict}${note}`;
			})
		: ["- No existing option found; building custom looks reasonable."];

	const errors =
		meta.searchErrors && meta.searchErrors.length
			? ["", "> Web search issues: " + meta.searchErrors.join("; ")]
			: [];

	return [
		"## Requirement / gap",
		requirement.trim() || "_Not recorded._",
		"",
		"## Options found (links + verdict)",
		...optionsLines,
		...errors,
		"",
		"## Recommendation",
		draft.recommendation.trim() || "_Not recorded._",
		"",
		"## Design sketch",
		draft.design.trim() || "_Not recorded._",
		"",
		"## Open questions",
		...(draft.openQuestions.length
			? draft.openQuestions.map((q) => `- ${q}`)
			: ["- (none)"]),
		"",
	].join("\n");
}

/**
 * Research a gap and write a backlog proposal. Cancellation leaves the backlog
 * untouched; only the final atomic save writes a file.
 */
export async function runResearch(
	options: RunResearchOptions,
): Promise<ResearchOutcome> {
	const { gap, signal, onStage, backlog: backlogOptions } = options;
	const now = options.deps?.now ?? (() => new Date());
	const complete = options.deps?.complete;
	const search = options.deps?.search ?? defaultSearch;

	const requirement = gap.requirement.trim();
	if (!requirement) return { error: "empty gap requirement" };

	onStage?.({ stage: "local", message: "Checking local catalog and backlog" });

	const existingBacklog = listBacklog(backlogOptions);
	const slugCandidate = slugify(requirement);
	const existing =
		existingBacklog.find(
			(b) =>
				(gap.id && (b.id === gap.id || b.slug === gap.id.replace(/^gap-/, ""))) ||
				b.slug === slugCandidate ||
				b.title.toLowerCase() === requirement.toLowerCase(),
		) ?? undefined;

	if (aborted(signal)) return { cancelled: true };

	// ── Web search (sequential; shared browser tab safe) ────────────────
	onStage?.({ stage: "search", message: "Searching npm, GitHub, and pi packages" });
	const queries = [
		`${requirement} pi coding agent skill extension`,
		`${requirement} npm OR github OR "MCP server"`,
	];
	const searchResults: SearchResult[] = [];
	const searchErrors: string[] = [];
	for (const query of queries) {
		if (aborted(signal)) return { cancelled: true };
		try {
			const results = await search(query, signal);
			for (const r of results) {
				if (!searchResults.some((x) => x.url === r.url)) searchResults.push(r);
			}
		} catch (err) {
			if (aborted(signal)) return { cancelled: true };
			searchErrors.push(err instanceof Error ? err.message : String(err));
		}
	}
	if (aborted(signal)) return { cancelled: true };

	// ── Draft proposal ───────────────────────────────────────────────────
	onStage?.({ stage: "draft", message: "Drafting proposal" });
	let draft: ResearchDraft;
	let warning: string | undefined;
	let status: BacklogStatus = "ready";

	if (!complete) {
		warning = "model completion is not configured";
		draft = fallbackDraft(requirement, searchResults, warning);
		status = "idea";
	} else {
		const prompt = draftPrompt({
			gap,
			searchResults,
			searchErrors,
			related: options.related ?? [],
		});
		try {
			const text = await complete({ ...prompt, signal });
			if (aborted(signal)) return { cancelled: true };
			draft = parseResearchDraft(text, { requirement, searchResults });
		} catch (err) {
			if (aborted(signal)) return { cancelled: true };
			warning = `model call failed: ${err instanceof Error ? err.message : String(err)}`;
			draft = fallbackDraft(requirement, searchResults, warning);
			status = "idea";
		}
	}
	if (aborted(signal)) return { cancelled: true };

	// ── Save ─────────────────────────────────────────────────────────────
	onStage?.({ stage: "save", message: "Saving proposal to backlog" });
	try {
		const created = existing?.created || now().toISOString();
		const kind = draft.kind;
		const slug = existing?.slug ?? slugCandidate;
		const body = renderResearchBody(requirement, draft, { searchErrors });
		const item = saveBacklogItem(
			{
				id: existing?.id ?? slug,
				slug,
				kind,
				status,
				title: draft.title || existing?.title || summarizeRequirement(requirement, 60),
				created,
				request: existing?.request || requirement,
				tags: existing?.tags ?? [],
				body,
			},
			backlogOptions,
		);
		// If the existing stub lived in a different kind directory, remove it
		// so we don't leave a duplicate behind.
		if (existing && existing.path !== item.path) {
			try {
				rmSync(existing.path, { force: true });
			} catch {
				// best effort cleanup
			}
		}
		onStage?.({ stage: "save", message: "Proposal saved" });
		return { item, draft, searchResults, searchErrors, warning };
	} catch (err) {
		return {
			error: `could not save proposal: ${err instanceof Error ? err.message : String(err)}`,
			searchResults,
			searchErrors,
		};
	}
}

/** Path a proposal will be saved to (useful for UI hints). */
export function previewBacklogPath(
	gap: ResearchGap,
	kind: BacklogKind,
	options: BacklogOptions = {},
): string {
	const root =
		options.root ?? join(options.agentGit ?? defaultPaths().agentGit, "backlog");
	const slug = slugify(gap.requirement);
	return backlogPathFor(root, kind, slug);
}
