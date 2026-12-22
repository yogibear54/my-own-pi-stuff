# Option 5 — Ambient Fit Bar

**One-liner:** an always-available one-line suggestion sits above the editor; on prompt
submit a compact quick-action sheet offers "Apply & send / Send as-is / Review / Cancel".

**Best for:** low-friction repeat use once the feature is trusted. This is the most
proactive and the most intrusive option, so it should ship last and off by default.

## Concept

Two pieces:

1. **The bar** — a persistent widget above the editor (`ctx.ui.setWidget(..., { placement:
   "aboveEditor" })`), plus a footer status key (`ctx.ui.setStatus`). It shows only when
   there is something worth saying: a suggestion for the current request, an applied
   receipt, or a queued-gap notice. Quiet otherwise.
2. **The intercept** — an `input` event handler. When ambient mode is on and the user
   submits a normal prompt (idle, interactive), the handler runs a fast local analysis and
   opens a compact quick-action sheet instead of immediately passing the prompt to the
   agent. Options: **Apply & send**, **Send without changes**, **Enable only & send**,
   **Full review in `/fit`**, **Cancel (keep editing)**.

Ambient mode is opt-in (`"fit": { "ambient": true }` in settings or a first-run prompt).
A global shortcut (`Ctrl+Alt+F`) opens the same sheet for whatever is currently in the
editor, so the feature is usable even without interception.

This is the only option that helps *before* the prompt is sent, which is where enabling
capabilities is actually useful — at the cost of a more delicate reload flow (below).

## Flow

### A. Intercept flow (idle, interactive submit)

1. User types request, presses `enter`.
2. `input` handler sees text: skip if command, empty, too short, or from extension source.
3. Fast deterministic analysis (cached catalog + keyword/tag overlap, no model call).
   No match → return `{ action: "continue" }` immediately; prompt goes through untouched.
4. Match → bar updates to `analyzing…` → quick sheet opens (`ctx.ui.custom`); handler waits.
5. *Send without changes* → close sheet, return `continue`. Nothing written.
6. *Cancel* → close sheet, return `handled`; prompt stays in the editor for editing (put
   text back with `ctx.ui.setEditorText(text)`).
7. *Apply & send* (or *Enable only & send*) → apply symlinks via shared core, save
   snapshot, write approved gap stubs (gap default: not queued; an "add gap to backlog"
   checkbox appears in the sheet when gaps exist), persist the prompt as **pending**, return
   `handled`, and queue `/fit-reload` via
   `pi.sendUserMessage("/fit-reload", { expandPromptTemplates: true })`. The `/fit-reload`
   command calls `ctx.reload()`. On `session_start` with `reason: "reload"`, the extension
   reads the pending prompt entry and re-sends it with `pi.sendUserMessage(pending)`.
8. *Full review in `/fit`* → close sheet, return `handled`, put text back in the editor,
   and notify "run /fit to review" (or directly open the `/fit` screen if the command
   handler can be invoked; the safe path is `/fit` explicitly).

### B. Shortcut flow

`Ctrl+Alt+F` reads `ctx.ui.getEditorText()`, runs the same analysis, opens the sheet. If
the user chooses Apply & send, the pending-prompt pattern above applies. If the editor is
empty, it analyses the last user message and applies without resending anything (bar shows
"applied — reloading").

### C. Passive state

The bar also shows the result of the last action:

```
  ✓ Fit · 3 enabled, 1 disabled · /fit undo
  ✦ Fit · 1 gap in backlog · /fit backlog
```

## Wireframes

### Bar above editor (wide)

```
  ✦ Fit · 3 to enable · 1 to disable · 1 gap        r review · s send as-is
╭──────────────────────────────────────────────────────────────────────────╮
│ > build a landing page with a form, then verify it in a browser         │
╰──────────────────────────────────────────────────────────────────────────╯
```

### Quick-action sheet (replaces editor area / overlay)

```
╭─ Fit · quick review ───────────────────────────────────── request ─╮
│ "build a landing page with a form, then verify it in a browser"     │
│                                                                      │
│  + enable   frontend-design · web-browser · image-gen   (3)         │
│  − disable  video-gen      optional, currently on       (1)         │
│  ◌ gap      form validation helper          [ ] add to backlog      │
│                                                                      │
│ ❯ Apply & send — reload, then run this request                      │
│   Enable only & send — keep the current disable                     │
│   Send without changes                                              │
│   Full review in /fit                                               │
│   Cancel — keep editing                                             │
│                                                                      │
│ ↑↓ choose · space toggle gap queue · enter select · esc cancel       │
╰──────────────────────────────────────────────────────────────────────╯
```

### Bar states

```
  ✦ Fit · nothing relevant installed or suggested
  ⠋ Fit · analyzing…
  ✦ Fit · 3 to enable · 1 to disable                  r review
  ⠋ Fit · applying · reloading…
  ✓ Fit · enabled 3 · disabled 1 · snapshot saved     /fit undo
  ⚠ Fit · 2 applied, 1 failed: image-gen (target exists)
  ✦ Fit · 1 gap added to backlog                      /fit backlog
```

### 60-column fallback

```
 ✦ Fit · 3 on · 1 off · 1 gap        r review
╭────────────────────────────────────────────╮
│ > build a landing page with a form…        │
╰────────────────────────────────────────────╯
```

The sheet collapses descriptions to names only; the gap checkbox becomes a single line
"◌ 1 gap · space to queue for backlog". Below 60×16 the bar hides and interception falls
back to passing the prompt through untouched (never blocks typing).

### Footer status (always available)

```
  ~/project  main  ✦ 3 on · 1 off
```

## Keys

| Context | Key | Action |
|---|---|---|
| Editor | `Ctrl+Alt+F` | Open Fit quick sheet for current draft |
| Sheet | `↑↓` / `j k` | Move |
| Sheet | `enter` | Choose |
| Sheet | `space` | Toggle gap "add to backlog" when a gap row is focused |
| Sheet | `esc` | Cancel and return to editing |
| Bar | (none — display only) | Bar is not focusable; actions happen via shortcut or `/fit` |

Keybindings are registered through `pi.registerShortcut` so the shortcut can be changed in
the keymap; the README should list the default.

## How it's built

**Registration:**

- `pi.registerCommand("fit", …)` — full review (Option 1 screen) and `apply`/`undo`.
- `pi.registerCommand("fit-reload", …)` — hidden helper; calls `ctx.reload()`. Also used
  by the deferred reload from Option 2's tool path.
- `pi.registerShortcut(Key.ctrlAlt("f"), …)` — open sheet for `ctx.ui.getEditorText()`.
- `pi.on("input", handler)` — interception.
- `pi.on("session_start", handler)` — on `reason: "reload"`, check for a pending prompt;
  on other reasons, restore the bar from the last `fit-state` entry if any.
- `pi.on("session_shutdown", handler)` — clear widget/status (or let pi tear down).

**The bar:**

```ts
const updateBar = (state: BarState, tui: TUI) => {
  ctx.ui.setStatus("fit", state.statusText);
  // string[] variant is simplest; richer layouts use a component factory:
  ctx.ui.setWidget("fit", (tui, theme) => new FitBar(state, theme), {
    placement: "aboveEditor",
  });
};
```

A component factory lets the bar be one styled line with truncation; clear it with
`ctx.ui.setWidget("fit", undefined)`. The bar never takes focus and never intercepts keys.

**The intercept:**

```ts
pi.on("input", async (event, ctx) => {
  if (!settings.ambient) return { action: "continue" };
  if (event.source !== "interactive" || event.streamingBehavior) return { action: "continue" };
  if (/^[\/!]/.test(event.text.trim())) return { action: "continue" };
  const quick = quickAnalyze(event.text);          // cached catalog, deterministic, <20ms
  if (!quick.hasChanges) return { action: "continue" };

  const choice = await openQuickSheet(ctx, quick); // ctx.ui.custom
  switch (choice.kind) {
    case "send":
      return { action: "continue" };
    case "cancel-edit":
      ctx.ui.setEditorText(event.text);
      return { action: "handled" };
    case "apply-send": {
      applyPlan(choose(quick, choice));            // symlinks + snapshot + backlog stubs
      pi.appendEntry("fit-pending", { text: event.text });
      queueReload(ctx);                             // pi.sendUserMessage("/fit-reload", …)
      return { action: "handled" };
    }
    case "full-review":
      ctx.ui.setEditorText(event.text);
      ctx.ui.notify("Run /fit to review and apply.", "info");
      return { action: "handled" };
  }
});
```

**Why the pending-prompt dance:** `ctx.reload()` is only available on the command context,
not inside `input` handlers, and pi cannot reload while the agent is running. So apply
from an input handler writes the symlinks, parks the prompt in a session entry
(`fit-pending`), and asks pi to run `/fit-reload` as a command. The command reloads; the
fresh extension instance sees `reason: "reload"`, reads and clears `fit-pending`, and sends
the prompt. If this proves flaky, the fallback is simple: apply, show the bar
"applied — press enter again", and let the user resend; or route interception through a
`/fit` command flow only.

**Analysis cost:** keep the intercept on the deterministic fast path (cached catalog,
token/tag overlap, threshold). Only the sheet's *Full review* path or `/fit` should call a
model (`complete()`), because the intercept runs on every submitted prompt. A heuristic
that finds nothing returns in well under a frame and shows nothing.

**Settings:** store opt-in in `settings.json` under an extension key (read via
`pi.getSettings()`), default `ambient: false`. `/fit ambient on|off` toggles and persists.

**Coexistence:** key the widget `"fit"` so it does not collide with other extensions;
placement `aboveEditor` keeps the editor itself untouched. If another widget already uses
that slot, pi stacks widgets; the bar is one line and trims hints first when narrow.

## Gaps and backlog

- Gaps appear as a single row in the quick sheet with an optional `[ ] add to backlog`
  checkbox (default off). Pressing `space` queues it.
- After apply, queued gaps become backlog stubs synchronously before the reload; the
  post-reload prompt resumes with the bar showing "1 gap added to backlog".
- Research is **never** started from the intercept (too slow for the send path). The
  post-reload agent can be prompted by a note in the resumed message — or the bar just
  points at `/fit backlog` so you decide later.

## Edge cases

| Situation | Behaviour |
|---|---|
| Prompt mid-stream (`streamingBehavior` set) | Never intercept; pass through |
| Prompt is a command (`/fit`, `/skill:…`, `!`) | Never intercept |
| Analysis finds nothing | Pass through immediately, bar stays quiet |
| Sheet cancelled | Text restored to the editor via `setEditorText`; prompt not sent |
| Reload queue fails / user cancels reload | Symlinks already applied; bar says "applied — run /fit undo to revert" |
| Pending prompt exists after crash | On next `session_start`, prompt is surfaced in the bar, not auto-sent |
| Short prompt | Skip analysis below a small token threshold to avoid noise |
| Terminal too narrow | Hide the bar; disable interception; `/fit` still works |
| RPC / print mode | No bar, no interception; text plan + `/fit apply` |
| User dismissed a suggestion | Remember a hash of the prompt; don't reshow the sheet for the same request |

## Trade-offs

**Pros**
- Lowest friction: the suggestion appears exactly when you need it, before submitting.
- No separate command to remember; `/fit` remains available for full control.
- Bar doubles as a receipt and undo reminder without adding chat noise.

**Cons**
- Intercepts every prompt; a false positive costs a keypress and breaks flow.
- Reload-from-input is the trickiest flow in any option (pending prompt, reload, resume);
  bugs here mean a lost prompt or double-send.
- Reloading after apply changes the system prompt/skills in the middle of sending, which
  invalidates prompt cache and can surprise with extension restarts.
- Hardest to make "quiet" correctly; dismissal/staleness logic needs care.
- Still needs `/fit` (Option 1) underneath for full review and undo.

**Effort:** Medium (bar + sheet) plus High risk concentrated in the reload-resume flow.
**Risk:** Medium-High.

## When to pick it

Pick Option 5 last, as an **opt-in phase 3 layer** on top of Option 1. Start with only the
passive bar and the shortcut sheet; add `input` interception only after the deferred
reload/pending-prompt pattern is proven, or skip interception entirely and keep the bar +
`/fit` as a two-key workflow.
