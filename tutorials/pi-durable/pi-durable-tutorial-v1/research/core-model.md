# pi-durable — Core Data Model & Persistence (research notes)

Citations are repo-relative to the pi monorepo root (`packages/durable/...`).
"spec" = `packages/durable/docs/spec.md`.

---

## 0. Summary

`pi-durable` is a durable agent kernel. One **Session** owns a single mutation line over
one **Storage**. Durable writes go through `session.commit(callback, context)`, which
atomically persists immutable records (conversations, entries, tasks, submissions) and
Chord-tracked **documents**. A **Harness** is a Session plus scheduler, registry, models,
and conversation handles. A **Conversation** is a transcript scope; **Entries** are
immutable records with separate model-facing (`model`) and app-facing (`data`) payloads.
**Documents** are typed mutable JSON; **Tasks** are durable state machines with
checkpoints; **Submissions** are admitted inputs/writes you can wait on. Only committed
state is observable.

---

## 1. Mental model

### 1.1 The seven nouns

| Noun | What it is | Stored as | Identity |
|---|---|---|---|
| **Session** | Commit kernel: mutation line, record tables, document cache, observation. | Records only. | One open Storage per process. |
| **Harness** | Session + scheduler + registry + models + conversation handles + built-ins. | Same records + live task state. | One open Storage per process. |
| **Conversation** | Transcript scope; handle holds only an ID. | `ConversationRecord`. | `ConversationId`; root `1`. |
| **Entry** | One immutable transcript record. | `EntryRecord`, ID-ordered. | `EntryId` from one global namespace. |
| **Document** | Typed mutable JSON with a definition. | `DocumentRecord` + base/delta content. | `DocumentId` per *incarnation*; address = kind + scope (+ family key). |
| **Task** | Durable state machine attached to one conversation. | `TaskRecord`, replaced per transition. | `TaskId<R>`. |
| **Submission** | Admitted input or passive write. | `SubmissionRecord`. | `SubmissionId` + optional per-conversation `requestId`. |

Definitions: `README.md:92-102`. Terms/invariants: `spec:46-78`. Records: `spec:80-256`.

### 1.2 Session vs Harness

**Session** is the minimal public kernel (`createSession`, `src/session/session.ts:76`):
`commit`, `close`, `closed`, `subscribeCommits`, `subscribeClose`, `snapshot`,
`snapshotAsOf`, `documentState`, `watchDoc`. A plain Session has **no built-in docs,
scheduler, registry, or models**; it persists task records but never runs them
(`test/examples/00-conversation.ts`, `03-owned-conversations.ts`).

**Harness** adds agent machinery (`spec:675-734`): `resume`, `wake`, `root`,
`conversation`, `createConversation`, `getTask`, `inspect`, `submission`,
`abortSubmission`, `abortTask`, `retryTask`, `waitForTask`, `waitForIdle`, `usage`,
`taskGraph`, `watchTaskGraph`. `Harness.open` binds one application-owned registry and
rejects one lacking a built-in task definition (`spec:718-735`).

### 1.3 Conversation

`ConversationRecord` = `id`, optional `parent: { conversationId, at }`, optional
`owner: { conversationId, taskId }` (`spec:108-121`). `parent` controls inherited entries
and historical documents; `owner` records task attribution and connects scopes for
subtree abort/idle traversal, but is **not an access-control capability** (`spec:246-256`).
Root is `ROOT_CONVERSATION_ID = 1` (`spec:102`). Handles are stateless; compare by `id`
(`README.md:93`). Ownership is always explicit:
`{ kind: "ownerless" } | { kind: "task", taskId }`.

### 1.4 Entry

```ts
type EntryRecord = {
  id: EntryId;
  conversationId: ConversationId;
  kind: string;                        // pi.* reserved by convention
  model?: readonly Message[];          // what the model sees
  data?: JsonValue;                    // what the app/UI sees
  head?: EntryId;                      // starts a new active context here
  edits?: readonly ContextEdit[];      // context-only overrides
  byTaskId?: TaskId;                   // stamped when durable work appended it
};
```

(`spec:151-170`.) `EntryDraft` omits identity fields and allows `head?: EntryId |
"self"`; `"self"` resolves to the new entry's ID (`src/session/transaction.ts:365-386`).
`model` and `data` are separate channels: display-only entries have no `model`;
model-only entries have no `data`.

### 1.5 Document

Three parts: a **definition token** (`kind`, `version`, `scope`, `history?`, `fork?`,
`initial`, `migrate?`, `checkpointWhen`); a per-incarnation `DocumentRecord` (`id`,
`kind`, optional `key`, `createdAt: Seq`, optional `retiredAt: Seq`, scope/history/fork);
and **content** (a complete base or a Chord delta tail with stored version)
(`spec:1233-1272`, `5145-5155`). Logical identity = `(kind, scope)` for a singleton,
`(kind, scope, key)` for a family; retire+recreate yields a new `DocumentId`.

Built-in docs (conversation-scoped, version 1):

| Kind | history | fork | checkpointWhen | Purpose | Source |
|---|---|---|---|---|---|
| `pi.agent` | rewindable | `asOf` | always | agent choices as names, never code | `src/harness/agent.ts:44-52` |
| `pi.provider` | latest | `initial` | always | provider `sessionId` (UUIDv7) | `src/harness/provider.ts:13-21` |
| `pi.live` | latest | `initial` | nothing running | generation/tool slots, partials | `src/harness/live.ts:112-125` |
| `pi.inbox` | latest | `initial` | empty | queued submissions | `src/harness/inbox.ts:22-29` |
| `pi.usage` | latest | `initial` | always | token/cost ledger | `src/harness/usage.ts:15-22` |

`pi.usage` is a **document, not an entry kind**.

### 1.6 Task and Submission

**TaskRecord** (`src/types.ts:690-706`): identity (`id`, `conversationId`, `kind`,
`version`), scheduling fields (`input`, `owner?`, `background`, `abortRequested`,
`abortReason?`, `abandonOnRestart?`, `startedAt?`, `endedAt?`, `restarts?`), and
`state: pending | running | waiting | sleeping | completing | terminal`
(`src/types.ts:599-688`). Every live state carries a **checkpoint** to resume from. Every
task has an owner: its conversation or another task (`README.md:97`). Built-ins:
`pi.generation`, `pi.tool`, `pi.compaction` (`spec:3943-3970`). Task documents are
current-only, never forked, and retire with the terminal task (`spec:1216-1224`).

**SubmissionRecord** (`spec:172-240`): `type: "input"` goes `queued` → `placed` → `done`
(`answer: EntryId`) or `unanswered` (`reason`, optional `detail`); `type: "write"` goes
`queued` → `done` (written entry) or `unanswered`. Optional `requestId` is
conversation-scoped and makes retries exactly-once (`README.md:127-136`). Handle:
`{ id, status, wait, abort }` (`src/harness/types.ts:89-94`). Submissions are
admission/tracking records, not entries.

### 1.7 What is stored where

| Stored | Contents |
|---|---|
| Tables | `conversation`, `entry`, `task`, `submission` |
| Document records | `DocumentRecord` + indexed base/delta content |
| Metadata | `next_id`, `next_seq` (SQLite) / marker log (JSONL) |

Runtime only: registry (conversations store names), `settings`/`models` (read per use,
never stored — `spec:874-885`), document tracker cache, and derived views/watches.

### 1.8 The only write path

```
external effect → result
  → session.commit(tx => { ...writes... }, context)
      callback on the Session line → seal (prepare/abort docs, drafts revoked)
      → assemble StorageWrite[] → Storage.commit(writes) → Seq (atomic)
      → adopt prepared docs by pointer swap → publish CommitPublication
```

One answered input: `submit(input)` → `pi.user`; `pi.generation` appends `pi.system` (only if prompt/tools changed) and `pi.assistant`; each tool call gets a `pi.tool` task and `pi.tool-result`; the next generation answers. (`README.md:104-111`.)
A **turn** = one assistant response + its tool calls; a **run** = turns from admitted
input to final answer; the conversation is **busy** while a run is active.

---

## 2. Public API signatures

### 2.1 Session

```ts
function createSession(
  storage: Storage,
  options?: {
    now?: () => number;              // task clock; default Date.now
    documentRetentionMs?: number;    // default 600_000; 0 drops after use; Infinity keeps
    setTimer?: SetTimer;             // default setTimeout; background timers may be declined
  },
): Session;

interface Session extends DocumentObserver {
  commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
  close(context: Context): Promise<void>;
  readonly closed: Promise<{ reason: "closed" } | { reason: "failed"; error: unknown }>;
  subscribeCommits(listener: (p: CommitPublication, c: Context) => void): () => void;
  subscribeClose(listener: () => void): () => void;

  // Overloaded by scope; absent → undefined, never created.
  snapshot(token, ...scopeArgs, context): Promise<Readonly<T> | undefined>;
  snapshotAsOf(token, conversationId, at: EntryId, context): Promise<Readonly<T> | undefined>;
  documentState(token, ...scopeArgs, context): Promise<DocumentState<T> | undefined>;
  watchDoc(token, ...scopeArgs, context): Promise<DocumentWatch<T> | undefined>;
}
```

(`src/session/session.ts:76-91, 213, 277-491, 573-599`; `spec:1283-1307`; retention
`spec:1679-1695`.)

### 2.2 Harness and Conversation

`HarnessOptions` (`spec:361-393`): `models`, `registry`, `settings`, `env?`,
`conversationCreated?`, `now?`, `setTimer?`, `onWake?`, `onReport?`, `telemetry?`.

```ts
Harness.open(storage, options, context): Promise<Harness>;

harness.root(context, {
  agent?: AgentChange,
  init?: (tx, conversationId) => void | Promise<void>,
}): Promise<Conversation>;

harness.createConversation({
  ownership: ConversationOwnership,   // required
  agent?: AgentChange,
  init?: ConversationInit,
}, context): Promise<Conversation>;
```

`root()` is lazy: if root `1` is absent, **one commit** creates it, runs the creation
hook, applies `agent` via `configure()`, and runs `init`; if present, the options are
ignored and no write occurs (`spec:736-756`). `createConversation`/`fork` commit
conversation + ownership + creation-hook documents + `agent` + all `init` writes
atomically (`spec:757-767`).

```ts
interface Conversation {
  readonly id: ConversationId;
  submit(submission, context): Promise<Submission>;
  reset(handoff, context): Promise<void>;
  compact(instructions, context): Promise<TaskId<CompactionResult>>;
  commit<T>(change, context): Promise<T>;
  context(context, opts?: { at?: EntryId }): Promise<ContextView>;
  entries(query, limit, cursor, context): Promise<Page<EntryRecord, Cursor>>;
  fork(at: EntryId, options: ConversationCreateOptions, context): Promise<Conversation>;
  abort(context, opts?: { background?: boolean }): Promise<void>;
  waitForIdle(context): Promise<void>;
  viewState(context): Promise<AttachedReplicatedState<ConversationView>>;
  watch(context): Promise<ConversationWatch>;
  agent(context): Promise<Agent>;
  configure(change: AgentChange, context): Promise<void>;
}
```

(`spec:641-673`, `src/harness/types.ts:715-769`, `src/harness/harness.ts:99-176`.)

### 2.3 Entries and context

```ts
tx.appendEntry(conversationId, value: EntryDraft): Promise<EntryRecord>;
tx.appendEntry<D>(token: Entry<D>, conversationId, value: TypedEntryDraft<D>): Promise<TypedEntry<D>>;

const page = await conversation.entries({ order: "descending" }, 20, undefined, context);
page.items; page.next;
```

(`spec:1350-1352, 5098-5106`; `src/session/transaction.ts:350-386`.) Typed kinds:
`defineEntry<D>(kind): Entry<D>`, where `Entry<D> = { kind, is(entry): entry is
TypedEntry<D> }` (`src/entries.ts:6-34`). `EntryQuery` supports inclusive
`minEntryId`/`maxEntryId`; order defaults descending (newest first).

`ContextView` (`src/harness/types.ts:703-712`, `spec:252-256`) = `{ head, entries,
contributions, messages }`: the newest head marker, raw active entries, per-entry
model contributions after edits/filters, and the provider-ready message list.

`context({ at })` returns the view `fork(at)` would start with, without creating a fork
(`spec:641-648`).

### 2.4 Documents

```ts
function defineDoc<T extends JsonObject>(
  definition: CommonDocDefinition<T> & DocumentSemantics,
): DocToken<T, ...>;

function defineDocFamily<T extends JsonObject, I extends JsonValue>(
  definition: Omit<CommonDocDefinition<T>, "initial"> & DocumentSemantics & {
    family: true;
    initial(seed: I): T;
  },
): DocFamilyToken<T, I, ...>;

// DocumentSemantics = { scope: "session" }
//   | { scope: "conversation"; history: "latest";     fork: "current" | "initial" }
//   | { scope: "conversation"; history: "rewindable"; fork: "asOf" | "current" | "initial" }
//   | { scope: "task" }

type CommonDocDefinition<T> = {
  kind: string; version: number;       // kind is persisted public protocol
  initial(): T;                        // initial(seed: I) for families
  migrate?(value: JsonObject, fromVersion: number): T;
  checkpointWhen(value: Readonly<T>, ops: readonly Op[],
                 info: { deltasSinceBase: number }): boolean;  // REQUIRED, no default
};
```

`defineDoc` and `defineDocFamily` differ only in family fields (`family: true`,
`initial(seed)`) (`src/documents.ts:39-80`). Family members are addressed through extra
overloads of the same methods (`doc`, `retireDoc`, `snapshot`, `documentState`,
`watchDoc`) taking `key` (and `seed` for `doc`); there is no separate `docFamily()`.

```ts
tx.doc(token, ...scopeArgs): Promise<Draft<T>>;            // get-or-create + mutate
tx.retireDoc(token, ...scopeArgs): Promise<void>;

session.snapshot(token, ...scopeArgs, context): Promise<Readonly<T> | undefined>;
session.snapshotAsOf(token, conversationId, at, context): Promise<Readonly<T> | undefined>;
session.documentState(token, ...scopeArgs, context): Promise<DocumentState<T> | undefined>;
session.watchDoc(token, ...scopeArgs, context): Promise<DocumentWatch<T> | undefined>;
```

`Draft<T>` is an Astra overlay draft: each assignment is copied by value, validated as
strict JSON, and the draft is **revoked** when the callback settles
(`spec:1424-1520`).

`DocumentState<T>` = `AttachedReplicatedState<Readonly<T> | null>`; `DocumentWatch<T>` =
`WatchHandle<Readonly<T> | null>`, where `watch.value` is the acquisition revision until
`start(listener)` installs the sole serialized listener; `stop()`/`closed` end it
(`spec:4611-4769`, `src/types.ts:1008-1065`).

### 2.5 Storage setup

```ts
import { createSession, MemoryStorage } from "@earendil-works/pi-durable";
const session = createSession(new MemoryStorage());   // nothing persisted

// SQLite (Node built-in sqlite)
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
const sqlite = await openNodeSqliteStorage("./session.sqlite", { prefix: "pi_" });

// JSONL
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
const jsonl = await openNodeJsonlStorage("./data", context, { fsync: true });

// Cloudflare Durable Object (SQLite-backed)
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
const s3 = await openDurableObjectSqliteStorage(ctx.storage, { prefix: "pi_" });
```

(`src/storage/sqlite/node.ts:15-22`, `jsonl/node.ts:6-12`,
`sqlite/cloudflare.ts:10-15`; `prefix` must be a SQLite identifier not starting with
`sqlite_`.)

### 2.6 `Tx` surface

| Group | Methods |
|---|---|
| Reads | `conversation`, `entry`, `task`, `scanConversations`, `scanEntries`, `scanTasks`, `submissionByRequest`, `latestHeadMarker` |
| Creation | `createConversation`, `forkConversation`, `appendEntry`, `createTask`, `createSubmission` |
| Submissions | `settleSubmission`, `placeSubmission` |
| Documents | `doc`, `retireDoc` (family overloads) |

Absent on purpose: model calls, tool execution, nested `session.commit`, and
`snapshot`/`watchDoc`/`getTask` (they queue on the line and deadlock inside a commit).

---

## 3. Entry kinds and context derivation

### 3.1 Built-in entry kinds

| Kind | Token | `model` | `data` | Writer |
|---|---|---|---|---|
| `pi.user` | `UserEntry` | `[UserMessage]` | — | submission placement |
| `pi.assistant` | `AssistantEntry` | `[AssistantMessage]` | — | generation |
| `pi.tool-result` | `ToolResultEntry` | `[ToolResultMessage]` | `{ diagnostics }` | tool tasks/generation |
| `pi.system` | `SystemEntry` | `[SystemMessage]` with `content: ""` | — | generation prompt/tool delta |
| `pi.reset` | `ResetEntry` | absent or `[UserMessage]` handoff | — | `reset()`, tool `handoff` |
| `pi.compaction` | `CompactionEntry` | `[UserMessage]` summary | `{ reason }` | compaction tasks |

(`src/entries.ts:15-34`.) There is **no `pi.usage` entry**; usage is the `pi.usage`
document.

**System messages are positional patches.** `content` is the base prompt on the leading
message and extra instruction text later; `sections` is an ordered named patch (string
adds/replaces, `null` removes); `toolsRemoved` applies before `toolsAdded`; replaying all
system messages in order yields the effective prompt/tools. Durable always writes
`content: ""`; every part, including the preamble, is a named section resolved from the
agent (`spec:130-149`). Only a **leading** system message is treated by providers as the
initial prompt/tool set — hence the "move the first system message to the front" rule;
without it, a later tool change rewrites the request's tool list and invalidates the whole
prompt cache.

### 3.2 Active transcript = head + tail

> The active transcript is the raw entry range from the newest applicable `head` through
> the tail. A head changes subsequent context; it does not remove older entries from
> storage. (`spec:262-266`)

**Storage history** = every entry ever appended (fork-aware). **Active transcript** = `H`
(head marker) + non-head entries from `H.head` through the cutoff. **Model context** = a
reduction of the active transcript (edits, filtering, tool-result ordering, baseline).

### 3.3 The ten derivation rules

From `spec:257-306`; implementation `src/harness/context.ts:129-155`:

1. Find the newest visible entry `H` at/before the cutoff with `head`; `from = H.head`,
   or transcript start when `H` is absent.
2. Scan visible entries from `from` through the cutoff.
3. Per target, the **newest edit in the range wins**: `omit` contributes nothing,
   `replace` contributes its `messages`.
4. If `H` exists, context entries = `H` + non-head entries in the range; else the range.
5. Keep every positional system message and its tool/section changes.
6. Move each assistant's tool results (before the next assistant message) directly after
   it in call order, ahead of intervening user/system messages.
7. Synthesize an error result for every call without one (fork cut, interrupted tail);
   drop tool results with no preceding call.
8. Exclude model-less entries and assistant messages with `stopReason` `aborted`,
   `error`, or `deferred`.
9. Move the first system message to the front when only user messages precede it, or when
   it is the **baseline**'s. Only the first one moves.

`ContextView.contributions` exposes rules 4/9 per entry, before rules 7/8 reorder
(`spec:355-359`).

### 3.4 Baseline, cutoffs, cost

**Baseline**: the first `pi.system` entry after `H` (or the first `pi.system` without a
head), when generation wrote it with every section/tool in effect. After a head it always
qualifies; without a head it qualifies unless an earlier entry carries a system message
(in `model` or an edit's replacement, even one later omitted)
(`src/harness/context.ts:185-201`). If an edit targets the baseline, the edit's messages
(or none) lead; a later entry does not replace it.

| Cutoff | Written | Effect |
|---|---|---|
| Reset | `pi.reset` with `head: "self"`, optional user handoff | New context starts at reset entry. |
| Compaction | `pi.compaction` with `head: firstKept`, user summary, `data.reason` | Context = summary + entries from `firstKept`. |
| Fork | `ConversationRecord.parent = { conversationId, at }` | Child sees parent through `at` (inclusive). |
| App edit | `edits: [{ target, action, messages }]` | Context-only; storage untouched. |
| App head | `head: <entryId>` or `"self"` | Context-only; storage untouched. |

Compaction `head: firstKept` (`src/harness/compaction.ts:435-465`); reset `head: "self"`
(`src/harness/harness.ts:128-135`); fork `at` is **inclusive** (`spec:1629-1633`).

**Views are raw; models need the reducer.** `ConversationView.entries` and
`ContextView.entries` are raw active entries, not the message list. Use
`ContextView.messages` for provider requests and implement UI reduction over entries
(hide display-only entries, render `data`, collapse tool calls/results). Explicit footgun:
`spec:304-306, 5563-5564`.

**Cost.** Bounds are two O(1) reads on the Session line: newest entry (tail) and
`findLatestHeadMarker(conversationId, tail)`. Scan/derivation runs **off** the line
because entries at/below the tail are immutable (`src/harness/context.ts:19-41`).

---

## 4. Transaction semantics

### 4.1 Atomicity and pipeline

Invariant 1: one commit is atomic across all record and document writes (`spec:59-60`).

`src/session/session.ts:716-768`:

```
commit(change, context)
  tx = new Transaction(host, context, scope)
  result = await change(tx)                 // your callback, on the Session line
  assert healthy                             // a caught failed read must not commit
  writes = await tx.settleSuccess()          // seal; prepare docs; assemble batch
  if writes.length === 0: discard; return result   // no commit, no publication
  seq = await storage.commit(writes, withoutAbortSignal(context))
  tx.adopt(seq); publish({ seq, changes }, context)
  return result
```

`commit()` resolves with the **callback's return value**, not the `Seq`.

### 4.2 What one commit can do

Any mix of: create conversations/forks, append entries, create/replace tasks,
create/settle/place submissions, and create/change/retire documents. Creation methods
return usable records/IDs, so no read-back is needed (`spec:1715-1728`):

```ts
await session.commit(async (tx) => {
  const live = await tx.doc(LiveDoc, conversationId);  // document access
  await tx.appendEntry(conversationId, message);       // first table write
  delete live.generation;                              // docs still mutable
  await tx.createTask(Follow, {}, {
    ownership: { kind: "conversation" }, conversationId,
  });
}, context);
```

### 4.3 Table rules / read-your-writes

- Tables = conversations, entries, tasks, submissions.
- Reads are allowed **before the first table write**.
- Any table read **after** the first table write throws `ReadAfterWrite`.
- Document access and read-your-writes remain available after table writes.
- Creation methods return the created ID/record; do not read it back.

(`spec:1728-1735`, `src/session/transaction.ts:950-958`.)

### 4.4 Rollback, pending work, empty commits

1. **Callback throws** → `settleFailure()` aborts every open change, drains pending ops,
   rejects; nothing stored (`src/session/transaction.ts:689-698`).
2. **Settlement/validation throws** → `settleSuccess()` aborts every change before
   Storage admission; rejects; nothing stored (`700-721`).
3. **Storage throws** → the guard fails the Session; `tx.discard()` aborts prepared
   changes; nothing published. The commit may or may not have landed; reopen + reuse
   `requestId`.

A throwing **listener** does not roll back the commit; it is reported and the others run
(`spec:5300-5320`). Every async `Tx` op is tracked; pending ops at success settlement cause
`Session commit callback settled before its pending Tx operations` and reject the commit
(`src/session/transaction.ts:700-718`). Zero writes → `discard()`, no Storage commit, no
publication (`src/session/session.ts:747-752`); a structurally empty document change also
writes and publishes nothing (`spec:1495-1500`).

### 4.5 IDs, `Seq`, `mintId`

```ts
storage.mintId<I extends Id<string>>(): Promise<I>;
```

One global numeric namespace, above every ID minted or stored before, **also across
reopen**; scans order by ID as creation order (`spec:5178-5181`). Async because remote
storage may allocate durably (`spec:1390-1394`). `Seq` is a different brand: strictly
increasing between commits, gaps allowed (`spec:99-101`). Brands are compile-time only.

### 4.6 Listeners

```ts
const stop = session.subscribeCommits((publication, context) => { ... });
const stopClose = session.subscribeClose(() => { ... });
```

`CommitPublication` (`src/types.ts:893-906`) = `{ seq: Seq; changes: CommitChange[] }`
where each change is a table write (`conversation` | `entry` | `task` | `submission`) or
`{ type: "document"; record; conversationId; version; value; ops }` / `{ type:
"document.copy"; record; conversationId; source }`.

Commit listeners run **synchronously on the line after adoption**; state/watch user
callbacks run later, off the line. Change order is unspecified (`spec:901`). Host
listeners must not block/call Session APIs; a throw/rejection is reported as
`listener_error` and the others still run. Session-internal listeners run first; their
throw **fails the Session** (`src/session/session.ts:580-591, 770-824`). `subscribeClose`
runs synchronously when close begins, including failure-close, after admission is sealed
(`592-599`).

### 4.7 Cancellation and duration

Admission happens before the callback starts; once admitted, caller cancellation does not
interrupt Storage settlement or undo the commit (`spec:1710-1712`). Cancelling a wait only
cancels that wait (`README.md:73-78`).

An async commit callback **holds the Session mutation line**. Never await models, tools,
processes, network, humans, a nested `session.commit`, or a Session waiter. Reads inside a
commit (`snapshot`, `documentState`, `watchDoc`, `getTask`) may queue on the line and never
resolve; only cache hits return, making bugs intermittent (`spec:5521-5533`).

---

## 5. Document semantics

### 5.1 Scope/lifetime matrix and validation

| Scope | History | Fork | Lifetime | Old values? |
|---|---|---|---|---|
| `session` | — | — | Session; survives reopen | No |
| conversation `latest` | latest | `current`/`initial` | Until retired; reclaimable | No |
| conversation `rewindable` | full | `asOf`/`current`/`initial` | Until retired; history never reclaimed | `snapshotAsOf` |
| `task` | — | never copied | Retires with terminal task | No |

(`spec:1069-1090, 1216-1224`.) Validation (`spec:1214-1229`): positive integer versions;
typed access rejects a token whose scope/history/fork disagrees with the persisted
incarnation (migration cannot reinterpret these); `fork: "asOf"` requires rewindable;
`initial()`/`migrate()` return JSON objects; `checkpointWhen` is **required**; session docs
are current-only and survive reopen; task docs are current-only, never forked, retire with
the task.

### 5.2 Incarnations, access, creation

`DocumentRecord` (`spec:1233-1272`): `id`, `kind`, optional `key`, `createdAt`, optional
`retiredAt`, scope/history/fork. Membership is half-open: `createdAt <= at < retiredAt`;
unretired has no upper bound; create+retire in one commit has an empty lifetime. Retire +
create at one address in one batch makes the new incarnation current at that sequence;
content applies before retirement independent of write-array order (`spec:5273-5284`).

**Only `tx.doc()` creates.** `snapshot`/`snapshotAsOf`/`documentState`/`watchDoc` return
`undefined` for an absent incarnation (`spec:5366-5375`). A missing singleton calls
`initial()`; a missing family member calls `initial(seed)`, and the first acquisition's
seed wins. The first acquisition of an address memoizes before awaiting, so later
acquisitions return the same draft. `retireDoc()` resolves without creating; retiring an
acquired draft persists its final content first. A later `tx.doc()` at a retired address
creates a new incarnation. Task-scoped `tx.doc()` validates against the transaction's
latest candidate task; a terminal candidate rejects access. `snapshot()` returns a
**shareable immutable revision**; `documentState()` a disposable read-only Chord state
bound to one incarnation; `tx.doc()` one revocable Astra overlay (`spec:1276-1423`).

### 5.3 Draft lifecycle

Each loaded document owns one Chord tracker whose `value` is the current immutable
revision (`spec:1424-1460`). Behavior (`spec:1462-1495`):

```
begin transaction: acquire/memoize changes by address; mutate overlay drafts
callback settles: seal; synchronously prepare or abort every change (drafts revoked)
  pending acquisition -> abort open changes, reject, drain and abort it
  callback failed     -> abort every change; persist and publish nothing
  callback succeeded  -> prepare -> immutable revision + Chord Op[]
                         evaluate each write once; Storage.commit atomically on the line
storage succeeds      -> adopt by pointer swap; enqueue revision/ops; listeners capture it
storage fails         -> abort prepared changes; fail the Session; publish nothing
```

Values assigned into a draft are **copied immediately by value** and must be strict JSON.
Chord throws at the offending assignment for `undefined` array elements/nested values,
non-finite numbers, functions, symbols, bigints, accessors, symbol keys, sparse arrays, or
exotic prototypes. Assigning `undefined` to an object property **deletes** it
(`spec:1502-1512`).

A draft read/write or `Tx` op after settlement throws; the draft is revoked
(`spec:1514-1520`).

### 5.4 Bases and checkpoints

Creation and every version transition store a **complete base**. Otherwise
`checkpointWhen(candidateValue, ops, { deltasSinceBase })` decides, evaluated **exactly
once**, after preparation/validation, last during assembly
(`src/session/transaction.ts:860-875`). `deltasSinceBase` counts deltas after the newest
base, excluding this change; it advances per adopted write and resets after a base.
Selection: base if required/predicate true, otherwise a delta with the prepared Chord op
batch (`spec:1540-1590`).

Latest/session/task docs: a base permits **physical reclamation**; rewindable docs: bases
**bound replay but never remove** addressable history. `checkpointWhen: () => false` may
create an **unbounded replay tail** — a definition bug, not a backend heuristic. Storage
does not count bytes, compare to `initial()`, or invent checkpoints. Bound manually with
`info.deltasSinceBase >= 31`; `pi.live` checkpoints when empty
(`src/harness/live.ts:117-125`).

### 5.5 Versions and migrations

```
stored == token -> use value
stored < token  -> migrate(value, storedVersion)
stored > token  -> reject typed access
no migrate      -> reject older stored version
```

(`spec:1592-1600`, `src/documents.ts:179-190`.) `migrate()` is pure and returns a complete
current-version value. Migration is **access-driven** (`tx.doc`, `snapshot`,
`snapshotAsOf`, `documentState`, `watchDoc`); open does not sweep ordinary documents.
Read-only access migrates in memory only; the next `tx.doc()` writes the required current
base. A cached tracker serves only tokens of the version it was materialized for; another
version (e.g. reloaded extension code) drops it and reloads stored state. Migration starts
from a detached stored value; `tx.doc()` stages it in its transaction, so callback failure
persists nothing and later edits coalesce into one base. **Rewindable history is not
rewritten**; values migrate after replay. A fork copies the **stored** value/version, not
a migrated tracker cache. Unaccessed docs and docs with unavailable definitions keep
stored instances/versions/bytes (`spec:1592-1626`).

### 5.6 Forks

A fork points at one visible entry `E` (`spec:1627-1676`). The child includes entries
through `E`; document state at `E` is the **final state of E's commit**.

Each document follows its persisted policy: `asOf` = parent value at `E`'s commit;
`current` = committed parent value when the fork commit runs; `initial` = no copy,
initializer on first child access. `current`/`asOf` copy logically present singletons and
families (unknown definitions and stored versions preserved) as independent instances with
**new IDs and initial bases**; `initial` copies nothing. **Tasks and task documents are
never copied**; session documents stay shared.

Fork copying reads committed stored values, so a transaction that forks **and** writes a
parent `fork: "current"` document rejects; commit the parent change first. Forks stage
backend-side `document.copy` commands with the child record and exact source
incarnation/point; storage materializes the source and persists its stored value/version
as the child's independent initial base (server-side on remote storage). Copies read
committed **pre-batch** source state, independent of write order; a selected source may
not be created/changed/retired in the same batch, and copying is atomic with the
conversation and other mutations.

(`src/session/forks.ts:26-96`, `src/session/transaction.ts:313-348`.)

```ts
const firstEntry = await session.commit(async (tx) => {
  const entry = await tx.appendEntry(chat.id, { kind: "note", data: "hello" });
  (await tx.doc(Notes, chat.id)).text = "after hello";
  return entry;
}, context);

const branch = await session.commit(
  (tx) => tx.forkConversation(chat.id, firstEntry.id, { ownership: { kind: "ownerless" } }),
  context,
);
// branch sees "hello", not later entries; Notes has "after hello" (fork: "asOf")
```

(`test/examples/02-forks.ts:31-54`.)

### 5.7 Absent defaults and observation

A missing document is not an error: `snapshot`/`documentState`/`watchDoc` return
`undefined`. Harness conversations have built-in docs from their creating commit, but
extension docs generally do not; extensions must treat an absent own document as its
default (`README.md:744-748`, `test/examples/11-extension-state.ts:34-56`).
`Conversation.agent()` reads absent `pi.agent` as `{}` and never writes (`spec:820-825`).

**documentState** (`spec:4613-4708`): a hydrated, read-only Chord state bound to one
incarnation; publishes later exact revisions/ops without re-diffing; retirement publishes
`null`; close ends it at the seal, keeping its last value; `dispose()` detaches only that
observation.

**watchDoc** (`spec:4709-4769`): captures the incarnation's immutable revision in O(1) on
the Session line. `watch.value` before `start()` is the acquisition revision; `start()`
installs the sole listener and schedules delivery (never inline). Each callback gets the
exact value and op batch; the watch awaits it before the next callback while commits never
wait. At most **100** pending frames; frame 101 replaces the undelivered suffix with
`[["r", newestValue]]`. Retirement queues `[["r", null]]`, then closes as `retired`.
`stop()` is idempotent and does not abort/join a running callback; listener failure closes
only that watch as `listener_error`.

**Conversation view** (`spec:4770-4820`):

```ts
type ConversationView = {
  conversation: ConversationRecord;
  entries: readonly EntryRecord[];                    // active raw entries
  docs: Readonly<Record<string, JsonObject>>;         // pi.agent/live/inbox/provider/usage
};
```

At most one mount per conversation, built on the Session line from committed state. One
publication touching the conversation → one Chord batch. An appended entry without a head
is a splice at the end; an appended head `H` yields `H` plus non-head entries at/after
`H.head` (others spliced out). Document creation/retirement sets/deletes the `docs` key.
Parent entries through `parent.at` are immutable, so a child mount follows only its own
conversation.

---

## 6. Storage contract and backends

### 6.1 `Storage`

```ts
interface Storage {
  commit(writes, context): Promise<Seq>;
  mintId<I>(): Promise<I>;
  conversation(id, context); scanConversations(query, limit, cursor, context);
  entry(id, context); entry(conversationId, id, context);
  findLatestHeadMarker(conversationId, atOrBeforeEntryId, context);
  scanEntries(query, limit, cursor, context);
  task(id, context); scanTasks(query, limit, cursor, context);
  submission(id, context); scanSubmissions(query, limit, cursor, context);
  submissionByRequest(conversationId, requestId, context);
  findDocument(address, at, context); document(id, at, context);
  scanDocuments(query, limit, cursor, context);
  close(context): Promise<void>;
}
```

(`spec:5083-5211`, `src/types.ts:1179+`.) Storage **trusts** the Session for semantic
validity/ancestry; it enforces atomicity, global ID ownership, immutable
conversation/entry creation, document consistency, and detached values
(`spec:5166-5180`). The Session owns the mutation line; each backend still makes one
admitted batch atomic (`spec:5229-5234`). Errors are final except read-only exemptions
(`spec:5212-5219`).

`document.copy` reads committed pre-batch source state; the source must be alive at the
point and match kind/key/history/fork. A batch may not create/change/retire a selected
source; later changes/reclamation/reopen do not affect the child (`spec:5220-5228`). One
normalized batch: at most one create/change content command per incarnation plus optional
retirement; content before retirement; create+retire stamps both lifetime bounds with the
batch sequence; deltas cannot cross a version boundary — a version transition must be a
base (`spec:5273-5281`).

### 6.2 Cursors, ordering, detached values

```ts
type Page<T, C> = { items: readonly T[]; next?: C };
type Cursor = Readonly<Record<string, JsonValue>>;
type ScanOrder = "ascending" | "descending";
```

Cursors are backend-owned JSON, valid only for the **same scan/storage**. Scans run in
the query's `order`, by ID. A cursor carries its scan order: continuing continues that
order whether the query repeats `order` or omits it, and **rejects the other order**.
Backends must honor `order`; ignoring it silently pages the wrong direction. `limit` is
the max page size (`spec:5224-5236`; `src/storage/scan.ts:15-40`). Entry scans default
descending; conversation/task scans ascending (`spec:5098-5116`).

Commit arguments are **borrowed** until `Storage.commit()` settles; anything retained
after is detached first. Memory copies retained JSON containers; SQLite/JSONL detach
through serialization/decoded indexes. Every read returns detached JSON. Strings may be
shared; mutable arrays/objects may not (`spec:1736-1744`). Memory deliberately simulates
this boundary; it is not defensive validation (`spec:5381-5387`).

### 6.3 Backends

| Backend | Import | Notes |
|---|---|---|
| Memory | `MemoryStorage` (root) | Reference semantics; copies writes/reads; reclaims latest after a base/retirement. Nothing persisted. |
| SQLite | `openNodeSqliteStorage(file, { prefix? })` | One DB file. WAL + `synchronous = NORMAL`: survives process crashes; newest may be lost on power/host failure. |
| JSONL | `openNodeJsonlStorage(dir, context, { fsync? })` | Append-only files; `fsync` flushes sidecars before each marker. Keeps history in memory too; use SQLite for long-running agents. |
| Cloudflare DO | `openDurableObjectSqliteStorage(ctx.storage, { prefix? })` | SQLite storage of one SQLite-backed DO; commits are its transactions. |

(`README.md:757-810`.)

**SQLite.** One SQL transaction = one Session commit (`spec:5389-5392`). Stores table
records, document records, and indexed document bases/deltas by document + commit
sequence. Live task transitions replace one row; terminal tasks stay as small records.
Opening applies pending migrations in one transaction; schema v2 rebuilds the task table
for `sleeping`; a newer-migrated DB is refused by an older version (`spec:5395-5405`,
`src/storage/sqlite/migrations.ts:114-121`). Reads use indexed base-plus-tail ranges.
`SqliteStorage.open(db, { prefix? })` initializes schema, reads `next_id`/`next_seq`, and
owns the database (`src/storage/sqlite/storage.ts:152-183`). `prefix` namespaces
tables/indexes; it must be a SQLite identifier not starting with `sqlite_` (hosts may
reserve more, e.g. `_cf_`). **Changing it does not migrate data** (`README.md:777-786`).

**JSONL** (`spec:5418-5458`):

```
main.jsonl       table writes, document records, one marker per commit
doc-<id>.jsonl   one document incarnation
task-<id>.jsonl  live task replacements
```

Append complete records to affected sidecars → append one main marker listing them →
publish in memory only after the marker succeeds. Every commit uses this; no sidecar fast
path. Without `fsync`, ordinary process-crash consistency only; with `fsync: true`, append
all sidecars, flush each, then append the marker. Ordinary publication does not flush
`main.jsonl`, so an acknowledged tail commit may still vanish, but a surviving marker does
not overtake sidecar data. Before destructive reclamation with `fsync`, `main.jsonl` is
flushed once; if that fails, committed state stays published and reclamation is deferred.

Recovery: remove torn final lines; ignore/remove unconfirmed sidecar tails; apply
confirmed records only; missing required confirmed data is corruption (open fails); any
uncertain append failure **poisons** the backend. Reclamation removes empty sidecars
directly, otherwise temp replacement + rename + invalidate cached fds; `main.jsonl` is not
compacted initially (`src/storage/jsonl/storage.ts:242-287`).

**Cloudflare DO.** `openDurableObjectSqliteStorage(ctx.storage, options)` wraps
`DurableObjectSqliteDatabase` in `SqliteStorage`
(`src/storage/sqlite/cloudflare.ts:10-15`). Adapters on the **same storage object** share
an operation queue; to share the DB with host tables use **one** adapter for both Pi and
host queries (direct storage calls bypass the queue and may be rolled back with a Pi
transaction — `README.md:788-808`). Evictable hosts wake themselves: with `onWake` the
Harness arms no sleep timer and reports `{ active, at? }` whenever `harness.wake()`
changes; the host keeps its alarm and calls `resume()` (`README.md:180-214`).

### 6.4 Ownership, failures, cache

> One process owns a storage at a time; there is no cross-process locking.
> (`README.md:796-797`)

The Session serializes commits **within** a process only. Multi-writer durability needs
external coordination or backend-native serialization (e.g. a Durable Object).
CRDT/offline merge is a non-goal (`spec:5607-5618`).

**A storage error ends the Session** (`spec:5286-5339`): the failing call rejects; later
calls and pending waits reject with `SessionFailed`; watches/streams end `session_failed`;
attached states keep their last value; task invocations get their abort signal;
`onReport` fires once; `closed` settles `{ reason: "failed", error }`. Read-only
exemptions: `StorageRequestError` for an invalid read, and a read cancelled by its caller.
`commit()`/`mintId()` errors are never exempt. A callback that catches a failed read
cannot commit afterwards.

**User code fails only its unit** (`spec:5341-5365`): phase throw → task `faulted`;
`migrate` throw → task blocked `migration_failed`; tool throw → error result; hook throw →
reported/skipped (`beforeTool` blocks); commit callback / `conversationCreated` / `init` /
`initial` / `migrate` / `checkpointWhen` throw → that commit rolls back and rejects;
listener throw → reported, others run. **Session bookkeeping** listeners throwing **fail
the Session** (`spec:5321-5329`).

**Document cache**: loaded documents live in memory as Chord trackers, bounded **by use,
not history**. An unobserved document leaves after `documentRetentionMs` (default 600 000;
`0` drops after use; `Infinity` keeps); an observed one never leaves. Eviction runs on the
mutation line after commits and via a background timer, or only at commits where the host
declines timers (`spec:1679-1695`, `src/session/session.ts:108-200, 600-716`).

---

## 7. Invariants and footguns

### 7.1 The eight invariants (`spec:59-78`)

1. One commit is atomic across all record and document writes.
2. A document update is published only after its storage commit succeeds.
3. All visible progress is durable; no volatile publication path.
4. External effects do not run inside the Session mutation transaction.
5. Entries and IDs are immutable and never reused after a committed write.
6. Drafts are revoked at callback settlement; assigned values are copied by value and
   must be strict JSON.
7. The mutation line is held through storage settlement and adoption; commit/close
   observers run synchronously only to capture immutable state; state/watch user
   callbacks run later.
8. A storage error is fatal; preparation/checkpoint failures occur before admission and
   roll back normally.

### 7.2 Footgun table

| Footgun | Consequence | Citation |
|---|---|---|
| **Detached draft work** | Draft/Tx ops reject after settlement; fire-and-forget mutation before settlement silently joins the tx (unsupported). | `spec:5464-5467` |
| **Read after write** | Table reads after the first table write throw. | `spec:5468-5471` |
| **Long transactions** | Holds the line; awaiting external work stalls all commits. | `spec:5521-5523` |
| **Reads inside a commit** | `snapshot`/`watchDoc`/`documentState`/`getTask` may deadlock; only cache hits return. | `spec:5524-5529` |
| **Checkpoint starvation** | `() => false` grows replay/storage unbounded. | `spec:5534-5537` |
| **Trusted immutable revisions** | Never mutate snapshot/state/watch values; copy first. | `spec:5544-5546` |
| **Watch activation** | Initialize from `watch.value` before `start()`. | `spec:5547-5550` |
| **Buffered watches** | 100-frame cap; overflow collapses intermediates; not an audit stream. | `spec:5551-5556` |
| **Explicit creation** | Only `tx.doc()` creates. | `spec:5366-5375` |
| **Family seeds** | First acquisition's seed wins; later seeds ignored. | `spec:5569-5572` |
| **Wrong fork setting** | `current`/`initial`/`asOf` change product behavior. | `spec:5538-5540` |
| **Schema stability** | Kinds/mount paths are protocol; migration cannot rename a kind. | `spec:5539-5543` |
| **Raw transcript** | View entries ≠ model context; apply a reducer. | `spec:5563-5564` |
| **Reserved `pi.` names** | Collide with built-ins by convention; nothing enforces it. | `spec:5565-5568` |
| **Writing to a busy conversation** | Can misplace system prompt entries; use a write submission. | `spec:5472-5476` |
| **Heads/edits during compaction** | Can be lost or undone by a summary that cuts past them. | `spec:5484-5494` |
| **Large terminal results** | Keep IDs in outcomes; never reference a task doc retired by that outcome. | `spec:5559-5562` |
| **Fatal storage errors** | Retry inside Storage, then reopen; retrying the call cannot succeed. | `spec:5599-5602` |
| **JSONL durability** | Without `fsync`, acknowledged commits may not survive power/host failure. | `spec:5603-5606` |
| **Objects outliving the Harness** | Close Chord objects/links first; closed states keep their last value forever. | `spec:5595-5598` |

### 7.3 Ownership footguns

A task owning live **ordinary** work stays `completing` until it ends; abort runs
bottom-up (`README.md:681-707`). Hook-created work is owned by the asking task. An abort
handler cannot create owned children. `background: true` is a boundary: owned work
survives the parent's abort and does not keep it busy. Task docs retire with the task
(`spec:5496-5519`).

---

## 8. Tutorial-ready snippets

### 1 — Session + commit + conversation

```ts
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession, MemoryStorage } from "@earendil-works/pi-durable";

const context = BACKGROUND_CONTEXT;             // never cancels
const session = createSession(new MemoryStorage());
const chat = await session.commit(
  (tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context,
);
await session.close(context);
```

Writes happen only through `commit`, which resolves with the callback's return value.

### 2 — Atomic multi-write commit

```ts
await session.commit(async (tx) => {
  await tx.appendEntry(chat.id, { kind: "note", data: "hello" });
  (await tx.doc(Notes, chat.id)).text = "after hello";
  await tx.createTask(Summarize, null, {
    ownership: { kind: "conversation" }, conversationId: chat.id,
  });
}, context);
```

Entry, document change, and task persist together or not at all.

### 3 — Define a rewindable conversation document

```ts
import { defineDoc } from "@earendil-works/pi-durable";

const Notes = defineDoc<{ text: string }>({
  kind: "example.notes",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ text: "" }),
  checkpointWhen: () => false,     // required; creation is still a base
});
```

`rewindable` enables `snapshotAsOf`; `fork: "asOf"` makes forks inherit the value at the
fork entry.

### 4 — Latest vs historical read

```ts
const first = await session.commit(async (tx) => {
  const entry = await tx.appendEntry(chat.id, { kind: "note", data: "hello" });
  (await tx.doc(Notes, chat.id)).text = "after hello";
  return entry;
}, context);

await session.commit(async (tx) => {
  await tx.appendEntry(chat.id, { kind: "note", data: "goodbye" });
  (await tx.doc(Notes, chat.id)).text = "after goodbye";
}, context);

await session.snapshot(Notes, chat.id, context);               // "after goodbye"
await session.snapshotAsOf(Notes, chat.id, first.id, context); // "after hello"
```

`snapshotAsOf` selects the document state at the **commit containing** that entry.

### 5 — Context vs raw entries

```ts
const view = await chat.context(context);
console.log(view.entries.map((e) => e.kind));  // raw active transcript
console.log(view.messages);                    // provider-ready messages
console.log(view.head?.kind);                  // "pi.compaction" after a compaction
```

`entries` is for UI reduction; `messages` is for the provider.

### 6 — Watch one document

```ts
const watch = await session.watchDoc(Notes, chat.id, context);
if (watch === undefined) throw new Error("notes are absent");

const delivered = new Promise<void>((resolve) => {
  watch.start(async (value, ops) => { console.log("changed:", value, ops); resolve(); });
});
await session.commit(async (tx) => {
  (await tx.doc(Notes, chat.id)).text = "observed";
}, context);
await delivered;
await watch.stop();
```

`start()` never calls your code inline; frames serialize, and overflow collapses to one
full-value replacement.

### 7 — Persist with SQLite and resume

```ts
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Harness } from "@earendil-works/pi-durable";

const storage = await openNodeSqliteStorage("./session.sqlite", { prefix: "pi_" });
const harness = await Harness.open(storage, { models, registry }, context);
const root = await harness.root(context);   // same root as last time
harness.resume();                            // continue work the last process left
```

`resume()` is idempotent while running and throws after close. Read-only calls never enable
scheduling.

### 8 — Exactly-once submit across a restart

```ts
const first = await root.submit(
  { type: "input", content: "Hello", requestId: "greeting-1" }, context,
);
// after a crash/reopen:
const again = await root.submit(
  { type: "input", content: "Hello", requestId: "greeting-1" }, context,
);
console.log(again.id === first.id); // true
```

`requestId` is conversation-scoped; `harness.submission(id)` reacquires it after a restart.

---

## 9. Interactive demo ideas (vanilla JS)

All run from a **recorded fixture** (`publications.json` + final `ConversationView`).

1. **Commit timeline explorer** — commits (`seq`) on a timeline with change chips; click
   one to see `entry.kind`, `model` vs `data`, document `ops`, task transitions. Teaches:
   one commit = one atomic batch; document ops are deltas; empty batches publish nothing.
2. **Context rewind slider** — scrub entry IDs showing `ContextView.entries`,
   `contributions`, and `messages`; head markers jump the active range, edits show
   `omit`/`replace`. Teaches: history ≠ active transcript ≠ model context.
3. **Document time travel + fork preview** — slider over parent entries using
   `snapshotAsOf` plus the fork's copy; switch `asOf`/`current`/`initial`. Teaches: fork
   policies are product semantics; state at `E` is the final state of E's commit.
4. **Incarnation lifetime inspector** — Gantt chart of `createdAt → retiredAt` per logical
   address; create/retire/recreate shows three bars with distinct IDs. Click for stored
   version/value/`deltasSinceBase`. Teaches: address vs incarnation; half-open membership.
5. **Watch backpressure simulator** — spam commits while a slow consumer processes; frame
   101 collapses the pending suffix into one `[["r", newestValue]]` replacement. Teaches:
   watches converge; they are not audit streams.

---

## 10. Citation index

**README**: concepts `92-102`; persist/resume `113-136`; sleep/wake `138-214`; watch/view
`472-500`; busy conversations `502-536`; reset `537-546`; compaction `548-586`; forks and
owned conversations `625-707`; your own state `724-748`; storage `757-810`; errors
`812-828`.

**Spec**: invariants `46-78`; records/IDs `80-256`; entries/derivation `257-306`; Harness
surface `308-460`; Conversation/Harness `641-734`; root/create `736-767`; creation hook
`768-805`; agent/provider docs `806-876`; document definitions `1069-1231`;
records/lifetimes `1233-1275`; access/signatures `1276-1423`; mutation ownership/drafts
`1424-1539`; bases/checkpoints `1540-1591`; versions `1592-1626`; forks `1627-1676`;
transactions/table rules `1677-1744`; document state/watch/view `4613-4820`; storage
`5083-5284`; failures `5286-5378`; backends `5379-5459`; footguns `5460-5602`.

**Source**: session `src/session/session.ts:76-91, 277-491, 716-824`; transaction
`src/session/transaction.ts:199-300, 350-386, 612-930, 950-968` (checkpoint `860-875`);
forks `src/session/forks.ts:26-96`; context `src/harness/context.ts:19-41, 129-155`;
harness `src/harness/harness.ts:99-176, 360-427`; entry/docs tokens `src/entries.ts:6-34`,
`src/documents.ts:39-207`; storage `src/storage/{memory,scan}.ts` and
`src/storage/{sqlite,jsonl}/*`.

**Examples**: `00-conversation`, `01-documents`, `02-forks`, `03-owned-conversations`,
`04-chord-state`, `05-watches`, `06-harness`, `07-configuration`, `09-context`,
`11-extension-state`, `13-recovery`, `21-late-join`, `25-compaction`
(all under `test/examples/`).

---
