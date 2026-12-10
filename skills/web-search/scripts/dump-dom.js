#!/usr/bin/env node
// Debug helper: dump DOM structure hints for the current tab's search results.
// Usage: node dump-dom.js [selector-hint]  (defaults to body outline)
import { connect } from "../../web-browser/scripts/cdp.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

const cdp = await connect(8000);
const pages = await cdp.getPages();

// Prefer our dedicated search tab (same state file search.js uses);
// fall back to a URL filter arg, then the last tab.
let page = null;
try {
  const tabId = JSON.parse(readFileSync(join(__dirname, ".search-tab.json"), "utf8")).targetId;
  page = pages.find((p) => p.targetId === tabId);
} catch {}
const filter = process.argv[2];
if (!page && filter) page = pages.find((p) => (p.url || "").includes(filter));
if (!page) page = pages.at(-1);
const sessionId = await cdp.attachToPage(page.targetId);
console.error("TAB URL:", page.url);

const url = await cdp.evaluate(sessionId, "location.href");
console.error("URL:", url);

const info = await cdp.evaluate(sessionId, `(() => {
  const out = {};
  // Count common result-ish containers
  const probes = ['ul.results-standard', 'ul.results', 'li', 'article', 'h2 a[href^="http"]', 'h3 a[href^="http"]', 'a.title', 'p.s', '.result', '.results', 'main', 'ol'];
  out.counts = {};
  for (const sel of probes) {
    try { out.counts[sel] = document.querySelectorAll(sel).length; } catch (e) { out.counts[sel] = 'err'; }
  }
  // Grab the outerHTML of the first couple of result-like elements
  const headingLinks = [...document.querySelectorAll('h2 a[href^="http"], h3 a[href^="http"]')].slice(0, 3);
  out.samples = headingLinks.map(a => {
    const container = a.closest('li, article, div') || a.parentElement;
    return {
      tag: a.tagName,
      href: a.href,
      text: (a.textContent || '').trim().slice(0, 80),
      containerHTML: container ? container.outerHTML.slice(0, 1200) : null,
    };
  });
  out.title = document.title;
  return out;
})()`);
console.log(JSON.stringify(info, null, 2));
process.exit(0);
