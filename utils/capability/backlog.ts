/**
 * Capability Backlog
 *
 * Stores future capability ideas as markdown files under agent-git/backlog/,
 * outside what /system scans. Supports stub creation, research proposals,
 * status cycling, index regeneration, and promoting an idea to an inactive
 * scaffold under agent-git/building/.
 */

import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { defaultPaths } from "./core.ts";
import { parseFrontmatter } from "./catalog.ts";
import { slugify } from "./planner.ts";

export type BacklogKind = "skill" | "extension" | "both" | "mcp";
export type BacklogStatus =
	| "idea"
	| "researching"
	| "ready"
	| "building"
	| "rejected"
	| "shipped";

export const BACKLOG_STATUSES: BacklogStatus[] = [
	"idea",
	"researching",
	"ready",
	"building",
	"rejected",
	"shipped",
];

export const BACKLOG_KIND_DIRS: Record<BacklogKind, string> = {
	skill: "skills",
	extension: "extensions",
	both: "both",
	mcp: "mcp",
};

export interface BacklogItem {
	id: string;
	slug: string;
	kind: BacklogKind;
	status: BacklogStatus;
	title: string;
	created: string;
	request: string;
	tags: string[];
	body: string;
	path: string;
	/** Set when the file could not be parsed cleanly. */
	error?: string;
}

export interface BacklogOptions {
	root?: string;
	agentGit?: string;
	buildingRoot?: string;
}

function resolveRoot(options: BacklogOptions = {}): string {
	const agentGit = options.agentGit ?? defaultPaths().agentGit;
	return options.root ?? join(agentGit, "backlog");
}

function resolveBuildingRoot(options: BacklogOptions = {}): string {
	const agentGit = options.agentGit ?? defaultPaths().agentGit;
	return options.buildingRoot ?? join(agentGit, "building");
}

export function backlogPathFor(
	root: string,
	kind: BacklogKind,
	slug: string,
): string {
	return join(root, BACKLOG_KIND_DIRS[kind], `${slug}.md`);
}

function atomicWrite(path: string, content: string): void {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true });
	const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
	try {
		writeFileSync(tmp, content, "utf-8");
		renameSync(tmp, path);
	} catch (err) {
		try {
			rmSync(tmp, { force: true });
		} catch {
			// ignore cleanup failure
		}
		throw err;
	}
}

function serializeScalar(value: string): string {
	if (value === "") return '""';
	if (/^[A-Za-z0-9_./-]+$/.test(value) && !/^(true|false|null|~)$/i.test(value)) {
		return value;
	}
	return JSON.stringify(value);
}

function serializeFrontmatter(item: {
	id: string;
	kind: BacklogKind;
	status: BacklogStatus;
	title: string;
	created: string;
	request: string;
	tags: string[];
}): string {
	const lines = [
		"---",
		`id: ${serializeScalar(item.id)}`,
		`kind: ${item.kind}`,
		`status: ${item.status}`,
		`title: ${serializeScalar(item.title)}`,
		`created: ${serializeScalar(item.created)}`,
		`request: ${serializeScalar(item.request)}`,
		`tags: ${JSON.stringify(item.tags)}`,
		"---",
	];
	return lines.join("\n");
}

function parseTags(raw: string | undefined): string[] {
	if (!raw) return [];
	const trimmed = raw.trim();
	if (trimmed.startsWith("[")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) return parsed.map(String);
		} catch {
			// fall through to comma split
		}
		return trimmed
			.slice(1, -1)
			.split(",")
			.map((s) => s.trim().replace(/^["']|["']$/g, ""))
			.filter(Boolean);
	}
	return trimmed
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

function normalizeKind(raw: string | undefined): BacklogKind {
	const k = (raw ?? "").trim().toLowerCase();
	if (k === "extension" || k === "extensions") return "extension";
	if (k === "both") return "both";
	if (k === "mcp") return "mcp";
	return "skill";
}

function normalizeStatus(raw: string | undefined): BacklogStatus {
	const s = (raw ?? "").trim().toLowerCase();
	return (BACKLOG_STATUSES as string[]).includes(s)
		? (s as BacklogStatus)
		: "idea";
}

export function parseBacklogFile(path: string, raw: string): BacklogItem {
	const slug = path.split("/").pop()!.replace(/\.md$/, "");
	const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
	if (!fmMatch) {
		return {
			id: slug,
			slug,
			kind: "skill",
			status: "idea",
			title: slug,
			created: "",
			request: "",
			tags: [],
			body: raw,
			path,
			error: "invalid frontmatter",
		};
	}
	const fm = parseFrontmatter(raw);
	const body = raw.slice(fmMatch[0].length).replace(/^\s*\n/, "");
	if (!fm.title && !fm.id) {
		return {
			id: slug,
			slug,
			kind: normalizeKind(fm.kind),
			status: normalizeStatus(fm.status),
			title: slug,
			created: fm.created ?? "",
			request: fm.request ?? "",
			tags: parseTags(fm.tags),
			body,
			path,
			error: "invalid frontmatter",
		};
	}
	return {
		id: fm.id || slug,
		slug,
		kind: normalizeKind(fm.kind),
		status: normalizeStatus(fm.status),
		title: fm.title || slug,
		created: fm.created ?? "",
		request: fm.request ?? "",
		tags: parseTags(fm.tags),
		body,
		path,
	};
}

export function readBacklogItem(path: string): BacklogItem | undefined {
	try {
		if (!existsSync(path)) return undefined;
		return parseBacklogFile(path, readFileSync(path, "utf-8"));
	} catch {
		return undefined;
	}
}

/** List all backlog items (including malformed ones, marked with error). */
export function listBacklog(options: BacklogOptions = {}): BacklogItem[] {
	const root = resolveRoot(options);
	const items: BacklogItem[] = [];
	if (!existsSync(root)) return items;

	for (const kindDir of Object.values(BACKLOG_KIND_DIRS)) {
		const dir = join(root, kindDir);
		if (!existsSync(dir)) continue;
		let names: string[];
		try {
			names = readdirSync(dir).filter((n) => n.endsWith(".md"));
		} catch {
			continue;
		}
		for (const name of names.sort()) {
			const path = join(dir, name);
			try {
				items.push(parseBacklogFile(path, readFileSync(path, "utf-8")));
			} catch (err) {
				items.push({
					id: name.replace(/\.md$/, ""),
					slug: name.replace(/\.md$/, ""),
					kind: "skill",
					status: "idea",
					title: name,
					created: "",
					request: "",
					tags: [],
					body: "",
					path,
					error: err instanceof Error ? err.message : "unreadable",
				});
			}
		}
	}
	items.sort((a, b) => {
		if (a.created !== b.created) return b.created.localeCompare(a.created);
		return a.title.localeCompare(b.title);
	});
	return items;
}

export function findBacklogItem(
	query: string,
	options: BacklogOptions = {},
): BacklogItem | undefined {
	const q = query.trim().toLowerCase();
	return listBacklog(options).find(
		(item) =>
			item.id.toLowerCase() === q ||
			item.slug.toLowerCase() === q ||
			item.title.toLowerCase() === q,
	);
}

export function renderBacklogFile(item: {
	id: string;
	kind: BacklogKind;
	status: BacklogStatus;
	title: string;
	created: string;
	request: string;
	tags: string[];
	body: string;
}): string {
	const fm = serializeFrontmatter(item);
	const body = item.body.endsWith("\n") ? item.body : `${item.body}\n`;
	return `${fm}\n${body}`;
}

export function stubBody(requirement: string): string {
	return [
		"## Requirement / gap",
		requirement.trim() || "_Not recorded._",
		"",
		"## Options found (links + verdict)",
		"_Pending research._",
		"",
		"## Recommendation",
		"_Pending research._",
		"",
		"## Design sketch",
		"_Pending research._",
		"",
		"## Open questions",
		"_Pending research._",
		"",
	].join("\n");
}

export interface CreateStubInput {
	title?: string;
	requirement: string;
	kind?: BacklogKind;
	status?: BacklogStatus;
	request?: string;
	tags?: string[];
	slug?: string;
	created?: string;
}

export interface CreateStubResult {
	item: BacklogItem;
	created: boolean;
}

/**
 * Create a backlog stub for a gap, or return the existing item with the same
 * slug (dedupe). Existing item's request/status are not overwritten unless it
 * was still an untouched idea.
 */
export function createBacklogStub(
	input: CreateStubInput,
	options: BacklogOptions = {},
): CreateStubResult {
	const root = resolveRoot(options);
	const requirement = input.requirement.trim();
	const title = (input.title ?? requirement.split(/\n/)[0] ?? "Capability gap").trim();
	const slug = input.slug ?? slugify(title || requirement);
	const kind = input.kind ?? "skill";
	const path = backlogPathFor(root, kind, slug);

	const existing = readBacklogItem(path);
	if (existing && !existing.error) {
		return { item: existing, created: false };
	}

	const created = input.created ?? new Date().toISOString();
	const status = input.status ?? "idea";
	const request = input.request ?? requirement;
	const item = {
		id: slug,
		kind,
		status,
		title,
		created,
		request,
		tags: input.tags ?? [],
		body: stubBody(requirement),
	};
	atomicWrite(path, renderBacklogFile(item));
	regenerateBacklogIndex(options);
	const saved = readBacklogItem(path)!;
	return { item: saved, created: true };
}

/** Write a complete (or updated) backlog item atomically. */
export function saveBacklogItem(
	item: Omit<BacklogItem, "path" | "slug"> & { slug?: string },
	options: BacklogOptions = {},
): BacklogItem {
	const root = resolveRoot(options);
	const slug = item.slug ?? item.id ?? slugify(item.title);
	const path = backlogPathFor(root, item.kind, slug);
	atomicWrite(
		path,
		renderBacklogFile({
			id: item.id || slug,
			kind: item.kind,
			status: item.status,
			title: item.title,
			created: item.created || new Date().toISOString(),
			request: item.request,
			tags: item.tags,
			body: item.body,
		}),
	);
	regenerateBacklogIndex(options);
	return readBacklogItem(path)!;
}

export function nextBacklogStatus(status: BacklogStatus): BacklogStatus {
	const idx = BACKLOG_STATUSES.indexOf(status);
	if (idx === -1) return "idea";
	return BACKLOG_STATUSES[(idx + 1) % BACKLOG_STATUSES.length];
}

export function updateBacklogStatus(
	query: string,
	status: BacklogStatus,
	options: BacklogOptions = {},
): BacklogItem | undefined {
	const existing = findBacklogItem(query, options);
	if (!existing) return undefined;
	const updated = saveBacklogItem({ ...existing, status }, options);
	return updated;
}

/** Regenerate backlog/README.md from all valid items. */
export function regenerateBacklogIndex(options: BacklogOptions = {}): string {
	const root = resolveRoot(options);
	const items = listBacklog(options).filter((i) => !i.error);
	const lines = [
		"# Capability Backlog",
		"",
		"Future skills, extensions, and MCP ideas. Generated index — edit the item files, not this file.",
		"",
	];
	if (items.length === 0) {
		lines.push("_No ideas yet._", "");
	} else {
		lines.push("| Status | Kind | Title | Created |", "|---|---|---|---|");
		for (const item of items) {
			const rel = `${BACKLOG_KIND_DIRS[item.kind]}/${item.slug}.md`;
			lines.push(
				`| ${item.status} | ${item.kind} | [${item.title.replace(/\|/g, "\\|")}](${rel}) | ${item.created.slice(0, 10)} |`,
			);
		}
		lines.push("");
	}
	const path = join(root, "README.md");
	atomicWrite(path, lines.join("\n"));
	return path;
}

function scaffoldSkill(slug: string, item: BacklogItem, buildingRoot: string): string {
	const dir = join(buildingRoot, "skills", slug);
	const file = join(dir, "SKILL.md");
	mkdirSync(dir, { recursive: true });
	if (!existsSync(file)) {
		const description = item.title.replace(/"/g, "'");
		writeFileSync(
			file,
			`---\nname: ${slug}\ndescription: "${description}"\n---\n\n# ${item.title}\n\n## When to use\n\n_TODO_\n\n## Workflow\n\n_TODO_\n\n## Notes\n\nPromoted from backlog item \`${item.id}\` (${item.path}).\n`,
			"utf-8",
		);
	}
	return file;
}

function scaffoldExtension(slug: string, item: BacklogItem, buildingRoot: string): string {
	const dir = join(buildingRoot, "extensions", slug);
	const file = join(dir, "index.ts");
	mkdirSync(dir, { recursive: true });
	if (!existsSync(file)) {
		writeFileSync(
			file,
			`/**\n * ${item.title}\n *\n * Draft extension promoted from backlog item \`${item.id}\`.\n * Not active until enabled via /system.\n */\n\nimport type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\n\nexport default function ${slug.replace(/[^A-Za-z0-9]/g, "_") || "draftExtension"}(_pi: ExtensionAPI) {\n\t// TODO: implement\n}\n`,
			"utf-8",
		);
	}
	return file;
}

export interface PromoteResult {
	ok: boolean;
	path?: string;
	paths?: string[];
	reason?: string;
}

/**
 * Scaffold an inactive draft under agent-git/building/ (never symlinked, not
 * scanned by /system).
 */
export function promoteBacklogItem(
	query: string,
	options: BacklogOptions = {},
): PromoteResult {
	const item = findBacklogItem(query, options);
	if (!item) return { ok: false, reason: `backlog item not found: ${query}` };
	if (item.error) return { ok: false, reason: `backlog item is malformed: ${item.error}` };

	const buildingRoot = resolveBuildingRoot(options);
	const slug = item.slug;
	const paths: string[] = [];

	if (item.kind === "skill" || item.kind === "both") {
		paths.push(scaffoldSkill(slug, item, buildingRoot));
	}
	if (item.kind === "extension" || item.kind === "both") {
		paths.push(scaffoldExtension(slug, item, buildingRoot));
	}
	if (item.kind === "mcp") {
		const dir = join(buildingRoot, "mcp", slug);
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "README.md");
		if (!existsSync(file)) {
			writeFileSync(
				file,
				`# ${item.title}\n\nMCP server idea promoted from backlog item \`${item.id}\`.\n\n_TODO: choose server or implementation._\n`,
				"utf-8",
			);
		}
		paths.push(file);
	}

	if (paths.length === 0) {
		return { ok: false, reason: "nothing to scaffold for this item" };
	}
	return { ok: true, path: paths[0], paths };
}
