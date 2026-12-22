import { test } from "node:test";
import assert from "node:assert/strict";
import type { CatalogItem } from "../catalog.ts";
import {
	buildPlan,
	slugify,
	summarizeRequirement,
	validatePlan,
	type FitPlan,
} from "../planner.ts";

function item(partial: Partial<CatalogItem> & { id: string; name: string }): CatalogItem {
	return {
		kind: partial.kind ?? "skill",
		relPath: partial.relPath ?? partial.name,
		source: `/src/${partial.name}`,
		target: `/dst/${partial.name}`,
		category: partial.kind === "extension" ? "Extensions" : "Skills",
		active: false,
		description: "",
		tags: [],
		protected: false,
		...partial,
	};
}

const catalog: CatalogItem[] = [
	item({
		id: "skill:frontend-design",
		name: "frontend-design",
		description: "Design and implement polished landing pages and frontend interfaces.",
	}),
	item({
		id: "skill:web-browser",
		name: "web-browser",
		description: "Open and control a browser to navigate, click, and verify web pages.",
	}),
	item({
		id: "skill:video-gen",
		name: "video-gen",
		description: "Generate video clips from prompts.",
		active: true,
	}),
	item({
		id: "ext:system-manager",
		name: "system-manager",
		kind: "extension",
		description: "Manage system config symlinks.",
		tags: ["system", "config"],
		active: true,
		protected: true,
	}),
	item({
		id: "ext:code-nav",
		name: "code-nav",
		kind: "extension",
		description: "Navigate symbols and references in source code.",
		tags: ["code", "symbols"],
		active: true,
	}),
];

test("planner: proposes enable for inactive matches and keeps active matches", async () => {
	const plan = await buildPlan({
		request: "build a landing page and verify it in a browser",
		source: "arg",
		catalog,
		now: new Date("2026-01-01T00:00:00Z"),
	});
	const enables = plan.items.filter((i) => i.action === "enable").map((i) => i.id);
	const keeps = plan.items.filter((i) => i.action === "keep").map((i) => i.id);
	assert.ok(enables.includes("skill:frontend-design"));
	assert.ok(enables.includes("skill:web-browser"));
	assert.equal(plan.gaps.length, 0);
	assert.ok(Array.isArray(keeps));
	// Protected items are never proposed for disabling.
	assert.equal(
		plan.items.some(
			(i) => i.action === "disable" && (i.protected || i.id === "ext:system-manager"),
		),
		false,
	);
});

test("planner: no match returns empty changes and a gap", async () => {
	const plan = await buildPlan({
		request: "provision a kubernetes cluster on bare metal",
		catalog,
	});
	const changes = plan.items.filter((i) => i.action === "enable" || i.action === "disable");
	assert.equal(changes.length, 0);
	assert.equal(plan.gaps.length, 1);
	assert.match(plan.gaps[0].requirement, /kubernetes/);
});

test("planner: model plan controls gaps (empty gaps stays empty)", async () => {
	const plan = await buildPlan({
		request: "build a landing page with a form",
		catalog,
		classifier: async () => ({ enable: ["skill:frontend-design"], gaps: [] }),
	});
	assert.equal(plan.mode, "model");
	assert.equal(plan.gaps.length, 0);
});

test("planner: empty request yields an empty plan with a snapshot", async () => {
	const plan = await buildPlan({ request: "   ", catalog });
	assert.equal(plan.source, "empty");
	assert.equal(plan.items.length, 0);
	assert.equal(plan.gaps.length, 0);
	assert.deepEqual(plan.snapshot, ["skill:video-gen", "ext:system-manager", "ext:code-nav"]);
});

test("planner: model plan over full catalog is primary and enforces policy", async () => {
	let seenCatalog: unknown[] = [];
	let seenRequest = "";
	const plan = await buildPlan({
		request: "build a landing page",
		catalog,
		classifier: async ({ request, catalog: sent }) => {
			seenRequest = request;
			seenCatalog = sent;
			return {
				enable: ["skill:web-browser", "skill:does-not-exist"],
				disable: ["ext:system-manager", "skill:video-gen"],
				keep: ["ext:code-nav"],
				gaps: [
					{ requirement: "form validation helper", closest: "skill:frontend-design" },
					{ requirement: "  ", closest: undefined },
				],
				reasons: { "skill:web-browser": "verify the page" },
				confidence: { "skill:web-browser": "high" },
			};
		},
	});
	assert.equal(seenRequest, "build a landing page");
	assert.equal(seenCatalog.length, catalog.length, "classifier must receive the full catalog");
	assert.equal(plan.mode, "model");

	// Model output is the plan (deterministic keyword matches are not mixed in).
	assert.deepEqual(
		plan.items.filter((i) => i.action === "enable").map((i) => i.id),
		["skill:web-browser"],
	);
	const web = plan.items.find((i) => i.id === "skill:web-browser")!;
	assert.equal(web.reason, "verify the page");
	assert.equal(web.confidence, "high");
	// Protected item must not be disabled even if the classifier says so.
	assert.equal(
		plan.items.some((i) => i.id === "ext:system-manager" && i.action === "disable"),
		false,
	);
	// Unprotected active item can be proposed for disabling.
	assert.equal(
		plan.items.find((i) => i.id === "skill:video-gen")?.action,
		"disable",
	);
	// Keep suggestion is preserved.
	assert.equal(plan.items.find((i) => i.id === "ext:code-nav")?.action, "keep");
	// Unknown ids are ignored.
	assert.equal(plan.items.some((i) => i.id === "skill:does-not-exist"), false);
	// Valid gap is kept; blank gap is dropped.
	assert.ok(plan.gaps.some((g) => g.requirement.includes("form validation")));
	assert.equal(plan.gaps.some((g) => g.requirement.trim() === ""), false);
});

test("planner: classifier failure falls back to deterministic plan and records why", async () => {
	const plan = await buildPlan({
		request: "build a landing page",
		catalog,
		classifier: async () => {
			throw new Error("model down");
		},
	});
	assert.equal(plan.mode, "deterministic");
	assert.match(plan.modelError ?? "", /model down/);
	assert.ok(plan.items.some((i) => i.id === "skill:frontend-design"));
});

test("planner: no model falls back with a visible reason", async () => {
	const plan = await buildPlan({ request: "build a landing page", catalog });
	assert.equal(plan.mode, "deterministic");
	assert.match(plan.modelError ?? "", /no model/i);
});

test("planner: deterministic fallback detects uncovered clauses as gaps", async () => {
	const plan = await buildPlan({
		request: "build a landing page with a form, then verify it in a browser",
		catalog,
		noModel: true,
	});
	const enables = plan.items.filter((i) => i.action === "enable").map((i) => i.id);
	assert.ok(enables.includes("skill:frontend-design"));
	assert.ok(enables.includes("skill:web-browser"));
	// "form" is not covered by any fixture capability.
	assert.ok(
		plan.gaps.some((g) => /form/i.test(g.requirement)),
		`expected a form gap, got: ${JSON.stringify(plan.gaps)}`,
	);
});

test("validatePlan rejects unknown ids and protected disables", () => {
	const plan: FitPlan = {
		request: "x",
		source: "arg",
		gaps: [],
		snapshot: [],
		generatedAt: "2026-01-01T00:00:00Z",
		mode: "model",
		items: [
			{
				id: "skill:video-gen",
				kind: "skill",
				name: "video-gen",
				source: "/src/video-gen",
				active: true,
				action: "disable",
				selected: true,
				reason: "unrelated",
				confidence: "high",
			},
			{
				id: "ext:system-manager",
				kind: "extension",
				name: "system-manager",
				source: "/src/system-manager",
				active: true,
				action: "disable",
				selected: true,
				reason: "unrelated",
				confidence: "high",
				protected: true,
			},
			{
				id: "skill:missing",
				kind: "skill",
				name: "missing",
				source: "/src/missing",
				active: false,
				action: "enable",
				selected: true,
				reason: "match",
				confidence: "medium",
			},
		],
	};
	const res = validatePlan(plan, catalog);
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes("protected")));
	assert.ok(res.errors.some((e) => e.includes("unknown item")));
});

test("helpers: slugify and summarizeRequirement", () => {
	assert.equal(slugify("Form Validation Helper!"), "form-validation-helper");
	assert.equal(slugify("!!!"), "capability-gap");
	assert.equal(summarizeRequirement("  a   b  ", 80), "a b");
	assert.ok(summarizeRequirement("x".repeat(200), 40).endsWith("…"));
});

test("planner: reviewActive flag reaches the classifier and keeps disable recommendations", async () => {
	let seen: boolean | undefined;
	const plan = await buildPlan({
		request: "build a landing page",
		catalog,
		reviewActive: true,
		classifier: async ({ reviewActive }) => {
			seen = reviewActive;
			return {
				enable: ["skill:frontend-design"],
				disable: ["skill:video-gen"],
				keep: ["ext:code-nav"],
				gaps: [],
			};
		},
	});
	assert.equal(seen, true);
	const disabled = plan.items.find((i) => i.id === "skill:video-gen")!;
	assert.equal(disabled.action, "disable");
	// Review-active recommendations start unticked; the user opts in per item or with d.
	assert.equal(disabled.selected, false);
	// Protected item still cannot be disabled via the model.
	assert.equal(
		plan.items.some((i) => i.action === "disable" && i.protected),
		false,
	);
});

test("planner: deterministic reviewActive recommends active unprotected unrelated items", async () => {
	const plan = await buildPlan({
		request: "build a landing page",
		catalog,
		noModel: true,
		reviewActive: true,
	});
	const disables = plan.items
		.filter((i) => i.action === "disable")
		.map((i) => i.id);
	assert.ok(disables.includes("skill:video-gen"));
	assert.ok(disables.includes("ext:code-nav"));
	assert.equal(disables.includes("ext:system-manager"), false);
	assert.ok(
		plan.items.filter((i) => i.action === "disable").every((i) => !i.selected),
		"review-active disables should start unticked",
	);
});

test("planner: without reviewActive the deterministic path proposes no disables", async () => {
	const plan = await buildPlan({
		request: "build a landing page",
		catalog,
		noModel: true,
	});
	assert.equal(
		plan.items.some((i) => i.action === "disable"),
		false,
	);
});
