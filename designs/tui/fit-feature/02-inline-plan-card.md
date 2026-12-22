# Option 2 — Inline Plan Card

**One-liner:** The plan is rendered as a card in the conversation transcript; approval uses
plain built-in dialogs ("Apply all / Enable only / Review each / Cancel").

**Best for:** the fastest, lightest implementation and the most natural "agent-driven" flow.
Also the best fit for gap proposals and backlog receipts, which belong in the transcript.

## Concept

No custom interactive screen. The extension renders plans with a registered **entry
renderer** (`pi.registerEntryRenderer`) and appends them with `pi.appendEntry()`. The user
approves through one `ctx.ui.select()` list (or answers in text in non-TUI modes). Cards
stay in the session transcript as an audit trail, survive reload/resume, and expand with the
normal transcript expand key (`ctrl+o`) to show reasons and sources.

This works from two entry points:

- `/fit <request>` — command builds the plan, appends the card, then opens the select dialog.
- `capability_fit` **tool** — the agent calls it when it notices a request needs capabilities;
  same card and dialog, then deferred reload (tools cannot call `ctx.reload()`).

## Flow

1. Build `FitPlan` (same shared core as every option).
2. `pi.appendEntry("fit-plan", plan)` renders the card in the transcript. The tool also
   returns a short text summary so the model knows what was proposed.
3. Approval dialog appears: `Apply all` / `Enable only (skip disables)` / `Review each` /
   `Cancel` (`ctx.ui.select`, `blockedKind: "permission"`).
4. `Review each` walks the proposed changes one at a time with `ctx.ui.select`:
   "Enable skills/web-browser? [Enable / Skip]" → "Disable skills/video-gen? [Disable / Keep]"
   → "Add gap 'form validation helper' to backlog? [Add / Skip]".
5. On approval: apply symlinks, append a compact `fit-receipt` entry, notify counts and
   any failures, then reload.
6. On cancel: append nothing; dialog closes; zero writes.
7. `/fit undo` uses the saved `fit-snapshot` entry to restore the previous active set.
8. Gap proposals and backlog listings are also entries (`fit-proposal`, `fit-backlog`), so
   the whole history reads like a paper trail in the chat.

## Wireframes

### Transcript with plan card + approval dialog

```
  you › build a landing page with a form, then check it in a browser

  ◈ Capability Fit · plan for this request
  ╭──────────────────────────────────────────────────────────────────╮
  │ request  build a landing page with a form, then check it in a…   │
  │ ENABLE   + frontend-design   + web-browser   + image-gen   (3)   │
  │ DISABLE  − video-gen                 optional, currently on (1)  │
  │ GAP      ◌ form validation helper    no installed match         │
  │ ctrl+o expand reasons · /fit apply · /fit cancel                 │
  ╰──────────────────────────────────────────────────────────────────╯

  Approve capability changes?
  ❯ Apply all — enable 3, disable 1
    Enable only — skip the disable
    Review each item
    Cancel
```

### Expanded card (`ctrl+o`)

```
  ◈ Capability Fit · plan for this request (expanded)
  ENABLE (3)
    [x] skills/frontend-design   landing page layout and styling
    [x] skills/web-browser       verify the page in a browser
    [x] skills/image-gen         hero image generation
  DISABLE — optional (1)
    [x] skills/video-gen         not needed for this request
  GAP (1)
    [ ] form validation helper   closest: skills/frontend-design
  kept protected: system-manager, tools, capability-fit
```

### 60-column fallback

```
╭─ Capability Fit ───────────────────────────╮
│ ENABLE (3)                                 │
│  + frontend-design                         │
│  + web-browser                             │
│  + image-gen                               │
│ DISABLE (1, optional)                      │
│  − video-gen                               │
│ GAP (1)                                    │
│  ◌ form validation helper                  │
╰────────────────────────────────────────────╯
```

### Gap proposal card (written after research)

```
  ◈ Gap proposal · form validation helper             [idea]
  ╭──────────────────────────────────────────────────────────────╮
  │ For      validate a signup form before submit               │
  │ Options  1) install <pkg> (npm)  2) build a skill wrapper   │
  │          3) build an extension tool (no good match found)    │
  │ Suggest  skill: form-validation, 1–2 h, needs no new deps    │
  │ Saved    agent-git/backlog/skills/form-validation.md         │
  │ ctrl+o expand links and open questions · /fit backlog        │
  ╰──────────────────────────────────────────────────────────────╯
```

### Receipt entry

```
  ✓ Fit applied · +3 enabled · −1 disabled · 1 gap queued
  ↻ reloading runtime…
```

## Keys

All keys are the built-in dialogs' own: `↑`/`↓` + `enter` to choose, `esc` to cancel.
`ctrl+o` expands/collapses transcript entries (existing pi behaviour). The only custom
component is display-only (no keys).

## How it's built

**Entry points:**

- `pi.registerCommand("fit", …)` — command path; can call `await ctx.reload()` directly.
- `pi.registerTool({ name: "capability_fit", … })` — agent path. Tool `execute()` gets a
  `ctx` with UI, so it can append the entry and call `ctx.ui.select(...)`. It returns
  `{ terminate: true }` and sets `reloadRequested = true`.

**Renderer:**

```ts
pi.registerEntryRenderer("fit-plan", (entry, { expanded }, theme) => {
  const plan = entry.data as FitPlan;
  const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
  box.addChild(new Text(theme.fg("accent", "◈ Capability Fit · plan"), 0, 0));
  // expanded ? full reason/source lines : compact counts + names
  return box;
});
```

The renderer returns a real component tree (`Box`, `Text`), so pi handles width,
truncation, expand/collapse, theming, and caching. A single `cardModel(plan, width)`
function produces compact vs expanded lines and also powers the plain-text fallback.

**Approval:**

```ts
const choice = await ctx.ui.select("Approve capability changes?", [
  `Apply all — enable ${enables.length}, disable ${disables.length}`,
  `Enable only — skip the disable`,
  "Review each item",
  "Cancel",
], { blockedKind: "permission" });
```

`Review each` loops over proposed items with `ctx.ui.select` per item; this is plain
built-in dialogs, no custom component. `esc` anywhere cancels.

**Apply and reload:**

- Command path: `applyPlan` → `pi.appendEntry("fit-receipt", report)` →
  `await ctx.reload()`.
- Tool path: `applyPlan` → `pi.appendEntry("fit-receipt", report)` → set flag, return
  `terminate: true`; on `agent_settled`, send `/fit-reload` with
  `expandPromptTemplates: true` (documented pattern in `docs/extensions.md`).

**Plain / RPC mode:** when `ctx.hasUI === false`, the tool returns the compact markdown
card as its content; the user replies "apply" or runs `/fit apply`. No dialog is attempted.

**Model involvement:** the card design is agnostic to how the plan is made. In the agent
path the model may pass a proposed selection into `capability_fit` (validated against the
catalog), or the tool can run the same deterministic + `complete()` planner as Option 1.

## Gaps and backlog

- Gaps appear as a single line on the plan card; `Review each` asks whether to add each
  one to backlog. `Apply all` includes only gaps that were pre-ticked as investigate by
  the planner (default: not ticked; the dialog wording says how many will be queued).
- Adding a gap appends a `fit-proposal` entry and writes the stub to
  `agent-git/backlog/<kind>/<slug>.md` + index.
- After research completes (agent-driven, later), the same `fit-proposal` entry type is
  appended with `status: ready` and filled findings, or `/fit backlog` appends a
  `fit-backlog` card listing every item with glyphs (`◌ idea`, `◐ researching`, `● ready`).
- Everything is readable and greppable in the session even without the UI.

## Edge cases

| Situation | Behaviour |
|---|---|
| Long plan (20+ items) | Card caps at 6 rows per section + "… and N more (ctrl+o)"; review walks one by one |
| Tool called while streaming | `execute` only runs when a tool call happens; dialog opens then; reload deferred to `agent_settled` |
| User cancels dialog | No entries appended, no writes |
| `applyPlan` partial failure | Receipt entry lists failures in `warning` color, not swallowed |
| Non-TUI (print/RPC) | Markdown plan returned; `/fit apply` command |
| Session resumed | Cards re-render from stored entry data; no re-scan needed |
| No card in transcript after reload | Expected; receipt entry already appended before reload |

## Trade-offs

**Pros**
- Smallest amount of UI code: one display-only renderer + built-in dialogs.
- Chat-native, persistent audit trail, works with agent-driven flow.
- Natural surface for gap proposals and backlog receipts.
- Degrades gracefully to text in print/RPC modes.
- No overlay APIs, no custom key handling, no terminal-size floor concerns (pi handles it).

**Cons**
- Easy to scroll past; less "stop and review" than a modal.
- Sequential "Review each" is slow for many items.
- `ctrl+o` expansion is a hidden affordance; reasons are one keypress away but not visible.
- Tool-triggered apply needs the deferred reload dance; if user ignores the dialog, nothing
  happens (safe, but can feel like a no-op).
- Less suited to long lists or browsing the backlog (a list card gets long).

**Effort:** Low. **Risk:** Low — uses stable documented APIs (`registerEntryRenderer`,
`ctx.ui.select`, `agent_settled` reload pattern).

## When to pick it

Pick Option 2 if you want the **fastest MVP** or want the agent to drive setup without
typing `/fit`. It is also worth keeping even if Option 1 is the primary screen: the entry
card is the best home for receipts, gap proposals, and backlog history.
