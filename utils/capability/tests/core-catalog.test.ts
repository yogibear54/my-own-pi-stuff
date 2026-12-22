import { test } from "node:test";
import assert from "node:assert/strict";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildCategories,
	findSkillRoots,
	getItems,
	isActive,
	restoreActive,
	setActive,
	snapshotActive,
	toggleLink,
} from "../core.ts";
import { scanCatalog } from "../catalog.ts";

function fixture(): {
	root: string;
	agentGit: string;
	agentDir: string;
	thirdPartyDir: string;
	cleanup: () => void;
} {
	const root = mkdtempSync(join(tmpdir(), "fit-core-"));
	const agentGit = join(root, "agent-git");
	const agentDir = join(root, "agent");
	const thirdPartyDir = join(root, "3rdparty");

	mkdirSync(join(agentGit, "skills", "alpha"), { recursive: true });
	writeFileSync(
		join(agentGit, "skills", "alpha", "SKILL.md"),
		'---\nname: alpha\ndescription: "Alpha skill for widgets"\n---\n# alpha\n',
	);
	mkdirSync(join(agentGit, "skills", "group", "beta"), { recursive: true });
	writeFileSync(
		join(agentGit, "skills", "group", "beta", "SKILL.md"),
		"---\nname: beta\ndescription: Beta skill for gadgets\n---\n",
	);
	mkdirSync(join(agentGit, "extensions", "dir-ext"), { recursive: true });
	writeFileSync(
		join(agentGit, "extensions", "dir-ext", "index.ts"),
		"/**\n * Directory extension description\n */\nexport default function () {}\n",
	);
	writeFileSync(
		join(agentGit, "extensions", "demo.ts"),
		"/**\n * Demo extension\n */\nexport default function () {}\n",
	);
	// Non-capability dirs that must be ignored by the catalog.
	mkdirSync(join(agentGit, "designs"), { recursive: true });
	mkdirSync(join(agentGit, "backlog"), { recursive: true });

	// Third-party skill
	mkdirSync(join(thirdPartyDir, "prov", "skills", "third"), {
		recursive: true,
	});
	writeFileSync(
		join(thirdPartyDir, "prov", "skills", "third", "SKILL.md"),
		"---\nname: third\ndescription: Third party skill\n---\n",
	);

	return {
		root,
		agentGit,
		agentDir,
		thirdPartyDir,
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
}

test("core: discovers nested skills, extensions and third-party skills", () => {
	const f = fixture();
	try {
		const categories = buildCategories(f.agentGit, f.agentDir, f.thirdPartyDir);
		const names = categories.map((c) => c.name);
		assert.ok(names.includes("Extensions"));
		assert.ok(names.includes("Skills"));
		assert.ok(names.includes("3rd-party · prov"));

		assert.deepEqual(findSkillRoots(join(f.agentGit, "skills")), [
			"alpha",
			"group/beta",
		]);
		const ext = categories.find((c) => c.name === "Extensions")!;
		assert.deepEqual(getItems(ext), ["demo.ts", "dir-ext"]);
	} finally {
		f.cleanup();
	}
});

test("core: toggle, setActive, snapshot and restore", () => {
	const f = fixture();
	try {
		const categories = buildCategories(f.agentGit, f.agentDir, f.thirdPartyDir);
		const skills = categories.find((c) => c.name === "Skills")!;
		const exts = categories.find((c) => c.name === "Extensions")!;

		assert.equal(isActive(skills, "alpha"), false);
		assert.equal(toggleLink(skills, "alpha"), true);
		assert.equal(isActive(skills, "alpha"), true);
		assert.ok(lstatSync(join(f.agentDir, "skills", "alpha")).isSymbolicLink());

		const snap = snapshotActive(categories);
		assert.ok(snap.includes("Skills::alpha"));

		assert.equal(setActive(skills, "group/beta", true).changed, true);
		assert.equal(setActive(exts, "demo.ts", true).changed, true);
		assert.ok(existsSync(join(f.agentDir, "skills", "group", "beta")));

		const report = restoreActive(categories, snap);
		assert.equal(report.failed.length, 0);
		assert.equal(isActive(skills, "group/beta"), false);
		assert.equal(isActive(exts, "demo.ts"), false);
		assert.equal(isActive(skills, "alpha"), true);
	} finally {
		f.cleanup();
	}
});

test("core: refuses to overwrite real files or write through symlinked parents", () => {
	const f = fixture();
	try {
		const categories = buildCategories(f.agentGit, f.agentDir, f.thirdPartyDir);
		const skills = categories.find((c) => c.name === "Skills")!;

		// A real file at the target must not be overwritten.
		mkdirSync(join(f.agentDir, "skills"), { recursive: true });
		writeFileSync(join(f.agentDir, "skills", "alpha"), "real file");
		const res = setActive(skills, "alpha", true);
		assert.equal(res.ok, false);
		assert.equal(isActive(skills, "alpha"), false);

		// A symlinked parent (whole-group link) must block nested activation.
		const targetGroup = join(f.agentDir, "skills", "group");
		symlinkSync(join(f.agentGit, "skills", "group"), targetGroup);
		const res2 = setActive(skills, "group/beta", true);
		// isActive reports false because the target path resolves through the
		// symlinked parent; setActive refuses to create through it.
		assert.equal(res2.ok, false);
	} finally {
		f.cleanup();
	}
});

test("catalog: scans skills and extensions with ids, metadata and active state", () => {
	const f = fixture();
	try {
		const metadata = {
			protected: ["demo"],
			extensions: {
				demo: {
					description: "Curated demo description",
					tags: ["demo", "widgets"],
					when: "Use for demos",
					protected: true,
				},
			},
		};
		const paths = {
			agentGit: f.agentGit,
			agentDir: f.agentDir,
			thirdPartyDir: f.thirdPartyDir,
		};
		const catalog = scanCatalog({ paths, metadata });
		const ids = catalog.map((c) => c.id);
		assert.deepEqual(ids, [
			"ext:demo",
			"ext:dir-ext",
			"skill:3rdparty/prov/third",
			"skill:alpha",
			"skill:group/beta",
		]);

		const alpha = catalog.find((c) => c.id === "skill:alpha")!;
		assert.equal(alpha.name, "alpha");
		assert.equal(alpha.description, "Alpha skill for widgets");
		assert.equal(alpha.active, false);
		assert.equal(alpha.group, undefined);

		const beta = catalog.find((c) => c.id === "skill:group/beta")!;
		assert.equal(beta.group, "group");

		const demo = catalog.find((c) => c.id === "ext:demo")!;
		assert.equal(demo.description, "Curated demo description");
		assert.deepEqual(demo.tags, ["demo", "widgets"]);
		assert.equal(demo.protected, true);

		const dirExt = catalog.find((c) => c.id === "ext:dir-ext")!;
		assert.match(dirExt.description, /Directory extension description/);
		assert.equal(dirExt.protected, false);

		const third = catalog.find((c) => c.id === "skill:3rdparty/prov/third")!;
		assert.equal(third.provider, "prov");
	} finally {
		f.cleanup();
	}
});
