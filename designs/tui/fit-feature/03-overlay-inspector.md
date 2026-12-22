# Option 3 — Overlay Inspector

> **Revised** after feedback: long detail content now scrolls, focuses, and can take over
> the whole inspector; the full request gets its own viewer; and `p` peeks behind the
> overlay. Changes are marked **[NEW]**.

**One-liner:** `/fit` opens a floating inspector over the conversation with
**Plan / Gaps / Backlog** tabs; the right pane explains the focused row (scrollable and
zoomable), `v` shows the complete request, and research can run in place.

**Best for:** power users who want detail, evidence, and backlog management without
leaving the session or losing sight of the conversation.

## Concept

A single overlay (`ctx.ui.custom(..., { overlay: true })`) anchored center, sized to the
terminal. Tabs switch between:

- **Plan** — enable / optional disable / gap rows on the left, details on the right.
- **Gaps** — gap list on the left; right pane explains the gap and offers `i` investigate.
  Research runs inside the pane with a cancellable loader and writes a backlog proposal
  when done.
- **Backlog** — saved ideas with status glyphs; right pane shows the proposal summary,
  links, and status actions.

**[NEW] Handling long content.** The detail pane is a real reading pane, not a fixed
blurb:

1. **It wraps, never truncates.** All text is wrapped to the pane width with
   `wrapTextWithAnsi` / `Markdown` at the active width.
2. **You can focus it and scroll it.** `→` (or `l`) moves focus from the list into the
   detail pane (its border turns accent). `↑↓`/`j k` scroll lines, `space`/`b` page,
   `g`/`G` jump top/bottom. `←`/`h`/`esc` returns to the list. When content overflows, a
   scroll status line shows `▲ 2 above · ▼ 9 below` and a thumb appears on the pane border.
3. **You can give it the whole inspector.** `z` cycles layouts:
   `Split → Wide split → Detail only → Split`. In *Detail only* the list is hidden and
   the detail pane uses every column; `esc`/`z` returns to Split. This is the reading view
   for long research proposals and backlog notes.
4. Scroll position is remembered per row, so coming back to an item resumes where you were.

**[NEW] Inspecting the request.** The tab header shows a truncated preview
(`request: build a landing page… [v]`), and `v` opens a **Request view** that uses the
whole overlay: the complete request wrapped and scrollable with the same scroll keys, plus
metadata (source, line/char count, attachments if known). It works from any tab, and `v`
or `esc` returns to the tab and cursor you came from. If the request contains Markdown or
code fences, it renders with `Markdown`; otherwise as wrapped plain text. This is the
reliable way to read a long pasted prompt.

**[NEW] Peeking behind the overlay.** `p` temporarily hides the overlay so the
conversation behind is fully visible, shows the footer status
`Fit hidden — any key returns`, and the next keypress brings the overlay back (that key is
swallowed). This is a quick look at surrounding context, not a scrollable transcript:
while hidden the conversation is static, so use `v` to read long requests and close the
overlay if you need to scroll or interact with chat. Peek relies on the hidden overlay
retaining input ownership via the overlay handle; verify this against
`examples/extensions/overlay-qa-tests.ts` before committing to it (if it does not hold,
ship without `p` — `v` and closing the overlay cover the need).

## Flow

1. `/fit [request]` → overlay opens in loading state, then lands on **Plan**.
2. Move with `↑↓`/`j k`; right pane updates live. `space` toggles rows; `tab`/`1 2 3`
   switches tabs.
3. `→` (or `l`) focuses the detail pane. Scroll with `↑↓`/`j k`, `space`/`b`, `g`/`G`;
   `←`/`h`/`esc` returns focus to the list. The footer swaps to scroll keys while focused.
4. `z` cycles Split → Wide split → Detail only → Split for more reading room.
5. `v` opens the full Request view from anywhere; scroll as needed; `v`/`esc` closes it.
6. `p` peeks behind the overlay; any key brings the inspector back.
7. On a gap row, `i` marks it for investigation. On the **Gaps** tab, `i` runs research:
   right pane switches to a loader ("Searching… / Reading docs… / Drafting proposal…")
   with `esc` to cancel; completion writes `backlog/<kind>/<slug>.md` and flips the row
   to `◐ researching` / `● ready`, updating the Backlog tab count.
8. On **Backlog**, `enter`/`→` focuses the proposal detail in the right pane; `s` cycles
   status (`idea → researching → ready → building → rejected`); `m` promotes a proposal
   by scaffolding a draft in `agent-git/building/...` (not symlinked, inactive).
9. On **Plan**, `a` arms the action bar: footer becomes "Apply +3 −1 · 1 gap queued?
   [a]pply [esc] back". Second `a` (or `enter` on Apply) closes the overlay and returns
   the plan to the command handler, which applies, notifies, and reloads.
10. `esc` follows a back-ladder (see Keys) and finally closes without changing config.
    Backlog writes already completed (from explicit `i` research) remain — they are notes,
    not configuration.

## Wireframes

### 80×24 — Plan tab, detail pane focused and scrolled

```
  you › build a landing page with a form, then verify it in a browser
  ...dimmed conversation visible around the overlay...

╭─ Fit Inspector ─────────────────────────────────────────────────────────────╮
│ [Plan]  Gaps (1)  Backlog (4)   request: build a landing page… [v]         │
├────────────────────────────┼────────────────────────────────────────────────┤
│ ENABLE (3)                 │ skills/web-browser        OFF · skill         │
│ ▸ [x] frontend-design      │ "Open and control the browser:                │
│   [x] web-browser          │  navigate, click, type, screenshot.           │
│   [x] image-gen            │  Use to verify a web page or app in           │
│ DISABLE — optional (1)     │  a real browser."                             │
│   [x] video-gen            │                                               │
│ GAPS (1)                   │ why: request asks to verify the page          │
│   [ ] ◌ form validation    │ in a browser                                  │
│       helper               │ source: agent-git/skills/web-browser          │
│                            │                                               │
│                            │ ▲ 2 above · ▼ 9 below      detail 9/34        │
│                            │                                               │
├────────────────────────────┴────────────────────────────────────────────────┤
│  3 on · 1 off · 1 gap   ↑↓ scroll · space page · z layout · esc back        │
│                        v request · p peek · a apply · 1/2/3 tabs            │
╰─────────────────────────────────────────────────────────────────────────────╯
```

### Request view (`v` from any tab)

```
╭─ Fit Inspector · Request ──────────────────────────────────────────────────╮
│ [Plan]  Gaps (1)  Backlog (4)          view: request      v/esc back       │
├────────────────────────────────────────────────────────────────────────────┤
│ build a landing page with a form, then verify it in a browser. Use a       │
│ warm editorial style like the attached brief, keep accessibility AA,       │
│ and check the mobile breakpoint at 390px.                                  │
│                                                                            │
│ "also attached: brief.pdf, palette.png, form-fields.csv"                   │
│                                                                            │
│ source: /fit <text> · 3 lines · 178 chars · 3 attachments                  │
│                                                                            │
│ g top · G bottom · ↑↓ scroll · v/esc back                                  │
╰────────────────────────────────────────────────────────────────────────────╯
```

### Detail zoom (`z` → Detail only) reading a long backlog proposal

```
╭─ Fit Inspector · Backlog › pdf-form-fill ──────────────────────────────────╮
│ [Plan]  Gaps (1)  Backlog (4)        layout: detail only   z/esc back      │
├────────────────────────────────────────────────────────────────────────────┤
│ pdf-form-fill                              status: ready                   │
│ ──────────────────────────────────────────────────────────────             │
│ ## Options found                                                           │
│ 1. <lib> (npm) — install as-is — easiest, 2 deps                           │
│ 2. <repo> skill — adapt — MIT, covers forms                                │
│ 3. Custom extension tool — only if native fill is required                 │
│                                                                            │
│ ## Recommendation                                                          │
│ Small extension (fills forms) + skill (workflow guidance). About           │
│ 4 hours. Uses the PDF library already present in the environment.          │
│                                                                            │
│ ▲ 7 above · ▼ 12 below                          line 8 of 27               │
│                                                                            │
│ g top · G bottom · ↑↓ scroll · z/esc back to split                         │
╰────────────────────────────────────────────────────────────────────────────╯
```

### Gaps tab — research in place

```
╭─ Fit Inspector · Gaps ─────────────────────────────────────────────────────╮
│  Plan   [Gaps (1)]   Backlog (5)        request: build a landing… [v]      │
├────────────────────────────┼────────────────────────────────────────────────┤
│ ▸ ◌ form validation        │ GAP · form validation helper                  │
│     helper                 │ Needed: check signup form fields before       │
│     closest: frontend-     │ submit; no installed skill or extension       │
│     design                 │ covers validation.                            │
│                            │                                                │
│                            │ ⠋ Researching…                                 │
│                            │   ✓ checked local catalog & backlog            │
│                            │   ✓ searched npm / GitHub / pi registry        │
│                            │   ⠋ drafting proposal (esc cancel)             │
│                            │                                                │
│                            │ found: 2 packages · 1 skill repo               │
│                            │ recommendation: build a small skill            │
├────────────────────────────┴────────────────────────────────────────────────┤
│  ◐ researching     r re-run · i resume/cancel · esc back · 1/2/3 tabs       │
╰─────────────────────────────────────────────────────────────────────────────╯
```

### 60×20 — narrow fallback (single pane, `enter` opens detail)

```
╭─ Fit Inspector ──────────────────────────────────────────╮
│ [Plan] Gaps(1) Backlog(4)    request… [v]                │
├──────────────────────────────────────────────────────────┤
│ ENABLE (3)                                               │
│ ▸ [x] frontend-design                                    │
│   [x] web-browser                                        │
│   [x] image-gen                                          │
│ DISABLE — optional (1)                                   │
│   [x] video-gen                                          │
│ GAPS (1)                                                 │
│   [ ] ◌ form validation helper                           │
├──────────────────────────────────────────────────────────┤
│ → detail · z zoom · v request · p peek                   │
│ space toggle · a apply · 1/2/3 tabs · esc                │
╰──────────────────────────────────────────────────────────╯
```

Below 72 columns the two panes collapse to one: the list is the only pane, `enter`/`→`
opens the focused item in a full-width, scrollable detail view, and `←`/`esc` returns to
the list. Below 60×16 the overlay refuses to open (`terminal too small: need 60×16`).

## Keys

| Key | Scope | Action |
|---|---|---|
| `↑↓` / `j k` | List | Move cursor in list |
| `↑↓` / `j k` | Detail | Scroll one line |
| `space` | Detail | Page down (`b` page up) |
| `g` / `G` | Detail / Request view | Jump to top / bottom |
| `space` | List | Toggle focused plan row (or gap investigate mark on Plan tab) |
| `→` / `l` | List | Move focus into the detail pane (in narrow mode: open detail view) |
| `←` / `h` / `esc` | Detail | Return focus to the list (in Detail-only layout: back to Split) |
| `enter` | List | Open backlog item detail (narrow mode) / focus detail |
| `z` | Anywhere | Cycle layout: Split → Wide split → Detail only → Split |
| `v` | Anywhere | Toggle Request view (full overlay); `v`/`esc` closes it |
| `p` | Anywhere | Peek behind overlay (hide); any key restores |
| `tab` / `shift+tab` or `1 2 3` | Anywhere | Switch Plan / Gaps / Backlog tabs |
| `i` | Plan gap row | Mark / unmark gap for backlog |
| `i` | Gaps tab | Start / cancel research for focused gap |
| `r` | Gaps tab | Re-run research for focused gap |
| `a` | Plan tab | Arm apply; press again to confirm |
| `s` | Backlog tab | Cycle backlog status |
| `m` | Backlog tab | Promote backlog item to `building/` scaffold |
| `?` | Anywhere | Toggle key help |

**`esc` back-ladder** (first applicable wins, so a stray `esc` never closes the overlay
mid-review):

1. Peek hidden → restore overlay.
2. Request view open → return to previous tab/cursor.
3. Confirm/armed apply → disarm.
4. Detail focused → back to list (Detail-only layout → back to Split).
5. Narrow detail view open → back to list.
6. Otherwise → close overlay (no writes; research already written stays).

## How it's built

**Entry point:** `pi.registerCommand("fit", …)` opens the overlay; `pi.registerShortcut`
can later open it directly (see reload caveat below).

```ts
const result = await ctx.ui.custom<FitResult | undefined>(
  (tui, theme, kb, done) => new FitInspector({ plan, backlog, theme, kb, done }),
  {
    overlay: true,
    overlayOptions: (w, h) => inspectorBounds(layoutState, w, h),
    onHandle: (handle) => inspector.handleOverlay(handle),
    blocked: { kind: "permission", message: "Review capability changes" },
  },
);
```

**[NEW] Layout state and bounds.** `layoutState` is read by the `overlayOptions`
function (docs: `overlayOptions` can be a function, re-evaluated for dynamic positioning).
Each `z` press updates layout, calls `tui.requestRender()`, and the overlay re-reads
bounds:

| Layout | Overlay width | Panes |
|---|---|---|
| Split (default) | `min(100, w - 4)` | list 26 cols + detail remainder |
| Wide split | `min(120, w - 2)` | list 30 cols + detail remainder |
| Detail only | same as Wide | detail fills; list hidden |

If dynamic `overlayOptions` re-evaluation proves unreliable in testing, fall back to a
fixed overlay width of `min(110, w - 4)` and let `z` cycle only `Split ↔ Detail only`
internally (no overlay resize needed). The reading experience is still solved.

**Component structure:**

- Root component with tabs, focus (`list` | `detail` | `request`), layout
  (`split` | `wide` | `detail`), and per-tab state.
- Top row is the tab header plus the truncated request preview (`request: … [v]`).
- **[NEW] `DetailPane` scroller**: takes a list of wrapped lines for the current width and
  a `scrollTop`; renders only `visibleRows` lines with `truncateToWidth`/padding; draws a
  thumb on the pane's right border from `scrollTop / maxScroll`; emits the
  `▲ N above · ▼ M below` status line when content overflows. `scrollTop` is persisted
  in `Map<rowId, number>`; it is clamped on resize after re-wrapping. Detail text is
  produced by a `renderDetail(row, innerWidth)` that returns wrapped lines (plain text
  via `wrapTextWithAnsi`, Markdown documents via `Markdown` + `getMarkdownTheme()`), cached
  by `rowId + innerWidth + stateVersion`.
- **[NEW] Request view**: reuses `DetailPane` with the full `plan.request`; metadata is
  computed once (source, lines, chars, attachments) and shown in a dim footer line.
  Markdown detection: if the request contains a fenced code block or Markdown headings,
  render with `Markdown`, else wrapped text. The previous tab/focus is stashed and
  restored on close.
- **[NEW] Peek**: `p` calls `handle.setHidden(true)`, sets
  `ctx.ui.setStatus("fit", "Fit hidden — any key returns")`, and sets `peeking = true`.
  The next `handleInput` calls `handle.setHidden(false)`, clears the status, and returns
  without processing the key. If `handleInput` is not delivered while hidden in testing,
  remove `p` from the keymap (the fallback is `v` + closing the overlay).
- `ScrollView` for the left list when it exceeds the visible rows; if `ScrollView` is
  awkward to combine with the custom thumb, the same windowed-line helper used by
  `DetailPane` works for lists too.
- `Loader` / `CancellableLoader` for research progress; cancellation via the loader's
  signal. A running research loader in the detail pane stops when you change rows or
  tabs; its result still lands in the backlog (or cancel explicitly with `esc`).
- Caching: render cache keyed by `width + height + tab + layout + focus + cursor +
  stateVersion`; `invalidate()` clears it on theme change. Call `tui.requestRender()`
  after every state change.
- Optional `MouseRegion` on rows for click-to-select and wheel scroll (wheel scrolls the
  detail pane when over it, list when over the list); keyboard is complete without it.

**Research in place:** the Gaps tab calls a `runResearch(gap)` helper (same helper the
agent-driven research skill uses). Implementation options, in order of preference:

1. Shell out to the research helper script(s) that wrap the web-search skill, then call a
   small model with `complete()` (as `answer.ts` does) to synthesize options into the
   proposal template.
2. Enqueue the backlog item and show "queued — ask the agent to investigate", swapping the
   loader for a static note (much simpler; still gets the backlog write).

The loader line updates as each stage resolves. Results are written atomically (temp file
+ rename) so a cancelled research run never leaves a half-written note. When a proposal
completes, the Backlog tab count updates immediately; if the user is viewing that item's
detail, the content refreshes and the scroll position is preserved (clamped).

**Apply + reload:** the overlay's result returns from `ctx.ui.custom` to the command
handler, which applies, saves the snapshot, notifies, and calls `await ctx.reload()`.
Because the overlay is opened from the command handler, reload stays in a context that
supports it. Opening the inspector from a shortcut or tool would need the deferred
`/fit-reload` pattern (see README constraints).

**Plain / RPC mode:** the overlay is TUI-only (`ctx.mode !== "tui"`); print the Option 2
markdown plan and keep `/fit apply`.

**Persistence:** research/backlog writes happen through the shared backlog writer, so the
overlay, Option 1, and the agent all see the same files.

## Gaps and backlog

- **Gaps tab** is the only place in the five options where research can be started and
  watched without leaving the TUI. Cancellation is first-class; a cancelled run writes
  nothing.
- **Backlog tab** reads `agent-git/backlog/**/*.md` frontmatter and shows status glyphs.
  Status changes edit frontmatter and regenerate the index. `m` scaffolds the draft under
  `agent-git/building/` (outside what `/system` scans, so it is never active by accident).
- A proposal created while the overlay is open appears immediately in the Backlog tab and
  its count updates in the tab bar.
- Long proposals are fully readable via detail scroll (step 2 above) or `z` Detail only.
  The request that motivated a proposal is always one `v` away.

## Edge cases

| Situation | Behaviour |
|---|---|
| Width < 60 or height < 16 | Overlay refuses to open; notify `terminal too small: need 60×16` |
| Overlay loses focus (another dialog opens) | Input returns to the overlay when the other dialog closes |
| Detail longer than pane | Wraps, scrolls, thumb + `▲/▼` status; no ellipsis |
| Resize while detail scrolled | Re-wrap at new width, clamp `scrollTop` to new max |
| Very long request (pasted logs/code) | Request view wraps and scrolls; `g`/`G`; Markdown rendered if fenced |
| Request has attachments | Metadata lists count/names if available from the input event |
| Hidden peek loses input ownership (test) | Drop `p`; Request view + closing overlay remain |
| `p` pressed during research loader | Overlay hides; research continues; keys restore overlay |
| Esc pressed while confirm armed | Disarms first; second `esc` follows the ladder |
| Research cancelled mid-run | Loader stops, partial results discarded, no file written |
| Research finishes while row changed | Backlog updates; detail refreshes if that item is shown |
| Backlog file malformed | Row shown in `error` color with "invalid frontmatter"; other rows still usable |
| Backlog directory missing | Empty state: "No ideas yet — press i on a gap to add one" |
| Snapshot/plan stale after research | Plan re-validated at apply; changed paths skipped and reported |
| Reload after apply | Same as Option 1; outcome noted via receipt entry after reload |
| RPC / print mode | Overlay is TUI-only (`ctx.mode !== "tui"` → plain markdown plan, like Option 2) |

## Trade-offs

**Pros**
- Richest view: evidence, sources, why-lines, and full backlog management in one place.
- **[NEW]** Long detail content is first-class readable: wrap + focus scroll + Detail-only
  zoom + remembered scroll offsets.
- **[NEW]** The complete request is always one `v` away, with wrapping and scrolling, so
  the overlay never hides it.
- In-place research with live progress and cancellation is a genuinely nice workflow.
- Tabs scale to a growing backlog without cluttering the conversation.
- `p` peek gives a quick look at the conversation without closing the inspector.

**Cons**
- Largest implementation: tabs, two panes, two scroll surfaces, layouts, async research,
  status editing, peek state.
- More keys to learn (`→` focus, `z`, `v`, `p`, `m`); the footer must show context keys
  and `?` should list everything.
- Overlay mode and dynamic `overlayOptions` are documented as **experimental**;
  positioning, resize, and hidden-input behaviour need tests against
  `overlay-qa-tests.ts`.
- Cramped below ~72 columns; needs a full single-pane fallback plus a hard floor.
- TUI-only; no RPC path.
- Research from inside the TUI couples the extension to web-search and model plumbing.

**Effort:** High (was High; the scroll/focus/zoom/request work adds a solid chunk).
**Risk:** Medium-High — overlay API stability, hidden-overlay input, dynamic resizing,
async UI state, and research dependencies.

## When to pick it

Pick Option 3 as a **phase 3 power view** once the plan model, backlog files, and research
helper exist. The Request view and scrollable/zoomable detail pane remove the two main
objections to the overlay; build them as reusable pieces (`DetailPane`, `RequestView`) so
Option 1's detail area can use the same reader. Ship `p` peek only if the overlay-handle
behaviour checks out.
