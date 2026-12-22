# Option 4 — Guided Wizard

**One-liner:** `/fit` walks through five linear steps — Enable → Disable → Gaps → Review →
Apply — with one decision per screen, progress dots, and back navigation.

**Best for:** careful setup, first-time use, and making the disable and gap decisions
impossible to miss. Also a natural fit if the selection is done conversationally but the
changes still deserve a structured review.

## Concept

A single custom component that acts as a stepper. Each step focuses on one question:

1. **Request** — show the request being analysed (editable via an `Input`/`Editor`, or
   confirm the text passed to `/fit`).
2. **Enable** — multi-select list of proposed capabilities with a one-line reason each.
3. **Disable** — opt-in list of currently-active, unrelated items; default safe selections
   can be pre-ticked, with a one-key "keep all".
4. **Gaps** — for each gap choose *Add to backlog* (default) / *Research now* / *Skip*.
   Research is explicitly described as notes-only.
5. **Review & apply** — exact summary of every change, protected items kept, then apply.

Steps with nothing to decide are skipped (e.g. no disable candidates, no gaps), so a simple
request is two screens, not five. `←` goes back one step preserving all choices. `esc`
cancels without writes.

A variant: implement the same sequence with chained built-in dialogs (`ctx.ui.input`,
`ctx.ui.select`, `ctx.ui.confirm`). That is less code but cannot go back and loses the
progress header; the single component is the recommended form.

## Flow

1. `/fit [request]` → step 1 shows the request (prefilled from args or last user message).
2. `enter` accepts. If analysis has not run yet, a loader appears first ("Analyzing…",
   cancellable), then the active steps are built from the plan.
3. Step 2/3: `space` toggles, `a` all, `n` none, `enter` continues, `←` back.
4. Step 4: `↑↓` move gaps, `←→` or `space` cycle a gap's decision.
5. Step 5: summary; `enter` shows an "Applying…" state inside the component, then the
   component closes and returns the plan.
6. Command handler applies symlinks, saves the snapshot, appends the receipt entry, writes
   approved backlog stubs, notifies, and calls `await ctx.reload()`.
7. `esc` at any step cancels everything (after a confirm if choices were made).

## Wireframes

### 80×24 — step 2 (Enable)

```
╭─ Fit setup · step 2 of 5 ───────────────────── request: landing page ─╮
│ ● ● ○ ○ ○   Enable   Disable   Gaps   Review                           │
├────────────────────────────────────────────────────────────────────────┤
│ Which capabilities should we turn ON?                    2 of 3 picked│
│                                                                        │
│▸ [x] skills/frontend-design     landing page layout and styling       │
│  [x] skills/web-browser          verify the page in a browser           │
│  [ ] skills/image-gen            hero image generation                  │
│                                                                        │
│ Why these: request mentions "landing page" and "verify in browser"     │
│                                                                        │
├────────────────────────────────────────────────────────────────────────┤
│ space toggle · a all · n none · ← back · enter continue · esc cancel   │
╰────────────────────────────────────────────────────────────────────────╯
```

### Step 3 (Disable — optional)

```
╭─ Fit setup · step 3 of 5 ─────────────────────────────────────────────╮
│ ● ● ● ○ ○   Disable                                                    │
├────────────────────────────────────────────────────────────────────────┤
│ These are ON but look unrelated. Disabling is optional.                │
│                                                                        │
│▸ [x] skills/video-gen           video generation · not needed here    │
│                                                                        │
│ Unchecked = keep. Protected items are never listed.                    │
│                                                                        │
├────────────────────────────────────────────────────────────────────────┤
│ space toggle · n keep all · ← back · enter continue · esc cancel       │
╰────────────────────────────────────────────────────────────────────────╯
```

### Step 4 (Gaps)

```
╭─ Fit setup · step 4 of 5 ─────────────────────────────────────────────╮
│ ● ● ● ● ○   Gaps                                                       │
├────────────────────────────────────────────────────────────────────────┤
│ 1 gap — nothing installed covers this part of the request:             │
│                                                                        │
│▸ ◌ form validation helper                                               │
│    closest: skills/frontend-design                                     │
│    What next?                                                          │
│    (•) Add to backlog for later research                              │
│    ( ) Research now (queued after apply)                              │
│    ( ) Skip                                                            │
│                                                                        │
│ Research never installs or enables anything — it only writes a note.   │
├────────────────────────────────────────────────────────────────────────┤
│ ↑↓ gap · ←→ choice · ← back · enter next · esc cancel                  │
╰────────────────────────────────────────────────────────────────────────╯
```

### Step 5 (Review & apply)

```
╭─ Fit setup · step 5 of 5 ─────────────────────────────────────────────╮
│ ● ● ● ● ●   Review & apply                                             │
├────────────────────────────────────────────────────────────────────────┤
│ Enable  (3)  frontend-design · web-browser · image-gen                 │
│ Disable (1)  video-gen                                                │
│ Backlog (1)  form validation helper                                    │
│ Protected kept: system-manager, tools, capability-fit                   │
│                                                                        │
│ Applying writes symlinks and reloads the runtime.                      │
│ Chat history is preserved. Cancel changes nothing.                     │
├────────────────────────────────────────────────────────────────────────┤
│ enter apply · ← back · esc cancel                                      │
╰────────────────────────────────────────────────────────────────────────╯
```

### 60-column fallback

```
╭─ Fit setup · step 2 of 5 ─────────────────────╮
│ ● ● ○ ○ ○  Enable · Disable · Gaps · Review   │
├───────────────────────────────────────────────┤
│ Turn ON?                          2 of 3      │
│▸ [x] skills/frontend-design                  │
│  [x] skills/web-browser                       │
│  [ ] skills/image-gen                         │
│                                               │
│ "landing page layout and styling"             │
├───────────────────────────────────────────────┤
│ space · a all · n none · enter · esc          │
╰───────────────────────────────────────────────╯
```

### Applying state

```
╭─ Fit setup · applying ────────────────────────────────────────────────╮
│ ✓ Enabled 3 · disabled 1 · 1 gap written to backlog                   │
│ ✓ Snapshot saved — /fit undo restores the previous setup               │
│ ↻ Reloading runtime…                                                   │
╰───────────────────────────────────────────────────────────────────────╯
```

## Keys

| Scope | Key | Action |
|---|---|---|
| Global | `enter` | Continue (confirm current step) |
| Global | `←` / `esc` | Back one step; on first step, cancel (confirm if choices made) |
| Global | `ctrl+c` | Cancel immediately, no writes |
| Steps 2–3 | `↑↓` / `j k` | Move cursor |
| Steps 2–3 | `space` | Toggle focused item |
| Steps 2–3 | `a` / `n` | Select all / none in this step |
| Step 4 | `↑↓` | Move between gaps |
| Step 4 | `←→` or `space` | Cycle *Backlog / Research now / Skip* |
| Step 5 | `enter` | Apply |
| Any | `?` | Toggle key help |

## How it's built

**Entry point:** `pi.registerCommand("fit", …)`.

**State machine:**

```ts
type StepId = "request" | "enable" | "disable" | "gaps" | "review";
interface WizardState {
  step: number;                       // index into activeSteps
  activeSteps: StepId[];              // computed after plan loads; empty steps removed
  plan: FitPlan;                      // items carry `selected`
  gapChoices: Map<string, "backlog" | "research" | "skip">;
  dirty: boolean;                     // for cancel confirmation
}
```

Component phases: `"request"` (pre-analysis), `"loading"` (Loader while `buildPlan` runs),
`"steps"` (the stepper), `"cancelled"`. On `review` + `enter`, the component returns the
plan; apply happens in the command handler (same `applyPlan` as every option).

**Component composition:**

- A custom `Wizard` component implements `render(width)` / `handleInput(data)` /
  `invalidate()`. It renders a header line (progress dots + step names), a body that
  switches on the current step, and a footer key line. Cached per width + step + state
  version.
- Step 1 uses `Input` or `Editor`; the component implements `Focusable` and forwards
  `focused` to the child so IME/cursor placement works. For `/fit <text>` it is prefilled
  read-only and only shown if `--edit` or no args were given.
- Steps 2–3 render from the same `plan.items` filtered by action (`enable` vs `disable`);
  reuse a small `Checklist` subcomponent shared with Option 1.
- Step 4 renders one block per gap; the currently focused gap expands its three-choice row.
- Step 5 renders the summary from the selected items + gap choices + protected count.
- Use `truncateToWidth` / `wrapTextWithAnsi`; `ScrollView` when a step's list exceeds the
  visible height; hide non-essential sections on narrow widths and show the focused item's
  description in the body (as in the 60-col sketch).

**Dynamic step count:** after the plan resolves, `activeSteps` includes `disable` only if
candidates exist and `gaps` only if gaps exist. Progress dots and "step N of M" are built
from `activeSteps`. This keeps simple requests fast.

**Gap actions:**

- *Backlog* — stub with `status: idea`.
- *Research now* — stub with `status: researching`; after reload the extension appends a
  one-time reminder entry/receipt telling the agent (or you) to run the research helper.
  The wizard never blocks the apply waiting for web research.
- *Skip* — nothing written.

## Gaps and backlog

Gaps get their own step, making the "investigate building this?" question explicit rather
than a footnote. Backlog writes happen after apply with the rest of the plan. Because the
wizard loops per gap, it scales better than Option 1 when a request has several gaps.

## Edge cases

| Situation | Behaviour |
|---|---|
| No items to change and no gaps | Step 1 → short "Nothing to change" screen; exit |
| Only 1 step active after skips | "step 1 of 1" still renders, no empty progress dots |
| User backs up from Review and unticks something | Summary recomputed on re-entry; step index preserved |
| Cancel after changes | `esc` on first step asks "Discard N choices? [y/n]" (confirm only if `dirty`) |
| Apply partial failure | Review step closes, handler reports failures via notify + receipt entry |
| Request arg missing and no last message | Step 1 starts empty with `Input` focused; `enter` disabled until non-empty |
| Width < 60×16 | Show `terminal too small: need 60×16` |
| RPC / print mode | Fall back to Option 2's markdown plan + `/fit apply` |

## Trade-offs

**Pros**
- Each decision gets focus: disable review and gap choice cannot be skipped accidentally.
- Back navigation preserves choices; cancel always safe and confirmed when dirty.
- Clear mental model for first-time users; good onboarding for what the feature does.
- Adaptive step count avoids unnecessary screens for simple requests.
- Reuses the same checklist and summary renderers as Option 1.

**Cons**
- Slowest option for repeat use: 2–5 screens for every setup.
- More key handlers and state transitions to get right and test.
- Editing the request in step 1 adds focus/IME complexity for little benefit (most users
  will pass the prompt or type it into the normal editor).
- Still no in-place research view; research is explicitly deferred.

**Effort:** Medium-High. **Risk:** Low-Medium — no experimental APIs, but more state and
navigation bugs to cover.

## When to pick it

Pick Option 4 if user testing shows people accept a default setup without reading the
disable or gap parts, or if you want the feature to teach itself. A good compromise is
Option 1 by default plus `/fit --wizard` for guided mode, since both share the same plan
model and apply path.
