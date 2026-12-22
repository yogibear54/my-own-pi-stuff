#!/usr/bin/env node
/**
 * Render smoke test for FitInspector.
 *
 * Loads the TS extension UI through pi's bundled jiti (the same loader pi
 * uses) with a mock TUI + theme, drives keys, and checks:
 *   - every rendered line fits the requested width
 *   - Plan / Gaps / Backlog / Request / Detail / Help / narrow / floor states render
 *   - apply returns the toggled plan
 *   - peek hides and restores; z changes overlay bounds
 *   - backlog status cycling and promote work
 *
 * Usage: node extensions/capability-fit/tests/render-smoke.mjs
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

function findPiNodeModules() {
	const releases = join(homedir(), ".pi", "agent", "install", "releases");
	if (!existsSync(releases)) return undefined;
	for (const dir of readdirSync(releases).sort().reverse()) {
		const nm = join(releases, dir, "node_modules");
		if (
			existsSync(join(nm, "@earendil-works", "pi-coding-agent")) &&
			existsSync(join(nm, "jiti"))
		) {
			return nm;
		}
	}
	return undefined;
}

const piModules = findPiNodeModules();
if (!piModules) {
	console.error("Could not find pi install node_modules (set up ~/.pi/agent/install/releases).");
	process.exit(2);
}

const { createJiti } = await import(
	pathToFileURL(join(piModules, "jiti", "lib", "jiti.mjs")).href
);
const { visibleWidth } = await import(
	pathToFileURL(join(piModules, "@earendil-works", "pi-tui", "dist", "index.js")).href
);

const piBase = join(piModules, "@earendil-works");
const jiti = createJiti(import.meta.url, {
	alias: {
		"@earendil-works/pi-coding-agent": join(piBase, "pi-coding-agent", "dist", "index.js"),
		"@earendil-works/pi-tui": join(piBase, "pi-tui", "dist", "index.js"),
		"@earendil-works/pi-ai/compat": join(piBase, "pi-ai", "dist", "compat.js"),
		"@earendil-works/pi-ai": join(piBase, "pi-ai", "dist", "index.js"),
	},
});

const { FitInspector } = await jiti.import(
	join(repoRoot, "extensions", "capability-fit", "ui", "fit-inspector.ts"),
);
const { saveBacklogItem, listBacklog } = await jiti.import(
	join(repoRoot, "utils", "capability", "backlog.ts"),
);

let failures = 0;
function assert(cond, msg) {
	if (!cond) {
		failures++;
		console.error("FAIL:", msg);
	}
}

const theme = { fg: (_t, s) => s, bg: (_t, s) => s, bold: (s) => s };
const catalog = [
	{ id: "skill:frontend-design", kind: "skill", name: "frontend-design", relPath: "frontend-design", source: "/src/frontend-design", target: "/dst/frontend-design", category: "Skills", active: false, description: "Design landing pages", tags: [], protected: false },
	{ id: "skill:web-browser", kind: "skill", name: "web-browser", relPath: "web-browser", source: "/src/web-browser", target: "/dst/web-browser", category: "Skills", active: false, description: "Open and control the browser", tags: [], protected: false },
	{ id: "ext:system-manager", kind: "extension", name: "system-manager", relPath: "system-manager.ts", source: "/src/system-manager.ts", target: "/dst/system-manager.ts", category: "Extensions", active: true, description: "System config", tags: [], protected: true },
	{ id: "skill:video-gen", kind: "skill", name: "video-gen", relPath: "video-gen", source: "/src/video-gen", target: "/dst/video-gen", category: "Skills", active: true, description: "Generate video", tags: [], protected: false },
];

function makePlan() {
	return {
		request: "build a landing page with a form, then verify it in a browser",
		source: "arg",
		generatedAt: "2026-01-01T00:00:00Z",
		mode: "model",
		snapshot: ["ext:system-manager", "skill:video-gen"],
		items: [
			{ id: "skill:frontend-design", kind: "skill", name: "frontend-design", source: "/src/frontend-design", active: false, action: "enable", selected: true, reason: 'matches request (name "landing", phrase "landing page")', confidence: "high", detail: "Design landing pages and frontend interfaces with a distinctive look." },
			{ id: "skill:web-browser", kind: "skill", name: "web-browser", source: "/src/web-browser", active: false, action: "enable", selected: true, reason: 'matches request (name "browser")', confidence: "high", detail: "Open and control the browser: navigate, click, type, screenshot. Use to verify a web page in a real browser." },
			{ id: "skill:video-gen", kind: "skill", name: "video-gen", source: "/src/video-gen", active: true, action: "disable", selected: true, reason: "active but unrelated to this request", confidence: "medium", detail: "Generate video clips." },
			{ id: "ext:system-manager", kind: "extension", name: "system-manager", source: "/src/system-manager.ts", active: true, action: "keep", selected: false, reason: "already active", confidence: "low", protected: true, detail: "System config" },
		],
		gaps: [{ id: "gap-form-validation-helper", requirement: "form validation helper", closest: "skill:frontend-design", investigate: false }],
	};
}

function makeInspector(overrides = {}) {
	const tui = { terminal: { columns: 80, rows: 24 }, requestRender() {} };
	const state = { doneResult: undefined, hidden: undefined, peekStatus: undefined };
	const inspector = new FitInspector({
		tui,
		theme,
		request: "build a landing page with a form, then verify it in a browser",
		source: "arg",
		catalog,
		done: (r) => { state.doneResult = r; },
		loadPlan: async () => makePlan(),
		runGapResearch: async (_gap, { onStage }) => {
			onStage({ stage: "search", message: "Searching npm, GitHub, and pi packages" });
			return { cancelled: true };
		},
		onPeekChange: (h) => { state.peekStatus = h; },
		...overrides,
	});
	return { inspector, tui, state };
}

function checkRender(label, inspector, width) {
	const lines = inspector.render(width);
	const bad = lines.filter((l) => visibleWidth(l) > width);
	assert(bad.length === 0, `${label}: ${bad.length} line(s) exceed width ${width}`);
	assert(lines.length > 0, `${label}: rendered no lines`);
	return lines;
}

// ── Main fixture ───────────────────────────────────────────────────────────
const tmp = mkdtempSync(join(tmpdir(), "fit-render-"));
const backlogRoot = join(tmp, "backlog");
const buildingRoot = join(tmp, "building");
saveBacklogItem(
	{
		id: "pdf-form-fill",
		slug: "pdf-form-fill",
		kind: "extension",
		status: "ready",
		title: "PDF form filling",
		created: "2026-01-01T00:00:00Z",
		request: "fill pdf forms",
		tags: ["pdf"],
		body: "## Options found\n\n- **pkg** — [https://npm/x](https://npm/x) · install — easiest\n\n## Recommendation\n\nBuild a small extension with a `fill_pdf_form` tool.\n\n## Open questions\n\n- Which backend?\n",
	},
	{ root: backlogRoot, buildingRoot },
);

const { inspector, tui, state } = makeInspector({
	backlogOptions: { root: backlogRoot, buildingRoot },
});
await new Promise((r) => setTimeout(r, 20));

checkRender("plan split", inspector, 76);
inspector.handleInput("l");
checkRender("detail focus", inspector, 76);
inspector.handleInput("j");
checkRender("detail scroll", inspector, 76);
inspector.handleInput("\x1b"); // back to list
inspector.handleInput("v");
checkRender("request view", inspector, 76);
inspector.handleInput("v");
inspector.handleInput("z");
checkRender("wide layout", inspector, 76);
inspector.handleInput("z");
checkRender("detail layout", inspector, 76);
inspector.handleInput("z");
inspector.handleInput("2");
checkRender("gaps tab", inspector, 76);
inspector.handleInput("i");
checkRender("gaps researching", inspector, 76);
inspector.handleInput("3");
checkRender("backlog tab", inspector, 76);
inspector.handleInput("l");
checkRender("backlog detail", inspector, 76);
inspector.handleInput("s");
assert(
	listBacklog({ root: backlogRoot })[0].status === "building",
	"backlog status cycle should move ready → building",
);
inspector.handleInput("m");
assert(
	existsSync(join(buildingRoot, "extensions", "pdf-form-fill", "index.ts")),
	"promote should scaffold building/extensions/pdf-form-fill/index.ts",
);
inspector.handleInput("\x1b");
inspector.handleInput("?");
checkRender("help", inspector, 76);
inspector.handleInput("x");

// Narrow mode
tui.terminal.columns = 60;
tui.terminal.rows = 20;
inspector.handleInput("1");
checkRender("narrow list", inspector, 58);
inspector.handleInput("l");
checkRender("narrow detail", inspector, 58);
inspector.handleInput("\x1b");
assert(inspector.layout === "split" && inspector.focus === "list", "esc should leave narrow detail");

// Floor
tui.terminal.columns = 40;
tui.terminal.rows = 10;
checkRender("too small", inspector, 40);
tui.terminal.columns = 80;
tui.terminal.rows = 24;

// Apply flow: arm then confirm
inspector.handleInput("a");
checkRender("apply armed", inspector, 76);
inspector.handleInput("a");
const result = state.doneResult;
assert(Boolean(result), "second a should finish with the plan");
assert(
	result?.items?.filter((i) => i.action === "enable" && i.selected).length === 2,
	"apply result should contain 2 selected enables",
);
assert(
	result?.items?.find((i) => i.id === "skill:video-gen")?.selected === true,
	"apply result should include the selected disable",
);

// Peek + layout bounds
const second = makeInspector();
await new Promise((r) => setTimeout(r, 20));
let hidden = null;
let peekStatus = null;
second.inspector.setOverlayHandle({
	setHidden(v) { hidden = v; },
	isHidden() { return Boolean(hidden); },
	focus() {},
	unfocus() {},
	hide() {},
	isFocused() { return true; },
	getBounds() { return undefined; },
});
second.inspector.handleInput("p");
assert(hidden === true, "p should hide the overlay");
assert(second.state.peekStatus === true, "peek should notify status");
second.inspector.handleInput("x");
assert(hidden === false, "any key should restore the overlay");
assert(second.state.peekStatus === false, "restore should clear status");
assert(second.state.doneResult === undefined, "peek restore key must be swallowed");

const beforeW = second.inspector.overlayOptions().width;
second.inspector.handleInput("z");
const afterW = second.inspector.overlayOptions().width;
assert(beforeW !== afterW, "z should change overlay bounds");

rmSync(tmp, { recursive: true, force: true });

if (failures > 0) {
	console.error(`\n${failures} check(s) failed.`);
	process.exit(1);
}
console.log("PASS: FitInspector render smoke checks");
