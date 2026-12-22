# Capability Fit — TUI Design Options

Five TUI design options for the **capability-fit** feature: given a request, suggest which
skills and extensions to enable (and optionally disable), surface capability gaps, and offer
to queue research into a backlog for later.

This folder is design-only. No extension code is implemented here.

## The feature in one paragraph

Type a request (or run `/fit`). The system scans all installed skills and extensions
(active and inactive, including third-party skills), produces a plan, and asks for approval
before touching any symlinks. The plan has three kinds of rows: **enable** (needed but off),
**disable** (on, unrelated — optional, never automatic), and **gap** (something the request
needs that nothing installed covers). Approving a gap can add a note to
`agent-git/backlog/` so it can be researched and built later. Applying flips symlinks and
reloads so the new capabilities take effect.

## Files

| # | Option | One-liner | Custom UI effort | Best for |
|---|---|---|---|---|
| 1 | [Checklist Modal](01-checklist-modal.md) | `/fit` opens a full checklist screen modelled on `/system`, with detail pane and gap section | Medium | The default, most predictable flow |
| 2 | [Inline Plan Card](02-inline-plan-card.md) | The plan is a card in the transcript; approval via built-in dialogs | Low | Fastest to ship; works with agent-driven flow |
| 3 | [Overlay Inspector](03-overlay-inspector.md) | Floating two-pane inspector (Plan / Gaps / Backlog) with scrollable + zoomable detail, full Request viewer, peek behind overlay | High | Power users; reading long details/proposals and browsing backlog without leaving the session |
| 4 | [Guided Wizard](04-guided-wizard.md) | Step-by-step: request → enable → disable → gaps → review → apply | Medium-High | Careful or first-time use; makes gaps/research explicit |
| 5 | [Ambient Fit Bar](05-ambient-fit-bar.md) | Always-on one-line suggestion above the editor + quick-action sheet | Medium | Low-friction, repeat use (phase 3) |

## Shared constraints (all options)

These come from the pi extension API (`docs/tui.md`, `docs/extensions.md`) and the existing
`extensions/system-manager.ts`:

- **Approval before writes.** Nothing touches the filesystem or config until the user
  confirms. Cancel is always a no-op.
- **Enable-only by default.** Disable rows are proposed only for currently-active,
  unprotected, clearly-unrelated items and are pre-selected only if safe; there is always
  a "skip disables" path.
- **Protected set.** `system-manager`, `tools`, the fit extension itself, and always-on
  UI/notify infrastructure are never proposed for disabling.
- **Reload is required.** Symlink changes take effect after `/reload`. Only command
  handlers can call `await ctx.reload()`; tool, shortcut, and input handlers must defer the
  reload (e.g. queue `/fit-reload` from `agent_settled`) or ask the user to reload.
- **Terminal floor.** Primary layout at **80×24**, verified at **60×20**. Below a minimum
  size, show `terminal too small: need 60×16`. Use `truncateToWidth`, `visibleWidth`, and
  `wrapTextWithAnsi`; never hard-code line widths except inside fixed overlays.
- **Semantic theme tokens only.** Use `theme.fg(...)` / `theme.style(...)` with tokens
  (`accent`, `success`, `warning`, `error`, `muted`, `dim`, `border`). Never encode state
  in color alone: use glyphs (`[x]`, `[ ]`, `+`, `−`, `◌`) and words.
- **Keyboard-first.** Every action has a key; arrows and `j`/`k` both work; footer key
  hints change with state; `esc` cancels without writing. Mouse is optional sugar.
- **Confirmation friction.** Toggling a checkbox is immediate (no dialog). Applying shows
  a summary confirm. Disabling is opt-in. `esc` / `q` from a review screen cancels.
- **States to design for:** loading/analyzing (cancellable `Loader`), empty (nothing to
  change), partial failure (per-item apply errors listed, never swallowed), stale (catalog
  changed since scan), too-small terminal, and **plain/RPC mode** (`ctx.hasUI === false` →
  print a markdown plan and accept `/fit apply` or a follow-up prompt).
- **After apply:** report counts + failures, save a snapshot entry for `/fit undo`, write
  any approved gap notes to backlog, then reload.

## Shared data model

All five options render the same plan object, so the core can be written once.

```ts
type ItemAction = "enable" | "disable" | "keep";

interface FitItem {
  id: string;                 // "skill:web-browser" | "ext:system-manager"
  kind: "skill" | "extension";
  name: string;               // path/display name, e.g. "web-browser", "3rd-party/..."
  source: string;             // agent-git path or ~/.agents-3rdparty/...
  active: boolean;
  action: ItemAction;
  selected: boolean;          // user-toggleable proposal
  reason: string;             // short "why"
  confidence: "high" | "medium" | "low";
  protected?: boolean;
  detail?: string;            // SKILL.md / extension description
}

interface FitGap {
  id: string;
  requirement: string;        // what is missing, in plain words
  closest?: string;           // closest existing capability, if any
  investigate: boolean;       // user opt-in; default false
}

interface FitPlan {
  request: string;
  items: FitItem[];
  gaps: FitGap[];
  snapshot: string[];         // ids active before apply, for /fit undo
}
```

Backlog item written by the gap flow:

```markdown
---
id: form-validation-helper
kind: skill | extension | both | mcp
status: idea
title: Form validation helper
created: <date>
request: "<original prompt>"
tags: [forms, validation]
---

## Requirement / gap
## Options found (links + verdict)   <- filled later by research
## Recommendation
## Design sketch
## Open questions
```

Storage layout: `agent-git/backlog/<kind>/<slug>.md` + `agent-git/backlog/README.md` index.
`backlog/` is a directory at repo root, so `/system` ignores it (its root category only
lists files). `/system` never sees these items as linkable config.

## Comparison

| Criterion | 1 Checklist Modal | 2 Inline Card | 3 Overlay Inspector | 4 Guided Wizard | 5 Ambient Bar |
|---|---|---|---|---|---|
| Interrupts conversation | Covers editor area | No | Floats above | Covers editor area | No |
| Trigger | `/fit` | agent tool or `/fit` | `/fit` (or shortcut) | `/fit` | every submitted prompt (opt-in) |
| Custom component needed | Yes | No (entry renderer only) | Yes (largest) | Yes | Yes (small widget + sheet) |
| Speed for repeat use | Fast | Medium | Fast | Slowest | Fastest |
| Makes disable review careful | Medium | Low | High | High | Low |
| Gap / research / backlog | Inline gap row | Inline card + entries | Full tabs + request viewer + scroll/zoom detail + in-place research | Dedicated step | Bar badge + quick action |
| Works in RPC / plain mode | Not directly | Naturally | No (TUI-only) | Not directly | No |
| Main risk | Rebuilds `/system` list behaviour | More chatty, easy to ignore | Overlay/peek APIs experimental; many keys; cramped at 60 cols | Too many keystrokes | Noisy; reload from non-command context is awkward |
| Recommended phase | 1 (default) | 1 (backlog/research surface) | 3 (power view) | 2 | 3 (opt-in) |

## Recommendation

**Build Option 1 as the primary `/fit` screen, use Option 2's entry-card renderer for
gap/proposal/backlog messages in the transcript, and borrow Option 3's detail reader,
Request view, and tabs later for browsing the backlog.** Ship Option 4 only if user
testing shows people skip the disable review; ship Option 5 last and off by default.

Why Option 1 first:

- Matches the interaction model of the existing `/system` and `/tools` screens, so it feels
  native and low-risk.
- Puts all three decisions (enable, optional disable, gap) on one screen with one apply
  step — easy to reason about, easy to cancel.
- The screen reuses the shared core (`buildCategories`, `getItems`, `toggleLink` extracted
  from `system-manager.ts`), so the UI is mostly presentation over an existing engine.
- Gap opt-in lives on the same screen; the actual research is deferred to the backlog,
  keeping `/fit` fast and deterministic.

Then add Option 2's `registerEntryRenderer` card for: applied-plan receipts, gap proposals,
and backlog item mentions. Both features share the same data model and backlog writer.

## Research notes

Sources consulted for these designs:

- Local: `@earendil-works/pi-coding-agent/docs/tui.md`,
  `docs/extensions.md` (Custom UI, overlays, `ctx.reload()`, `input` event, entry renderers),
  and the examples `questionnaire.ts`, `overlay-test.ts`, `plan-mode/`, `preset.ts`,
  `reload-runtime.ts`; plus `extensions/system-manager.ts`, `extensions/tools.ts`,
  `extensions/answer.ts` (`complete()` from `@earendil-works/pi-ai`).
- Web (via `brave-search`): `gfargo/tui-design-skill` (layout floor, clutter audit,
  confirmation friction, fzf/lazygit/k9s patterns),
  `code.claude.com/docs/en/interactive-mode` (Claude Code permission/diff prompt and
  interactive mode), and `hyperbliss.tech/blog/terminal-renaissance`
  (overlay/popup vs full-screen patterns).
