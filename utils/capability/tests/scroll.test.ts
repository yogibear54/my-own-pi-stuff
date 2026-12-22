import { test } from "node:test";
import assert from "node:assert/strict";
import {
	clampScroll,
	pageStep,
	scrollMetrics,
	scrollStatusText,
	scrollWindow,
	thumbRow,
} from "../../../extensions/capability-fit/ui/detail-pane.ts";

test("scroll: clampScroll bounds and non-finite input", () => {
	assert.equal(clampScroll(-5, 100, 10), 0);
	assert.equal(clampScroll(500, 100, 10), 90);
	assert.equal(clampScroll(40, 100, 10), 40);
	assert.equal(clampScroll(Number.NaN, 100, 10), 0);
	assert.equal(clampScroll(0, 5, 10), 0); // content fits
});

test("scroll: metrics report above/below and overflow", () => {
	const m = scrollMetrics(30, 100, 10);
	assert.equal(m.overflow, true);
	assert.equal(m.maxScroll, 90);
	assert.equal(m.scrollTop, 30);
	assert.equal(m.above, 30);
	assert.equal(m.below, 60);
	assert.equal(scrollStatusText(m), "▲ 30 above · ▼ 60 below");

	const fits = scrollMetrics(0, 5, 10);
	assert.equal(fits.overflow, false);
	assert.equal(fits.maxScroll, 0);
	assert.equal(scrollStatusText(fits), "");
});

test("scroll: window slices and clamps", () => {
	const lines = Array.from({ length: 25 }, (_, i) => `line ${i}`);
	assert.deepEqual(scrollWindow(lines, 0, 5), ["line 0", "line 1", "line 2", "line 3", "line 4"]);
	assert.deepEqual(scrollWindow(lines, 20, 5), ["line 20", "line 21", "line 22", "line 23", "line 24"]);
	// Oversized scroll is clamped to the last page.
	assert.deepEqual(scrollWindow(lines, 999, 5), ["line 20", "line 21", "line 22", "line 23", "line 24"]);
	assert.deepEqual(scrollWindow([], 5, 5), []);
});

test("scroll: page step leaves one line of overlap", () => {
	assert.equal(pageStep(10), 9);
	assert.equal(pageStep(1), 1);
	assert.equal(pageStep(0), 1);
});

test("scroll: thumb row tracks scroll position", () => {
	const top = scrollMetrics(0, 100, 10);
	const mid = scrollMetrics(45, 100, 10);
	const bottom = scrollMetrics(90, 100, 10);
	assert.equal(thumbRow(top), 0);
	assert.equal(thumbRow(mid), 5);
	assert.equal(thumbRow(bottom), 9);
	assert.equal(thumbRow(scrollMetrics(0, 5, 10)), undefined);
});

test("scroll: resize clamps scrollTop into the new max", () => {
	// Scrolled to 40 with 10 rows visible (content 100).
	const before = scrollMetrics(40, 100, 10);
	assert.equal(before.scrollTop, 40);
	// Terminal gets much taller: content now fits.
	const after = scrollMetrics(40, 100, 200);
	assert.equal(after.scrollTop, 0);
	assert.equal(after.overflow, false);
});
