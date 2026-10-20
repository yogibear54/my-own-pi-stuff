# `@earendil-works/pi-durable` — Public API Map

Package: `@earendil-works/pi-durable`, version **1.3.0**, ESM (`"type": "module"`), Node `>=22.19.0`.
Source package root: `packages/durable/`.
All signatures below are copied/adapted from source. `Context` is Chord's context
(`@earendil-works/chord`); `Message`, `Models`, `Usage`, `Tool`, `TSchema`, `Static` come from
`@earendil-works/pi-ai`; `Op`, `JsonValue`, `Draft`, `AttachedReplicatedState`,
`JsonRepresentation` come from `@earendil-works/chord`.

Legend: `?` optional property, `readonly` is preserved as in source, unions are exhaustive
unless marked otherwise. "Internal" means the module exists but is **not** reachable through the
package `exports` map.

---

## 0. Export map (package.json)

| Subpath | Source entry | Public surface |
|---|---|---|
| `.` | `src/index.ts` | Harness, Session, tasks, documents, entries, errors, storage/memory, built-in docs & tasks |
| `./env` | `src/env/index.ts` | `ExecutionEnv` (`FileSystem` + `Shell`), `Result`, errors, reader/watcher types |
| `./env/node` | `src/env/node.ts` | `NodeExecutionEnv`, `NodeWatchOptions` |
| `./codemode` | `src/codemode/index.ts` | `createCodemodeTool`, `createCodemodeExtension`, options/details/types |
| `./tool-search` | `src/tool-search/index.ts` | `createToolSearchTool`, `createToolSearchExtension` |
| `./tools` | `src/tools/index.ts` | `createCodingTools`, `CodingTools`, individual tool factories + option types |
| `./images` | `src/images/index.ts` | `createPhotonImages` |
| `./images/node` | `src/images/node.ts` | `createNodePhotonImages`, `NodePhotonImagesOptions` |
| `./images/cloudflare` | `src/images/cloudflare.ts` | `createCloudflarePhotonImages` |
| `./storage/memory` | `src/storage/memory.ts` | `MemoryStorage`, `PreparedMemoryCommit` |
| `./storage/jsonl` | `src/storage/jsonl/index.ts` | `JsonlStorage`, `JsonlStorageOptions`, corruption/poisoned errors |
| `./storage/jsonl/node` | `src/storage/jsonl/node.ts` | `openNodeJsonlStorage` |
| `./storage/sqlite` | `src/storage/sqlite/index.ts` | `SqliteStorage`, `SqliteStorageOptions`, migrations, DB facade types |
| `./storage/sqlite/node` | `src/storage/sqlite/node.ts` | `openNodeSqliteStorage`, `NodeSqliteStorageOptions` |
| `./storage/sqlite/cloudflare` | `src/storage/sqlite/cloudflare.ts` | `openDurableObjectSqliteStorage` |
| `./testing` | `src/testing/index.ts` | Storage/Env conformance suites, assertions adapter, storage benchmarks |
| `./package.json` | — | metadata |

Note: `src/index.ts` is the only "root" barrel; the subpaths are separate entry points and are
**not** re-exported from the root. Internal-only helpers (`truncate.ts`, `timers.ts`, `search.ts`,
`ids.ts`, `session/observation.ts`, most of `documents.ts`/`session/*`) have no export path.

---

## 1. Package root exports (`packages/durable/src/index.ts`)

### 1.1 Values (runtime)

**Definitions / constructors**

```ts
function defineTask<I, S extends { phase: string }, R, H extends object = object>(
  definition: TaskDefinition<I, S, R, H>,
): Task<I, S, R, H>;
function defineDoc<T extends JsonObject>(definition: /* 4 scope overloads, §6.1 */): DocToken<...>;
function defineDocFamily<T extends JsonObject, I extends JsonValue>(
  definition: /* 4 scope overloads, §6.1 */,
): DocFamilyToken<...>;
function defineEntry<D extends JsonValue = never>(kind: string): Entry<D>;
function defineExtension<Tool extends ToolRegistration = ToolRegistration>(extension: Extension<Tool>): Extension<Tool>;
function defineTool<TParameters extends TSchema, TDetails extends JsonValue = JsonValue>(
  tool: ToolRegistration<TParameters, TDetails>,
): ToolRegistration<TParameters, TDetails>;
function section<Tool extends ToolRegistration = ToolRegistration>(key: string,
  render: PromptSection<Tool>["render"], options?: { readonly tag?: boolean }): PromptSection<Tool>;
function hook<K extends AnyTask>(task: K, handlers: Partial<HooksOf<K>>): HookRegistration;
function wrapTool<Tool extends ToolRegistration>(tool: Tool, wrapper: (tool: Tool) => Tool): Wrap<Tool>;
function wrapSection<Tool extends ToolRegistration = ToolRegistration>(key: string,
  wrapper: (section: PromptSection<Tool>) => PromptSection<Tool>): Wrap<Tool>;
function createRegistry<Tool extends ToolRegistration = ToolRegistration>(): Registry<Tool>;
function createSession(storage: Storage, options?: {
  readonly now?: () => number;
  readonly documentRetentionMs?: number;
  readonly setTimer?: SetTimer;
}): Session;
```

**Harness**

```ts
type Harness = HarnessType;                    // interface Harness extends Session
const Harness: {
  open<Tool extends ToolRegistration>(
    storage: Storage,
    options: HarnessOptions<Tool>,
    context: Context,
  ): Promise<Harness>;
};
```

**Built-in tasks / documents / entries**

```ts
const GenerationTask: Task<GenerationInput, GenerationCheckpoint, GenerationResult, GenerationHooks>;
const ToolTask: Task<ToolTaskInput, ToolTaskCheckpoint, ToolTaskResult, ToolHooks>;
const CompactionTask: Task<CompactionInput, CompactionCheckpoint, CompactionResult, CompactionHooks>;
const AgentDoc: RewindableConversationDocToken<AgentState>;
const LiveDoc: ConversationDocToken<LiveState>;      const InboxDoc: ConversationDocToken<InboxState>;
const ProviderDoc: ConversationDocToken<ProviderState>; const UsageDoc: ConversationDocToken<UsageState>;
const NestedCallDoc: TaskDocFamilyToken<NestedCallState, null>;
const UserEntry: Entry<never>; const AssistantEntry: Entry<never>; const SystemEntry: Entry<never>;
const ResetEntry: Entry<never>; const ToolResultEntry: Entry<{ diagnostics: ToolDiagnostic[] }>;
const CompactionEntry: Entry<{ reason: CompactionReason }>;
```

**Agents / configuration**

```ts
async function configure(tx: Tx, conversationId: ConversationId, change: AgentChange): Promise<void>;

const DEFAULT_RETRY_POLICY:      ConversationRetryPolicy;
const DEFAULT_COMPACTION_POLICY: CompactionPolicy;
const DEFAULT_PROGRESS_POLICY:   ProgressPolicy;
const DEFAULT_RESTART_LIMIT:     5;
```

**Events / telemetry**

```ts
function watchEvents(
  harness: Harness,
  conversationId: ConversationId,
  context: Context,
): Promise<AgentEventStream>;

const DURABLE_TELEMETRY_SCHEMA: /* defineTelemetrySchema(...) result */;
```

**Errors**

```ts
class ReadAfterWrite      extends Error { constructor(method: string); name: "ReadAfterWrite" }
class StorageRequestError extends Error { constructor(message: string); name: "StorageRequestError" }
class SessionFailed       extends Error { constructor(cause: unknown); name: "SessionFailed"; cause: unknown }
class ConversationBusy    extends Error { readonly conversationId: ConversationId;
  constructor(conversationId: ConversationId); name: "ConversationBusy" }
```

**Storage / constants**

```ts
class MemoryStorage implements Storage { /* new MemoryStorage() */ }

const ROOT_CONVERSATION_ID = 1 as ConversationId;

// Internal (not exported): errorMessage(), nativeTimer, hostTimers, idFromNumber,
// seqFromNumber, truncateHead/truncateHeadOf, rankDocuments/tokenize.
```

### 1.2 Types by purpose (all `export type` unless noted)

**Identity & primitives**

```ts
type JsonObject = { [key: string]: JsonValue };
type Id<Kind extends string, Type = unknown> = number & {
  readonly [idBrand]: { readonly kind: Kind; readonly type: Type };
};
type ConversationId = Id<"conversation">;  type EntryId = Id<"entry">;
type TaskId<Result = unknown> = Id<"task", Result>;
type SubmissionId = Id<"submission">;  type DocumentId = Id<"document">;
type Seq = number & { readonly [seqBrand]: "sequence" };
type Page<T, C> = { readonly items: readonly T[]; readonly next?: C };
type Cursor = Readonly<Record<string, JsonValue>>;
type ScanOrder = "ascending" | "descending";
```

The root barrel also re-exports the following names; each is specified in its module section
below. Types: `Task`, `TaskDefinition`, `TaskOptions`, `TaskRuntime`, `TaskState`, `TaskRecord`,
`NextTaskState`, `PhaseHandler`, `RunningTask`, `SettledTask`, `TaskOutcome`, `TaskOutcomeError`,
`TaskOwnership`, `JoinPolicy`, `HookRunner`, `TaskQuery`, `TaskInspection`; `Conversation`,
`ConversationHandle`, `ConversationRecord`, `ConversationCreateOptions`, `ConversationInit`,
`ConversationAbortOptions`, `ConversationWatch`, `ConversationQuery`, `ConversationOwnership`,
`Entry`, `EntryDraft`, `TypedEntry`, `TypedEntryDraft`, `EntryRecord`, `EntryQuery`, `InputEntry`,
`InputSubmissionDraft`, `PromptInput`, `PromptSection`, `ContextView`, `Agent`, `AgentChange`,
`AgentState`, `ModelRef`; `Submission` (interface), `SubmissionDraft`, `SubmissionCreate`,
`SubmissionRecord`, `SubmissionSettlement`, `SubmissionQuery`, `SettledSubmissionRecord`,
`QueueMode`, `UserInput`; `DocDefinition`, `DocFamilyDefinition`, `CommonDocDefinition`,
`DocToken`, `DocFamilyToken`, the four singleton and four family token aliases,
`DocumentSemantics`, `LatestConversationSemantics`, `RewindableConversationSemantics`,
`DocumentRecord`, `DocumentCreate`, `DocumentAddress`, `DocumentContent`, `DocumentCopySource`,
`StoredDocument`, `DocumentPoint`, `DocumentQuery`, `DocumentState`, `DocumentWatch`,
`DocumentObserver`, `DocumentReader`, `DocumentCommitChange`, `CheckpointInfo`, `WatchHandle`,
`WatchEnd`; `Tx`, `CommitChange`, `CommitPublication`, `TableCommitChange`, `StorageWrite`,
`Storage`, `Session`, `SessionEnd`; `Extension`, `ToolRegistration`, `ToolExecutionApi`,
`ToolExecutionResult`, `NestedToolExecutionResult`, `ToolControl`, `ToolDiagnostic`,
`ToolExecutionMode`, `ToolHookCall`, `ToolHooks`, `HookApi`, `HookRegistration`, `HookResult`,
`HooksOf`, `Registry`, `RegistryReader`, `RegistrySnapshot`, `Wrap`, `AnyTask`, `AfterFailedRun`,
`CompactionHooks`, `CompactionPolicy`, `CompactionReason`, `CompactionResult`,
`CompactionSettings`, `GenerationHooks`, `HarnessInspection`, `HarnessOptions`,
`HarnessSettings`, `ProgressPolicy`, `Settings`, `Wake`, `EnvTarget`, `HostCallback`,
`ReportInfo`, `ReportFrom`, `ReportTask`, `SetTimer`; built-in payload types
`CompactionCheckpoint`, `CompactionInput`, `SummaryRequest`, `GenerationCheckpoint`,
`GenerationInput`, `GenerationResult`, `NestedCallState`, `ToolTaskCheckpoint`, `ToolTaskInput`,
`ToolTaskResult`, `InboxItem`, `InboxState`, `LiveState`, `ToolSlot`, `NestedToolSlot`,
`NestedToolSummary`, `CompactionStatus`, `CompactionFailure`, `ProviderState`, `UsageState`,
`TaskGraph`, `TaskGraphNode`, `TaskGraphState`, `TaskGraphWatch`, `AgentEvent`, `AgentEventStream`,
`MessageChange`, `SnapshotEvent`, `ToolEventCall`, `BlockedReason`.

---

## 2. Harness

`Harness` is an interface extending `Session`; the value `Harness` is just `{ open }`.

```ts
interface Harness extends Session {
  resume(): void;
  wake(): Wake;

  root(
    context: Context,
    options?: { readonly agent?: AgentChange; readonly init?: ConversationInit },
  ): Promise<Conversation>;
  conversation(id: ConversationId, context: Context): Promise<Conversation | undefined>;
  createConversation(options: ConversationCreateOptions, context: Context): Promise<Conversation>;

  getTask<R>(id: TaskId<R>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
  inspect(context: Context): Promise<HarnessInspection>;
  submission(id: SubmissionId, context: Context): Promise<Submission | undefined>;
  abortSubmission(
    id: SubmissionId,
    context: Context,
    conversationId?: ConversationId,
  ): Promise<"aborted" | "already_placed" | "settled" | "not_found">;
  abortTask(id: TaskId, context: Context): Promise<"marked" | "terminal">;
  retryTask(id: TaskId, context: Context): Promise<void>;
  waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
  waitForIdle(context: Context): Promise<void>;
  usage(context: Context): Promise<UsageState>;
  taskGraph(context: Context): Promise<AttachedReplicatedState<TaskGraph>>;
  watchTaskGraph(context: Context): Promise<TaskGraphWatch>;
}
```

### 2.1 Lifecycle

`Harness` inherits the whole `Session` surface: `commit`, `close`, `closed`, `subscribeCommits`,
`subscribeClose`, `snapshot`, `snapshotAsOf`, `documentState`, and `watchDoc` (signatures in §6.3
and §8.2). It also owns task scheduling; compaction is admitted per conversation with
`Conversation.compact()`, not on the Harness itself.

| Call | Semantics |
|---|---|
| `Harness.open(storage, options, context)` | Creates `HarnessImpl extends SessionImpl`, validates that the registry holds `BUILTIN_TASKS` (`pi.generation`, `pi.tool`, `pi.compaction`), then reconciles surviving `running` tasks to `pending` (`openTasks`). On failure it closes and rethrows. |
| `close(context)` (from `Session`) | Seals admission, waits for admitted commits, signals/joins task invocations (`beforeClose`), then closes storage. |
| `closed: Promise<SessionEnd>` | `{ reason: "closed" }` or `{ reason: "failed"; error: unknown }`. A failed Session closes itself; reopen to recover. |
| `resume(): void` | Enables scheduling, idempotent, throws after close. `submit`, `compact`, `abort`, `Submission.wait`, `waitForTask`, `waitForIdle` call it implicitly. |
| `wake(): Wake` | `{ active: boolean; at?: number }` from scheduler memory. Answers while paused; does **not** run work. |
| `root(context, options?)` | Returns `ROOT_CONVERSATION_ID` conversation, creating it in one commit when absent. |
| `conversation(id, context)` | Stateless handle or `undefined`; compare handles by `id`. |
| `createConversation({ ownership, agent?, init? }, context)` | Creates with explicitly selected ownership (`{kind:"ownerless"}` or `{kind:"task",taskId}`). |
| `inspect(context)` | Reads live tasks + queued/placed submissions on the Session line; writes nothing, runs no task code. |

### 2.2 Task control

```ts
type TaskInspection = {
  readonly record: TaskRecord<JsonValue, JsonValue, JsonValue>;
  readonly state:
    | { readonly kind: "running" }
    | { readonly kind: "ready"; readonly migrates: boolean }
    | { readonly kind: "waiting"; readonly on: readonly TaskId[] }
    | { readonly kind: "sleeping"; readonly until: number }
    | { readonly kind: "completing" }
    | {
        readonly kind: "blocked";
        readonly reason: "missing_task" | "task_too_old" | "migration_failed" | "restart_limit";
        readonly error?: unknown;
      };
};

type HarnessInspection = {
  readonly scheduling: "paused" | "running" | "closing";
  readonly tasks: readonly TaskInspection[];
  readonly submissions: readonly SubmissionRecord[];  // queued + placed, ID order
};
```

- `abortTask(id)` commits the abort mark, signals/joins an active run, and schedules the abort
  invocation; a task no definition can take settles `orphaned`. Returns `"marked" | "terminal"`.
- `retryTask(id)` clears the restart count and enables scheduling; no-op for a non-parked task,
  rejects for an unknown one.
- `waitForTask(id)` resolves with the terminal receipt; cancelling `context` cancels only the wait.
- `waitForIdle()` waits for every ownerless conversation's ordinary ownership scope.
- `usage()` sums every conversation's committed `pi.usage`; totals only grow.
- `taskGraph()` / `watchTaskGraph()` expose live tasks and ownership edges.

### 2.3 `HarnessOptions`

```ts
type HarnessOptions<Tool extends ToolRegistration = ToolRegistration> = {
  readonly telemetry?: TelemetryContext;
  readonly models: Models | (() => Models);
  readonly registry: RegistryReader<Tool>;
  readonly settings?: HarnessSettings | (() => HarnessSettings | undefined);
  readonly env?: (target: EnvTarget, context: Context)
    => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;
  readonly conversationCreated?: (tx: Tx, conversation: ConversationRecord) => void | Promise<void>;
  readonly now?: () => number;            // default Date.now; one clock per storage
  readonly setTimer?: SetTimer;
  readonly onWake?: (wake: Wake) => void;
  readonly onReport?: (error: unknown, info: ReportInfo) => void;
};

type EnvTarget = {
  readonly conversationId: ConversationId;
  readonly cwd?: string;
  readonly read: DocumentReader;
};

type SetTimer = (
  callback: () => void,
  delayMs: number,
  options: { readonly background: boolean },
) => (() => void) | undefined;

type Wake = { readonly active: boolean; readonly at?: number };
```

### 2.4 `HarnessSettings` → resolved `Settings`

`HarnessSettings` has optional fields: `extensions`, `stream`, `retry`, `compaction`, `progress`,
`toolExecution`, `steeringMode`, `followUpMode`, `contextRetentionMs`, `documentRetentionMs`,
`afterFailedRun`, `restartLimit`. `Settings` is the resolved form: same fields, but `stream`,
`retry`, `compaction`, `progress`, `toolExecution`, `steeringMode`, `followUpMode`,
`contextRetentionMs`, `documentRetentionMs`, `afterFailedRun`, and `restartLimit` are required
(only `extensions` stays optional). Read through getters, never copied.

```ts
type CompactionSettings = Partial<CompactionPolicy> & {
  readonly modelOverrides?: Readonly<Record<string, Partial<CompactionPolicy>>>;  // "provider/modelId"
};
type AfterFailedRun = "keep" | "continue" | "withdraw";
type QueueMode = "all" | "one-at-a-time";
```

Defaults (`resolveSettings`, `agent.ts:65`): retry `{enabled:true,maxRetries:3,baseDelayMs:2000,maxAgentDelayMs:60000}`;
compaction `{enabled:true,reserveTokens:16384,keepRecentTokens:20000,backgroundTokens:32768}`;
progress `{partialIntervalMs:100,outputIntervalMs:100}`; `toolExecution:"parallel"`;
`steeringMode:"one-at-a-time"`; `followUpMode:"one-at-a-time"`;
`contextRetentionMs:600000`; `documentRetentionMs` default 600000; `afterFailedRun:"keep"`;
`restartLimit:5`.

---

## 3. Conversation

```ts
interface Conversation {
  readonly id: ConversationId;

  agent(context: Context): Promise<Agent>;
  configure(change: AgentChange, context: Context): Promise<void>;

  submit(submission: SubmissionDraft, context: Context): Promise<Submission>;
  reset(handoff: string | undefined, context: Context): Promise<void>;
  compact(instructions: string | undefined, context: Context): Promise<TaskId<CompactionResult>>;

  commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
  context(context: Context, options?: { readonly at?: EntryId }): Promise<ContextView>;
  entries(
    query: Omit<EntryQuery, "conversationId">,
    limit: number,
    cursor: Cursor | undefined,
    context: Context,
  ): Promise<Page<EntryRecord, Cursor>>;
  fork(at: EntryId, options: ConversationCreateOptions, context: Context): Promise<Conversation>;

  abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
  waitForIdle(context: Context): Promise<void>;

  viewState(context: Context): Promise<AttachedReplicatedState<ConversationView>>;
  watch(context: Context): Promise<ConversationWatch>;
}
```

Notes: `agent()` resolves committed `pi.agent` against the current registry/settings;
`configure()` is a `Session.commit` applying one `AgentChange`; `submit()` admits durably (busy
⇒ queue in `pi.inbox`, except a `kind`+`data`-only write, which appends at once);
`reset(handoff?)` admits a `pi.reset` write with `head: "self"`; `compact()` returns its task ID
and places the summary through a write submission; `context({at})` is the view `fork(at)` would
start with; `entries()` is fork-aware (default `descending`); `fork()` creates a child at a
visible entry; `abort()` withdraws queued inputs and waits for the ordinary scope to idle
(`{background:true}` crosses background boundaries); `viewState()` is disposable read-only Chord
state, `watch()` an exact-frame watch.

```ts
type ConversationRecord = {
  readonly id: ConversationId;
  readonly parent?: { readonly conversationId: ConversationId; readonly at: EntryId };
  readonly owner?: { readonly conversationId: ConversationId; readonly taskId: TaskId };
};
type ConversationCreateOptions = { readonly ownership: ConversationOwnership;
  readonly agent?: AgentChange; readonly init?: ConversationInit };
type ConversationInit = (tx: Tx, conversationId: ConversationId) => void | Promise<void>;
type ConversationOwnership = { readonly kind: "ownerless" } | { readonly kind: "task"; readonly taskId: TaskId };
type ConversationAbortOptions = { readonly background?: boolean };
type ConversationWatch = WatchHandle<ConversationView>;

type ContextView = {
  readonly head: EntryRecord | undefined;
  readonly entries: readonly EntryRecord[];
  readonly contributions: readonly (readonly Message[])[];
  readonly messages: readonly Message[];
};
type ConversationView = {
  readonly conversation: ConversationRecord;
  readonly entries: readonly EntryRecord[];
  readonly docs: Readonly<Record<string, JsonObject>>;  // pi.agent/live/inbox/provider/usage
};
```

### 3.1 `Agent`, `AgentState`, `AgentChange`

```ts
type ModelRef = { readonly provider: string; readonly modelId: string };

type AgentState = {
  model?: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  extensions?: string[] | { add?: string[]; remove?: string[] };
  tools?: string[] | { remove: string[] };
  modelTools?: string[] | { remove?: string[]; add?: string[] };
  instructions?: string;
  cwd?: string;
};

type AgentChange = {
  readonly model?: ModelRef | null;
  readonly thinkingLevel?: ModelThinkingLevel | null;
  readonly extensions?: readonly Extension[]
    | { readonly add?: readonly Extension[]; readonly remove?: readonly Extension[] }
    | null;
  readonly tools?: readonly ToolRegistration[] | { readonly remove: readonly ToolRegistration[] } | null;
  readonly modelTools?: readonly ToolRegistration[]
    | { readonly remove?: readonly ToolRegistration[]; readonly add?: readonly ToolRegistration[] }
    | null;
  readonly instructions?: string | null;
  readonly cwd?: string | null;
};

type Agent<Tool extends ToolRegistration = ToolRegistration> = {
  readonly model?: ModelRef;
  readonly thinkingLevel: ModelThinkingLevel;
  readonly extensions: readonly Extension<Tool>[];
  readonly tools: readonly Tool[];      // offered to the model, in order
  readonly callable: readonly Tool[];   // resolvable by executeTool()
  readonly deferred: readonly Tool[];   // enabled, model-callable, not offered yet
  readonly sections: readonly PromptSection<Tool>[];
  readonly instructions?: string;
  readonly cwd?: string;
};
```

`AgentChange` rule: a present field replaces the stored value; `null` clears it; `undefined`
changes nothing. Fields accept objects (tools/extensions) and are stored by **name**.

`Conversation` has **no** `entry()` method: read one entry with
`conversation.commit((tx) => tx.entry(id))`, `tx.entry(token, id)`, or (inside work)
`TaskRuntime.entry()` / `ToolExecutionApi` reads. `Conversation.commit()` does accept a bound
transaction, so `tx.createTask()` there defaults to this conversation.

---

## 4. Submission

```ts
interface Submission {
  readonly id: SubmissionId;
  status(context: Context): Promise<SubmissionRecord>;
  wait(context: Context): Promise<SettledSubmissionRecord>;
  abort(context: Context): Promise<"aborted" | "already_placed" | "settled">;
}

type SettledSubmissionRecord = SubmissionRecord & {
  readonly status: "done" | "unanswered";
};
```

### 4.1 Drafts

```ts
type UserInput = UserMessage["content"];

type InputEntry = { readonly kind: string; readonly data?: JsonValue }; // kind must not start with "pi."

type SubmissionDraft = { readonly requestId?: string } & (
  | {
      readonly type: "input";
      readonly content: UserInput;
      readonly whenBusy?: "steer" | "followUp" | "reject";
      readonly entry?: InputEntry;
    }
  | {
      readonly type: "write";
      readonly entry: EntryDraft;
      readonly content?: never;
      readonly whenBusy?: never;
    }
);

type InputSubmissionDraft = Extract<SubmissionDraft, { readonly type: "input" }>;
```

### 4.2 Records (durable lifecycle)

```ts
type SubmissionRecord =
  | ({ trace?: TelemetryCarrier; id: SubmissionId; conversationId: ConversationId; requestId?: string;
       type: "input" } & (
      | { status: "queued"; entry?: never; answer?: never; reason?: never; detail?: never }
      | { status: "placed"; entry: EntryId; answer?: never; reason?: never; detail?: never }
      | { status: "done"; entry: EntryId; answer: EntryId; reason?: never; detail?: never }
      | { status: "unanswered"; entry?: EntryId; answer?: never; reason: string; detail?: JsonValue }
    ))
  | ({ trace?: TelemetryCarrier; id: SubmissionId; conversationId: ConversationId; requestId?: string;
       type: "write" } & (
      | { status: "queued"; entry?: never; answer?: never; reason?: never; detail?: never }
      | { status: "done"; entry: EntryId; answer?: never; reason?: never; detail?: never }
      | { status: "unanswered"; entry?: never; answer?: never; reason: string; detail?: JsonValue }
    ));

type SubmissionSettlement =
  | { readonly status: "done"; readonly answer: EntryId }
  | { readonly status: "unanswered"; readonly reason: string; readonly detail?: JsonValue };

type SubmissionCreate = /* SubmissionRecord without "id", per union member */;
type SubmissionQuery = {
  readonly conversationId?: ConversationId;
  readonly status?: SubmissionRecord["status"];
  readonly order?: ScanOrder;
};
```

Status transitions: `queued → placed → done` for inputs, `queued → done` for writes, terminal
`unanswered` with `reason` (e.g. `aborted`, `stale`, `run_failed`, `restart`). `abort()` results:
`"aborted"` (withdrawn), `"already_placed"` (too late), `"settled"` (terminal).

---

## 5. Task APIs

### 5.1 Definition

```ts
function defineTask<I, S extends { phase: string }, R, H extends object = object>(
  definition: TaskDefinition<I, S, R, H>,
): Task<I, S, R, H>;

type TaskDefinition<I, S extends { phase: string }, R, H extends object> = {
  readonly name: string;       // TaskRecord.kind
  readonly version: number;
  initial(input: I): S;
  readonly phases: { readonly [P in S["phase"]]: PhaseHandler<I, Extract<S, { phase: P }>, S, R, H> };
  abort(task: RunningTask<I, S, R>, runtime: TaskRuntime<I, S, R, H>, context: Context): Promise<void>;
  migrate?(input: JsonValue, checkpoint: JsonValue, fromVersion: number): { input: I; checkpoint: S };
  readonly hooks?: H;
};

type PhaseHandler<I, P, S, R, H extends object> = (
  task: RunningTask<I, P, R>,           // narrowed to the phase's checkpoint
  runtime: TaskRuntime<I, S, R, H>,
  context: Context,
) => Promise<void>;

interface Task<I, S extends { phase: string }, R, H extends object> {
  readonly definition: TaskDefinition<I, S, R, H>;
}

type RunningTask<I, S, R> = TaskRecord<I, S, R> & {
  readonly state: Extract<TaskState<S, R>, { readonly status: "running" }>;
};
```

### 5.2 Creation

```ts
type TaskOptions = {
  readonly trace?: TelemetryCarrier | "root";
  readonly links?: readonly TelemetryCarrier[];
  readonly ownership: TaskOwnership;              // required
  readonly conversationId?: ConversationId;
  readonly background?: boolean;
  readonly abandonOnRestart?: boolean;
};

type TaskOwnership = { readonly kind: "conversation" } | { readonly kind: "task"; readonly taskId: TaskId };

// Session transaction
createTask<I, S extends { phase: string }, R, H extends object>(
  task: Task<I, S, R, H>,
  input: I,
  options: TaskOptions,
): Promise<TaskId<R>>;
```

`tx.createTask()` defaults `conversationId` to the owning task's conversation, or the
transaction's bound conversation; it is required for conversation-owned tasks created by Session
commits that are not bound to a conversation. `ToolExecutionApi.createTask()` omits
`conversationId` and defaults child tasks of non-replay-safe tools to `abandonOnRestart`.

### 5.3 Runtime

```ts
interface TaskRuntime<I, S, R, H extends object> extends DocumentObserver, DocumentReader {
  readonly taskId: TaskId<R>;
  readonly conversationId: ConversationId;
  readonly signal: AbortSignal;
  readonly registry: RegistrySnapshot;
  readonly settings: Settings;
  readonly models: Models;
  readonly hooks: HookRunner<H>;

  agent(context: Context): Promise<Agent>;
  env(context: Context): Promise<ExecutionEnv | undefined>;

  commit(
    change: (
      tx: Tx,
      current: RunningTask<I, S, R>,
    ) => NextTaskState<S, R> | undefined | Promise<NextTaskState<S, R> | undefined>,
    context: Context,
  ): Promise<void>;

  memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
  memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;

  getTask<T>(id: TaskId<T>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, T> | undefined>;
  waitForTask<T>(id: TaskId<T>, context: Context): Promise<SettledTask<T>>;
  abortOwned(id: TaskId, context: Context): Promise<void>;
  ownedTasks(context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue>[]>;
  outcomes<T>(ids: readonly TaskId<T>[], context: Context): Promise<TaskOutcome<T>[]>;
  conversation(id: ConversationId, context: Context): Promise<ConversationHandle | undefined>;

  entry(id: EntryId, context: Context): Promise<EntryRecord | undefined>;
  entry<D extends JsonValue>(token: Entry<D>, id: EntryId, context: Context): Promise<TypedEntry<D> | undefined>;
  context(conversationId: ConversationId, context: Context, options?: { readonly at?: EntryId }): Promise<ContextView>;

  now(): number;
  setTimer(callback: () => void, delayMs: number): () => void;
  report(error: unknown, from?: ReportFrom): void;
  sleepUntil(until: number, checkpoint: S, context: Context): Promise<void>;

  // inherited from DocumentReader / DocumentObserver:
  // snapshot(...), snapshotAsOf(...), watchDoc(...)
}

interface HookRunner<H extends object> {
  each<K extends keyof H>(
    name: K,
    invoke: (handler: NonNullable<H[K]>) => void | Promise<void>,
  ): Promise<void>;
}
```

Every runtime operation rejects once the invocation ends; watches/timers acquired through it stop
at invocation end.

### 5.4 State, record, outcome

```ts
type TaskState<S, R> =
  | { readonly status: "pending";  readonly checkpoint: S; readonly outcome?: never }
  | { readonly status: "running";  readonly checkpoint: S; readonly outcome?: never }
  | { readonly status: "waiting";  readonly checkpoint: S; readonly on: readonly TaskId[];
      readonly policy: JoinPolicy; readonly outcome?: never }
  | { readonly status: "sleeping"; readonly checkpoint: S; readonly until: number; readonly outcome?: never }
  | { readonly status: "completing"; readonly checkpoint?: never; readonly outcome: TaskOutcome<R> }
  | { readonly status: "terminal";   readonly checkpoint?: never; readonly outcome: TaskOutcome<R> };

type NextTaskState<S, R> = Extract<
  TaskState<S, R>,
  { readonly status: "running" | "waiting" | "sleeping" | "terminal" }
>;

type JoinPolicy = "failFast" | "allSettled";

type TaskOutcome<R> =
  | { readonly status: "completed"; readonly result: R; readonly error?: never; readonly reason?: never }
  | { readonly status: "failed";    readonly error: TaskOutcomeError; readonly result?: R; readonly reason?: never }
  | { readonly status: "aborted";   readonly reason?: string; readonly result?: R; readonly error?: never }
  | { readonly status: "orphaned";  readonly reason: string; readonly result?: never; readonly error?: never }
  | { readonly status: "faulted";   readonly error: TaskOutcomeError; readonly result?: never; readonly reason?: never };

type TaskOutcomeError = { readonly message: string; readonly detail?: JsonValue };

type TaskRecord<I, S, R> = {
  readonly trace?: TelemetryCarrier;
  readonly links?: readonly TelemetryCarrier[];
  readonly id: TaskId<R>;
  readonly conversationId: ConversationId;
  readonly kind: string;
  readonly version: number;
  readonly input: I;
  readonly owner?: TaskId;
  readonly background: boolean;
  readonly abortRequested: boolean;
  readonly abortReason?: "restart";
  readonly abandonOnRestart?: true;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly restarts?: number;
} & (
  | {
      readonly state: Extract<TaskState<S, R>,
        { readonly status: "pending" | "running" | "waiting" | "sleeping" }>;
      readonly memos?: Readonly<Record<string, JsonValue>>;
    }
  | {
      readonly state: Extract<TaskState<S, R>, { readonly status: "completing" | "terminal" }>;
      readonly memos?: never;
    }
);

type SettledTask<R> = TaskRecord<JsonValue, JsonValue, R> & {
  readonly state: Extract<TaskState<JsonValue, R>, { readonly status: "terminal" }>;
};

type TaskQuery = {
  readonly conversationId?: ConversationId;
  readonly kind?: string;
  readonly status?: TaskState<JsonValue, JsonValue>["status"];
  readonly abortRequested?: boolean;
  readonly background?: boolean;
  readonly order?: ScanOrder;
};
```

Lifecycle: `pending → running → (running | waiting | sleeping | completing | terminal)`.
Returning `terminal` from `commit()` is stored as `completing` while ordinary owned work below is
still live; a `waiting` state carries `on` + `policy`; `sleeping` carries `until` on the Harness
clock. `abort`, `fault`, `orphan` are terminal outcomes; `completing` drains owned work first.

Blocked reasons (scheduler-level, not state): `"missing_task" | "task_too_old" | "migration_failed" | "restart_limit"`.

### 5.5 Built-in task shapes

```ts
// ToolTask, name "pi.tool", version 2
type ToolTaskInput =
  | { kind: "model"; assistant: EntryId; callId: string }
  | { kind: "nested"; parent: TaskId; parentCallId: string; key: string; call: ToolCall; progress?: false };

type ToolTaskCheckpoint =
  | { phase: "call" }
  | { phase: "execute"; arguments: JsonObject; replay: "safe" | "unsafe" };

type ToolTaskResult = { kind: "model"; entryId: EntryId; control?: ToolControl } | { kind: "nested" };

// GenerationTask, name "pi.generation", version 1
type GenerationInput = Record<string, never>;
type GenerationResult = { entryId: EntryId };
type GenerationCheckpoint =
  | { phase: "prepare"; attempt: number; compacted?: TaskId<CompactionResult>; overflow?: string; threshold?: true }
  | { phase: "request"; attempt: number; compacted?: TaskId<CompactionResult>; model: ModelRef;
      thinkingLevel: ModelThinkingLevel; streamOptions: ConversationStreamOptions; cutoff: EntryId }
  | { phase: "retry"; attempt: number; compacted?: TaskId<CompactionResult>; until: number }
  | { phase: "poll"; attempt: number; compacted?: TaskId<CompactionResult>; model: ModelRef; cutoff: EntryId;
      handle: DeferredHandle; pollAt: number }
  | { phase: "tools"; assistant: EntryId; tools: TaskId<ToolTaskResult>[]; pending: string[] };

// CompactionTask, name "pi.compaction", version 1
type CompactionInput = { reason: CompactionReason; instructions?: string };
type CompactionResult = { entryId?: EntryId; submissionId?: SubmissionId };
type CompactionCheckpoint =
  | { phase: "select" }
  | ({ phase: "summarize" } & SummaryRequest)
  | ({ phase: "retry"; until: number } & SummaryRequest);

type SummaryRequest = { attempt: number; model: ModelRef; thinkingLevel: ModelThinkingLevel;
  streamOptions: ConversationStreamOptions; maxTokens: number; tail: EntryId; firstKept: EntryId };
```

`NestedCallDoc` family member key = nested call key; state `{ taskId?: TaskId<ToolTaskResult>;
result?: JsonRepresentation<NestedToolExecutionResult> }`.

---

## 6. Document APIs

### 6.1 Definitions and tokens

```ts
type CheckpointInfo = { readonly deltasSinceBase: number };

type CommonDocDefinition<T extends JsonObject> = {
  readonly kind: string;
  readonly version: number;          // must be a positive integer
  initial(): T;
  migrate?(value: JsonObject, fromVersion: number): T;
  checkpointWhen(value: Readonly<T>, ops: readonly Op[], info: CheckpointInfo): boolean;
};

type DocDefinition<T extends JsonObject> = CommonDocDefinition<T> & DocumentSemantics;

type DocFamilyDefinition<T extends JsonObject, I extends JsonValue> =
  Omit<CommonDocDefinition<T>, "initial"> & DocumentSemantics & {
    readonly family: true;
    initial(seed: I): T;
  };

type DocumentSemantics =
  | { readonly scope: "session"; readonly history?: never; readonly fork?: never }
  | { readonly scope: "conversation"; readonly history: "latest";
      readonly fork: "current" | "initial" }
  | { readonly scope: "conversation"; readonly history: "rewindable";
      readonly fork: "asOf" | "current" | "initial" }
  | { readonly scope: "task"; readonly history?: never; readonly fork?: never };

interface DocToken<T extends JsonObject, D extends DocDefinition<T>> {
  readonly definition: D;
  readonly [docType]?: T;             // phantom type carrier
}
interface DocFamilyToken<T extends JsonObject, I extends JsonValue, D extends DocFamilyDefinition<T, I>> {
  readonly definition: D;
  readonly [docType]?: T;
}
```

There are **no standalone `DocScope`/`History`/`Fork` aliases** in the source. The concrete
semantics are encoded in `DocumentSemantics` and the scope-specific token aliases:

```ts
type SessionDocToken<T>                 = DocToken<T, CommonDocDefinition<T> & { scope: "session" }>;
type ConversationDocToken<T>            = DocToken<T, CommonDocDefinition<T> & (Latest | Rewindable)>;
type RewindableConversationDocToken<T>  = DocToken<T, CommonDocDefinition<T> & Rewindable>;
type TaskDocToken<T>                    = DocToken<T, CommonDocDefinition<T> & { scope: "task" }>;

type SessionDocFamilyToken<T, I>                 = DocFamilyToken<T, I, DocFamilyDefinition<T, I> & { scope: "session" }>;
type ConversationDocFamilyToken<T, I>            = DocFamilyToken<T, I, DocFamilyDefinition<T, I> & (Latest | Rewindable)>;
type RewindableConversationDocFamilyToken<T, I>  = DocFamilyToken<T, I, DocFamilyDefinition<T, I> & Rewindable>;
type TaskDocFamilyToken<T, I>                    = DocFamilyToken<T, I, DocFamilyDefinition<T, I> & { scope: "task" }>;
```

`defineDoc` overloads (selection is by the definition's `scope` / `history` / `fork` literals):

```ts
function defineDoc<T extends JsonObject>(
  definition: CommonDocDefinition<T> & { readonly scope: "session" },
): SessionDocToken<T>;
function defineDoc<T extends JsonObject>(
  definition: CommonDocDefinition<T> & { readonly scope: "conversation"; readonly history: "latest";
    readonly fork: "current" | "initial" },
): ConversationDocToken<T>;
function defineDoc<T extends JsonObject>(
  definition: CommonDocDefinition<T> & { readonly scope: "conversation"; readonly history: "rewindable";
    readonly fork: "asOf" | "current" | "initial" },
): RewindableConversationDocToken<T>;
function defineDoc<T extends JsonObject>(
  definition: CommonDocDefinition<T> & { readonly scope: "task" },
): TaskDocToken<T>;
```

`defineDocFamily` has the same four overloads with `FamilyInput<T, I>` (`family: true`,
`initial(seed: I)`).

Validation at definition time: `version` must be a safe integer `>= 1`, else `TypeError`
(`documents.ts:95-99`). At read time, `checkRecordScope()` rejects a token whose persisted
scope/history/fork disagrees (`TypeError`), and `checkRecordVersion()` rejects a newer stored
version or a missing `migrate()` for an older one.

### 6.2 Transaction creation / retirement (`Tx`)

```ts
interface Tx {
  conversation(id: ConversationId): Promise<ConversationRecord | undefined>;
  entry(id: EntryId): Promise<EntryRecord | undefined>;
  entry<D extends JsonValue>(token: Entry<D>, id: EntryId): Promise<TypedEntry<D> | undefined>;
  task(id: TaskId): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined>;

  scanConversations(query: ConversationQuery, limit: number, cursor?: Cursor): Promise<Page<ConversationRecord, Cursor>>;
  scanEntries(query: EntryQuery, limit: number, cursor?: Cursor): Promise<Page<EntryRecord, Cursor>>;
  latestHeadMarker(conversationId: ConversationId): Promise<(EntryRecord & { readonly head: EntryId }) | undefined>;
  scanTasks(query: TaskQuery, limit: number, cursor?: Cursor): Promise<Page<TaskRecord<...>, Cursor>>;
  submissionByRequest(conversationId: ConversationId, requestId: string): Promise<SubmissionRecord | undefined>;

  createConversation(options: { readonly ownership: ConversationOwnership }): Promise<ConversationRecord>;
  forkConversation(parentConversationId: ConversationId, at: EntryId,
    options: { readonly ownership: ConversationOwnership }): Promise<ConversationRecord>;
  appendEntry(conversationId: ConversationId, value: EntryDraft): Promise<EntryRecord>;
  appendEntry<D extends JsonValue>(token: Entry<D>, conversationId: ConversationId,
    value: TypedEntryDraft<NoInfer<D>>): Promise<TypedEntry<D>>;
  createTask<I, S extends { phase: string }, R, H extends object>(
    task: Task<I, S, R, H>, input: I, options: TaskOptions): Promise<TaskId<R>>;
  createSubmission(create: SubmissionCreate): Promise<SubmissionRecord>;
  settleSubmission(id: SubmissionId, settlement: SubmissionSettlement): void;
  placeSubmission(id: SubmissionId, entry: EntryId): void;

  doc<T extends JsonObject>(token: SessionDocToken<T>): Promise<Draft<T>>;
  doc<T extends JsonObject>(token: ConversationDocToken<T>, conversationId: ConversationId): Promise<Draft<T>>;
  doc<T extends JsonObject>(token: TaskDocToken<T>, taskId: TaskId): Promise<Draft<T>>;
  doc<T extends JsonObject, I extends JsonValue>(token: SessionDocFamilyToken<T, I>, key: string, seed: I): Promise<Draft<T>>;
  doc<T extends JsonObject, I extends JsonValue>(token: ConversationDocFamilyToken<T, I>,
    conversationId: ConversationId, key: string, seed: I): Promise<Draft<T>>;
  doc<T extends JsonObject, I extends JsonValue>(token: TaskDocFamilyToken<T, I>,
    taskId: TaskId, key: string, seed: I): Promise<Draft<T>>;

  retireDoc<T extends JsonObject>(token: SessionDocToken<T>): Promise<void>;
  retireDoc<T extends JsonObject>(token: ConversationDocToken<T>, conversationId: ConversationId): Promise<void>;
  retireDoc<T extends JsonObject>(token: TaskDocToken<T>, taskId: TaskId): Promise<void>;
  retireDoc<T extends JsonObject, I extends JsonValue>(token: SessionDocFamilyToken<T, I>, key: string): Promise<void>;
  retireDoc<T extends JsonObject, I extends JsonValue>(token: ConversationDocFamilyToken<T, I>,
    conversationId: ConversationId, key: string): Promise<void>;
  retireDoc<T extends JsonObject, I extends JsonValue>(token: TaskDocFamilyToken<T, I>,
    taskId: TaskId, key: string): Promise<void>;
}
```

`tx.doc()` creates the incarnation with `initial()` (singleton) or `initial(seed)` (absent family
member) and returns a mutable Chord `Draft`. Reads inside a commit must precede the first **table**
write (see `ReadAfterWrite`).

### 6.3 Session observation

```ts
type DocumentPoint = Seq | "current";

type DocumentState<T extends JsonObject> = AttachedReplicatedState<Readonly<T> | null>;
type DocumentWatch<T extends JsonObject>  = WatchHandle<Readonly<T> | null>;

type WatchEnd =
  | { readonly reason: "stopped" | "cancelled" | "session_closed" | "retired" }
  | { readonly reason: "listener_error"; readonly error: Error }
  | { readonly reason: "session_failed"; readonly error: unknown };

interface WatchHandle<T> {
  readonly value: T;
  start(listener: (value: T, ops: readonly Op[], context: Context) => Promise<void>): void;
  stop(): Promise<WatchEnd>;
  readonly closed: Promise<WatchEnd>;
}

template WatchHandle: DocumentWatch<T> = WatchHandle<Readonly<T> | null>
```

`Session` overloads (all never create; `undefined` when absent). The six arities are, in order:
singleton session; singleton conversation (+`conversationId`); singleton task (+`taskId`); family
session (+`key`); family conversation (+`conversationId`, `key`); family task (+`taskId`, `key`).
Every one takes `context` last.

```ts
snapshot<T>(...): Promise<Readonly<T> | undefined>;                 // 6 arities
snapshotAsOf<T>(token: RewindableConversationDocToken<T>, conversationId, at: EntryId, context);
snapshotAsOf<T, I>(token: RewindableConversationDocFamilyToken<T, I>, conversationId, key, at, context);
documentState<T>(...): Promise<DocumentState<T> | undefined>;      // same 6 arities
watchDoc<T>(...): Promise<DocumentWatch<T> | undefined>;           // same 6 arities
```

`DocumentReader = Pick<Session, "snapshot" | "snapshotAsOf">`;
`DocumentObserver` is the six `watchDoc` overloads. Both are mixed into `TaskRuntime`,
`ToolExecutionApi`, `HookApi` (reader only), and `PromptInput.read`.

### 6.4 Built-in document definitions

| Token | kind | scope | history / fork | `checkpointWhen` |
|---|---|---|---|---|
| `AgentDoc` | `pi.agent` | conversation | rewindable / `asOf` | always |
| `LiveDoc` | `pi.live` | conversation | latest / `initial` | no generation and no running tool/nested slot |
| `InboxDoc` | `pi.inbox` | conversation | latest / `initial` | `items.length === 0` |
| `ProviderDoc` | `pi.provider` | conversation | latest / `initial` | always |
| `UsageDoc` | `pi.usage` | conversation | latest / `initial` | always |
| `NestedCallDoc` | `pi.tool.nested-call` | task (family) | — | never (retires with task) |
| `CodemodeStoreDoc` | `pi.codemode.store` | conversation | rewindable / `asOf` | `deltasSinceBase >= 64` |

`ProviderState = { sessionId: string }` (UUIDv7, fresh per fork).
`UsageState = { models: Record<string, JsonRepresentation<Usage>>; tools: Record<string, ...> }`.
`InboxState = { items: InboxItem[] }`; `LiveState` holds `run`, `generation`, `tools`,
`nestedTools`, `compactions`, `compactionFailure`.

### 6.5 Record shapes

```ts
type DocumentRecord = {
  readonly id: DocumentId; readonly kind: string; readonly key?: string;
  readonly createdAt: Seq; readonly retiredAt?: Seq;
} & (
  | { readonly scope: { readonly kind: "session" } }
  | ({ readonly scope: { readonly kind: "conversation"; readonly conversationId: ConversationId } } & (
      | { readonly history: "latest"; readonly fork: "current" | "initial" }
      | { readonly history: "rewindable"; readonly fork: "asOf" | "current" | "initial" }
    ))
  | { readonly scope: { readonly kind: "task"; readonly taskId: TaskId } }
);
type DocumentCreate = /* DocumentRecord without createdAt/retiredAt */;
type DocumentAddress = { readonly kind: string; readonly scope: DocumentRecord["scope"]; readonly key?: string };
type DocumentQuery = { readonly scope: DocumentRecord["scope"]; readonly at: DocumentPoint; readonly kind?: string };
type DocumentContent = { readonly version: number } & (
  | { readonly kind: "base"; readonly value: JsonObject }
  | { readonly kind: "delta"; readonly ops: readonly Op[] });
type DocumentCopySource = { readonly id: DocumentId; readonly at: DocumentPoint };
type StoredDocument = { readonly record: DocumentRecord; readonly version: number;
  readonly value: JsonObject; readonly deltasSinceBase: number };
```

---

## 7. Extension / tool APIs

### 7.1 Extensions, sections, hooks, wraps

```ts
interface Extension<Tool extends ToolRegistration = ToolRegistration> {
  readonly name: string;
  readonly tools?: readonly Tool[];
  readonly sections?: readonly PromptSection<Tool>[];
  readonly hooks?: readonly HookRegistration[];
  readonly wraps?: readonly Wrap<Tool>[];
  readonly tasks?: readonly AnyTask[];     // resolved by name for every task
}

type HookRegistration = { readonly task: string; readonly handlers: object };

type Wrap<Tool extends ToolRegistration = ToolRegistration> =
  | { readonly tool: string; wrap(tool: Tool): Tool }
  | { readonly section: string; wrap(section: PromptSection<Tool>): PromptSection<Tool> };

type PromptSection<Tool extends ToolRegistration = ToolRegistration> = {
  readonly key: string;
  render(input: PromptInput<Tool>, context: Context): string | undefined | Promise<string | undefined>;
  readonly tag?: boolean;                  // default true: <key>…</key>
};

type PromptInput<Tool extends ToolRegistration = ToolRegistration> = {
  readonly conversationId: ConversationId;
  readonly agent: Agent<Tool>;
  readonly env: ExecutionEnv | undefined;
  readonly shown: Readonly<Record<string, string>>;
  readonly read: DocumentReader;
};

type HooksOf<K> = K extends Task<infer _I, infer _S, infer _R, infer H> ? H : never;
type HookResult<T> = T | undefined | Promise<T | undefined>;
```

Registry:

```ts
interface RegistrySnapshot<Tool extends ToolRegistration = ToolRegistration> {
  installed(): readonly Extension<Tool>[];
  extension(name: string): Extension<Tool> | undefined;
  tools(): readonly { readonly extension: Extension<Tool>; readonly tool: Tool }[];
  sections(): readonly { readonly extension: Extension<Tool>; readonly section: PromptSection<Tool> }[];
  tasks(): readonly AnyTask[];
  task(name: string): AnyTask | undefined;
}

interface RegistryReader<Tool extends ToolRegistration = ToolRegistration> {
  snapshot(): RegistrySnapshot<Tool>;
  subscribe(listener: () => void): () => void;
}

interface Registry<Tool extends ToolRegistration = ToolRegistration> extends RegistryReader<Tool> {
  install(extension: Extension<Tool>): void;
  uninstall(extension: Extension): void;
}
```

`createRegistry()` starts with only the three built-in tasks. `install()` validates unique tool
names and section keys within the extension (`/^[a-z][a-z0-9_-]*$/`, `instructions` reserved),
replaces an installed name in place, and throws on a task-name collision. Install/uninstall
publish synchronously and wake the scheduler.

### 7.2 Tool registration

```ts
type ToolRegistration<TParameters extends TSchema = TSchema, TDetails extends JsonValue = JsonValue> =
  Tool<TParameters> & {
    readonly replay?: "safe" | "unsafe";            // default "unsafe"
    readonly executionMode?: ToolExecutionMode;      // "parallel" | "sequential"
    prepareArguments?(args: unknown): Static<TParameters>;
    readonly structuredOutputSchema?: TSchema;
    readonly callers?: readonly ("model" | "tools")[]; // default both
    readonly deferred?: true;
    readonly outputLimits?: {
      readonly maxBytes?: number;
      readonly maxLines?: number;
      readonly retain?: "head" | "tail";
    };
    execute(
      args: Static<TParameters>,
      api: ToolExecutionApi<TDetails>,
      context: Context,
    ): Promise<ToolExecutionResult<TDetails>>;
  };

type ToolExecutionMode = "parallel" | "sequential";
```

Result channels:

```ts
type ToolExecutionResult<TDetails extends JsonValue = JsonValue> = {
  readonly output?: ToolResultMessage["content"];       // for the model
  readonly structuredOutput?: JsonValue;                 // for programs
  readonly isError?: boolean;
  readonly details?: TDetails;                           // for UIs
  readonly diagnostics?: readonly ToolDiagnostic[];
  readonly usage?: Usage;
  readonly control?: ToolControl;
};

type ToolControl = {
  readonly addTools?: readonly string[];
  readonly terminate?: boolean;
  readonly handoff?: string;
};

type ToolDiagnostic = {
  readonly severity: "info" | "warn" | "error";
  readonly message: string;
  readonly code?: string;
};

type NestedToolExecutionResult = {
  readonly taskId: TaskId;
  readonly structuredOutput?: JsonValue;
  readonly isError: boolean;
  readonly details?: JsonValue;
  readonly diagnostics: readonly ToolDiagnostic[];
  readonly usage?: Usage;
  readonly durationMs?: number;
};
```

### 7.3 `ToolExecutionApi`

```ts
interface ToolExecutionApi<TDetails extends JsonValue = JsonValue>
  extends DocumentObserver, DocumentReader {
  readonly taskId: TaskId;
  readonly conversationId: ConversationId;
  readonly callId: string;
  readonly registry: RegistrySnapshot;
  readonly models: Models;
  readonly env: ExecutionEnv | undefined;
  readonly outputWindow: ShellOutputWindow | undefined;

  agent(context: Context): Promise<Agent>;
  now(): number;
  output(chunk: string | Uint8Array, skipped?: ShellOutputSkip): void;
  retainedOutput(): { readonly text: string; readonly truncated: boolean };
  diagnostic(diagnostic: ToolDiagnostic): void;
  details(value: TDetails, context: Context): Promise<void>;

  commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
  memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
  memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;

  createTask<I, S extends { phase: string }, R, H extends object>(
    task: Task<I, S, R, H>,
    input: I,
    options: Omit<TaskOptions, "conversationId">,
    context: Context,
  ): Promise<TaskId<R>>;
  getTask<R>(id: TaskId<R>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
  waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
  conversation(id: ConversationId, context: Context): Promise<ConversationHandle | undefined>;

  executeTool(
    name: string,
    args: JsonObject,
    context: Context,
    options?: { readonly key?: string; readonly progress?: boolean },
  ): Promise<NestedToolExecutionResult>;
}
```

Nested-call rules (from the source doc):

- Key defaults to this invocation's nested-call position (`"1"`, `"2"`, …). An explicit key must
  be non-empty, contain no `/`, not be `__proto__`, and not be a positive integer.
- Nested call ID is `<callId>/<key>`; the nested call is its own `pi.tool` task owned by the caller.
- A rerun of a replay-safe tool with a used key returns that nested call (finished or running)
  instead of starting a new one. Reusing a key with another tool/args throws.
- Nested calls run immediately regardless of `executionMode`; only `await` serializes them.
  Cancelling `context` stops the wait, not the call. When the caller settles, its still-running
  nested calls are aborted.
- `progress: false` commits only status to the nested slot.
- A nested result's `usage` is already counted under its tool; passing it on counts it twice.

### 7.4 Hooks

```ts
interface HookApi extends DocumentReader {
  readonly taskId: TaskId; readonly conversationId: ConversationId; readonly models: Models;
  memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
  memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
}

interface ToolHooks {
  beforeTool(call: ToolHookCall, api: HookApi, context: Context):
    HookResult<{ readonly arguments?: JsonObject; readonly block?: string }>;
  afterTool(call: ToolHookCall, result: ToolExecutionResult, api: HookApi, context: Context):
    HookResult<ToolExecutionResult>;
}
type ToolHookCall = ToolCall & {
  readonly parent?: { readonly taskId: TaskId; readonly callId: string };   // nested call
};

interface GenerationHooks {
  beforeRequest(request: { readonly messages: readonly Message[] }, api: HookApi, context: Context):
    HookResult<{ readonly messages: readonly Message[] }>;
  afterResponse(message: AssistantMessage, api: HookApi, context: Context): void | Promise<void>;
  onYield(answer: AssistantMessage, api: HookApi, context: Context):
    HookResult<{ readonly continue: UserInput }>;
  afterTools(assistant: EntryId, results: readonly EntryId[], api: HookApi, context: Context):
    void | Promise<void>;
}

interface CompactionHooks {
  beforeCompact(compaction: {
    readonly reason: CompactionReason; readonly entries: readonly EntryRecord[];
    readonly messages: readonly Message[]; readonly firstKept: EntryId; readonly instructions?: string;
  }, api: HookApi, context: Context):
    HookResult<{ readonly decline: true } | { readonly summary: string }>;
}
```

`hook(GenerationTask, { beforeRequest() {...} })` produces a `HookRegistration` matching by task
name. A throwing `beforeTool` blocks the call; other throwing hooks are reported and skipped.
The first `block` wins; otherwise returned `arguments` replace the call's arguments.

### 7.5 Built-in tool factories (`./tools`)

```ts
type ReadToolOptions = { readonly images?: ImageProcessor };
function createReadTool(options?: ReadToolOptions): ToolRegistration<typeof readSchema, ReadToolDetails>;
function createWriteTool(): ToolRegistration<typeof writeSchema>;
function createEditTool(): ToolRegistration<typeof editSchema, EditToolDetails>;
function createBashTool(options?: BashToolOptions): ToolRegistration<typeof bashSchema>;
function createPowerShellTool(options?: PowerShellToolOptions): ToolRegistration<typeof powershellSchema>;
function createCodingTools(options?: ReadToolOptions): Extension;  // extension "coding-tools"
const CodingTools: Extension;                                      // createCodingTools()

type BashToolOptions = { commandPrefix?: string; prepare?: BashPrepare };
type PowerShellToolOptions = { commandPrefix?: string; prepare?: BashPrepare; programs?: readonly string[] };
interface BashExecution { command: string; cwd: string; env: Record<string, string>; inheritEnv: boolean }
type BashPrepare = (execution: BashExecution, api: ToolExecutionApi, context: Context) => void | Promise<void>;
```

Input types are TypeBox `Static` types: `ReadToolInput { path: string; offset?: number; limit?: number }`,
`WriteToolInput`, `EditToolInput`, `BashToolInput`, `PowerShellToolInput`,
`ShellStructuredOutput { output, truncated, fullOutputPath?, exitCode }`. `ReadToolDetails` is
`{ truncation?: Omit<TruncationResult, "content"> }`; `EditToolDetails = { diff: string; patch: string;
firstChangedLine?: number }`.

Image pipeline (`./tools` also exports these):

```ts
type ImageLimits = { readonly maxWidth: number; readonly maxHeight: number; readonly maxBytes: number };
const DEFAULT_IMAGE_LIMITS: ImageLimits;  // 2000 x 2000, 4.5 MiB base64
type PreparedImage = {
  readonly data: string; readonly mimeType: string;
  readonly resized?: { readonly from: { width: number; height: number };
                       readonly to: { width: number; height: number } };
  readonly convertedFrom?: string;
};
type ImageProcessor = {
  prepare(bytes: Uint8Array, mimeType: string, limits: ImageLimits): Promise<PreparedImage | undefined>;
};
```

### 7.6 Code mode (`./codemode`)

```ts
const CODEMODE_MODULE_VERSION = 2;  const CODEMODE_TOOL_NAME = "codemode";
const DEFAULT_CODEMODE_INLINE_BUDGET = 3000;

interface CodemodeToolOptions {
  readonly sandbox: CodemodeSandboxBase;          // from @earendil-works/pi-codemode
  readonly namespaces?: readonly CodemodeNamespace[];
  readonly inlineBudget?: number;                // default 3000
  readonly models?: boolean;                     // default true
  readonly globals?: readonly CodemodeGlobal[];  // internal
}
type CodemodeNamespace = { readonly name: string; readonly description?: string;
  readonly instructions?: string; readonly prefix: string };  // longest matching prefix wins
type CodemodeGlobal = { readonly name: string; readonly spread?: boolean;
  execute(args: unknown, api: ToolExecutionApi, context: Context): Promise<JsonValue | undefined> };
type CodemodeToolInput = { code: string };
type CodemodeNestedCall = { id: number; name: string; args: string;
  status: "running" | "ok" | "error" | "cancelled"; durationMs?: number; error?: string };
type CodemodeToolDetails = { calls: CodemodeNestedCall[]; fullOutputPath?: string };
const CodemodeStoreDoc: ConversationDocToken<{ values: Record<string, JsonValue> }>;
function createCodemodeTool(options: CodemodeToolOptions): ToolRegistration<typeof codemodeSchema>;
function createCodemodeExtension(options: CodemodeToolOptions): Extension; // name "codemode"
```

The codemode tool is `replay: "safe"`, `callers: ["model"]`, with a `codemode` prompt section
listing callable tools. Scripts are deterministic-replay QuickJS programs that call
`tools.<name>()`; internal task docs `pi.codemode.run` / `pi.codemode.journal` are task-scoped and
retire with the task.

### 7.7 Tool search (`./tool-search`)

```ts
const TOOL_SEARCH_TOOL_NAME = "tool_search";
const DEFAULT_TOOL_SEARCH_LIMIT = 8;
type ToolSearchToolDetails = { loaded: string[] };

function createToolSearchTool(): ToolRegistration<typeof toolSearchSchema>;
function createToolSearchExtension(): Extension;   // extension "tool-search"
```

It ranks `agent.deferred` tools with BM25 (`rankDocuments`) and loads matches via
`control.addTools`, which writes the conversation's `modelTools.add` so they stay offered on that
branch.

### 7.8 Images (`./images`, `./images/node`, `./images/cloudflare`)

```ts
function createPhotonImages(wasm: SyncInitInput): ImageProcessor;

type NodePhotonImagesOptions = { readonly worker?: boolean; readonly idleMs?: number };
function createNodePhotonImages(options?: NodePhotonImagesOptions): Promise<ImageProcessor>;

function createCloudflarePhotonImages(): ImageProcessor;
```

`createNodePhotonImages` defaults to a worker thread (`worker: true`) with 30 s idle shutdown.

### 7.9 Environment (`./env`, `./env/node`)

```ts
type Result<TValue, TError> = { ok: true; value: TValue } | { ok: false; error: TError };
function ok<TValue, TError>(value: TValue): Result<TValue, TError>;
function err<TValue, TError>(error: TError): Result<TValue, TError>;
function getOrThrow<TValue, TError>(result: Result<TValue, TError>): TValue;
function getOrUndefined<TValue extends object, TError>(result: Result<TValue, TError>): TValue | undefined;
function toError(error: unknown): Error;

class FileError extends Error { code: FileErrorCode; path?: string }
class ExecutionError extends Error { code: ExecutionErrorCode; spillPath?: string }

type FileErrorCode = "aborted" | "not_found" | "permission_denied" | "not_directory"
  | "is_directory" | "invalid" | "not_supported" | "unknown";
type ExecutionErrorCode = "aborted" | "timeout" | "shell_unavailable" | "spawn_error"
  | "callback_error" | "unknown";

interface ExecutionEnv extends FileSystem, Shell {}
```

`FileSystem` (all methods return `Result<…, FileError>`, take `context` last). Path and read methods:
`absolutePath`, `joinPath`, `canonicalPath`, `exists`, `readTextFile`, `openTextLineReader`,
`readTextLines(path, {maxLines?}, ctx)`, `readBinaryFile`,
`openBinaryReader(path, {noFollow?}, ctx)`, `openDirReader`, `listDir`, `listFiles?(path, options, ctx)`.
Mutation methods: `writeFile`, `appendFile`, `truncateFile(path, size, ctx)`, `flushFile`,
`renameFile`, `createDir(path, {recursive?}, ctx)`, `remove(path, {recursive?,force?}, ctx)`,
`createTempDir`, `createTempFile`. Also `readonly id: string`, `cwd: string`,
`watch(targets, onChange, ctx)`, `cleanup(ctx)`. `Shell` has
`exec(command, options, ctx)` and `cleanup(ctx)`. Reader/watcher support types: `FileInfo`,
`TextLine`, `TextLineReader`, `BinaryReader`, `LineScan`, `DirReader`, `ListFilesOptions`,
`FileListEntry`, `FileListing`, `WatchTarget`, `WatchChange`, `FileWatcher`,
`ShellExecOptions`, `ShellExecResult`, `ShellOutputWindow`, `ShellOutputSkip`, `ShellOutputInfo`,
`ShellSpillOptions`.

`NodeExecutionEnv`:

```ts
class NodeExecutionEnv implements ExecutionEnv {
  readonly id = "node:local";
  cwd: string;
  constructor(options: {
    cwd: string;
    shellPath?: string;
    shellEnv?: NodeJS.ProcessEnv;
    watch?: NodeWatchOptions;
  });
}
```

---

## 8. Storage APIs and adapters

### 8.1 `Storage` interface

```ts
interface Storage {
  commit(writes: readonly StorageWrite[], context: Context): Promise<Seq>;
  mintId<I extends Id<string>>(): Promise<I>;

  conversation(id: ConversationId, context: Context): Promise<ConversationRecord | undefined>;
  scanConversations(query: ConversationQuery, limit: number, cursor: Cursor | undefined, context: Context):
    Promise<Page<ConversationRecord, Cursor>>;

  entry(id: EntryId, context: Context):
    Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
  entry(conversationId: ConversationId, id: EntryId, context: Context):
    Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
  findLatestHeadMarker(conversationId: ConversationId, atOrBeforeEntryId: EntryId | undefined, context: Context):
    Promise<(EntryRecord & { readonly head: EntryId }) | undefined>;
  scanEntries(query: EntryQuery, limit: number, cursor: Cursor | undefined, context: Context):
    Promise<Page<EntryRecord, Cursor>>;

  task(id: TaskId, context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined>;
  scanTasks(query: TaskQuery, limit: number, cursor: Cursor | undefined, context: Context):
    Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>>;

  submission(id: SubmissionId, context: Context): Promise<SubmissionRecord | undefined>;
  scanSubmissions(query: SubmissionQuery, limit: number, cursor: Cursor | undefined, context: Context):
    Promise<Page<SubmissionRecord, Cursor>>;
  submissionByRequest(conversationId: ConversationId, requestId: string, context: Context):
    Promise<SubmissionRecord | undefined>;

  findDocument(address: DocumentAddress, at: DocumentPoint, context: Context):
    Promise<DocumentRecord | undefined>;
  document(id: DocumentId, at: DocumentPoint, context: Context): Promise<StoredDocument | undefined>;
  scanDocuments(query: DocumentQuery, limit: number, cursor: Cursor | undefined, context: Context):
    Promise<Page<DocumentRecord, Cursor>>;

  close(context: Context): Promise<void>;
}
```

`StorageWrite` (atomic batch member):

```ts
type StorageWrite =
  | { readonly type: "conversation"; readonly value: ConversationRecord }
  | { readonly type: "entry"; readonly value: EntryRecord }
  | { readonly type: "task"; readonly value: TaskRecord<JsonValue, JsonValue, JsonValue> }
  | { readonly type: "submission"; readonly value: SubmissionRecord }
  | { readonly type: "document.create"; readonly record: DocumentCreate;
      readonly content: Extract<DocumentContent, { kind: "base" }> }
  | { readonly type: "document.copy"; readonly record: DocumentCreate; readonly source: DocumentCopySource }
  | { readonly type: "document.change"; readonly id: DocumentId; readonly content: DocumentContent }
  | { readonly type: "document.retire"; readonly id: DocumentId };
```

Commit/propagation types:

```ts
type TableCommitChange = Extract<StorageWrite,
  { readonly type: "conversation" | "entry" | "task" | "submission" }>;
type DocumentCommitChange = /* "document" | "document.copy" with hydrated value/ops */;
type CommitChange = TableCommitChange | DocumentCommitChange;
type CommitPublication = { readonly seq: Seq; readonly changes: readonly CommitChange[] };
```

Storage contract highlights (from source doc): it trusts the Session for semantic validity; errors
from `commit()`/`mintId()` are fatal; reads may throw `StorageRequestError` for invalid requests
(no durable effect, fails only that read) or reject when the caller's context aborts.

### 8.2 `Session`

```ts
interface Session extends DocumentObserver {
  commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
  close(context: Context): Promise<void>;
  readonly closed: Promise<SessionEnd>;
  subscribeCommits(listener: (publication: CommitPublication, context: Context) => void): () => void;
  subscribeClose(listener: () => void): () => void;

  snapshot(/* 6 overloads */): Promise<Readonly<T> | undefined>;
  documentState(/* 6 overloads */): Promise<DocumentState<T> | undefined>;
  snapshotAsOf(/* 2 overloads */): Promise<Readonly<T> | undefined>;
}

type SessionEnd = { readonly reason: "closed" } | { readonly reason: "failed"; readonly error: unknown };
```

### 8.3 Adapters

```ts
// memory
class MemoryStorage implements Storage { /* constructor takes no arguments */ }
interface PreparedMemoryCommit { readonly seq: Seq; readonly writes: readonly StorageWrite[];
  apply(): Seq }

// SQLite core
type SqliteStorageOptions = { readonly prefix?: string };
class SqliteStorage implements Storage {
  static open(db: SqliteDatabase, options?: SqliteStorageOptions): Promise<SqliteStorage>;
}
const CURRENT_SQLITE_SCHEMA_VERSION: number;
const SQLITE_MIGRATIONS: readonly SqliteMigration[];
function applySqliteMigrations(db: SqliteDatabase): Promise<void>;

// SQLite Node
type NodeSqliteStorageOptions = NodeSqliteDatabaseOptions & SqliteStorageOptions;
function openNodeSqliteStorage(path: string, options?: NodeSqliteStorageOptions): Promise<SqliteStorage>;

// SQLite Cloudflare
function openDurableObjectSqliteStorage(
  storage: DurableObjectSqliteStorage,
  options?: SqliteStorageOptions,
): Promise<SqliteStorage>;

// JSONL core
type JsonlStorageOptions = { readonly fsync?: boolean };     // default false
class JsonlStorage implements Storage {
  static open(directory: string, fs: FileSystem, context: Context, options?: JsonlStorageOptions):
    Promise<JsonlStorage>;
}
class JsonlCorruptionError extends Error {}
class JsonlStoragePoisonedError extends Error {}

// JSONL Node
function openNodeJsonlStorage(directory: string, context: Context, options?: JsonlStorageOptions):
  Promise<JsonlStorage>;
```

Operational notes: SQLite uses WAL + `synchronous = NORMAL`; changing `prefix` does not migrate
data; one process owns a storage (no cross-process locking). JSONL is append-only and keeps
history in memory too; use `{ fsync: true }` for flush-before-marker.

### 8.4 Testing (`./testing`)

```ts
type ExpectLike = (actual: unknown, message?: string) => unknown;
function createExpectAssertions(expect: ExpectLike): StorageConformanceAssertions;

interface StorageConformanceAssertions {
  ok(value, message?); strictEqual(actual, expected); deepEqual(actual, expected);
  partialDeepEqual(actual, expected); greaterThan(actual, expected);
  rejects(operation: Promise<unknown>, messageIncludes: string): Promise<void>;
}
type StorageConformanceProvider = (use: (storage: Storage) => Promise<void>) => Promise<void>;
interface StorageConformanceOptions { readonly assertions: StorageConformanceAssertions;
  readonly withStorage: StorageConformanceProvider }
interface StorageConformanceCase { readonly name: string; run(): Promise<void> }
function createStorageConformance(options): readonly StorageConformanceCase[];

type EnvConformanceAssertions = StorageConformanceAssertions;
type EnvConformanceProvider = (use: (env: ExecutionEnv) => Promise<void>) => Promise<void>;
interface EnvConformanceOptions { readonly assertions: EnvConformanceAssertions;
  readonly withEnv: EnvConformanceProvider; readonly shell?: readonly string[];  // ["sh","-c"]
  readonly symlinks?: boolean; readonly listFiles?: boolean }
interface EnvConformanceCase { readonly name: string; readonly timeoutMs?: number; run(): Promise<void> }
function createEnvConformance(options): readonly EnvConformanceCase[];

interface StorageConformanceRunner {
  readonly describe: (name: string, suite: () => void) => unknown;
  readonly expect: ExpectLike;
  readonly it: (name: string, test: () => Promise<void>, timeoutMs?: number) => unknown;
}
function registerStorageConformance(runner: StorageConformanceRunner, name: string,
  withStorage: StorageConformanceProvider): void;
function registerEnvConformance(runner: StorageConformanceRunner, name: string,
  withEnv: EnvConformanceProvider,
  options?: Pick<EnvConformanceOptions, "shell" | "symlinks" | "listFiles">): void;

// Storage benchmarks (all exported from ./testing)
STORAGE_MEMORY_SCALES, TIMING_SCALE, STORAGE_READ_BENCHMARKS, STORAGE_WRITE_BENCHMARKS,
storageBenchmarkPrimaryRecordCount(scale), seedStorageBenchmark(storage, ...),
seedStorageWriteBenchmark(storage), StorageBenchmarkScale, StorageBenchmarkDataset,
StorageReadBenchmark, StorageWriteBenchmark.
```

---

## 9. Errors and report unions

### 9.1 Error classes

| Class | Thrown when | Effect |
|---|---|---|
| `ReadAfterWrite` | a `Tx` table read happens after the commit's first table write | fails that commit callback → whole commit rolls back |
| `StorageRequestError` | a Storage **read** gets an invalid request (unknown conversation, foreign/malformed cursor, history a doc does not keep) | fails only that read; from `commit()`/`mintId()` it is fatal like any other error |
| `SessionFailed` | first error from Storage (or un-adoptable commit / broken Harness bookkeeping) | Session is permanently failed: pending ops/watches reject, tasks are signalled, `onReport` once, Harness closes itself; reopen to recover |
| `ConversationBusy` | `submit(..., { whenBusy: "reject" })` on a busy conversation | nothing is written; the submission is not admitted |

`errorMessage(error: unknown): string` exists in `errors.ts` but is **not exported** from the
package root.

### 9.2 Reporting

```ts
type HostCallback = "now" | "settings" | "registry" | "env" | "models" | "setTimer" | "onWake";

type ReportTask = { readonly id: TaskId; readonly kind: string; readonly conversationId: ConversationId };

type ReportInfo =
  | { readonly type: "session_failed" }
  | { readonly type: "task_faulted"; readonly task: ReportTask; readonly extension?: string;
      readonly reason: "threw" | "restart_limit" }
  | { readonly type: "task_parked"; readonly task: ReportTask; readonly extension?: string }
  | { readonly type: "migration_failed"; readonly task: ReportTask; readonly extension?: string }
  | { readonly type: "task_outdated"; readonly task: ReportTask; readonly extension?: string;
      readonly reason: "missing_task" | "incompatible_task" }
  | { readonly type: "task_error"; readonly task: ReportTask; readonly extension?: string }
  | { readonly type: "extension_error"; readonly extension?: string; readonly task?: ReportTask;
      readonly conversationId?: ConversationId }
  | { readonly type: "host_error"; readonly callback: HostCallback; readonly task?: ReportTask }
  | { readonly type: "listener_error" };

type ReportFrom =
  | { readonly type: "extension"; readonly extension?: string }
  | { readonly type: "host"; readonly callback: HostCallback };
```

`HarnessOptions.onReport` receives non-fatal failures once. Its own throw/rejection is dropped.
`runtime.report(error, from?)` maps to `task_error`, `extension_error`, or `host_error`.

---

## 10. Naming/type conventions, discriminated unions, footguns

### 10.1 Conventions

- **Reserved prefix `pi.`** for every built-in task name (`pi.generation`, `pi.tool`,
  `pi.compaction`), document kind (`pi.agent`, `pi.live`, `pi.inbox`, `pi.provider`, `pi.usage`,
  `pi.tool.nested-call`, `pi.codemode.run`, `pi.codemode.journal`, `pi.codemode.store`), and entry
  kind (`pi.user`, `pi.assistant`, `pi.system`, `pi.tool-result`, `pi.reset`, `pi.compaction`).
  Custom input entry kinds must not start with `pi.`.
- **`Id<Kind, Type>` is a phantom brand on `number`.** `TaskId<R>` carries the result type;
  `ConversationId`, `EntryId`, `SubmissionId`, `DocumentId` carry none. `Seq` has its own brand.
  IDs order by creation; `Seq` orders commits and permits gaps.
- **Discriminated unions use literal `kind` / `status` / `state` / `type` tags** rather than
  subclasses. Match by tag and exhaustiveness, never by `instanceof`.
- **Tokens vs records vs handles.** `*Doc` / `defineDoc` return immutable tokens. `*Record` is a
  committed row. `Conversation` / `Submission` are stateless handles (compare by `id`).
  `TaskRuntime` / `ToolExecutionApi` / `ConversationHandle` are invocation-bound.
- **`snapshot` / `state` / `watch`.** `snapshot` is a detached value, `documentState`/`viewState`/
  `taskGraph` are live read-only Chord states, `watchDoc`/`watch`/`watchTaskGraph` are
  exact-frame watches with bounded pending frames.
- **`Context` is always the last parameter**; every async API is cancellable through it.
- **`readonly` everywhere** in public record/option types; mutation is confined to `Tx` drafts
  and Chord drafts.
- **`null` vs `undefined` in `AgentChange`:** `null` clears, `undefined` leaves unchanged.
- **`DocToken` arity encodes scope:** no owner argument = session, `conversationId` =
  conversation, `taskId` = task, extra `key` + `seed` = family member.

### 10.2 Ten most important footguns

1. **Read-before-write inside a commit.** A `Tx` table read after the first table write throws
   `ReadAfterWrite`. Read everything the callback needs first, then write. Same rule applies to
   `ConversationInit` and `HarnessOptions.conversationCreated`. Document access
   (`tx.doc`) remains available.
2. **A phase must make durable progress.** Returning from a `PhaseHandler` without committing a
   changed checkpoint or terminal outcome faults the task. `runtime.commit()` returns `void`;
   the returned `NextTaskState` replaces state in the same commit (return `undefined` to keep it).
3. **A terminal state may be deferred.** Returning `{status:"terminal"}` is stored as
   `completing` while ordinary owned work below the task is still live; `waitForTask()` resolves
   only at `terminal`.
4. **Storage errors are fatal and terminal.** The first Storage error fails the whole Session;
   nothing is retried, pending waits reject with `SessionFailed`, and you must reopen. Only
   `StorageRequestError` from a **read** is non-fatal. Custom storages must retry their own
   transient failures.
5. **Cancelling a `Context` cancels the wait, not the work.** `waitForTask`, `Submission.wait`,
   `waitForIdle`, and `executeTool` keep the admitted/running work; only the await rejects.
   `Conversation.abort()` / `abortTask()` / `Submission.abort()` are the work-cancelling APIs.
6. **`TaskId<R>` is invariant by result type.** `TaskId<A>` is not assignable to `TaskId<B>`.
   Store unknown-result IDs as bare `TaskId` (`TaskId<unknown>`); `SettledTask<R>` gives you
   `state.outcome`.
7. **`whenBusy` defaults to `followUp`, not “run now”.** Inputs to a busy conversation are queued
   in `pi.inbox`; `"steer"` joins after the current tool round, `"followUp"` starts the next run,
   `"reject"` throws `ConversationBusy`. A write with `model`/`head`/`edits` also queues; only a
   `kind`+`data`-only write appends immediately.
8. **Document tokens are runtime-checked against persisted semantics.** A token whose
   scope/history/fork disagrees with the stored record throws `TypeError`; a stored version newer
   than the definition throws; an older version without `migrate()` throws. `defineDoc` itself
   only validates that `version` is a positive integer.
9. **Reads never create documents.** `snapshot`, `snapshotAsOf`, `documentState`, and `watchDoc`
   return `undefined` when the document (or family member) is absent. Create with `tx.doc(...)`
   (family seed is used only when the member is absent); `snapshotAsOf` only accepts rewindable
   conversation tokens.
10. **Replay and nested-call bookkeeping are opt-in.** `ToolRegistration.replay` defaults to
    `"unsafe"`, so an interrupted execution does not rerun after recovery; mark pure tools
    `"safe"`. Nested keys must be non-empty, no `/`, not `__proto__`, and not a positive integer;
    reusing a key with a different tool/arguments throws. A nested result's `usage` is already
    counted — re-reporting it double-counts.

Additional high-value gotchas:

- `Harness.open()` throws unless the registry came from `createRegistry()` (it must contain the
  built-in tasks).
- `wake()` only reports what the scheduler would need; it never runs work. Call `resume()` when
  your host wakes the process.
- `sleepUntil()` resolves when the sleep is **stored**, not when the deadline arrives; the phase
  returns right after. `TaskRuntime.setTimer()` is non-durable and disarmed at invocation end.
- `HarnessOptions.now` is the single durable clock for sleeps; all processes opening the same
  storage must use the same clock.
- `Harness.inspect()` writes nothing; do not use it as a barrier for work.
- `WatchHandle.start()` must be called, installs the sole listener, and never invokes inline;
  `watch.value` is the acquisition revision then the latest delivered revision.
- `HarnessOptions.registry.snapshot()` throwing fails the Harness (unlike host callbacks, which
  are reported).
- Document family `initial(seed)` is only called when the member is absent; a present member
  ignores the new seed.

---

## 11. Cheat sheet: kinds, states, statuses

### Tasks

| Dimension | Values |
|---|---|
| State `status` | `pending`, `running`, `waiting`, `sleeping`, `completing`, `terminal` |
| Next state a phase may commit | `running`, `waiting`, `sleeping`, `terminal` |
| Outcome `status` | `completed`, `failed`, `aborted`, `orphaned`, `faulted` |
| `waiting.policy` (`JoinPolicy`) | `failFast`, `allSettled` |
| Ownership `kind` | `conversation`, `task` |
| Blocked reason | `missing_task`, `task_too_old`, `migration_failed`, `restart_limit` |
| Built-in task names | `pi.generation`, `pi.tool`, `pi.compaction` |
| Built-in `pi.tool` phases | `call`, `execute` |
| Built-in `pi.generation` phases | `prepare`, `request`, `retry`, `poll`, `tools` |
| Built-in `pi.compaction` phases | `select`, `summarize`, `retry` |

### Submissions

| Dimension | Values |
|---|---|
| `type` | `input`, `write` |
| `status` | `queued`, `placed` (input only), `done`, `unanswered` |
| Terminal reasons (examples) | `aborted`, `stale`, `run_failed`, `restart` |
| `whenBusy` | `steer`, `followUp` (default), `reject` |
| `abort()` result | `aborted`, `already_placed`, `settled` (`Harness.abortSubmission` adds `not_found`) |

### Entries

| Token | `kind` | `model` payload |
|---|---|---|
| `UserEntry` | `pi.user` | `[UserMessage]` |
| `AssistantEntry` | `pi.assistant` | `[AssistantMessage]` |
| `SystemEntry` | `pi.system` | `[SystemMessage]` with empty content |
| `ToolResultEntry` | `pi.tool-result` | `[ToolResultMessage]` + `data.diagnostics` |
| `ResetEntry` | `pi.reset` | absent, or `[UserMessage]` handoff; `head: "self"` |
| `CompactionEntry` | `pi.compaction` | `[UserMessage]` summary; `head` = first kept entry |

`EntryRecord` fields: `id`, `conversationId`, `kind`, `model?`, `data?`, `head?`, `edits?`,
`byTaskId?`. `EntryDraft` omits `id`/`conversationId`/`byTaskId`, and its `head` also accepts
`"self"`.

### Documents

| Dimension | Values |
|---|---|
| Scope `kind` | `session`, `conversation`, `task` |
| Conversation `history` | `latest`, `rewindable` |
| Conversation `fork` | `current`, `initial`, `asOf` (only with `rewindable`) |
| Point | `Seq` or `"current"` |
| Watch end reason | `stopped`, `cancelled`, `session_closed`, `retired`, `listener_error`, `session_failed` |

### Tools / execution

| Dimension | Values |
|---|---|
| `executionMode` | `parallel` (default), `sequential` |
| `replay` | `unsafe` (default), `safe` |
| `callers` | `["model"]`, `["tools"]`, both (default) |
| `QueueMode` | `all`, `one-at-a-time` (default for steer/follow-up) |
| `afterFailedRun` | `keep` (default), `continue`, `withdraw` |
| Diagnostic severity | `info`, `warn`, `error` |

---

## 12. Citations (repo-relative)

Package paths below are relative to the monorepo root (`pi/`).

### Package / export surface
- `packages/durable/package.json:7-90` — `exports` map and dependency list.  `packages/durable/src/index.ts:1-216` — complete root barrel (values + types).

### Core types
- `packages/durable/src/types.ts:15-40` — `JsonObject`, `Id` brand, ID aliases, `Seq`, `ROOT_CONVERSATION_ID`.  `packages/durable/src/types.ts:42-135` — document semantics and token aliases.
- `packages/durable/src/types.ts:137-206` — `ReportTask`, `HostCallback`, `ReportInfo`, `ReportFrom`, `SetTimer`.  `packages/durable/src/types.ts:209-357` — `RunningTask`, `NextTaskState`, `PhaseHandler`, `HookRunner`, `TaskRuntime`, `TaskDefinition`, `Task`.
- `packages/durable/src/types.ts:364-449` — ownership, `TaskOptions`, `ConversationRecord`, `ContextEdit`, `EntryRecord`, `EntryDraft`, typed entries.  `packages/durable/src/types.ts:465-596` — submissions and outcomes.
- `packages/durable/src/types.ts:598-704` — `TaskState`, `TaskRecord`.  `packages/durable/src/types.ts:706-898` — documents, pages, queries, storage writes, commit changes.
- `packages/durable/src/types.ts:906-1005` — `Tx`.  `packages/durable/src/types.ts:1007-1064` — `DocumentState`, `WatchHandle`, `DocumentWatch`, `DocumentReader`, `DocumentObserver`.
- `packages/durable/src/types.ts:1066-1164` — `Session` and `SessionEnd`.  `packages/durable/src/types.ts:1166-1274` — `Storage` contract.

### Harness
- `packages/durable/src/harness/harness.ts:99-179` — `ConversationImpl` (Conversation methods).  `packages/durable/src/harness/harness.ts:192-418` — `HarnessImpl` (open/resume/wake/inspect/usage/graph/create/close hooks).
- `packages/durable/src/harness/harness.ts:487-518` — invocation-bound `ConversationHandle`.  `packages/durable/src/harness/harness.ts:523-547` — `Harness.open`.
- `packages/durable/src/harness/types.ts:49-121` — `ModelRef`, `UserInput`, `InputEntry`, `SubmissionDraft`, `Submission`, `SettledTask`, `AnyTask`.  `packages/durable/src/harness/types.ts:130-137` — `ConversationHandle`.
- `packages/durable/src/harness/types.ts:140-292` — tool control/result/diagnostics and `ToolExecutionApi`.  `packages/durable/src/harness/types.ts:299-408` — `ToolRegistration`, prompt types, extension, registry interfaces.
- `packages/durable/src/harness/types.ts:411-524` — `AgentState`, `AgentChange`, `Agent`, stream/retry/compaction/progress settings, `HarnessSettings`, `Settings`.  `packages/durable/src/harness/types.ts:583-713` — `HarnessOptions`, `Wake`, inspection, `ContextView`.
- `packages/durable/src/harness/types.ts:715-779` — `Conversation` and `Harness` interfaces.  `packages/durable/src/harness/types.ts:832-899` — `HookApi` and built-in hook interfaces (Generation/Tool/Compaction).

### Conversation kernel / sessions
- `packages/durable/src/session/session.ts:76-103` — `createSession`, document retention.  `packages/durable/src/session/session.ts:121-920` — `SessionImpl` (mutation line, commits, admission, failure guard).
- `packages/durable/src/session/transaction.ts:199-...` — `Transaction implements Tx`.  `packages/durable/src/session/observation.ts:25-...`, `:157-...` — `CommittedStateSource`, `CommittedWatch`.
- `packages/durable/src/session/forks.ts:20-97` — `prepareForkDocumentCopies`.

### Tasks / scheduler / built-ins
- `packages/durable/src/tasks.ts:1-8` — `defineTask`.  `packages/durable/src/harness/scheduler.ts:94-155` — `BlockedReason`, `SchedulerOutcome`, `InvocationBinding`; class at `:253`.
- `packages/durable/src/harness/tool.ts:62-125` — `ToolTaskInput`, checkpoint, result, `NestedCallDoc`, `ToolTask`.  `packages/durable/src/harness/tool.ts:843-964` — internal `harnessError`, `appendToolResult`.
- `packages/durable/src/harness/generation.ts:54-122` — generation types and task.  `packages/durable/src/harness/compaction.ts:40-112` — compaction types and task; `createCompaction` at `:246`.
- `packages/durable/src/harness/live.ts:26-127` — slots, compaction status, `LiveState`, `LiveDoc`.  `packages/durable/src/harness/inbox.ts:8-29` — `InboxItem`, `InboxState`, `InboxDoc`.
- `packages/durable/src/harness/usage.ts:7-22` — `UsageState`, `UsageDoc`.  `packages/durable/src/harness/provider.ts:7-20` — `ProviderState`, `ProviderDoc`.
- `packages/durable/src/harness/agent.ts:20-91` — default policies, `AgentDoc`, `configure`, `resolveSettings`; `resolveAgent` at `:222`.  `packages/durable/src/harness/registry.ts:10-114` — `BUILTIN_TASKS`, registry, validation, `createRegistry`.

### Documents
- `packages/durable/src/documents.ts:39-99` — `defineDoc`/`defineDocFamily` overloads and validation.  `packages/durable/src/documents.ts:109-208` — address resolution, scope/version checks, materialization.

### Entries / errors / ids / timers / truncation / search
- `packages/durable/src/entries.ts:1-34` — `defineEntry` and built-in entry tokens.  `packages/durable/src/errors.ts:7-57` — `errorMessage`, `ReadAfterWrite`, `StorageRequestError`, `SessionFailed`, `ConversationBusy`.
- `packages/durable/src/ids.ts:1-11` — `idFromNumber`, `seqFromNumber` (internal).  `packages/durable/src/timers.ts:17-79` — `nativeTimer`, `Timers`, `hostTimers` (internal).
- `packages/durable/src/truncate.ts:12-174` — truncation constants/utilities (internal).  `packages/durable/src/search.ts:1-85` — BM25 `tokenize` / `rankDocuments` (internal; reimplemented by tool-search).

### Events / views / graphs
- `packages/durable/src/harness/events.ts:29-122` — `MessageChange`, `SnapshotEvent`, `AgentEvent`, `ToolEventCall`, `AgentEventStream`; `watchEvents` at `:166`.  `packages/durable/src/harness/view.ts:26-46` — `ConversationView`, `ViewObserver`; `ConversationViews` at `:78`.
- `packages/durable/src/harness/task-graph.ts:20-72` — graph types; `TaskGraphView` at `:81`.  `packages/durable/src/harness/telemetry.ts:50-139` — `DURABLE_TELEMETRY_SCHEMA`.

### Extensions / tools / codemode / images / env
- `packages/durable/src/harness/define.ts:6-44` — `defineExtension`, `defineTool`, `section`, `hook`, `wrapTool`, `wrapSection`.  `packages/durable/src/tools/index.ts:7-39` — tool exports, `createCodingTools`, `CodingTools`.
- `packages/durable/src/tools/read.ts:40-89` — read input/details/options/factory.  `packages/durable/src/tools/bash.ts:28-47`, `:145-168` — bash/PowerShell types and factories.
- `packages/durable/src/tools/edit.ts:90`, `write.ts:16` — edit/write factories.  `packages/durable/src/tools/image-processor.ts:1-37` — image limits/processor types.
- `packages/durable/src/codemode/codemode.ts:86-191`, `:236-253` — codemode constants, docs, types, factories.  `packages/durable/src/codemode/describe.ts:14-23` — `CodemodeNamespace`, `DEFAULT_CODEMODE_INLINE_BUDGET`.
- `packages/durable/src/tool-search/tool-search.ts:11-91` — tool search constants, details, factories.  `packages/durable/src/images/index.ts:32`, `node.ts:8-27`, `cloudflare.ts:8` — image factories.
- `packages/durable/src/env/index.ts:3-374` — result helpers, errors, `FileSystem`, `Shell`, `ExecutionEnv`.  `packages/durable/src/env/node.ts:612-626`, `:1235` — `NodeExecutionEnv`, `NodeWatchOptions`.

### Storage / testing
- `packages/durable/src/storage/memory.ts:224-237` — `PreparedMemoryCommit`, `MemoryStorage`.  `packages/durable/src/storage/sqlite/storage.ts:64-152` — options and `SqliteStorage`.
- `packages/durable/src/storage/sqlite/index.ts:1-8` — SQLite barrel/migrations.  `packages/durable/src/storage/sqlite/node.ts:12-22` — Node SQLite adapter.
- `packages/durable/src/storage/sqlite/cloudflare.ts:10-15` — Durable Object adapter.  `packages/durable/src/storage/jsonl/storage.ts:77-95`, `:242-270` — options, errors, storage.
- `packages/durable/src/storage/jsonl/node.ts:6-14` — Node JSONL adapter.  `packages/durable/src/testing/index.ts:1-27` — testing barrel.
- `packages/durable/src/testing/types.ts:4-46` — conformance types.  `packages/durable/src/testing/runner.ts:6-38` — runner registration.
- `packages/durable/src/testing/storage-benchmark.ts:17-409` — benchmark exports.
