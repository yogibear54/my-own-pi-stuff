#!/usr/bin/env node

/**
 * Niche search via zero-key public APIs (no browser, no file lock).
 *
 * Complements search.js (browser-driven generalized engines) with
 * topic-specialized sources. Every source below works without an API key:
 *
 *   semantic-scholar   Academic papers, AI-relevance (200M+ papers)
 *   arxiv              Scientific preprints (physics, CS, math, ...)
 *   crossref           DOI-registered papers, books, datasets
 *   pubmed             Biomedical/life-sciences literature (NIH)
 *   marginalia         Small, non-commercial, text-heavy websites
 *   openverse          CC-licensed & public-domain images
 *   openverse-audio    CC-licensed & public-domain audio
 *
 * Usage:
 *   niche-search.js <source> "query" [-n <num>]
 *   niche-search.js --list
 *
 * Because these are plain HTTP APIs there is NO single-instance lock and
 * NO shared Chrome tab: this script is safe to run alongside (even in
 * parallel with) one browser-driven search.js invocation.
 *
 * Rate limits (anonymous): openverse 20 req/min & 200/day; marginalia
 * returns HTTP 503 when its shared public quota is momentarily exhausted;
 * the academic APIs are generous but please keep -n sensible.
 */

const UA = "web-search-skill/1.0 (personal research agent; zero-key niche search)";

const SOURCES = {
  "semantic-scholar": {
    description: "Academic papers, AI-ranked relevance (200M+ papers)",
    search: async (query, num) => {
      const fields = "title,abstract,year,venue,authors,url,externalIds";
      const url =
        `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}` +
        `&limit=${num}&fields=${fields}`;
      const json = await fetchJSON(url);
      return (json.data || []).map((p) => {
        const authors = (p.authors || []).slice(0, 2).map((a) => a.name).join(", ");
        const bits = [];
        if (p.year) bits.push(p.year);
        if (p.venue) bits.push(p.venue);
        if (authors) bits.push(authors);
        let snippet = bits.join(" · ");
        if (p.abstract) snippet += (snippet ? " — " : "") + truncate(p.abstract, 260);
        if (p.externalIds && p.externalIds.DOI) snippet += ` [DOI: ${p.externalIds.DOI}]`;
        return { title: p.title, url: p.url, snippet };
      });
    },
  },

  arxiv: {
    description: "Scientific preprints (physics, CS, math, quantitative biology)",
    search: async (query, num) => {
      const clean = query.replace(/"/g, "");
      const url =
        `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(`all:"${clean}"`)}` +
        `&max_results=${num}`;
      const xml = await fetchText(url);
      const entries = xml.split("<entry>").slice(1);
      return entries.slice(0, num).map((entry) => {
        const title = decodeXML(firstMatch(entry, /<title>([\s\S]*?)<\/title>/));
        const idUrl = firstMatch(entry, /<id>([\s\S]*?)<\/id>/);
        const summary = decodeXML(firstMatch(entry, /<summary>([\s\S]*?)<\/summary>/));
        const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)]
          .slice(0, 2)
          .map((m) => m[1])
          .join(", ");
        let snippet = authors ? authors : "";
        if (summary) snippet += (snippet ? " — " : "") + truncate(summary, 260);
        return {
          title,
          url: idUrl.replace("http://", "https://"),
          snippet,
        };
      });
    },
  },

  crossref: {
    description: "DOI-registered papers, books and datasets (citation metadata)",
    search: async (query, num) => {
      const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${num}`;
      const json = await fetchJSON(url);
      return (json.message?.items || []).map((item) => {
        const title = Array.isArray(item.title) ? item.title[0] : item.title;
        const container = Array.isArray(item["container-title"])
          ? item["container-title"][0]
          : item["container-title"];
        const year = item.issued?.["date-parts"]?.[0]?.[0];
        const authors = (item.author || [])
          .slice(0, 2)
          .map((a) => [a.given, a.family].filter(Boolean).join(" "))
          .join(", ");
        const bits = [];
        if (container) bits.push(container);
        if (year) bits.push(year);
        if (authors) bits.push(authors);
        if (item.type) bits.push(item.type);
        const link = item.URL || (item.DOI ? `https://doi.org/${item.DOI}` : null);
        if (!link) return null;
        if (item.type === "component") return null; // figure/figure-component noise
        return { title, url: link, snippet: bits.join(" · ") };
      }).filter(Boolean);
    },
  },

  pubmed: {
    description: "Biomedical & life-sciences literature (NIH, 37M+ citations)",
    search: async (query, num) => {
      const esearchUrl =
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed` +
        `&term=${encodeURIComponent(query)}&retmax=${num}&retmode=json`;
      const found = await fetchJSON(esearchUrl);
      const ids = found.esearchresult?.idlist || [];
      if (ids.length === 0) return [];

      const esummaryUrl =
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed` +
        `&id=${ids.join(",")}&retmode=json`;
      const summary = await fetchJSON(esummaryUrl);
      const res = summary.result || {};
      return ids
        .map((id) => {
          const doc = res[id];
          if (!doc) return null;
          const bits = [];
          if (doc.fulljournalname || doc.source) bits.push(doc.fulljournalname || doc.source);
          if (doc.pubdate) bits.push(doc.pubdate);
          return {
            title: doc.title,
            url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
            snippet: bits.join(" · "),
          };
        })
        .filter(Boolean);
    },
  },

  marginalia: {
    description: "Small, non-commercial, text-heavy websites (the 'old web')",
    search: async (query, num) => {
      // Public endpoint, no key. Shared quota: bursts may 503, and the
      // service is often slow — give it a generous timeout.
      const url = `https://api.marginalia.nu/public/search/${encodeURIComponent(query)}`;
      const json = await fetchJSON(url, 60000);
      return (json.results || []).slice(0, num).map((r) => ({
        title: r.title,
        url: r.url,
        snippet: truncate(r.description || "", 260),
      }));
    },
  },

  openverse: {
    description: "CC-licensed & public-domain images",
    search: (query, num) => openverseSearch("images", query, num),
  },

  "openverse-audio": {
    description: "CC-licensed & public-domain audio (music, sound effects)",
    search: (query, num) => openverseSearch("audio", query, num),
  },

  "wayback-cdx": {
    description: "Archived captures of a specific URL (query = a URL, NOT keywords)",
    search: async (query, num) => {
      // CDX API: list what the Wayback Machine has for a URL. The query is
      // a URL (optionally with a wildcard, e.g. example.com/*).
      const url =
        `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(query)}` +
        `&output=json&fl=timestamp,original,statuscode,mimetype&limit=${num}`;
      const json = await fetchJSON(url, 30000);
      const rows = Array.isArray(json) ? json.slice(1) : [];
      return rows.map((row) => ({
        title: `Capture ${row[0]}`,
        url: `https://web.archive.org/web/${row[0]}/${row[1]}`,
        snippet: `status ${row[2] ?? "?"}${row[3] ? " · " + row[3] : ""}`,
      }));
    },
  },
};

async function openverseSearch(media, query, num) {
  const url =
    `https://api.openverse.org/v1/${media}/?q=${encodeURIComponent(query)}` +
    `&page_size=${num}&license_type=all-cc,commercial`;
  const json = await fetchJSON(url);
  return (json.results || []).map((r) => {
    const bits = [];
    if (r.creator) bits.push(`by ${r.creator}`);
    if (r.license) bits.push(`CC license: ${r.license}${r.license_version ? " " + r.license_version : ""}`);
    if (r.source) bits.push(`source: ${r.source}`);
    return {
      title: r.title,
      url: r.foreign_landing_url || r.url,
      snippet: bits.join(" · "),
    };
  });
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
function truncate(s, n) {
  s = (s || "").replace(/\s+/g, " ").trim();
  return s.length <= n ? s : s.slice(0, n - 1).replace(/[.,;:\s]+\S*$/, "") + "…";
}

function firstMatch(s, re) {
  const m = s.match(re);
  return m ? m[1].trim() : "";
}

function decodeXML(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

async function fetchJSON(url, timeoutMs = 20000) {
  const res = await fetchWithRetry(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
  }, timeoutMs);
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 160);
    throw new Error(`HTTP ${res.status} from ${new URL(url).host}${body ? ": " + body : ""}`);
  }
  const text = await res.text();
  if (!text.trim()) {
    throw new Error(`empty response from ${new URL(url).host} (service likely overloaded — retry later)`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`invalid JSON from ${new URL(url).host}: ${text.slice(0, 120)}`);
  }
}

async function fetchText(url, timeoutMs = 20000) {
  const res = await fetchWithRetry(url, {
    headers: { "User-Agent": UA },
  }, timeoutMs);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  }
  return res.text();
}

/**
 * Some zero-key APIs (notably Semantic Scholar) serve a shared anonymous
 * pool and intermittently return 429/503. Retry a couple of times with a
 * polite backoff before giving up. Each attempt gets its OWN timeout
 * signal — a shared signal would already be expired by attempt 2.
 */
async function fetchWithRetry(url, options, timeoutMs, retries = 3) {
  const backoffs = [5000, 15000, 30000];
  let res;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, backoffs[Math.min(attempt - 1, backoffs.length - 1)]));
    }
    try {
      res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      // Network hiccup or per-attempt timeout — remember and retry.
      lastErr = e;
      continue;
    }
    if (res.status !== 429 && res.status !== 503) return res;
  }
  if (lastErr && res === undefined) throw lastErr;
  return res;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const globalTimeout = setTimeout(() => {
  console.error("✗ Global timeout exceeded (150s)");
  process.exit(1);
}, 150000);

const args = process.argv.slice(2);
let source = null;
let query = "";
let numResults = 5;
let listSources = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "-n" && args[i + 1]) {
    numResults = parseInt(args[i + 1], 10);
    i++;
  } else if (args[i] === "--list") {
    listSources = true;
  } else if (!source && !args[i].startsWith("-")) {
    source = args[i];
  } else if (!args[i].startsWith("-") && !query) {
    query = args[i];
  }
}

if (listSources || (!source && !query)) {
  console.log("Usage: niche-search.js <source> \"query\" [-n <num>]");
  console.log("");
  console.log("Zero-key API sources (no browser, no lock — parallel-safe):");
  for (const [name, cfg] of Object.entries(SOURCES)) {
    console.log(`  ${name.padEnd(18)} ${cfg.description}`);
  }
  console.log("");
  console.log("Examples:");
  console.log('  niche-search.js semantic-scholar "transformer attention mechanism" -n 5');
  console.log('  niche-search.js marginalia "mechanical keyboards blog"');
  process.exit(listSources ? 0 : source || query ? 1 : 0);
}

if (!SOURCES[source]) {
  console.error(`✗ Unknown source: ${source}`);
  console.error(`  Valid sources: ${Object.keys(SOURCES).join(", ")}`);
  process.exit(1);
}

if (!query) {
  console.error("✗ Missing search query.");
  process.exit(1);
}

numResults = Math.max(1, Math.min(numResults, 20));

try {
  const results = await SOURCES[source].search(query, numResults);

  if (!results || results.length === 0) {
    console.error(`✗ No results from ${source} for: ${query}`);
    process.exit(1);
  }

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (i > 0) console.log("");
    console.log(`--- Result ${i + 1} ---`);
    console.log(`Source: ${source}`);
    console.log(`Title: ${r.title}`);
    console.log(`URL: ${r.url}`);
    if (r.snippet) console.log(`Snippet: ${r.snippet}`);
  }
} catch (e) {
  console.error(`✗ ${source} search failed: ${e.message}`);
  if (/503/.test(e.message) && source === "marginalia") {
    console.error("  Marginalia's public quota is shared across all users — retry in a few seconds.");
  }
  if (/429/.test(e.message)) {
    console.error("  Rate limited — wait a minute before retrying.");
  }
  process.exit(1);
} finally {
  clearTimeout(globalTimeout);
  setTimeout(() => process.exit(0), 100);
}
