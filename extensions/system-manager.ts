/**
 * System Manager Extension
 *
 * Provides a /system command to enable/disable skills, extensions, prompts,
 * utils, and root config files via symbolic links into agent/.
 *
 * Sources:
 *   ~/.pi/agent-git/{category}/item
 *   ~/.agents-3rdparty/<provider>/skills/item  (3rd-party skills)
 * Target: ~/.pi/agent/{category}/item  (symlink)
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
	statSync,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import { join, resolve } from "node:path";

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
	type: "file" | "dir" | "mixed";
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
			type: "dir",
		});
	}
	return categories;
}

function buildCategories(sourceDir: string): Category[] {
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
			type: "dir",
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

function getItems(category: Category): string[] {
	if (!existsSync(category.sourceDir)) return [];

	const entries = readdirSync(category.sourceDir, { withFileTypes: true });

	if (category.type === "dir") {
		return entries
			.filter(
				(d) =>
					!d.name.startsWith(".") &&
					entryKind(d, category.sourceDir) === "dir",
			)
			.map((d) => d.name)
			.sort();
	}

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

function toggleLink(category: Category, item: string): boolean {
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
							for (const item of enabled) {
								result.push({
									id: `${item.category.name}::${item.name}`,
									label: `      ${item.name}`,
									currentValue: "active",
									values: ["active", "inactive"],
								});
							}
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
							for (const item of disabled) {
								result.push({
									id: `${item.category.name}::${item.name}`,
									label: `      ${item.name}`,
									currentValue: "inactive",
									values: ["active", "inactive"],
								});
							}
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
