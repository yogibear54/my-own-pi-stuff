# Capability Fit (`/fit`)

Analyse a request, review which skills and extensions to enable (and optionally
disable), flag capability gaps, and manage a backlog of future builds.

Design docs: `designs/tui/fit-feature/` (Option 3 — Overlay Inspector).

## Activate

1. Run `/system`, enable **Extensions → capability-fit**, close.
2. Run `/reload`.
3. Run `/fit <request>` (or send a prompt first and run `/fit`).

The extension is a directory (`extensions/capability-fit/index.ts`), which pi
discovers as a directory extension and `/system` enables as a single item.

## Commands

| Command | What it does |
|---|---|
| `/fit [request]` | Build a plan (uses the last user message when no arg) and open the Fit Inspector |
| `/fit --quick ...` | Skip the model; use the deterministic keyword matcher (no fallback warning) |
| `/fit --review-active ...` | Also review currently active capabilities and recommend which to turn off (alias `--prune`) |
| `/fit undo` | Restore active symlinks to the snapshot taken before the last apply |
| `/fit backlog` | Print the backlog index |
| `/fit apply` | Non-TUI flow: apply the pending plan |
| `/fit cancel` | Non-TUI flow: discard the pending plan |
| `/fit help` | Command + key reference |

## Inspector keys

| Key | Scope | Action |
|---|---|---|
| `space` | Plan list / gap row | Toggle enable/disable selection or gap backlog mark |
| `i` | Plan gap row / Gaps tab | Toggle backlog mark / start or cancel research |
| `r` | Plan gap row | Start research for the focused gap (switches to the Gaps tab) |
| `r` | Gaps tab | Re-run research for the focused gap |
| `a` | Plan tab | Arm apply; press `a` again to confirm |
| `d` | Plan tab | Toggle all disable recommendations on/off |
| `↑↓` / `j k` | List | Move cursor |
| `→` / `l` / `enter` | List | Focus the detail pane (or open full detail in narrow mode) |
| `↑↓` / `j k` | Detail | Scroll one line |
| `space` / `b` | Detail | Page down / up |
| `g` / `G` | Detail / Request view | Top / bottom |
| `←` / `h` / `esc` | Detail | Back to list (or back to split from Detail-only layout) |
| `z` | Anywhere | Cycle layout: Split → Wide split → Detail only → Split |
| `v` | Anywhere | Toggle the full Request view (wrapped, scrollable, metadata) |
| `p` | Anywhere | Peek behind the overlay for 6s (view-only, auto-returns; typing during peek goes to the editor) |
| `1` `2` `3` / `tab` | Anywhere | Plan / Gaps / Backlog tabs |
| `s` | Backlog | Cycle status (`idea → researching → ready → building → rejected → shipped`) |
| `m` | Backlog | Promote to an inactive draft under `agent-git/building/` |
| `?` | Anywhere | Help overlay |

`esc` follows a back-ladder: peek → request view → armed apply → detail focus →
running research → close. Cancel never writes configuration; research/backlog
notes already saved remain.

## Behaviour notes

- **LLM-first planning.** The request plus the **full catalog** (all skills and
  extensions: id, kind, name, description, tags, active/protected state) is sent
  to the current session model, which returns the plan: `enable`, optional
  `disable`/`keep`, and requirement-level `gaps`. The footer shows `LLM plan`
  when the model produced the plan. Model calls go through
  `ctx.modelRegistry.complete(..., { sessionId })` so provider request
  transforms (e.g. `x-opencode-session` for opencode-go) are applied.
- **Keyword fallback.** If no model is configured or the model call fails, the
  deterministic matcher runs instead (tags/names/descriptions/phrase scoring)
  and the footer shows `keyword fallback` with the reason (including a snippet
  of unparseable model output). Model output is parsed tolerantly: prose around
  JSON, fenced blocks, trailing commas, smart quotes, truncated output, wrapper
  keys and common key aliases (`enabled`, `plan`, arrays of `{id, reason}`).
  `/fit --quick` forces the keyword path without a warning.
- **Requirement-level gap analysis.** The model breaks the request into concrete
  requirements and reports any that no installed capability covers. In the
  keyword fallback, each clause of the request is scored independently and
  uncovered clauses become gaps.
- **Enable-only default.** The model is told to enable only what is needed and
  to prefer an empty disable list; disable proposals only appear when it
  suggests an active, unprotected, unrelated item. Protected items
  (`system-manager`, `tools`, `capability-fit`, `notify`) are never proposed for
  disabling and `applyPlan` re-validates that rule.
- **Optional active review (`--review-active` / `--prune`).** Asks the model to
  review every currently active unprotected capability and recommend ones to
  turn off for this task (relevant active ones go to `keep`). In keyword
  fallback, active unprotected items with zero relevance are proposed for
  disabling (up to 8, confidence low). Recommendations start **unticked** in
  review-active mode — tick individually with `space` or toggle all with `d` —
  then apply as usual.
- **Apply is validated at apply time.** Targets are re-scanned; missing items,
  protected disables and real-file collisions are reported as failures in the
  receipt, not swallowed. A snapshot of active ids is stored in the session as a
  `fit-snapshot` entry so `/fit undo` can restore it.
- **Gaps → backlog.** Ticked gaps create stubs under
  `agent-git/backlog/<kind>/<slug>.md` and regenerate `backlog/README.md`.
  Research writes the proposal with `status: ready` atomically; cancellation
  writes nothing. If model synthesis fails, research still saves a
  search-results draft (`status: idea`) with a visible warning instead of
  failing outright; if web search fails, the proposal notes the search errors.
- **Layouts.** 80×24 and 60×20 are supported; below 60×16 the overlay refuses to
  open. Below 72 columns the split collapses to a single pane.
- **Reload.** Applying changes calls `ctx.reload()` from the command handler.
  In non-TUI modes it prints a markdown plan and asks for `/fit apply` /
  `/fit cancel`; after applying it asks for `/reload` or a restart.
- **Error log.** Model/research failures are appended to
  `~/.pi/agent/capability-fit.log` (best effort) with scope, timestamp, and the
  error/snippet. The footer/toast still shows the summary.
- **Peek** hides the overlay through the overlay handle for 6 seconds, then
  restores and refocuses it. A hidden overlay does **not** receive input in the
  real TUI (keystrokes go to the editor), so peek is view-only and timed; `v`
  (Request view) is the way to read long requests without hiding the overlay.
- **Dynamic bounds.** `z` changes the bounds returned by `overlayOptions()`. If
  the host stops re-evaluating overlay options, the layout still cycles
  internally; only the overlay's outer size would stay fixed.

## Files

| Path | Purpose |
|---|---|
| `utils/capability/core.ts` | Shared symlink discovery/toggle engine (also used by `/system`) |
| `utils/capability/catalog.ts` | Skill/extension catalog scanner |
| `utils/capability/catalog.json` | Curated extension descriptions/tags/protected flags |
| `utils/capability/planner.ts` | Deterministic matcher, classifier merge, `FitPlan`, validation |
| `utils/capability/backlog.ts` | Backlog store, index, status cycling, promote scaffold |
| `utils/capability/research.ts` | Web + model research → backlog proposal |
| `extensions/capability-fit/index.ts` | Commands, model/search wiring, apply/undo, receipt renderer |
| `extensions/capability-fit/ui/fit-inspector.ts` | Overlay inspector component |
| `extensions/capability-fit/ui/detail-pane.ts` | Scroll math/windowing helpers |

`backlog/` and `building/` are directories at the repo root, so `/system` does
not list them as linkable config.

## Tests

```bash
# Unit tests: core/catalog, planner, backlog, research, scroll math
node --test --experimental-strip-types utils/capability/tests/*.test.ts

# Render smoke test (loads the UI via pi's bundled jiti, mock TUI/theme)
node extensions/capability-fit/tests/render-smoke.mjs
```

Typecheck (uses the installed pi release for types):

```bash
# from ~/.pi/agent-git, with a tsconfig mapping @earendil-works/* to the pi install
./node_modules/.bin/tsc -p <tsconfig>
```
