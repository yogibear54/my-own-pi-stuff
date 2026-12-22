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
import { basename, dirname, resolve } from "node:path";
import {
	AGENT_GIT,
	AGENT_GIT_DEFAULT,
	buildCategories,
	findSkillRoots,
	getItems,
	isActive,
	toggleLink,
	type Category,
} from "../utils/capability/core.ts";

// Re-exported for compatibility with anything importing these helpers.
export { buildCategories, findSkillRoots, getItems, toggleLink };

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
