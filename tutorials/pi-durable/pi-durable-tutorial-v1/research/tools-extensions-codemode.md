# pi-durable research notes — extensions, tools, hooks, system prompt, code mode, compaction

Scope: `packages/durable` of the pi monorepo (`@earendil-works/pi-durable`, v1.3.0).
READ-ONLY research for an educational tutorial site. Every claim below is cited
repo-relative from the monorepo root (`packages/durable/...`).

Primary sources read:

- `packages/durable/README.md` — sections Extensions (222), Tools (243), Calling
  tools from tools (305), Who may call a tool (331), Tasks a restart abandons
  (349), Code Mode (353), System Prompt (368), Per-Conversation Agent (378),
  Settings (401), Environment (425), Reload (460), Watching (472), Compaction
  (548), Agent Events (588), Hooks (604), Usage and Cost (749).
- `packages/durable/docs/spec.md` — §7.1 extensions/registry/agent resolution
  (2642), §7.2 hooks (2901), §7.3 tools (3030), §7.4 system prompt and dynamic
  tools (3656), §7.5 reload (3786), §7.6 code mode (3825), §8.2 live document
  (3995), §8.3 generation (4135), §8.4 tool (4309), §8.5 tool rounds (4369),
  §8.6 usage (4404), §8.7 compaction (4438), §9.4 agent events (4821),
  §12 API footguns (5460).
- Examples: `test/examples/07-configuration.ts`, `11-extension-state.ts`,
  `15-system-prompt.ts`, `17-coding-tools.ts`, `19-json.ts`, `25-compaction.ts`,
  `26-coding-agent.ts`, `27-plan-mode.ts`, `28-reviewer.ts`,
  `30-tool-override.ts`, `31-reload-and-restart.ts`.
- Implementation: `src/harness/define.ts`, `registry.ts`, `agent.ts`, `tool.ts`,
  `prompt.ts`, `compaction.ts`, `generation.ts`, `events.ts`, `types.ts`,
  `src/codemode/*`, `src/tools/*`, `src/tool-search/*`.

A note on names: the spec is the normative contract; source is the actual
behavior; README is the marketing-grade summary. Where they differ in wording,
source wins. `test/examples/*` are executed as tests, so they are reliable.

---

## 1. Extensions, the registry, and selection

### 1.1 What an extension is

An extension is a *named bundle of code*: tools, prompt sections, hooks,
wrappers ("wraps"), and task definitions. The type is structural and tiny
(`packages/durable/src/harness/types.ts:370`):

```ts
interface Extension<Tool extends ToolRegistration = ToolRegistration> {
  readonly name: string;
  readonly tools?: readonly Tool[];
  readonly sections?: readonly PromptSection<Tool>[];
  readonly hooks?: readonly HookRegistration[];
  readonly wraps?: readonly Wrap<Tool>[];   // tool or section decorators by name
  readonly tasks?: readonly AnyTask[];
}
```

`defineExtension()` is the identity function — it only provides typing
(`src/harness/define.ts:6`). The same is true of `defineTool()`
(`define.ts:13`), `section()` (`define.ts:20`), `hook()` (`define.ts:29`),
`wrapTool()` (`define.ts:34`), and `wrapSection()` (`define.ts:39`). Because
they are identity functions, an extension is a plain, immutable value you can
build at module load or rebuild from disk on reload.

`section(key, render, { tag })`: if `tag` is omitted or `true`, the rendered
text is wrapped as `<key>\n...\n</key>`; `tag: false` sends the text as-is
(`define.ts:20`–`26`, `src/harness/prompt.ts:45`). Section keys must match
`^[a-z][a-z0-9_-]*$` and `instructions` is reserved for the agent's
instructions (`src/harness/registry.ts:7`, `:96`–`:110`; `src/harness/agent.ts:40`).

`hook(task, handlers)` stores only the *task name*, not the task object:
`{ task: task.definition.name, handlers }` (`define.ts:29`). That is why hooks
survive a task reload: dispatch matches by name (spec 2901ff).

`wrapTool(tool, wrapper)` stores the target tool's *name* and a pure function
returning a new tool; `wrapSection(key, wrapper)` does the same for sections
(`define.ts:33`–`44`). Wrappers never capture the base tool, so reloading the
base keeps its wrappers (spec 2884, README 460).

### 1.2 The registry

`createRegistry<Tool>()` returns an application-owned registry that starts with
only the built-in tasks (`src/harness/registry.ts:112`). The built-in task
definitions are `GenerationTask`, `ToolTask`, `CompactionTask`
(`registry.ts:10`); they are *not* an extension, cannot be uninstalled, and
every extension may hook them (spec 2750ff).

`install(extension)` (`registry.ts:73`):
1. validates the extension (`validateExtension`, `registry.ts:96`),
2. replaces an installed extension with the same **name** in place, keeping its
   install position, or appends a new one,
3. builds a fresh immutable `RegistryState` and publishes synchronously,
4. notifies subscribers (which wakes the scheduler to reconsider blocked tasks).

`uninstall(extension)` (`registry.ts:82`) removes by **name**, whichever object
is passed. A later install appends at the end (README 460–470; spec 2762).

Validation rules (`validateExtension`, `registry.ts:96`):
- tool names unique within one extension;
- section keys unique within one extension and valid per the regex;
- the key `instructions` is rejected;
- task names unique across built-ins and all installed extensions
  (`RegistryState` constructor, `registry.ts:22`), checked against the state as
  it *would be after* the replacement, and a violation throws without
  publishing anything (spec 2762).

`defineExtension()` and `section()` check nothing at definition time; only
`install()` validates (spec 2762).

`RegistrySnapshot` is a plain immutable value with `installed()`,
`extension(name)`, `tools()` (with their extension, in install order),
`sections()`, `tasks()`, `task(name)` (`types.ts:372`). Nothing is "released";
the scheduler takes one snapshot per phase-handler invocation and passes it
through the runtime, so hooks and handlers read that snapshot and never take
their own (spec 2765ff). Different phases of one run may see different registry
states — nothing requires one run to see a single state (spec 2790).

`Tool` is a generic parameter so an application can attach metadata, e.g.
`type AppTool = ToolRegistration & { snippet?: string }`, and read it typed in
section renderers (`test/examples/07-configuration.ts:21`–`33`; spec 2704).
Metadata must be optional; only pi-ai `Tool` fields enter the transcript,
because declarations go through `toToolDeclaration()` (spec 2708, 3497).

### 1.3 Extension name semantics

- A conversation stores **names**, never code, in its `pi.agent` document
  (`AgentState.extensions: string[] | { add?, remove? }`, `types.ts:435`).
- Resolution looks names up in the *current* registry snapshot. A name that is
  not installed is skipped, and the stored document is never rewritten because
  of registry movement; when the extension is installed again the name works
  again (spec 2878ff, README 392).
- Therefore: after a process restart, re-install the same extension names;
  pending tasks of an extension's `tasks` resume once it is installed
  (README 460–470; `test/examples/31-reload-and-restart.ts`).
- Two extensions may define the same tool name or section key. Within a
  selection the last one in extension order wins "in place", preserving the
  first position (spec 2856; `resolveAgent` uses a `Map` keyed by name,
  `agent.ts:230`–`236`).
- `install()` of a new object under the same name is the reload primitive:
  one publication, no window where the extension is missing
  (`test/examples/10-registry-reload.ts:27`–`32`).

Example (07-configuration) shows stored names outliving code:

```ts
await root.configure({ extensions: [Files, Search] }, context);
registry.uninstall(Files);   // still selected by name; its tools are gone
registry.install(Files);     // tools come back
```

### 1.4 Which extensions a conversation selects

Resolution (`resolveAgent`, `src/harness/agent.ts:222`; spec 2824ff):

```text
extensions  base = settings.extensions ?? every installed extension, in install order
            array stored: exactly those, in array order
            object stored: base, then add appended, minus remove
            duplicates keep first position; uninstalled names skipped
```

`settings.extensions` is the host default selection, read at every resolution
and never stored (`types.ts:589`; README 401). Extensions may be installed but
not default-selected; conversations opt in (`test/examples/27-plan-mode.ts`,
`28-reviewer.ts`).

A conversation's `configure({ extensions: { add, remove } })` **always edits
the host default selection**, never a copied selection. To edit a copy (e.g. a
child that inherited an array from its owner), compute the array from
`(await api.agent(context)).extensions` (spec 3538; §12 footgun at 5554).

### 1.5 Reload semantics

From `docs/spec.md` §7.5 (3786ff) and README 460:

- New phase invocations and tool tasks use the new code immediately; running
  invocations see it at their next phase boundary.
- A phase handler keeps the snapshot it took; a pinned tool keeps its
  implementation until execution settles. Replacement never signals or
  interrupts it.
- A task definition replaced by name hands over at its next normal phase
  boundary (§5.4). Bump `version` when persisted input/checkpoint meaning
  changes; a failed migration *blocks* the task rather than terminalizing it.
- A replaced extension keeps its install position, so hooks/tools/sections do
  not move relative to other extensions; the new object's internal order
  applies.
- Resources the old code uses are the extension's responsibility; free them
  with reference counting rather than in `uninstall()` (spec 2808, §12 5548).
- Non-cooperative code that ignores cancellation keeps `close()` pending; safe
  forced termination needs worker/process isolation (§7.5 3810ff).

`31-reload-and-restart.ts` demonstrates the user-visible contract: a call
running during a reload finishes on v1; the next call uses v2; after restart,
before install, the stored name resolves to nothing, and after install it
rebinds to v3.

### 1.6 Registry vs. persisted state

The registry is process-local and may outlive a Harness; it is not persisted
(spec 2648). Durable state stays in conversations, entries, tasks, documents.
Registry installs and settings changes make **no commit**, so they emit no
events and append no system entries; the next request preparation appends the
system delta (`spec 2916`).

---

## 2. `defineTool`: the tool contract and the call pipeline

### 2.1 Registration shape

```ts
type ToolRegistration<TParameters extends TSchema = TSchema,
                      TDetails extends JsonValue = JsonValue> =
  Tool<TParameters> & {
    readonly replay?: "safe" | "unsafe";            // default "unsafe"
    readonly executionMode?: "parallel" | "sequential";
    prepareArguments?(args: unknown): Static<TParameters>;
    readonly structuredOutputSchema?: TSchema;
    readonly callers?: readonly ("model" | "tools")[]; // default both
    readonly deferred?: true;
    readonly outputLimits?: { maxBytes?: number; maxLines?: number; retain?: "head" | "tail" };
    execute(args: Static<TParameters>, api: ToolExecutionApi<TDetails>, context: Context):
      Promise<ToolExecutionResult<TDetails>>;
  };
```

Source: `src/harness/types.ts:296`–`344`; spec 3033ff.

`defineTool()` infers `args` from `parameters` and `details` from what the tool
reports (`define.ts:12`). `execute` is declared as a **method**, not a property,
so differently typed tools can share one `tools` array (spec 3106).

Important defaults (spec 3120):
- `replay` omitted → `"unsafe"`.
- `outputLimits` omitted → 50 KiB, 2,000 lines, `retain: "head"`
  (`src/truncate.ts:12`–`13`).
- `executionMode` omitted → the settings' `toolExecution` (default
  `"parallel"`, `agent.ts:73`). One `sequential` call makes its whole round
  sequential (`generation.ts` startToolRound; spec 4173).

`parameters` is a TypeBox schema; the Harness validates arguments with pi-ai
`validateToolArguments()` before `execute()` and again after `beforeTool`
hooks (`tool.ts:264`, `:148`–`:166`). The stored call keeps what the model sent;
`prepareArguments` is a **pure repair** run before validation (e.g. `edit` turns
a JSON string `edits` into an array, `src/tools/edit.ts:52`–`76`, `:96`). A
throwing repair makes arguments invalid (spec 3240).

### 2.2 The call pipeline (one durable task per call)

`ToolTask` (`name: "pi.tool"`, version 2) has checkpoint phases `call` and
`execute` (`src/harness/tool.ts:125`, `:74`). A model-issued call is input
`{ kind: "model", assistant, callId }`; a nested call carries its call object
(`tool.ts:62`).

In the single `call` handler (`tool.ts:136`–`:180`):

1. Read the call: from the assistant entry for model calls, from the input for
   nested ones (`readCall`, `tool.ts:226`).
2. Resolve the tool: model calls among `agent.tools` (offered), nested calls
   among `agent.callable` (`resolveTool`, `tool.ts:215`). Not found →
   `tool_unavailable` error result, no execution.
3. `prepareArguments`, then validate.
4. Run the `beforeTool` hook chain. First `block` wins; otherwise later
   `arguments` replace earlier ones. A throw **blocks** the tool with the error
   text (spec 2901 table; `tool.ts:148`–`:160`).
5. Validate again.
6. One commit records **durable intent**: `{ phase: "execute", arguments, replay }`
   and sets the live slot `running`. From here on the arguments and the replay
   policy are fixed.
7. Build `api.env` with `HarnessOptions.env` right before executing, then call
   `execute(args, api, context)`.
8. Build the final result (fallbacks, `afterTool` chain, bounding,
   `structuredOutput` validation), then one commit settles: appends
   `pi.tool-result` for model calls, or writes the nested result into the
   caller's `NestedCallDoc`, marks the slot `done`, records usage.

Recovery re-enters at `execute` *only*: it never reruns `beforeTool` and passes
the stored arguments (`tool.ts:182`–`:197`; spec 3259). It reruns only when
**both** the stored policy and the current declaration (resolved now) say
`safe`; a current `unsafe` vetoes a stored-safe rerun, and a current `safe`
never upgrades a stored `unsafe`. A tool that no longer resolves counts as
unsafe. Otherwise it commits an `interrupted` error result built from the
slot's durable partial output/details/diagnostics and ends `failed` (which
records cancellation intent for owned conversations).

`durationMs` is measured only for the attempt that actually executed
(`tool.ts:420`), included when `execute()` threw; it is absent for calls that
never executed and for `interrupted`/`aborted` results (spec 4328).

### 2.3 `replay`

`replay: "safe"` promises the tool may run again after a crash. Consequences:

- nested calls and `api.createTask()` children are *not* created with
  `abandonOnRestart` (`tool.ts:376`), so a rerun reattaches to them;
- `executeTool()` reuses committed nested calls by key;
- random values, timestamps, and mutable document reads must be captured in a
  durable memo/checkpoint/input before being used, because a rerun re-derives
  them otherwise (spec 3262).

`replay` is not "exactly once": a nested call interrupted before its result
committed follows its own policy. A replay-safe tool with external effects
still needs idempotency (README 325; spec 3357).

### 2.4 `callers`, `deferred`, `modelTools`

- `callers: ["model"]` — only the model may call it. Used by `codemode`
  (`src/codemode/codemode.ts:246`) so scripts cannot start scripts, and by
  `tool_search` (`src/tool-search/tool-search.ts:61`).
- `callers: ["tools"]` — only other tools may call it; the model is never
  offered it. Use this for tools behind code mode/MCP (`spec 3262`).
- Omitted → both.
- `deferred: true` — not offered to the model until loaded; other tools may
  call it any time. `modelTools` must name it (array or `add`) for the model to
  see it. `control.addTools` writes names into `modelTools` (`agent.ts:100`),
  which is why loaded tools stay offered on that branch, also after a
  compaction (`README 331`).
- A conversation's `modelTools` **narrows** what the model is offered; it can
  never widen `tools` (§7.1 resolution; `types.ts:446`).

```ts
const codemode = defineTool({ name: "codemode", callers: ["model"], ... });
const search = defineTool({ name: "mcp__github__search", callers: ["tools"], ... });
await root.configure({ modelTools: [codemode] }, context);          // model sees only codemode
await root.configure({ modelTools: { remove: [bash] } }, context);  // scripts may still call bash
```

`conversation.agent()` resolves `tools` (offered to the model), `callable`
(nested calls resolve among these), and `deferred` (enabled deferred tools the
model may call but is not offered yet) (`agent.ts:263`–`:270`; `types.ts:460`).

### 2.5 The `execute` API

`ToolExecutionApi` (`src/harness/types.ts:205`–`294`; spec 3033ff) gives a tool:

| member | purpose |
|---|---|
| `taskId`, `conversationId`, `callId` | identity; `callId` is the provider call ID or `<parent>/<key>` |
| `registry` | the tool task's phase `RegistrySnapshot` |
| `agent(ctx)` | the conversation's resolved agent for this phase |
| `models` | current `HarnessOptions.models` (getter, read at each access) |
| `env` | environment built by `HarnessOptions.env` for *this call*; may be `undefined` |
| `now()` | Harness clock, for times a rerun compares against |
| `output(chunk, skipped?)` | append running output; becomes the result if `output` is omitted |
| `outputWindow` | tail window + pace for `ShellExecOptions.window`; `undefined` for head-retaining tools |
| `retainedOutput()` | `{ text, truncated }` — what the model will see |
| `diagnostic(d)` | record a model-visible remark (committed with next throttled commit) |
| `details(value, ctx)` | replace running details (no merge); resolves after the commit |
| `commit(fn, ctx)` | one transaction |
| `memo(name[, candidate], ctx)` | durable task memo (first-writer-wins when candidate given) |
| `createTask`, `getTask`, `waitForTask` | durable child tasks |
| `conversation(id, ctx)` | invocation-bound handle (submit/abort/waitForIdle) |
| `executeTool(name, args, ctx, { key?, progress? })` | nested call (§4) |
| `snapshot`, `snapshotAsOf`, `watchDoc` | document reads/observation (from `DocumentReader`/`DocumentObserver`) |

`api` is a **plain object**, so wrappers can spread it (`{ ...bash, execute }`)
without losing behavior (`spec 3400`). Every operation rejects after the
invocation ends; `output()` and `diagnostic()` throw after invocation end.

Tools reach files and processes **only** through `api.env`, never an
environment captured at build time. A throw from `env` becomes an ordinary
error result; a tool requiring an env and getting none throws
(`src/tools/env.ts` `requireEnv`; spec 3388).

### 2.6 Three result channels

`ToolExecutionResult` (`types.ts:150`–`170`):

| channel | goes to | stored? |
|---|---|---|
| `output: (TextContent\|ImageContent)[]` | the model (the `pi.tool-result` entry) | yes |
| `structuredOutput: JsonValue` | programs calling the tool (nested calls, code mode) | only for nested calls, in `NestedCallDoc` |
| `details` | UIs (live slot + result message `details`) | yes |
| `isError` | error flag on the result message | yes |
| `diagnostics` | rendered as a text block at the end of the content, plus `data.diagnostics` | yes |
| `usage` | added to `pi.usage.tools[toolName]` | yes |
| `control` | the generation's tool round | in the task result, not an entry |

Rules (README 270–303, spec 3300ff, `tool.ts:540`–`:632`):

- If `execute()` omits `output`, the retained `api.output()` text becomes one
  text item; no output becomes `[]`.
- If `execute()` omits `details`, the last `api.details()` value becomes the
  result details. That's deliberate: a renderer handles one details shape from
  first update to final result.
- `structuredOutput` is always the tool's *own* value. A tool with
  `structuredOutputSchema` must return one matching it (except on an error
  result, where it may be omitted); it is validated after `afterTool`, like
  arguments (schema compiled with TypeBox `Compile`, cached per schema object,
  `tool.ts:605`–`:633`).
- A tool **without** a schema must not return one; programs get its bounded
  output, collapsed: one text item → its string; one image → its
  `ImageContent`; none → `""`; anything else → the content list. Same for
  success and error (`outputValue`, `tool.ts:797`).
- Error results the Harness writes itself (unavailable, invalid, blocked,
  interrupted, aborted, abandoned, fault) have **no** `structuredOutput`; their
  diagnostics explain. A thrown error becomes a `tool_error` diagnostic.
- A nested call whose `structuredOutput` breaks the contract gets an error
  result with an `invalid_structured_output` diagnostic, without the broken
  value. A model-issued call simply loses it and the break is reported through
  `HarnessOptions.onReport` as an extension error (`tool.ts:575`–`:598`).
- The transcript stores only `output`, `details`, `diagnostics`, `usage`,
  `isError`, `durationMs` — never `structuredOutput` for model calls, and
  never `control`.

### 2.7 `output` limits, spill, and throttled progress

- `outputLimits` bounds what is retained, not the rate. Defaults 50 KiB /
  2,000 lines / `head`; `bash` uses `retain: "tail"` (`src/tools/bash.ts:153`).
- Retained output is an exact slice of whole lines (first lines for `head`, last
  for `tail`, trailing newline included). A single line longer than `maxBytes`
  is cut at the byte limit on a character boundary. Control characters other
  than tab/newline are removed from the retained text; accepting a chunk does no
  per-chunk sanitizing (spec 3420ff).
- `api.output()` never spills to a file (spilling needs a file system). A tool
  that must preserve everything spills through `ExecutionEnv`/`FileSystem` and
  reports the path in a diagnostic (`bash` does this).
- The environment's shell streams raw chunks and spills complete output once it
  crosses byte/line thresholds; `bash` pipes chunks into `output()`.
- Progress commits are **throttled** by `settings.progress.outputIntervalMs`
  (default 100 ms), adaptively: the first change after idle commits at once,
  then each commit delays the next by at least the interval *and* by its
  written size at 100 KiB/s. Changes coalesce (`spec 3435`; `publishProgress`,
  `tool.ts:483`). This is Harness policy, not part of `outputLimits`.
- Explicit text in result content is bounded by the same limits before
  persistence; non-text content is retained as declared by its pi-ai type.
  When bounding drops text, the Harness adds a `warn` diagnostic with code
  `truncated` stating lines/bytes dropped (`tool.ts:914`).
- `details()` resolves after the corresponding or coalesced commit. Abort/close
  may discard buffered updates; admitted commits settle; the terminal commit is
  the final flush for any still-pending `details()` promise (spec 3491ff).

### 2.8 Diagnostics

Diagnostics are a **channel, not text** (`types.ts:139`; spec 3455ff):

```ts
type ToolDiagnostic = { severity: "info" | "warn" | "error"; message: string; code?: string };
```

- Use them for truncation, spill paths, corrected paths, a file changed on
  disk, a capped search — anything about the *call* rather than its data.
- Every diagnostic is model-visible: the content ends with one text item:

```text
<harness>
[warn] output truncated: 51,204 lines, 2,301,112 bytes dropped
</harness>
```

  and the `pi.tool-result` entry stores the structured list as
  `data: { diagnostics }`. The stored message equals what the model saw; UIs
  and code read the list. `warn` does not set `isError` (`renderDiagnostics`,
  `tool.ts:924`).
- Settlement order: diagnostics recorded through `api.diagnostic()`, then those
  in the result, then the Harness's own. Information only for UIs belongs in
  `details`.

### 2.9 Control: `terminate`, `handoff`, `addTools`

`ToolControl` (`types.ts:129`):

- `terminate: true` — the run ends without another model request **only when
  every result of the round** requests it (`finishToolRound`,
  `generation.ts:681`; spec 3590). `false` is a no-op.
- `handoff: "..."` — any handoff in the round ends the run after appending a
  `pi.reset` entry with `head: "self"` and the text as a user message, exactly
  what `reset(handoff)` writes. The **last** one in call order wins.
- `addTools: string[]` — written into the stored `pi.agent` `tools` and
  `modelTools` by the round (`addTools`, `agent.ts:100`; spec 4377). Names are
  written without consulting the registry, so a tool that is not registered now
  is offered once it is. An unset `tools` already enables everything and is
  left alone.

`submit_plan` in `27-plan-mode.ts` is the canonical `terminate` example: it
writes the plan into the extension's document and returns
`{ output, control: { terminate: true } }`.

### 2.10 Usage

A result may carry `usage` (spend of the execution itself, e.g. a model call).
It is stored on the tool-result message and added to
`pi.usage.tools[toolName]` in the same commit (`appendToolResult`,
`tool.ts:889`; spec 3588/4404). A tool that runs an owned conversation must
**not** report that conversation's spend again — the child's own `pi.usage`
already counts it (`spec 5554`).

### 2.11 The error results the Harness writes

`harnessError(code, message)` → `{ output: [], isError: true, diagnostics: [error] }`
(`tool.ts:843`). Codes (spec 3620): `tool_unavailable`, `invalid_arguments`,
`blocked`, `interrupted`, `aborted`, `tool_error` (a throw from `execute()`),
plus `abandoned` for a nested call whose caller ended with a restart. Content is
the durable partial output, if any; `details` is the last reported value.

A thrown `execute()` (or a throwing `env`) becomes a `tool_error` result and the
task ends `failed`; ending failed records cancellation intent, so conversations
the call owns (which nothing supervises anymore) are aborted. A returned
`isError: true` still ends `completed`, and its owned work survives (spec 4336).

### 2.12 Hooks around tools

`beforeTool(call, api, ctx)` runs before intent; `afterTool(call, result, api, ctx)`
runs after execution and before the result commits (`tool.ts:148`, `:559`).
Both see `call.parent` for nested calls. Details in §8.

---

## 3. Built-in tools

Package subpath `@earendil-works/pi-durable/tools` (`src/tools/index.ts`).
Nothing installs them automatically (spec 3630).

```ts
export function createCodingTools(options: ReadToolOptions = {}) {
  return defineExtension({
    name: "coding-tools",
    tools: [createReadTool(options), createWriteTool(), createEditTool(), createBashTool()],
  });
}
export const CodingTools = createCodingTools();       // no image processor
```

(`src/tools/index.ts:31`–`39`.) `createPowerShellTool()` adds a `powershell`
tool (`src/tools/bash.ts:168`). `createCodingTools({ images })` adds an image
processor for `read` (`README 261`).

All four use only `api.env`; without an environment they fail with an error
result (`requireEnv`, `src/tools/env.ts`; spec 3444).

### 3.1 `read`

Input: `{ path, offset?, limit? }` (`src/tools/read.ts:30`–`34`).
- Opens the path through `env.openBinaryReader`, detects an image by **content**,
  and counts/locates the selected lines with `scanLines`; only the shown head
  is actually read and decoded. So cost/transfer is bounded by the output
  limits plus one pass over the file inside the environment. Result equals
  "decode whole file, split on \n, select, truncate" exactly.
- If the file changes while it is read, it is read again once, then fails
  (`read.ts:100`–`:131`). An image must be whole: one that grows is re-read.
- Limits: 2,000 lines / 50 KiB head (`DEFAULT_MAX_LINES`/`DEFAULT_MAX_BYTES`,
  `src/truncate.ts:12`). Diagnostics say `Showing lines A-B of N. Use
  offset=… to continue.` or that a single line exceeds the byte limit, with a
  `sed`/`tail` suggestion (`read.ts:277`–`:310`). `details.truncation` carries
  the structured truncation result.
- Images (`readImage`, `read.ts:138`):
  - Limits come from the conversation model's `inputLimits.images.resize`, each
    absent field from `DEFAULT_IMAGE_LIMITS` = 2000x2000 px, 4.5 MiB base64
    (`src/tools/image-processor.ts:12`) — below Anthropic's 5 MB.
  - **Without** an `ImageProcessor`, PNG/JPEG/GIF/WebP pass through undecoded
    when the base64 fits the byte limit (checked before reading) and the
    header's dimensions fit. BMP and other formats → error result code
    `unsupported_image`.
  - **With** one, `processor.prepare(bytes, mimeType, limits)` decodes, applies
    EXIF orientation, converts BMP→PNG, shrinks to fit, returns
    `{ data, mimeType, resized?, convertedFrom? }`. The diagnostic says what
    happened, including the factor to map coordinates back.
  - Output is one image block plus an `info` diagnostic code `image`; programs
    get the bare `ImageContent` (the diagnostic is not content).
  - If the conversation model does not take images, the image is still
    returned; pi-ai substitutes a placeholder in requests and the diagnostic
    says so (`read.ts:185`; README 258).
- Processors: `@earendil-works/pi-durable/images` (`createPhotonImages(wasm)`),
  `/images/node` (worker thread, exits after 30 s idle, `{ worker: false }`
  inline), `/images/cloudflare`. None is loaded unless imported
  (`README 250`–`264`; spec 3614).

### 3.2 `write`

`{ path, content }` (`src/tools/write.ts:7`). Resolves the path, takes the
per-file mutation queue, writes (creating parent directories), returns
`Successfully wrote to <path>` (`write.ts:26`–`:33`). It aborts between steps
if `context.abortSignal` is aborted.

### 3.3 `edit`

`{ path, edits: [{ oldText, newText }] }` (`src/tools/edit.ts:26`–`34`).
- `prepareArguments: prepareEditArguments` repairs common model mistakes: a
  JSON-string `edits`, a single edit object, or a legacy top-level
  `oldText`/`newText` pair (`edit.ts:52`–`:76`).
- Requires at least one edit. Strips BOM, detects line ending, normalizes to LF,
  applies non-overlapping replacements to the **original** text, restores line
  endings, writes, then builds a diff and a unified patch (`edit.ts:100`–`:140`).
- Output: `Successfully replaced N block(s) in <path>.`; `details` =
  `{ diff, patch, firstChangedLine? }` (`EditToolDetails`, `edit.ts:73`).
- `edit` and `write` serialize their read-modify-write of one file **within the
  process**, keyed by `env.id` + canonical path, so two calls with fresh
  environment objects over one file system still queue. Not a lock against
  `bash` or other processes (`src/tools/file-mutation-queue.ts:33`; spec 3646).

### 3.4 `bash`

`{ command, timeout? }` (`src/tools/bash.ts:8`–`11`). Options:
`commandPrefix` (prepended as its own line, e.g. `source .venv/bin/activate`)
and `prepare(execution, api, ctx)` to mutate `{ command, cwd, env, inheritEnv }`
before running (`bash.ts:38`–`52`).

Execution (`runCommand`, `bash.ts:87`):
- `env.exec(command, { cwd, env, inheritEnv, timeout, onOutput, spill: { afterBytes: 50 KiB, afterLines: 2000 }, window: api.outputWindow }, ctx)`.
- Output streams to `api.output(text, info.skipped)`; the environment may omit
  output outside the retained tail and report it as `skipped`, so dropped
  counts stay exact (spec 3475).
- Complete output past the thresholds is spilled to a file; the path is
  reported as an `info` diagnostic code `full_output`.
- Retain `tail`; the result is `structuredOutput: { output, truncated,
  fullOutputPath?, exitCode }` (`shellStructuredOutputSchema`, `bash.ts:21`).
- `exitCode === 0` → success, content is the retained output. Nonzero → error
  result with an `exit_code` diagnostic, still carrying output and
  `structuredOutput` (so code mode scripts resolve with it and check
  `exitCode`, and the details row is an error row).
- A timeout **throws** (`Command timed out after N seconds`), which becomes a
  `tool_error` result that still carries the output and diagnostics.
- The tool description advertises the limits: last 2,000 lines or 50 KB,
  complete output in a temp file.

`powershell` mirrors `bash`: tries `pwsh` then `powershell`, starts the program
directly with `-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command`,
prepends a UTF-8 console encoding line, and skips a program that cannot start
(`spawn_error`) to try the next (`bash.ts:161`–`:184`).

### 3.5 The image processor contract

```ts
type ImageProcessor = {
  prepare(bytes: Uint8Array, mimeType: string, limits: ImageLimits):
    Promise<PreparedImage | undefined>;
};
```

`PreparedImage` = `{ data (base64), mimeType, resized?: { from, to },
convertedFrom? }` (`src/tools/image-processor.ts:24`–`37`). Returning
`undefined` produces an error result. `INLINE_IMAGE_TYPES` is
png/jpeg/gif/webp; everything else (BMP) needs conversion.

### 3.6 `tool_search`

`@earendil-works/pi-durable/tool-search` exports
`createToolSearchExtension()` (`src/tool-search/index.ts`). The tool
(`src/tool-search/tool-search.ts:55`):

- name `tool_search`, `callers: ["model"]`, `replay: "safe"`;
- input `{ query, limit? }`, default limit 8;
- searches `(await api.agent(context)).deferred` with BM25 over name, name with
  `_`→space, description, and parameter names/descriptions (`searchText`,
  recursive `schemaText`);
- returns a text list of matches plus `details: { loaded }` and
  `control: { addTools: loaded }` so the next request offers them;
- description is fixed so it does not change as deferred tools register (e.g.
  MCP servers connecting).

Ranking lives in `src/search.ts` (`rankDocuments`, line 52) and is shared with
code mode's `searchTools()`.

---

## 4. Nested tool calls (`api.executeTool`)

### 4.1 What happens

`api.executeTool(name, args, ctx, { key?, progress? })` creates a **nested
`pi.tool` task owned by the calling tool task** and waits for it
(`tool.ts:390`–`:425`; spec 3128ff). The nested call:

- resolves the tool among the agent's `callable` tools (enabled and
  `callers` includes `"tools"`);
- runs the whole tool pipeline, including `ToolTask` hooks, which see
  `call.parent = { taskId, callId }`;
- gets its own task ID (idempotence/ownership), its own output limits, its own
  replay policy, its own live row;
- returns its result to the caller, **never** to the transcript.

Returned `NestedToolExecutionResult` (`types.ts:172`): `{ taskId,
structuredOutput?, isError, details?, diagnostics, usage?, durationMs? }`.
It does **not** contain the model-facing `output` and `control` does not apply.

A blocked, invalid, thrown, interrupted, or aborted nested call returns an
`isError` result. A nested task the scheduler faulted or orphaned returns a
synthesized one (`fallbackResult`, `tool.ts:816`):
`Tool <name> failed: <msg>` / `could not resume: <reason>`.

`executeTool()` itself **rejects** once `execute()` has returned, when the
caller is aborted, or when the Harness closes. Cancelling the `context` stops
only the *wait*; the nested call runs on.

### 4.2 Keys and the call ID

- Each nested call has a key: by default its position among **this
  invocation's** nested calls (`"1"`, `"2"`, …), unless the caller passes
  `{ key }` (`tool.ts:392`).
- The nested call ID is `<parentCallId>/<key>` (`startNestedCall`,
  `tool.ts:727`). That is the `toolCallId` consumers match in events; never
  parse it (spec 4849).
- An explicit key must be non-empty, contain no `/`, not be `__proto__`, and
  not be a positive integer (so it never collides with a default key)
  (`checkKey`, `tool.ts:943`).
- A replay-safe caller that reruns after a crash and calls in the same order,
  or passes the same keys, gets back the nested calls it already made —
  finished or still running — instead of starting new ones. Reusing a key with
  another tool name or non-structurally-equal arguments **throws**
  (`startNestedCall`, `tool.ts:740`–`:755`).

### 4.3 Documents and lifecycle

One commit creates: the nested task, its live slot, and its member of
`NestedCallDoc` (`pi.tool.nested-call`), a **task-scoped document family of the
caller** keyed by the call's key, holding `{ taskId, result? }`
(`tool.ts:106`; spec 3170). One document per call, so admitting a call rewrites
no other call's document. The family retires with the caller.

- The nested call's terminal commit writes exactly what `executeTool()` returns
  into `result` and sets the slot `summary` (`isError`, `durationMs`, `usage`,
  up to 500 chars of error text) (`tool.ts:670`–`:685`).
- No `output` is stored, so an image or a `bash` tail is stored once.
- A caller is never terminal before its owned nested calls, so the write always
  finds its documents open. A member naming another task throws.
- Every nested result is gone from storage once the caller is terminal.

### 4.4 Restart, abandonment, cleanup

- A caller that is **not** replay-safe creates its nested calls (and its
  `api.createTask` children owned by the task, unless the options say
  otherwise) with `abandonOnRestart: true` (`tool.ts:376`). It never resumes,
  so neither do they: a later Harness aborts them with `abortReason:
  "restart"` before any of it runs (README 349).
- A nested call interrupted by a crash **before its result committed** follows
  its own `replay` policy: safe → rerun; otherwise `interrupted`.
- Before a caller settles, by any path, it lets admission commits started by
  its invocation commit, then aborts every live nested call it owns (found via
  `runtime.ownedTasks`), marks them all before waiting for any, and waits so
  they settle into their slots before the caller's settlement removes them
  (`settle`, `tool.ts:637`–`:700`).
- An abort arriving during this cleanup still aborts the caller, whose finished
  result is then replaced by the `aborted` one.
- A crash between the caller's return and its result commit leaves it in
  `execute`: a replay-safe caller reruns and finds its nested calls by key;
  any other caller settles `interrupted`, and its nested calls were abandoned
  before they could run.

### 4.5 Live state and events

While the caller runs, its nested calls appear in
`docs["pi.live"].nestedTools` in creation order (parent before children, task
IDs ascending) (`spec 3995`; `LiveState`, `types.ts` region / `src/harness/live.ts`):

```ts
{ callId: "<parent>/<key>", parentCallId, parentTaskId, taskId, name,
  arguments, status: "pending" | "running" | "done",
  output?, droppedBytes?, droppedLines?, details?, diagnostics?,
  summary?: { isError, durationMs?, usage?, error? } }
```

- `arguments` are the call's arguments as passed at admission; once it
  executes, the arguments it runs with after repair/hooks/coercion
  (`tool.ts:169`–`:175`).
- `progress: false` commits only the status to the slot — no running output,
  details, or diagnostics. The result still carries details/diagnostics and a
  schema-less tool's output as `structuredOutput`; but an interrupted/aborted
  call's result is built from its slot, so it then has none (`spec 3180`).
- When any call settles, its terminal commit removes the nested slots below it
  transitively by `parentTaskId` (its left-running nested calls were aborted
  first). `endRun` and the generation's `tools` phase remove `nestedTools`
  with `tools` (spec 4100ff).
- Events: the same as tool slots, with `parentToolCallId` and `parentTaskId`.
  A nested call ends with its `result` (taken from the `NestedCallDoc` value its
  terminal commit published), or without one after a fault/orphan
  (spec 4922ff). Snapshots show done nested slots with their `summary`, not
  their result; a late subscriber reads a live caller's results from its
  `NestedCallDoc`.

### 4.6 Nesting depth, usage, and the caller's result

- Nothing bounds nesting depth; a tool with the default `callers` may even call
  itself. Restrict `callers` where that matters (README 320; spec 3186).
- Nested calls start when made, whatever their `executionMode`; the caller
  decides what runs at once by what it awaits (spec 3380).
- The nested result's `usage` is counted under its own tool when it settles. A
  caller that passes it on in its own result counts it **twice** (spec 3388).
- The caller's result message lists none of its nested calls (no pi-ai
  `nestedCalls`); their task records keep every call and its arguments. A tool
  that wants a list in its result (code mode) writes one into its own `details`
  (spec 3407).

### 4.7 Worked example

```ts
const testsPass = defineTool({
  name: "tests_pass",
  description: "Run the test suite and say whether it passed",
  parameters: Type.Object({}),
  execute: async (_args, api, context) => {
    const run = await api.executeTool("bash", { command: "npm test" }, context, { progress: false });
    const exitCode = (run.structuredOutput as { exitCode: number } | undefined)?.exitCode;
    return { output: [{ type: "text", text: exitCode === 0 ? "passed" : "failed" }] };
  },
});
```

`README 309`–`326`. Note `bash`'s result exists even for a nonzero exit
because it declares a schema; a timeout still yields `isError` with no
`structuredOutput`.

---

## 5. Code mode

Package subpath `@earendil-works/pi-durable/codemode` (`src/codemode/index.ts`).
One call = one model-written JavaScript program running in a QuickJS VM; the
script calls the conversation's tools as nested calls, and only the script's
output/return value reaches the model.

### 5.1 The extension and the tool

```ts
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";

registry.install(createCodemodeExtension({
  sandbox: new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 }),
  namespaces: [{ name: "github", description: "GitHub", prefix: "mcp__github__" }],
  inlineBudget: 3000,
  models: true,
}));
```

`createCodemodeExtension` (`src/codemode/codemode.ts:253`) returns
`{ name: "codemode", tools: [codemodeTool, ...modelTools], sections: [section("codemode", …)] }`.
Options (`CodemodeToolOptions`, `codemode.ts:216`): `sandbox` (required),
`namespaces`, `inlineBudget` (default 3000 estimated tokens), `models` (default
true), internal `globals`.

The tool itself (`createCodemodeTool`, `codemode.ts:236`):

- name `codemode`, input `{ code: string }`;
- `callers: ["model"]`, `replay: "safe"`;
- `outputLimits: { maxBytes: 4 MiB, maxLines: 100_000 }` — the script's own token
  budget is the primary bound; these only stop a runaway;
- `constrainedSampling: { type: "grammar", variants: { openai_lark:
  CODEMODE_SOURCE_GRAMMAR } }` — capable models write raw JavaScript instead of
  a JSON-escaped string (pi-ai applies it only for models that support it);
- fixed description (`codemodeDescription`): the script environment and globals
  (raw JS body, top-level await/return, no Node/FS/network/timers, `tools.*`,
  restart survival, `// @options:` line).

The script's optional first line is
`// @options: {"max_output_tokens": 10000, "timeout_ms": 60000}`
(`src/codemode/describe.ts:32`; parsed by pi-codemode's `parseCodemodeSource`).

### 5.2 The sandbox and deterministic replay

`@earendil-works/pi-codemode` runs scripts in a QuickJS VM compiled to
WebAssembly. For Durable it is used in **host-controlled deterministic mode**:
`sandbox.start(code, options)` returns a run whose calls go to the host
(`onCall`), whose results the host feeds back with `run.deliver(seq, now, id,
outcome)`, and which reports `onStarted(fingerprint)` and `onIdle(seq, issued)`
(`packages/codemode/src/runtime/execution.ts:530`, `:261`, `:343`–`:346`).

Determinism is the whole trick (header comment, `codemode.ts:1`–`:36`): given
the same start data, clock, seed, and results in the same order, the VM makes
the same calls with the same arguments. The VM runs with a virtual clock
starting at `startedAt`, seeded randomness, and UTC.

Three documents, two scoped to the call's task (`codemode.ts:124`, `:150`,
`:163`):

| doc | scope | contents |
|---|---|---|
| `pi.codemode.run` | task | `start` (written once before the VM starts: module version, `startedAt`, `seed`, `fingerprint` once reported, `deadline`, tools, namespaces, globals, `maxOutputTokens`, store snapshot) and `result` (outcome, written once) |
| `pi.codemode.journal` | task | `entries` in delivery order: VM call id, `at` (clock), `issuedAfter` (calls the VM had issued after processing it), and for a global its name/args/outcome; plus `firstIssued` |
| `pi.codemode.store` | conversation | `store()`/`load()` values; `history: "rewindable"`, `fork: "asOf"`; a successful script's writes are applied per key in the transaction that writes its `result` |

Live flow:
1. `execute(code)` parses options, resolves the agent, builds `DeclaredTool[]`
   from `agent.callable` (name, JS identifier, sample declaration, `structured`,
   `hidden` for `pi.codemode.*`), namespaces, globals, and the store snapshot;
   one commit writes `run.start` (or returns an existing `result`).
2. It starts the VM. Before anything is delivered or admitted, the VM's
   fingerprint is compared with the recorded one (or recorded on the first run)
   — the `gate` (`checkFingerprint`, `codemode.ts:615`).
3. Each script call becomes `api.executeTool(name, args, ctx, { key: "c<id>" })`
   — the key is the VM's own call number (`callTool`, `codemode.ts:822`).
   A finished call's result is appended to the journal, then delivered as result
   number `entry index + 1`, with the clock at the entry's time.
4. A call is launched only once the **issued count** of the drain that made it
   is committed (`pump`, `codemode.ts:966`; `launchCovered`). One journal commit
   in flight at a time; later results join the next. Acknowledged counts are
   recorded with the next journal commit, or at once when the VM has processed
   everything delivered — "a script waiting on a long call is where a restart
   usually finds it."

### 5.3 Restart behavior

`execute()` reruns after recovery (the tool is replay-safe):

- A stored `result` returns immediately, without a VM.
- Otherwise the call ends with a stored error result (admitting no new nested
  call) when:
  - `CODEMODE_MODULE_VERSION` differs (`codemode.ts:86`, currently 2), or
  - the `timeout_ms` deadline passed meanwhile, or
  - the VM's fingerprint differs (before delivering or reattaching anything).
- Otherwise the VM starts from `start` and the journal is delivered in order,
  each entry once the VM has issued its call. A tool's result comes from its
  nested call by key; a global's from the journal after comparing name and
  arguments.
- Calls the journal does not have are **held** until the last journaled result is
  acknowledged. On a rerun, every held call's key is checked against its stored
  nested call, whatever the target; only when none differs are they launched.
  Later calls are new.
- **Divergence** ends the call with a stored error result, then stops the VM
  with an error the script cannot catch. Divergence cases (spec 3880ff;
  `onIdle`, `deliverReplayed`, `release`):
  - a count that differs from a recorded `issuedAfter` (or `firstIssued`);
  - a VM that waits without having issued the next entry's call;
  - a key/global called with another name or arguments;
  - a script that ends while processing an entry whose `issuedAfter` was
    recorded (or during its first run with a non-empty journal), or before
    issuing a call that a later entry answers.
- A run the sandbox ends as `aborted` **without the call asking for it** (host
  closed the sandbox, e.g. shutting down before closing the Harness) decides
  nothing: no outcome is stored and the call ends with its invocation, so a
  later attempt replays the script (`codemode.ts:466`–`:486`).
- Nested calls admitted before the restart may resume on their own whatever the
  rerun decides; the call's cleanup aborts them.

The practical guarantees: **finished nested calls never run again**; the script
resumes where it was; external effects of a replay-safe nested tool still need
their own idempotency.

### 5.4 Namespaces, discovery globals, and the prompt section

- `namespaces: [{ name, description?, instructions?, prefix }]` groups tools by
  name prefix; the **longest matching prefix wins** (`namespaceOf`,
  `describe.ts:71`). Typical use: one per MCP server (`mcp__github__`).
- The `codemode` section (`codemodeSection`, `describe.ts:118`) lists
  `agent.callable` tools (not `pi.codemode.*`, not `deferred`) as TypeScript
  declarations, grouped: ungrouped tools first, then namespaces by name.
  Tool sections are picked to fit `inlineBudget` (default 3000 estimated tokens,
  4 chars/token) by `selectCatalog`: in each round every group places its
  **cheapest remaining** tool; a group whose next tool does not fit drops out
  while others continue. So every namespace is represented before any namespace
  is complete (`describe.ts:96`). If tools are left out, the text says so and
  points at `searchTools()`; a namespace heading is annotated `(some tools not
  listed)` / `(tools not listed)`.
- Globals (`DISCOVERY_GLOBALS`, `codemode.ts:230`) are answered from the start
  data and journaled like any global (`discover`, `codemode.ts:910`):
  - `ALL_TOOLS` — `{ name, description }` with JS identifiers;
  - `await searchTools(query, { limit?, namespace? })` — BM25 over name, name
    with `_`→space, description, namespace name/description; default limit 8;
  - `await describeTool(name)` — the tool's rendered sample/description;
  - `await describeNamespace(name)` — `{ name, description?, instructions?,
    tools }`.
- Other globals: `text(value)`, `image(dataUrlOrImageBlock)`, `console.log(...)`,
  `exit()`, `store(key, value)`, `load(key)`, top-level `return`.

### 5.5 `models.*`

With `models` on (default):

- **Catalog** globals (journaled, `headers` removed because configured headers
  can carry credentials): `models.getModelsOfType(type, provider?)`,
  `models.getAvailableOfType(...)` (configured auth only),
  `models.getModelOfType(type, provider, id)`; `type` is `"chat"`, `"image"`,
  or `"classifier"` (`CATALOG_GLOBALS`, `src/codemode/models.ts:31`;
  `catalogCall`).
- **Paid effects** `models.classify(model, { state, images?, questions })` and
  `models.generateImages(model, { input })` run as **internal tools** of the
  extension: `pi.codemode.models.classify` and
  `pi.codemode.models.generateImages`, `callers: ["tools"]`
  (`CLASSIFY_TOOL`/`GENERATE_IMAGES_TOOL`, `models.ts:18`–`20`). The code mode
  tool turns the script's global call into a nested call of that tool
  (`asToolCall`, `codemode.ts:1010`), so each gets its own durable task, live
  row, abort, usage accounting, and replay policy.
- Internal names are `hidden`: never in the section, `tools`, `ALL_TOOLS`, or
  tool search. Their rows show a failed one as an error.
- At most **4** such calls run at once (`MAX_CONCURRENT_MODEL_CALLS`,
  `models.ts:34`); a call waiting for a slot when the script has ended is not
  started.
- They declare schemas, so like any schema tool they resolve with the model's
  result whatever its `stopReason`; the script checks it.
- A script that received generated images and showed none gets a note in its
  result (`formatResult`, `output.ts:191`).

### 5.6 Result formatting and truncation

`formatResult` (`src/codemode/output.ts:175`), copied from the coding agent:

- Header: `Script completed` / `Script failed`, `Wall time N.N seconds`,
  `Output:`.
- Text items: with more than one, each starts with `==> text N/M <==`;
  `console` lines are collected into one `<console_output>` block after the
  other output (`formatItems`, `output.ts:44`).
- A successful script's non-`undefined` return value is appended as text.
- Failure appends `Script error:` plus a stack/`Script timed out`/
  `Script aborted`/`Script sandbox failed` head and
  `Tool calls made before the failure (they are not undone): name (status), …`
  or `No tool calls were made.` (`formatError`, `output.ts:154`).
- Adjacent text items are joined, each part starting on its own line, in a way
  that avoids quadratic concatenation (`joinAdjacentText`).
- Token budget: `max_output_tokens` (default 10,000, `output.ts:22`). Budget =
  `min(maxTokens*4, maxBytes/4)`; lines are also bounded by
  `(maxLines-100)/2`. Past it, the text keeps its **start and end** with
  `Warning: truncated output (original token count: …)`, `Total output lines: …`,
  `… N tokens truncated …`, and the complete text is written to `output.txt`
  (path in the text and in `details.fullOutputPath`).
- Images are saved to files (`image-<n>.<ext>`) and preceded by a text item
  naming the path, type, and byte count; an image shown twice is saved once. A
  failed write becomes part of the label and never discards the result
  (`saveImages`, `output.ts:129`).
- The Harness then applies the tool's `outputLimits` (4 MiB / 100,000 lines)
  **without** a spill file, so text can also be cut when it exceeds ~1 Mi
  characters or the line limit, whatever `max_output_tokens` says (spec 3905).
- Files go into a temp directory of the environment created once and recorded
  in the run document (`outputDir`) **before** writing, under fixed names, so a
  rerun after a crash overwrites them instead of piling up (`outputDir`,
  `codemode.ts:600`).

`details` (`CodemodeToolDetails`, `codemode.ts:191`): `{ calls, fullOutputPath? }`
where each call is `{ id, name, args (cut), status: "ok"|"error"|"cancelled",
durationMs?, error (cut) }` in call order, written once with the result. Calls
still running or not launched when the script ended are `cancelled`. While the
script runs, UIs use `pi.live.nestedTools` instead.

### 5.7 Tool result mapping inside the script

`outcomeOf` (`codemode.ts:278`):

- A tool with `structuredOutputSchema` resolves with its `structuredOutput`,
  **also on an error result that carries one** (e.g. `bash` with a nonzero
  exit resolves `{ output, exitCode, … }`; scripts check `exitCode`).
- A schema-less tool resolves with its text output (images left out), matching
  its `Promise<string>` declaration.
- Every other error **rejects** with the schema-less text as message when not
  empty, else the error diagnostics' messages; the value, if any, is on
  `error.structuredOutput`.
- Which tools declare a schema is recorded in the start data, so a resumed
  script maps results as it began.

### 5.8 Sandbox choice and Cloudflare

| Runtime | Sandbox | Import |
|---|---|---|
| Node/Bun | `CodemodeSandbox` (worker thread) | `@earendil-works/pi-codemode` |
| Cloudflare Workers/DO | `RemoteCodemodeSandbox` (QuickJS VM in a Durable Object in a **separately deployed** Worker) | `@earendil-works/pi-codemode/portable` |
| Anything else with Wasm, blocking OK | `InlineCodemodeSandbox` | `/portable` |

(`packages/codemode/README.md:10`–`13`, `:130`–`145`.) On Cloudflare the VM must
not live in the session's Durable Object: QuickJS runs synchronously, so a
ten-second computation blocks the session object for ten seconds. A separate
Worker keeps the delay near 50 ms; tools and call records stay in the session,
and each call travels back over Workers RPC. Bind with `script_name`, use
`getByName(sessionId)` for one object per session (scripts take turns) or a
random name per execution. Deploy `CodemodeSandboxDurableObject` from
`@earendil-works/pi-codemode/cloudflare`.

### 5.9 Code mode in one paragraph for the tutorial

"The model writes a program instead of one tool call at a time. Every
`tools.foo()` inside it is a real, durable, observable tool call — with its own
task, hooks, limits, usage, and abort — but its result stays inside the sandbox.
The program is replayable: Durable journals each result it hands the VM, and
after a crash it restarts the VM and feeds the same results back in the same
order, so finished calls are never repeated and the script continues from where
it was. If the script would take a different path this time, the call fails
instead of guessing."

---

## 6. System prompt

### 6.1 Principles

- Durable has **no durable prompt sections**. The conversation's resolved agent
  produces the desired sections for each request; the transcript's `pi.system`
  entries are the only durable record of what the model saw (`spec 3658`).
- Sources of prompt text: selected extensions' `sections` plus the agent's
  `instructions`. There is no separate builder (`spec 3714`).
- Sections render **in agent order** before every request: extension order, a
  later extension's same-key section replacing the earlier in place, and
  `instructions` last (`agent.ts:257`–`:265`).

### 6.2 Section rendering

`PromptInput` (`types.ts:347`; spec 2652):

```ts
{ conversationId, agent, env, shown: Record<string, string>, read: DocumentReader }
```

- `agent.tools` are the tools offered in *this* request.
- `env` is built by `HarnessOptions.env` for this preparation.
- `shown` is the section map already in effect after replaying the transcript.
- `read.snapshot(...)`/`snapshotAsOf(...)` read committed documents.

`renderSections` (`src/harness/prompt.ts:25`):

- `undefined` omits a section.
- `tag` omitted/true → `<key>\n...\n</key>`.
- A section that **throws** keeps its previously shown text (if any) and is
  reported as an extension error; the request is still sent. Errors after the
  generation invocation is cancelled propagate; an abort error of the section's
  own (e.g. its fetch timing out) is an ordinary failure (`prompt.ts:33`–`:43`;
  spec 3719).

Minimal prompt: one untagged section.

```ts
const Chat = defineExtension({
  name: "chat",
  sections: [section("preamble", () => "You are a helpful assistant.", { tag: false })],
});
```

A conversation's prompt varies through extension selection, `instructions`,
`input.env`, and `input.read` — no section checks whether it runs in a subagent
(spec 3732). Renderers **must be deterministic** for equal inputs: an embedded
timestamp appends a system delta and invalidates provider prompt caches.

`15-system-prompt.ts` shows three patterns: an untagged preamble, a `cwd`
section reading `input.env?.cwd`, and a wrapper (`wrapSection("preamble", …)`)
that appends "Be terse." without replacing the section.

### 6.3 Storage as positional `pi.system` entries

Prompt and tool changes are stored directly as pi-ai `SystemMessage` values at
their transcript positions, always with `content: ""` (`spec 3662`):

```ts
type SystemEntry = EntryRecord & { kind: "pi.system"; model: readonly [SystemMessage] };

const baseline = { role: "system", content: "", sections: { preamble, cwd },
                   toolsAdded: allEffectiveTools, timestamp };
const delta    = { role: "system", content: "", sections: { cwd: nextCwd, legacy: null },
                   toolsRemoved: [{ name: "read" }], toolsAdded: [nextRead], timestamp };
```

Generation preparation (`spec 3690`; `generation.ts:133`–`:205`):
1. Resolve the agent and replay the active transcript's system messages into
   shown sections and offered tools (`replaySections`, `prompt.ts:9`).
2. Desired tools = `agent.tools`, in order.
3. Build the env, render `agent.sections` in order.
4. Compare with the replayed state and append **one** positional `pi.system`
   entry when they differ (`planSystemEntries`, `prompt.ts:66`).

Replay rules (`prompt.ts:9`; spec 3753): non-empty `content` appends
instructions; a section string sets/replaces without moving; `null` removes;
re-adding appends to the ordered map. Within one message, tool removals happen
before additions, so a same-name replacement gets the new declaration and
position.

Planning (`planSystemEntries`, `prompt.ts:66`):
- **Head rebaseline:** if the active context has a head marker and no
  `pi.system` entry was appended after it, the new entry is a complete baseline
  containing every desired section in order and every effective tool
  declaration, plus `ContextEdit` omissions for every earlier retained
  `pi.system` entry. It is written even when it restates the replayed values, so
  every later preparation finds a `pi.system` entry after the marker. Takes
  precedence over ordinary patching (spec 3774).
- **Order mismatch** without a head: one commit appends **two** entries — the
  first removes every shown section with `null`, the second re-adds every
  desired section in order (`planSections`, `prompt.ts:122`).
- Otherwise: the minimal patch of changed values and `null` removals, or
  nothing.
- Tool changes are planned separately (`planTools`, `prompt.ts:100`) and ride on
  the last planned entry, or on one entry of their own. Declarations compare
  with pi-ai `declarationsEqual()` and are written with `toToolDeclaration()`,
  so application metadata never enters the transcript. A changed declaration is
  removed and re-added in the same message. If replay (keep retained + append
  additions) would not produce the desired order, every offered tool is removed
  and every desired tool re-added in order.

### 6.4 Cache behavior

- Only what changed is sent again, which keeps provider prompt caches warm
  (README 368).
- Stored rendered strings in historical `SystemMessage.sections` remain
  authoritative even if the renderer changes (spec 3800).
- Pi-ai decides whether to send messages positionally to a capable provider or
  fold them into one leading system message; Durable does not rewrite its stored
  transcript for provider compatibility.
- Cache-defeating situations (all are contracts, §12): a section that returns
  something different each time; a conversation on the default extension
  selection, which changes whenever settings or installed extensions change
  (each change appends `pi.system` entries); and a tool change that rewrites
  the request's tool list when no leading system message exists (context rule
  10, spec 279–300).

### 6.5 Instructions

`instructions` is stored in `pi.agent`, rendered **last** as the section
`instructions` (`INSTRUCTIONS_KEY = "instructions"`, `agent.ts:40`, `:262`).
Wrappers do not apply to it (spec 2864). It is copied to a task-owned child
conversation with the rest of `pi.agent` and can be replaced/cleared by
`configure`. Example: `15-system-prompt.ts` creates a subagent with
`extensions: { remove: [AgentsMd] }` and
`instructions: "Only read; never edit files."`.

### 6.6 Dynamic tool declarations

The offered tool set is part of prompt state, not just request options:
`planTools` removes/adds declarations so replay yields exactly `agent.tools` in
order. Deferred tools loaded by `control.addTools` "follow the other tools in
load order, so a load appends declarations to the transcript and the cached
prefix holds" (spec 3268). A baseline after a head marker declares all of them.

---

## 7. Agent configuration

### 7.1 Stored state

`pi.agent` is a rewindable conversation document, version 1, fork `asOf`,
`initial: () => ({})`, checkpoint on every change (`agent.ts:43`).

```ts
type AgentState = {
  model?: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  extensions?: string[] | { add?: string[]; remove?: string[] };
  tools?: string[] | { remove: string[] };
  modelTools?: string[] | { remove?: string[]; add?: string[] };
  instructions?: string;
  cwd?: string;
};
```

(`types.ts:435`–`461`.) It stores **only what someone chose** for the
conversation: extension and tool names, never code, and no prompt text other
than `instructions` (spec 2810). Code comes from the registry by name at
resolution.

Creation behavior (`createAgent`, `agent.ts:174`; spec 2818ff):
- A **fork** keeps the `asOf` copy of its parent's `pi.agent`.
- A new **task-owned** conversation copies the stored `pi.agent` of the owner
  task's conversation, every field including `instructions`; later changes to
  the owner do not reach the child.
- A new **ownerless** conversation gets `{}`.

### 7.2 `configure` semantics

`AgentChange` takes *objects* and stores *names* (`types.ts:506`).
`configure(tx, id, change)` (`agent.ts:88`) can run in any commit;
`Conversation.configure()` does it in its own commit (spec 2812).

- A given field **replaces** the stored one.
- `null` **clears** it back to the host default.
- `undefined` changes nothing.
- Extension/tool objects stand for their names, so an old object of a
  re-installed extension still selects it.
- A change neither starts generation nor appends a system entry; the next
  request preparation appends the required baseline/delta (spec 2824).
- `Conversation.agent()` resolves it against the current registry snapshot and
  settings; it never writes.
- A UI toggle reads the current value and writes the new one. A `tools` remove
  list is stored as `{ remove }`, so removing `edit` then removing `bash` means
  edit is enabled again (`spec 2838`).

```ts
await root.configure({
  model: { provider: "openai", modelId: "gpt-6-sol" },
  thinkingLevel: "high",
  extensions: { remove: [Coding] },
  tools: [readTool, bashTool],
  modelTools: [readTool],
  instructions: "Only read; never edit files.",
  cwd: "/work/repo",
}, context);
await root.configure({ tools: null }, context);      // every tool again
const agent = await root.agent(context);             // resolved
```

### 7.3 Resolution precedence

From `resolveAgent` (`agent.ts:222`) and spec 2824:

```text
extensions  base = settings.extensions ?? every installed extension, install order
            stored array: exactly those, in order
            stored object: base + add − remove
tools       winning tool per name across selected extensions (later replaces earlier in place)
            then every selected extension's tool wrappers, extension order then wrap order
            then the `tools` filter → enabled tools
            `tools` (offered)  = enabled ∩ callers includes "model", through `modelTools`
            `callable`         = enabled ∩ callers includes "tools"
            `deferred`         = model-callable, not offered
sections    selected extensions' sections (same-key replacement in place)
            then their section wrappers, then `instructions`
hooks       selected extensions' hooks for the task's name, extension order
model       stored, else none (request fails no_model)
thinking    stored, else "off"
cwd         stored, else undefined
```

Implementation details worth teaching:
- `offeredTools` (`agent.ts:287`): unset → every non-deferred; array → exactly
  those names in order (deferred included); object → non-deferred minus
  `remove` in registry order, then deferred in `add` order not in `remove`.
- `filterTools` (`agent.ts:301`): array → exactly those names in its order,
  deduped, unknown skipped; object → drop `remove`.
- `selectExtensions` (`agent.ts:315`) dedupes with a `Set` (first position
  wins) and skips uninstalled names.
- `applyWrap` (`agent.ts:336`): a wrapper that **throws or renames** its target
  drops the target for that resolution (tool not offered, calls produce
  `tool_unavailable`), reported through `onReport`. A wrapper with **no target
  does nothing**, so a timing wrapper can be selected where no `bash` exists
  (spec 2866).

### 7.4 `cwd`, environment, and per-request pinning

- `cwd` is stored on the conversation and passed to `HarnessOptions.env` for
  every tool call, section render, and `runtime.env()` (`spec 388`; README 425).
- A changed `cwd` therefore reaches calls the model already made, and a tool
  rerun after recovery builds its environment again with the **current** cwd
  (`spec 5558`).
- Model, prompt, and offered tools of a request are **fixed when it is
  prepared**; a change applies from the next request. Tool calls and hooks use
  the agent as their task phase resolves it (spec 392).
- Task-owned conversations copy `pi.agent`; a subagent that should not have a
  tool removes the extension in the creating commit (`spec 3538`; README 640).

### 7.5 Practical configurations

- **Plan mode** (`27-plan-mode.ts`): `enterPlanMode = { extensions: { add:
  [Plan] }, tools: [read, submitPlan] }`, `leavePlanMode = { extensions: null,
  tools: null }`. Switching is pure `configure`; the model sees each switch as
  system deltas (`sections`, `toolsAdded`, `toolsRemoved`).
- **Reviewer** (`28-reviewer.ts`): a separate conversation with a cheaper
  model, exactly `[CodingTools, Reviewer]`, `tools: [createReadTool()]`, and its
  own worktree `cwd`. A restart keeps all of it.
- **Venv** (`30-tool-override.ts`): `extensions: { add: [Venv] }` replaces
  CodingTools' `bash` in place; a `Timing` wrapper decorates whichever bash won.

---

## 8. Hooks

### 8.1 What hooks are

A hook is a typed question asked by a task before it commits a decision,
declared by the task definition and supplied by extensions (`hook(task,
handlers)`). A task asks the hooks of the extensions **its conversation
selects**, in extension order, off the line. A crash before the consuming
commit may rerun them. Abort errors always propagate (spec 2901ff).

`HookApi` (`types.ts:832`): `{ taskId, conversationId, models,
memo(name[, candidate], ctx) }` plus `DocumentReader` (`snapshot`,
`snapshotAsOf`). Hook memos share the **task's** memo namespace, so prefix names
(spec 2974; §12 5530).

### 8.2 The hooks

| task | hook | signature / composition | ordinary throw |
|---|---|---|---|
| `GenerationTask` | `beforeRequest` | `({ messages }) => { messages? }`; replacement chain, per attempt incl. recovery, used for that request only | report, continue |
| | `afterResponse` | `(message) => void`; every terminal provider message before classification | report, continue |
| | `onYield` | `(answer) => { continue: UserInput }?`; first continuation wins; appends a user message and continues the run | report, continue |
| | `afterTools` | `(assistant, results) => void`; after every tool of the round is terminal | report, continue |
| `ToolTask` | `beforeTool` | `(call) => { arguments?, block? }`; argument replacement chain, first block wins; a throw blocks | block with error text |
| | `afterTool` | `(call, result) => result?`; result replacement chain | report, continue |
| `CompactionTask` | `beforeCompact` | `({ reason, entries, messages, firstKept, instructions }) => { decline: true } \| { summary }`; first decision wins | report, continue |

Source: spec 2901ff table; `src/harness/types.ts:844`–`900`; dispatch in
`src/harness/scheduler.ts:2096`–`2116`.

Dispatch (`scheduler.ts:2096`): get the phase's resolved agent once, take
`agentHooks(agent, taskName)` (selected extensions' handlers for that task
name), run each handler in order. An ordinary throw is reported as
`extension_error` and `each` continues. **Composition is the task's job**, not
`each`'s: `beforeTool` turns a throw into a block inside its own `invoke`.

### 8.3 `beforeRequest`

Runs before every request attempt, including recovery. It receives
`{ messages }` and may return `{ messages }` for **that request only**. It
cannot change which tools the request offered: acceptance of tool calls is
checked against the replayed committed context through `cutoff`, and
`beforeRequest` replacements do not change it (spec 3300; `generation.ts:222`).

### 8.4 `onYield` (the review loop)

The first `{ continue }` wins. On a `stop`/`length` answer, the commit appends
the answer and applies the final boundary. If the boundary selected no user
item and no reset, the continuation is appended as a `pi.user` entry,
a successor generation is created, and `pi.live.run` is handed over — the inputs
stay open (`answer`, `generation.ts:597`–`:625`). A dropped continuation is not
retried.

`28-reviewer.ts`:

```ts
hooks: [hook(GenerationTask, {
  onYield: (answer) =>
    textOf(answer).includes("No further findings.")
      ? undefined
      : { continue: `Look again for anything you missed. Say "No further findings." when there is nothing left.` },
})]
```

The model answers, the hook pushes another user message, the run continues —
all durably, with each turn in the transcript.

### 8.5 `beforeTool` / `afterTool`

- `beforeTool` runs after `prepareArguments` + validation and before intent.
  First `block` wins; otherwise each returned `arguments` replaces the previous
  set. The arguments are validated again afterwards. A hook throw becomes a
  block with the error text (`tool.ts:148`–`:160`).
- `afterTool` runs after execution, before the result commits, and may replace
  the whole `ToolExecutionResult`. Settlement order after it: retained-output
  truncation diagnostic (only if the hook kept that output), content bounding,
  `structuredOutput` validation, nested-call fallbacks, Harness diagnostics
  (`finalResult`, `tool.ts:540`–`:605`).
- A hook that **redacts a schema-less tool's `output`** also redacts what
  programs get, because their `structuredOutput` collapses from the bounded
  output. A hook that redacts a **schema tool's** `output` must redact its
  `structuredOutput` too (README 299).
- A hook that replaces `api.output` to transform text must set
  `api.outputWindow` to `undefined`, so skipped text cannot bypass the
  transform (spec 3482).

`27-plan-mode.ts` is the document-backed guard: the hook reads the extension's
own document, whose absence means "off", and blocks writes while enabled. A
guard extension is selected only in conversations that should have it; there is
no registry-wide hook (spec 5560).

### 8.6 `beforeCompact`

Runs after range selection, before summarizing (`compaction.ts:138`). It gets
the summarized entries (head marker first), their model messages (the
summarizer's source), `firstKept`, the reason, and optional `instructions`. The
first decision wins: `{ decline: true }` completes with no summary; `{ summary }`
is placed as if the model had produced it. An ordinary throw is reported and
the chain continues.

### 8.7 Events vs. hooks

There is no public semantic event channel; hooks are the only extension point
inside tasks. UI status is document state (`pi.live`) and the experimental agent
events stream (§10). Registry installs and settings changes emit nothing
(spec 2916).

---

## 9. Compaction

### 9.1 What it is

Compaction shrinks **what the model sees** by replacing an old prefix of the
context with a summary entry whose `head` is the first kept entry. Raw history
stays in storage (`spec 4438`; README 548). It never deletes entries and never
rewrites the transcript.

Entry placed (`CompactionEntry`, `spec 4560`; `placeSummary`,
`compaction.ts:434`):

```ts
{
  kind: "pi.compaction",
  head: firstKept,
  model: [{ role: "user", content: [{ type: "text",
    text: "The conversation history before this point was compacted into the following summary:\n\n<summary>\n…\n</summary>" }],
    timestamp }],
  data: { reason: "manual" | "threshold" | "overflow" },
}
```

The next generation's preparation finds a head marker without a later
`pi.system` entry and writes a complete system baseline (§6.3).

### 9.2 `pi.compaction` task

Tasks are identical; only ownership, background flag, waiting, and placement
differ (`spec 4481`):

| started by | owner | background | generation waits | placement |
|---|---|---|---|---|
| `Conversation.compact()` | conversation | no | no | write submission |
| generation above background threshold | conversation | yes | no | write submission |
| generation above blocking threshold / on overflow | generation | no | yes | direct append |

`createCompaction(tx, conversationId, input, owner?)` (`compaction.ts:246`)
creates the task and adds its `CompactionStatus` to `pi.live.compactions`.
Checkpoint phases: `select` → `summarize` → (`retry`)* (`compaction.ts:55`).

**`select`** (`compaction.ts:117`):
1. Resolve the agent; no model/unknown model → fail `no_model`.
2. Resolve the compaction policy for the model.
3. Read the committed context; `selectCut(view, keepRecentTokens)`.
   Nothing to compact → complete `{}`.
4. Run `beforeCompact`; `decline` → complete `{}`; a supplied `summary` is placed
   in the same commit.
5. Otherwise commit `summarize` with the **pinned** request: attempt 1, model,
   thinking level, stream options, `maxTokens =
   min(floor(0.8 * reserveTokens), model.maxTokens > 0 ? model.maxTokens : ∞)`,
   `tail` (newest entry of the context the range was selected from), and
   `firstKept`.

**Range selection** (`selectCut`, `compaction.ts:279`; spec 4508):
- Candidates: non-marker entries whose contribution begins with a user or
  assistant message. Tool results and system entries are never candidates, so a
  kept assistant keeps its tool results. A user entry is not a candidate while a
  result for a call of the assistant before it still follows, before the next
  assistant.
- Walk non-marker entries newest → oldest, adding `estimateMessageTokens()` of
  each contribution. At the first entry where the sum reaches
  `keepRecentTokens`, the cut is the first candidate at or after that entry, or
  the newest candidate.
- Nothing to compact when the sum never reaches `keepRecentTokens`, or when no
  non-marker entry before the cut contributes a model message.

Worked example from the spec (4537):

```text
1 user   2 assistant (read)   3 tool result, 30k tokens   4 assistant   5 user   6 assistant
keepRecentTokens 20k: the walk from 6 reaches 20k at 3; the first candidate at or after 3 is 4.
The summary covers 1-3; the model context becomes [summary, 4, 5, 6].
```

**`summarize`** (`compaction.ts:157`):
- Re-derives the summarized messages from the context **at `tail`** (immutable),
  then serializes: `[User]: …`, `[Assistant]: …`,
  `[Assistant tool calls]: name(key=json, …)`, `[Tool result]: …` truncated to
  2000 characters; system messages and thinking are omitted (replayed thinking
  often isn't live context and would make the request bigger).
- Request: no tools, two messages — a system message with
  `SUMMARIZATION_SYSTEM_PROMPT` (`compaction.ts:70`) and a user message with the
  serialized text in `<conversation>` tags plus `SUMMARIZATION_PROMPT`
  (`compaction.ts:74`, the coding agent's structured checkpoint format:
  Goal / Constraints & Preferences / Progress (Done, In Progress, Blocked) /
  Key Decisions / Next Steps / Critical Context), plus
  `Additional focus: <instructions>` when given.
- Options: pinned thinking level as `reasoning`, persisted provider `sessionId`,
  pinned stream options without `deferred`, `cacheRetention: "none"`, pinned
  `maxTokens`. Recovery resends the same request.
- Response classified in one commit that **always records usage** to
  `pi.usage.models[provider/model]` (`compaction.ts:199`; spec 4414):
  - `stop` with non-empty text and no tool call → summary, placed.
  - retryable `error` and retry policy allows another attempt → sleep until
    `now + retryDelayMs(policy, attempt)`, status gains `attempt` and `retry`.
  - anything else, including `length` (incomplete summary) → fail `model_error`.
- `retry` (`compaction.ts:220`): re-sleep if early, else next attempt with the
  same pinned request.

### 9.3 Automatic thresholds and overflow

Settings (`CompactionPolicy`, `agent.ts:27`; `types.ts:505`):

```ts
compaction: {
  enabled: true,              // threshold + overflow; manual compact() always works
  reserveTokens: 16384,       // blocking above contextWindow - reserveTokens
  keepRecentTokens: 20000,    // roughly how much recent context stays verbatim
  backgroundTokens: 32768,    // background starts this far below the blocking threshold; 0 disables
  modelOverrides: { "local/small-32k": { reserveTokens: 4096, keepRecentTokens: 8000, backgroundTokens: 4096 } },
}
```

`modelOverrides` is keyed by exact `"provider/modelId"`; each field set replaces
the harness-wide one for that model (`compactionPolicy`, `compaction.ts:262`).
The conversation's **current model** picks the entry at the threshold check,
after an overflow, and when a compaction selects what to summarize (README 580).

At `prepare` (`generation.ts:133`–`:205`; `thresholdCompaction`,
`generation.ts:344`):
- Only when compaction is enabled, `contextWindow > 0`, no compaction is already
  pending for this generation, **and** range selection finds a cut.
- The estimate starts at the newest assistant message in the committed context
  appended after the head marker whose usage is nonzero: pi-ai
  `calculateContextTokens(usage)` plus `estimateMessageTokens()` of every later
  context message and of the planned system messages. Without such a message,
  every message is estimated (`estimateContext`, `compaction.ts:331`).
- `tokens > contextWindow - reserveTokens` → **blocking**: instead of appending
  the system entry, one commit creates a generation-owned compaction with reason
  `threshold`, adds its status, and waits on it with `allSettled` and checkpoint
  `{ phase: "prepare", attempt, compacted, threshold: true }`.
  - On resume: completed (with or without summary — nothing to compact or
    declined) → send the request; failed/faulted/orphaned/aborted → the
    generation fails `model_error` **without a request**, inputs settle
    `unanswered` with detail `Compaction failed: <error>` (or
    `Compaction was aborted`).
- `tokens > contextWindow - reserveTokens - backgroundTokens` with
  `backgroundTokens > 0` and no compaction status in `pi.live` → the commit that
  moves to `request` also creates a conversation-owned **background** compaction
  with reason `threshold`; the generation does not wait. Checked inside the same
  commit, so a compaction admitted during preparation counts.

**Overflow retry** (`classify`, `generation.ts:501`, spec 4258):
- On an `error` that pi-ai `isContextOverflow()` recognizes, compaction enabled,
  no compaction yet for this attempt, and range selection finds a cut: append
  the error entry, remove `generation`, create a generation-owned compaction with
  reason `overflow`, wait on it with checkpoint `{ phase: "prepare", attempt,
  compacted, overflow: text }`.
- The recovery request does **not** count against the retry policy. Any other
  overflow, including a second one, is never retried.
- `stop`/`length` is never classified as overflow; the next threshold check
  handles silent overflow.
- On resume with `{ overflow }`: if the compaction did not complete with an
  `entryId`, fail `model_error` with the overflow text.

**Manual**: `root.compact(instructions?, ctx)` returns the task id. The
conversation keeps working while the summary is made; the summary is placed at
once when idle, else at the next turn boundary (README 548). Esc/`abort()`
cancels it.

### 9.4 Placement, staleness, and failure

- Blocking compaction appends the entry directly and completes with
  `{ entryId }`; the generation holds the run, so nothing else writes.
- Conversation-owned compaction admits the entry as a **write submission** with
  request ID `compaction:<taskId>` (`compaction.ts:462`; spec 4585): idle + empty
  inbox → appended at once or settles `stale`; idle with queued items → queues
  and a final boundary runs; busy → queues for the next boundary. It completes
  with `{ submissionId }` and never waits for placement;
  `Harness.submission()` observes it.
- **Stale**: a summary that would cut before the start of the current context
  settles `stale` when placed, so when several are in flight the furthest cut
  stays in effect (README 583).
- Compactions do not coordinate; several may run at once, and §6 decides
  between their summaries.
- Failure commit removes the status and sets `pi.live.compactionFailure` to
  `{ taskId, reason, error }`, replacing an older failure. Only a compaction that
  produces a summary removes it; one aborted or with nothing to compact leaves
  it (spec 4599).
- Cancellation: abort removes the status and writes no entry; an attempt cut
  short has no committed response so its usage is not counted. A manual
  compaction is ordinary work of its conversation; a background one survives
  `Conversation.abort()` and stops only via `abortTask()` or
  `Conversation.abort(ctx, { background: true })`; a blocking one is aborted with
  its generation. A queued summary is a write submission: conversation abort
  keeps it, `Submission.abort()` withdraws it.

### 9.5 Live state and events

`pi.live.compactions` (`spec 3995`):

```ts
type CompactionStatus = { taskId, reason, blocking, attempt, retry?: { at, error } };
type CompactionFailure = { taskId, reason, error };
```

Added in the commit that creates the task, removed in the commit that decides
its outcome (including a held `completing` outcome) or by scheduler cleanup.
The summary text lives in the placement, never in `pi.live`.

Agent events add `compaction_start { taskId, reason, blocking }` and
`compaction_end { taskId, reason, error? }`, plus `compactions` and
`compactionFailure` in the snapshot. A retry backoff shows only in the
snapshot's `compactions`. A queued summary is placed later with its own
`message_start`/`message_end` and `submission` events (spec 4962).

### 9.6 Compaction gotchas worth teaching

- Fixed token counts rarely suit a 32k and a 1M window alike → `modelOverrides`.
- `keepRecentTokens` larger than `contextWindow - reserveTokens` means overflow
  may come before any threshold compaction (`spec 4530`).
- Every manual/background compaction pays for one summarization request per
  attempt, even when the summary ends `stale` (§12 5520).
- An application edit or head placed while a compaction summarizes can be lost
  or undone by a summary cutting past it; place such writes before compacting
  (§12 5526).
- A queued summary's user message carries the time its compaction **finished**,
  not its placement; timestamp-based staleness checks can misjudge (§12 5532).
- `26-compaction` (example `25-compaction.ts`) demonstrates all three reasons:
  repeated chat above the background threshold, a manual compaction during a
  held answer (summary waits in the inbox and is placed right after the answer),
  and a provider overflow (`overflowOnce`) with background compaction disabled.

---

## 10. Agent events (experimental)

`watchEvents(harness, conversationId, context)` (`src/harness/events.ts:166`)
translates one conversation's committed publications into coding-agent-style
events. It owns no tracker or persistence, covers exactly one conversation (not
its owned subtree), emits an event only after the commit that makes it true, and
its protocol may change without notice (`spec 4823`).

```ts
const stream = await watchEvents(harness, root.id, context);
initialize(stream.snapshot);
stream.start(async (events, context) => { for (const e of events) send(e); });
// later: await stream.stop();
```

`snapshot` (`events.ts:36`): `{ entries, run?, generation? ({ attempt, message?,
retry?, deferred? }), tools, nestedTools, compactions, compactionFailure?,
inbox, agent, usage }`. It replaces everything a consumer holds; every other
event applies on top.

Event types (`events.ts:61`; spec 4850):

- lifecycle: `run_start { inputs }`, `run_end { inputs }`, `turn_start`,
  `turn_end`;
- messages: `message_start { message }`,
  `message_update { usage, changes }` with deltas (`text_start`,
  `thinking_start`, `toolcall_start`, `text_delta`, `thinking_delta`,
  `toolcall_delta { path }`, `block`, `message`), `message_end { entry }`;
- tools: `tool_execution_start { args, toolCallId, toolName, taskId?,
  parentToolCallId?, parentTaskId? }`,
  `tool_execution_update { output?: { trimStart?, append? } | { set },
  details?, diagnostics? }`, `tool_execution_end { entry? , result? }`;
- inbox/submissions: `inbox_update { items }`, `submission { record }`;
- retries/deferred: `auto_retry_start { attempt, at, errorMessage }`,
  `auto_retry_end { attempt }`, `deferred_poll { pollAt }`;
- state: `entry_appended`, `agent_changed`, `usage_changed`,
  `task_failed { taskId, kind, message }`;
- compaction: `compaction_start { taskId, reason, blocking }`,
  `compaction_end { taskId, reason, error? }`.

Semantics worth teaching (`spec 4870`–`4990`):
- `run_start`/`run_end` fire when `pi.live.run` appears, disappears, or is
  replaced by a successor run with a different first input. Steers and task
  handovers are not run events.
- `turn_start` = a `pi.generation` task is created; `turn_end` = its outcome is
  committed (held `completing` counts), so a successor created at hold starts
  after it.
- `message_start` = the first committed partial (or the entry itself when there
  is no partial); `message_update` translates Chord ops into deltas, so only
  deltas travel (no write amplification).
- `tool_execution_start` = a slot becomes `running`; `args` come from the intent
  checkpoint. A slot that ends without running (not offered, invalid, blocked,
  fault before intent) gets only `tool_execution_end`.
- Nested calls produce the same events with `parentToolCallId`; they end with
  their `result`, not an entry.
- One commit produces one batch in a fixed order (`spec 4970`): tool starts,
  first partial start, message updates, tool updates, retry/deferred; then
  entries in append order (a tool result's `tool_execution_end` directly
  precedes its `message_start`; nested ends, children first); then tools ending
  without an entry; then `compaction_end`, `task_failed`, `turn_end`,
  `run_end`; then `submission`s in ID order; then `inbox_update`,
  `agent_changed`, `usage_changed`; last `compaction_start`, `run_start`,
  `turn_start`.
- Backpressure: at most 100 undelivered batches; adding another replaces the
  undelivered suffix with one fresh `snapshot`. The stream converges but does
  not promise every transition; `Submission.wait()` reports exact outcomes.
  Reconnecting consumers start from a new snapshot; nothing is replayed.
- `19-json.ts` prints the whole stream of one run (`--events`), or raw
  `ConversationView` ops (`--ops`), which is the best reference for a tutorial
  demo.

---

## 11. Tutorial snippets (short, runnable-shaped)

Twelve to eighteen small examples for the site. Each is intentionally minimal;
the API is real.

**1. The smallest extension + tool** (README 243)

```ts
const count = defineTool({
  name: "count", description: "Count from 1 to n",
  parameters: Type.Object({ n: Type.Number() }),
  execute: async (args, api) => {
    for (let i = 1; i <= args.n; i++) api.output(`${i}\n`);
    return {};
  },
});
registry.install(defineExtension({ name: "count", tools: [count] }));
```

**2. A prompt section** (README 368)

```ts
const Chat = defineExtension({ name: "chat",
  sections: [section("preamble", () => "You are a helpful assistant.", { tag: false })] });
```

**3. A cwd section** (`15-system-prompt.ts`)

```ts
section("cwd", (input) => input.env?.cwd)   // undefined omits it
```

**4. Instructions** (`README 378`)

```ts
await root.configure({ instructions: "Only read; never edit files." }, context);
```

**5. Select exactly two tools** (`07-configuration.ts`)

```ts
await root.configure({ modelTools: [read, bash], tools: null }, context);
```

**6. Store choices as names** (`31-reload-and-restart.ts`)

```ts
await root.configure({ extensions: [loadVersioned("v1")] }, context);
```

**7. A blocking guard hook** (README 604)

```ts
hook(ToolTask, { beforeTool: (call) =>
  call.name === "bash" ? { block: "bash is disabled here" } : undefined })
```

**8. A review loop** (`28-reviewer.ts`)

```ts
hook(GenerationTask, { onYield: (answer) =>
  done(answer) ? undefined : { continue: "Look again. Say 'No further findings.' when done." } })
```

**9. Terminate the run from a tool** (`27-plan-mode.ts`)

```ts
return { output: [{ type: "text", text: "Plan submitted." }], control: { terminate: true } };
```

**10. Replace a tool for some conversations** (`30-tool-override.ts`)

```ts
const Venv = defineExtension({ name: "venv",
  tools: [createBashTool({ commandPrefix: "source .venv/bin/activate" })] });
await root.configure({ extensions: { add: [Venv] } }, context);
```

**11. Wrap whichever tool won** (`30-tool-override.ts`)

```ts
wraps: [wrapTool(createBashTool(), (bash) => ({ ...bash,
  execute: (args, api, ctx) => timed(() => bash.execute(args, api, ctx)) }))]
```

**12. A schema tool for programs**

```ts
const lines = defineTool({
  name: "lines", description: "Count the lines of a file",
  parameters: Type.Object({ path: Type.String() }),
  structuredOutputSchema: Type.Object({ lines: Type.Number() }),
  execute: async (args, api, ctx) => {
    const text = await readText(api, args.path, ctx);
    const n = text.split("\n").length;
    return { output: [{ type: "text", text: `${n} lines` }], structuredOutput: { lines: n } };
  },
});
```

**13. Call a tool from a tool** (`README 305`)

```ts
const run = await api.executeTool("bash", { command: "npm test" }, context, { progress: false });
const exit = (run.structuredOutput as { exitCode: number }).exitCode;
```

**14. A deferred tool + search** (`tool-search`)

```ts
const search = defineTool({ name: "mcp__github__search", callers: ["tools"],
  deferred: true, /* … */ });
registry.install(createToolSearchExtension());   // model loads it with tool_search
```

**15. Manual compaction** (`25-compaction.ts`)

```ts
const id = await root.compact("Keep the failing test names", context);
const { outcome } = (await harness.waitForTask(id, context)).state;
```

**16. Compaction policy with a small model** (`25-compaction.ts`)

```ts
settings: { compaction: { reserveTokens: 1000, keepRecentTokens: 400, backgroundTokens: 800 } }
```

**17. Code mode** (`README 353`)

```ts
registry.install(createCodemodeExtension({ sandbox: new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 }) }));
```

**18. Events** (`19-json.ts`)

```ts
const stream = await watchEvents(harness, root.id, context);
stream.start(async (events) => { for (const e of events) console.log(e.type); });
```

---

## 12. Interactive demo ideas (vanilla JS, no build step)

Built as standalone HTML/JS pages that consume recorded JSON from the examples,
so they work without a model or a server.

**A. Tool-call timeline.** Feed it the event array from `19-json.ts --events`
(or hand-written JSON). Render one horizontal lane per turn, bars for
`tool_execution_start`→`tool_execution_end` with duration, nested calls
indented under their parent (`parentToolCallId`), color by `status`
(`ok`/`error`/`cancelled` from code mode details or `isError`). Clicking a bar
shows `args`, `output`, `details`, diagnostics. Teaches: tools are tasks; nested
calls are real calls; output is bounded.

**B. Code-mode journal replay stepper.** A two-column page: left, the
`pi.codemode.journal` entries as cards (call id, clock, `issuedAfter`, result);
right, a fake VM that "runs" a script (hard-coded sequence of `tools.read`
calls). Buttons: *Run live*, *Crash after result N*, *Resume*. On resume the
stepper feeds the journaled results back in order, greys out finished nested
calls, and highlights the first new call. A third mode injects a divergence
(different argument) and shows the error result. Teaches: deterministic replay,
keys, why finished calls never repeat.

**C. Prompt-builder visualizer.** Let the user toggle extensions, `tools`,
`modelTools`, `instructions`, and `cwd`, and edit section text. Show three
panes: (1) the resolved agent (tools vs. callable vs. deferred), (2) the desired
sections in order with `<key>…</key>` tags, (3) the `pi.system` entry plan —
minimal patch, remove/re-add pair for order changes, or the head-rebaseline
with omissions. A "prompt cache" meter drops when a rendered string changes.
Teaches §6 and §7 resolution without a model.

**D. Compaction threshold calculator.** Inputs: `contextWindow`,
`reserveTokens`, `keepRecentTokens`, `backgroundTokens`, `modelOverrides`, and a
synthetic message list (roles + token estimates). Render the threshold bands
(blocking / background / safe), run `selectCut` client-side (port the ~40-line
walk from `compaction.ts:279`), and show which entries are summarized vs. kept,
with a preview of the serialized summary source and the resulting
`[summary, …kept]` context. Toggle `backgroundTokens = 0` and a tiny window to
show the "overflow before threshold" trap.

**E. Hook playground.** A miniature pipeline: a tool call JSON, an ordered list
of hook cards (`beforeTool` block/rewrite, `afterTool` replace, `beforeCompact`
decline/summary, `onYield` continue). The user reorders and toggles hooks and
sees the composed outcome (blocked, rewritten args, replaced result, extra
turn). Include the rule that a throw in `beforeTool` becomes a block while a
throw in `afterTool` is reported and ignored. Teaches hook composition (§8).

Optional sixth: a **reload/restart simulator** — a registry list plus a
conversation's stored names; buttons install/uninstall/reinstall and "restart"
(clear registry), showing tools/sections appear and disappear while the stored
names never change (§1.5, `31-reload-and-restart.ts`).

---

## 13. Citation index and teaching pitfalls

### 13.1 File:line index (repo-relative)

- Extensions/registry: `packages/durable/src/harness/define.ts:6`, `:13`,
  `:20`, `:29`, `:34`, `:39`; `src/harness/registry.ts:10`, `:22`, `:73`,
  `:82`, `:96`, `:112`; `src/harness/agent.ts:174`, `:183`, `:222`, `:287`,
  `:301`, `:315`, `:336`; `src/harness/types.ts:370`–`:468`.
- Tools: `src/harness/tool.ts:62`, `:74`, `:106`, `:125`, `:136`–`:213`,
  `:215`, `:226`, `:264`, `:285`, `:390`, `:483`, `:540`, `:605`, `:637`,
  `:727`, `:797`, `:843`, `:889`, `:943`; `src/harness/types.ts:129`–`:344`.
- Built-ins: `src/tools/index.ts:31`, `:39`; `src/tools/bash.ts:21`, `:87`,
  `:145`, `:168`; `src/tools/read.ts:30`, `:89`, `:138`, `:222`;
  `src/tools/edit.ts:52`, `:73`, `:90`; `src/tools/write.ts:16`;
  `src/tools/image-processor.ts:12`, `:24`; `src/tools/file-mutation-queue.ts:33`;
  `src/tool-search/tool-search.ts:55`, `:90`; `src/search.ts:52`;
  `src/truncate.ts:12`.
- Code mode: `src/codemode/codemode.ts:1`–`:36`, `:86`, `:124`, `:150`, `:163`,
  `:236`, `:253`, `:278`, `:309`, `:615`, `:688`, `:699`, `:966`, `:1010`;
  `src/codemode/describe.ts:35`, `:71`, `:96`, `:118`;
  `src/codemode/output.ts:22`, `:44`, `:98`, `:175`;
  `src/codemode/models.ts:18`, `:31`, `:34`;
  `packages/codemode/src/runtime/execution.ts:530`, `:261`.
- Prompt: `src/harness/prompt.ts:9`, `:25`, `:66`, `:100`, `:122`;
  `src/harness/generation.ts:133`, `:209`; `src/harness/agent.ts:40`, `:262`.
- Hooks: `src/harness/types.ts:832`–`:900`; `src/harness/scheduler.ts:2096`;
  `src/harness/generation.ts:222`, `:532`, `:597`, `:700`;
  `src/harness/tool.ts:148`, `:559`; `src/harness/compaction.ts:138`.
- Compaction: `src/harness/compaction.ts:27`–`:105`, `:112`, `:117`, `:157`,
  `:220`, `:246`, `:262`, `:279`, `:331`, `:434`; `src/harness/generation.ts:344`,
  `:501`; `src/harness/agent.ts:27`.
- Events: `src/harness/events.ts:29`, `:36`, `:61`, `:107`, `:166`.
- Spec: `docs/spec.md` §7.1 2642, §7.2 2901, §7.3 3030, §7.4 3656, §7.5 3786,
  §7.6 3825, §8.2 3995, §8.3 4135, §8.4 4309, §8.5 4369, §8.6 4404, §8.7 4438,
  §9.4 4821, §12 5460.
- README: 222, 243, 305, 331, 349, 353, 368, 378, 401, 425, 460, 548, 588,
  604, 749.

### 13.2 Pitfalls that make good tutorial "gotchas"

1. **Selection is whole-extension.** A guard left out of an array selection does
   not run; there is no registry-wide hook (`spec 5560`).
2. **`{ add, remove }` edits the host default**, not a copied selection; compute
   a child's array from its resolved agent (`spec 5554`).
3. **Names outlive code.** A stored extension/tool name that is uninstalled is
   skipped, never rewritten; re-install to make it work again.
4. **Reload does not interrupt running work.** Old code finishes; resources are
   the extension's responsibility.
5. **`replay: "safe"` is a promise, not a lock.** Side effects still need
   idempotency; nested calls have their own policy.
6. **`structuredOutput` never reaches the model's transcript**, and a
   model-issued call never stores it. Programs get it; UIs get `details`.
7. **Redacting `output` may also redact what programs get** for schema-less
   tools.
8. **`outputLimits` bound retention, not rate**; progress is throttled
   separately (~100 ms and size-proportional).
9. **Diagnostics are content.** They are appended as a `<harness>` block and
   stored structured; don't put secrets in them.
10. **`control.terminate` needs unanimity** across the round; one call without
    it continues the run.
11. **Deferred tools need `modelTools.add`**; `tools` alone does not offer them.
12. **Code mode reruns diverge loudly** rather than guessing: code version,
    fingerprint, deadline, call order/count, and arguments are all checked.
13. **Closing the sandbox is not an outcome**; the script replays next process.
14. **A section that changes every render defeats prompt caching**; a default
    selection that changes with the registry does too.
15. **`instructions` is a section**, rendered last, not wrapper-targetable, and
    reserved as a section key.
16. **Blocking compaction failure fails the generation without a request**;
    nothing-to-compact or declined lets it proceed.
17. **`keepRecentTokens` too large can delay compaction past overflow.**
18. **Compaction writes are submissions when non-blocking**, so a summary can
    be `stale`, queued, or placed after the answer.
19. **Agent events are lossy under backpressure** (snapshot replaces a suffix);
    use `Submission.wait()` for exact outcomes.
20. **Registry/settings changes emit no events and no entries**; resolve again
    through `Conversation.agent()` in a UI.

### 13.3 Suggested chapter outline for the tutorial site

1. "Code, named" — extensions and the registry (§1).
2. "One call, one task" — `defineTool` and the tool pipeline (§2).
3. "The tools that ship" — read/write/edit/bash, env, images (§3).
4. "Tools calling tools" — nested calls, keys, replay, abandonment (§4).
5. "Programs instead of calls" — code mode, journal, restart (§5).
6. "The prompt is a diff" — sections, `pi.system`, cache (§6, §7).
7. "Hooks that steer" — generation/tool/compaction hooks (§8).
8. "Forgetting on purpose" — compaction (§9).
9. "Watching it happen" — live docs and agent events (§10).
10. "Try it" — the five interactive demos (§12).
