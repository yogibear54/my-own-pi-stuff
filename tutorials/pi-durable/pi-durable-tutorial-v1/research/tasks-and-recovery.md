# pi-durable — Tasks, Recovery, Scheduling, Submissions, Inbox

Research notes for the tutorial. Read-only research; nothing in the repo was modified.

Repo root for citations: `/home/yogibear54/Projects/lotus-creations.com/_PROJECTS/_CODING_AGENTS/pi/pi/`.
All paths below are relative to `packages/durable/`.

Primary sources read:

- `README.md` — Concepts, Persist and Resume (incl. Sleeping/Waking, Failures/Recovery, Tasks a restart abandons),
  Busy Conversations, Reset and Handoff, Abort and Subagents, Child Tasks, Task Graph, Usage and Cost, Errors.
- `docs/spec.md` §5 (5.1–5.6), §6, §8.1–8.6, §9.5, §10.1, §12.
- `test/examples/12-tasks.ts`, `13-recovery.ts`, `20-inbox.ts`, `21-late-join.ts`, `22-subagent-foreground.ts`,
  `23-subagent-background.ts`, `24-child-tasks.ts`.
- `src/tasks.ts`, `src/timers.ts`, `src/errors.ts`, `src/types.ts`,
  `src/harness/{scheduler,task-graph,inbox,submissions,events,harness,agent}.ts`.
- Skimmed tests for behaviour anchors: `test/harness-sleep.test.ts`, `test/harness-blocked.test.ts`,
  `test/harness-tasks-recovery.test.ts`, `test/harness-failed-run-inbox.test.ts`.

---

## 0. The one-paragraph mental model

A Harness is one durable Session plus an in-memory scheduler. Everything the system does — a model turn, a tool call,
a compaction, your own business logic — is a **durable task**: a named state machine whose checkpoint is committed after
every step. Tasks and conversations form a single **ownership tree**. A task changes *its own* state only through
`runtime.commit()`; the scheduler owns reservation, reconciliation, handover, faults and orphaning; `abortTask()` owns
abort marks. All transitions are decided and written by one callback serialized on the Session line, so there is exactly
one writer of truth at a time (`packages/durable/src/harness/scheduler.ts:196-230`). Submissions are the *host-facing*
input side: a durable record that is either an input (may start a run) or a write (passive entry), which queues in the
`pi.inbox` document while the conversation is busy.

Two rules generate almost all of the surprising behaviour:

1. **Effect sandwich** — save intent, do the effect, save the outcome (`docs/spec.md:2040`).
2. **Structured concurrency** — abort flows down, and owned work does not outlive its owner's finish
   (`docs/spec.md:2306`).

---

## 1. Task lifecycle and state machine

### 1.1 `TaskState` — six statuses

Source: `src/types.ts:599-660`, spec `docs/spec.md:1747-1810`.

```
                  ┌──────────── abort mark (any live state) ──────────────┐
                  │                                                       ▼
create ──► pending ──reserve──► running ──handler commits──► running (next checkpoint)
                                  │  │
                                  │  ├── commits waiting ──► waiting ──(all on terminal)──► running
                                  │  ├── sleeps ───────────► sleeping ─(clock >= until)─► running
                                  │  └── commits terminal ─► completing ─(owned work drained)─► terminal
                                  │
                                  └── throws / no progress ──► faulted (terminal, or completing→terminal)
```

| status | payload | who writes it | meaning |
|---|---|---|---|
| `pending` | `checkpoint` | open reconciliation; close (straight to storage); definition handover | eligible for scheduling; runs no code |
| `running` | `checkpoint` | reservation (atomic with migration); runtime checkpoint commits | one in-memory invocation may exist |
| `waiting` | `checkpoint`, `on: TaskId[]`, `policy: "failFast" \| "allSettled"` | runtime commit / `runtime.sleepUntil` no — waiting is a commit | parked without an invocation until every `on` is terminal |
| `sleeping` | `checkpoint`, `until: number` | `runtime.sleepUntil()` or a returned `{status:"sleeping"}` | parked until the Harness clock reaches `until` |
| `completing` | `outcome` | runtime state commit or scheduler, **held** because ordinary owned work is live | outcome decided, runs no more code, not terminal yet |
| `terminal` | `outcome` | finalization commit (scheduler) | durable result receipt; checkpoint and memos are gone |

`NextTaskState` (what a task may commit for itself) is only `running | waiting | sleeping | terminal`
(`src/types.ts:217-224`). `pending` is **never** returned by a handler; only reconciliation and handover write it
(`docs/spec.md:1941-1946`). `completing` is never returned either — it is derived by the scheduler when a terminal state
arrives while owned work is live.

Key detail for teaching: **`waiting` and `sleeping` end the invocation.** They are not loops you sit in; the phase
handler returns and the task holds no invocation, so a process can restart with nothing running.

### 1.2 Outcomes — five ways to end

`src/types.ts:555-585`, spec `docs/spec.md:1747-1765`.

| outcome | written by | fields | semantics |
|---|---|---|---|
| `completed` | task code | `result` | success; the only outcome that does **not** signal cancellation to owned work |
| `failed` | task code (or built-in generation) | `error: {message, detail?}`, optional `result` | expected/domain failure decided by the task itself |
| `aborted` | abort handler | `reason?`, optional `result` | explicit cancellation *handled by the task*; only the abort handler produces this |
| `faulted` | **scheduler only** | `error` | runtime-detected contract failure: uncaught throw, no durable progress, abort handler that returned nothing, or abort handler cut off `restartLimit` times |
| `orphaned` | **scheduler only** | `reason: BlockedReason` | no task code could run at all (missing definition / too old / migration failed), so no cleanup happened |

The `aborted` vs `orphaned` distinction is a teaching gem: `aborted` means "my abort handler ran and decided", `orphaned`
means "nobody ran, external effects may still be live" (`docs/spec.md:2226-2240`).

`failed` and `faulted` both record cancellation intent (they cascade to owned work); `aborted` and `orphaned` do too;
`completed` does not (`docs/spec.md:2160-2165`, `scheduler.ts:2381-2386` where `cancellationIntent` and `failedOutcome`
are defined).

### 1.3 `TaskRecord` — identity and lifecycle fields

`src/types.ts:660-700`, spec `docs/spec.md:1776-1810`.

- `id: TaskId<R>` — the numeric ID itself with an erased result-type brand; `createTask()` returns it and typed waits
  infer `R` from it (`docs/spec.md:1920-1925`).
- `conversationId` — immutable. A replacement that moves a task to another conversation rejects before admission.
- `kind`, `version`, `input` — `kind` is the registered definition name; terminal records keep `input`.
- `owner?: TaskId` — absent for a conversation-owned (top-level) task. Immutable.
- `background: boolean` — conversation-owned tasks only; excludes the task and its subtree from ordinary traversal.
- `abortRequested: boolean`, `abortReason?: "restart"` — the durable cancellation mark.
- `abandonOnRestart?: true` — copied from `TaskOptions`.
- `startedAt?`, `endedAt?` — wall-clock lifecycle stamps from the Harness clock; `startedAt` survives waits,
  `completing`, and reopen. They are *not* execution time (a tool's `durationMs` is) (`docs/spec.md:2075-2095`).
- `restarts?: number` — consecutive crash/eviction/reset cut-offs with no state change since. Not a status.
- `memos?: Record<string, JsonValue>` — only while runnable; dropped on `completing`/`terminal`.

### 1.4 Terminal record = receipt

A terminal transition atomically (1) writes the terminal record, (2) appends any result entries, (3) retires task-scoped
documents, (4) settles submissions the task settled (`docs/spec.md:2058-2074`). A `completing` hold splits this: a
task-written outcome's own writes land at hold; the record's terminal state, document retirement, and waiters follow in
the final commit (`docs/spec.md:2318-2345`).

Practical consequence: `waitForTask()` returns a `SettledTask<R>` whose `state.outcome` is the receipt
(`src/harness/types.ts:96-98`). Large results should live in entries/documents with only IDs in the outcome
(`docs/spec.md:5495`).

### 1.5 Who writes what — one table to teach the layering

| writer | may write |
|---|---|
| task phase via `runtime.commit()` | its own `running` checkpoint, `waiting`, `sleeping`, `terminal` (→ `completing` if owned work is live), memos, entries, documents, child tasks |
| `abort` handler via `runtime.commit()` | only a terminal outcome (and entries/documents); cannot wait, sleep, or create owned children |
| scheduler reservation | `pending`/`waiting`/`sleeping` → `running` + migration atomically |
| scheduler step | `faulted`, handover `pending` |
| scheduler reconcile | abort marks on the cascade; `failFast` marks; final `terminal` for drained `completing`; orphaned settle |
| `abortTask()` / `Conversation.abort()` | `abortRequested` marks only |
| `close()` | writes stopped `running` tasks back as `pending` **straight to storage**, nothing published |
| open reconciliation | `running` → `pending`, `restarts + 1` |

`Tx` has no task replacement operation, by design (`docs/spec.md:1943-1949`).

---

## 2. `defineTask` and phase handlers

### 2.1 API shape

`src/tasks.ts:1-8` is just a typed identity function; the types are in `src/types.ts:334-364` and spec
`docs/spec.md:1877-1905`.

```ts
const Payment = defineTask<Input, State, Result>({
  name: "app.payment",        // registered kind, persisted
  version: 1,                 // persisted; drives migration
  initial: (input) => ({ phase: "prepare" }),
  phases: {                   // exhaustive, phase-narrowed map
    prepare: async (task, runtime, context) => { /* ... */ },
    charge:  async (task, runtime, context) => { /* ... */ },
  },
  abort: async (task, runtime, context) => { /* must commit a terminal outcome */ },
  migrate: (input, checkpoint, fromVersion) => ({ input, checkpoint }), // optional
  hooks: {},                  // optional; per-definition hook handlers
});
```

- `State` must be `{ phase: string; ... }` — a discriminated union where `phase` is the key.
- Each handler gets `RunningTask<I, Phase, R>` narrowed to its phase (`task.state.checkpoint.phase` is that literal) and
  the full `TaskRuntime`.
- Registration is by **name** in the registry: `registry.install(defineExtension({ name, tasks: [Payment] }))`
  (`test/examples/12-tasks.ts:52-54`). Nothing about a task is stored except its `kind` and version, so a definition can be
  replaced between processes.
- `Harness.open` refuses a registry without the built-in tasks (`src/harness/harness.ts:522-527`).

### 2.2 The scheduler loop: reserve → step → phase → step → …

`src/harness/scheduler.ts:1471-1556` (`#reserve`), `:1711-1740` (`#run`), `:1886-1925` (`#step`),
`src/harness/scheduler.ts:1809-1857` (`#decide`).

```
#drain loop
  └─ #reserve()  (one commit, on the Session line)
       for each candidate in #runnable:
         skip if completing / has invocation / waiting on live work / not due / parked
         resolve definition (fit/migrate); blocked -> stay, maybe orphan if abort-marked
         write running atomically   (migration writes migrated record + running in the same commit)
         create Invocation, remove from #runnable
  └─ for each reservation: #start() off the line
       #run:  step() → phase handler → step() → phase handler → ...
       #runAbort: one abort handler → step()
```

A **step** is one synchronous decision on the Session line *before every phase, including the first*. It reads the
committed task and applies the first matching rule to the phase that just returned (`docs/spec.md:1975-2010`):

1. Terminal, `completing`, `waiting`, or `sleeping` → stop the invocation.
2. Session closing → stop, preserve checkpoint and abort mark for reopen.
3. Run mode with a durable abort mark → end and join; a fresh **abort invocation** starts once ordinary owned work is
   gone.
4. Uncaught error from the handler → write terminal `faulted`.
5. Checkpoint changed (including progress within the same phase) → refresh registry snapshot; either hand over or invoke
   the next phase handler.
6. Checkpoint unchanged → write terminal `faulted` ("no durable progress").

Before the first phase, only rules 1–3 apply. An **abort invocation** runs the abort handler once, then rules 1, 2 and 4;
a handler that returns without a terminal outcome faults the task.

Why this matters in a tutorial: a handler that "does work" but never commits is a *bug the runtime detects*, not a hang.
A handler that commits and returns `{status:"running", checkpoint}` with an **identical** checkpoint is also no progress
(JSON structural equality, key order ignored — `scheduler.ts:2500-2515`).

An invocation ends only after its last handler returned. Its runtime operations reject from then on, its signal aborts,
its watches stop, its timers disarm, and any `waitForTask()` it holds rejects (`scheduler.ts:2050-2063`). A runtime commit
queued earlier either lands before the step's decision or rejects after it — that's the race the design eliminates.

### 2.3 `runtime.commit()` — the only way a task changes itself

Signature (`docs/spec.md:1832-1852`, prose `:1926-1940`):

```ts
await runtime.commit((tx, current) => NextTaskState | undefined | Promise<...>, context);
```

Gating (`scheduler.ts:2327-2358`): rejects when the invocation ended, the Harness is closing, the task is no longer
`running` (e.g. it is `waiting`), or — in run mode — the task carries an abort mark. The callback re-reads the committed
task, so `current` is authoritative.

Inside the callback you write entries, documents, child tasks, and return the next state. That state is replaced **in the
same commit**, so the checkpoint is atomic with everything else the callback wrote — the atomicity guarantee that makes
the effect sandwich work.

Returning `undefined` leaves the state unchanged; combine that with no checkpoint change and rule 6 faults the task.

Two hard rules for the callback (footguns, `docs/spec.md:5470-5490`):

- **Never await models, tools, processes, network, humans, or a nested Session/Harness read inside it.** The callback
  holds the Session mutation line. Use only `tx` methods.
- Read every table row you need **before** the first table write (`ReadAfterWrite`).

### 2.4 The effect sandwich

Spec `docs/spec.md:2040-2057`; canonical example `test/examples/12-tasks.ts:24-43`.

```
commit intent phase           ← durable: "I am about to charge key K"
perform external effect       ← may or may not happen if we crash here
commit outcome or next phase  ← durable: receipt / result
```

Reopening in an **intent** phase means the effect may have happened. The handler must therefore retry safely, poll an
external handle, or record the interruption. Concretely (`docs/spec.md:1952-1975`):

```ts
prepare: async (task, runtime, context) => {
  await runtime.commit(() => ({ status: "running", checkpoint: { phase: "charge", key: newKey() } }), context);
},
charge: async (task, runtime, context) => {
  const receipt = await payments.charge(task.state.checkpoint.key);   // idempotent by key
  await runtime.commit(async (tx, current) => {
    const entry = await tx.appendEntry(current.conversationId, receiptEntry(receipt));
    return { status: "terminal", outcome: { status: "completed", result: { entryId: entry.id } } };
  }, context);
},
```

The key must be generated **before** the effect and stored, not regenerated on replay. In `12-tasks.ts` the key is
`payment-${task.id}`, stable across reruns, and the fake bank ignores a repeated key.

### 2.5 Phase reruns and replay

- A phase reruns **from its top** after a crash or a close, so anything before the checkpoint is not exactly-once
  (`docs/spec.md:2404-2420`).
- Therefore: **no sleep in the middle of a phase.** A deadline computed in memory would move on every rerun, and the
  in-memory wait would hold an invocation. Put work after the wait in the *next phase* with what it needs in the
  checkpoint (`README.md:138-160`).
- Non-idempotent progress can be deduped with memos (§2.6) or with app-level idempotency keys.
- Tool tasks have an explicit `replay: "safe" | "unsafe"` policy instead (§2.7).

### 2.6 Memos — small first-writer-wins values

`docs/spec.md:2048-2057`, runtime impl `scheduler.ts:2152-2167`, example `test/examples/13-recovery.ts:30-39`.

```ts
// read
const printed = await runtime.memo<boolean>(`printed-${n}`, context);
// write-if-absent: candidate insertion and reading the winner are one Session commit
await runtime.memo(`printed-${n}`, true, context);
```

Properties:

- Survive checkpoints; disappear in the terminal replacement (and at `completing`).
- Small values only; bulk progress belongs in a document.
- `memo(name)` without a candidate reads the committed record; with a candidate it is one gated commit that returns the
  durable winner (so concurrent candidates converge).
- Names are own-property only (`Object.hasOwn`), so `__proto__`/`toString` cannot resolve to inherited values
  (`scheduler.ts:2455-2460`).
- Hooks share the asking task's memo namespace — prefix names (`docs/spec.md:5510`).

The `13-recovery.ts` walkthrough is the best tutorial device: tick 2 prints, then the Harness closes before the next
checkpoint; on reopen the tick phase reruns, sees `printed-2`, and does not print again. Expected output includes
`saved checkpoint: { phase: "tick", n: 2 }` and `memos: { "printed-2": true }`.

### 2.7 Replay policy (tools) vs task replay

Tools are themselves `pi.tool` tasks (`docs/spec.md:4309-4367`). The call handler commits intent
`{ phase: "execute", arguments, replay }` and *then* executes. The `execute` phase is reached only by recovery:

- both the stored and the current policy are `safe` → execute again with the stored arguments, without `beforeTool`;
- otherwise → commit an `interrupted` error result built from the durable partial output/details/diagnostics, end
  `failed`.

`failed` here records cancellation intent, so conversations the tool call owned are aborted. A returned `isError` result
still **completes**, and its owned work survives (`docs/spec.md:4350-4367`).

Nested tool calls of a tool that is not replay-safe get `abandonOnRestart` automatically, as do child tasks that tool
creates with `api.createTask()` (`README.md:349-364`).

### 2.8 Definition handover and migration

At every normal phase boundary the step refreshes the invocation's registry snapshot (`docs/spec.md:2295-2306`):

- replacement definition is a **different object** and can reserve the task (same version, or newer **with** `migrate`)
  → the step commits the task back to `pending` with its checkpoint, memos and abort mark, ends the invocation, and the
  next reservation starts fresh under the new definition (memos survive handover; tested in
  `test/harness-tasks-recovery.test.ts:657-700`);
- definition missing or cannot take it → keep running under the old definition and report `task_outdated` once per
  resolved definition (`missing_task` | `incompatible_task`).

Reservation-time resolution table (`docs/spec.md:2178-2190`):

```
restarts at restartLimit      -> stay, blocked: restart_limit
definition missing            -> stay, blocked: missing_task
stored version newer          -> stay, blocked: task_too_old
stored version older          -> migrate(input, checkpoint, storedVersion)
   throw                      -> stay, blocked: migration_failed (reported once)
   ok                         -> commit migrated record + running atomically
equal version                 -> commit running
```

A failed migration is retried only after the registry resolves a **different definition object** for that kind
(`scheduler.ts:1594-1612`, `:1613-1625`).

---

## 3. Sleeps, timers, wakeups

### 3.1 `sleepUntil`

`docs/spec.md:2404-2435`; README `:138-211`; impl `scheduler.ts:2168-2174` + `validateSleep` `:2490-2498`.

```ts
const Reminder = defineTask<{ text: string; at: number }, { phase: "wait" } | { phase: "deliver" }, null>({
  name: "app.reminder",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (task, runtime, context) => runtime.sleepUntil(task.input.at, { phase: "deliver" }, context),
    deliver: async (task, runtime, context) => {
      await notify(task.input.text);
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
```

Rules:

- `sleepUntil()` resolves **when the sleep is stored**, not when the time comes; the phase ends there.
- `until` must be a finite number ≥ 0 (epoch ms on `HarnessOptions.now`).
- An abort handler cannot sleep (`validateSleep`).
- A sleep adds **no wait-for edge**.
- An abort mark ends the sleep without waiting for `until`.
- Open keeps sleeping tasks asleep; deadlines survive any number of reopens.
- A sleep cannot be woken early except by an abort.
- A phase that runs *before* its time (early host wake, retry backoff record from an older version) sleeps again with the
  same checkpoint (`docs/spec.md:2438-2442`, `:4245-4250`).

Equivalent commit form: returning `{ status: "sleeping", until, checkpoint }` from `runtime.commit()` — same state, can be
committed together with other writes.

### 3.2 Deadlines live on the Harness clock

`HarnessOptions.now` (default `Date.now`) is used for sleep deadlines, lifecycle stamps, age checks and queue
timestamps. Consequences:

- Every process that opens one storage **must use the same clock** (`README.md:160-166`).
- Tests pass a mutable `clock` variable: `{ now: () => clock }` (`test/harness-sleep.test.ts:88-96`).
- Entry timestamps for inputs use the clock at placement (`src/harness/inbox.ts:113-124`).

### 3.3 `setTimer` — one seam for every timer

`src/timers.ts`; `docs/spec.md:2444-2462`.

```ts
type SetTimer = (callback: () => void, delayMs: number, options: { background: boolean }) => (() => void) | undefined;
```

- **Foreground** timers pace or resume work (progress-commit throttles, the earliest sleep when scheduling runs). If the
  host throws on or declines one, `hostTimers` falls back to `setTimeout` and reports the first failure
  (`src/timers.ts:51-79`). A foreground timer must fire or work stalls.
- **Background** timers only free memory (document eviction, kept context expiry). A host may decline them by returning
  `undefined`; memory is then freed at later commits/task changes.
- `nativeTimer` (the default) unreferences background timers; in Cloudflare Workers it **declines** them, because a
  pending timer prevents hibernation/eviction even with `nodejs_compat`'s `unref()`
  (`src/timers.ts:1-37`).
- `nativeTimer` waits out delays beyond `setTimeout`'s 2,147,483,647 ms limit in steps.
- A timer may fire late and should not fire early; every caller re-checks its clock when it fires.

Scheduler-side timers:

- the earliest sleep (`#armTimer`, `scheduler.ts:1344-1356`) — foreground, only while scheduling is enabled;
- idle context expiry (`#scheduleExpiry`, `scheduler.ts:743-763`) — background, never keeps the process alive.

`TaskRuntime.setTimer(callback, delayMs)` (`scheduler.ts:2293-2308`) is for pacing *inside* a phase (e.g. throttled
progress commits). The invocation's end disarms all of its timers; a call after the end arms nothing. It is **not** a
durable wait.

### 3.4 `wake()` — what a host must do next

`docs/spec.md:2464-2480`, impl `scheduler.ts:477-515`, type `src/harness/types.ts:665`.

```ts
type Wake = { active: boolean; at?: number };
```

- `active`: some task can run now or is running — a pending task that is not blocked, a running invocation, a waiting
  task whose `on` settled, a due sleep, an abort-marked task whose owned work drained. Also while a reconcile pass is
  scheduled/underway (open's recovery), because it may finalize holdings and mark cascades.
- `at`: the earliest sleep not yet due.
- Neither: blocked tasks, `completing` tasks, and waits on live tasks. The work they wait for does.

Implementation gotchas worth teaching: `wake()` is synchronous, from memory, and works while paused. A task whose owner
chain is not loaded yet "counts as it would alone" (`scheduler.ts:471-476`). A task no definition can take is skipped
unless it is abort-marked (`scheduler.ts:497-513`).

### 3.5 `onWake` — hosts that own the alarm

With `HarnessOptions.onWake`, the Harness arms **no** timer for sleeps. It calls `onWake(wake())` after open and whenever
the value changes, off the Session line, deduped (`#lastWake`, `scheduler.ts:1316-1342`). A throw is reported as
`host_error` with callback `onWake` and the value is offered again at the next change.

Host contract (`docs/spec.md:2470-2480`, README Durable Object example `:170-211`):

- arm the wakeup **before** any call that can start work (`submit`, `compact`, `abortTask`, `Conversation.abort`, a
  registry change, `resume()` after open) — an early alarm is harmless, a missing one strands work;
- arm at `at`, or at `now + heartbeat` while `active` if earlier; delete when neither;
- call `resume()` when it fires;
- arm a fallback before `Harness.open`, because open (e.g. reconciliation) can throw and the object restarts;
- a failed alarm write should reset the object, which arms again when it next starts.

The Durable Object snippet in the README is the best "real host" teaching artifact:

```ts
constructor(ctx: DurableObjectState, env: Env) {
  super(ctx, env);
  void ctx.blockConcurrencyWhile(async () => {
    const fallback = Date.now() + 60_000;
    const current = await ctx.storage.getAlarm();
    if (current === null || current > fallback) await ctx.storage.setAlarm(fallback);
    const onWake = (wake: Wake) => void this.#arm(wake).catch(() => ctx.abort("Alarm write failed"));
    this.#harness = await Harness.open(storage, { models, registry, onWake }, context);
    await this.#arm(this.#harness.wake());
    this.#harness.resume();
  });
}
override async alarm() {
  await this.#arm({ ...this.#harness.wake(), active: true });
  this.#harness.resume();
}
```

### 3.6 Fake clock recipe (for tests and for the tutorial demo)

`test/harness-sleep.test.ts:65-84`:

```ts
function fakeTimers() {
  const armed: { delayMs: number; callback: () => void; disarmed: boolean }[] = [];
  const setTimer: SetTimer = (callback, delayMs, options) => {
    if (options.background) return undefined;          // decline memory-only timers
    const timer = { delayMs, callback, disarmed: false };
    armed.push(timer);
    return () => { timer.disarmed = true; };
  };
  return { armed, setTimer, live: () => armed.filter((t) => !t.disarmed) };
}
```

Then: `let clock = 1_000; Harness.open(storage, { now: () => clock, setTimer: timers.setTimer })`, advance `clock`,
call `harness.resume()` (or fire the recorded timer callback), and assert `harness.wake()` / `inspect()` / task state.
Observed behaviour in that test: `wake() === { active: false, at: 2_000 }`, early wakes at 1999 run nothing, and
`inspect()` shows `{ kind: "sleeping", until: 2_000 }`.

### 3.7 Retry backoffs and deferred responses are sleeps

Built-in generation uses `sleeping` for both (`docs/spec.md:4135-4307`):

- retryable provider error and retry policy allows another attempt → append error entry, sleep until
  `now + retryDelayMs(policy, attempt)` in phase `retry`; when due, return to `prepare` (so agent/settings changes made
  during the backoff apply);
- deferred provider response → sleep until `pollAt = now + (handle.pollAfterMs ?? 5000)` in phase `poll`; a still-deferred
  result sleeps again with a strictly later `pollAt`.

Both are visible in `pi.live.generation.retry` / `.deferred` (`docs/spec.md:3995-4133`) and in `pi.live.compactions[].retry`.

---

## 4. Scheduler

### 4.1 What the scheduler is

`src/harness/scheduler.ts:196-230` (doc comment), `:253-345` (state), `:1471-1556` (reservation).

It is a Harness component, not a task kind. It:

- keeps `#live` — a mirror of every committed non-terminal task, updated synchronously on the Session line;
- keeps downward ownership indexes (`#below`, `#roots`) and upward edge caches (`#edges`, `#settled`), bounded by live
  work;
- tracks candidate sets: `#runnable`, `#sleeping`, `#intent` (cancellation sources), `#waiters` (waiting-by-target),
  `#finalizeChecks`, `#failFastChecks`, `#abandoned`, `#parkedTasks`;
- decides **every** transition in a callback serialized on the Session line, and runs handlers off the line.

It knows nothing about runs or task kinds. The Harness supplies one hook, `settleOutcome`, called in the commit that
makes a scheduler-written outcome (`faulted`/`orphaned`) terminal, which does run control / submission / `pi.live` cleanup
(`docs/spec.md:2270-2300`).

### 4.2 Reservation

`#reserve` (`scheduler.ts:1471-1556`) commits once per pass and, for each candidate:

1. drops it if it is `completing`, already has an invocation, is waiting on live work, is not due, or is parked;
2. if it is a **run** under an owner with cancellation intent → schedule the cascade instead of running a phase;
3. if it is an **abort** invocation cut off `restartLimit` times → write terminal `faulted` with detail
   `{ reason: "restart_limit" }` and report `task_faulted` (an abort handler that would loop forever is not run again);
4. resolves the definition (`#resolve` → `#fit`), migrating older versions atomically with `running`;
5. if blocked and abort-marked (without `restart` reason) → settle `orphaned` with the blocked reason;
6. writes `running`, removes from `#runnable`, creates the `Invocation` (mode `run` | `abort`).

`#drain` (`scheduler.ts:1446-1461`) loops `#reserve` while `#dirty` and scheduling is enabled, then kicks again if new
work arrived. Nothing commits synchronously from a commit or registry listener.

### 4.3 Waits and join policies

A phase commits:

```ts
{ status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" }
```

Validation (`#validateWait`, `scheduler.ts:1973-2008`):

- every ID in `on` must exist (missing task rejects);
- `policy: "failFast"` only on tasks the waiter **owns**;
- an abort handler cannot wait;
- no cycles in the wait-for graph (§4.4);
- empty `on` resumes at the next scheduling pass.

Join semantics (`docs/spec.md:2360-2390`):

- `allSettled`: resume once every task in `on` is terminal. `on` may name any tasks, including terminal ones and tasks
  you do not own.
- `failFast`: the first task in `on` that holds or ends with a non-`completed` outcome gives every other live task in
  `on` an abort mark, in the scheduler's next reconcile commit. The waiter itself is **not** marked: it resumes when all
  of `on` is terminal and reads outcomes with `runtime.outcomes()`.

Canonical teaching case (spec `:2395-2403`, full code in §7.3): an expired card fails its payment; the three live payments
get abort marks and refund in their own abort handlers; `Checkout` resumes, reads
`[aborted, failed, aborted, aborted]` from `outcomes()`, and decides its own outcome. `abortTask(checkout)` instead marks
the checkout, cascades to the live payments, their abort handlers run first, then `Checkout.abort` runs and can observe
that refunds already happened.

### 4.4 Wait-for graph and cycle detection

Edges run from each task to (a) tasks in its `on` while it is waiting and not abort-marked, and (b) its live ordinary
owned work, which holds it as `completing`. A new task has only incoming edges, so checking each wait maintains
acyclicity (`#waitCycle`, `scheduler.ts:2009-2049`). Shortest cycles: waiting on itself, or on an owner that holds it.
A background task may wait on the owner of its conversation (it does not hold it). Only **durable** waits are edges;
`runtime.waitForTask()` in memory is not checked.

### 4.5 Ownership, ordinary traversal, background boundaries

Definitions (`docs/spec.md:2306-2340`, `src/types.ts:365-395`):

- every task names its owner: `{ kind: "conversation" }` (top-level) or `{ kind: "task", taskId }` (child);
- a child task always lives in its owner's conversation; only **owned conversations** cross conversation boundaries;
- owner edges are immutable;
- a conversation is ownerless or owned by a task;
- only conversation-owned tasks may be `background: true`.

**Ordinary owned work** of task `T` = every task ordinary traversal reaches below `T`: tasks `T` owns, tasks in
conversations `T` owns, transitively — but a background task and everything below it are excluded. Ordinary traversal
starts at a conversation, visits its conversation-owned tasks, follows tasks each non-background task owns, follows
conversations each non-background task owns (`docs/spec.md:2120-2150`).

Consequences:

- `Conversation.abort()` = withdraw queued inputs + mark live non-background tasks reached by ordinary traversal + wait
  until that scope is ordinarily idle. Passive writes and background subtrees survive.
- `Conversation.abort(ctx, { background: true })` crosses background boundaries, also withdraws the queued inputs of
  every reached conversation, and waits for every marked task.
- `Conversation.waitForIdle()` / `Harness.waitForIdle()` wait until ordinary traversal contains no live non-background
  task. Waiting, sleeping and `completing` work is live, therefore not idle.
- `waitForTask(id)` waits for that ID regardless of `background`.
- Harness idle walks from every ownerless conversation root rather than globally counting tasks
  (`docs/spec.md:2140-2150`, `#idle` `scheduler.ts:2065-2082`).

Implementation note (nice for a "why is it fast" sidebar): `#below` lists the tree downward *around live work only*, so a
pass never visits every live task; chains above live work are loaded lazily and dropped by `#sweep`
(`scheduler.ts:196-230`, `:1050-1140`).

### 4.6 Abort protocol and cascade

Protocol (`docs/spec.md:2095-2110`):

```
commit abortRequested
signal and join the active run invocation
wait until ordinary owned work is no longer live     (abort runs bottom-up)
start a fresh abort invocation
abort handler commits a terminal outcome
```

Details that matter:

- A run invocation **may not commit after its durable abort mark appears**. Every runtime operation rejects after its
  invocation ends, even while the Session is open (`scheduler.ts:2327-2358`).
- A strongly-connected ownership subtree is handled by the cascade: a live owner with cancellation intent (its abort
  mark or a held non-`completed` outcome) marks every live non-background task below it whose owner chain reaches it,
  derived in a **separate** reconcile commit (so it cannot be lost in the owner's own commit)
  (`docs/spec.md:2152-2175`, `#reconcile` `scheduler.ts:776-830`).
- The cascade passes a `restart` reason on only from an owner abandoned after restart; any other intent marks without a
  reason and *upgrades* a `restart` mark below it.
- Every conversation the cascade reaches behaves like `Conversation.abort()`: queued **inputs** become `unanswered`
  with reason `aborted` and leave the inbox; queued **writes** stay.
- The cascade starts **below** the cancelled task, so that task's own conversation keeps its queue.
- A terminal owner never cascades. Its intent was already applied; work started later in a conversation it owned (e.g.
  interrogating a finished subagent) runs normally.
- Abort marks are idempotent. Active invocations are signalled after commit.

Bottom-up ordering guarantees an abort handler sees final outcomes of its children, so each task undoes its own effects
(`README.md:700-707`). Abort handlers cannot create owned children (the task is marked) — compensate inline or create
**background conversation-owned** tasks and await them with `runtime.waitForTask()`
(`docs/spec.md:2390-2400`, footgun `:5505-5515`).

`runtime.abortOwned(id)` is the owner's own cleanup: it aborts an owned task (keeping a `restart` mark) and waits for it
(`scheduler.ts:2205-2220`).

### 4.7 `completing` — structured concurrency rule set

Five rules (`docs/spec.md:2318-2360`):

1. A terminal state committed by a task — or a scheduler-written `faulted`/`orphaned` — while ordinary owned work is live
   is stored as `{status:"completing", outcome}`. Liveness is judged on the commit's **candidate records**, so work the
   same commit creates below the task holds it. Open re-evaluates every `completing` task.
2. A held outcome is final: no phase, runtime commit, or abort handler runs again; no definition needed; never reserved
   or migrated; `abortTask()` on it only marks it (cancel the work below) and returns `marked`.
3. A held non-`completed` outcome is cancellation intent → work below is aborted, drains, then the task becomes terminal.
   A held `completed` outcome waits for the work to finish normally.
4. Writes split at the hold: a task-written terminal commit lands all its other writes (tool result entry and slot) at
   hold; only the record's terminal state, task-document retirement, and waiters are deferred. A scheduler-written
   outcome writes only the record at hold, so its Harness cleanup runs in the final commit.
5. Waiters, idle waits, inspection and ordinary traversal see `completing` as live until the final commit.

New owned work needs a live owner: `createTask`/`createConversation` with task ownership **reject** an owner that is
`completing`, `terminal`, or abort-marked in the commit's final candidate (`docs/spec.md:2345-2350`).

`#finalize` (`scheduler.ts:850-882`) is a worklist in rounds: finalize drained holders, then re-check their nearest live
owner, until nothing changes. This is the only place the scheduler writes `terminal` for held outcomes, and the only
place scheduler-written outcomes get their Harness cleanup.

### 4.8 `abandonOnRestart`

`README.md:349-364`, `docs/spec.md:2245-2265`, impl `scheduler.ts:1484-1496`, `#abandoned`.

Use case: a task its creator awaits only in memory and will not resume after a restart — e.g. a nested call of a
replay-unsafe tool, or a child task such a tool created.

- The first reservation pass after another Harness starts scheduling (`resume()`, first submission or wait) sets
  `abortRequested: true, abortReason: "restart"` on every live abandoned task and **reserves nothing** that pass, so the
  next pass sees the marks.
- Opening alone marks nothing, so inspection-only opens change nothing.
- The cascade passes `restart` on to ordinary owned work; any other intent replaces it.
- A request (`abortTask()`, conversation abort) also replaces a `restart` mark — so a restart-marked task waiting for its
  definition is then **orphaned**. `runtime.abortOwned()` keeps the mark (`keepRestart`).
- An abandoned task whose definition is missing waits for the extension, so its abort handler can still clean up. It is
  `blocked` in `inspect()`/the graph, and its caller and conversation wait with it.
- Abort handlers can distinguish abandonment from a request by reading `abortReason` on the task record.

### 4.9 Close vs crash

- `close()` seals admission and reservation, signals invocations (foreground **and** background), joins all task code,
  then writes stopped `running` tasks back as `pending` **straight to Storage with nothing published**, so a reopen counts
  no restart (`scheduler.ts:520-543`, `docs/spec.md:2010-2040`).
- `close()` starts no fresh phase or abort invocation, sets no abort marks, terminalizes nothing, retires no documents.
- Code that ignores its abort signal keeps `close()` (and `closed`) pending (`README.md:812-829`).
- A crash/eviction/reset leaves `running` records; open counts them.

---

## 5. Submissions and inbox

### 5.1 Two submission types, four statuses

`src/types.ts:476-540`, spec `docs/spec.md:2481-2520`.

```
input:  queued ──place──► placed ──answer──► done
              └─withdraw/abort/run_failed/…──► unanswered (reason)
write:  queued ──place──► done
              └─stale / aborted queue drain──► unanswered
```

| field (status) | input | write |
|---|---|---|
| `queued` | admitted, not in transcript | admitted, not appended |
| `placed` | entry appended, owned by an active run; later `answer` | — |
| `done` | `entry` + `answer` | `entry` |
| `unanswered` | optional `entry`, `reason`, optional `detail` | `reason` |

Reasons seen in the code/spec: `aborted`, `stale`, `run_failed`, `reset`, `model_error`, `no_model`, `faulted`, plus
blocked reasons for orphans (`docs/spec.md:2550-2580`, `:4290-4305`).

`Submission` handle: `{ id, status(ctx), wait(ctx), abort(ctx) }`; `abort` returns
`"aborted" | "already_placed" | "settled"` (`src/harness/types.ts:87-93`, `submissions.ts:130-148`).

### 5.2 Admission decision tree

`admitSubmission` (`src/harness/submissions.ts:201-283`), spec `docs/spec.md:2520-2570`.

```
1. input.entry kind must be non-empty and not start with "pi."   (checkInputEntry)
2. requestId known in this conversation?
     same type  -> return existing submission, no write
     other type -> throw
3. write whose entry is display-only (no model/head/edits) AND no queued reset?
     -> append entry now, settle done, no boundary, even mid-run
4. read pi.live.run and prepareBoundary (if idle) — table reads before writes
5. busy && input && whenBusy === "reject" -> throw ConversationBusy (no record)
6. busy, or non-empty inbox (idle):
     -> create queued submission, append inbox item
     -> if it was idle: run a final boundary in the same commit (places what it can, may start a run)
7. idle, empty inbox:
     write  -> stale check; append; done        (stale -> unanswered/stale)
     input  -> append entry (pi.user or custom); placed; start run
```

The "idle with a non-empty inbox" case is the recovery path after a failed run (§5.9): a new input or queued write runs a
**final boundary** in the same commit, so ordering is preserved — a follow-up queued before the failure is selected
before the new input (`docs/spec.md:2590-2605`).

### 5.3 `whenBusy` — follow-up, steer, reject

`README.md:502-536`, spec `docs/spec.md:2535-2545`.

```ts
await root.submit({ type: "input", content: "Also run the tests" }, context);                 // follow-up (default)
await root.submit({ type: "input", content: "Use pnpm, not npm" , whenBusy: "steer" }, context);
await root.submit({ type: "input", content: "Only if idle", whenBusy: "reject" }, context);    // throws ConversationBusy
await root.submit({ type: "write", entry: { kind: "app.note", data: "opened a file" } }, context);
```

- **Steer**: placed after the current tool round and joins the *running* work (its ID is appended to `pi.live.run.inputs`).
- **Follow-up**: placed when the run answers; starts the **next** run.
- **Reject**: throws `ConversationBusy` when busy, writes no record. On idle it places normally.
- An idle input queues with mode `steer` if `whenBusy: "steer"`, otherwise `followUp` (`docs/spec.md:2540-2543`).
- `settings.steeringMode` / `followUpMode` (`"one-at-a-time"` default, `"all"`) decide how many items of that mode a
  boundary places (`src/harness/inbox.ts:70-95`).

### 5.4 Writes

`README.md:520-530`, `docs/spec.md:2548-2560`.

- A **display-only** write (`kind` + `data` only; no `model`, `head`, or `edits` — *present counts, even if empty*) changes
  nothing the model sees: appended and settled `done` immediately, busy or idle, ahead of earlier queued items. That is why
  a chat message shows in the transcript as soon as it is sent.
- Exception: a display-only write queues behind a **queued reset**, because appending before the reset would put it
  outside the context the reset starts.
- A write with `model`, `head`, or `edits` waits for the next boundary like a steer.
- Writes never trigger generation by themselves; a boundary selects them and then places user items.

### 5.5 `requestId` idempotency

`README.md:126-136`, `src/harness/submissions.ts:211-223`.

- Deduplicated **within one conversation**, checked before any write.
- Reusing a request ID for the other submission type throws.
- The check returns the existing record, so a retried `submit()` after a restart returns the same submission (`id` equal).
- After a restart, `harness.submission(id)` reacquires the handle to wait on it.
- Subagent examples use this to make reruns safe: `requestId: "subagent:${api.taskId}"` (foreground, one child per call),
  `subagent:${reporter.id}` and `subagent-report:${reporter.id}` (background: message once, report once).

### 5.6 Boundaries

A boundary is a point where queued items may be placed. `prepareBoundary` runs at the **start** of a commit (table reads
must precede writes) and captures the inbox draft, the two queue modes, and the newest head
(`src/harness/inbox.ts:51-66`).

Placement algorithm (`applyBoundary`, `src/harness/inbox.ts:70-110`, spec `docs/spec.md:2608-2640`):

```
reset = any queued write with head === "self"
final = (at === "final") || reset            // a selected reset upgrades postTools to final
writes = all write items
users  = pick(steer, steeringMode) ++ (final ? pick(followUp, followUpMode) : [])
place writes first (ID order), then users (ID order)
  - write with head older than the active range start -> unanswered/stale
  - otherwise appendEntry + placeSubmission; update boundary.head
  - user -> appendInput (pi.user or the input's entry) + placeSubmission
remove selected/stale items positionally (descending splice)
```

Boundary selection table (`docs/spec.md:2625-2632`):

| boundary | write | steer | follow-up |
|---|---|---|---|
| `postTools` | all | first/all by mode | none |
| `final` | all | first/all by mode | first/all by mode |

Ordering rules worth animating in a demo:

- place writes before users, so a user item queued *before* a reset lands *after* it and runs in the new context;
- user items never become stale because of a head;
- a `postTools` boundary that selects a reset behaves as `final`, ends the current run, and settles its inputs
  `unanswered` with reason `reset`;
- only successful run ends (answer, `terminate`, `handoff`) apply the final boundary. Failure, a run task's abort handler,
  fault and orphan settle the run's inputs `unanswered` and leave the inbox alone.

### 5.7 Stale heads

`isStale` (`src/harness/inbox.ts:145-148`), spec `docs/spec.md:2645-2675`.

A head write is stale when its target is older than the start of the active range (the newest head marker's `head`),
because placing it would bring back history a head cut. Heads placed earlier in the **same** boundary count: after a
queued reset, a queued summary targeting an older entry is stale. `head: "self"` is never stale.

Consequence for compaction (good advanced aside): summaries are head writes, so ordering by cut position falls out of
this rule; a background summary cutting at 70 settles `stale` if a blocking compaction cut at 150 first.

### 5.8 Reset and handoff

`README.md:537-547`, spec `docs/spec.md:970-985`, `:2680-2700`.

```ts
await root.reset(undefined, context);                                    // start from nothing
await root.reset("We were fixing the flaky login test. Continue.", context); // handoff note
```

- `reset()` durably admits a **write** submission of a `pi.reset` entry with `head: "self"`, then resolves. While busy,
  placement may happen later; observe it through the watch.
- A reset placed at a `postTools` boundary ends the current run; its inputs settle `unanswered` with `reset`.
- A tool can request the same with `control: { handoff: "..." }` (`docs/spec.md:4369-4402`).
- `abort()` does not guarantee placement of queued passive writes; an idle wait does not either.

### 5.9 `afterFailedRun`

`README.md:212-221`, spec `docs/spec.md:2575-2595`, tests `test/harness-failed-run-inbox.test.ts:35-95`.

A run that fails with `model_error` or `no_model` decides the fate of inputs queued behind it **in the commit that
settles its own inputs**:

| setting | behaviour |
|---|---|
| `keep` (default) | leave them queued in `pi.inbox`; they wait until the next input/queued write runs a boundary, or withdrawal |
| `continue` | apply the final boundary, so the next run starts with them (as after an answer) |
| `withdraw` | settle them `unanswered` reason `run_failed`; queued **writes stay** |

A run whose task is aborted, faults, or is orphaned keeps its inbox regardless (`docs/spec.md:2590-2600`). With
`continue`, a persistent cause (e.g. missing model) fails the next run too, draining one failed run per input.

Footgun: failure and abort leave the inbox alone, so a queued follow-up's `wait()` does **not** settle until something
places or withdraws it (`docs/spec.md:5475-5485`).

### 5.10 Inbox state, events and run control

- Inbox document: kind `pi.inbox`, version 1, conversation scope, `history: "latest"`, `fork: "initial"`,
  `checkpointWhen: items.length === 0`, mounted at `docs["pi.inbox"]` (`src/harness/inbox.ts:21-30`).
- Items are in ID order; a forked conversation starts with an **empty** inbox (queued submissions belong to their
  conversation).
- `pi.live.run = { taskId, inputs: SubmissionId[] }` defines **busy**, and names the generation that will settle the
  inputs; tool tasks never own the run (`docs/spec.md:2520-2535`).
- Agent events expose `run_start`, `run_end`, `inbox_update` (`src/harness/events.ts:36-105`, `:394-415`), so an
  inbox-simulator demo can be driven purely by events.

---

## 6. Recovery specifics

### 6.1 What `open()` does

`TaskScheduler.open` (`scheduler.ts:374-419`), spec `docs/spec.md:2010-2040`:

1. subscribe to commits, close, and registry changes;
2. in one commit, scan every live status, index records, and:
   - `running` → `pending` with `restarts + 1`; if it reaches the limit and has no abort mark, remember it as parked;
   - `abandonOnRestart === true` → remember for the abandonment pass;
   - `waiting` with `failFast` → schedule a `failFast` check;
3. report each parked task once as `task_parked`;
4. schedule a reconcile (`#cascadePending = true`) to derive abort marks a crash left unapplied and finalize held
   outcomes, and schedule a wake.

Open dispatches **no** handler. `Harness.open` then rejects a registry missing built-in tasks, and closes the harness if
`openTasks` throws (`src/harness/harness.ts:517-548`).

Nothing runs until `resume()` or a call that asks for progress. Reads never enable scheduling:
`inspect()`, `getTask()`, `submission()`, `Submission.status()`, `usage()`, document/conversation reads, states, watches,
task graph (`docs/spec.md:745-760`).

### 6.2 Restart counting, parking, `restartLimit`

`docs/spec.md:2190-2225`, `README.md:212-221`, tests `test/harness-blocked.test.ts:134-410`.

- A crash, eviction, or reset that cuts a task off counts. A **close** does not.
- Any state the task commits that **differs** from its current one is progress and removes the count: new checkpoint,
  wait, sleep, outcome. The same checkpoint again, memos, and document writes are not (`progressed()`/`jsonEqual`,
  `scheduler.ts:1942-1971`, `:2478-2488`).
- `settings.restartLimit` (default 5; `Infinity` never parks; a number < 1 falls back to the default —
  `src/harness/agent.ts:56-63`).
- At the limit the task is **parked**: `blocked` with reason `restart_limit`, reported once as `task_parked`, not active
  in `wake()`, still live (so it blocks idle waits, and a parked **run** task keeps its conversation busy).
- Every task running when a process dies is counted, not just the culprit — so a long stream next to an OOM can be parked
  too. This is deliberate and worth calling out in a tutorial.
- `harness.retryTask(id)` clears the count and enables scheduling; it does nothing for a task that is not parked, and
  rejects for an unknown ID (`scheduler.ts:433-442`). Raising `settings.restartLimit` also unparks tasks on the next pass
  (`#unparkRaised`, `scheduler.ts:1395-1408`).
- An abort mark **starts the count over** (it now counts abort-handler cut-offs). A parked task still runs its abort
  handler; a handler cut off `restartLimit` times ends the task `faulted` with detail `{ reason: "restart_limit" }`
  (`scheduler.ts:1521-1534`).

### 6.3 Blocked reasons (derived, never stored)

`blockedReason()` (`scheduler.ts:448-466`), type `BlockedReason` (`:94`).

| reason | meaning | can unblock |
|---|---|---|
| `missing_task` | no registered definition for `kind` | install an extension providing it |
| `task_too_old` | stored version newer than the registered definition | install a newer definition |
| `migration_failed` | `migrate` threw | a **different** definition object for that kind |
| `restart_limit` | parked | `retryTask()` or a higher `restartLimit` |

Rules: a `running` task, a `completing` task, and an abort-marked task **without** a `restart` reason are never blocked
(they will either run or orphan). A blocked task keeps its record unchanged, remains live, blocks idle waits, is skipped
by `wake()` unless abort-marked, and is reconsidered on every registry change — which also makes `onWake` report the
session active again, so a host need not poll (`docs/spec.md:2226-2245`).

The task graph carries the same reasons and refreshes them **without a commit** via `subscribeBlocked`
(`src/harness/task-graph.ts:118-141`).

### 6.4 Orphaning, and why aborting a blocked task is special

If `abortTask()` finds no active invocation, no live ordinary owned work, and no current definition that can take the
task, the marking commit settles it `orphaned` with the blocked reason (`scheduler.ts:545-572`). Otherwise the scheduler
settles it when it would reserve the abort invocation — i.e. after owned work drained, so an orphaned outcome never
holds (`docs/spec.md:2226-2245`).

The orphaning commit does the cleanup the task's code cannot: affected input submissions become `unanswered` with the
reason, matching run control in `pi.live` is cleared, task-scoped documents retire. The only transcript entry it writes
is converting a committed generation partial into an aborted `pi.assistant` entry (`docs/spec.md:2265-2290`).

Only an abort (direct, by conversation, or by cascade) orphans. A missing definition alone never does, and neither does
a `restart` mark — whose task waits for its definition precisely so its abort handler can clean up.

### 6.5 `onReport` — the report taxonomy

`src/types.ts:138-190`, spec `docs/spec.md:5320-5355`, README `:212-221`.

```ts
type ReportInfo =
  | { type: "session_failed" }
  | { type: "task_faulted"; task: ReportTask; extension?: string; reason: "threw" | "restart_limit" }
  | { type: "task_parked"; task: ReportTask; extension?: string }
  | { type: "migration_failed"; task: ReportTask; extension?: string }
  | { type: "task_outdated"; task: ReportTask; extension?: string; reason: "missing_task" | "incompatible_task" }
  | { type: "task_error"; task: ReportTask; extension?: string }            // runtime.report() or failure running it
  | { type: "extension_error"; extension?: string; task?: ReportTask; conversationId?: ConversationId }
  | { type: "host_error"; callback: HostCallback; task?: ReportTask }       // now|settings|registry|env|models|setTimer|onWake
  | { type: "listener_error" };
```

Teaching points:

- `task` is `{ id, kind, conversationId }`; `extension` for a task's own code is the extension that installed the
  definition the task **ran** (as of its reservation), absent for built-ins.
- `onReport`'s own throw/rejection is dropped (`safeReport`, `src/harness/harness.ts:421-455`). Hosts are expected to
  count `task_faulted` of one kind toward a breaker themselves.
- Reports run outside the scheduler's decision path: a report handler that calls back finds a failed session already
  sealed when the report is `session_failed`.

### 6.6 Storage failure → `SessionFailed`, and `closed`

`src/errors.ts:33-42`, spec `docs/spec.md:5282-5320`, README `:812-829`.

Three error rules (`README.md:812-829`):

1. **A storage error ends the Harness.** The call that hit it rejects with that error. Everything after it, and every
   pending wait, rejects with `SessionFailed` (its `cause` is the first error). Watches/streams end with
   `session_failed`; running tasks get their abort signal; `onReport` gets the error once; the Harness closes itself.
   Nothing is retried. Reopen to recover; resubmit with the same `requestId`.
2. **An invalid read fails only that call** — `StorageRequestError` (bad cursor, unknown conversation, history a document
   does not keep) and reads cancelled by their caller. The exemption is reads only: any error from `commit()` or
   `mintId()` is fatal, `StorageRequestError` included.
3. **Your code fails only its own unit**: a throwing phase faults that task, a throwing tool gets an error result, a
   throwing hook is reported and skipped (`beforeTool` blocks the call), a throwing commit callback rolls back that
   commit. Listeners that throw are reported and the others still run. Exception: a `RegistryReader.snapshot()` that
   throws fails the Harness, because scheduling cannot proceed.

Scheduler-specific addition: a throw in a commit the scheduler makes for itself (reconciliation, reservation, fault or
terminal write) fails the Session, since running it again fixes nothing (`#failSession`, `scheduler.ts:1291-1294`,
`docs/spec.md:5310-5320`).

Host restart pattern:

```ts
harness.closed.then((end) => {
  if (end.reason === "failed") reopen(end.error);
});
```

`closed` settles once the Harness has closed — by `close()` (`{reason:"closed"}`) or after a storage error
(`{reason:"failed", error}`), even if the backend could not close cleanly. Closing waits for running task code to return.

### 6.7 Crash matrix (great tutorial table)

Derived from spec §5.1/§5.2 and `test/harness-tasks-recovery.test.ts:112-430`:

| crash point | what survives | what the next process does |
|---|---|---|
| before the first checkpoint | task `pending` with `initial` checkpoint | phase runs from the top |
| after intent commit, before effect | `running` with intent checkpoint | open → `pending` +1 restart; re-runs the intent phase; effect may or may not have happened |
| after effect, before outcome commit | `running` with intent checkpoint | re-runs the phase; needs idempotency / memo / poll of an external handle |
| after outcome commit, before publication | terminal record | nothing runs; `waitForTask` resolves |
| during reservation commit | either `pending` or `running` | if `running`, counted as a restart and re-reserved |
| after abort mark, before run joins | abort mark + `running` | run invocation ends at its next step; abort invocation starts |
| during the abort handler | abort mark + `running` | cancel intent persists; abort handler runs again (restart counted) |
| after abort outcome | terminal `aborted` | nothing runs |
| while `waiting` | `waiting` + `on` | stays waiting; resumes when `on` settles |
| while `sleeping` | `sleeping` + `until` | stays asleep; deadline survives any number of reopens |
| while `completing` | `completing` + outcome | open re-evaluates; finalizes when work below drained |

---

## 7. Subagents and child tasks — exact APIs

### 7.1 Foreground subagent (tool-owned child conversation)

`test/examples/22-subagent-foreground.ts`, README `:634-680`.

APIs used:

```ts
defineTool({
  name: "subagent",
  replay: "safe",                                  // rerun finds the same child + submission
  execute: async (args, api, context) => {
    const child = await api.commit(async (tx) => {
      const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
      if (existing !== undefined) return existing.id;
      const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
      await configure(tx, created.id, { extensions: { remove: [Subagent] } });
      return created.id;
    }, context);

    await api.details({ conversationId: child }, context);   // lets a UI attach

    const handle = (await api.conversation(child, context))!;
    const settled = await (await handle.submit(
      { type: "input", content: args.task, requestId: `subagent:${api.taskId}` }, context,
    )).wait(context);

    const entry = await api.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
    return { output: [{ type: "text", text: textOf(entry) }], details: { conversationId: child } };
  },
});
```

Ownership consequences (README `:660-680`):

- aborting the call aborts the child; a failing call (throw, or a crash interrupting a replay-unsafe call) aborts it too;
- the parent is idle only once the child is idle;
- `{ background: true }` is the boundary that lets work survive the parent's abort and not keep it busy;
  `root.abort(ctx, { background: true })` still reaches it.

Why `api.commit` is used for creation: the closure must write the child conversation and the agent change atomically,
and `scanConversations({ ownerTaskId })` makes reruns reuse the child instead of creating a second one. Note the
footgun for a background child: a copied `{ add, remove }` selection edits the **host default**, not the owner's
selection (`docs/spec.md:5555-5570`).

### 7.2 Background subagents (anchor + reporter)

`test/examples/23-subagent-background.ts`, README `:675-681`.

Two small task definitions carry the pattern:

```ts
const Anchor = defineTask<null, { phase: "done" }, null>({
  name: "app.subagent-anchor", version: 1, initial: () => ({ phase: "done" }),
  phases: { done: (_a, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx) },
  abort: (_a, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

type ReporterState = { phase: "deliver" } | { phase: "report"; report?: string };

// deliver: submit with requestId, wait, decide the report in one commit
const subagent = (await runtime.conversation(conversationId, ctx))!;
const submission = await subagent.submit(
  { type: "input", content: message, whenBusy: followUp ? "followUp" : "steer", requestId: `subagent:${reporter.id}` },
  ctx,
);
const settled = await submission.wait(ctx);
await runtime.commit(async (tx) => { /* record the answered entry in the doc, return { phase: "report", report } */ }, ctx);

// report: post the answer back to the parent as a follow-up input
await main.submit({ type: "input", content: report, whenBusy: "followUp", requestId: `subagent-report:${reporter.id}` }, ctx);
```

Spawn flow inside the tool's single commit:

```ts
const background = { ownership: { kind: "conversation" }, background: true } as const;
const anchor = await tx.createTask(Anchor, null, background);
const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
await configure(tx, child.id, { extensions: { remove: [SubagentTools] }, instructions: `You are "${name}".` });
state.agents[name] = { conversationId: child.id, reported: [] };
state.reporters[api.taskId] = await tx.createTask(Reporter, input, background);
```

Teaching points:

- A subagent must outlive the main agent's turns, so its conversation is owned by an **anchor** (a background task that
  finishes immediately), not by the tool call.
- A background task is a boundary: the main agent's Esc and idle waits stop there; `abort({background:true})` crosses it.
- The reporter is a background task in the **main** conversation: it delivers one message, waits for the answer, then
  posts it back as a follow-up. `requestId`s make "message once, report once" survive restarts.
- `reported: EntryId[]` in the doc dedupes several messages ending in one answer, reported once.
- `replay: "unsafe"` for the management tool: repeating `stop` after a crash could stop newer work; the model sees
  `interrupted` and can check with `status`.
- Restart test in the example: close while a subagent works, reopen, and the answer still arrives.

### 7.3 Child task fan-out with `failFast`

`test/examples/24-child-tasks.ts:63-114` (quoted in §4.3), spec `docs/spec.md:2306-2403`.

```ts
pay: async (task, runtime, context) => {
  await runtime.commit(async (tx) => {
    const payments: TaskId<PaymentResult>[] = [];
    for (const card of task.input.cards) {
      payments.push(await tx.createTask(Payment, { card }, { ownership: { kind: "task", taskId: task.id } }));
    }
    return { status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" };
  }, context);
},
decide: async (task, runtime, context) => {
  const outcomes = await runtime.outcomes(task.state.checkpoint.payments, context);
  // ... commit the checkout's own outcome
},
abort: async (_task, runtime, context) => {
  // runs only after every payment is done, so refunds already happened
  await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
},
```

The same commit creates children, commits the wait, and (via `tx`) can log to a document — one atomic step. `on` may
name a subset and may be changed later as children are created in sequence.

---

## 8. Task graph, inspect, wake/waitForTask

### 8.1 `taskGraph` / `watchTaskGraph`

`src/harness/task-graph.ts`, spec `docs/spec.md:4989-5082`, README `:708-723`.

```ts
type TaskGraphNode = {
  id: TaskId;
  kind: string;
  conversationId: ConversationId;
  owner?: TaskId;                     // absent: conversation-owned
  background: boolean;
  abortRequested: boolean;
  state: TaskGraphState;              // pending|running{phase} | waiting{phase,on,policy} | sleeping{phase,until} | completing{outcome}
  conversations: readonly ConversationId[];   // conversations this task owns
  blocked?: "missing_task" | "task_too_old" | "migration_failed" | "restart_limit";
};
type TaskGraph = { tasks: Readonly<Record<string, TaskGraphNode>> };  // keyed by decimal ID
```

Properties to teach:

- **Live tasks only.** A node appears with the commit that creates it and leaves with the commit that makes it terminal.
- Payloads (input, checkpoint values, outcome, memos) are omitted; `phase` is the checkpoint's phase.
- `running` is the *durable* status, so after a reopen it shows `pending` until re-reserved; `waiting`/`completing` keep
  their status.
- `blocked` is derived state, refreshed on registry changes without a commit.
- Owner edges are immutable, so a node's `conversations` only grows while it lives.
- A conversation whose owner task is terminal has no node listing it; use `ConversationRecord.owner` (also on
  `ConversationView.conversation`) to re-parent it in a UI.
- At most one graph mount per Harness; the first `taskGraph()`/`watchTaskGraph()` builds it on the Session line with one
  owner scan per live task; it is dropped when the last observer detaches. Both are **read-only** and neither enables
  scheduling.
- Close ends states/watches at its seal; a state keeps its last value.

Minimal printer (README `:716-722`):

```ts
const graph = await harness.taskGraph(context);
graph.subscribe((value) => {
  for (const node of Object.values(value.tasks)) {
    const status = node.state.status === "waiting" ? `waiting on ${node.state.on.join(", ")}` : node.state.status;
    console.log(`${node.id} ${node.kind} ${status}`, node.owner ?? `conversation ${node.conversationId}`);
  }
});
```

`24-child-tasks.ts:117-127` shows recursive tree printing with `nodes.filter((c) => c.owner === node.id)`.

### 8.2 `inspect()`

`src/harness/harness.ts:298-307`, `scheduler.ts:1643-1686`, type `src/harness/types.ts:668-700`.

```ts
type TaskInspection = {
  record: TaskRecord;
  state:
    | { kind: "running" }
    | { kind: "ready"; migrates: boolean }
    | { kind: "waiting"; on: readonly TaskId[] }     // live part of `on`, or live owned work when abort-marked
    | { kind: "sleeping"; until: number }
    | { kind: "completing" }
    | { kind: "blocked"; reason: BlockedReason; error?: unknown };
};
type HarnessInspection = {
  scheduling: "paused" | "running" | "closing";
  tasks: readonly TaskInspection[];
  submissions: readonly SubmissionRecord[];   // queued + placed, in ID order
};
```

`inspect()` differs from the graph: it includes the full record, the derived "what would the scheduler do" state, and
unfinished submissions. It also never runs a migration to find out — `migrates: true` just reports that one is pending,
and `migration_failed` only appears after the scheduler tried, or when a newer definition has no `migrate`.

### 8.3 `waitForTask`, `waitForIdle`, `retryTask`, `abortTask`

```ts
const settled = await harness.waitForTask(id, context);   // SettledTask<R>, state.status === "terminal"
await harness.waitForIdle(context);                        // every ownerless root idle
await harness.retryTask(id, context);                      // unparks
await harness.abortTask(id, context);                      // "marked" | "terminal"
```

- `waitForTask` checks and registers on the Session line, so no terminal publication can fall between them; it enables
  scheduling, resolves immediately for an already-terminal task, and rejects for an unknown ID
  (`scheduler.ts:574-588`).
- `waitForTask` waits for that ID **regardless of background**. Waiters are per-invocation when called through
  `runtime.waitForTask` (they reject when the invocation ends).
- `waitForIdle` uses the ordinary traversal, so background work does not block it.
- `abortTask` commits the mark, joins the active **run** invocation, and returns — it does **not** await terminal
  settlement (use `waitForTask`). `Conversation.abort()` instead waits until the scope is ordinarily idle.
  Cancelling a wait (aborting its `Context`) aborts only that wait, never the work.
- A task's own `runtime.abortOwned(id)` = abort owned task + wait for it.

---

## 9. Tutorial code snippets (short, TS)

Each is intended to be self-contained enough to paste into a chapter.

### S1 — minimal durable task

```ts
const Hello = defineTask<{ name: string }, { phase: "run" }, string>({
  name: "app.hello",
  version: 1,
  initial: () => ({ phase: "run" }),
  phases: {
    run: (task, runtime, context) =>
      runtime.commit(
        () => ({ status: "terminal", outcome: { status: "completed", result: `hi ${task.input.name}` } }),
        context,
      ),
  },
  abort: (_t, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
registry.install(defineExtension({ name: "hello", tasks: [Hello] }));
const id = await root.commit((tx) => tx.createTask(Hello, { name: "ada" }, { ownership: { kind: "conversation" } }), context);
const settled = await harness.waitForTask(id, context);
```

### S2 — intent / effect / outcome around an external call

```ts
type State = { phase: "prepare" } | { phase: "charge"; key: string } | { phase: "done"; receipt: string };

prepare: (task, runtime, context) =>
  runtime.commit(() => ({ status: "running", checkpoint: { phase: "charge", key: `order-${task.id}` } }), context),

charge: async (task, runtime, context) => {
  const receipt = await bank.charge(task.input.amount, task.state.checkpoint.key); // idempotent by key
  await runtime.commit(() => ({ status: "running", checkpoint: { phase: "done", receipt } }), context);
},

done: (task, runtime, context) =>
  runtime.commit(
    () => ({ status: "terminal", outcome: { status: "completed", result: task.state.checkpoint.receipt } }),
    context,
  ),
```

### S3 — a durable timer

```ts
wait: (task, runtime, context) => runtime.sleepUntil(task.input.at, { phase: "deliver" }, context),
deliver: async (task, runtime, context) => {
  await send(task.input.text);
  await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
},
```

### S4 — dedupe a rerun with a memo

```ts
tick: async (task, runtime, context) => {
  const n = task.state.checkpoint.n;
  if ((await runtime.memo<boolean>(`printed-${n}`, context)) === undefined) {
    await runtime.memo(`printed-${n}`, true, context);
    console.log(`tick ${n}`);
  }
  if (n === task.input.to)
    return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: n } }), context);
  await runtime.sleepUntil(runtime.now() + 50, { phase: "tick", n: n + 1 }, context);
},
```

### S5 — wait on owned children, fail fast

```ts
return { status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" };
// later, in `decide`:
const outcomes = await runtime.outcomes(task.state.checkpoint.payments, context);
const paid = outcomes.every((outcome) => outcome.status === "completed");
```

### S6 — create a child task beside the wait

```ts
await runtime.commit(async (tx) => {
  const id = await tx.createTask(Payment, { card }, { ownership: { kind: "task", taskId: task.id } });
  return { status: "waiting", checkpoint: { phase: "decide", ids: [id] }, on: [id], policy: "allSettled" };
}, context);
```

### S7 — an abort handler that compensates

```ts
abort: async (task, runtime, context) => {
  await refundIfCharged(task.input.card);                                  // undo only this task's own effect
  await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted", reason: "user" } }), context);
},
```

### S8 — submit while busy: follow-up, steer, reject, write, withdraw

```ts
const first = await root.submit({ type: "input", content: "First question" }, context);
await root.submit({ type: "input", content: "A follow-up" }, context);
await root.submit({ type: "input", content: "A steer", whenBusy: "steer" }, context);
await root.submit({ type: "write", entry: { kind: "app.note", data: "noted while busy" } }, context);
const doomed = await root.submit({ type: "input", content: "Never mind" }, context);
console.log(await doomed.abort(context));                    // "aborted"
await root.submit({ type: "input", content: "Now or never", whenBusy: "reject" }, context).catch(console.log); // ConversationBusy
const record = await first.wait(context);                     // { status: "done", answer, ... }
```

### S9 — requestId idempotency across a restart

```ts
const sub = await root.submit({ type: "input", content: "Hello", requestId: "greeting-1" }, context);
// after reopening storage:
const again = await root.submit({ type: "input", content: "Hello", requestId: "greeting-1" }, context);
console.assert(again.id === sub.id);
const reacquired = await harness.submission(sub.id, context);
const settled = await reacquired!.wait(context);
```

### S10 — custom inbox rendering (an input placed as your own entry kind)

```ts
await root.submit(
  {
    type: "input",
    content: "ann: can you check the build?",
    entry: { kind: "chat.mention", data: { author: "ann" } },
  },
  context,
);
// placed as { kind: "chat.mention", data, model: [{ role: "user", content: "ann: can you check the build?" }] }
```

### S11 — reset with a handoff note

```ts
await root.reset("We were fixing the flaky login test. Continue.", context);
// while busy: queued like a write; when placed during a tool round the current run ends
```

### S12 — host-owned wakeups

```ts
const harness = await Harness.open(storage, {
  models,
  registry,
  onWake: (wake) => armAlarm(wake),          // { active, at? }
}, context);
await armAlarm(harness.wake());
harness.resume();

// later, when the alarm fires:
await armAlarm({ ...harness.wake(), active: true });
harness.resume();                            // due sleeps + work a lost instance left
```

### S13 — fake clock for a deterministic demo/test

```ts
let clock = 0;
const timers: { at: number; cb: () => void }[] = [];
const setTimer: SetTimer = (cb, delayMs, { background }) => {
  if (background) return undefined;
  const t = { at: clock + delayMs, cb };
  timers.push(t);
  return () => { timers.splice(timers.indexOf(t), 1); };
};
const harness = await Harness.open(storage, { models, registry, now: () => clock, setTimer }, context);
clock += 5_000;                              // advance time
harness.resume();                            // or fire the recorded timer
```

### S14 — live task tree from the graph

```ts
function print(node: TaskGraphNode, depth: number) {
  const s = node.state;
  const label = s.status === "waiting" ? `waiting on ${s.on.join(",")}` : s.status;
  console.log(`${"  ".repeat(depth)}${node.kind}#${node.id} ${label}${node.blocked ? ` blocked=${node.blocked}` : ""}`);
  for (const child of Object.values(graph.value.tasks).filter((n) => n.owner === node.id)) print(child, depth + 1);
}
```

### S15 — reports into a host log

```ts
const harness = await Harness.open(storage, {
  models,
  registry,
  onReport: (error, info) => {
    if (info.type === "task_parked") parked.add(info.task.id);
    if (info.type === "task_faulted" && info.reason === "restart_limit") breaker.trip(info.task.kind);
    if (info.type === "session_failed") scheduleRestart();
    console.error(info.type, info, error);
  },
}, context);
```

---

## 10. Interactive demo ideas (vanilla JS, no framework)

### D1 — "Crash injection" phase timeline

**What it teaches:** effect sandwich, replay, memos, restart counting.

UI: a horizontal timeline of the task's phases (`prepare → charge → confirm`). Each phase is split into three marks:
`intent commit`, `effect`, `outcome commit`. A "crash here" cursor can be dropped on any mark; pressing Run animates the
harness: committed marks turn solid, uncommitted ones hollow, and the task resumes from the last solid checkpoint. An
"effect ledger" panel shows how many charges actually happened vs how many the app believes (toggle: no key → double
charge; stable key → one charge; memo → one print). A restart counter badge increments and turns amber at
`restartLimit`, then the node turns "parked" and a `retryTask()` button appears.

Implementation notes: model the task as `{phase, checkpoint, memos, restarts, committed:[...]}` in JS; the "crash" simply
resets `running` → `pending` and increments `restarts`; nothing needs the real library. Add a "close vs crash" switch
that shows the restart count *not* incrementing on close.

### D2 — Inbox queue simulator

**What it teaches:** `queued/placed/done/unanswered`, steers vs follow-ups vs writes, boundary selection, `whenBusy`,
reset ordering, `afterFailedRun`.

UI: two columns. Left: a chat transcript with an animated "busy" indicator. Right: the `pi.inbox` list with per-item
mode badges and status chips. Controls: submit input (mode selector), submit write (display-only vs model), submit reset,
"end turn" button, "fail run" button, sliders for `steeringMode`/`followUpMode` (`one-at-a-time` / `all`), and an
`afterFailedRun` radio (`keep`/`continue`/`withdraw`). Pressing "end turn" runs the boundary algorithm exactly as
`applyBoundary` does: place writes first, then steers, then (at final) follow-ups; show a line-by-line log of the
decision, including "stale" and "reset upgraded postTools to final".

This demo can be a direct transcription of the admission/placement tables in §5.2/§5.6 — no guessing required, and the
"reset placed before the user item you queued earlier" ordering is a genuinely surprising moment.

### D3 — Task graph explorer + abort cascade

**What it teaches:** ownership tree, background boundaries, `waiting` vs `completing`, bottom-up abort.

UI: an SVG tree rendered from a hand-written `TaskGraph` JSON (same shape as §8.1). Click a node to see its state,
`on`/`policy`, `abortRequested`, `blocked`. Buttons: "abort this task" (animate marks flowing *down*, then abort handlers
running *up* from leaves), "abort conversation" (only non-background), "abort with `{background:true}`" (crosses the
dashed boundary), "finish with owned work live" (shows the node turn `completing`, then `terminal` when leaves drain).
Add a background subagent subtree behind a dashed border and show that idle/Esc ignores it while `{background:true}`
reaches it.

### D4 — Idempotency lab

**What it teaches:** why intent must be saved before the effect, and the three safe strategies.

UI: a tiny "bank" with a list of charges. Three tabs: *no key*, *stable key from the checkpoint*, *memo guard*. A "run"
button executes the phases with a random crash probability; the ledger and the task outcome are compared across tabs.
Scoreboard: "money moved" vs "money recorded". This makes the abstract rule ("the effect may have happened") concrete in
about 30 seconds.

### D5 — Recovery & parking dashboard

**What it teaches:** open reconciliation, `restarts`, parking, `retryTask`, blocked reasons, reports.

UI: a table of tasks with columns `id | kind | state | restarts | blocked`. Buttons: "crash process" (all `running` →
`pending`, +1 restart each), "close gracefully" (no restart count — drum this in), "uninstall definition" (nodes become
`missing_task`), "bump definition version without migrate" (`task_too_old`), "raise restartLimit" (unparks), "retryTask".
A side log streams `onReport` infos with their exact `type` and `reason`, which teaches the taxonomy better than prose.

Optional D6 — **alarm simulator**: a vertical timeline where `onWake(wake)` prints the value; the player must arm the
alarm *before* pressing submit, and sees work strand when they forget. Good companion to D5 and directly mirrors the
Durable Object contract.

---

## 11. Gotchas to surface in the tutorial (with sources)

1. **Returning from a phase without a changed checkpoint faults the task** (rule 6). "It did work but didn't save" is a
   detected bug. `docs/spec.md:1995-2010`.
2. **No sleeps inside a phase.** Put post-wait work in the next phase; put what it needs in the checkpoint.
   `docs/spec.md:2404-2420`.
3. **A same-checkpoint commit is not progress** for restart counting; memos and document writes are not either.
   `docs/spec.md:2196-2202`.
4. **Every running task is counted** when a process dies, not just the culprit. `docs/spec.md:2204-2210`.
5. **`abortTask` returns before settlement**; `waitForTask` observes the receipt. `docs/spec.md:1013-1022`.
6. **`failed` vs `faulted` vs `orphaned` vs `aborted`** — who wrote it and whether cleanup ran. §1.2 here.
7. **A blocked task is not terminal and still blocks idle waits.** Only abort/registry change/retry moves it.
   `docs/spec.md:2216-2232`.
8. **`completing` is live**: idle waits and waiters see it; `abortTask` only marks it. `docs/spec.md:2318-2345`.
9. **Abort handlers cannot wait, sleep, or create owned children.** Use background conversation-owned tasks +
   `runtime.waitForTask()`. `docs/spec.md:2390-2400`, `:5505-5515`.
10. **A finished subagent's conversation stays usable**; new work there is ordinary work reached from above, not part of
    any finish. `docs/spec.md:2155-2165`.
11. **Failure leaves the inbox alone**, so a queued follow-up's `wait()` may never settle until something places or
    withdraws it. `docs/spec.md:5475-5485`.
12. **Display-only writes settle immediately even mid-run**, and can appear before earlier queued items — except behind a
    queued reset. `README.md:520-530`.
13. **A `postTools` boundary with a queued reset behaves as `final`** and ends the run; its inputs settle `unanswered`
    with `reset`. `docs/spec.md:2680-2695`.
14. **A tool that reports usage for an owned conversation double-counts spend.** `docs/spec.md:5545-5550`.
15. **Never await Session/Harness reads inside a commit callback** — they queue on the line the callback holds.
    `docs/spec.md:5515-5525`.
16. **Storage errors are fatal; retry inside your storage, not by calling again.** `docs/spec.md:5282-5320`.
17. **Close is not a crash**: stopped tasks go back to `pending` without a restart count, and no outcome is written.
    `docs/spec.md:2025-2040`.
18. **Non-cooperative code at close**: a handler that ignores its abort signal keeps `close()` and `closed` pending.
    `docs/spec.md:5575-5580`.

---

## 12. Citation index (repo-relative)

Paths are relative to `packages/durable/`.

**README** — `README.md:90-112` concepts glossary + one-input task flow; `:113-137` Persist and Resume (`resume()`,
provider session ID, `requestId` retry, `harness.submission(id)`); `:138-211` Sleeping and Waking Up (reminder task,
`sleepUntil`, timers, fake clock, DO host); `:212-221` Failures and Recovery (crash loops, reports, `afterFailedRun`,
blocked tasks); `:349-364` Tasks a restart abandons; `:502-536` Busy Conversations; `:537-547` Reset and Handoff;
`:634-680` Abort and Subagents; `:681-707` Child Tasks; `:708-723` Task Graph; `:749-756` Usage and Cost; `:812-829`
Errors.

**Spec** — `docs/spec.md:1747-2039` §5.1 definition (`TaskOutcome`, `TaskState`, `TaskOwnership`, `TaskRecord`,
`TaskRuntime`, `TaskDefinition`, `TaskOptions`, `defineTask`, effect-sandwich example, commit narrative, step rules,
open/reconciliation, close); `:2040-2057` §5.2 sandwich + memos; `:2058-2094` §5.3 terminal receipt + lifecycle stamps;
`:2095-2305` §5.4 abort protocol, traversal, cascade, restart/blocked/orphan, handover; `:2306-2403` §5.5 ownership tree,
ordinary owned work, completing rules, waiting, bottom-up abort, `Checkout`; `:2404-2480` §5.6 sleeping/timers/wakeups;
`:2481-2639` §6 submissions/inbox/admission table/`requestId`/`afterFailedRun`/boundaries/stale/reset;
`:3973-3994` §8.1 built-in entries; `:3995-4134` §8.2 `pi.live`; `:4135-4308` §8.3 generation; `:4309-4368` §8.4 tool;
`:4369-4403` §8.5 tool rounds; `:4404-4437` §8.6 usage; `:4989-5082` §9.5 task graph; `:5282-5355` §10.1 failures/reports;
`:5460-5590` §12 API footguns.

**Types & small modules** — `src/tasks.ts:1-8` `defineTask`; `src/types.ts:217-224` `NextTaskState`; `:226-240`
`PhaseHandler`; `:255-330` `TaskRuntime`; `:334-364` `TaskDefinition`; `:365-395` ownership/`JoinPolicy`/`TaskOptions`;
`:476-540` `SubmissionRecord` + settlement; `:555-660` `TaskOutcome`/`TaskState`; `:660-700` `TaskRecord`;
`src/harness/types.ts:64-98` `SubmissionDraft`/`Submission`/`SettledSubmissionRecord`/`SettledTask`; `:583-600` resolved
`Settings`; `:665` `Wake`; `:668-705` `TaskInspection`/`HarnessInspection`; `src/timers.ts:1-79` `nativeTimer`/`Timers`/
`hostTimers`; `src/errors.ts:23-46` `StorageRequestError`/`SessionFailed`/`ConversationBusy`;
`src/harness/agent.ts:56-88` `DEFAULT_RESTART_LIMIT`/`restartLimit()`/`resolveSettings()`;
`src/harness/events.ts:36-105` snapshot+inbox/run event shapes, `:394-415` run/inbox deltas.

**Scheduler** — `src/harness/scheduler.ts:196-230` doc comment (indexes, invariant); `:374-419` `open()`; `:423-431`
`resume()`; `:433-442` `retry()`; `:448-475` `blockedReason()`/`subscribeBlocked()`; `:477-515` `wake()`; `:520-543`
`join()`; `:545-572` `abort()`; `:574-600` `waitForTask()`/`waitForIdle()`; `:602-619` `abortConversation()`;
`:624-706` `#observe`; `:776-830` `#reconcile()`; `:850-882` `#finalize()`; `:1004-1050` `#track()`; `:1160-1200`
`#walkDown()`; `:1224-1250` `#ownedLive()`; `:1256-1290` `#inScope`/`#belowCancelled`/`#cancellingOwner`;
`:1316-1366` `#scheduleWake`/`#armTimer`/`#wakeDue`; `:1366-1420` `#parked`/`#unparkRaised`/`#restartLimit`;
`:1437-1461` `#kick`/`#drain`; `:1471-1556` `#reserve()`; `:1580-1625` `#resolve()`/`#fit()`;
`:1643-1686` `inspect()`; `:1711-1740` `#run()`; `:1809-1857` `#decide()`; `:1858-1885` `#runAbort()`;
`:1886-1925` `#step()`; `:1927-1971` `#terminate()`/`#commitState()`; `:1973-2049` `#validateWait()`/`#waitCycle()`;
`:2050-2082` `#end()`/`#idle()`; `:2085-2325` `#runtime()`; `:2327-2358` `#gated()`; `:2360-2500` helpers
(`withAbortMark`, `cancellationIntent`, `failedOutcome`, `memoOf`, `withState`, `canReserve`, `validateSleep`,
`jsonEqual`).

**Inbox / submissions / graph / harness** — `src/harness/inbox.ts:8-30` `InboxItem`/`InboxState`/`InboxDoc`;
`:51-110` `prepareBoundary`/`applyBoundary`; `:113-148` `appendInput`/`pickInputEntry`/`isDisplayOnly`/
`hasQueuedReset`/`isStale`; `:150-168` `removeInboxItem`/`withdrawQueuedInputs`;
`src/harness/submissions.ts:76-148` `submit`/`get`/`status`/`wait`/`abort`; `:201-283` `admitSubmission()`;
`src/harness/task-graph.ts:20-56` graph types; `:80-141` `TaskGraphView` mount + blocked refresh; `:150-260`
`advance`/`publish`/`nodeOf`/`stateOf`; `src/harness/harness.ts:273-292` `openTasks`/`resume`/`wake`;
`:298-358` `inspect`/`submission`/`abortSubmission`/`abortTask`/`retryTask`/`waitForTask`/`waitForIdle`/`usage`/
`taskGraph`/`watchTaskGraph`; `:421-455` `safeReport`; `:517-548` `Harness.open`.

**Examples** — `test/examples/12-tasks.ts:1-62`; `13-recovery.ts:1-96`; `20-inbox.ts:1-80`; `21-late-join.ts:1-100`;
`22-subagent-foreground.ts:24-74`; `23-subagent-background.ts:45-245`; `24-child-tasks.ts:18-160`.

**Tests worth mining** — `test/harness-sleep.test.ts:65-120` fake timers, sleeping record, `wake()` transitions;
`test/harness-blocked.test.ts:134-410` parking, close-not-a-restart, abort-handler fault, raise limit,
same-checkpoint-not-progress, migration-failure wake; `test/harness-tasks-recovery.test.ts:112-430` crash matrix points,
startedAt/endedAt, blocked tasks, orphaning, handover; `test/harness-failed-run-inbox.test.ts:35-95`
`keep`/`continue`/`withdraw`.
