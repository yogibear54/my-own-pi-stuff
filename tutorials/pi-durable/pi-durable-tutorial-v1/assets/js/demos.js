/* Pi Durable tutorial — interactive labs. Vanilla JS, no dependencies. */
(() => {
	"use strict";

	const $ = (sel, root = document) => root.querySelector(sel);
	const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

	function esc(value) {
		return String(value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function shell({ title, subtitle, body, icon = "lab" }) {
		const iconSvg =
			icon === "clock"
				? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
				: icon === "network"
					? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M6.5 17l4-3.5M17.5 17l-4-3.5"/></svg>'
					: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3"/><path d="M7.5 15h9"/></svg>';
		return `<div class="demo-head"><span class="demo-icon">${iconSvg}</span><div><h3>${esc(title)}</h3><p>${esc(subtitle)}</p></div></div><div class="demo-body">${body}</div>`;
	}

	function button(label, action, kind = "") {
		return `<button type="button" class="demo-btn${kind ? ` demo-btn--${kind}` : ""}" data-action="${action}">${label}</button>`;
	}

	/* ======================================================================
	   Context deriver
	   ====================================================================== */

	const CONTEXT_ENTRIES = [
		{ kind: "pi.system", title: "system baseline", text: "You are a coding agent. Use tools to inspect the repo.", type: "system" },
		{ kind: "pi.user", title: "user input", text: "Fix the failing login test.", type: "user" },
		{ kind: "pi.assistant", title: "assistant + tool call", text: "I’ll run the suite first.", type: "assistant", tool: "bash({ command: 'npm test' })" },
		{ kind: "pi.tool-result", title: "tool result", text: "1 failing: auth.test.ts › rejects expired token", type: "tool" },
		{ kind: "pi.user", title: "user input", text: "Also update the docs.", type: "user" },
		{ kind: "pi.assistant", title: "assistant answer", text: "I’ll fix the test, then update the docs.", type: "assistant" },
	];

	function initContext(host, body) {
		body.innerHTML = `
			<div class="demo-controls">
				${button("Append reset", "reset")}
				${button("Append compaction", "compact")}
				${button("Omit tool result (edit)", "omit", "ghost")}
				${button("Fork at entry 4", "fork", "ghost")}
				<span class="demo-spacer"></span>
				${button("Reset lab", "clear", "ghost")}
			</div>
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>Stored history (append-only)</h4>
					<div class="entry-list" data-role="history"></div>
				</div>
				<div class="demo-pane">
					<h4>What the next model request sees</h4>
					<div class="entry-list" data-role="context"></div>
					<div class="demo-readout" data-role="readout"></div>
				</div>
				<div class="demo-pane demo-pane--wide">
					<p class="demo-note" data-role="note"></p>
				</div>
			</div>`;

		let mode = "full";
		const history = $('[data-role="history"]', body);
		const context = $('[data-role="context"]', body);
		const readout = $('[data-role="readout"]', body);
		const note = $('[data-role="note"]', body);

		function allEntries() {
			const entries = CONTEXT_ENTRIES.map((entry) => ({ ...entry }));
			if (mode === "reset") {
				entries.push({ kind: "pi.reset", title: "reset + handoff", text: "We were fixing auth.test.ts. Continue from there.", type: "reset", head: "self" });
			}
			if (mode === "compact") {
				entries.push({ kind: "pi.compaction", title: "compaction summary", text: "Summary: user reported a failing auth test. The suite shows one failure in auth.test.ts. Docs still need updating.", type: "compaction", head: 4 });
			}
			return entries;
		}

		function activeIndices(entries) {
			const last = entries.length - 1;
			if (mode === "reset") {
				return { indices: [last], label: "Reset wrote head:\"self\" — everything before it is still stored, but out of context." };
			}
			if (mode === "compact") {
				return { indices: [last, 4, 5].filter((index) => index < entries.length), label: "Compaction wrote head:firstKept — the summary plus entries from the first kept entry onward." };
			}
			if (mode === "fork") {
				return { indices: [0, 1, 2, 3], label: "A fork at entry 4 sees the parent through that entry, inclusively. The parent conversation is unchanged." };
			}
			if (mode === "omit") {
				return { indices: [0, 1, 2, 3, 4, 5], omit: 3, label: "An edit is context-only: entry 4 stays in storage, but the model does not receive it. A tool call left without a result gets a synthesized error." };
			}
			return { indices: [0, 1, 2, 3, 4, 5], label: "No heads or edits. The active transcript is the whole stored history, and the model context is derived from it." };
		}

		function renderRow(entry, index, { active, omitted } = {}) {
			return `<div class="entry-row${active ? " kept" : " dim"}">
				<span class="entry-kind">${esc(entry.kind)}</span>
				<span class="entry-text"><b>${esc(entry.title)}</b>${esc(entry.text)}${entry.tool ? `<br><span class="mono">${esc(entry.tool)}</span>` : ""}</span>
				${omitted ? '<span class="chip chip--rose">omitted</span>' : ""}
				${entry.head === "self" ? '<span class="chip chip--amber">head:self</span>' : ""}
			</div>`;
		}

		function render() {
			const entries = allEntries();
			const range = activeIndices(entries);
			const activeSet = new Set(range.indices);
			history.innerHTML = entries.map((entry, index) => renderRow(entry, index, { active: activeSet.has(index) })).join("");
			const visible = range.indices.filter((index) => range.omit === undefined || index !== range.omit);
			context.innerHTML = visible.length
				? visible.map((index) => renderRow(entries[index], index, { active: true, omitted: false })).join("")
				: '<p class="demo-note">The active context is empty. The model would receive no prior messages.</p>';
			readout.innerHTML = `<span><b>${entries.length}</b> stored entries</span><span><b>${visible.length}</b> in active context</span><span>mode <b>${esc(mode)}</b></span>`;
			note.textContent = range.label;
		}

		body.addEventListener("click", (event) => {
			const action = event.target.closest("[data-action]")?.dataset.action;
			if (!action) return;
			if (action === "clear") mode = "full";
			else mode = action;
			render();
		});

		render();
	}

	/* ======================================================================
	   Crash lab: the effect sandwich
	   ====================================================================== */

	function initCrash(host, body) {
		body.innerHTML = `
			<div class="demo-controls">
				<select data-role="crash" aria-label="Crash injection point">
					<option value="none">Crash: never</option>
					<option value="prepare">Crash before the intent commit</option>
					<option value="charge" selected>Crash after charging, before saving the receipt</option>
					<option value="confirm">Crash after saving the receipt, before terminal</option>
				</select>
				${button("Step", "step", "primary")}
				${button("Run", "run")}
				${button("Restart process", "restart")}
				<span class="demo-spacer"></span>
				${button("Reset lab", "reset", "ghost")}
			</div>
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>Durable store</h4>
					<div class="state-grid" data-role="store"></div>
					<pre class="script" data-role="checkpoint" style="margin-top:10px"></pre>
				</div>
				<div class="demo-pane">
					<h4>External effect: the bank</h4>
					<div class="state-grid" data-role="ledger"></div>
					<div class="demo-readout" data-role="stats"></div>
				</div>
				<div class="demo-pane">
					<h4>Task code (the sandwich)</h4>
					<pre class="script" data-role="code"></pre>
				</div>
				<div class="demo-pane">
					<h4>What happened</h4>
					<ul class="timeline" data-role="log"></ul>
				</div>
			</div>
			<p class="demo-note" data-role="note"></p>`;

		const code = `prepare: commit({ phase: "charge", key: "payment-42" })
charge:  receipt = bank.charge("payment-42", 500)
charge:  commit({ phase: "confirm", receipt })
confirm: commit({ status: "terminal", result: receipt })`;

		let store;
		let ledger;
		let log;
		let crashed;
		let hasCrashed;
		let done;
		let invocations;
		let crashAt = "charge";

		function reset() {
			store = { checkpoint: null, memo: null, receipt: null, terminal: false, restarts: 0 };
			ledger = { key: null, amount: 0, charges: 0, deduplicated: 0 };
			log = [];
			crashed = false;
			hasCrashed = false;
			done = false;
			invocations = 0;
			add("info", "Task created", "No checkpoint yet. The scheduler may reserve it.");
			render();
		}

		function add(kind, title, text) {
			log.unshift({ kind, title, text });
			if (log.length > 7) log.pop();
		}

		function phase() {
			return store.checkpoint?.phase ?? "prepare";
		}

		function crash(label) {
			crashed = true;
			hasCrashed = true;
			add("bad", "Process lost", `${label}. In-memory state is gone; storage and the bank are not.`);
		}

		function step() {
			if (crashed || done) return;
			invocations += 1;
			const p = phase();
			if (p === "prepare") {
				if (crashAt === "prepare" && !hasCrashed) {
					crash("Crashed before the intent commit");
					return;
				}
				store.checkpoint = { phase: "charge", key: "payment-42" };
				add("ok", "Intent committed", "checkpoint = { phase: \"charge\", key: \"payment-42\" }");
				return;
			}
			if (p === "charge") {
				const key = store.checkpoint.key;
				if (ledger.key === null) {
					ledger.key = key;
					ledger.amount = 500;
					ledger.charges += 1;
					add("ok", "Bank charged $500", `key=${key}`);
				} else {
					ledger.deduplicated += 1;
					add("ok", "Bank returned the same receipt", `key=${key} was already charged; no second charge.`);
				}
				if (crashAt === "charge" && !hasCrashed) {
					crash("Crashed after the effect, before the receipt commit");
					return;
				}
				const receipt = "rcpt_7f3a";
				store.receipt = receipt;
				store.memo = { "chain:receipt": receipt };
				store.checkpoint = { phase: "confirm", receipt };
				add("ok", "Receipt committed", `checkpoint = { phase: "confirm", receipt: "${receipt}" }`);
				return;
			}
			if (p === "confirm") {
				if (crashAt === "confirm" && !hasCrashed) {
					crash("Crashed after the receipt, before the terminal commit");
					return;
				}
				store.terminal = true;
				done = true;
				store.checkpoint = null;
				add("ok", "Terminal receipt", "The task is done. A restart will not run it again.");
			}
		}

		function render() {
			const cp = store.checkpoint ? JSON.stringify(store.checkpoint) : "null";
			$('[data-role="store"]', body).innerHTML = `
				<div class="state-box"><b>checkpoint</b><span>${store.checkpoint ? esc(store.checkpoint.phase) : "—"}</span></div>
				<div class="state-box"><b>terminal</b><span>${store.terminal ? "yes" : "no"}</span></div>
				<div class="state-box"><b>memo</b><span>${store.memo ? esc(Object.keys(store.memo)[0]) : "—"}</span></div>
				<div class="state-box"><b>restarts</b><span>${store.restarts}</span></div>`;
			$('[data-role="checkpoint"]', body).textContent = `checkpoint = ${cp}`;
			$('[data-role="ledger"]', body).innerHTML = `
				<div class="state-box"><b>charges</b><span>${ledger.charges}</span></div>
				<div class="state-box"><b>total</b><span>$${ledger.amount}</span></div>
				<div class="state-box"><b>deduplicated</b><span>${ledger.deduplicated}</span></div>
				<div class="state-box"><b>key</b><span>${esc(ledger.key ?? "—")}</span></div>`;
			$('[data-role="stats"]', body).innerHTML = `<span>steps <b>${invocations}</b></span><span>status <b>${crashed ? "CRASHED" : done ? "DONE" : "LIVE"}</b></span>`;
			$('[data-role="log"]', body).innerHTML = log
				.map((item) => `<li class="${item.kind}"><b>${esc(item.title)}</b>${esc(item.text)}</li>`)
				.join("");
			const activeLine = crashed ? -1 : phase() === "prepare" ? 0 : phase() === "charge" ? 2 : 3;
			$('[data-role="code"]', body).innerHTML = code
				.split("\n")
				.map((line, index) => `<span class="line${index === activeLine ? " active" : ""}">${esc(line)}</span>`)
				.join("");
			$('[data-role="note"]', body).textContent = crashed
				? "The process is gone. Click “Restart process”: the Harness reopens storage, reconciles the running task to pending, and resumes at the last committed checkpoint. The effect may already have happened — that is why the key is stored before the call."
				: done
					? "The terminal receipt is durable. Reopening the Harness finds a terminal task, not a task to rerun. The external charge happened once."
					: "Step through the sandwich: save intent → perform the effect → save the outcome. Change the crash point to see which rerun is safe and which needs an idempotency key.";
		}

		body.addEventListener("click", (event) => {
			const action = event.target.closest("[data-action]")?.dataset.action;
			if (!action) return;
			if (action === "reset") reset();
			if (action === "step") step();
			if (action === "run") {
				for (let i = 0; i < 10 && !crashed && !done; i++) step();
				render();
			}
			if (action === "restart") {
				if (!crashed) return;
				crashed = false;
				store.restarts += 1;
				invocations = 0;
				add("info", "Process restarted", `Reopened storage; restart count is now ${store.restarts}.`);
				render();
			}
			render();
		});

		$('[data-role="crash"]', body).addEventListener("change", (event) => {
			crashAt = event.target.value;
			reset();
		});

		reset();
	}

	/* ======================================================================
	   Inbox simulator
	   ====================================================================== */

	function initInbox(host, body) {
		body.innerHTML = `
			<div class="demo-controls">
				${button("Submit first question", "start", "primary")}
				${button("Follow-up", "follow")}
				${button("Steer", "steer")}
				${button("Display-only write", "write")}
				${button("Reject while busy", "reject", "ghost")}
				<span class="demo-spacer"></span>
				${button("Release answer", "release")}
				${button("Reset lab", "reset", "ghost")}
			</div>
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>pi.inbox</h4>
					<div class="entry-list" data-role="inbox"></div>
					<div class="demo-readout" data-role="status"></div>
				</div>
				<div class="demo-pane">
					<h4>Transcript</h4>
					<div class="entry-list" data-role="transcript"></div>
				</div>
				<div class="demo-pane demo-pane--wide">
					<ul class="timeline" data-role="log"></ul>
				</div>
			</div>
			<p class="demo-note">A write that changes nothing the model sees is appended immediately, even mid-run. Inputs queue as follow-ups by default, or join the current run as steers. A rejected submission throws <code>ConversationBusy</code>.</p>`;

		let busy;
		let run;
		let queue;
		let transcript;
		let log;
		let answered;

		function reset() {
			busy = false;
			run = 0;
			queue = [];
			transcript = [];
			log = [];
			answered = 0;
			add("info", "Conversation idle", "No run is active and the inbox is empty.");
			render();
		}

		function add(kind, title, text) {
			log.unshift({ kind, title, text });
			if (log.length > 7) log.pop();
		}

		function addTranscript(role, text) {
			transcript.push({ role, text });
		}

		function submitInput(mode, text) {
			if (!busy) {
				busy = true;
				run += 1;
				addTranscript("user", text);
				add("info", `Run ${run} started`, `Input placed as pi.user as ${mode === "steer" ? "a steer" : "the first input"}.`);
			} else if (mode === "steer") {
				queue.push({ mode: "steer", text });
				add("warn", "Queued steer", "Placed after the current tool round; joins the running work.");
			} else {
				queue.push({ mode: "followUp", text });
				add("warn", "Queued follow-up", "Placed when the run answers; starts the next run.");
			}
			render();
		}

		function release() {
			if (!busy) return;
			if (answered === 0) {
				addTranscript("assistant", "Answer to the first question.");
				add("ok", "Run answered", "The final boundary is reached. Queued work is placed now.");
				answered = 1;
				// Display-only writes are placed first at the boundary.
				for (const item of queue.filter((q) => q.mode === "write")) {
					addTranscript("note", item.text);
					add("ok", "Write appended", "A display-only write changes nothing the model sees, so it is never held back.");
				}
				const inputs = queue.filter((q) => q.mode !== "write");
				queue = queue.filter((q) => q.mode === "write");
				if (inputs.length) {
					run += 1;
					for (const item of inputs) addTranscript("user", item.text);
					add("info", `Run ${run} started`, `${inputs.length} queued input${inputs.length === 1 ? "" : "s"} placed together.`);
					busy = true;
				} else {
					busy = false;
				}
				// The write is now part of history, not the queue.
				queue = queue.filter((q) => q.mode !== "write");
			} else if (answered === 1) {
				addTranscript("assistant", "Answer to the follow-up and the steer.");
				add("ok", "Run answered", "No queued work remains. The conversation is idle.");
				answered = 2;
				busy = false;
			}
			render();
		}

		function render() {
			$('[data-role="inbox"]', body).innerHTML = queue.length
				? queue
						.map(
							(item, index) => `<div class="entry-row kept">
						<span class="entry-kind">${esc(item.mode)}</span>
						<span class="entry-text"><b>${esc(item.text)}</b>queued at position ${index + 1}</span>
					</div>`,
						)
						.join("")
				: '<p class="demo-note">The inbox is empty.</p>';
			$('[data-role="status"]', body).innerHTML = `<span>state <b>${busy ? "busy" : "idle"}</b></span><span>run <b>${run}</b></span><span>queued <b>${queue.length}</b></span>`;
			$('[data-role="transcript"]', body).innerHTML = transcript
				.map((item) => {
					const kind = item.role === "user" ? "pi.user" : item.role === "assistant" ? "pi.assistant" : "app.note";
					return `<div class="entry-row"><span class="entry-kind">${kind}</span><span class="entry-text"><b>${item.role}</b>${esc(item.text)}</span></div>`;
				})
				.join("");
			$('[data-role="log"]', body).innerHTML = log
				.map((item) => `<li class="${item.kind}"><b>${esc(item.title)}</b>${esc(item.text)}</li>`)
				.join("");
		}

		body.addEventListener("click", (event) => {
			const action = event.target.closest("[data-action]")?.dataset.action;
			if (!action) return;
			if (action === "reset") reset();
			if (action === "start") submitInput("followUp", "First question");
			if (action === "follow") submitInput("followUp", "A follow-up");
			if (action === "steer") submitInput("steer", "A steer: use pnpm");
			if (action === "write") {
				if (!busy) {
					addTranscript("note", "noted while idle");
					add("ok", "Write appended", "No run needed; the entry is simply added.");
				} else {
					queue.push({ mode: "write", text: "noted while busy" });
					add("info", "Write admitted", "Display-only writes are appended immediately, even mid-run.");
					// Display-only write is not really held in the inbox; show it in transcript at once.
					queue = queue.filter((q) => q.mode !== "write");
					addTranscript("note", "noted while busy");
				}
			}
			if (action === "reject") {
				add("bad", "ConversationBusy", "whenBusy: \"reject\" refuses instead of queueing. The caller decides what to do.");
			}
			if (action === "release") release();
			render();
		});

		reset();
	}

	/* ======================================================================
	   Code mode journal replay
	   ====================================================================== */

	function initJournal(host, body) {
		body.innerHTML = `
			<div class="demo-controls">
				${button("Step script", "step", "primary")}
				${button("Crash process", "crash", "danger")}
				${button("Replay from journal", "replay")}
				<span class="demo-spacer"></span>
				${button("Reset lab", "reset", "ghost")}
			</div>
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>Script (deterministic)</h4>
					<div class="script" data-role="script"></div>
					<div class="demo-readout" data-role="stats"></div>
				</div>
				<div class="demo-pane">
					<h4>pi.codemode.journal</h4>
					<ul class="journal" data-role="journal"></ul>
				</div>
				<div class="demo-pane demo-pane--wide">
					<ul class="timeline" data-role="log"></ul>
				</div>
			</div>
			<p class="demo-note">Crash after a call is journaled. Replay restarts the VM and feeds the stored results back in the same order: the script reaches the same line, but the finished nested calls are not executed again.</p>`;

		const lines = [
			'const files = await tools.bash({ command: "ls" });',
			'const source = await tools.read({ path: "app.ts" });',
			"console.log(files.output);",
			"return text(source);",
		];

		let journal;
		let executions;
		let step;
		let crashed;
		let finished;
		let replaying;
		let output;
		let log;

		function reset() {
			journal = [];
			executions = { bash: 0, read: 0 };
			step = 0;
			crashed = false;
			finished = false;
			replaying = false;
			output = "";
			log = [];
			add("info", "Sandbox started", "The VM runs with a virtual clock, seeded randomness, and UTC.");
			render();
		}

		function add(kind, title, text) {
			log.unshift({ kind, title, text });
			if (log.length > 7) log.pop();
		}

		function call(name) {
			if (journal.length > step) {
				const entry = journal[step];
				entry.replayed = true;
				const result = name === "bash" ? "app.ts\nREADME.md" : "export const app = true;\n";
				add("info", "Replayed from journal", `${name}() → stored result; the nested call is not executed again.`);
				return result;
			}
			executions[name] += 1;
			const result = name === "bash" ? "app.ts\nREADME.md" : "export const app = true;\n";
			journal.push({ name, result, replayed: false });
			add("ok", `Nested call executed: ${name}`, "Its result is committed to the journal before it is delivered.");
			return result;
		}

		function advance() {
			if (crashed || finished) return;
			if (step === 0) {
				call("bash");
				step = 1;
			} else if (step === 1) {
				call("read");
				step = 2;
			} else if (step === 2) {
				output = "app.ts\nREADME.md\nexport const app = true;\n";
				step = 3;
				finished = true;
				add("ok", "Script completed", "The result is committed once, with details.calls listing both nested calls.");
			}
			render();
		}

		function render() {
			$('[data-role="script"]', body).innerHTML = lines
				.map((line, index) => {
					const active = !crashed && !finished && index === step;
					const done = index < step || finished;
					return `<span class="line${active ? " active" : ""}${done ? " done" : ""}">${esc(line)}</span>`;
				})
				.join("");
			$('[data-role="journal"]', body).innerHTML = journal.length
				? journal
						.map(
							(entry, index) => `<li class="${entry.replayed ? "replayed" : ""}"><span class="j-n">#${index + 1}</span><span class="j-name">${esc(entry.name)}()</span><span>${esc(entry.replayed ? "replayed from journal" : entry.result.split("\n")[0])}</span></li>`,
						)
						.join("")
				: '<li><span class="j-n">—</span><span>empty until the script receives its first result</span></li>';
			$('[data-role="stats"]', body).innerHTML = `<span>step <b>${step}</b></span><span>bash executed <b>${executions.bash}</b></span><span>read executed <b>${executions.read}</b></span><span>status <b>${crashed ? "CRASHED" : finished ? "DONE" : replaying ? "REPLAYING" : "LIVE"}</b></span>`;
			$('[data-role="log"]', body).innerHTML = log
				.map((item) => `<li class="${item.kind}"><b>${esc(item.title)}</b>${esc(item.text)}</li>`)
				.join("");
		}

		body.addEventListener("click", (event) => {
			const action = event.target.closest("[data-action]")?.dataset.action;
			if (!action) return;
			if (action === "reset") reset();
			if (action === "step") advance();
			if (action === "crash") {
				if (finished) return;
				crashed = true;
				add("bad", "Process lost", `The VM is gone at step ${step}. Journal has ${journal.length} result${journal.length === 1 ? "" : "s"}.`);
				render();
			}
			if (action === "replay") {
				if (!crashed) return;
				crashed = false;
				replaying = true;
				step = 0;
				add("info", "VM replayed", "Start data and journal are replayed in order. Calls reattach by key.");
				render();
			}
		});

		reset();
	}

	/* ======================================================================
	   Wake / alarm simulator
	   ====================================================================== */

	function initWake(host, body) {
		body.innerHTML = `
			<div class="demo-controls">
				${button("Submit work", "submit", "primary")}
				${button("Sleep 10m", "sleep")}
				${button("Advance 5m", "advance")}
				${button("Evict instance", "evict", "danger")}
				${button("Fire alarm", "alarm")}
				<span class="demo-spacer"></span>
				${button("Reset lab", "reset", "ghost")}
			</div>
			<div class="demo-grid">
				<div class="demo-pane demo-pane--wide">
					<h4>Host timeline</h4>
					<div class="wake-rail" data-role="rail"></div>
					<div class="state-grid" data-role="state"></div>
				</div>
				<div class="demo-pane">
					<h4>What the host does</h4>
					<ul class="timeline" data-role="log"></ul>
				</div>
				<div class="demo-pane">
					<h4>Rules in play</h4>
					<ul class="timeline">
						<li class="ok"><b>Arm before work</b>An early alarm is harmless; a missing one strands the task.</li>
						<li class="info"><b>min(heartbeat, sleep)</b>The heartbeat is a recovery net; the sleep is the earliest deadline.</li>
						<li class="warn"><b>Re-arm in alarm()</b>Then call resume(). A crash after clearing the alarm is unrecoverable.</li>
						<li class="ok"><b>No sleep timers</b>With onWake, the Harness arms no timer for sleeps; the host owns the alarm.</li>
					</ul>
				</div>
			</div>
			<p class="demo-note">A Durable Object has one alarm. Times are scaled: one lab minute stands in for real wall-clock time. The point is the ordering, not the duration.</p>`;

		const TOTAL = 30;
		let now;
		let active;
		let at;
		let alarm;
		let work;
		let sleeps;
		let live;
		let log;

		function reset() {
			now = 0;
			active = false;
			at = undefined;
			alarm = undefined;
			work = [];
			sleeps = [];
			live = false;
			log = [];
			add("info", "Object idle", "No work, no sleep, no alarm. The object may hibernate.");
			render();
		}

		function add(kind, title, text) {
			log.unshift({ kind, title, text });
			if (log.length > 8) log.pop();
		}

		function arm(wake) {
			const heartbeat = wake.active ? now + 5 : undefined;
			const sleep = wake.at;
			const next = heartbeat === undefined || sleep === undefined ? (heartbeat ?? sleep) : Math.min(heartbeat, sleep);
			alarm = next;
			return next;
		}

		function wakeValue() {
			const dueSleep = sleeps.some((deadline) => deadline <= now);
			const upcoming = sleeps.filter((deadline) => deadline > now);
			const workActive = work.some((item) => item.start <= now && item.end > now);
			return {
				active: active || dueSleep || workActive,
				at: upcoming.length ? Math.min(...upcoming) : undefined,
			};
		}

		function submit() {
			live = true;
			active = true;
			work.push({ start: now, end: now + 5 });
			const next = arm({ active: true, at: wakeValue().at });
			add("ok", "submit() armed the alarm first", `alarm = ${next}m. Then the input commit ran.`);
			render();
		}

		function sleep() {
			sleeps.push(now + 10);
			active = false;
			at = now + 10;
			const next = arm({ active: false, at });
			alarm = next;
			add("info", "Task ended its phase asleep", `until = ${at}m. No invocation is held; the host keeps the alarm.`);
			live = false;
			render();
		}

		function advance() {
			now = Math.min(TOTAL, now + 5);
			add("info", `Clock advanced to ${now}m`, "Wall time passes; the object may hibernate.");
			if (alarm !== undefined && now >= alarm) fireAlarm();
			render();
		}

		function evict() {
			live = false;
			active = false;
			add("warn", "Instance evicted", "Memory is gone. Storage, sleeps, and the alarm survive.");
			render();
		}

		function fireAlarm() {
			if (alarm === undefined) {
				add("bad", "No alarm armed", "Nothing wakes the object. Work is stranded until a request arrives.");
				return;
			}
			live = true;
			add("ok", "Alarm fired", "A new instance started. Re-arm before doing anything else.");
			alarm = undefined;
			const w = wakeValue();
			// Re-arm first with active: true (the recovery heartbeat), then resume.
			const next = arm({ active: true, at: w.at });
			active = true;
			add("info", "Re-armed and resumed", `alarm = ${next}m; resume() runs due sleeps and recovered work.`);
			render();
		}

		function render() {
			const rail = $('[data-role="rail"]', body);
			const pct = (value) => `${(value / TOTAL) * 100}%`;
			const ticks = Array.from({ length: 7 }, (_, i) => i * 5)
				.map((tick) => `<span class="wake-tick" style="left:${pct(tick)}"><span>${tick}m</span></span>`)
				.join("");
			const workBars = work
				.map((w) => `<span class="wake-work" style="left:${pct(w.start)};width:${pct(Math.min(w.end, TOTAL) - w.start)}"></span>`)
				.join("");
			const sleepBars = sleeps
				.map((s) => `<span class="wake-work" style="left:${pct(s)};width:${pct(3)};border-style:dashed;background:var(--violet-dim);border-color:var(--violet)"></span>`)
				.join("");
			rail.innerHTML = `${ticks}${workBars}${sleepBars}${alarm !== undefined ? `<span class="wake-alarm" style="left:${pct(alarm)}" title="alarm at ${alarm}m"></span>` : ""}<span class="wake-now" style="left:${pct(now)}"></span>`;
			const currentWake = wakeValue();
			$('[data-role="state"]', body).innerHTML = `
				<div class="state-box"><b>wake()</b><span>active: ${currentWake.active}${currentWake.at !== undefined ? `, at: ${currentWake.at}m` : ""}</span></div>
				<div class="state-box"><b>alarm</b><span>${alarm === undefined ? "none" : `${alarm}m`}</span></div>
				<div class="state-box"><b>instance</b><span>${live ? "running" : "not running"}</span></div>
				<div class="state-box"><b>clock</b><span>${now}m</span></div>`;
			$('[data-role="log"]', body).innerHTML = log
				.map((item) => `<li class="${item.kind}"><b>${esc(item.title)}</b>${esc(item.text)}</li>`)
				.join("");
		}

		body.addEventListener("click", (event) => {
			const action = event.target.closest("[data-action]")?.dataset.action;
			if (!action) return;
			if (action === "reset") reset();
			if (action === "submit") submit();
			if (action === "sleep") sleep();
			if (action === "advance") advance();
			if (action === "evict") evict();
			if (action === "alarm") fireAlarm();
			render();
		});

		reset();
	}

	/* ======================================================================
	   Compaction calculator
	   ====================================================================== */

	function initCompaction(host, body) {
		const windows = [
			{ label: "32k", value: 32000 },
			{ label: "128k", value: 128000 },
			{ label: "200k", value: 200000 },
			{ label: "1M", value: 1000000 },
		];
		body.innerHTML = `
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>Model and policy</h4>
					<label class="small" for="cc-window">Context window</label>
					<select id="cc-window" data-role="window" style="width:100%;margin:4px 0 14px">
						${windows.map((w) => `<option value="${w.value}"${w.value === 128000 ? " selected" : ""}>${w.label} tokens</option>`).join("")}
					</select>
					<label class="small" for="cc-reserve">reserveTokens: <b data-role="reserve-label">16,384</b></label>
					<input id="cc-reserve" data-role="reserve" type="range" min="2048" max="65536" step="1024" value="16384">
					<label class="small" for="cc-keep">keepRecentTokens: <b data-role="keep-label">20,000</b></label>
					<input id="cc-keep" data-role="keep" type="range" min="2000" max="120000" step="1000" value="20000">
					<label class="small" for="cc-bg">backgroundTokens: <b data-role="bg-label">32,768</b></label>
					<input id="cc-bg" data-role="bg" type="range" min="0" max="65536" step="1024" value="32768">
					<label class="small" for="cc-used">tokens already used: <b data-role="used-label">60,000</b></label>
					<input id="cc-used" data-role="used" type="range" min="0" max="1000000" step="1000" value="60000">
				</div>
				<div class="demo-pane">
					<h4>Pressure</h4>
					<div class="bar" data-role="bar">
						<div class="bar-fill" data-role="fill"></div>
					</div>
					<div class="state-grid" data-role="state" style="grid-template-columns:1fr"></div>
					<p class="demo-note" data-role="note"></p>
				</div>
			</div>`;

		const windowSelect = $('[data-role="window"]', body);
		const reserve = $('[data-role="reserve"]', body);
		const keep = $('[data-role="keep"]', body);
		const bg = $('[data-role="bg"]', body);
		const used = $('[data-role="used"]', body);

		function fmt(n) {
			return n.toLocaleString("en-US");
		}

		function update() {
			const windowTokens = Number(windowSelect.value);
			const reserveTokens = Number(reserve.value);
			const keepTokens = Number(keep.value);
			const bgTokens = Number(bg.value);
			const usedTokens = Math.min(Number(used.value), windowTokens);
			const blocking = windowTokens - reserveTokens;
			const background = Math.max(0, blocking - bgTokens);
			const ratio = Math.min(1, usedTokens / windowTokens);
			$('[data-role="reserve-label"]', body).textContent = fmt(reserveTokens);
			$('[data-role="keep-label"]', body).textContent = fmt(keepTokens);
			$('[data-role="bg-label"]', body).textContent = fmt(bgTokens);
			$('[data-role="used-label"]', body).textContent = fmt(usedTokens);
			const bar = $('[data-role="bar"]', body);
			bar.style.setProperty("--used", `${(ratio * 100).toFixed(2)}%`);
			$('[data-role="fill"]', body).style.width = `${(ratio * 100).toFixed(2)}%`;
			bar.style.setProperty("--keep", `${Math.min(100, (keepTokens / windowTokens) * 100).toFixed(2)}%`);
			bar.style.setProperty("--bg-threshold", `${((background / windowTokens) * 100).toFixed(2)}%`);
			let marks = `<span class="bar-mark bar-mark--keep" style="left:${Math.min(100, (keepTokens / windowTokens) * 100).toFixed(2)}%" data-label="keep recent"></span>`;
			if (bgTokens > 0) marks += `<span class="bar-mark bar-mark--bg" style="left:${((background / windowTokens) * 100).toFixed(2)}%" data-label="background"></span>`;
			marks += `<span class="bar-mark" style="left:${((blocking / windowTokens) * 100).toFixed(2)}%" data-label="blocking"></span>`;
			bar.querySelectorAll(".bar-mark").forEach((el) => el.remove());
			bar.insertAdjacentHTML("beforeend", marks);
			let status = "comfortable";
			let tone = "accent";
			if (usedTokens >= blocking) {
				status = "blocking compaction";
				tone = "rose";
			} else if (bgTokens > 0 && usedTokens >= background) {
				status = "background compaction";
				tone = "violet";
			}
			const notes = [];
			if (keepTokens > blocking) notes.push("keepRecentTokens is above the blocking threshold: the next request can overflow before compaction has room to work.");
			if (usedTokens >= blocking) notes.push("The next request waits for a compaction. If it fails, generation fails without sending the request.");
			else if (bgTokens > 0 && usedTokens >= background) notes.push("A background compaction starts now; the request does not wait for it.");
			else notes.push("No compaction yet. The token counts are read against the model that will serve the request.");
			$('[data-role="state"]', body).innerHTML = `
				<div class="state-box"><b>status</b><span class="status status--${tone === "rose" ? "failed" : tone === "violet" ? "sleeping" : "terminal"}">${status}</span></div>
				<div class="state-box"><b>blocking threshold</b><span>${fmt(blocking)} tokens</span></div>
				<div class="state-box"><b>background threshold</b><span>${bgTokens > 0 ? `${fmt(background)} tokens` : "disabled"}</span></div>
				<div class="state-box"><b>headroom</b><span>${fmt(Math.max(0, blocking - usedTokens))} tokens</span></div>`;
			$('[data-role="note"]', body).textContent = notes.join(" ");
		}

		[windowSelect, reserve, keep, bg, used].forEach((input) => input.addEventListener("input", update));
		windowSelect.addEventListener("change", () => {
			used.max = windowSelect.value;
			if (Number(used.value) > Number(windowSelect.value)) used.value = windowSelect.value;
			update();
		});
		update();
	}

	/* ======================================================================
	   Task graph / abort cascade
	   ====================================================================== */

	function initGraph(host, body) {
		body.innerHTML = `
			<div class="demo-controls">
				${button("Abort generation", "abort", "danger")}
				${button("Let child finish", "finish")}
				${button("Background sleep", "background")}
				<span class="demo-spacer"></span>
				${button("Reset lab", "reset", "ghost")}
			</div>
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>Live task graph</h4>
					<div class="graph" data-role="graph"></div>
				</div>
				<div class="demo-pane">
					<h4>Selected node</h4>
					<div class="state-grid" data-role="detail" style="grid-template-columns:1fr"></div>
					<p class="demo-note" data-role="note"></p>
				</div>
			</div>
			<p class="demo-note">Abort runs bottom-up: owned work is aborted first, then the owner’s abort handler runs, so each layer can undo its own effects. Background work is a boundary and survives an ordinary abort.</p>`;

		const base = () => ({
			gen: { label: "pi.generation", kind: "generation", owner: null, status: "running", detail: "The run that asked for tools." },
			bash: { label: "pi.tool · bash", kind: "tool", owner: "gen", status: "running", detail: "A model-issued tool call, owned by the generation." },
			sub: { label: "app.subagent", kind: "tool", owner: "gen", status: "running", detail: "A subagent tool, owned by the generation." },
			child: { label: "pi.generation · child", kind: "generation", owner: "sub", status: "running", detail: "The child conversation’s run, owned by the subagent call." },
			childTool: { label: "pi.tool · read", kind: "tool", owner: "child", status: "running", detail: "A tool call inside the child conversation." },
			bg: { label: "app.reporter", kind: "task", owner: null, status: "sleeping", background: true, detail: "A background anchor: outside the ordinary abort and idle scope." },
		});
		let nodes;
		let selected;
		let log;

		function reset() {
			nodes = base();
			selected = "gen";
			log = [];
			render();
		}

		function render() {
			const order = ["gen", "bash", "sub", "child", "childTool", "bg"];
			const depth = { gen: 0, bash: 1, sub: 1, child: 2, childTool: 3, bg: 0 };
			$('[data-role="graph"]', body).innerHTML = order
				.map((id) => {
					const node = nodes[id];
					const cls = node.background ? "background" : node.status;
					return `<div class="graph-row" style="padding-left:${depth[id] * 18}px">
						${depth[id] > 0 ? '<span class="graph-indent"></span>' : ""}
						<button type="button" class="graph-node ${cls}${selected === id ? " selected" : ""}" data-node="${id}">
							<span class="dot"></span>${esc(node.label)}<span class="chip">${esc(node.status)}</span>
						</button>
					</div>`;
				})
				.join("");
			const node = nodes[selected];
			$('[data-role="detail"]', body).innerHTML = `
				<div class="state-box"><b>task</b><span>${esc(node.label)}</span></div>
				<div class="state-box"><b>owner</b><span>${node.owner ? esc(nodes[node.owner].label) : "conversation"}</span></div>
				<div class="state-box"><b>status</b><span class="status status--${node.status}">${esc(node.status)}</span></div>
				<div class="state-box"><b>background</b><span>${node.background ? "yes — ordinary abort does not reach it" : "no"}</span></div>`;
			$('[data-role="note"]', body).textContent = node.detail;
		}

		function abortGen() {
			const doomed = ["bash", "sub", "child", "childTool"];
			doomed.forEach((id) => {
				nodes[id].status = "aborted";
			});
			nodes.gen.status = "aborted";
			log.push("gen aborted; owned work aborted bottom-up first; app.reporter survived");
		}

		body.addEventListener("click", (event) => {
			const action = event.target.closest("[data-action]")?.dataset.action;
			const nodeId = event.target.closest("[data-node]")?.dataset.node;
			if (nodeId) {
				selected = nodeId;
				render();
				return;
			}
			if (!action) return;
			if (action === "reset") reset();
			if (action === "abort") abortGen();
			if (action === "finish") {
				nodes.childTool.status = "terminal";
				nodes.child.status = "terminal";
				nodes.sub.status = "terminal";
				nodes.gen.status = "running";
				log.push("child finished; the subagent tool settles; the generation continues");
			}
			if (action === "background") {
				nodes.bg.status = "sleeping";
				log.push("background task ends its phase asleep; it does not keep the conversation busy");
			}
			render();
		});

		reset();
	}

	/* ======================================================================
	   Document time travel
	   ====================================================================== */

	function initDocTime(host, body) {
		const steps = [
			{ entry: 12, action: "append note(\"hello\")", text: "after hello", items: ["hello"] },
			{ entry: 13, action: "append note(\"goodbye\")", text: "after goodbye", items: ["hello", "goodbye"] },
			{ entry: 14, action: "append todo(\"write docs\")", text: "after todo", items: ["hello", "goodbye", "write docs"] },
		];

		body.innerHTML = `
			<div class="demo-controls">
				${steps.map((step, index) => `<button type="button" class="demo-btn" data-entry="${index}">entry ${step.entry}</button>`).join("")}
				<span class="demo-spacer"></span>
				<label class="small" for="dt-history">history</label>
				<select id="dt-history" data-role="history">
					<option value="rewindable">rewindable</option>
					<option value="latest">latest</option>
				</select>
				<label class="small" for="dt-fork">fork</label>
				<select id="dt-fork" data-role="fork">
					<option value="asOf">asOf</option>
					<option value="current">current</option>
					<option value="initial">initial</option>
				</select>
			</div>
			<div class="demo-grid">
				<div class="demo-pane">
					<h4>Commits (entry + document, atomically)</h4>
					<div class="entry-list" data-role="commits"></div>
				</div>
				<div class="demo-pane">
					<h4>Reads</h4>
					<div class="state-grid" data-role="values" style="grid-template-columns:1fr"></div>
					<p class="demo-note" data-role="note"></p>
				</div>
			</div>`;

		let selected = 2;
		let history = "rewindable";
		let fork = "asOf";

		function fmt(value) {
			return JSON.stringify(value, null, 2);
		}

		function render() {
			$('[data-role="commits"]', body).innerHTML = steps
				.map(
					(step, index) => `<div class="entry-row${index === selected ? " kept" : ""}">
						<span class="entry-kind">entry ${step.entry}</span>
						<span class="entry-text"><b>${esc(step.action)}</b>doc.text = "${esc(step.text)}"</span>
					</div>`,
				)
				.join("");
			const latest = steps[2];
			const historical = history === "rewindable" ? steps[selected] : undefined;
			let forkValue;
			if (fork === "initial") forkValue = { text: "", items: [] };
			else if (fork === "current") forkValue = latest;
			else forkValue = history === "rewindable" ? steps[selected] : undefined;
			$('[data-role="values"]', body).innerHTML = `
				<div class="state-box"><b>snapshot() — latest</b><div><pre class="script" style="margin:5px 0 0">${esc(fmt({ text: latest.text, items: latest.items }))}</pre></div></div>
				<div class="state-box"><b>snapshotAsOf(entry ${steps[selected].entry})</b><div>${historical ? `<pre class="script" style="margin:5px 0 0">${esc(fmt({ text: historical.text, items: historical.items }))}</pre>` : '<em>fails: history is "latest", so the old value is not kept</em>'}</div></div>
				<div class="state-box"><b>fork at entry ${steps[selected].entry} — fork: "${fork}"</b><div>${forkValue ? `<pre class="script" style="margin:5px 0 0">${esc(fmt({ text: forkValue.text, items: forkValue.items }))}</pre>` : '<em>asOf requires history: "rewindable"</em>'}</div></div>`;
			$('[data-role="note"]', body).textContent =
				history === "rewindable"
					? "The document keeps old values, so snapshotAsOf() can answer at an entry. A fork with asOf starts from exactly this value."
					: "Latest-only documents have no old value. snapshotAsOf() is an invalid read for this kind; a fork with asOf cannot be used.";
		}

		body.addEventListener("click", (event) => {
			const entry = event.target.closest("[data-entry]")?.dataset.entry;
			if (entry !== undefined) {
				selected = Number(entry);
				render();
			}
		});
		$('[data-role="history"]', body).addEventListener("change", (event) => {
			history = event.target.value;
			render();
		});
		$('[data-role="fork"]', body).addEventListener("change", (event) => {
			fork = event.target.value;
			render();
		});

		render();
	}

	/* ======================================================================
	   Boot
	   ====================================================================== */

	const INIT = {
		context: initContext,
		"crash-lab": initCrash,
		inbox: initInbox,
		journal: initJournal,
		wake: initWake,
		compaction: initCompaction,
		graph: initGraph,
		doctime: initDocTime,
	};

	const META = {
		context: {
			title: "Context deriver",
			subtitle: "Stored history is append-only. Context is a derived view.",
			icon: "lab",
		},
		"crash-lab": {
			title: "Crash lab",
			subtitle: "Inject a crash into a card charge and watch the effect sandwich recover.",
			icon: "lab",
		},
		inbox: {
			title: "Inbox simulator",
			subtitle: "Keep typing while the agent is busy. See where each submission goes.",
			icon: "network",
		},
		journal: {
			title: "Code-mode journal replay",
			subtitle: "Crash a script, then replay it without re-running finished calls.",
			icon: "lab",
		},
		wake: {
			title: "Wake / alarm simulator",
			subtitle: "Host a Harness in a Durable Object that hibernates between sleeps.",
			icon: "clock",
		},
		compaction: {
			title: "Compaction threshold calculator",
			subtitle: "Move the knobs and see when background and blocking compaction fire.",
			icon: "lab",
		},
		graph: {
			title: "Abort cascade explorer",
			subtitle: "Click a node, then abort the run and watch ownership decide the blast radius.",
			icon: "network",
		},
		doctime: {
			title: "Document time travel",
			subtitle: "Move the entry, change history, and switch the fork rule.",
			icon: "clock",
		},
	};

	function boot() {
		$$("[data-demo]").forEach((host) => {
			const name = host.dataset.demo;
			const init = INIT[name];
			if (!init) return;
			const meta = META[name] || { title: name, subtitle: "", icon: "lab" };
			host.innerHTML = shell({ ...meta, body: '<div data-demo-body></div>' });
			init(host, $("[data-demo-body]", host));
		});
	}

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
	else boot();
})();
