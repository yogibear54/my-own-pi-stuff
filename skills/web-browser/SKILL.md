---
name: web-browser
description: "Allows to interact with web pages by performing actions such as clicking buttons, filling out forms, and navigating links. It works by remote controlling Google Chrome or Chromium browsers using the Chrome DevTools Protocol (CDP). When Claude needs to browse the web, it can use this skill to do so."
license: Stolen from Mario
---

# Web Browser Skill

Minimal CDP tools for collaborative site exploration.

## Start Chrome

```bash
./scripts/start.js              # Fresh profile
./scripts/start.js --profile    # Copy your profile (cookies, logins)
```

Headless mode is disabled — Chrome always launches with a visible window so bot challenges (CAPTCHAs) can be solved manually. Passing `--headless` is an error.

Start Chrome on `:9222` with remote debugging. Requires `google-chrome` installed on Linux.

If Chrome was already started by a previous run but has become a zombie (port taken but not responding), `start.js` will automatically kill the stale process and restart. If it fails to start, it prints the Chrome stderr log and suggests fixes.

## Navigate

```bash
./scripts/nav.js https://example.com
./scripts/nav.js https://example.com --new
```

Navigate current tab or open new tab.

## Evaluate JavaScript

```bash
./scripts/eval.js 'document.title'
./scripts/eval.js 'document.querySelectorAll("a").length'
./scripts/eval.js 'JSON.stringify(Array.from(document.querySelectorAll("a")).map(a => ({ text: a.textContent.trim(), href: a.href })).filter(link => !link.href.startsWith("https://")))'
```

Execute JavaScript in the last open tab (async context). Be careful with string escaping, best to use single quotes.

When more than one tab is open, target the tab whose URL contains a substring. If nothing matches, the script lists the open tabs.

```bash
./scripts/eval-tab.js example.com 'document.title'
./scripts/eval-tab.js '/checkout' 'document.querySelector("h1").textContent'
```

## Screenshot

```bash
./scripts/screenshot.js
./scripts/screenshot.js --mobile
```

Screenshot current viewport, returns temp file path. `--mobile` emulates a
390x844 (iPhone-sized) viewport with deviceScaleFactor 2.

To screenshot a specific tab instead of the last one, match its URL:

```bash
./scripts/shot-til.js example.com
./scripts/shot-til.js example.com --mobile
./scripts/shot-til.js example.com --out /tmp/page.png --wait 1500
```

`--out` writes to an explicit path, `--wait N` sets the settle delay in ms
(default 800).

## Pick Elements

```bash
./scripts/pick.js "Click the submit button"
```

Interactive element picker. Click to select, Ctrl+Click for multi-select, Enter to finish.

## Click at a Point

```bash
./scripts/click-at.js example.com 120 340
```

Left-click viewport coordinates in the tab whose URL contains the substring. Use after `eval-tab.js` has measured the element's position.

## Dismiss Cookie Dialogs

```bash
./scripts/dismiss-cookies.js          # Accept cookies
./scripts/dismiss-cookies.js --reject # Reject cookies (where possible)
```

Automatically dismisses EU cookie consent dialogs.

Run after navigating to a page:
```bash
./scripts/nav.js https://example.com && ./scripts/dismiss-cookies.js
```

## Background Logging (Console + Errors + Network)

Automatically started by `start.js` and writes JSONL logs to:

```
~/.cache/agent-web/logs/YYYY-MM-DD/<targetId>.jsonl
```

Manually start:
```bash
./scripts/watch.js
```

Tail latest log:
```bash
./scripts/logs-tail.js           # dump current log and exit
./scripts/logs-tail.js --follow  # keep following
```

Summarize network responses:
```bash
./scripts/net-summary.js
```
