import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	listBacklog,
	createBacklogStub,
} from "../backlog.ts";
import {
	parseResearchDraft,
	parseSearchResults,
	renderResearchBody,
	runResearch,
} from "../research.ts";

function setup() {
	const root = mkdtempSync(join(tmpdir(), "fit-research-"));
	return {
		root,
		backlog: join(root, "backlog"),
		building: join(root, "building"),
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
}

const SAMPLE_SEARCH_OUTPUT = `--- Result 1 ---
Title: <strong>pdf-form-fill</strong> npm package
Link: https://npmjs.com/package/pdf-form-fill
Age: 2 weeks
Snippet: Fill PDF forms from a JSON schema.

--- Result 2 ---
Title: pi-forms extension
Link: https://github.com/example/pi-forms
Snippet: Form tools for the pi coding agent.
`;

test("research: parses brave/web-search markdown results", () => {
	const results = parseSearchResults(SAMPLE_SEARCH_OUTPUT);
	assert.equal(results.length, 2);
	assert.equal(results[0].url, "https://npmjs.com/package/pdf-form-fill");
	assert.match(results[0].title, /pdf-form-fill/);
	assert.match(results[1].snippet, /Form tools/);
});

test("research: draft JSON parsing and markdown body rendering", () => {
	const draft = parseResearchDraft(
		JSON.stringify({
			kind: "extension",
			title: "Form validation helper",
			options: [
				{ name: "pkg", url: "https://npm/x", verdict: "install", note: "easiest" },
			],
			recommendation: "Build a small extension.",
			design: "A tool that validates fields.",
			openQuestions: ["Which framework?"],
		}),
		{ requirement: "validate forms", searchResults: [] },
	);
	assert.equal(draft.kind, "extension");
	assert.equal(draft.options[0].verdict, "install");
	const body = renderResearchBody("validate forms", draft, {
		searchErrors: ["offline"],
	});
	assert.match(body, /## Options found/);
	assert.match(body, /\[https:\/\/npm\/x\]\(https:\/\/npm\/x\)/);
	assert.match(body, /Build a small extension/);
	assert.match(body, /Web search issues: offline/);
});

test("research: falls back to unstructured text on bad JSON", () => {
	const draft = parseResearchDraft("Build an extension with a tool for this.", {
		requirement: "something missing",
		searchResults: [
			{ title: "Existing", url: "https://example.com", snippet: "snippet" },
		],
	});
	assert.equal(draft.kind, "extension");
	assert.match(draft.recommendation, /Build an extension/);
	assert.equal(draft.options.length, 1);
});

test("research: full run writes a ready proposal with stages", async () => {
	const f = setup();
	try {
		const stages: string[] = [];
		const outcome = await runResearch({
			gap: { id: "gap-form-validation-helper", requirement: "form validation helper" },
			backlog: { root: f.backlog, buildingRoot: f.building },
			onStage: (s) => stages.push(s.stage),
			deps: {
				search: async () => parseSearchResults(SAMPLE_SEARCH_OUTPUT),
				complete: async () =>
					JSON.stringify({
						kind: "skill",
						title: "Form validation helper",
						options: [
							{
								name: "pdf-form-fill",
								url: "https://npmjs.com/package/pdf-form-fill",
								verdict: "install",
								note: "existing package",
							},
						],
						recommendation: "Wrap the package in a small skill.",
						design: "A SKILL.md with validation workflow.",
						openQuestions: ["Which validation rules?"],
					}),
				now: () => new Date("2026-02-02T00:00:00Z"),
			},
		});
		assert.equal(outcome.error, undefined);
		assert.ok(outcome.item);
		assert.equal(outcome.item!.status, "ready");
		assert.equal(outcome.item!.kind, "skill");
		assert.deepEqual(stages, ["local", "search", "draft", "save", "save"]);
		const raw = readFileSync(outcome.item!.path, "utf-8");
		assert.match(raw, /## Recommendation/);
		assert.match(raw, /Wrap the package/);
		assert.match(raw, /## Open questions/);
		assert.equal(listBacklog({ root: f.backlog }).length, 1);
	} finally {
		f.cleanup();
	}
});

test("research: updates an existing stub in place and relocates kind directory", async () => {
	const f = setup();
	try {
		const stub = createBacklogStub(
			{ requirement: "form validation helper", kind: "skill", status: "idea" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		const outcome = await runResearch({
			gap: { id: "gap-form-validation-helper", requirement: "form validation helper" },
			backlog: { root: f.backlog, buildingRoot: f.building },
			deps: {
				search: async () => [],
				complete: async () =>
					JSON.stringify({
						kind: "extension",
						title: "Form validation helper",
						options: [],
						recommendation: "Extension is better here.",
						design: "",
						openQuestions: [],
					}),
			},
		});
		assert.equal(outcome.error, undefined);
		assert.ok(outcome.item);
		assert.equal(outcome.item!.kind, "extension");
		assert.equal(outcome.item!.created, stub.item.created);
		assert.equal(existsSync(stub.item.path), false);
		const items = listBacklog({ root: f.backlog });
		assert.equal(items.length, 1);
		assert.equal(items[0].status, "ready");
	} finally {
		f.cleanup();
	}
});

test("research: cancellation leaves the backlog untouched", async () => {
	const f = setup();
	try {
		const controller = new AbortController();
		const outcome = await runResearch({
			gap: { requirement: "voice notes" },
			backlog: { root: f.backlog, buildingRoot: f.building },
			signal: controller.signal,
			deps: {
				search: async () => {
					controller.abort();
					return [];
				},
				complete: async () => {
					throw new Error("should not be called");
				},
			},
		});
		assert.equal(outcome.cancelled, true);
		assert.equal(outcome.item, undefined);
		assert.equal(listBacklog({ root: f.backlog }).length, 0);
		assert.equal(existsSync(join(f.backlog, "README.md")), false);
	} finally {
		f.cleanup();
	}
});

test("research: search errors are recorded but proposal still drafts", async () => {
	const f = setup();
	try {
		const outcome = await runResearch({
			gap: { requirement: "voice notes" },
			backlog: { root: f.backlog, buildingRoot: f.building },
			deps: {
				search: async () => {
					throw new Error("search offline");
				},
				complete: async () =>
					JSON.stringify({
						kind: "skill",
						title: "Voice notes",
						options: [],
						recommendation: "Build a skill.",
						design: "",
						openQuestions: [],
					}),
			},
		});
		assert.equal(outcome.error, undefined);
		assert.ok(outcome.searchErrors && outcome.searchErrors.length >= 1);
		assert.ok(outcome.item);
		assert.match(readFileSync(outcome.item!.path, "utf-8"), /Web search issues/);
	} finally {
		f.cleanup();
	}
});

test("research: model failure still saves a search-results draft with warning", async () => {
	const f = setup();
	try {
		const outcome = await runResearch({
			gap: { requirement: "form validation helper" },
			backlog: { root: f.backlog, buildingRoot: f.building },
			deps: {
				search: async () => parseSearchResults(SAMPLE_SEARCH_OUTPUT),
				complete: async () => {
					throw new Error("No credentials for provider/x");
				},
			},
		});
		assert.equal(outcome.error, undefined);
		assert.match(outcome.warning ?? "", /model call failed.*No credentials/);
		assert.ok(outcome.item);
		assert.equal(outcome.item!.status, "idea");
		assert.equal(outcome.item!.kind, "extension"); // "extension" appears in search titles
		const raw = readFileSync(outcome.item!.path, "utf-8");
		assert.match(raw, /Automatic model synthesis was unavailable/);
		assert.match(raw, /pdf-form-fill/);
	} finally {
		f.cleanup();
	}
});

test("research: missing model config saves a search-only draft", async () => {
	const f = setup();
	try {
		const outcome = await runResearch({
			gap: { requirement: "voice notes" },
			backlog: { root: f.backlog, buildingRoot: f.building },
			deps: {
				search: async () => parseSearchResults(SAMPLE_SEARCH_OUTPUT),
			},
		});
		assert.equal(outcome.error, undefined);
		assert.match(outcome.warning ?? "", /not configured/);
		assert.ok(outcome.item);
		assert.equal(outcome.item!.status, "idea");
		assert.ok(listBacklog({ root: f.backlog }).length === 1);
	} finally {
		f.cleanup();
	}
});
