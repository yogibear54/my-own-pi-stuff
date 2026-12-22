import { test } from "node:test";
import assert from "node:assert/strict";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createBacklogStub,
	findBacklogItem,
	listBacklog,
	nextBacklogStatus,
	promoteBacklogItem,
	regenerateBacklogIndex,
	saveBacklogItem,
	updateBacklogStatus,
} from "../backlog.ts";

function setup() {
	const root = mkdtempSync(join(tmpdir(), "fit-backlog-"));
	const backlog = join(root, "backlog");
	const building = join(root, "building");
	return {
		root,
		backlog,
		building,
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
}

test("backlog: create stub, dedupe, list, index", () => {
	const f = setup();
	try {
		const created = createBacklogStub(
			{
				requirement: "Form validation helper",
				request: "build a landing page with a form",
				kind: "skill",
				status: "idea",
			},
			{ root: f.backlog, buildingRoot: f.building },
		);
		assert.equal(created.created, true);
		assert.equal(created.item.slug, "form-validation-helper");
		assert.equal(created.item.status, "idea");
		assert.ok(existsSync(created.item.path));
		assert.match(readFileSync(created.item.path, "utf-8"), /## Requirement \/ gap/);

		const again = createBacklogStub(
			{ requirement: "Form validation helper", kind: "skill" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		assert.equal(again.created, false);
		assert.equal(again.item.id, created.item.id);
		assert.equal(listBacklog({ root: f.backlog }).length, 1);

		const index = readFileSync(join(f.backlog, "README.md"), "utf-8");
		assert.match(index, /Form validation helper/);
	} finally {
		f.cleanup();
	}
});

test("backlog: status cycling and persistence", () => {
	const f = setup();
	try {
		const { item } = createBacklogStub(
			{ requirement: "Voice notes", kind: "extension" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		assert.equal(item.kind, "extension");
		assert.equal(nextBacklogStatus("idea"), "researching");
		assert.equal(nextBacklogStatus("shipped"), "idea");

		const updated = updateBacklogStatus(
			item.id,
			"ready",
			{ root: f.backlog, buildingRoot: f.building },
		)!;
		assert.equal(updated.status, "ready");
		assert.equal(findBacklogItem("voice-notes", { root: f.backlog })?.status, "ready");
		assert.match(readFileSync(join(f.backlog, "README.md"), "utf-8"), /ready/);
	} finally {
		f.cleanup();
	}
});

test("backlog: malformed file is listed with an error and does not break others", () => {
	const f = setup();
	try {
		createBacklogStub(
			{ requirement: "Valid idea", kind: "skill" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		mkdirSync(join(f.backlog, "skills"), { recursive: true });
		writeFileSync(join(f.backlog, "skills", "broken.md"), "no frontmatter here");
		const items = listBacklog({ root: f.backlog });
		assert.equal(items.length, 2);
		const broken = items.find((i) => i.slug === "broken")!;
		assert.equal(broken.error, "invalid frontmatter");
		const valid = items.find((i) => i.slug === "valid-idea")!;
		assert.equal(valid.error, undefined);
		// regenerate index skips malformed items
		const indexPath = regenerateBacklogIndex({ root: f.backlog });
		const index = readFileSync(indexPath, "utf-8");
		assert.match(index, /Valid idea/);
		assert.doesNotMatch(index, /broken/);
	} finally {
		f.cleanup();
	}
});

test("backlog: save complete proposal updates the same slug", () => {
	const f = setup();
	try {
		const stub = createBacklogStub(
			{ requirement: "PDF form filling", kind: "skill", status: "idea" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		const saved = saveBacklogItem(
			{
				id: stub.item.id,
				slug: stub.item.slug,
				kind: "extension",
				status: "ready",
				title: "PDF form filling",
				created: stub.item.created,
				request: stub.item.request,
				tags: ["pdf", "forms"],
				body: "## Recommendation\n\nBuild a small extension.\n",
			},
			{ root: f.backlog, buildingRoot: f.building },
		);
		assert.equal(saved.kind, "extension");
		assert.equal(saved.status, "ready");
		assert.ok(saved.path.includes(join("extensions", "pdf-form-filling.md")));
		// The old skill stub is still there (caller cleans it up); the new item exists.
		assert.ok(existsSync(saved.path));
	} finally {
		f.cleanup();
	}
});

test("backlog: promote creates an inactive scaffold outside agent dir", () => {
	const f = setup();
	try {
		createBacklogStub(
			{ requirement: "Form validation helper", kind: "skill" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		const res = promoteBacklogItem("form-validation-helper", {
			root: f.backlog,
			buildingRoot: f.building,
		});
		assert.equal(res.ok, true);
		assert.ok(res.path && existsSync(res.path));
		assert.ok(res.path!.includes(join("building", "skills", "form-validation-helper", "SKILL.md")));
		// Scaffold is a real file, not a symlink.
		assert.equal(lstatSync(res.path!).isSymbolicLink(), false);
		assert.match(readFileSync(res.path!, "utf-8"), /name: form-validation-helper/);
	} finally {
		f.cleanup();
	}
});

test("backlog: promote extension and both kinds", () => {
	const f = setup();
	try {
		createBacklogStub(
			{ requirement: "Browser diff helper", kind: "both" },
			{ root: f.backlog, buildingRoot: f.building },
		);
		const res = promoteBacklogItem("browser-diff-helper", {
			root: f.backlog,
			buildingRoot: f.building,
		});
		assert.equal(res.ok, true);
		assert.equal(res.paths?.length, 2);
		assert.ok(res.paths!.some((p) => p.endsWith("SKILL.md")));
		assert.ok(res.paths!.some((p) => p.endsWith("index.ts")));
	} finally {
		f.cleanup();
	}
});
