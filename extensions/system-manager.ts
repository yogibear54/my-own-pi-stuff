/**
 * System Manager Extension
 *
 * Provides a /system command to enable/disable skills, extensions, prompts,
 * utils, and root config files via symbolic links into agent/.
 *
 * Sources:
 *   ~/.pi/agent-git/{category}/item
 *   ~/.agents-3rdparty/<provider>/skills/[group/]item  (3rd-party skills)
 * Target: ~/.pi/agent/{category}/item  (symlink, nested paths mirrored)
 *
 * Skill categories are discovered recursively: any directory containing a
 * SKILL.md is a skill (mirroring pi's loadSkillsFromDir rules). Directories
 * that only contain skills deeper down (e.g. mengto-design/skills/web-design/)
 * are shown as group rows; pressing enter on a group row enables/disables
 * every skill under it.
 *
 * Items marked with ✓ are symlinked (active), items with ✗ are not (inactive).
 * Selecting an item toggles its symlink state.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import {
	Container,
	type SettingItem,
	SettingsList,
	Spacer,
	Text,
} from "@earendil-works/pi-tui";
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
import { basename, dirname, join, resolve } from "node:path";

const HOME = process.env.HOME || "/root";
const AGENT_GIT_DEFAULT = join(HOME, ".pi", "agent-git");
const AGENT_GIT = process.env.PI_AGENT_GIT_DIR
	? resolve(process.env.PI_AGENT_GIT_DIR)
	: AGENT_GIT_DEFAULT;
const AGENT = join(HOME, ".pi", "agent");
const AGENTS_3RDPARTY = join(HOME, ".agents-3rdparty");

// Root files that should NOT be linkable
const ROOT_EXCLUDE = new Set([
	".gitignore",
	"package.json",
	"package-lock.json",
	".gitmodules",
]);

interface Category {
	name: string;
	sourceDir: string;
	targetDir: string;
	type: "file" | "skills" | "mixed";
	extension?: string; // when type === "file", only include files with this suffix
}

/**
 * Classify a directory entry as "file" or "dir", following symlinks to their
 * final target. Dirents report symlinks as isSymbolicLink() (isDirectory() is
 * false even for symlinked directories), so raw isDirectory()/isFile() checks
 * silently skip symlinked items. Returns null for other types or broken links.
 */
function entryKind(d: Dirent, parentDir: string): "file" | "dir" | null {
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

function discoverThirdPartySkillCategories(): Category[] {
	if (!existsSync(AGENTS_3RDPARTY)) return [];
	const providers = readdirSync(AGENTS_3RDPARTY, { withFileTypes: true })
		.filter(
			(d) =>
				!d.name.startsWith(".") &&
				entryKind(d, AGENTS_3RDPARTY) === "dir",
		)
		.map((d) => d.name)
		.sort();

	const categories: Category[] = [];
	for (const provider of providers) {
		const skillsDir = join(AGENTS_3RDPARTY, provider, "skills");
		if (!existsSync(skillsDir)) continue;
		categories.push({
			name: `3rd-party · ${provider}`,
			sourceDir: skillsDir,
			targetDir: join(AGENT, "skills", provider),
			type: "skills",
		});
	}
	return categories;
}

export function buildCategories(sourceDir: string): Category[] {
	return [
		{
			name: "Root Config Files",
			sourceDir,
			targetDir: AGENT,
			type: "file",
		},
		{
			name: "Extensions",
			sourceDir: join(sourceDir, "extensions"),
			targetDir: join(AGENT, "extensions"),
			type: "mixed", // both .ts files and directories
		},
		{
			name: "Skills",
			sourceDir: join(sourceDir, "skills"),
			targetDir: join(AGENT, "skills"),
			type: "skills",
		},
		...discoverThirdPartySkillCategories(),
		{
			name: "Prompts",
			sourceDir: join(sourceDir, "prompts"),
			targetDir: join(AGENT, "prompts"),
			type: "file",
			extension: ".md",
		},
		{
			name: "Utils",
			sourceDir: join(sourceDir, "utils"),
			targetDir: join(AGENT, "utils"),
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

function isActive(category: Category, item: string): boolean {
	const target = join(category.targetDir, item);
	try {
		const stat = lstatSync(target);
		return stat.isSymbolicLink();
	} catch {
		return false;
	}
}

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

export default function systemManager(pi: ExtensionAPI) {
	pi.registerCommand("system", {
		description: "Manage skills, extensions, prompts, utils, and root config symlinks",
		handler: async (_args, ctx) => {
			// Build the items for all categories
			interface ItemInfo {
				category: Category;
				name: string;
				active: boolean;
			}

			let categories = buildCategories(AGENT_GIT);
			const allItems: ItemInfo[] = [];

			for (const cat of categories) {
				const items = getItems(cat);
				for (const item of items) {
					allItems.push({
						category: cat,
						name: item,
						active: isActive(cat, item),
					});
				}
			}

			const hasPrimarySourceItems = allItems.some(
				(item) => !item.category.name.startsWith("3rd-party"),
			);

			if (!hasPrimarySourceItems) {
				const userPath = await ctx.ui.input(
					"Source directory not found. Enter path to source directory:",
					AGENT_GIT_DEFAULT,
				);

				if (userPath && userPath.trim()) {
					const newSource = resolve(userPath.trim());
					categories = buildCategories(newSource);
					allItems.length = 0;

					for (const cat of categories) {
						const items = getItems(cat);
						for (const item of items) {
							allItems.push({
								category: cat,
								name: item,
								active: isActive(cat, item),
							});
						}
					}
				}
			}

			if (allItems.length === 0) {
				ctx.ui.notify("No items found in source directory.", "warning");
				return;
			}

			await ctx.ui.custom<void>((tui, theme, _kb, done) => {
				/**
				 * Push rows for a category's items in one section (enabled or
				 * disabled), inserting a group row whenever the parent path of the
				 * sorted items changes (e.g. "web-design/"). Group rows cycle a
				 * bulk toggle: enter enables/disables every skill under them.
				 */
				function pushSkillRows(
					result: SettingItem[],
					cat: Category,
					items: ItemInfo[],
				): void {
					let lastGroup: string | null = null;
					for (const item of items) {
						const parent = dirname(item.name);
						const groupPath = parent === "." ? "" : parent;
						if (groupPath !== lastGroup) {
							lastGroup = groupPath;
							if (groupPath) {
								const groupItems = allItems.filter(
									(i) =>
										i.category.name === cat.name &&
										i.name.startsWith(`${groupPath}/`),
								);
								const allActive = groupItems.every((i) => i.active);
								const depth = groupPath.split("/").length;
								result.push({
									id: `${cat.name}::__group__${groupPath}`,
									label: theme.fg(
										"muted",
										`${"  ".repeat(depth + 1)}${groupPath}/`,
									),
									description: `Toggle all ${groupItems.length} skills under ${groupPath}/`,
									currentValue: allActive
										? "disable all"
										: "enable all",
									values: ["enable all", "disable all"],
								});
							}
						}
						const depth = item.name.split("/").length;
						result.push({
							id: `${item.category.name}::${item.name}`,
							label: `${"  ".repeat(depth + 2)}${basename(item.name)}`,
							currentValue: item.active ? "active" : "inactive",
							values: ["active", "inactive"],
						});
					}
				}

				function buildSettingItems(): SettingItem[] {
					const result: SettingItem[] = [];

					// ── ENABLED ──
					result.push({
						id: "__header__enabled",
						label: theme.fg("success", theme.bold("[ENABLED]")),
						currentValue: "",
						values: [],
					});

					for (const cat of categories) {
						const enabled = allItems.filter(
							(i) => i.category.name === cat.name && i.active,
						);

						result.push({
							id: `__sub__${cat.name}__enabled`,
							label: theme.fg("muted", `  ${cat.name}:`),
							currentValue: "",
							values: [],
						});

						if (enabled.length === 0) {
							result.push({
								id: `__empty__${cat.name}__enabled`,
								label: theme.fg("dim", "      (none)"),
								currentValue: "",
								values: [],
							});
						} else {
							pushSkillRows(result, cat, enabled);
						}
					}

					// ── DISABLED ──
					result.push({
						id: "__header__disabled",
						label: theme.fg("error", theme.bold("[DISABLED]")),
						currentValue: "",
						values: [],
					});

					for (const cat of categories) {
						const disabled = allItems.filter(
							(i) => i.category.name === cat.name && !i.active,
						);

						result.push({
							id: `__sub__${cat.name}__disabled`,
							label: theme.fg("muted", `  ${cat.name}:`),
							currentValue: "",
							values: [],
						});

						if (disabled.length === 0) {
							result.push({
								id: `__empty__${cat.name}__disabled`,
								label: theme.fg("dim", "      (none)"),
								currentValue: "",
								values: [],
							});
						} else {
							pushSkillRows(result, cat, disabled);
						}
					}

					return result;
				}

				const container = new Container();

				// Title
				container.addChild(
					new Text(
						theme.fg("accent", theme.bold("  System Manager")),
						1,
						0,
					),
				);
				container.addChild(
					new Text(
						theme.fg(
							"muted",
							"  Toggle symlinks: agent-git/ or ~/.agents-3rdparty/<provider>/skills/ → agent/",
						),
						1,
						0,
					),
				);
				container.addChild(new Spacer(1));

				// We need to rebuild the entire list on toggle since items move between sections
				const settingsList = new SettingsList(
					buildSettingItems(),
					Math.min(allItems.length + 12, 30),
					getSettingsListTheme(),
					(id, _newValue) => {
						// Skip headers, sub-headers, and empty placeholders
						if (id.startsWith("__")) return;

						const sepIdx = id.indexOf("::");
						if (sepIdx === -1) return;
						const catName = id.substring(0, sepIdx);
						const itemName = id.substring(sepIdx + 2);
						const category = categories.find(
							(c) => c.name === catName,
						);
						if (!category) return;

						// Group row: bulk-toggle every skill under the group path
						if (itemName.startsWith("__group__")) {
							const groupPath = itemName.slice(
								"__group__".length,
							);
							const groupItems = allItems.filter(
								(i) =>
									i.category.name === catName &&
									i.name.startsWith(`${groupPath}/`),
							);
							if (groupItems.length === 0) return;
							const allActive = groupItems.every(
								(i) => i.active,
							);
							const wantActive = !allActive;
							let changed = 0;
							for (const gi of groupItems) {
								if (gi.active === wantActive) continue;
								gi.active = toggleLink(category, gi.name);
								if (gi.active === wantActive) changed++;
								settingsList.updateValue(
									`${catName}::${gi.name}`,
									gi.active ? "active" : "inactive",
								);
							}
							const nowAllActive = groupItems.every(
								(i) => i.active,
							);
							settingsList.updateValue(
								id,
								nowAllActive ? "disable all" : "enable all",
							);
							const verb = allActive
								? "Disabled"
								: "Enabled";
							const mark = allActive ? "✗" : "✓";
							ctx.ui.notify(
								`${mark} ${verb} ${changed} skills under ${groupPath}/`,
								"info",
							);
							return;
						}

						const found = allItems.find(
							(i) =>
								i.category.name === catName &&
								i.name === itemName,
						);
						if (!found) return;

						const nowActive = toggleLink(category, itemName);
						found.active = nowActive;

						// Update in place — no rebuild, no jumping
						settingsList.updateValue(
							id,
							nowActive ? "active" : "inactive",
						);

						const notifyMsg = nowActive
							? `✓ Linked ${itemName}`
							: `✗ Unlinked ${itemName}`;
						ctx.ui.notify(notifyMsg, "info");
					},
					() => {
						done(undefined);
					},
				);

				container.addChild(settingsList);

				// Help text
				container.addChild(new Spacer(1));
				container.addChild(
					new Text(
						theme.fg(
							"dim",
							"  ↑↓ navigate • enter toggle • esc close",
						),
						1,
						0,
					),
				);

				return {
					render(w: number) {
						return container.render(w);
					},
					invalidate() {
						container.invalidate();
					},
					handleInput(data: string) {
						settingsList.handleInput?.(data);
						tui.requestRender();
					},
				};
			});
		},
	});
}
