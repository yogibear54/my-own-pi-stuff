# Option 1 — Checklist Modal

**One-liner:** `/fit` opens one full checklist screen — enable rows, optional disable rows,
gap rows, and a detail pane — then applies everything from a single confirm.

**Best for:** the default, everyday flow. Closest in feel to the existing `/system` screen,
so it is familiar and low-risk.

## Concept

A single custom screen (`ctx.ui.custom()`) takes over the editor area (like `/system` and
`/tools` do today). The request appears at the top, the proposed changes are grouped below,
and a detail pane explains the row under the cursor. Nothing is written until the user
applies. Gaps are listed in their own section and can be marked "investigate" as part of the
same approval, which writes a backlog stub (no research runs inside the modal).

Two layouts render from the same component: wide (≥ 72 columns) shows row descriptions
inline; narrow (< 72) drops inline descriptions and wraps the detail pane to two lines.

## Flow

1. `/fit` with no args uses the last user message; `/fit <text>` uses that text.
2. A cancellable loader shows "Analyzing request…" while the catalog scan and selection run.
3. Review screen opens with three sections: `ENABLE`, `DISABLE — optional`, `NEEDS SOMETHING NEW`.
4. User toggles rows (`space`), jumps sections (`tab`/`shift+tab`), expands a row's detail
   (`enter` on a gap toggles investigate; focus always shows details in the pane).
5. `a` (or `enter` on a non-gap row when list has focus) opens a compact confirm summary:
   "Enable 3, discard 1 disable, add 1 gap to backlog. Apply? (y/n)".
6. Confirm → symlinks flip, failures listed per item, snapshot saved, approved gaps written
   to `backlog/`, notify summary, `ctx.reload()`.
7. `esc` at any point before confirm cancels with zero writes.
8. `/fit undo` restores the previous snapshot from the session.

## Wireframes

### 80×24 — main review screen

```
╭─ Capability Fit ────────────────────────────────────────── request ─╮
│ "build a landing page with a form, then verify it in a browser"      │
│ 3 to enable · 1 to disable · 1 gap                                   │
├──────────────────────────────────────────────────────────────────────┤
│  ENABLE (3)                                                          │
│▸ [x] skills/frontend-design        landing page layout and styling   │
│  [x] skills/web-browser             verify the page in a browser      │
│  [x] skills/image-gen               hero image generation             │
│                                                                      │
│  DISABLE — optional, currently on (1)                                │
│  [x] skills/video-gen               not needed for this request       │
│                                                                      │
│  NEEDS SOMETHING NEW (1)                                             │
│  [ ] ◌ form validation helper       closest: skills/frontend-design   │
├──────────────────────────────────────────────────────────────────────┤
│  skills/web-browser  ·  skill  ·  currently OFF                      │
│  "Open and control the browser: navigate, click, type, screenshot.   │
│   Use to verify a web page or app in a real browser."                │
│  source: agent-git/skills/web-browser                                │
├──────────────────────────────────────────────────────────────────────┤
│  ↑↓ move · space toggle · tab section · i investigate · a apply · esc│
╰──────────────────────────────────────────────────────────────────────╯
```

### 60×20 — narrow fallback

```
╭─ Capability Fit ────────────────────────────────────╮
│ "build a landing page with a form, verify in brow…" │
│ 3 on · 1 off · 1 gap                                 │
├──────────────────────────────────────────────────────┤
│ ENABLE (3)                                           │
│▸[x] skills/frontend-design                           │
│ [x] skills/web-browser                               │
│ [x] skills/image-gen                                 │
│ DISABLE (1, optional)                                │
│ [x] skills/video-gen                                 │
│ GAPS (1)                                             │
│ [ ] ◌ form validation helper                         │
├──────────────────────────────────────────────────────┤
│ skills/web-browser · skill · off                     │
│ Open and control the browser…                        │
├──────────────────────────────────────────────────────┤
│ space toggle · tab section · a apply · esc cancel    │
╰──────────────────────────────────────────────────────╯
```

### Confirm summary (state inside the same component, not a second dialog)

```
╭─ Apply capability changes ───────────────────────────╮
│ Enable  3: frontend-design, web-browser, image-gen   │
│ Disable 1: video-gen (optional, you can untick it)   │
│ Backlog 1: form validation helper                    │
│ Reload will restart extensions; chat history stays.  │
│                                                      │
│               [ Apply ]      [ Back to review ]      │
╰──────────────────────────────────────────────────────╯
```

### Loading / empty / partial failure

```
  ⠋ Analyzing request…  (esc cancel)
  No changes suggested — nothing to enable or disable. 1 gap: …
  Applied 2 of 3 · failed: skills/image-gen (target exists, not a symlink)
  Restoring previous setup… (2 links)
```

## Keys

| Key | Action |
|---|---|
| `↑` / `↓` or `k` / `j` | Move cursor across rows (skips headers) |
| `space` | Toggle focused enable/disable row, or toggle gap "investigate" |
| `tab` / `shift+tab` | Jump to next/previous section |
| `enter` | On confirm button / row: open confirm summary; on gap: focus detail |
| `i` | Toggle investigate on focused gap |
| `a` | Open confirm summary |
| `g` / `G` | Top / bottom |
| `esc` | Cancel (no writes) or back from confirm |
| `?` | Toggle help footer |

## How it's built

**Entry point:** `pi.registerCommand("fit", …)` in a new `extensions/capability-fit.ts`.
Shared filesystem engine is extracted from `system-manager.ts` into
`utils/capability-core.ts` (`buildCategories`, `getItems`, `isActive`, `toggleLink`,
`findSkillRoots`) so both extensions use one source of truth.

**Flow in the command handler:**

```ts
const plan = await ctx.ui.custom<FitPlan | undefined>((tui, theme, kb, done) =>
  new FitChecklist({ request, buildPlan, theme, kb, done }),
  { blocked: { kind: "permission", message: "Review capability changes" } },
);
if (!plan) return;                         // cancel = no writes
const report = applyPlan(plan);            // toggleLink per selected item
saveSnapshot(ctx, plan);                   // pi.appendEntry("fit-snapshot", …)
if (plan.gaps.some(g => g.investigate)) writeBacklogStubs(plan.gaps);
ctx.ui.notify(report.summary, report.failed.length ? "warning" : "info");
await ctx.reload();                        // terminal for the handler
```

**Analysis loading state:** the component starts in `phase: "loading"` and renders a
spinner line; the command handler can instead wrap `buildPlan` in `BorderedLoader` (as
`extensions/answer.ts` does) and pass the resolved plan in. `buildPlan` is a Promise that:
1. Scans the catalog (skills via `loadSkillsFromDir` / frontmatter; extensions from
   `extensions/` + curated metadata).
2. Cheap deterministic pass first (tags/description overlap) to shrink the catalog.
3. Optional model pass for ambiguous items using `complete()` from
   `@earendil-works/pi-ai` (same import `answer.ts` uses) with a JSON-output prompt.
4. Returns a `FitPlan` (see [README](README.md#shared-data-model)).

Component internals:

- Implements `render(width)` / `handleInput(data)` / `invalidate()`.
- Builds grouped rows from `plan.items` and `plan.gaps`; keeps a flat focusable array of
  row references so cursor movement skips headers and disabled keep-rows.
- Renders with `truncateToWidth` / `visibleWidth` / `wrapTextWithAnsi`; caches output keyed
  by width + state version; calls `tui.requestRender()` after state changes.
- Long lists use `ScrollView` or a simple windowed slice keeping the cursor visible.
- Detail pane shows the focused row's `detail`, `source`, active state, and reason.
- Uses semantic theme tokens only (`accent` for focus, `success` for enable, `warning` for
  disable, `error` for gap, `muted`/`dim` for metadata). Glyphs carry state too.
- `invalidate()` clears cached lines on theme change.

**Not built on `SettingsList`** (unlike `/system`): we need grouped section headers with
per-section counts, a cursor that skips headers, a persistent detail pane, and a confirm
state. `questionnaire.ts` is the closest existing example of a list + keys component.

## Gaps and backlog

- Gap rows show `[ ]` / `[x]` for "investigate". Default **off**; `i` toggles. If a gap is
  clearly central (low confidence match, confidence high), the model can pre-tick it, but
  the user always sees the tick before applying.
- On apply, ticked gaps append a stub file under `agent-git/backlog/<kind>/<slug>.md` with
  `status: idea` and the original request, then regenerate `backlog/README.md`.
- Research itself does not run here. After apply, the notification says
  "1 gap added to backlog — ask me to investigate it, or run `/fit backlog`".

## Edge cases

| Situation | Behaviour |
|---|---|
| Terminal < 60×16 | Show `terminal too small: need 60×16`; no partial render |
| Nothing suggested | "Nothing to change" screen; gaps still listed and toggleable |
| All items protected | Never shown in DISABLE; a muted footer notes "N protected kept" |
| Catalog changed since scan | Apply re-checks each path; changed items reported as skipped, not failed |
| Target exists as real file | `toggleLink` already refuses; listed in partial-failure summary |
| `ctx.hasUI === false` | Print markdown plan to the model/console; `/fit apply` and `/fit cancel` |
| Reload fails | Applied state is on disk; snapshot remains; user can `/fit undo` |

## Trade-offs

**Pros**
- One screen and one confirm: easy to understand, easy to cancel.
- Matches `/system` mental model; reuses its engine and conventions.
- Full enable + optional disable + gap review in one place.
- Simple state machine: loading → review → confirm → applying → done.

**Cons**
- Needs a custom component (~250–350 lines including layout and key handling).
- Hides the conversation while open (like `/system`).
- Disable review is easy to skim past; no per-item explanation beyond the reason line and
  detail pane.
- Not usable from RPC/print modes except via the text fallback.

**Effort:** Medium. **Risk:** Low — no experimental APIs (no overlay), reload stays in the
command handler where `ctx.reload()` is supported.

## When to pick it

Pick Option 1 as the **baseline implementation**. It exercises the shared core and plan
model that every other option reuses, and gives the most predictable audit trail for
changes to your agent config.
