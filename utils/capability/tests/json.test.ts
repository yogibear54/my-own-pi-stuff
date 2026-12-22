import { test } from "node:test";
import assert from "node:assert/strict";
import {
	closeTruncatedJson,
	escapeInnerQuotes,
	extractJsonCandidates,
	extractJsonObject,
	snippet,
} from "../json.ts";
import { normalizeSuggestion } from "../planner.ts";

test("json: extracts fenced JSON from prose", () => {
	const text = `Sure, here is the plan:\n\n\`\`\`json\n{"enable":["skill:a"],"gaps":[]}\n\`\`\`\n\nHope that helps.`;
	const obj = extractJsonObject(text) as Record<string, unknown>;
	assert.deepEqual(obj.enable, ["skill:a"]);
});

test("json: ignores braces in prose and finds the real object", () => {
	const text = `Thinking about {request} briefly... final answer: {"enable":["skill:a","skill:b"],"disable":[],"gaps":[]} done.`;
	const candidates = extractJsonCandidates(text) as Array<Record<string, unknown>>;
	assert.ok(candidates.some((c) => Array.isArray(c.enable)));
	const suggestion = normalizeSuggestion(candidates[candidates.length - 1]);
	assert.deepEqual(suggestion?.enable, ["skill:a", "skill:b"]);
});

test("json: repairs trailing commas and smart quotes", () => {
	const text = `{“enable”: [“skill:a”,], “disable”: [], “gaps”: [],}`;
	const candidates = extractJsonCandidates(text);
	assert.ok(candidates.length > 0);
	const suggestion = normalizeSuggestion(candidates[candidates.length - 1]);
	assert.deepEqual(suggestion?.enable, ["skill:a"]);
});

test("json: closes truncated output", () => {
	const truncated = `{"enable":["skill:a","skill:b"],"gaps":[{"requirement":"form valid`;
	const candidates = extractJsonCandidates(truncated);
	assert.ok(candidates.length > 0);
	let suggestion;
	for (const cand of [...candidates].reverse()) {
		suggestion = normalizeSuggestion(cand);
		if (suggestion) break;
	}
	assert.deepEqual(suggestion?.enable, ["skill:a", "skill:b"]);
	assert.ok(suggestion?.gaps && suggestion.gaps.length === 1);
	assert.equal(closeTruncatedJson('{"a":[1,2').endsWith("]}"), true);
});

test("json: normalizeSuggestion accepts aliases, wrappers and object ids", () => {
	const wrapped = {
		plan: {
			enabled: [{ id: "skill:a", reason: "useful" }, "skill:b"],
			disabled: [{ capability: "skill:c" }],
			kept: ["ext:d"],
			capability_gaps: [
				"form validation",
				{ need: "pdf signing", closest_item: "skill:a" },
			],
			reasons: { "skill:a": "because" },
			confidence: { "skill:a": "high" },
		},
	};
	const s = normalizeSuggestion(wrapped)!;
	assert.deepEqual(s.enable, ["skill:a", "skill:b"]);
	assert.deepEqual(s.disable, ["skill:c"]);
	assert.deepEqual(s.keep, ["ext:d"]);
	assert.equal(s.gaps?.length, 2);
	assert.equal(s.gaps?.[1].closest, "skill:a");
	assert.equal(s.reasons?.["skill:a"], "because");
	assert.equal(s.confidence?.["skill:a"], "high");
});

test("json: normalizeSuggestion rejects non-plan objects", () => {
	assert.equal(normalizeSuggestion({ hello: "world" }), undefined);
	assert.equal(normalizeSuggestion("not json"), undefined);
	assert.equal(snippet("a\n\nb  c", 20), "a b c");
});

test("json: repairs unescaped quotes and raw newlines inside strings", () => {
	const broken = `{"recommendation":"choose a deliberate "required" stance; use
new lines and "quoted" terms","design":"line1\nline2","openQuestions":["ok"]}`;
	const candidates = extractJsonCandidates(broken);
	assert.ok(candidates.length > 0, "should find a repaired candidate");
	const obj = candidates[candidates.length - 1] as Record<string, unknown>;
	assert.match(String(obj.recommendation), /deliberate "required" stance/);
	assert.match(String(obj.design), /line1\nline2/);
	assert.equal(escapeInnerQuotes('{"a":"b "c" d"}'), '{"a":"b \\"c\\" d"}');
});
