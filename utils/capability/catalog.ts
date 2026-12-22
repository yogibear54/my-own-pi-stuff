/**
 * Capability Catalog
 *
 * Scans all installed skills and extensions (active and inactive, including
 * third-party skills) into a single list with descriptions, tags, and active
 * state. Metadata for extensions comes from catalog.json, with a fallback to
 * the file's header comment or README.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	buildCategories,
	defaultPaths,
	getItems,
	isActive,
	type CapabilityPaths,
	type Category,
} from "./core.ts";

export type CapabilityKind = "skill" | "extension";

export interface CatalogItem {
	id: string;
	kind: CapabilityKind;
	/** Display name (skill name from SKILL.md or extension base name). */
	name: string;
	/** Path relative to the category source dir (e.g. "web-browser", "code-nav"). */
	relPath: string;
	/** Absolute source path in agent-git or a third-party skills dir. */
	source: string;
	/** Absolute symlink target under ~/.pi/agent. */
	target: string;
	/** Category name from the shared core (e.g. "Skills", "Extensions"). */
	category: string;
	/** Relative skill group (parent path) if nested. */
	group?: string;
	active: boolean;
	description: string;
	tags: string[];
	when?: string;
	protected: boolean;
	/** Present for third-party skills. */
	provider?: string;
}

export interface ExtensionMeta {
	description?: string;
	tags?: string[];
	when?: string;
	protected?: boolean;
}

export interface CatalogFile {
	version?: number;
	protected?: string[];
	extensions?: Record<string, ExtensionMeta>;
}

const DEFAULT_PROTECTED = ["system-manager", "tools", "capability-fit", "notify"];

const DEFAULT_METADATA_PATH = fileURLToPath(
	new URL("./catalog.json", import.meta.url),
);

export function loadCatalogMetadata(
	path: string = DEFAULT_METADATA_PATH,
): CatalogFile {
	try {
		if (!existsSync(path)) return { extensions: {} };
		const parsed = JSON.parse(readFileSync(path, "utf-8"));
		if (!parsed || typeof parsed !== "object") return { extensions: {} };
		return parsed as CatalogFile;
	} catch {
		return { extensions: {} };
	}
}

/** Parse a small YAML frontmatter block (name/description and similar scalars). */
export function parseFrontmatter(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	const normalized = text.replace(/^\uFEFF/, "");
	if (!normalized.startsWith("---")) return out;

	const lines = normalized.split(/\r?\n/);
	let end = -1;
	for (let i = 1; i < lines.length; i++) {
		if (lines[i].trim() === "---") {
			end = i;
			break;
		}
	}
	if (end === -1) return out;

	for (let i = 1; i < end; i++) {
		const line = lines[i];
		const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
		if (!m) continue;
		const key = m[1];
		let raw = m[2].trim();
		if (raw === ">" || raw === "|" || raw === "|-" || raw === ">-") {
			// Folded/literal block: gather indented continuation lines.
			const block: string[] = [];
			while (i + 1 < end && /^\s+\S/.test(lines[i + 1])) {
				i++;
				block.push(lines[i].trim());
			}
			raw = block.join(raw.startsWith(">") ? " " : "\n");
		} else if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
			try {
				raw = JSON.parse(raw) as string;
			} catch {
				raw = raw.slice(1, -1);
			}
		} else if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
			raw = raw.slice(1, -1).replace(/''/g, "'");
		}
		out[key] = raw;
	}
	return out;
}

function firstHeaderParagraph(text: string): string {
	const lines = text.split(/\r?\n/);
	let inBlock = false;
	const collected: string[] = [];

	for (let i = 0; i < Math.min(lines.length, 80); i++) {
		const line = lines[i];
		if (!inBlock) {
			if (/^\s*\/\*\*?/.test(line)) {
				inBlock = true;
				const after = line.replace(/^\s*\/\*\*?\s?/, "").replace(/\*\/\s*$/, "");
				if (after.trim()) collected.push(after.trim());
			}
			continue;
		}
		if (/\*\/\s*$/.test(line)) break;
		const cleaned = line.replace(/^\s*\*\s?/, "").trim();
		if (!cleaned) {
			if (collected.length) break;
			continue;
		}
		collected.push(cleaned);
		if (collected.length >= 3) break;
	}
	if (collected.length) return collected.join(" ").trim();
	return "";
}

function extractExtensionDescription(source: string, relPath: string): string {
	const isDir = (() => {
		try {
			return statSync(source).isDirectory();
		} catch {
			return false;
		}
	})();

	const candidates = isDir
		? [join(source, "index.ts"), join(source, "index.js"), join(source, "README.md")]
		: [source];

	for (const file of candidates) {
		try {
			if (!existsSync(file)) continue;
			const raw = readFileSync(file, "utf-8");
			if (file.endsWith("README.md")) {
				const para: string[] = [];
				for (const line of raw.split(/\r?\n/)) {
					const t = line.trim();
					if (!t || t.startsWith("#")) {
						if (para.length) break;
						continue;
					}
					para.push(t);
					if (para.length >= 2) break;
				}
				if (para.length) return para.join(" ");
			} else {
				const desc = firstHeaderParagraph(raw);
				if (desc) return desc;
			}
		} catch {
			// ignore unreadable candidate
		}
	}

	return isDir
		? `Extension directory: ${relPath}`
		: `Extension file: ${relPath}`;
}

function readSkillFrontmatter(source: string): Record<string, string> {
	const skillMd = join(source, "SKILL.md");
	try {
		if (!existsSync(skillMd)) return {};
		return parseFrontmatter(readFileSync(skillMd, "utf-8"));
	} catch {
		return {};
	}
}

export interface ScanCatalogOptions {
	paths?: Partial<CapabilityPaths>;
	metadata?: CatalogFile;
	metadataPath?: string;
}

function isCapabilityCategory(category: Category): boolean {
	return (
		category.name === "Extensions" ||
		category.name === "Skills" ||
		category.name.startsWith("3rd-party · ")
	);
}

/** Scan all available capability items into a stable, sorted catalog. */
export function scanCatalog(options: ScanCatalogOptions = {}): CatalogItem[] {
	const paths: CapabilityPaths = {
		...defaultPaths(),
		...(options.paths ?? {}),
	};
	const metadata =
		options.metadata ?? loadCatalogMetadata(options.metadataPath);
	const protectedNames = new Set([
		...(metadata.protected ?? DEFAULT_PROTECTED),
		...DEFAULT_PROTECTED,
	]);
	const categories = buildCategories(
		paths.agentGit,
		paths.agentDir,
		paths.thirdPartyDir,
	).filter(isCapabilityCategory);

	const items: CatalogItem[] = [];

	for (const category of categories) {
		const entries = getItems(category);
		for (const relPath of entries) {
			const source = join(category.sourceDir, relPath);
			const target = join(category.targetDir, relPath);
			const active = isActive(category, relPath);

			if (category.name === "Extensions") {
				const name = relPath.replace(/\.(ts|js)$/, "");
				const meta = metadata.extensions?.[name] ?? metadata.extensions?.[relPath] ?? {};
				items.push({
					id: `ext:${name}`,
					kind: "extension",
					name,
					relPath,
					source,
					target,
					category: category.name,
					active,
					description:
						meta.description || extractExtensionDescription(source, relPath),
					tags: meta.tags ?? [],
					when: meta.when,
					protected: meta.protected ?? protectedNames.has(name),
				});
				continue;
			}

			// Skills: primary or third-party
			const isThirdParty = category.name.startsWith("3rd-party · ");
			const provider = isThirdParty
				? category.name.slice("3rd-party · ".length)
				: undefined;
			const fm = readSkillFrontmatter(source);
			const name = fm.name || basename(relPath);
			const group = dirname(relPath);
			const id = isThirdParty
				? `skill:3rdparty/${provider}/${relPath}`
				: `skill:${relPath}`;
			items.push({
				id,
				kind: "skill",
				name,
				relPath,
				source,
				target,
				category: category.name,
				group: group === "." ? undefined : group,
				active,
				description: fm.description || "",
				tags: [],
				when: undefined,
				protected: false,
				provider,
			});
		}
	}

	items.sort((a, b) => a.id.localeCompare(b.id));
	return items;
}

export function findCatalogItem(
	catalog: CatalogItem[],
	id: string,
): CatalogItem | undefined {
	return catalog.find((item) => item.id === id);
}

/** Human-readable label used in the UI, e.g. "skills/web-browser". */
export function catalogLabel(item: CatalogItem): string {
	if (item.kind === "extension") return `extensions/${item.name}`;
	return `skills/${item.relPath}`;
}
