# pi-durable — Installation, Hosting, Environments, Telemetry, Errors, Testing

Read-only research notes for the tutorial site. No source files were modified.

**Citations** are relative to the pi monorepo root
(`/home/yogibear54/Projects/lotus-creations.com/_PROJECTS/_CODING_AGENTS/pi/pi/`); `spec` =
`packages/durable/docs/spec.md`. Sources: `packages/durable/README.md` (Installation, Quick Start,
Persist and Resume, Sleeping/Waking, Failures and Recovery, Settings, Environment, Reload, Busy
Conversations, Storage, Errors, Examples), `spec` §2.2/§4/§5.4/§5.6/§10/§10.1/§11/§12/§13,
`packages/durable/test-workers/**`, the six named examples, `src/env/*`, `src/images/*`,
`src/storage/{sqlite,jsonl}/*`, `src/testing/*`, `src/harness/{telemetry,types,harness,agent}.ts`,
`src/errors.ts`, `src/timers.ts`, `package.json`, `CHANGELOG.md`, plus
`packages/{telemetry,codemode,ai}/README.md` and `packages/chord/src/sqlite/*`.

---

## 0. Orientation

`pi-durable` is a **library with no server, CLI, or bin entry** (`packages/durable/package.json:1-160`): your
process (or Durable Object) owns the `Storage` handle, `Models`, extension `Registry`, `ExecutionEnv` factory,
and the clock/timer/alarm policy. Everything hosting-related is host code you write, and the package states the
guarantees you must keep — **one process per storage, an alarm always armed while work can run, one clock shared
by every process opening that storage, and a reopen-on-failure loop.** Get those right and durability is real;
get any wrong and it still runs, but silently stops being durable.

---

## 1. Install and setup

### 1.1 Packages and runtime

```bash
npm install @earendil-works/pi-durable @earendil-works/pi-ai @earendil-works/chord
```

(`packages/durable/README.md:40-44`; `README.md:81`.) `pi-durable` also pulls four packages transitively
(`packages/durable/package.json:146-154`): `chord` (documents, `Context`, `TelemetrySpan`, deltas,
SQLite facades), `pi-ai` (models/providers/messages/`validateToolArguments`), `pi-codemode` (code-mode
sandboxes), `pi-telemetry` (`TelemetryContext`, `defineTelemetrySchema`), plus `@silvia-odwyer/photon`
(WASM images, imported only via `/images/*`), `diff` (edit tooling), and `typebox`.

**Node `>=22.19.0`** (`package.json:143-145`; same floor as Pi, `README.md:43`) — the first release whose
built-in `node:sqlite` `DatabaseSync` supports the Node SQLite adapter. **ESM only** (`"type": "module"`,
`sideEffects: false`, `package.json:4,110`); there is no CJS build. **Bundle weight:** the package *root*
loads TypeBox because tool arguments validate through pi-ai, costing ≈23 MB peak RSS unbundled and ≈4 MB
tree-shaken (`README.md:810`) — decisive on a 128 MB Durable Object, so import subpaths rather than the
root there.

### 1.2 Exports map (`package.json:5-107`)

| Specifier | Gives you |
|---|---|
| `` (root) | `Harness`, `createRegistry`, entry classes, `defineDoc`/`defineTask`/`defineTool`/`defineExtension`, `hook`, `section`, `MemoryStorage`, `DURABLE_TELEMETRY_SCHEMA`, error classes, `watchEvents` |
| `/env`, `/env/node` | `ExecutionEnv`, `FileSystem`, `Shell`, `FileError`, `ExecutionError`, `Result`/`ok`/`err`/`getOrThrow`, `StreamDecoder` (portable); `NodeExecutionEnv` |
| `/storage/*` | `MemoryStorage`; `SqliteStorage` + migration helpers + `openNodeSqliteStorage` + `openDurableObjectSqliteStorage`; `JsonlStorage` + errors + `openNodeJsonlStorage(dir, context, opts)` |
| `/tools`, `/tool-search`, `/codemode` | `read`/`write`/`edit`/`bash`, `CodingTools`, `createCodingTools({ images })`; BM25 `tool_search`; `createCodemodeExtension({ sandbox })` |
| `/images`, `/images/node`, `/images/cloudflare` | `createPhotonImages(wasm)`, `createNodePhotonImages()`, `createCloudflarePhotonImages()` |
| `/testing`, `/package.json` | `registerStorageConformance`, `registerEnvConformance`, benchmark seeders; version introspection |

Two deliberate asymmetries: **`MemoryStorage` is on the root but SQLite/JSONL are not** (bundlers never
drag `node:sqlite` into a Worker), and **the Cloudflare SQLite adapter is its own subpath** (the portable
core still runs on Bun and in workerd).

### 1.3 Minimal bootstrap

```ts
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { AssistantEntry, createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";

const context = BACKGROUND_CONTEXT;            // never cancels; NOOP telemetry span
const models = createModels();
models.setProvider(openaiProvider());           // reads OPENAI_API_KEY

const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, context);
const root = await harness.root(context, { agent: { model: { provider: "openai", modelId: "gpt-6-sol" } } });

const submission = await root.submit({ type: "input", content: "What is the capital of France?" }, context);
const settled = await submission.wait(context);
if (settled.status === "done" && settled.type === "input") {
  const answer = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
  console.log(answer?.model?.[0]);
}
await harness.close(context);
```

(`README.md:46-88`.) Five host facts: (1) `Harness.open(storage, options, context)` takes exactly three
arguments (`src/harness/harness.ts:523-547`); (2) `createRegistry()` is mandatory and must contain every
built-in task, else open throws `Registry lacks built-in tasks …; create it with createRegistry()`
(`harness.ts:531-536`); (3) `models` and `settings` accept a value **or a getter**, resolved at each use,
so credentials/user settings swap without reopening (`src/harness/types.ts:608-620`, `spec:886-900`);
(4) `root()` lazily creates the ownerless root conversation (`ConversationId = 1`) in one commit and
returns the same root on reopen (`spec:722-737`); (5) every async call takes a Chord `Context`, and
`BACKGROUND_CONTEXT` never cancels (`README.md:73-80`).

Anthropic variant: `models.setProvider(anthropicProvider())` (reads `ANTHROPIC_API_KEY` **or**
`ANTHROPIC_OAUTH_TOKEN`), model `{ provider: "anthropic", modelId: "claude-sonnet-4-5" }`. Other env
vars: OpenAI `OPENAI_API_KEY`, Google `GEMINI_API_KEY`, Azure `AZURE_OPENAI_API_KEY` +
`AZURE_OPENAI_BASE_URL` (`packages/ai/README.md:455-470`).

### 1.4 Model-ID cautions (the #1 quick-start failure)

Examples use `{ provider: "openai", modelId: "gpt-6-sol" }` (`README.md:60`, `test/examples/16-real-model.ts:38`,
`19-json.ts:55`), but **model IDs are catalog data, not API constants**, refreshed per release
(`README.md:126-127`); publish the lookup too, since `models.getModel("openai", "…")` returns `undefined`
for unknown IDs (`packages/ai/README.md:294-323`). A conversation whose agent has no model fails
generation **durably** with `no_model` — a stored failure surfaced later, not a thrown submit
(`spec:730-733`) — and a provided model is the only path to a provider: pi-durable "never talks to a
provider any other way" (`README.md:76-80`, restated `test/examples/16-real-model.ts:18-22`). For offline
tutorials use the faux provider (`fauxProvider()`, `setResponses`, `fauxAssistantMessage`/`fauxToolCall`/
`fauxText`, model `{ provider: "faux", modelId: "faux-1" }` — `19-json.ts:53-66`, `26-coding-agent.ts:56-62`);
examples skip when the key is absent (`16-real-model.ts:26-28`). Each conversation persists a UUIDv7
`sessionId` in `pi.provider`, forwarded to pi-ai for prompt-cache and session affinity, surviving
reopen/retry/reset/compaction/model change, with fresh identity for forks and children and one retrofitted
to legacy conversations before their first request (`README.md:126-131`).

---

## 2. Storage setup

### 2.1 Matrix (`README.md:757-766`, `spec:5379-5458`)

| Backend | Import | Persistence | Runs on | Key tradeoff |
|---|---|---|---|---|
| Memory | `MemoryStorage` | none | anywhere | Reference semantics; copies every read/write |
| SQLite (Node) | `/storage/sqlite/node` | one file | Node/Bun + SQLite facade | WAL + `synchronous=NORMAL`: crash-safe, newest commit may die on power loss |
| SQLite (CF) | `/storage/sqlite/cloudflare` | DO SQLite | SQLite-backed DO | A commit is the object's storage transaction |
| JSONL | `/storage/jsonl/node` | directory of append-only files | Node, or any `FileSystem` | Whole history also in memory; `fsync` opt-in |

### 2.2 Node SQLite

`openNodeSqliteStorage(path, options)` (`src/storage/sqlite/node.ts:13-22`) opens `node:sqlite` and
immediately runs `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA wal_autocheckpoint =
1000` (pages; `0` disables), with `busyTimeoutMs` default **5000 ms** (vs SQLite's 0)
(`packages/chord/src/sqlite/node.ts:5-16,183-191`). Parent directories are created except for `":memory:"`
(`:186`), and close runs `PRAGMA wal_checkpoint(TRUNCATE)` before closing (`:160-169`). Consequences:
**crash-consistent, not power-loss-consistent** — `synchronous=NORMAL` + WAL survives a process crash while
the newest transaction can vanish if the OS/host dies (`README.md:763`), unlike JSONL `fsync: true`;
`busyTimeoutMs` only softens contention because "One process owns a storage at a time; there is no
cross-process locking" (`README.md:786`); serialisation is in-process only, via a `SerialOperationQueue`
(`chord/src/sqlite/node.ts:22-60`), so two *processes* are not serialised; and `-wal`/`-shm` sit next to the
DB until autocheckpoint or close, so backups must include them (§7.4).

```ts
const storage = await openNodeSqliteStorage("./data/session.sqlite", {
  busyTimeoutMs: 10_000,          // default 5_000
  walAutoCheckpointPages: 2_000,  // default 1_000; 0 disables
  prefix: "pi_",                  // optional namespacing, §2.4
});
```

(`node.ts:7-22`; `SqliteStorageOptions` at `src/storage/sqlite/storage.ts:49-57`.)

### 2.3 JSONL

`openNodeJsonlStorage(directory, context, options)` — note the `Context`
(`src/storage/jsonl/node.ts:6-14`). Layout (`spec:5408-5458`): `main.jsonl` (table writes, document
records, one marker per commit), `doc-<id>.jsonl` (one document incarnation), `task-<id>.jsonl` (live task
replacements). Every commit, with no fast path: append complete prepared records to every affected
sidecar, append one complete main marker listing them, and publish in memory only after that marker write
succeeds.

`fsync: false` (the default) gives ordinary process-crash consistency only — not power/host/kernel
failure. `fsync: true` flushes each affected sidecar *then* appends the marker, and also flushes
`main.jsonl` once before destructive reclamation so the authorizing marker cannot vanish; ordinary
publication still does not flush `main.jsonl`, so an acknowledged tail commit may vanish while a surviving
marker never overtakes its sidecar data (`spec:5425-5440`). Recovery drops torn final lines, ignores and
removes unconfirmed sidecar tails, and applies only confirmed records; missing required confirmed data is
corruption and **opening fails**, while any uncertain append failure **poisons** the open backend
(`JsonlStoragePoisonedError`, `src/storage/jsonl/storage.ts:82-94`, `spec:5442-5449`). `main.jsonl` is
**never compacted** (`spec:5458`).

Decisive caveat: JSONL "keeps the whole history in memory too, so memory grows with it; use SQLite for
long-running agents" (`README.md:763`) — it layers a journal over an internal `MemoryStorage`
(`jsonl/storage.ts:242-258`).

### 2.4 Memory, DO SQLite, prefixes, atomicity

`MemoryStorage` is the **reference semantics** — it copies retained write values and every read result,
deliberately simulating the ownership boundary SQLite/JSONL get from encoding, "not defensive validation"
(`spec:5381-5387`) — for examples, tests, and ephemeral tools, never as a cache in front of a durable backend.
`openDurableObjectSqliteStorage(ctx.storage, options)` wraps `ctx.storage` in `DurableObjectSqliteDatabase`
and opens `SqliteStorage` (`src/storage/sqlite/cloudflare.ts:1-18`). It is typed *structurally* against
`{ sql: { exec }, transaction(fn) }` so no Workers type dependency is needed
(`chord/src/sqlite/cloudflare.ts:1-19`); **one `ctx.storage` object maps to one shared operation queue**
via a module-level `WeakMap` (`:57-66`), so several Pi storages on one object serialise together. To share
the database with host tables, construct the adapter yourself and route *all* host queries through it —
direct `ctx.storage.sql` calls bypass the queue and can be rolled back inside a Pi transaction
(`README.md:780-790`). DO SQL binds numbers as doubles, so the adapter rejects `bigint` outside
safe-integer range rather than lose precision (`chord/src/sqlite/cloudflare.ts:68-75`).

`{ prefix: "pi_" }` works on `SqliteStorage.open`, `openNodeSqliteStorage`, and
`openDurableObjectSqliteStorage` (`README.md:768-778`); storage renders prefixed names into its SQL, so
adapters need no support. It must be a valid SQLite identifier, cannot start with `sqlite_`, and a host may
reserve more (e.g. `_cf_` on Durable Objects) (`src/storage/sqlite/schema.ts:52-63`, `validateSqliteSchemaPrefix`).
**Changing the prefix does not migrate data** — you get an empty schema — but the prefix participates in
migrations (`createSqliteMigrations(schema)`), so prefixed v1 DBs migrate correctly.

One SQL transaction is one Session commit (`spec:5395-5399`); storage enforces atomicity, global ID
ownership, immutable conversation/entry creation, document consistency, and detached values, while the
Session serialises commits (`spec:5170-5176`). `mintId()` must allocate above every ID ever minted *or
stored*, across reopen, because scans order by ID as creation order (`spec:5148-5154`), and backends add
**no** second caller-facing mutex (`spec:5218-5223`). `ReadAfterWrite` is a hard table rule: read every
required row before the first table write, though document access and read-your-writes survive writes
(`src/errors.ts:16-22`, `spec:1712-1722`).

### 2.5 Schema and migration v2

Identifiers live in an immutable history (`src/storage/sqlite/schema.ts:8-50`) so historical migrations
always render their original object names. Tables: `durable_schema`, `durable_metadata`, `record_ids`,
`conversations`, `entries`, `tasks`, `submissions`, `documents`, `document_revisions`; 16 indexes.
`durable_metadata` seeds `next_id = '2'` and `next_seq = 1`, with **`next_id` as TEXT** because
`node:sqlite` rejects INTEGER results outside the JS safe range (`migrations.ts:10-20`). The tasks table
carries `CHECK (status IN (…))`, so adding `sleeping` required a **rebuild**: create `tasks_v2`,
`INSERT … SELECT`, drop, rename, recreate the five task indexes (`migrations.ts:88-118`);
`CURRENT_SQLITE_SCHEMA_VERSION = 2` (`:132`). Opening applies pending migrations in one transaction
(`spec:5399-5403`), a DB migrated by a newer version is **refused by an older one**, and rollback past this
release is impossible — 1.3.0 or earlier never resumes a `sleeping` task it finds, leaving the run's
conversation busy (`CHANGELOG.md:10-13`).

Proof the migration is non-destructive (`test-workers/storage.test.ts:18-49`): build a v1 DB via
`applySqliteMigrationsForSchema(db, schema, createSqliteMigrations(schema).slice(0, 1))`, insert a
`waiting` task, assert `sleeping` is rejected, reopen through
`openDurableObjectSqliteStorage(..., { prefix: "legacy_" })`, then assert version `2`, the old row survives,
`sleeping` now inserts, and the index set is exactly the five `tasksBy*` indexes.

### 2.6 Choosing a backend

```
Worker / Durable Object?         -> /storage/sqlite/cloudflare
Long-lived agent, one process?   -> /storage/sqlite/node        (default)
Human-readable journal?          -> /storage/jsonl/node          (fsync: true if it matters)
Tests, examples, ephemeral CLI?  -> MemoryStorage
Shared DB with app tables?       -> SqliteStorage.open(db, { prefix: "pi_" })
```

---

## 3. Cloudflare Durable Objects hosting

The reference host is `packages/durable/test-workers/worker.ts`, written to be copied.

### 3.1 Constructor: five ordered obligations

```ts
export class TestSession extends DurableObject {
  #harness!: Harness;
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      // 1. fallback alarm BEFORE anything can throw
      const fallback = Date.now() + HEARTBEAT_MS;                    // HEARTBEAT_MS = 60_000
      const current = await ctx.storage.getAlarm();
      if (current === null || current > fallback) await ctx.storage.setAlarm(fallback);

      // 2. models + registry (every extension installed before open)
      // 3. open with onWake wired to the alarm
      this.#harness = await Harness.open(
        await openDurableObjectSqliteStorage(ctx.storage),
        { models, registry, now: () => this.now(), onWake: (wake) => {
            this.wakes.push(wake);
            void this.arm(wake).catch(() => ctx.abort("Alarm write failed"));
        } },
        context,
      );
      await this.arm(this.#harness.wake());   // 4. arm before resume() runs anything
      this.#harness.resume();                 // 5. work a lost instance left, and due sleeps
    });
  }
}
```

(`test-workers/worker.ts:58-109`; README version with class `Session` at `README.md:160-207`.) Step 1 exists
because opening can fail during reconciliation and a DO whose start throws is restarted by the platform — but
only if an alarm exists, so arm before `Harness.open` unless one is already set (`spec:2474-2479`,
`README.md:163-166`); step 2's `blockConcurrencyWhile` holds the input gate so no request ever sees a half-built
Harness; step 3 is the hibernation story, since with `onWake` set the Harness arms **no timer** for sleeps and
reports `wake()` after open and whenever the value changes (`src/harness/types.ts:643-658`, `spec:2465-2470`);
step 4 exists because `resume()` can make work runnable immediately; and step 5's `resume()` enables scheduling
idempotently and throws after close (`src/harness/types.ts:772-780`, `spec:730-741`).

### 3.2 `alarm()`, `arm()`, and arming before work

```ts
override async alarm(): Promise<void> {
  await this.arm({ ...this.#harness.wake(), active: true });  // re-arm FIRST
  this.#harness.resume();                                     // due sleeps + orphaned work
}

async arm(wake: Wake): Promise<void> {
  const heartbeat = wake.active ? Date.now() + HEARTBEAT_MS : undefined;
  const sleep = wake.at === undefined ? undefined : wake.at - this.#offset;  // offset = test clock
  const at = heartbeat === undefined || sleep === undefined ? (heartbeat ?? sleep) : Math.min(heartbeat, sleep);
  if (at === undefined) await this.#state.storage.deleteAlarm();
  else await this.#state.storage.setAlarm(at);
}
```

(`test-workers/worker.ts:130-142`; without the fake clock, `sleep = wake.at`, `README.md:196-206`.) A DO
has exactly one alarm, so `alarm()` must re-arm before working (crashing after clearing it strands work
permanently), and `resume()` is all the alarm needs. In `arm()`: `active` arms a **recovery heartbeat**
(`now + 60 s`) — a liveness net so work cut off by eviction/reset restarts even if `onWake` never fires
again; `at` arms the earliest sleep deadline; both use `min`; neither **deletes** the alarm so the object
may hibernate indefinitely. A failed alarm write resets the object, which arms again on next start — hence
`ctx.abort("Alarm write failed")`: crashing on purpose is the correct recovery. Because `onWake` runs *after* the
commit that changed `wake()`, arm first for `submit`, `compact`, `abortTask`, `Conversation.abort`, and registry
changes (`README.md:190-193`, `spec:2470-2474`):

```ts
async submit(text: string, requestId: string): Promise<void> {
  await this.arm({ ...this.#harness.wake(), active: true });   // arm FIRST
  await (await this.root()).submit({ type: "input", content: text, requestId }, context);
}
```

(`worker.ts:148-153`.) The rule in one line: **an early alarm is harmless; a missing one strands work.**

### 3.3 `wake()` semantics

`type Wake = { active: boolean; at?: number }` (`src/harness/types.ts:659-665`). `active` is true when some
task can run now or is running: a non-blocked pending task, a running invocation, a waiting task whose `on`
settled, a due sleep, an abort-marked task whose owned work drained — and while a reconcile pass (such as
open's recovery) is scheduled or underway. `at` is the earliest sleep not yet due. Blocked tasks,
`completing` tasks, and waits on live tasks do **not** count; the work they wait for does
(`spec:2455-2465`). `wake()` also answers while scheduling is paused, so a diagnostics panel can read it
without starting anything.

### 3.4 Hibernation and the default `setTimer`

`nativeTimer` is the default `HarnessOptions.setTimer` (`src/timers.ts:10-38`) and returns `undefined` for
background timers when `navigator.userAgent === "Cloudflare-Workers"`, because a pending timer keeps a DO
from hibernating or being evicted **even an unreferenced one** — `nodejs_compat` gives timers an `unref()`
that changes nothing (`src/timers.ts:5-9`). Background timers only free memory (document eviction, retained
contexts), so declining them costs memory, not correctness: memory is freed at later commits
(`README.md:210`, `spec:2439-2444`). The regression test is blunt on purpose
(`test-workers/wake.test.ts:95-114`):

```ts
expect(nativeTimer(() => {}, 10, { background: true })).toBeUndefined();
const evicted = await Promise.race([
  evictDurableObject(stub).then(() => "evicted"),
  new Promise((r) => setTimeout(() => r("still running"), 2_000)),
]);
expect(evicted).toBe("evicted");
```

Foreground timers must fire; one the host throws on or declines falls back to `setTimeout` and reports once
(`src/timers.ts:51-79`).

### 3.5 Memory constraints

DO isolates cap at **128 MB**, and code-mode VMs default to 32 MiB each, sharing that cap
(`packages/codemode/README.md:219-220`). `toBase64` was rewritten to build an 8 KiB binary string because
the old path needed ~140 MB of heap for a 3 MiB image — over the limit (`CHANGELOG.md:70-73`). **Images are
the biggest trap:** Photon decodes RGBA into WASM memory that never shrinks; the Node adapter mitigates with
a worker thread that exits after 30 s idle (`src/images/node.ts:27-32`), while `/images/cloudflare` and
`createPhotonImages()` run on the calling thread (`src/images/cloudflare.ts:1-12`) — so "leave the processor
out on memory-constrained hosts such as Cloudflare Workers unless images stay small" (`README.md:256`).
TypeBox-on-root (≈23 MB, §1.1) is a real slice of 128 MB, so prefer subpath imports, and in code mode keep the
interrupt budget below the Worker `cpu_ms` (default 30 s) because hitting the CPU limit **resets the object**
rather than failing one script (`packages/codemode/README.md:216-218`).

### 3.6 Code mode: `RemoteCodemodeSandbox`

Measured on Cloudflare (Oct 2026), a script computing 10 s delayed every other request to the *same* DO by
the full 10 s, whether the VM ran in the session's object or a Dynamic Worker it loaded; in a DO of a
**separately deployed Worker** the delay was ~50 ms (`packages/codemode/README.md:143-148`). So tools and
call records stay in the session, only the VM goes to the sandbox Worker, and each tool call returns over
Workers RPC. The sandbox Worker is one file with no routes and no state:

```ts
export { CodemodeSandboxDurableObject as CodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
export default { fetch: () => new Response("Not found", { status: 404 }) };
```

plus `"migrations": [{ "tag": "v1", "new_sqlite_classes": ["CodemodeSandbox"] }]` and
`"limits": { "cpu_ms": 60000 }` (`:155-172`). The agent binding must use `script_name` — binding a class from
the agent's own Worker reintroduces the blocking:

Bind it in the agent Worker with `{ "name": "CODEMODE_SANDBOX", "class_name": "CodemodeSandbox",
"script_name": "pi-codemode-sandbox" }` — `script_name` is what buys the isolation, since binding a class
exported from the agent's own Worker reintroduces the blocking.

```ts
import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable";   // NOT /cloudflare
const sandbox = new RemoteCodemodeSandbox({
  tools, timeoutMs: 60_000,
  remote: () => env.CODEMODE_SANDBOX.getByName(sessionId),   // or crypto.randomUUID() per execution
});
```

(`:191-214`; `remote` is called once per execution.) Dev with
`wrangler dev -c agent/wrangler.jsonc -c sandbox/wrangler.jsonc`. Billing: one DO request per execution,
charged on wall clock including tool waits, and an aborted remote VM keeps computing until its next tool
call or interrupt budget (`:222-227`). Durable's injection point is `sandbox: CodemodeSandboxBase`
(`src/codemode/codemode.ts:216-217`).

### 3.7 `test-workers/` layout and how it runs

Files: `wrangler.jsonc` (main/binding/migration), `vitest.config.ts` (workerd runner + src aliases),
`cloudflare.d.ts` (structural Workers types), `worker.ts` (reference host + `Reminder` task + storage-scripted faux
model), `wake.test.ts` (3 tests), `storage.test.ts` (conformance + migration).

`wrangler.jsonc:1-14` sets `main`, `compatibility_date: "2026-10-01"`,
`compatibility_flags: ["nodejs_compat"]`, the `SESSIONS → TestSession` binding, and
`"migrations": [{ "tag": "v1", "new_sqlite_classes": ["TestSession"] }]` — that last flag is what makes
`ctx.storage.sql` and `openDurableObjectSqliteStorage` possible at all. **Run** with
`npm run test:workers` (`package.json:117`); the package's full `test` is
`vitest --run && PI_DURABLE_DOCUMENT_RETENTION_MS=0 vitest --run && npm run test:workers`
(`package.json:116`) — the whole Node suite **twice**, the second with document retention forced to 0 so
unattached documents evict immediately (`test/setup-document-retention.ts:1-11`), then workerd; the Node
config excludes `test-workers/**` (`vitest.config.ts:6-13`).

The alias block is how you test a *source* tree inside workerd without publishing
(`test-workers/vitest.config.ts:5-28`): `resolve.conditions: ["source"]` plus mappings for the root,
`/testing`, and `/storage/sqlite/cloudflare` to `../src/*`, with `ssr.resolve.conditions: ["source"]`.
`cloudflare.d.ts` exists because full `@cloudflare/workers-types` conflict with the repo's Node program; it
declares only `getAlarm`/`setAlarm`/`deleteAlarm`, the synchronous `kv` store, `blockConcurrencyWhile`,
`abort`, and the `cloudflare:test` helpers `runInDurableObject`, `runDurableObjectAlarm`,
`evictDurableObject` (`cloudflare.d.ts:1-46`) — it doubles as a compact spec of what a host may rely on.

| Wake test | Mechanism | Property proven |
|---|---|---|
| sleeps through eviction (`wake.test.ts:20-59`) | `remind(now+600_000)`; assert `wake() == {active:false, at}` and `getAlarm() == at`; evict; new instance reads the sleep from storage; `advance(sleep)`; `runDurableObjectAlarm`; `waitForTask` completes with `result >= at`; alarm ends `null` | A stored sleep survives eviction, resumes **once** from the alarm, then disarms |
| recovers a mid-stream cut-off turn (`:61-93`) | script `["hang","recovered"]`; submit; await the hanging request; assert `wake().active` and an alarm exists *because submit armed before the commit*; evict; run alarm; re-`submit` with the **same `requestId`**; answer `"recovered"` | Heartbeat + `requestId` idempotence = exactly-once admission |
| evicts an idle object (`:95-114`) | background `nativeTimer` is `undefined`; eviction wins a 2 s race | Background timers must not pin a DO |

The storage test reuses the **same conformance suite** the Node backends run, inside a DO with a per-suite
prefix (`storage.test.ts:11-17`):

```ts
registerStorageConformance({ describe, expect, it }, "SqliteStorage on DO SQLite in workerd", (use) =>
  runInDurableObject(fresh(), async (_instance, state) => {
    await use(await openDurableObjectSqliteStorage(state.storage, { prefix: `conformance${suite++}_` }));
  }),
);
```

The prefix is not cosmetic — it lets a *test* open its own tables beside the object's already-open Harness
tables in one DO. The worker also keeps its faux-model script **and** fake clock offset in `ctx.storage.kv`
(`worker.ts:30-56,111-128`), so a new instance continues the script across evictions: a transferable trick —
put the test seam in the platform's own storage.

### 3.8 Cloudflare checklist

- [ ] `new_sqlite_classes` migration for the Harness class; `nodejs_compat`; recent `compatibility_date`.
- [ ] Constructor order: fallback alarm → models/registry → `Harness.open({ onWake })` →
      `await arm(wake())` → `resume()`, all inside `blockConcurrencyWhile`.
- [ ] `alarm()` re-arms `{ active: true }` first, then `resume()`.
- [ ] `arm()` before every start-work call; delete the alarm when neither `active` nor `at` is set.
- [ ] Failed alarm write → `ctx.abort("Alarm write failed")`.
- [ ] One clock per storage (`now`), not per instance (`spec:2439-2442`); a per-instance clock shift is a
      *test* device only.
- [ ] Extensions installed **before** `Harness.open` so recovered tasks resume immediately
      (`spec:727-730`); never store a `TelemetryContext`/`TelemetrySpan`/adapter
      (`packages/telemetry/README.md:515-519`).
- [ ] No Photon in the bundle unless images are small; no TypeBox root import where avoidable.
- [ ] Code mode via `RemoteCodemodeSandbox` + separate sandbox Worker bound with `script_name`.
- [ ] `npm run test:workers` (including the eviction test) in CI.
- [ ] Alarm cost understood: a heartbeat while `active` wakes the object at least once a minute during runs.

---

## 4. `ExecutionEnv`

### 4.1 Contract

`ExecutionEnv extends FileSystem, Shell` (`src/env/index.ts:374`), and everything is fallible **by return
value**, not by throw: `type Result<T, E> = { ok: true; value: T } | { ok: false; error: E }` with `ok`,
`err`, `getOrThrow`, `getOrUndefined` (`:3-27`).

`FileSystem` (`:209-355`) covers **identity** (`readonly id: string` — "equal ids see the same files at the
same paths, whatever their `cwd`. Every local Node environment shares one id; each container or remote host
has its own"; mutable `cwd`), **paths** (`absolutePath`, `joinPath`, `canonicalPath`, `exists`),
**whole-file** (`readTextFile`, `readBinaryFile`, `writeFile`, `appendFile`, `truncateFile`, `flushFile`,
`renameFile`, `fileInfo`), **streaming** (`openTextLineReader`, `readTextLines`, `openBinaryReader` with
`info`/`read`/`scanLines`/`close`, `openDirReader` with `next`/`close`), **listing** (`listDir`, optional
`listFiles`), **mutation** (`createDir`, `remove`, `createTempDir`, `createTempFile`), **watching**
(`watch(targets, onChange, ctx)` → `FileWatcher` with `mode: "native" | "polling"`), and `cleanup(ctx)`.
Errors (`:35-80`): `FileError.code` ∈ `aborted | not_found | permission_denied | not_directory |
is_directory | invalid | not_supported | unknown`; `ExecutionError.code` ∈ `aborted | timeout |
shell_unavailable | spawn_error | callback_error | unknown` plus optional `spillPath`.

`Shell` (`:359-372`) is one method, `exec(string | readonly string[], options, ctx)`. A string runs through
the environment's shell; **an argv array runs the program directly with no shell**, "so they reach the
program unparsed", and aborting the context or a timeout kills only this command's processes.
`ShellExecOptions` carries `cwd`, `env`, `inheritEnv`, `timeout`, `onOutput(text, ctx, { stream })`, `spill`,
and `window` (a tail-only `ShellOutputWindow` for slow links that may report `skipped` byte/newline counts)
(`:300-357`). `cleanup()` belongs to the environment's owner, never one request.

### 4.2 `NodeExecutionEnv`

`new NodeExecutionEnv({ cwd, shellPath?, shellEnv?, watch? })` with `watch: { mode: "native" | "polling",
pollIntervalMs?, maxDirectories? }` (`src/env/node.ts:612-620`). `readonly id = "node:local"` — **every**
local environment shares it, which is what makes `edit`/`write` serialise per file across differently
constructed objects (`:613-615`). `watch` uses `NodeFileWatcher`, enforcing `maxDirectories` and reporting
`{ error }` when a watched tree outgrows it (`test/env-node-conformance.test.ts:58-80`). It does **not**
implement `listFiles` (`README.md:449-451`). Binary reads chunk at 1 MiB internally (`:46-47`); shell output
spills past a 1 MB high-water mark (`SPILL_HIGH_WATER_MARK`, `:43`); a missing `cwd` returns `spawn_error`
"Working directory does not exist: … Cannot execute bash commands." rather than throwing (`:686-703`). The
Node env, file watcher, and image worker keep **their own** timers, outside `HarnessOptions.setTimer`
(`src/harness/types.ts:634-639`).

### 4.3 `cwd` per conversation

`HarnessOptions.env` is a **builder called at each use**, never on the Session line, and may be async
(`src/harness/types.ts:619-620`, `spec:918-925`):

```ts
env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? process.cwd() })
```

(`README.md:425-436`; `test/examples/26-coding-agent.ts:50-52`.) It is called for **each tool execution** of
the built-in tool task (passed as `api.env`; a rerun after recovery rebuilds it with the conversation's
*current* `cwd`, which may differ from the first attempt — `spec:5580-5582`), for **generation `prepare`**
once, for section renderers (`input.env`; a throw is *reported* and sections render with `env: undefined`, so
one broken environment does not fail generation), and for **`runtime.env(ctx)`** in custom tasks (rejects
with the throw) (`spec:920-930`). A throw from `env` becomes the call's ordinary error result; without `env`,
or when it returns `undefined`, built-in tools fail with an error result (`README.md:438-440`).
Sandbox-per-conversation (`test/examples/29-sandbox-per-conversation.ts`):

```ts
const Sandbox = defineDoc<{ path?: string }>({
  kind: "app.sandbox", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({}), checkpointWhen: () => false,
});

env: async ({ conversationId, read }, ctx) => {
  const sandbox = await read.snapshot(Sandbox, conversationId, ctx);   // committed reads only
  return sandbox?.path === undefined ? undefined : new NodeExecutionEnv({ cwd: sandbox.path });
}
```

assigned inside the creating commit (`init: async (tx, id) => { (await tx.doc(Sandbox, id)).path = path; }`,
`:20-33,42-70`). Because `read` is a committed-read view the environment is a pure function of committed
state, so a recovery rerun resolves the same sandbox; `fork: "initial"` means a fork gets no sandbox until
the app assigns one — a product decision, not an optimisation (`spec:5544-5546`); the `undefined` branch is
the feature ("tools fail cleanly"); and caching expensive environments is the host's job
(`spec:931-934`).

### 4.4 Custom environments, `listFiles`, conformance

`edit` and `write` serialise one file **by the environment's `id` and path** (`README.md:440-443`), so use one
`id` per container/filesystem namespace (not per conversation), share it among conversations in one
container, and keep it stable across restarts; the queue is in-process, with no cross-process protection.

`ListFilesOptions` (`src/env/index.ts:167-198`): `hidden` (default true; `.git` never listed), `gitignore`
(default true — inside a work tree honours the directory's, subdirectories', and parents' `.gitignore`,
`.git/info/exclude`, and the global excludes file; unlike `git ls-files` it also skips tracked files matching
a rule), `exclude` (names plus subtrees), `maxEntries` (default 50 000), `maxBytes` (default 4 MiB, cap
15.9 MiB), `timeoutMs` (default 10 000); the result is a depth-first `FileListing`, parents before entries,
siblings in byte order, with `truncated` when a bound stopped it (`:201-207`). Callers fall back to their own
walk when the method is missing or fails with `not_supported` (`README.md:449-458`); `NodeExecutionEnv`
lacks it while pi-env's `RemoteExecutionEnv` and `LocalExecutionEnv` have it.

```ts
import { registerEnvConformance } from "@earendil-works/pi-durable/testing";

registerEnvConformance({ describe, expect, it }, "MyContainerEnv",
  async (use) => { const env = await makeEnv(); try { await use(env); } finally { await env.cleanup(ctx); } },
  { shell: ["sh", "-c"], symlinks: true, listFiles: true });   // options optional, defaults shown
```

(`test/env-node-conformance.test.ts:33-56`; types at `src/testing/types.ts:1-46`.) The suite is
runner-independent: `createEnvConformance()` returns cases and `registerEnvConformance()` adapts them to
Vitest/Jest (`src/testing/runner.ts:29-44`); the provider contract is "a fresh, empty, writable directory"
(`types.ts:29-31`), and watch-latency cases carry their own timeout, forwarded as the third `it()` argument
(`:42-45`, `runner.ts:41`). Node is registered **twice** — native and polling watches — a good
capability-matrix demo (`env-node-conformance.test.ts:33,47`).

### 4.5 Images

| Import | Thread | WASM source | Use |
|---|---|---|---|
| `/images/node` | worker thread (default), or in-process via `worker: false` | `readFile` of the installed Photon package | Node/Bun servers |
| `/images/cloudflare` | calling thread | Wrangler `CompiledWasm` import | Workers/DOs, small images |
| `/images` | calling thread | you pass `SyncInitInput` | browsers, single-file binaries |

`prepare` (`src/images/index.ts:32-93`) reads EXIF orientation, then decodes **even if returning as-is** ("a
damaged file is an error, not an image the provider rejects"); if MIME is inline-safe, orientation is 1,
dimensions fit, and base64 fits, it returns the original bytes; otherwise it rotates upright (5–8 are
transposed pixel by pixel because "Photon's own `rotate` drops pixels at right angles", `:123-140`), scales to
`maxWidth`/`maxHeight`, tries PNG then JPEG at qualities `[80, 70, 55, 40]` (JPEG-first for JPEG sources),
shrinks 3/4 at a time to 1×1, returns `undefined` if nothing fits, and reports `{ convertedFrom, resized: {
from, to } }`. Limits come from the model: `inputLimits.images.resize`, default 2000×2000 and 4.5 MB of
base64 (`README.md:249-254`); with no processor at all, `read` sends PNG/JPEG/GIF/WebP as-is when the header
says they fit and refuses the rest (`:251-254`).

The Node worker (`src/images/node.ts:11-135`) is one worker, `unref()`'d while idle and `ref()`'d while a request
is pending; bytes are copied then transferred so the caller keeps its buffer; it exits after `idleMs` (default
30 s) to free Photon's non-shrinking WASM heap; and a worker that cannot start **falls back** to the calling
thread and remembers (under a TS runtime the file is `./node-worker.ts`, built `./node-worker.js`, `:69-73`).
Tradeoffs: on Node use the worker form (a 12 MP photo is ~1.5 s of CPU that would otherwise block every
conversation); on Cloudflare leave it out unless images are small; decoding cost is proportional to pixels and
the memory is never returned while the process/isolate lives.

---

## 5. Telemetry

### 5.1 Wiring

```ts
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
const telemetry = new InMemoryTelemetryContext();
const harness = await Harness.open(storage, { models, registry, telemetry, onReport }, ctx);
```

`HarnessOptions.telemetry?: TelemetryContext` — "Host-owned adapter for content-free admission/phase
telemetry; propagation and metrics are optional" (`src/harness/types.ts:608-610`); omitted → NOOP
(`src/harness/harness.ts:202`). **One adapter configures spans, events, and metrics**: "Applications
configure one adapter, not separate backends for each capability" (`packages/telemetry/README.md:185-190`).
`DURABLE_TELEMETRY_SCHEMA` (root export, `src/index.ts:52`) is built with `defineTelemetrySchema({ version:
1, spans, metrics })` (`src/harness/telemetry.ts:57-139`) and is a typed contract —
`createTypedMetrics()` fails at compile time on wrong instrument kinds, unknown attributes, or missing
required ones (`packages/telemetry/README.md:213-236`); the reports counter is created exactly that way
inside the Harness (`src/harness/harness.ts:420-427`).

### 5.2 Spans — exactly two (`src/harness/telemetry.ts:57-118`)

Both declare `parents: { kind: "any" }`.

**`pi.durable.submit`** — "Public submission admission and its commit": start attributes
`submission.type` ∈ `input`/`write` and `conversation.id` (high cardinality); end attributes
`submission.id` and `result` ∈ `queued`/`placed`/`done` ("stale writes report done"); status `ok` by default,
error on admission failure; events `entry`, `submission`, `report`. Each **input starts a new root trace**
linked to its caller's current span, while a **write is a child** of its caller; a duplicate `requestId`
preserves the original submission *and* carrier, so a retry does not fork a trace; and **internal
admissions** (compaction writes) emit events on their phase span with **no** submit span (`README.md:82-86`).

**`pi.durable.phase`** — "One task phase invocation, including its decision commit, never a wait or
restart": start attributes `task.id`, `task.name`, `phase`, `kind` ∈ `run`/`abort`, `attempt?`, `resumed`;
end attributes `outcome` (`next=<phase>`, `waiting`, `sleeping`, `done`, `faulted`, `aborted`) plus
`tool.name`/`tool.call_id` for tool phases; status error categories `task_faulted`/`task_failed`/
`task_orphaned` with a diagnostic capped at **500 chars**, while `aborted` stays `ok`; events `entry`,
`submission`, `report`, `checkpoint`, `replay` (`README.md:83-87`). `resumed: true` marks the **first
invocation of a task loaded in this process** — the best single signal for "did the recovery path run?".
Nested tasks and background compactions inherit the creating phase, model requests receive that phase
context (pi-ai takes a parent span via request `telemetry`, `packages/telemetry/README.md:501-503`), and
hooks add no spans.

### 5.3 Events and metrics

| Event (`src/harness/telemetry.ts:1-56,99-115`) | When | Attributes |
|---|---|---|
| `pi.durable.entry` | A transcript entry committed | `entry.id`, `entry.kind` |
| `pi.durable.submission` | A submission settled | `submission.id`, `status` ∈ `done`/`unanswered`, `answer.entry_id?` |
| `pi.durable.report` | Every `onReport` report | `type`, `reason?`, `extension?`, `task.id?` |
| `pi.durable.checkpoint` | Committed running phase change mid-invocation | `phase` |
| `pi.durable.replay` | Nested tool call answered from its stored result | `tool.name` |

The report event goes on the **current span**; with no span the NOOP span drops it and **no root report span
is created**. Only fixed fields are recorded (**no error payload**), and `pi.durable.reports` counts *all*
reports by `type`, including those without a span; clock failures report without a phase context
(`README.md:88`).

| Metric (`src/harness/telemetry.ts:119-138`) | Kind | Unit | Attributes |
|---|---|---|---|
| `pi.durable.reports` | counter | — | `type` |
| `pi.durable.phase.duration` | histogram | `ms` | `task`, `phase`, `outcome` |
| `pi.durable.tasks.active` | upDownCounter | — | `task` |

No record IDs in metric attributes, and "Closing the Harness releases its active counts" (`README.md:89`).
There is deliberately **no** submit-latency or token metric: tokens belong to pi-ai's `AI_TELEMETRY_SCHEMA`
and usage/cost lives in the `pi.usage` document.

### 5.4 Propagation

Capabilities live on the context: `context.propagation` (`inject(ctx) → carrier | undefined`,
`extract(carrier) → TelemetryContext`) and `context.metrics`, shared by roots, child spans, and extracted
parents, with carriers being opaque JSON-safe `Record<string,string>`
(`packages/telemetry/README.md:143-156,185-190`). Durable stores carriers in submission and task JSON
**without a storage migration** (`trace?` fields, `src/types.ts:465-473,645-651`); phase spans extract their
task's stored carrier or start at the adapter root when it is absent or unknown. `TaskOptions.trace`
(`src/types.ts:370-375`) inherits the creator's carrier when absent, accepts an explicit carrier override, or
takes `"root"` to start at the adapter root and store nothing. A run started for several queued inputs takes
the **first** input's trace and links to the others through immutable `TaskOptions.links`; a **steer** stays
in the running trace and its submit span links to that run's carrier; and a reopened task's first invocation
has `resumed: true` in the **same** trace, so a days-old trace can gain a new span (`README.md:78-89`).

### 5.5 Privacy rules (quote these)

"Attributes contain IDs and control metadata, never messages, arguments, or results; IDs point to the
transcript" (`README.md:78-80`). Diagnostics may contain caller content — the one leaky channel — capped at
500 chars with no exception name or stack (`README.md:86`). Telemetry is diagnostics, not durable state:
never persist a `TelemetryContext`, `TelemetrySpan`, or backend trace object in
records/messages/snapshots/deferred handles, though a carrier *may* be stored as correlation data
(`packages/telemetry/README.md:515-519`). Attribute values are primitives/arrays, avoiding prompts,
completions, tool args/output, file contents, provider payloads, headers, credentials, and free-form errors
(`:519-523`), and there is no `AsyncLocalStorage` — parents are passed explicitly so the same code runs on
Node, Bun, browsers, and workers (`:525-527`). Implementation note: `safeReport` wraps `onReport` (a throwing
handler is contained) and is the same object that emits the report event and bumps the counter
(`src/harness/harness.ts:420-460`).

---

## 6. Errors

### 6.1 The three rules (`README.md:812-820`, `spec:5284-5300`)

**R1 — a storage error ends the Harness.** The call that hit it rejects with the raw error; everything after
it, every pending wait, and every wait that starts later rejects with `SessionFailed` (`cause` = the first
error); watches and streams end with `{ reason: "session_failed", error }`; running invocations get their abort
signal; `onReport` gets the error **once**, after the Session is sealed; the Harness closes itself. **Nothing
is retried** — a custom storage retries its own transient failures inside the method.

**R2 — an invalid read fails only that call.** A read throwing `StorageRequestError` (bad cursor, unknown
conversation, history a document does not keep) or a read cancelled by its own context fails only itself.
**Reads only**: any error from `commit()` or `mintId()`, `StorageRequestError` included, ends the Harness as
R1.

**R3 — your code fails only its own unit.** A throwing task phase faults that task; a throwing tool gets an
error result; a throwing hook is reported and skipped (`beforeTool` **blocks** the call instead); a throwing
commit callback rolls that commit back and rejects it; a throwing listener is reported and the others still
run; a throwing `onReport` is dropped. The exception is a `RegistryReader.snapshot()` throw, which fails the
Harness because it cannot schedule without it.

**R4 (quieter) — the Session's own bookkeeping fails it too.** A throw in a scheduler commit
(reconciliation, reservation, fault/terminal write) or in a Session commit listener (scheduler, submissions,
views, task graph, document observers) fails the Harness, because memory would fall behind storage; the commit
itself stands. The only extension code there is `migrate`, whose throw is caught and blocks that task
(`spec:5315-5325`).

```
 Storage method ───► R1: Session fails, closes ──► SessionFailed everywhere
 commit()/mintId() ►  (nothing retried)         ──► onReport(session_failed) once
 registry.snapshot()                            ──► closed = { reason: "failed" }
                              │
 read-only path               ▼
 StorageRequestError ──► R2: one rejected call, Session healthy
 caller-aborted read

 task phase / tool / hook / commit cb / listener ──► R3: faulted task, error result,
                                                    skipped hook, rolled-back commit,
                                                    contained listener
```

### 6.2 `SessionFailed`, `StorageRequestError`

```ts
export class SessionFailed extends Error {
  constructor(cause: unknown) {
    super("Session failed after a storage error; close and reopen it", { cause });
    this.name = "SessionFailed";
  }
}
```

(`src/errors.ts:36-46`.) Its doc comment names the three triggers: a `Storage` method throwing, a commit that
cannot be adopted in memory, or the Harness's own bookkeeping throwing (scheduler commit, internal commit
listener, a registry whose `snapshot()` throws). Reopen; reopening recovers from what was committed.

`StorageRequestError` (`src/errors.ts:24-34`) is documented as: "A Storage read rejected an invalid request …
with no durable effect. Unlike any other error a Storage throws, it fails only that read, not the Session;
from `commit()` it is fatal like any other." SQLite uses it as
`throw new StorageRequestError("Invalid storage cursor")` (`src/storage/sqlite/storage.ts:82-88`), so custom
backends must be disciplined: this type means "your request was wrong", anything else means "the disk lied".
Related trap: a commit callback that *catches* a failed read cannot then commit, because the Session checks
its health after the callback (`spec:5311-5314`).

### 6.3 Close and `closed`

`type SessionEnd = { reason: "closed" } | { reason: "failed"; error: unknown }` (`src/types.ts:1067`,
`src/session/session.ts:146-150`). `close(context)` seals mutation admission, settles admitted commits, then
closes storage (`src/types.ts:1075-1076`), and `closed` settles once closed **storage included**:
`{ reason: "closed" }` after `close()`, or `{ reason: "failed", error }` after the first failed storage call
(`:1077-1082`) — on failure after that close has run, **even if the backend could not close cleanly**
(`spec:5302-5306`). Closing waits for every Storage call underway (refusing new ones) **and for running task
code to return**, so code ignoring its abort signal keeps the backend open and `closed` pending
(`spec:5306-5309,5560-5564`). A failing `Storage.close()` fails the Session too unless it already failed:
`close()` rejects with it, `closed` settles `failed`, and waits/watches had already ended as for a close
(`session_closed`) (`spec:5310-5313`). `close()` **joins** invocations and cancelling a close wait does not
reopen admission (`spec:1711-1713`), and Chord states/watches exposing Harness state should be disposed first
because "A state ended by close keeps its last value and never updates again" (`spec:5566-5568`). The host
restart loop is `harness.closed.then((end) => { if (end.reason === "failed") reopen(end.error); })`
(`README.md:822-828`).

### 6.4 `onReport` / `ReportInfo`

`onReport?: (error: unknown, info: ReportInfo) => void` (`src/harness/types.ts:652-658`), with
`ReportInfo` a discriminated union (`:148-188`):

| `type` | Extra fields | Meaning |
|---|---|---|
| `session_failed` | — | The error that failed the Session (storage error, often a platform reset, or own bookkeeping) |
| `task_faulted` | `task`, `extension?`, `reason: "threw" \| "restart_limit"` | Phase threw, or abort handler cut off `restartLimit` times |
| `task_parked` | `task`, `extension?` | Restart limit parked it; `retryTask()` runs it again |
| `migration_failed` | `task`, `extension?` | `migrate` threw; task blocked |
| `task_outdated` | `task`, `extension?`, `reason: "missing_task" \| "incompatible_task"` | Running task kept its old definition |
| `task_error` | `task`, `extension?` | `runtime.report()`, or a failure running the task |
| `extension_error` | `extension?`, `task?`, `conversationId?` | Hook/wrapper/section/tool structured-output failure |
| `host_error` | `callback: HostCallback`, `task?` | A host callback threw |
| `listener_error` | — | Commit/close/watch/view/document listener threw |

`task` is `{ id, kind, conversationId }`, and `extension` names the failing extension or, for a task report,
the extension that installed the definition it ran (as of its reservation) — built-ins have none
(`spec:5370-5378`). `HostCallback = "now" | "settings" | "registry" | "env" | "models" | "setTimer" |
"onWake"` (`src/types.ts:146`), where `models` covers **provider calls** such as cancelling a deferred
response, so an SDK throw inside a cancel surfaces as `host_error` rather than `task_error`. README advice:
feed `task_faulted` reports of one kind to your own breaker (`README.md:220`). `TaskRuntime.report(error,
from?)` forwards a non-fatal failure with the task in `info`, `from` being `{ type: "extension", extension? }`
or `{ type: "host", callback }` (`src/types.ts:318-322,190-193`).

### 6.5 Recovery playbook

Treat `SessionFailed` as terminal for the object and retry the **open**, never the call. Reopen the same
storage — commits are atomic so the store is consistent, and "a call that threw may or may not have
committed" (`spec:5288-5292`). Reuse `requestId` so resubmission finds the already-admitted submission
(`spec:5290-5292`). Resubmit user intent only, never in-flight effects: tool calls rerun only when
`replay: "safe"`, otherwise the model gets `interrupted` with output-so-far (`README.md:299-303`). Surface
parked tasks from `inspect()`/the task graph and wire `retryTask(id)` (`README.md:214-218`). Never treat
`close()` as a crash — it writes `running` tasks back to `pending` *without* incrementing `restarts`
(`spec:2282-2287`).

---

## 7. Operational concerns

### 7.1 Crash loops and parking (`spec:2276-2300`, `README.md:212-218`)

Open counts every surviving `running` task as **cut off** and writes it back `pending` with `restarts + 1`. A
task committing a **different** state (new checkpoint, wait, sleep, outcome) is progress and **resets** the
count, while the same checkpoint again, memos, and document writes do **not**. At `settings.restartLimit`
(default **5**; `Infinity` never parks) the task is **parked**: blocked with reason `restart_limit`, reported
once as `task_parked` at the open that parks it, shown in `inspect()` and the task graph, and **not active**
in `wake()`. **Every** task running when the process dies is counted, not only the culprit, so a long stream
beside a memory bomb can be parked too. `retryTask(id)` clears the count and enables scheduling, is a no-op
for a non-parked task, and rejects for an unknown one (`src/harness/types.ts:800-804`). An abort mark
**restarts the count** and still runs a parked task's abort handler; an abort handler cut off
`restartLimit` times is not rerun and the task ends `faulted` with `{ reason: "restart_limit" }`. A parked
**run** task keeps its conversation busy (`spec:2298-2300`) — UX consequence: a parked run looks like a stuck
chat, not an error toast. `DEFAULT_RESTART_LIMIT = 5`, normalized to an integer ≥ 1 else the default
(`src/harness/agent.ts:57-62`).

### 7.2 Blocked reasons ≠ parked (`src/harness/types.ts:668-700`)

| Reason | Cause | Clears when |
|---|---|---|
| `missing_task` | No registered definition | A registry change installs it |
| `task_too_old` | Stored version newer than the resolved definition | Newer code is installed |
| `migration_failed` | `migrate()` threw | A **different definition object** resolves for that kind (`spec:2302-2304`) |
| `restart_limit` | Parked | `retryTask()` (or an abort mark) |

The Harness never terminalises a task because registry code is missing or incompatible: a blocked task
without an abort mark keeps its record, stays live, still blocks ordinary idle waits, and is reconsidered on
every registry change (`spec:2306-2314`). Because a registry change makes `onWake` report active, **a host need
not poll**. Aborting a blocked task cannot run its handler, so it settles **`orphaned`** with the blocked
reason rather than `aborted` — `aborted` means the task's handler decided, `orphaned` means no task code ran
and effects may be uncleaned (`spec:2316-2330`).

### 7.3 `afterFailedRun`, busy conversations, queues

`settings.afterFailedRun` ∈ `"keep" | "continue" | "withdraw"`, default `keep`
(`src/harness/types.ts:565-570`): `keep` leaves queued follow-ups in `pi.inbox` until the next input or queued
write's boundary, `continue` starts the next run with them, `withdraw` settles them `unanswered` with reason
`run_failed`. It applies only to run failures (`model_error`, `no_model`), not storage failures, and a
display-only write runs **no** boundary, so it does not unstick the queue (`spec:5478-5484`).

A conversation is **busy** while a run works on an input; submitting to a busy conversation queues in
`pi.inbox` (`docs["pi.inbox"]` in the view) (`README.md:502-536`). **Steers** land after the current tool round
and join the running work; **follow-ups** land when the run answers and start the next run. **Writes** append
an entry without asking the model — a write of only `kind` + `data` changes nothing the model sees, so it is
appended **at once, even mid-run, and is never queued**, and can therefore appear *before* earlier queued
items except behind a queued reset; a write with `model`, `head`, or `edits` waits for the next boundary like
a steer. `await submission.abort(ctx)` withdraws a queued submission, and `whenBusy: "reject"` throws
`ConversationBusy` (`src/errors.ts:48-57`) — right for a synchronous handler that must answer 409.
`steeringMode`/`followUpMode: "all"` place every queued item at once instead of one per turn, and after a
failed run queued items stay until the next input or queued write places them, oldest first.

### 7.4 Backups and retention

There is **no backup feature**. On Node, use `VACUUM INTO`/`.backup`, or copy `session.sqlite` + `-wal` +
`-shm` with the process stopped — copying only the main file can lose WAL contents, though `close()` runs
`wal_checkpoint(TRUNCATE)` (`chord/src/sqlite/node.ts:160-169`), so a clean shutdown makes a plain copy safe.
DO storage is per-object with no cross-object consistent snapshot, so use platform snapshots. For JSONL copy
the whole directory while stopped, because `main.jsonl` is never compacted and a live copy can capture
unconfirmed tails (recovery removes them, but only at open).

Instead of deleting, rely on the library: retired document incarnations and old bases/deltas are reclaimed after
a committed base/retirement (`spec:5444-5458`) — never delete files by hand. Terminal task records stay
queryable and are small, so "Put large results in entries or longer-lived documents and retain only their IDs in
the outcome" (`spec:5538-5542`); JSONL sidecars are reclaimed, and a leftover `.jsonl.reclaim` is a crash
artifact cleaned at open (`src/storage/jsonl/storage.ts:101-105`). Transcripts are never truncated — `reset()`
starts a new context but older entries stay (`README.md:539-546`) — so retention must be app-level archival over
`conversation.entries()`.

### 7.5 Document and context cache retention (`spec:1677-1697`)

| Setting | Default | Meaning |
|---|---|---|
| `documentRetentionMs` | 600 000 | A loaded document no watch/documentState observes leaves memory after this long without read/write; the next access reloads. `0` drops right after use; `Infinity` keeps; any invalid value means the default |
| `contextRetentionMs` | 600 000 | How long an **idle** conversation keeps its last context read in memory so the next run reads only newer entries; busy conversations always keep it, `0` drops when idle |

(`src/harness/types.ts:554-564`; defaults `src/harness/agent.ts:53-54,80`.) Eviction runs **on the mutation
line**, after each commit and when a background timer for the next expiry fires, so a transaction never loses
a tracker it holds (`spec:1682-1689`); an **observed** document (watch/`documentState`/view) never leaves and
is released when its incarnation retires. `createSession(storage, { documentRetentionMs, setTimer })` sets the
same for a plain Session (`spec:1690-1694`). **Where background timers are declined (Cloudflare), only commits
evict** — a fully idle DO keeps its documents until the platform evicts it, which is why the evictability test
exists. `PI_DURABLE_DOCUMENT_RETENTION_MS` forces the default for every Session, and the suite runs twice with
`=0` (`test/setup-document-retention.ts:1-11`, `package.json:116`).

### 7.6 Benchmarks and performance (`package.json:118-128`)

Scripts: `bench:storage` (vitest bench over `test/**/*.bench.ts` with `vitest.benchmark.config.ts`),
`bench:storage:memory` (a separate process so RSS is measurable), plus `bench:tool-output`,
`bench:nested-tools`, `bench:nested-images`, `bench:scheduler-fanout`, `bench:scheduler-memory`,
`bench:document-cache`, `bench:document-append`, `bench:codemode`. The reproducible harness lives in
`/testing`: `seedStorageBenchmark`, `seedStorageWriteBenchmark`, `storageBenchmarkPrimaryRecordCount`,
`STORAGE_READ_BENCHMARKS`, `STORAGE_WRITE_BENCHMARKS`, scales `STORAGE_MEMORY_SCALES = [1k: 1000 entries/200
tasks/200 docs, 10k: 10000/2000/2000]`, `TIMING_SCALE = {1000/300/300}`, replay tails `0/16/128/1024`, fork
depth 8 × 32 entries, history segments of 128, batch 100 (`src/testing/storage-benchmark.ts:15-46`) — i.e. it
targets structural costs: delta replay, fork ancestry caps, batch commits. `test/storage-memory.ts` records per
backend/scale `{heapUsed, rss, external}` before/after seed/after read plus a disk footprint (SQLite: main
bytes, aux bytes, file count, page count, freelist; JSONL: file count, document files, task files)
(`test/storage-memory.ts:22-60`).

Qualitative insights worth teaching without inventing numbers: JSONL holds the whole history in memory, so its
footprint grows monotonically while SQLite's does not; SQLite document reads use **indexed base-plus-tail
ranges** and never translate Chord ops into SQLite JSON functions (`spec:5403-5406`), so a chatty document
with a huge delta tail costs replay work and `checkpointWhen` is the knob — and `checkpointWhen: () => false`
can grow replay/current-only storage without bound while the document is live (`spec:5540-5543`), which
`29-sandbox-per-conversation.ts` does deliberately because its document has one field. A slow `watch` keeps at
most 100 undelivered frames then collapses to one full-value replacement (`README.md:487-490`): bounded
memory, not exactness. Partial answers and tool output commit at most every 100 ms by default
(`settings.progress`), so a crash loses at most that window, and remote-storage hosts can lower the rate with
`{ partialIntervalMs: 500, outputIntervalMs: 500 }` (`README.md:491-495`).

### 7.7 Cost notes

Every manual and background compaction pays one summarisation request per attempt, *also when its summary ends
stale* because a later compaction cut further (`spec:5486-5489`). Parked run tasks cost nothing but hold the
conversation busy, and `retryTask()` on a deterministic crash buys another full attempt. Each code-mode
execution is one DO request billed on wall clock including tool waits (`packages/codemode/README.md:227`).
And `close()` writes unfinished tasks back `pending` with no restart count, so a deploy loop costs
resumptions but only parks after 5 attempts *without progress*.

---

## 8. Deployment checklist

**Both targets** — Node ≥ 22.19.0, ESM; provider key in the environment, never in storage; `createModels()`
with exactly the providers you need and every `modelId` verified against the shipped catalog;
`createRegistry()` with every extension installed **before** `Harness.open`; storage chosen deliberately
(§2.6) with a `prefix` if the DB is shared, and **one process/instance per storage**; `onReport` wired to your
logger/metrics with a `type` breakdown; `harness.closed` → reopen with backoff; `settings.restartLimit`
(default 5, `Infinity` only with a watchdog), `afterFailedRun`, `documentRetentionMs`/`contextRetentionMs`, and
`progress` (if storage is remote) all decided; `env` caching per directory/container and returning `undefined`
for "no sandbox"; a telemetry adapter configured with `DURABLE_TELEMETRY_SCHEMA` registered in your schema
tooling; parked/blocked tasks surfaced in the UI with `retryTask` wired; views/watches disposed before
`close()`; a documented backup procedure (§7.4) with one tested restore.

**Node servers** — `node:sqlite` available; `busyTimeoutMs` raised if anything else touches the file;
`-wal`/`-shm` in backups or a clean `close()` before copy; `NodeExecutionEnv` per conversation `cwd` (cached)
and Photon via `/images/node` if image `read` is on; SIGTERM → `await harness.close(ctx)` with a bounded grace
period, accepting that non-cooperative tool code delays `closed`; a health check that reads
`harness.wake()`/`inspect()` and never forces scheduling. **Cloudflare** — use §3.8 verbatim.

---

## 9. Architecture diagrams (ASCII; map to HTML/CSS boxes)

### Diagram A — Node deployment

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  YOUR NODE PROCESS                                                           │
│  ┌────────────────────┐         ┌──────────────────────────────────────────┐ │
│  │ HTTP / WS / CLI    │         │ HarnessOptions                            │ │
│  │ (your code)        │         │  models   : createModels()+provider      │ │
│  └─────────┬──────────┘         │  registry : createRegistry()             │ │
│            │ submit/wait         │  settings : live getters                 │ │
│            ▼                    │  env      : ({cwd}) => NodeExecutionEnv  │ │
│  ┌────────────────────┐         │  now      : Date.now                     │ │
│  │ Harness            │◄────────┤  setTimer : setTimeout (default)         │ │
│  │ Session + scheduler│         │  telemetry: your adapter                 │ │
│  └──┬──────────┬──────┘         │  onReport : your logger                  │ │
│     │          │ task code      └──────────────────────────────────────────┘ │
│     │          ▼                                                             │
│     │  ┌──────────────────┐        ┌──────────────────────────────────────┐  │
│     │  │ ExecutionEnv     │───────►│ disk / shell / watcher              │  │
│     │  │ (per-conv cwd)   │        │ + optional Photon worker thread     │  │
│     │  └──────────────────┘        └──────────────────────────────────────┘  │
│     ▼ commits (one SQL txn each)                                            │
│  ┌────────────────────┐        ┌─────────────────────────────────────────┐   │
│  │ SqliteStorage      │───────►│ session.sqlite + -wal + -shm            │   │
│  │ WAL, sync=NORMAL   │        │ conversations entries tasks submissions │   │
│  └────────────────────┘        │ documents document_revisions record_ids │   │
│                                └─────────────────────────────────────────┘   │
│  timers : setTimeout (foreground keeps the process alive for due sleeps)     │
│  crash  : process dies -> reopen -> open() counts `running` as cut off       │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Diagram B — Cloudflare Durable Object

```
         ┌──────────────────────────┐
request ►│ Worker / route (yours)   │
         └────────────┬─────────────┘
                      │ env.SESSIONS.get(id)
                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ DURABLE OBJECT (one per conversation/session)                                │
│ constructor                                                                  │
│  └─ ctx.blockConcurrencyWhile(                                               │
│       1 getAlarm/setAlarm(now+60s)   <- fallback before anything throws       │
│       2 models + registry (extensions installed)                              │
│       3 Harness.open(openDurableObjectSqliteStorage(ctx.storage),            │
│                      { onWake: arm, now })                                    │
│       4 await arm(harness.wake())                                             │
│       5 harness.resume()                                                      │
│     )                                                                         │
│  ┌────────────┐  onWake(wake)  ┌───────────────────────────────────────────┐ │
│  │ Harness    │───────────────►│ arm(wake)                                 │ │
│  │ wake()     │                │  heartbeat = active ? now+60s : -         │ │
│  │ resume()   │◄───────────────│  at = wake.at                             │ │
│  └─────┬──────┘  alarm fires   │  setAlarm(min) | deleteAlarm()            │ │
│        │                       └───────────────────────────────────────────┘ │
│        │ commits = DO storage transactions                                    │
│        ▼                                                                      │
│  ┌──────────────────────────┐   ┌──────────────────────────────────────────┐ │
│  │ DO SQLite (ctx.storage)  │   │ one platform alarm; delete => hibernation│ │
│  │ shared queue per storage │   └──────────────────────────────────────────┘ │
│  └──────────────────────────┘                                                │
│  setTimeout: background timers DECLINED (a pending timer blocks hibernation)  │
│  memory: 128 MB isolate; no Photon unless images are small                     │
└──────────────────────────────┬───────────────────────────────────────────────┘
                               │ RemoteCodemodeSandbox (Workers RPC)
                               ▼
             ┌──────────────────────────────────────────────┐
             │ SEPARATE WORKER: pi-codemode-sandbox         │
             │ CodemodeSandboxDurableObject                 │
             │ QuickJS VM (32 MiB default), cpu_ms 60000    │
             │ no routes, no state, storage unused          │
             └──────────────────────────────────────────────┘
```

### Diagram C — Wake/alarm timeline and recovery

```
t │ storage (durable)                │ memory (one instance)          │ alarm
──┼──────────────────────────────────┼────────────────────────────────┼────────────────────
0 │ task T created (pending)         │ -                              │ -
1 │ submit commits input             │ wake() = {active:true}         │ now+60s (armed
  │                                  │                                │  BEFORE commit)
2 │ T runs, sleeps until D           │ wake() = {active:false, at:D}  │ D
  │ task row: status = sleeping      │ invocation ends                │
3 │ EVICTION                         │ lost                           │ D (persists)
4 │ new instance opens               │ running->pending; sleeps stay  │ D (kept)
  │                                  │ arm(wake()) -> no change       │
5 │ alarm fires at D                 │ alarm(): arm(active:true)      │ now+60s
  │                                  │ resume() -> due sleep runnable │
6 │ T commits next checkpoint        │ wake() recomputed              │ min(now+60s, next D)
7 │ T terminal                       │ wake() = {active:false}        │ deleted
──┴──────────────────────────────────┴────────────────────────────────┴────────────────────

Crash instead of a clean sleep:
  open() increments T.restarts; at restartLimit (5) -> blocked: restart_limit,
  onReport(task_parked) once, wake() no longer active, retryTask() clears it.
```

---

## 10. Tutorial snippets

**S1 — install and verify**

```bash
node --version                 # >= 22.19.0
npm install @earendil-works/pi-durable @earendil-works/pi-ai @earendil-works/chord
node -e "import('@earendil-works/pi-durable').then(m => console.log(Object.keys(m).length, 'exports'))"
```

**S2 — smallest durable app on a file**

```ts
// imports as in §1.3, plus:
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const ctx = BACKGROUND_CONTEXT;
const models = createModels();
models.setProvider(openaiProvider());

const storage = await openNodeSqliteStorage("./data/session.sqlite", { busyTimeoutMs: 10_000 });
const harness = await Harness.open(storage, { models, registry: createRegistry() }, ctx);

const root = await harness.root(ctx, { agent: { model: { provider: "openai", modelId: "gpt-6-sol" } } });
harness.resume();                                     // continue what the last process left

const s = await root.submit({ type: "input", content: "Hello", requestId: "hello-1" }, ctx);
console.log((await s.wait(ctx)).status);
await harness.close(ctx);
```

**S3 — restart-safe submit**

```ts
const first = await root.submit({ type: "input", content: "Hello", requestId: "greeting-1" }, ctx);
const again = await root.submit({ type: "input", content: "Hello", requestId: "greeting-1" }, ctx);
console.assert(again.id === first.id);                // after a restart too
```

**S4 — JSONL with fsync**

```ts
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
const storage = await openNodeJsonlStorage("./data/journal", ctx, { fsync: true });
```

**S5 — arm before any call that starts work**

```ts
async submit(text: string, requestId: string) {
  await this.#arm({ ...this.#harness.wake(), active: true });   // BEFORE the commit
  return (await this.#harness.root(bg)).submit({ type: "input", content: text, requestId }, bg);
}
```

**S6 — telemetry adapter + report sink**

```ts
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import type { ReportInfo } from "@earendil-works/pi-durable";

const telemetry = new InMemoryTelemetryContext();
const counts = new Map<ReportInfo["type"], number>();

const harness = await Harness.open(storage, {
  models, registry, telemetry,
  onReport: (_error, info) => counts.set(info.type, (counts.get(info.type) ?? 0) + 1),
}, ctx);
// tests: telemetry.getSpans() / getMetrics(); prod: swap the adapter, keep the schema.
```

**S7 — environment per conversation sandbox**

```ts
env: async ({ conversationId, cwd, read }, envCtx) => {
  const box = await read.snapshot(SandboxDoc, conversationId, envCtx);
  if (box === undefined) return undefined;                      // tools fail cleanly
  return boxes.forContainer(box.containerId, cwd ?? "/work");     // cached per container
},
```

**S8 — reopen loop driven by `closed`**

```ts
let harness = await Harness.open(storage, options, ctx);
harness.closed.then(async (end) => {
  if (end.reason !== "failed") return;
  log.error({ err: end.error }, "session failed; reopening");
  await backoff();
  harness = await Harness.open(await reopenStorage(), options, ctx);
  harness.resume();
});
```

---

## 11. Interactive demo ideas (vanilla JS)

**D1 — Alarm timeline simulator.** Controls: submit input, create task sleeping N s, evict, fire alarm,
advance clock, registry change. Panels: `wake() = {active, at}`, current alarm time or `null`, and a task list
with statuses. Render two tracks (storage truth / instance memory) on a `<canvas>`, eviction as a dashed line,
then the recovery path `open → arm(wake()) → resume()`. Forced lessons: *submit without arming* → nothing
happens → "missing alarm strands work"; *arm then evict mid-run* → alarm fires → "an early alarm is harmless";
*sleep completes* → alarm must be `null` → "now it may hibernate"; *crash 5×* → `blocked: restart_limit` →
`retryTask` clears it. A pure reducer `step(state, action)` is ~200 lines.

**D2 — Storage backend chooser.** 5–6 questions (runtime target, process count, human-readable journal,
long-lived history, shared with app tables, power-loss durability). Output card: backend, import specifier,
exact `open…` call, and that choice's two caveats. Add "what breaks if you get it wrong": JSONL on a 3-month
chat → RSS climb; SQLite with two processes → no protection, `SQLITE_BUSY`; Memory in prod → gone on restart.

**D3 — Failure-mode decision tree.** Pick an error source (`commit`, `scanEntries`, `mintId`,
`registry.snapshot`, a task phase, a tool `execute`, `beforeTool`, `afterTool`, a commit callback, a watch
listener, `onReport` itself, non-cooperative code at `close`). Reveal: does the Session fail? does
`SessionFailed` propagate? which `ReportInfo.type`? anything retried? recovery action? Show it as a breadcrumb
`error → rule (R1/R2/R3) → blast radius → report type → playbook step`. ~12 data rows, straight from §6.

**D4 — Crash-loop / parking simulator.** 1–3 fake tasks with "crash the process", "commit a new checkpoint",
"commit the same checkpoint", "write a memo", "abort", "retryTask". Bars show `restarts`; at 5 the bar turns
amber and the task shows `blocked: restart_limit`. The conversation then shows "busy" and a `submission.wait()`
spinner that never settles — punchline: **show parked tasks or users see a hung chat.** A toggle "background
timer armed in Workers" greys out the eviction button (§3.4).

---

## 12. Citation index

- **Install/exports**: `packages/durable/README.md:40-44,46-88,73-89`; `package.json:1-107,110,116-117,143-156`;
  `README.md:43,81,126-145,810`; `src/harness/harness.ts:523-547`; `src/harness/types.ts:608-658`;
  `spec:361-402,704-741`; `packages/ai/README.md:294-323,455-470`.
- **Storage**: `README.md:757-810` (+`:763,768-778,786`); `spec:5083-5280,5381-5458`;
  `src/storage/sqlite/{node,cloudflare,migrations,schema,storage}.ts`;
  `packages/chord/src/sqlite/{node.ts:5-16,22-60,160-191,cloudflare.ts:1-75}`;
  `src/storage/jsonl/storage.ts:77-115,242-258`; `CHANGELOG.md:10-13,65-73`.
- **Cloudflare**: `README.md:138-211`; `spec:2404-2479`; `test-workers/*` (`worker.ts:1-176`, `wrangler.jsonc:1-14`,
  `vitest.config.ts:1-29`, `cloudflare.d.ts:1-46`, `wake.test.ts:1-114`, `storage.test.ts:1-49`);
  `src/timers.ts:1-79`; `src/harness/types.ts:196-206,659-665,668-700`; `packages/codemode/README.md:125-230`;
  `src/codemode/codemode.ts:216-217`.
- **Environment/images**: `README.md:243-260,425-458`; `spec:918-936`; `src/env/{index.ts:1-374,node.ts:612-703,
  decode.ts:1-30}`; `src/images/{index.ts:16-140,node.ts:1-135,cloudflare.ts:1-12,node-worker.ts:1-35}`;
  `src/testing/{types.ts:1-46,runner.ts:1-44}`; `test/env-node-conformance.test.ts:33-80`;
  `test/examples/{26-coding-agent,29-sandbox-per-conversation}.ts`.
- **Telemetry**: `README.md:78-89`; `src/harness/telemetry.ts:1-139`; `src/harness/harness.ts:200-235,420-460`;
  `src/types.ts:145-193,370-375,465-473`; `packages/telemetry/README.md:71-160,185-240,495-527`;
  `test/harness-telemetry-options.test.ts:1-24`.
- **Errors/operations**: `README.md:212-221,401-423,460-470,502-536,812-828`;
  `spec:1677-1697,2095-2300,5282-5378,5460-5546`; `src/errors.ts:1-57`; `src/types.ts:1067-1088`;
  `src/session/session.ts:118-150,1082-1100`; `src/harness/agent.ts:53-62`; `CHANGELOG.md:20-35`;
  `src/testing/storage-benchmark.ts:15-46`; `test/storage-memory.ts:1-60`;
  `test/setup-document-retention.ts:1-11`;
  `test/examples/{13-recovery,16-real-model,19-json,31-reload-and-restart}.ts`.
