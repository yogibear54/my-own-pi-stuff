# Pi Durable — Field Guide

A self-contained tutorial website about **Pi Durable**, the durable conversation, task, and document runtime in the [pi](https://github.com/earendil-works/pi) monorepo.

Built with plain HTML, CSS, and JavaScript. No React, Vue, build step, or server-side code. The only vendored dependency is [highlight.js](https://highlightjs.org/) for syntax highlighting; everything else is hand-written.

## Run it

From this directory:

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

You can also open `index.html` directly in a browser. A local server is recommended so relative links and browser storage behave consistently.

There is no install and no build.

## What is inside

| Path | Purpose |
|---|---|
| `index.html` | Landing page, learning path, and the core idea |
| `chapters/01`–`15` | The tutorial, from the durability gap to a capstone |
| `reference.html` | API map, status tables, glossary, footguns |
| `assets/css/site.css` | The full design system and responsive layout |
| `assets/js/site.js` | Shell, navigation, search, theme, progress, quizzes |
| `assets/js/demos.js` | The interactive labs |
| `assets/js/vendor/highlight.min.js` | Vendored syntax highlighter |
| `research/` | Source-verified research notes used to write the tutorial (not part of the site UI) |

## Chapters

1. The durability gap
2. The mental model
3. Quick start
4. Transcripts & commits
5. Documents
6. Durable tasks
7. Recovery & scheduling
8. Submissions & the inbox
9. Extensions, tools & hooks
10. Code mode
11. Prompt, agent & compaction
12. Subagents & child tasks
13. Hosting & wakeups
14. Production operations
15. Capstone: a durable ops copilot

## Interactive labs

- **Context deriver** — reset, compaction, edits, and forks against stored history
- **Document time travel** — `snapshotAsOf`, history modes, and fork rules
- **Crash lab** — the effect sandwich with an injectable crash point
- **Abort cascade explorer** — ownership, background boundaries, and abort order
- **Inbox simulator** — follow-ups, steers, display-only writes, and rejection
- **Code-mode journal replay** — crash and replay without re-running finished calls
- **Compaction threshold calculator** — reserve, keep-recent, background, and blocking thresholds
- **Wake/alarm simulator** — arm, hibernate, evict, fire the alarm, resume

## Site features

- Dark and light themes, persisted in `localStorage`
- Chapter completion tracking with a progress ring
- Per-chapter quizzes with explanations; a perfect score marks the chapter complete
- Global search (`/` or `Ctrl/Cmd+K`)
- Auto-generated "on this page" table of contents and scroll spy
- Copy buttons on every code block
- Tabs for alternative snippets
- Responsive off-canvas navigation on mobile
- Print styles
- Reduced-motion support

## Source and version

The tutorial is written against the local `packages/durable` source at commit `73f8de80b` (the 1.3-era tree, including unreleased sleeping-task, telemetry, and crash-loop work).

Pi Durable is **experimental** and its API changes between releases. The quick start and core chapters work on published `1.3.0`; the durable sleeps, `wake()`/`onWake`, crash-loop guard, telemetry, and required `checkpointWhen` are from the current source tree and may be unreleased relative to `1.3.0`. The tutorial calls this out where it matters. The authoritative sources are:

- [`packages/durable/README.md`](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md)
- [`packages/durable/docs/spec.md`](https://github.com/earendil-works/pi/blob/main/packages/durable/docs/spec.md)
- [`packages/durable/CHANGELOG.md`](https://github.com/earendil-works/pi/blob/main/packages/durable/CHANGELOG.md)

If you update the tutorial for a newer release, check the changelog first; the code samples intentionally show the current public surface, not a compatibility layer.
