/* Pi Durable tutorial — site shell, navigation, search, progress, quizzes. */
(() => {
	"use strict";

	const CHAPTERS = [
		{ id: "home", num: "00", title: "Start here", short: "Start here", file: "index.html", group: "start", desc: "What Pi Durable is, who this tutorial is for, and the fastest path through it.", keywords: ["overview", "introduction", "durable", "pi"], topics: [] },
		{ id: "why-durable", num: "01", title: "The Durability Gap", short: "Why Durable", file: "chapters/01-why-durable.html", group: "foundations", desc: "Why ordinary agent loops lose work, double-charge customers, and forget where they were — and the four ideas that fix it.", keywords: ["crash", "retry", "idempotency", "effect", "durable execution", "exactly once"], topics: ["Failure modes of an in-memory agent loop", "Intent, effect, receipt", "What durability actually buys you", "Where Pi Durable fits"] },
		{ id: "mental-model", num: "02", title: "The Mental Model", short: "Mental model", file: "chapters/02-mental-model.html", group: "foundations", desc: "Seven nouns, one write path. Learn the shape of the system before writing a line of code.", keywords: ["harness", "session", "conversation", "entry", "document", "task", "submission", "commit"], topics: ["Session vs Harness", "Conversations, entries, documents", "Tasks and submissions", "The commit pipeline", "Code vs state"] },
		{ id: "quick-start", num: "03", title: "Quick Start", short: "Quick start", file: "chapters/03-quick-start.html", group: "foundations", desc: "Install the packages, open a Harness, ask a question, read the transcript, and survive your first restart.", keywords: ["install", "npm", "bootstrap", "first app", "openai", "sqlite"], topics: ["Install and exports", "A minimal durable app", "Reading the answer", "Switching to a real model", "Persisting to SQLite"] },
		{ id: "transcripts", num: "04", title: "Transcripts & Commits", short: "Transcripts", file: "chapters/04-transcripts.html", group: "core", desc: "Entries are immutable facts; context is a view. Commits are atomic, ordered, and the only way state changes.", keywords: ["entries", "context", "head", "reset", "fork", "watch", "commit", "transaction"], topics: ["Entry kinds and channels", "Active context and heads", "Reset, compaction, and forks", "Atomic commits", "Views and watches"] },
		{ id: "documents", num: "05", title: "Documents", short: "Documents", file: "chapters/05-documents.html", group: "core", desc: "Typed, versioned JSON that lives beside the transcript — and changes in the same commit as the entries it describes.", keywords: ["defineDoc", "state", "rewindable", "snapshot", "checkpointWhen", "fork", "migration"], topics: ["Defining a document", "Scopes and lifetimes", "History and time travel", "Fork behavior", "checkpointWhen and bases", "Documents as app state"] },
		{ id: "tasks", num: "06", title: "Durable Tasks", short: "Tasks", file: "chapters/06-tasks.html", group: "core", desc: "Model every side effect as a state machine with a checkpoint. Learn the effect sandwich, memos, and durable sleeps.", keywords: ["defineTask", "phase", "checkpoint", "effect sandwich", "memo", "sleep", "replay"], topics: ["Anatomy of a task", "The effect sandwich", "Checkpoints and reruns", "Memos for deduplication", "Sleeping without an invocation", "Replay policy"] },
		{ id: "recovery", num: "07", title: "Recovery & Scheduling", short: "Recovery", file: "chapters/07-recovery.html", group: "core", desc: "Who runs next, who owns whom, what happens on abort, and how a crashed process picks up the pieces.", keywords: ["scheduler", "ownership", "abort", "restart", "crash loop", "parked", "task graph", "waiting"], topics: ["The scheduler loop", "Waiting and join policies", "Ownership and abort cascades", "Crash recovery", "Crash-loop parking", "The task graph"] },
		{ id: "inbox", num: "08", title: "Submissions & the Inbox", short: "Inbox", file: "chapters/08-inbox.html", group: "core", desc: "What happens when the user keeps typing. Steers, follow-ups, writes, idempotent requests, and handoff.", keywords: ["submit", "inbox", "steer", "follow-up", "write", "requestId", "busy", "reset", "handoff"], topics: ["Inputs vs writes", "Busy conversations", "Steer, follow-up, reject", "Exactly-once submissions", "Reset and handoff", "Failed runs"] },
		{ id: "extensions", num: "09", title: "Extensions, Tools & Hooks", short: "Extensions", file: "chapters/09-extensions.html", group: "advanced", desc: "Compose agents from named bundles: prompt sections, tools, hooks, wrappers, and your own tasks.", keywords: ["extension", "registry", "defineTool", "hook", "section", "wrapTool", "nested calls", "callers"], topics: ["The registry", "Tools and their three channels", "Hooks and wrappers", "Nested tool calls", "Per-conversation agent config", "Reload semantics"] },
		{ id: "code-mode", num: "10", title: "Code Mode", short: "Code mode", file: "chapters/10-code-mode.html", group: "advanced", desc: "Let the model write one program instead of many tool calls — with every call still durable, observable, and replayable.", keywords: ["codemode", "sandbox", "journal", "quickjs", "replay", "namespaces", "models"], topics: ["Why code mode", "The sandbox and journal", "Restart and divergence", "Namespaces and discovery", "Models inside scripts", "Cloudflare sandboxing"] },
		{ id: "prompt-compaction", num: "11", title: "Prompt, Agent & Compaction", short: "Prompt & compaction", file: "chapters/11-prompt-compaction.html", group: "advanced", desc: "Build a stable system prompt, change agent settings safely, and keep long conversations inside the context window.", keywords: ["system prompt", "section", "instructions", "compaction", "context window", "modelOverrides", "prompt cache"], topics: ["Sections and rendering", "Positional system entries", "Agent configuration", "Automatic and manual compaction", "Thresholds and model overrides", "Overflow recovery"] },
		{ id: "subagents", num: "12", title: "Subagents & Child Tasks", short: "Subagents", file: "chapters/12-subagents.html", group: "advanced", desc: "Compose work with owned conversations and child tasks — foreground delegation, background teams, and fail-fast fan-out.", keywords: ["subagent", "child task", "ownership", "failFast", "background", "structured concurrency"], topics: ["Owned conversations", "Foreground subagents", "Background subagents", "Child-task fan-out", "Abort and idle semantics", "Patterns and pitfalls"] },
		{ id: "hosting", num: "13", title: "Hosting & Wakeups", short: "Hosting", file: "chapters/13-hosting.html", group: "ship", desc: "Run on Node with SQLite or JSONL, or on Cloudflare Durable Objects that hibernate and wake on an alarm.", keywords: ["cloudflare", "durable object", "sqlite", "jsonl", "wake", "alarm", "sleep", "hibernate", "environment", "telemetry"], topics: ["Storage backends", "Node deployment", "Cloudflare Durable Objects", "Alarms, sleep, and hibernation", "Execution environments", "Telemetry"] },
		{ id: "production", num: "14", title: "Production Operations", short: "Production", file: "chapters/14-production.html", group: "ship", desc: "Failure policy, reports, parked tasks, retention, testing, security, and a deploy checklist you can actually use.", keywords: ["errors", "onReport", "parked", "restartLimit", "retention", "testing", "security", "checklist"], topics: ["The three error rules", "Reports and fault taxonomy", "Parked tasks and retries", "Retention and backups", "Testing and conformance", "Deployment checklist"] },
		{ id: "capstone", num: "15", title: "Capstone: Ship It", short: "Capstone", file: "chapters/15-capstone.html", group: "ship", desc: "Build a durable operations copilot end to end, then break it on purpose and watch it recover.", keywords: ["capstone", "project", "architecture", "example", "build", "exercises"], topics: ["The product and its invariants", "Documents and tasks", "Tools and subagents", "Hosting and alarms", "Failure drills", "Extensions and next steps"] },
		{ id: "reference", num: "16", title: "Reference & Glossary", short: "Reference", file: "reference.html", group: "reference", desc: "API signatures, status tables, glossary, and the footguns worth taping to your monitor.", keywords: ["api", "reference", "glossary", "cheat sheet", "signatures", "footguns"], topics: ["Package exports", "Session and Harness API", "Task and document API", "Status cheat sheet", "Glossary", "Footguns"] },
	];

	const GROUPS = [
		{ id: "start", label: "Start" },
		{ id: "foundations", label: "Foundations" },
		{ id: "core", label: "Core runtime" },
		{ id: "advanced", label: "Advanced" },
		{ id: "ship", label: "Ship it" },
		{ id: "reference", label: "Reference" },
	];

	const PROGRESS_KEY = "pi-durable-progress-v1";
	const THEME_KEY = "pi-durable-theme-v1";
	const CURRENT = document.body.dataset.chapter || "home";
	const ROOT = document.body.dataset.root || "";
	const CHAPTER_COUNT = CHAPTERS.filter((c) => c.num !== "00" && c.id !== "reference").length;
	const SOURCE_URL = "https://github.com/earendil-works/pi/tree/main/packages/durable";

	const $ = (sel, root = document) => root.querySelector(sel);
	const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

	function url(file) {
		return ROOT + file;
	}

	function chapterById(id) {
		return CHAPTERS.find((chapter) => chapter.id === id);
	}

	function loadProgress() {
		try {
			const raw = localStorage.getItem(PROGRESS_KEY);
			const parsed = raw ? JSON.parse(raw) : {};
			return { completed: parsed.completed && typeof parsed.completed === "object" ? parsed.completed : {}, last: parsed.last };
		} catch {
			return { completed: {}, last: undefined };
		}
	}

	function saveProgress(progress) {
		try {
			localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
		} catch {
			/* Storage can be disabled; progress is a convenience. */
		}
	}

	function progressCount(progress) {
		return CHAPTERS.filter((c) => c.num !== "00" && c.id !== "reference" && progress.completed[c.id]).length;
	}

	function setTheme(theme) {
		document.documentElement.dataset.theme = theme;
		try {
			localStorage.setItem(THEME_KEY, theme);
		} catch {
			/* ignore */
		}
		const meta = document.querySelector('meta[name="theme-color"]');
		if (meta) meta.content = theme === "light" ? "#f7f9fc" : "#060a11";
		const button = $("#theme-toggle");
		if (button) {
			button.setAttribute("aria-label", theme === "light" ? "Switch to dark theme" : "Switch to light theme");
			button.innerHTML = theme === "light" ? sunIcon() : moonIcon();
		}
	}

	function initialTheme() {
		const fromDom = document.documentElement.dataset.theme;
		if (fromDom === "light" || fromDom === "dark") return fromDom;
		try {
			const stored = localStorage.getItem(THEME_KEY);
			if (stored === "light" || stored === "dark") return stored;
		} catch {
			/* ignore */
		}
		return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
	}

	/* ------------------------------------------------------------------ icons */

	const icons = {
		search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
		menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
		close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
		arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
		book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M4 5.5v16"/><path d="M8 7h8M8 11h6"/></svg>',
		github: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .7a11.3 11.3 0 0 0-3.57 22.02c.57.1.78-.25.78-.55v-2.13c-3.18.69-3.85-1.35-3.85-1.35-.52-1.32-1.27-1.67-1.27-1.67-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.02 1.75 2.68 1.25 3.33.96.1-.74.4-1.25.73-1.54-2.54-.29-5.21-1.27-5.21-5.65 0-1.25.45-2.27 1.18-3.07-.12-.29-.51-1.45.11-3.02 0 0 .96-.3 3.15 1.17a10.9 10.9 0 0 1 5.74 0c2.19-1.47 3.15-1.17 3.15-1.17.62 1.57.23 2.73.11 3.02.73.8 1.18 1.82 1.18 3.07 0 4.39-2.68 5.35-5.23 5.64.41.35.78 1.05.78 2.12v3.14c0 .3.2.66.79.55A11.3 11.3 0 0 0 12 .7Z"/></svg>',
		play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.5v13l10-6.5z"/></svg>',
		bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m13 2-9 12h7l-1 8 9-12h-7z"/></svg>',
		shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
		layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/></svg>',
		clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
		network: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M6.5 17l4-3.5M17.5 17l-4-3.5"/></svg>',
		check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>',
	};

	function moonIcon() {
		return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/></svg>';
	}

	function sunIcon() {
		return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
	}

	function brandMark() {
		return '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="8" stroke="currentColor" stroke-opacity=".35"/><path d="M9 11h14M12 11v10M20 11v7c0 2 1.2 3 3 3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="24" cy="9" r="2" fill="currentColor"/></svg>';
	}

	/* ------------------------------------------------------------------ shell */

	function renderTopbar(progress) {
		const host = $("#topbar");
		if (!host) return;
		const pct = Math.round((progressCount(progress) / CHAPTER_COUNT) * 100);
		const menu = $("#sidebar")
			? `<button class="icon-btn menu-btn" id="menu-toggle" aria-label="Open chapter navigation" aria-expanded="false" aria-controls="sidebar">${icons.menu}</button>`
			: "";
		host.innerHTML = `
			<div class="topbar-inner">
				${menu}
				<a class="brand" href="${url("index.html")}" aria-label="Pi Durable tutorial home">
					<span class="brand-mark">${brandMark()}</span>
					<span class="brand-text"><strong>Pi Durable</strong><span>Field guide</span></span>
				</a>
				<nav class="topnav" aria-label="Primary">
					<a href="${url("index.html")}"${CURRENT === "home" ? ' aria-current="page"' : ""}>Learn</a>
					<a href="${url("reference.html")}"${CURRENT === "reference" ? ' aria-current="page"' : ""}>Reference</a>
					<a href="${SOURCE_URL}" target="_blank" rel="noreferrer">Source ↗</a>
				</nav>
				<span class="topbar-spacer"></span>
				<div class="topbar-actions">
					<button class="search-trigger" id="search-trigger" aria-label="Search the tutorial" aria-haspopup="dialog">
						${icons.search}<span>Search</span><span class="kbd">/</span>
					</button>
					<div class="progress-pill" title="Chapters completed">
						<span class="progress-ring" style="--p:${pct}" aria-hidden="true"></span>
						<span class="progress-text">${progressCount(progress)}/${CHAPTER_COUNT}</span>
					</div>
					<button class="icon-btn" id="theme-toggle" aria-label="Toggle theme">${moonIcon()}</button>
				</div>
			</div>`;
	}

	function renderSidebar(progress) {
		const host = $("#sidebar");
		if (!host) return;
		let html = "";
		for (const group of GROUPS) {
			const chapters = CHAPTERS.filter((chapter) => chapter.group === group.id);
			if (!chapters.length) continue;
			html += `<div class="side-group"><p class="side-label">${group.label}</p>`;
			for (const chapter of chapters) {
				const isCurrent = chapter.id === CURRENT;
				const done = Boolean(progress.completed[chapter.id]);
				html += `<a class="side-link${done ? " done" : ""}" href="${url(chapter.file)}"${isCurrent ? ' aria-current="page"' : ""}>
					<span class="side-num">${chapter.num}</span>
					<span>${chapter.short}</span>
					<span class="side-check" aria-label="${done ? "completed" : "not completed"}"></span>
				</a>`;
			}
			html += "</div>";
		}
		html += `<div class="side-foot">
			<p>Built from the <code>packages/durable</code> source at commit <code>73f8de80b</code>.</p>
			<p>The API is <strong>experimental</strong> and may change.</p>
			<button type="button" class="side-reset" id="reset-progress">Reset progress</button>
		</div>`;
		host.innerHTML = html;
	}

	function renderAllChapters() {
		const host = $("#all-chapters");
		if (!host) return;
		host.innerHTML = CHAPTERS.filter((chapter) => chapter.num !== "00")
			.map(
				(chapter) => `<a href="${url(chapter.file)}">
					<span class="ci-num">${chapter.num}</span>
					<b>${escapeHtml(chapter.title)}</b>
					<small>${escapeHtml(chapter.desc)}</small>
				</a>`,
			)
			.join("");
	}

	function renderFooter() {
		const host = $("#site-footer");
		if (!host) return;
		const year = new Date().getFullYear();
		host.innerHTML = `
			<div class="footer-inner">
				<div>
					<p><strong>Pi Durable — Field guide.</strong> A hands-on tutorial for the durable runtime in the pi monorepo.</p>
					<p>Source-verified against <code>packages/durable</code> at <code>73f8de80b</code>. Experimental API; verify against your installed version.</p>
				</div>
				<div class="footer-links" aria-label="Footer links">
					<a href="${url("index.html")}">Home</a>
					<a href="${url("reference.html")}">Reference</a>
					<a href="${SOURCE_URL}" target="_blank" rel="noreferrer">GitHub ↗</a>
					<a href="https://www.npmjs.com/package/@earendil-works/pi-durable" target="_blank" rel="noreferrer">npm ↗</a>
				</div>
			</div>
			<p style="max-width:1200px;margin:20px auto 0;color:var(--faint);font-size:11px">© ${year} · Tutorial content written for Pi Durable 1.3-era source. Pi Durable is experimental: read the changelog before deploying.</p>`;
	}

	/* ------------------------------------------------------------------ search */

	function buildSearchIndex() {
		return CHAPTERS.map((chapter) => ({
			...chapter,
			haystack: [chapter.title, chapter.desc, ...(chapter.topics || []), ...(chapter.keywords || [])].join(" ").toLowerCase(),
		}));
	}

	function searchChapters(query) {
		const q = query.trim().toLowerCase();
		if (!q) return CHAPTERS.filter((c) => c.num !== "00");
		const terms = q.split(/\s+/).filter(Boolean);
		const index = buildSearchIndex();
		return index
			.map((chapter) => {
				let score = 0;
				for (const term of terms) {
					if (!chapter.haystack.includes(term)) return { chapter, score: -1 };
					if (chapter.title.toLowerCase().includes(term)) score += 5;
					if (chapter.desc.toLowerCase().includes(term)) score += 2;
					if (chapter.keywords.some((k) => k.includes(term))) score += 3;
					score += 1;
				}
				return { chapter, score };
			})
			.filter((hit) => hit.score >= 0)
			.sort((a, b) => b.score - a.score)
			.slice(0, 8)
			.map((hit) => hit.chapter);
	}

	function renderSearchResults(query) {
		const host = $("#search-results");
		if (!host) return;
		const results = searchChapters(query);
		if (!results.length) {
			host.innerHTML = `<div class="search-empty">No chapters match “${escapeHtml(query)}”. Try “task”, “crash”, or “cloudflare”.</div>`;
			return;
		}
		host.innerHTML = results
			.map((chapter, index) => `<a class="search-result${index === 0 ? " active" : ""}" href="${url(chapter.file)}" data-result-index="${index}">
				<span class="sr-kind">Chapter ${chapter.num}</span>
				<strong>${escapeHtml(chapter.title)}</strong>
				<span>${escapeHtml(chapter.desc)}</span>
			</a>`)
			.join("");
	}

	function openSearch() {
		const modal = $("#search-modal");
		if (!modal) return;
		modal.hidden = false;
		document.body.classList.add("search-open");
		const input = $("#search-input");
		if (input) {
			input.value = "";
			renderSearchResults("");
			setTimeout(() => input.focus(), 20);
		}
	}

	function closeSearch() {
		const modal = $("#search-modal");
		if (!modal) return;
		modal.hidden = true;
		document.body.classList.remove("search-open");
	}

	function renderSearchModal() {
		const wrapper = document.createElement("div");
		wrapper.id = "search-modal";
		wrapper.className = "search-modal";
		wrapper.hidden = true;
		wrapper.setAttribute("role", "dialog");
		wrapper.setAttribute("aria-modal", "true");
		wrapper.setAttribute("aria-label", "Search the tutorial");
		wrapper.innerHTML = `
			<div class="search-box">
				<div class="search-input-wrap">
					${icons.search}
					<input id="search-input" type="search" autocomplete="off" spellcheck="false" placeholder="Search chapters, concepts, APIs…" aria-label="Search chapters">
					<button class="icon-btn" id="search-close" aria-label="Close search">${icons.close}</button>
				</div>
				<div class="search-results" id="search-results"></div>
				<div class="search-foot"><span>↑ ↓ to move · Enter to open · Esc to close</span><span>${CHAPTER_COUNT} chapters</span></div>
			</div>`;
		document.body.appendChild(wrapper);
	}

	function wireSearch() {
		const modal = $("#search-modal");
		if (!modal) return;
		modal.addEventListener("click", (event) => {
			if (event.target === modal) closeSearch();
		});
		$("#search-close")?.addEventListener("click", closeSearch);
		const input = $("#search-input");
		input?.addEventListener("input", () => renderSearchResults(input.value));
		input?.addEventListener("keydown", (event) => {
			const results = $$(".search-result");
			const active = $(".search-result.active");
			if (event.key === "ArrowDown") {
				event.preventDefault();
				if (!results.length) return;
				const next = results[(results.indexOf(active) + 1) % results.length];
				results.forEach((r) => r.classList.remove("active"));
				next.classList.add("active");
				next.scrollIntoView({ block: "nearest" });
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				if (!results.length) return;
				const index = results.indexOf(active);
				const prev = results[(index <= 0 ? results.length : index) - 1];
				results.forEach((r) => r.classList.remove("active"));
				prev.classList.add("active");
				prev.scrollIntoView({ block: "nearest" });
			} else if (event.key === "Enter") {
				event.preventDefault();
				const target = $(".search-result.active") || results[0];
				if (target) window.location.href = target.href;
			}
		});
		document.addEventListener("keydown", (event) => {
			const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "") || document.activeElement?.isContentEditable;
			if ((event.key === "/" && !typing) || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
				event.preventDefault();
				if (modal.hidden) openSearch();
				else closeSearch();
			}
			if (event.key === "Escape" && !modal.hidden) closeSearch();
		});
	}

	/* ------------------------------------------------------------------ code, tabs, links */

	function wireCodeBlocks() {
		$$(".code-card").forEach((card) => {
			const code = $("pre code", card);
			if (!code) return;
			if (window.hljs) {
				try {
					window.hljs.highlightElement(code);
				} catch {
					/* highlighting is optional */
				}
			}
			const head = $(".code-head", card);
			if (head && !$(".copy-btn", head)) {
				const lang = $(".code-lang", head)?.textContent || "code";
				const button = document.createElement("button");
				button.className = "copy-btn";
				button.type = "button";
				button.dataset.lang = lang.trim();
				button.textContent = "Copy";
				button.setAttribute("aria-label", "Copy code");
				button.addEventListener("click", async () => {
					const text = code.innerText;
					try {
						await navigator.clipboard.writeText(text);
						button.textContent = "Copied";
						button.classList.add("copied");
						setTimeout(() => {
							button.textContent = "Copy";
							button.classList.remove("copied");
						}, 1400);
					} catch {
						const range = document.createRange();
						range.selectNodeContents(code);
						const selection = window.getSelection();
						selection.removeAllRanges();
						selection.addRange(range);
						button.textContent = "Selected";
						setTimeout(() => {
							button.textContent = "Copy";
						}, 1400);
					}
				});
				head.appendChild(button);
			}
		});
	}

	function wireCodeTabs() {
		$$(".code-tabs").forEach((group) => {
			const buttons = $$(".tabbar button", group);
			const panels = $$(".tabpanel", group);
			buttons.forEach((button, index) => {
				button.addEventListener("click", () => {
					buttons.forEach((b) => b.setAttribute("aria-selected", "false"));
					panels.forEach((panel) => panel.classList.remove("active"));
					button.setAttribute("aria-selected", "true");
					panels[index]?.classList.add("active");
				});
			});
		});
	}

	function wireExternalLinks() {
		$$('a[href^="http"]').forEach((link) => {
			if (!link.target) link.target = "_blank";
			if (!link.rel) link.rel = "noreferrer";
		});
	}

	/* ------------------------------------------------------------------ headings + TOC */

	function slugify(text) {
		return text
			.toLowerCase()
			.replace(/[^\w\s-]/g, "")
			.trim()
			.replace(/\s+/g, "-")
			.replace(/-+/g, "-");
	}

	function prepareHeadings() {
		const used = new Set();
		$$("main h2, main h3").forEach((heading) => {
			if (!heading.id) {
				let slug = slugify(heading.textContent);
				if (!slug) slug = "section";
				let candidate = slug;
				let i = 2;
				while (used.has(candidate) || document.getElementById(candidate)) {
					candidate = `${slug}-${i++}`;
				}
				heading.id = candidate;
			}
			used.add(heading.id);
		});
	}

	function renderPageToc() {
		const host = $("#pagetoc");
		const headings = $$("main h2, main h3");
		if (!host) return;
		if (!headings.length) {
			host.innerHTML = "";
			return;
		}
		host.innerHTML = `<p class="pagetoc-label">On this page</p>` +
			headings
				.map((heading) => `<a class="${heading.tagName === "H3" ? "toc-h3" : ""}" href="#${heading.id}">${escapeHtml(heading.textContent)}</a>`)
				.join("");
		const links = $$("a", host);
		const observer = new IntersectionObserver(
			(entries) => {
				const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
				if (!visible.length) return;
				const id = visible[0].target.id;
				links.forEach((link) => link.classList.toggle("active", link.getAttribute("href") === `#${id}`));
			},
			{ rootMargin: "-80px 0px -70% 0px", threshold: [0, 1] },
		);
		headings.forEach((heading) => observer.observe(heading));
	}

	/* ------------------------------------------------------------------ chapter end */

	function renderChapterEnd(progress) {
		if (CURRENT === "home" || CURRENT === "reference") return;
		const main = $("main");
		if (!main || $(".chapter-complete")) return;
		const current = chapterById(CURRENT);
		if (!current) return;
		const index = CHAPTERS.findIndex((c) => c.id === CURRENT);
		const prev = CHAPTERS[index - 1];
		const next = CHAPTERS[index + 1];
		const done = Boolean(progress.completed[CURRENT]);

		const complete = document.createElement("section");
		complete.className = "chapter-complete";
		complete.innerHTML = `
			<div>
				<strong>${done ? "Chapter complete" : "Finished this chapter?"}</strong>
				<p>${done ? "Nice. Your progress is saved in this browser." : "Mark it complete to track your path. You can change this later."}</p>
			</div>
			<button class="complete-btn${done ? " done" : ""}" id="complete-btn" type="button" aria-pressed="${done}">
				${done ? icons.check : ""}<span>${done ? "Completed" : "Mark chapter complete"}</span>
			</button>`;

		const nav = document.createElement("nav");
		nav.className = "chapter-nav";
		nav.setAttribute("aria-label", "Chapter navigation");
		nav.innerHTML = `
			${prev ? `<a class="prev" href="${url(prev.file)}"><span class="nav-dir">← Previous</span><span class="nav-title">${escapeHtml(prev.title)}</span></a>` : `<span></span>`}
			${next ? `<a class="next" href="${url(next.file)}"><span class="nav-dir">Next →</span><span class="nav-title">${escapeHtml(next.title)}</span></a>` : `<a class="next" href="${url("reference.html")}"><span class="nav-dir">Next →</span><span class="nav-title">Reference & Glossary</span></a>`}`;

		main.appendChild(complete);
		main.appendChild(nav);
		complete.querySelector("#complete-btn")?.addEventListener("click", () => {
			toggleComplete(CURRENT);
		});
	}

	function setComplete(id, done) {
		const progress = loadProgress();
		if (done) progress.completed[id] = true;
		else delete progress.completed[id];
		progress.last = id;
		saveProgress(progress);
		refreshProgressUI(progress);
		const button = $("#complete-btn");
		if (button) {
			button.classList.toggle("done", done);
			button.setAttribute("aria-pressed", String(done));
			button.innerHTML = `${done ? icons.check : ""}<span>${done ? "Completed" : "Mark chapter complete"}</span>`;
			const title = $(".chapter-complete strong");
			const note = $(".chapter-complete p");
			if (title) title.textContent = done ? "Chapter complete" : "Finished this chapter?";
			if (note) note.textContent = done ? "Nice. Your progress is saved in this browser." : "Mark it complete to track your path. You can change this later.";
		}
	}

	function toggleComplete(id) {
		const progress = loadProgress();
		setComplete(id, !progress.completed[id]);
	}

	function refreshProgressUI(progress) {
		const count = progressCount(progress);
		const pct = Math.round((count / CHAPTER_COUNT) * 100);
		const ring = $(".progress-ring");
		if (ring) ring.style.setProperty("--p", String(pct));
		const text = $(".progress-text");
		if (text) text.textContent = `${count}/${CHAPTER_COUNT}`;
		$$(".side-link").forEach((link) => {
			const href = link.getAttribute("href") || "";
			const chapter = CHAPTERS.find((c) => href.endsWith(c.file));
			if (!chapter) return;
			const done = Boolean(progress.completed[chapter.id]);
			link.classList.toggle("done", done);
			const check = $(".side-check", link);
			if (check) check.setAttribute("aria-label", done ? "completed" : "not completed");
		});
		const homeCount = $("#home-progress-count");
		if (homeCount) homeCount.textContent = `${count} of ${CHAPTER_COUNT} chapters complete`;
		const homeBar = $("#home-progress-bar");
		if (homeBar) homeBar.style.width = `${pct}%`;
		const homeContinue = $("#home-continue");
		if (homeContinue) {
			const next = CHAPTERS.find((chapter) => chapter.num !== "00" && chapter.id !== "reference" && !progress.completed[chapter.id]);
			if (next) {
				homeContinue.href = url(next.file);
				homeContinue.textContent = count === 0 ? "Start Chapter 1" : `Continue: ${next.short}`;
			} else {
				homeContinue.href = url("reference.html");
				homeContinue.textContent = "Review the reference";
			}
		}
	}

	/* ------------------------------------------------------------------ quiz */

	function wireQuizzes() {
		$$("[data-quiz]").forEach((quiz) => {
			const questions = $$(".quiz-q", quiz);
			const result = $(".quiz-result", quiz);
			const button = $(".quiz-check", quiz);
			const reset = $(".quiz-reset", quiz);
			button?.addEventListener("click", () => {
				let correct = 0;
				let answered = 0;
				questions.forEach((question) => {
					const answer = question.dataset.answer;
					const picked = $("input:checked", question);
					const labels = $$("label", question);
					labels.forEach((label) => label.classList.remove("correct", "picked"));
					question.classList.remove("wrong", "correct");
					question.classList.add("answered");
					if (!picked) return;
					answered += 1;
					if (picked.value === answer) {
						correct += 1;
						question.classList.add("correct");
						$(`label input[value="${answer}"]`, question)?.closest("label")?.classList.add("correct");
					} else {
						question.classList.add("wrong");
						picked.closest("label")?.classList.add("picked");
						$(`label input[value="${answer}"]`, question)?.closest("label")?.classList.add("correct");
					}
				});
				if (result) {
					result.textContent = `${correct} / ${questions.length} correct${answered < questions.length ? " — answer the rest to finish" : ""}`;
				}
				if (correct === questions.length && answered === questions.length) {
					setComplete(CURRENT, true);
					if (result) result.textContent = `${correct} / ${questions.length} correct — chapter marked complete.`;
				}
			});
			reset?.addEventListener("click", () => {
				questions.forEach((question) => {
					question.classList.remove("answered", "correct", "wrong");
					$$("label", question).forEach((label) => label.classList.remove("correct", "picked"));
					$$("input", question).forEach((input) => {
						input.checked = false;
					});
				});
				if (result) result.textContent = "";
			});
		});
	}

	/* ------------------------------------------------------------------ helpers */

	function escapeHtml(value) {
		return String(value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function wireMenu() {
		const toggle = $("#menu-toggle");
		if (!toggle) return;
		toggle.addEventListener("click", () => {
			const open = document.body.classList.toggle("nav-open");
			toggle.setAttribute("aria-expanded", String(open));
			toggle.setAttribute("aria-label", open ? "Close chapter navigation" : "Open chapter navigation");
		});
		document.addEventListener("click", (event) => {
			if (!document.body.classList.contains("nav-open")) return;
			if (event.target.closest("#sidebar") || event.target.closest("#menu-toggle")) return;
			document.body.classList.remove("nav-open");
			toggle.setAttribute("aria-expanded", "false");
		});
		document.addEventListener("keydown", (event) => {
			if (event.key === "Escape") {
				document.body.classList.remove("nav-open");
				toggle.setAttribute("aria-expanded", "false");
			}
		});
	}

	function wireReset() {
		$("#reset-progress")?.addEventListener("click", () => {
			if (!window.confirm("Reset all chapter progress and the saved theme?")) return;
			try {
				localStorage.removeItem(PROGRESS_KEY);
				localStorage.removeItem(THEME_KEY);
			} catch {
				/* ignore */
			}
			window.location.reload();
		});
	}

	function wireTheme() {
		$("#theme-toggle")?.addEventListener("click", () => {
			setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
		});
	}

	/* ------------------------------------------------------------------ boot */

	function boot() {
		const progress = loadProgress();
		setTheme(initialTheme());
		renderTopbar(progress);
		renderSidebar(progress);
		renderSearchModal();
		renderFooter();
		renderAllChapters();
		prepareHeadings();
		renderPageToc();
		renderChapterEnd(progress);
		wireMenu();
		wireTheme();
		wireReset();
		wireSearch();
		wireCodeBlocks();
		wireCodeTabs();
		wireQuizzes();
		wireExternalLinks();
		refreshProgressUI(progress);
	}

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
	else boot();
})();
