/**
 * Capability Core
 *
 * Shared discovery + symlink-toggle engine for the capability system.
 * Used by both the System Manager (/system) and Capability Fit (/fit).
 *
 * Sources:
 *   ~/.pi/agent-git/{category}/item
 *   ~/.agents-3rdparty/<provider>/skills/[group/]item  (3rd-party skills)
 * Target: ~/.pi/agent/{category}/item  (symlink, nested paths mirrored)
 *
 * Skill categories are discovered recursively: any directory containing a
 * SKILL.md is a skill (mirroring pi's loadSkillsFromDir rules).
 */

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	statSync,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import { dirname, join, resolve } from "node:path";

const HOME = process.env.HOME || "/root";
export const AGENT_GIT_DEFAULT = join(HOME, ".pi", "agent-git");
export const AGENT_GIT = process.env.PI_AGENT_GIT_DIR
	? resolve(process.env.PI_AGENT_GIT_DIR)
	: AGENT_GIT_DEFAULT;
export const AGENT = join(HOME, ".pi", "agent");
export const AGENTS_3RDPARTY = join(HOME, ".agents-3rdparty");

// Root files that should NOT be linkable
export const ROOT_EXCLUDE = new Set([
	".gitignore",
	"package.json",
	"package-lock.json",
	".gitmodules",
]);

export interface Category {
	name: string;
	sourceDir: string;
	targetDir: string;
	type: "file" | "skills" | "mixed";
	extension?: string; // when type === "file", only include files with this suffix
}

export interface CapabilityPaths {
	agentGit: string;
	agentDir: string;
	thirdPartyDir: string;
}

export function defaultPaths(): CapabilityPaths {
	return { agentGit: AGENT_GIT, agentDir: AGENT, thirdPartyDir: AGENTS_3RDPARTY };
}

/**
 * Classify a directory entry as "file" or "dir", following symlinks to their
 * final target. Dirents report symlinks as isSymbolicLink() (isDirectory() is
 * false even for symlinked directories), so raw isDirectory()/isFile() checks
 * silently skip symlinked items. Returns null for other types or broken links.
 */
export function entryKind(d: Dirent, parentDir: string): "file" | "dir" | null {
	if (d.isDirectory()) return "dir";
	if (d.isFile()) return "file";
	if (d.isSymbolicLink()) {
		try {
			const stat = statSync(join(parentDir, d.name));
			return stat.isDirectory() ? "dir" : stat.isFile() ? "file" : null;
		} catch {
			return null; // broken symlink
		}
	}
	return null;
}

export function discoverThirdPartySkillCategories(
	thirdPartyDir: string = AGENTS_3RDPARTY,
	agentDir: string = AGENT,
): Category[] {
	if (!existsSync(thirdPartyDir)) return [];
	const providers = readdirSync(thirdPartyDir, { withFileTypes: true })
		.filter(
			(d) =>
				!d.name.startsWith(".") &&
				entryKind(d, thirdPartyDir) === "dir",
		)
		.map((d) => d.name)
		.sort();

	const categories: Category[] = [];
	for (const provider of providers) {
		const skillsDir = join(thirdPartyDir, provider, "skills");
		if (!existsSync(skillsDir)) continue;
		categories.push({
			name: `3rd-party · ${provider}`,
			sourceDir: skillsDir,
			targetDir: join(agentDir, "skills", provider),
			type: "skills",
		});
	}
	return categories;
}

export function buildCategories(
	sourceDir: string,
	agentDir: string = AGENT,
	thirdPartyDir: string = AGENTS_3RDPARTY,
): Category[] {
	return [
		{
			name: "Root Config Files",
			sourceDir,
			targetDir: agentDir,
			type: "file",
		},
		{
			name: "Extensions",
			sourceDir: join(sourceDir, "extensions"),
			targetDir: join(agentDir, "extensions"),
			type: "mixed", // both .ts files and directories
		},
		{
			name: "Skills",
			sourceDir: join(sourceDir, "skills"),
			targetDir: join(agentDir, "skills"),
			type: "skills",
		},
		...discoverThirdPartySkillCategories(thirdPartyDir, agentDir),
		{
			name: "Prompts",
			sourceDir: join(sourceDir, "prompts"),
			targetDir: join(agentDir, "prompts"),
			type: "file",
			extension: ".md",
		},
		{
			name: "Utils",
			sourceDir: join(sourceDir, "utils"),
			targetDir: join(agentDir, "utils"),
			type: "file",
		},
	];
}

/**
 * Recursively find skill roots under a skills directory, returning their paths
 * relative to sourceDir (e.g. "web-design/gsap"). Mirrors pi's discovery rules
 * (loadSkillsFromDir): a directory containing SKILL.md is a skill root and is
 * not recursed into further. Directories without SKILL.md that contain skills
 * deeper down act as groups (e.g. "web-design"). Guards against symlink cycles
 * via a visited set of resolved paths.
 */
export function findSkillRoots(sourceDir: string): string[] {
	const results: string[] = [];
	const seen = new Set<string>();

	const walk = (absDir: string, rel: string): void => {
		let real: string;
		try {
			real = realpathSync(absDir);
		} catch {
			return;
		}
		if (seen.has(real)) return; // symlink cycle
		seen.add(real);

		let entries: Dirent[];
		try {
			entries = readdirSync(absDir, { withFileTypes: true });
		} catch {
			return;
		}

		const hasSkillMd = entries.some(
			(e) => e.name === "SKILL.md" && entryKind(e, absDir) === "file",
		);
		if (hasSkillMd) {
			if (rel) results.push(rel);
			return;
		}

		for (const e of entries) {
			if (e.name.startsWith(".") || e.name === "node_modules") continue;
			if (entryKind(e, absDir) !== "dir") continue;
			walk(join(absDir, e.name), rel ? `${rel}/${e.name}` : e.name);
		}
	};

	walk(sourceDir, "");
	return results.sort();
}

export function getItems(category: Category): string[] {
	if (!existsSync(category.sourceDir)) return [];

	if (category.type === "skills") {
		return findSkillRoots(category.sourceDir);
	}

	const entries = readdirSync(category.sourceDir, { withFileTypes: true });

	if (category.type === "mixed") {
		return entries
			.filter(
				(d) =>
					!d.name.startsWith(".") &&
					(entryKind(d, category.sourceDir) === "dir" ||
						d.name.endsWith(".ts")),
			)
			.map((d) => d.name)
			.sort();
	}

	// "file" type
	return entries
		.filter(
			(d) =>
				entryKind(d, category.sourceDir) === "file" &&
				!d.name.startsWith(".") &&
				!ROOT_EXCLUDE.has(d.name) &&
				(!category.extension ||
					d.name.endsWith(category.extension)),
		)
		.map((d) => d.name)
		.sort();
}

export function isActive(category: Category, item: string): boolean {
	const target = join(category.targetDir, item);
	try {
		const stat = lstatSync(target);
		return stat.isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * Toggle the symlink for an item. Returns the resulting active state.
 * Refuses to overwrite real files or write through a symlinked parent.
 */
export function toggleLink(category: Category, item: string): boolean {
	const target = join(category.targetDir, item);
	const source = join(category.sourceDir, item);

	// Ensure target directory exists
	if (!existsSync(category.targetDir)) {
		mkdirSync(category.targetDir, { recursive: true });
	}

	if (isActive(category, item)) {
		// Deactivate: remove symlink
		try {
			unlinkSync(target);
			return false;
		} catch {
			return true;
		}
	} else {
		// Don't overwrite real files
		if (existsSync(target)) {
			const stat = lstatSync(target);
			if (!stat.isSymbolicLink()) return false;
		}
		// Create intermediate directories for nested skill paths, refusing to
		// write through a symlinked parent (e.g. a stale whole-group symlink)
		const parent = dirname(target);
		if (existsSync(parent)) {
			if (lstatSync(parent).isSymbolicLink()) return false;
		} else {
			mkdirSync(parent, { recursive: true });
		}
		// Activate: create symlink
		try {
			symlinkSync(source, target);
			return true;
		} catch {
			return false;
		}
	}
}

/** Stable identifier for a category item, used in snapshots. */
export function itemKey(category: Category, item: string): string {
	return `${category.name}::${item}`;
}

export interface SetActiveResult {
	ok: boolean;
	changed: boolean;
	reason?: string;
}

/**
 * Set an item's active state explicitly. No-op when already in the wanted state.
 */
export function setActive(
	category: Category,
	item: string,
	active: boolean,
): SetActiveResult {
	const current = isActive(category, item);
	if (current === active) return { ok: true, changed: false };

	if (active && !existsSync(join(category.sourceDir, item))) {
		return { ok: false, changed: false, reason: "source does not exist" };
	}

	const now = toggleLink(category, item);
	if (now === active) return { ok: true, changed: true };

	return {
		ok: false,
		changed: false,
		reason: active
			? "could not create symlink (target exists or parent is a symlink)"
			: "could not remove symlink",
	};
}

/** Snapshot the keys of all currently active items across categories. */
export function snapshotActive(categories: Category[]): string[] {
	const keys: string[] = [];
	for (const category of categories) {
		for (const item of getItems(category)) {
			if (isActive(category, item)) keys.push(itemKey(category, item));
		}
	}
	return keys;
}

export interface RestoreReport {
	restored: number;
	failed: Array<{ key: string; reason: string }>;
}

/**
 * Restore active symlinks to match a snapshot. Items active now but absent from
 * the snapshot are deactivated; items in the snapshot but inactive are activated.
 */
export function restoreActive(
	categories: Category[],
	snapshot: string[],
): RestoreReport {
	const want = new Set(snapshot);
	const report: RestoreReport = { restored: 0, failed: [] };

	for (const category of categories) {
		for (const item of getItems(category)) {
			const key = itemKey(category, item);
			const res = setActive(category, item, want.has(key));
			if (!res.ok) {
				report.failed.push({ key, reason: res.reason ?? "unknown error" });
			} else if (res.changed) {
				report.restored++;
			}
		}
	}
	return report;
}
