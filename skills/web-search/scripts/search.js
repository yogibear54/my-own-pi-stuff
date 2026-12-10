#!/usr/bin/env node

/**
 * Web Search — generalized engine rotation via a shared Chrome tab.
 *
 * Roster: duckduckgo, brave, mojeek, startpage, ecosia, qwant
 * (swisscows & metager were removed: their SPAs never render results in an
 *  automated browser — empty content shell / no search input regardless
 *  of wait time or navigation method.)
 *
 * Usage:
 *   search.js "query"                    # Rotate across the engine roster
 *   search.js "query" -n 10              # More results per engine
 *   search.js "query" --engine mojeek    # Pin one engine
 *   search.js "query" --engines duckduckgo,mojeek,brave   # Merge + dedupe
 *   search.js "query" --all             # Same query to EVERY engine, merge + dedupe
 *   search.js --list-engines             # Show the roster
 *   search.js "query" --brave            # Shorthand for --engine brave
 *
 * SINGLE-INSTANCE ONLY
 * --------------------
 * This script drives a single shared Chrome tab through the web-browser skill.
 * Concurrent invocations will race for the same tab and produce
 * cross-contaminated results. A file lock enforces single-instance execution:
 * if another search is already in flight, this process exits with a clear
 * error. Run queries sequentially in separate tool calls, or use
 * batch-search.js for scripted sequential batches.
 */

import { connect } from "../../web-browser/scripts/cdp.js";
import { execSync } from "node:child_process";
import {
  openSync,
  closeSync,
  unlinkSync,
  readFileSync,
  writeFileSync,
  writeSync,
  constants,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostname } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEBUG = process.env.DEBUG === "1";
const log = DEBUG ? (...args) => console.error("[debug]", ...args) : () => {};

// ---------------------------------------------------------------------------
// Single-instance lock (file-based, atomic via O_EXCL)
// ---------------------------------------------------------------------------
const LOCK_PATH = join(__dirname, ".search.lock");
let lockFd = null;

function acquireLock() {
  try {
    lockFd = openSync(LOCK_PATH, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    const meta = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      startedAt: new Date().toISOString(),
    });
    writeSync(lockFd, meta + "\n");
  } catch (err) {
    if (err && err.code === "EEXIST") {
      let existing = "";
      try {
        existing = readFileSync(LOCK_PATH, "utf8").trim();
      } catch {}
      console.error("✗ Another search.js invocation is already running.");
      console.error("  This skill drives a single shared Chrome tab — concurrent searches");
      console.error("  cross-contaminate results. Run queries ONE AT A TIME.");
      if (existing) {
        console.error(`  Existing lock holder: ${existing}`);
      }
      console.error("  If you're sure no other search is running, remove:");
      console.error(`    ${LOCK_PATH}`);
      process.exit(2);
    }
    throw err;
  }
}

function releaseLock() {
  try {
    if (lockFd !== null) closeSync(lockFd);
    unlinkSync(LOCK_PATH);
  } catch {
    // best-effort
  }
  lockFd = null;
}

// Acquire lock immediately. All subsequent exits (early returns, throws,
// uncaught exceptions) must release the lock — register cleanup hooks first.
process.on("exit", releaseLock);
process.on("SIGINT", () => { releaseLock(); process.exit(130); });
process.on("SIGTERM", () => { releaseLock(); process.exit(143); });
process.on("uncaughtException", (err) => {
  console.error("✗ Uncaught exception:", err && err.stack ? err.stack : err);
  releaseLock();
  process.exit(1);
});

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
let query = "";
let numResults = 5;
let useBrave = false;
let rotate = true;
let pinnedEngine = null;
let mergeEngines = null;
let useAllEngines = false;
let listEngines = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "-n" && args[i + 1]) {
    numResults = parseInt(args[i + 1], 10);
    i++;
  } else if (args[i] === "--brave") {
    useBrave = true;
  } else if (args[i] === "--engine" && args[i + 1]) {
    pinnedEngine = args[i + 1];
    i++;
  } else if (args[i] === "--engines" && args[i + 1]) {
    mergeEngines = args[i + 1].split(",").map((s) => s.trim()).filter(Boolean);
    i++;
  } else if (args[i] === "--all") {
    useAllEngines = true;
  } else if (args[i] === "--no-rotate") {
    rotate = false;
  } else if (args[i] === "--list-engines") {
    listEngines = true;
  } else if (!args[i].startsWith("-") && !query) {
    query = args[i];
  }
}

// Generalized engine roster — array order defines rotation order.
const ROSTER = ["duckduckgo", "brave", "mojeek", "startpage", "ecosia", "qwant"];

// Browser-driven NICHE engines: addressable via --engine/--engines but
// NEVER rotated or included in --all (they are specialists, not general
// web search). See SKILL.md for when to use each.
// (boardreader was removed: its SPA never renders results in an automated
//  browser — empty content shell regardless of wait time.)
const NICHES = ["grepapp", "millionshort", "base"];
const VALID_ENGINES = [...ROSTER, ...NICHES];

if (listEngines) {
  console.log("Generalized engines (rotation order):");
  for (const e of ROSTER) console.log(`  ${e}`);
  console.log("");
  console.log("Niche engines (--engine / --engines only, never rotated):");
  for (const e of NICHES) console.log(`  ${e}`);
  process.exit(0);
}

if (useBrave) pinnedEngine = "brave"; // legacy flag → pinned engine

if (useAllEngines && (mergeEngines || pinnedEngine)) {
  console.error("✗ --all cannot be combined with --engine or --engines.");
  process.exit(1);
}
if (useAllEngines) mergeEngines = [...ROSTER]; // merge across the whole roster

if (pinnedEngine && mergeEngines) {
  console.error("✗ Use either --engine or --engines, not both.");
  process.exit(1);
}

if (pinnedEngine && !VALID_ENGINES.includes(pinnedEngine)) {
  console.error(`✗ Unknown engine: ${pinnedEngine}`);
  console.error(`  Generalized: ${ROSTER.join(", ")}`);
  console.error(`  Niche:       ${NICHES.join(", ")}`);
  process.exit(1);
}

if (mergeEngines) {
  const bad = mergeEngines.filter((e) => !VALID_ENGINES.includes(e));
  if (bad.length) {
    console.error(`✗ Unknown engine(s): ${bad.join(", ")}`);
    console.error(`  Generalized: ${ROSTER.join(", ")}`);
    console.error(`  Niche:       ${NICHES.join(", ")}`);
    process.exit(1);
  }
}

if (!query) {
  console.log('Usage: search.js "query" [-n <num>] [options]');
  console.log("");
  console.log("WARNING: this skill is SINGLE-INSTANCE for browser searches.");
  console.log("Run queries one at a time. For batched sequential queries, use batch-search.js.");
  console.log("");
  console.log("Options:");
  console.log("  -n <num>            Results per engine (default: 5)");
  console.log("  (default)           Rotate across the roster; each invocation uses the next engine");
  console.log("  --engine <name>     Pin a single engine");
  console.log("  --engines a,b,c     Merge mode: run each listed engine, dedupe by URL");
  console.log("  --all               Merge mode across the ENTIRE roster (same query to every engine)");
  console.log("  --no-rotate         Legacy mode: DuckDuckGo with Brave fallback, no rotation");
  console.log("  --brave             Shorthand for --engine brave");
  console.log("  --list-engines      Print the engine roster");
  console.log("");
  console.log("Engines: " + ROSTER.join(", "));
  console.log("");
  console.log("Examples:");
  console.log('  search.js "node.js tutorials"');
  console.log('  search.js "rust documentation" --engine mojeek -n 10');
  console.log('  search.js "api reference" --engines duckduckgo,mojeek,brave');
  console.log('  search.js "api reference" --all');
  process.exit(1);
}

/**
 * Generic result-extraction fallback shared by the newer engines. Runs
 * after an engine's primary selectors and scans heading anchors scoped to
 * the main content area, skipping the engine's own domain.
 */
function genericFallbackSnippet(skipDomainSource) {
  return `
      // Generic fallback: scan heading anchors in the main content area.
      if (results.length < NUM) {
        const scope = document.querySelector('main') || document.body || document.documentElement;
        if (scope) {
        const skipRe = new RegExp(${JSON.stringify(skipDomainSource)});
        const links = scope.querySelectorAll('h2 a[href^="http"], h3 a[href^="http"]');
        for (const link of links) {
          if (results.length >= NUM) break;
          if (skipRe.test(link.href)) continue;
          if (results.some(r => r.url === link.href)) continue;
          const title = (link.textContent || '').trim();
          if (!title || title.length < 4) continue;
          let snippet = '';
          const container = link.closest('li, article, div');
          if (container) {
            const p = container.querySelector('p, span.snippet, div[class*="description"]');
            if (p) snippet = p.textContent.trim().slice(0, 300);
          }
          results.push({ title, url: link.href, snippet });
        }
        }
      }
`;
}

const SEARCH_ENGINES = {
  duckduckgo: {
    url: `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
    queryParam: "q",
    // The DuckDuckGo result extractor below targets the actual results
    // region (data-testid="results") and grabs each result's h2 anchor plus
    // the snippet within the same article. This is the canonical layout for
    // DDG's modern HTML results and avoids the previous behaviour of
    // returning whatever anchors were left in the DOM from a prior query.
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};

        // Primary: each result is an <article data-testid="result"> with an
        // <h2><a href>...</a></h2> and a snippet node.
        const articles = document.querySelectorAll('article[data-testid="result"]');
        for (const article of articles) {
          if (results.length >= NUM) break;
          const link = article.querySelector('h2 a[href^="http"]');
          if (!link) continue;
          const href = link.href;
          if (href.includes('duckduckgo.com') || href.includes('duck.com')) continue;
          if (results.some(r => r.url === href)) continue;

          const title = link.textContent.trim();

          // DDG renders the snippet in a span with data-testid or in a
          // descendant that is NOT the title's own h2. We probe a few
          // candidate selectors and fall back to the article's plain text.
          let snippet = '';
          const candidates = [
            '[data-result="snippet"]',
            'span[data-testid="snippet"]',
            'div[data-testid="snippet-content"]',
            'div.snippet',
            'span.snippet',
          ];
          for (const sel of candidates) {
            const el = article.querySelector(sel);
            if (el) { snippet = el.textContent.trim(); break; }
          }
          if (!snippet) {
            // Use the first <p> inside the article as a last resort.
            const p = article.querySelector('p');
            if (p) snippet = p.textContent.trim();
          }

          results.push({ title, url: href, snippet });
        }

        // Secondary fallback: if the data-testid layout isn't present (e.g.
        // DDG served an alternate layout), scan h2 anchors scoped to the main
        // results column only.
        if (results.length < NUM) {
          const scope = document.querySelector('[data-testid="results"]')
                      || document.querySelector('ol.react-results--main')
                      || document.body;
          const titleLinks = scope.querySelectorAll('h2 a[href^="http"]');
          for (const link of titleLinks) {
            if (results.length >= NUM) break;
            const href = link.href;
            if (href.includes('duckduckgo.com') || href.includes('duck.com')) continue;
            if (results.some(r => r.url === href)) continue;
            const title = link.textContent.trim();
            if (!title || title.length < 4) continue;
            results.push({ title, url: href, snippet: '' });
          }
        }

        return results;
      }
    `,
  },
  brave: {
    url: `https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`,
    queryParam: "q",
    resultExtract: `
      () => {
        const results = [];
        const seen = new Set();
        const NUM = ${numResults};

        const snippets = document.querySelectorAll('div[class*="snippet"]');
        for (const snippet of snippets) {
          if (results.length >= NUM) break;
          const link = snippet.querySelector('a[href^="http"]');
          if (link && !seen.has(link.href)) {
            seen.add(link.href);
            const title = link.textContent.trim();
            const domainEl = snippet.querySelector('[class*="atribution"], [class*="domain"]');
            const domain = domainEl ? domainEl.textContent.trim() : '';
            const descEl = snippet.querySelector('div[class*="description"], p, span');
            const snippet2 = descEl ? descEl.textContent.trim() : domain;

            if (title && link.href) {
              results.push({ title, url: link.href, snippet: snippet2 });
            }
          }
        }

        if (results.length < NUM) {
          const links = document.querySelectorAll('a[href^="http"]');
          for (const link of links) {
            if (results.length >= NUM) break;
            if (seen.has(link.href)) continue;
            if (link.href.includes('brave.com')) continue;

            const title = link.textContent.trim();
            if (title && title.length > 5 && !title.startsWith('http')) {
              seen.add(link.href);
              results.push({ title, url: link.href, snippet: '' });
            }
          }
        }

        return results;
      }
    `,
  },
  mojeek: {
    url: `https://www.mojeek.com/search?q=${encodeURIComponent(query)}`,
    queryParam: "q",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};
        const skipRe = /mojeek\\.com/i;

        const items = document.querySelectorAll('ul.results-standard li, li.result, div.result');
        for (const item of items) {
          if (results.length >= NUM) break;
          const link = item.querySelector('h2 a[href^="http"], a.title[href^="http"], a[href^="http"]');
          if (!link) continue;
          if (skipRe.test(link.href)) continue;
          if (results.some(r => r.url === link.href)) continue;
          const title = (link.textContent || '').trim();
          if (!title || title.length < 4) continue;
          let snippet = '';
          const s = item.querySelector('p.s, p.snippet, p');
          if (s) snippet = s.textContent.trim();
          results.push({ title, url: link.href, snippet });
        }
        ${genericFallbackSnippet("mojeek\\.com")}
        return results;
      }
    `,
  },
  startpage: {
    url: `https://www.startpage.com/sp/search?query=${encodeURIComponent(query)}`,
    queryParam: "query",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};

        // Current layout: ALL links are redirect hrefs (/clev?...), so the
        // real URL only appears as the display-URL text. Web results are
        // reliably identified by h2.wgl-title (div.result class lists vary).
        const titleEls = document.querySelectorAll('h2.wgl-title');
        for (const h of titleEls) {
          if (results.length >= NUM) break;
          const item = h.closest('div.result') || h.parentElement;
          const urlEl = item ? item.querySelector('a.wgl-display-url span.link-text') : null;
          if (!urlEl) continue;
          const title = (h.textContent || '').trim();
          let url = (urlEl.textContent || '').trim();
          if (!url) continue;
          if (!/^https?:\\/\\//i.test(url)) url = 'https://' + url.replace(/^\\/+/, '');
          try { if (new URL(url).hostname.includes('startpage.com')) continue; } catch { continue; }
          if (results.some(r => r.url === url)) continue;
          let snippet = '';
          const s = item.querySelector('p.description, p[class*="description"]');
          if (s) snippet = s.textContent.trim();
          results.push({ title, url, snippet });
        }
        ${genericFallbackSnippet("startpage\\\\.com")}
        return results;
      }
    `,
  },
  ecosia: {
    url: `https://www.ecosia.org/search?q=${encodeURIComponent(query)}`,
    queryParam: "q",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};
        const skipRe = /ecosia\\.org/i;

        // Current layout: wrapper div[data-test-id="mainline-result-web"]
        // contains the title in [data-test-id="result-title"] (an h2) and
        // real hrefs on a[data-test-id="result-link"]. Do NOT fall back to
        // a[href^="http"] here: the item's first http anchor is a feedback
        // "Learn more" link (support.ecosia.org), which both poisons the
        // title and gets skipped by skipRe.
        const items = document.querySelectorAll('div[data-test-id="mainline-result-web"]');
        for (const item of items) {
          if (results.length >= NUM) break;
          const titleEl = item.querySelector('[data-test-id="result-title"]');
          const link = item.querySelector('a[data-test-id="result-link"]');
          if (!titleEl || !link) continue;
          if (skipRe.test(link.href)) continue;
          if (results.some(r => r.url === link.href)) continue;
          const title = (titleEl.textContent || '').trim();
          if (!title || title.length < 4) continue;
          let snippet = '';
          const s = item.querySelector('[data-test-id="result-description"], [data-test-id="web-result-description"], p[class*="description"], p');
          if (s) snippet = s.textContent.trim();
          results.push({ title, url: link.href, snippet });
        }
        ${genericFallbackSnippet("ecosia\\.org")}
        return results;
      }
    `,
  },
  qwant: {
    url: `https://www.qwant.com/?q=${encodeURIComponent(query)}&t=web`,
    queryParam: "q",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};
        const skipRe = /qwant\\.com/i;

        const items = document.querySelectorAll('div[data-testid="webResult"], div.qw-result, div.result');
        for (const item of items) {
          if (results.length >= NUM) break;
          const link = item.querySelector('h2 a[href^="http"], a[href^="http"]');
          if (!link) continue;
          if (skipRe.test(link.href)) continue;
          if (results.some(r => r.url === link.href)) continue;
          const title = (link.textContent || '').trim();
          if (!title || title.length < 4) continue;
          let snippet = '';
          const s = item.querySelector('div[data-testid="resultDescription"], p[class*="description"], p');
          if (s) snippet = s.textContent.trim();
          results.push({ title, url: link.href, snippet });
        }
        ${genericFallbackSnippet("qwant\\.com")}
        return results;
      }
    `,
  },

  // ---- Niche engines (not in ROSTER; see NICHES above) ----

  // grep.app — regex/plain code search across ~1M public GitHub repos.
  // Each hit links a file (a[href*="/blob/"]) inside a container that has
  // the repo link and a table of matched code lines.
  grepapp: {
    url: `https://grep.app/search?q=${encodeURIComponent(query)}`,
    queryParam: "q",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};
        const seen = new Set();

        const fileLinks = [...document.querySelectorAll('a[href*="/blob/"]')];
        for (const fileA of fileLinks) {
          if (results.length >= NUM) break;
          if (seen.has(fileA.href)) continue;
          seen.add(fileA.href);

          // Walk up from the file link to the hit container that holds
          // the repo link and the code table.
          let hit = fileA;
          for (let i = 0; i < 6 && hit && !hit.querySelector('table'); i++) {
            hit = hit.parentElement;
          }
          if (!hit || hit === document.body) continue;

          const repoA = hit.querySelector('a[href^="https://github.com/"]:not([href*="/blob/"])');
          const row = hit.querySelector('table tr');
          const code = row ? (row.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 220) : '';
          const title = [repoA ? repoA.textContent.trim() : '', fileA.textContent.trim()]
            .filter(Boolean).join(' — ') || fileA.href;
          results.push({ title, url: fileA.href, snippet: code });
        }
        return results;
      }
    `,
  },

  // Million Short — web search that can exclude the top-N most popular
  // sites, surfacing small/hidden pages. Anonymous users get ~10 free
  // searches per session; after that it returns 0 results (a sign-in
  // prompt), which triggers the usual fallback.
  millionshort: {
    url: `https://millionshort.com/search?q=${encodeURIComponent(query)}`,
    queryParam: "q",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};
        const skipRe = /millionshort\\.com/i;

        const items = document.querySelectorAll('article.card');
        for (const item of items) {
          if (results.length >= NUM) break;
          const link = item.querySelector('h3 a[href^="http"]');
          if (!link) continue;
          if (skipRe.test(link.href)) continue;
          if (results.some(r => r.url === link.href)) continue;
          const title = (link.textContent || '').trim();
          if (!title || title.length < 4) continue;
          let snippet = '';
          const s = item.querySelector('p.card-snip, p');
          if (s) snippet = s.textContent.trim();
          results.push({ title, url: link.href, snippet });
        }
        ${genericFallbackSnippet("millionshort\\.com")}
        return results;
      }
    `,
  },

  // BASE (Bielefeld Academic Search Engine) — 400M+ open-access academic
  // documents from 11,000+ repositories. Server-rendered results.
  base: {
    url: `https://www.base-search.net/Search/Results?lookfor=${encodeURIComponent(query)}&type=all`,
    queryParam: "lookfor",
    resultExtract: `
      () => {
        const results = [];
        const NUM = ${numResults};
        const skipRe = /base-search\\.net/i;

        const items = document.querySelectorAll('li.result');
        for (const item of items) {
          if (results.length >= NUM) break;
          const link = item.querySelector('h2 a.title[href^="http"], h2 a[href^="http"]');
          if (!link) continue;
          if (skipRe.test(link.href)) continue;
          if (results.some(r => r.url === link.href)) continue;
          // BASE numbers its results ("1. Title") — strip the prefix.
          const title = (link.textContent || '').replace(/^\\s*\\d+\\.\\s*/, '').trim();
          if (!title || title.length < 4) continue;
          let snippet = '';
          const body = item.querySelector('.record-body');
          if (body) snippet = (body.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 260);
          results.push({ title, url: link.href, snippet });
        }
        ${genericFallbackSnippet("base-search\\.net")}
        return results;
      }
    `,
  },
};

// Global timeout — scales with how many engines one invocation may attempt
// (rotation fallbacks and merge mode each require a full navigation).
const worstCaseEngines = useBrave || pinnedEngine
  ? 1
  : mergeEngines
    ? mergeEngines.length
    : rotate
      ? ROSTER.length
      : 2;
const globalTimeout = setTimeout(() => {
  console.error("✗ Global timeout exceeded");
  process.exit(1);
}, 90000 + (worstCaseEngines - 1) * 45000);

async function waitFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Try to auto-start Chrome via start.js if the debug port isn't responding.
 */
async function ensureChromeRunning() {
  try {
    const resp = await fetch("http://localhost:9222/json/version", { signal: AbortSignal.timeout(2000) });
    if (resp.ok) return; // already running
  } catch {}

  log("Chrome not running, auto-starting...");
  // __dirname = ~/.pi/agent/skills/web-search/scripts/
  // need     = ~/.pi/agent/skills/web-browser/scripts/start.js
  const startScript = join(__dirname, "..", "..", "web-browser", "scripts", "start.js");

  try {
    execSync(`node "${startScript}"`, {
      timeout: 30000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    // start.js may have printed its own error. Fall through — we'll try to connect
    // and if that fails too, we'll give a combined error below.
    log("Auto-start output:", e.stdout?.toString(), e.stderr?.toString());
  }
}

// Ensure a tab exists, creating one if needed.
// We maintain a DEDICATED search tab (recorded by targetId in
// .search-tab.json) instead of grabbing pages.at(-1): on a browser the
// user is actively using, the last tab could be any arbitrary page, and
// navigating it to a search engine would hijack the user's tab.
const TAB_STATE_PATH = join(__dirname, ".search-tab.json");

async function ensureTab(cdp, initialUrl = null) {
  const pages = await cdp.getPages();

  let tabId = null;
  try {
    tabId = JSON.parse(readFileSync(TAB_STATE_PATH, "utf8")).targetId;
  } catch {}

  let page = tabId ? pages.find((p) => p.targetId === tabId) : null;
  if (page) {
    log(`Reusing dedicated search tab ${String(tabId).slice(0, 8)}`);
    return page;
  }

  log("Creating a dedicated search tab...");
  const { targetId } = await cdp.send("Target.createTarget", {
    url: initialUrl || "about:blank",
  });
  await waitFor(1500);
  const newPages = await cdp.getPages();
  page = newPages.find(p => p.targetId === targetId) || newPages.at(-1);
  if (page) {
    try {
      writeFileSync(
        TAB_STATE_PATH,
        JSON.stringify({ targetId: page.targetId, updatedAt: new Date().toISOString() }) + "\n"
      );
    } catch {
      // best-effort
    }
  }
  return page;
}

/**
 * Wait for the page to reach network-idle after navigation. Subscribes to
 * Page.loadEventFired + Network.responseReceived via the CDP emitter and
 * resolves when no network activity has occurred for `quietMs` and the load
 * event has fired (or the overall deadline elapses).
 *
 * Returns true if the page reached idle within the deadline, false on
 * timeout. Either way, the caller proceeds — false just means the extractor
 * will run on a possibly-partial DOM, which the caller should handle.
 */
function waitForNetworkIdle(cdp, sessionId, { timeoutMs = 15000, quietMs = 1200 } = {}) {
  return new Promise((resolve) => {
    let loadFired = false;
    let lastActivity = Date.now();
    const start = Date.now();
    let settled = false;

    const onLoad = () => { loadFired = true; lastActivity = Date.now(); };
    const onResponse = () => { lastActivity = Date.now(); };
    const onRequest = () => { lastActivity = Date.now(); };

    cdp.on("Page.loadEventFired", onLoad);
    cdp.on("Network.responseReceived", onResponse);
    cdp.on("Network.requestWillBeSent", onRequest);

    const cleanup = () => {
      if (settled) return;
      settled = true;
      cdp.off("Page.loadEventFired", onLoad);
      cdp.off("Network.responseReceived", onResponse);
      cdp.off("Network.requestWillBeSent", onRequest);
    };

    const tick = () => {
      if (settled) return;
      const now = Date.now();
      const quiet = now - lastActivity;
      if (loadFired && quiet >= quietMs) {
        cleanup();
        resolve(true);
        return;
      }
      if (now - start >= timeoutMs) {
        cleanup();
        resolve(false);
        return;
      }
      setTimeout(tick, 200);
    };

    setTimeout(tick, 200);
  });
}

// ---------------------------------------------------------------------------
// Engine rotation & merge helpers
// ---------------------------------------------------------------------------
const ROTATION_STATE_PATH = join(__dirname, ".rotation-state.json");

function readRotationState() {
  try {
    return JSON.parse(readFileSync(ROTATION_STATE_PATH, "utf8"));
  } catch {
    return {};
  }
}

function writeRotationState(engine) {
  try {
    writeFileSync(
      ROTATION_STATE_PATH,
      JSON.stringify({ lastEngine: engine, updatedAt: new Date().toISOString() }) + "\n"
    );
  } catch {
    // best-effort
  }
}

/**
 * Decide which engines to try and in what order.
 *  - pinned (--engine / --brave): only that engine
 *  - merge (--engines): every listed engine, deduped later
 *  - legacy (--no-rotate): duckduckgo then brave (old fallback chain)
 *  - rotate (default): start after the last successful engine, wrap around
 */
function buildSequence() {
  if (pinnedEngine) return { mode: "pinned", sequence: [pinnedEngine] };
  if (mergeEngines) return { mode: "merge", sequence: mergeEngines };
  if (!rotate) return { mode: "legacy", sequence: ["duckduckgo", "brave"] };

  const state = readRotationState();
  const lastIdx = ROSTER.includes(state.lastEngine) ? ROSTER.indexOf(state.lastEngine) : -1;
  const start = (lastIdx + 1) % ROSTER.length;
  const sequence = [];
  for (let i = 0; i < ROSTER.length; i++) {
    sequence.push(ROSTER[(start + i) % ROSTER.length]);
  }
  return { mode: "rotate", sequence };
}

function normalizeUrl(u) {
  try {
    const x = new URL(u);
    x.hash = "";
    for (const p of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref"]) {
      x.searchParams.delete(p);
    }
    return x.origin + x.pathname + x.search;
  } catch {
    return u;
  }
}

/** Merge per-engine result lists, dedupe by normalized URL. */
function mergeResults(perEngine) {
  const seen = new Set();
  const merged = [];
  for (const { engine, results } of perEngine) {
    for (const r of results) {
      const key = normalizeUrl(r.url);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...r, engine });
    }
  }
  return merged;
}

async function search(engine, cdp, sessionId, query) {
  const config = SEARCH_ENGINES[engine];
  log(`Using ${engine} search...`);

  const searchUrl = config.url;
  if (!searchUrl) {
    throw new Error(`Unknown engine: ${engine}`);
  }

  // Ensure the page and network domains are enabled so we can observe
  // load + network events for an accurate network-idle wait. enable() is
  // idempotent per CDP session.
  try {
    await cdp.send("Page.enable", {}, sessionId, 5000);
    await cdp.send("Network.enable", {}, sessionId, 5000);
  } catch (e) {
    log("Page/Network.enable failed (non-fatal):", e.message);
  }

  log(`Navigating to ${searchUrl}...`);
  await cdp.navigate(sessionId, searchUrl);

  // Wait for network-idle instead of a fixed sleep.
  const idle = await waitForNetworkIdle(cdp, sessionId, { timeoutMs: 15000, quietMs: 1200 });
  log(`Network idle reached: ${idle}`);

  // Dismiss cookie dialogs
  log("Dismissing cookie dialogs...");
  try {
    await cdp.evaluate(sessionId, `
      (async () => {
        const buttons = document.querySelectorAll('button, [role="button"], input[type="submit"]');
        const acceptPatterns = ['accept', 'agree', 'allow', 'got it', 'continue', 'i agree'];
        for (const btn of buttons) {
          const text = (btn.textContent || btn.value || '').toLowerCase();
          if (acceptPatterns.some(p => text.includes(p))) {
            try { btn.click(); await new Promise(r => setTimeout(r, 500)); } catch {}
          }
        }
      })();
    `, 5000);
  } catch (e) {
    log("Cookie dismissal failed (non-fatal):", e.message);
  }
  // Brief settle after cookie dismissal in case it triggers UI changes.
  await waitFor(500);

  // Sanity check: confirm the current page is the search results page for
  // THIS query. If it's still showing a stale query (can happen if a prior
  // search left the tab on its results page and the new navigation was
  // blocked by a JS-driven SPA router), bail out so the caller can retry
  // the other engine.
  try {
    const current = await cdp.evaluate(sessionId, `(() => {
      const u = new URL(location.href);
      const q = u.searchParams.get(${JSON.stringify(config.queryParam)});
      return { href: location.href, queryParam: q, title: document.title };
    })()`, 5000);
    log(`Post-nav URL: ${current && current.href} | q="${current && current.queryParam}"`);
    if (current && current.queryParam && current.queryParam !== query) {
      throw new Error(`Navigation did not load the new query (page shows q="${current.queryParam}", expected q="${query}"). This indicates a stale tab.`);
    }
  } catch (e) {
    // If it's our own sanity-check error, rethrow so the engine fails over.
    if (/Navigation did not load/.test(e.message)) throw e;
    log("URL sanity check failed (non-fatal):", e.message);
  }

  // Extract results. SPA engines (Ecosia, Qwant, Swisscows) render results
  // client-side and may still show a loading skeleton when network-idle
  // fires, so poll the extractor until results appear or the deadline
  // passes. No re-navigation is needed — the results render in place.
  log("Extracting results...");
  let results = [];
  const extractDeadline = Date.now() + 12000;
  while (true) {
    results = await cdp.evaluate(sessionId, `(${config.resultExtract})()`);
    if (Array.isArray(results) && results.length > 0) break;
    if (Date.now() > extractDeadline) break;
    await waitFor(600);
  }
  return results;
}

async function main() {
  // Auto-start Chrome if needed
  await ensureChromeRunning();

  log("connecting...");
  let cdp;
  try {
    cdp = await connect(8000);
  } catch (e) {
    console.error("✗ Failed to connect to Chrome:", e.message);
    console.error("");
    console.error("  Auto-start failed. Try manually:");
    console.error("    cd ~/.pi/agent/skills/web-browser && ./scripts/start.js");
    console.error("    cd ~/.pi/agent/skills/web-browser && ./scripts/start.js --headless  # no GUI");
    process.exit(1);
  }

  log("ensuring tab exists...");
  const page = await ensureTab(cdp);

  if (!page) {
    console.error("✗ Could not create or find a tab");
    process.exit(1);
  }

  log("attaching to page...");
  const sessionId = await cdp.attachToPage(page.targetId);

  const plan = buildSequence();
  let results = [];
  let successfulEngine = null;
  let lastError = null;

  if (plan.mode === "merge") {
    // Merge mode: run EVERY engine in the list; failures are non-fatal.
    if (plan.sequence.length > 2) {
      console.error(`ℹ Merging ${plan.sequence.length} engines — this can take a couple of minutes...`);
    }
    const perEngine = [];
    for (const engine of plan.sequence) {
      try {
        const r = await search(engine, cdp, sessionId, query);
        if (r && r.length > 0) {
          log(`Got ${r.length} results from ${engine}`);
          perEngine.push({ engine, results: r });
        } else {
          console.error(`⚠ ${engine}: no results`);
        }
      } catch (e) {
        log(`${engine} search failed:`, e.message);
        lastError = e;
        console.error(`⚠ ${engine} failed: ${e.message}`);
      }
    }
    if (perEngine.length > 0) results = mergeResults(perEngine);
    if (perEngine.length > 0) successfulEngine = perEngine[0].engine;
  } else {
    for (const engine of plan.sequence) {
      try {
        results = await search(engine, cdp, sessionId, query);
        if (results && results.length > 0) {
          log(`Got ${results.length} results from ${engine}`);
          results = results.map((r) => ({ ...r, engine }));
          successfulEngine = engine;
          break;
        }
        log(`${engine} returned 0 results`);
      } catch (e) {
        log(`${engine} search failed:`, e.message);
        lastError = e;
        const next = plan.sequence[plan.sequence.indexOf(engine) + 1];
        if (next) console.error(`⚠ ${engine} failed, falling back to ${next}...`);
      }
    }
    // Rotate: remember the engine that succeeded so the next invocation
    // starts with the following engine in the roster.
    if (plan.mode === "rotate" && successfulEngine) {
      writeRotationState(successfulEngine);
    }
  }

  cdp.close();

  if (!results || results.length === 0) {
    if (lastError) {
      console.error("✗ Search failed:", lastError.message);
    } else {
      console.error(`✗ No results found (tried: ${plan.sequence.join(", ")})`);
    }
    process.exit(1);
  }

  // Output results
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (i > 0) console.log("");
    console.log(`--- Result ${i + 1} ---`);
    if (r.engine) console.log(`Engine: ${r.engine}`);
    console.log(`Title: ${r.title}`);
    console.log(`URL: ${r.url}`);
    if (r.snippet) console.log(`Snippet: ${r.snippet}`);
  }
}

// Acquire the single-instance lock right before doing real work. We do it
// here (not at the top of the module) so that the file lock is only held
// while a Chrome interaction is happening, not while the script is just
// being parsed. Module-parse-time errors will therefore not leave a stale
// lock behind.
acquireLock();

try {
  await main();
} catch (e) {
  console.error("✗", e.message);
  process.exit(1);
} finally {
  clearTimeout(globalTimeout);
  releaseLock();
  setTimeout(() => process.exit(0), 100);
}
