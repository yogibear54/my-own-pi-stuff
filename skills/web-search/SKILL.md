---
name: web-search
description: Multi-engine web search via the web-browser skill with evaluate-first niche routing. Rotates across generalized engines (DuckDuckGo, Brave, Mojeek, Startpage, Ecosia, Qwant); for topical questions (academic, medical, code, small-web, media, archives) also uses specialized zero-key API sources or niche engines in addition. Use for searching documentation, facts, or any web content when API-based search is not available.
---

# Web Search

Search the web using generalized engines (with automatic rotation) plus topic-specialized niche tools. **Evaluate the question first** (workflow below), then run the right combination of tools.

**Note:** This skill does NOT use Google for any searches.

---

## ⚠ Run browser searches ONE AT A TIME — never in parallel

`search.js` **drives a single shared Chrome tab** through the web-browser skill. Running multiple `search.js` invocations concurrently (e.g. as parallel `bash` tool calls) will cause them to race for the same tab and **return cross-contaminated results**. A file lock enforces this: a concurrent invocation exits immediately with an error rather than produce garbage output.

### When you need to do many queries

**Run them sequentially** in separate tool calls and wait for each result before issuing the next. If you need to script a batch, use the helper:

```bash
node .../scripts/batch-search.js "query one" "query two" "query three" -n 5
node .../scripts/batch-search.js --engines duckduckgo,mojeek "query one" "query two" -n 5
node .../scripts/batch-search.js --all "query one" -n 3
```

Never wrap the per-query `search.js` in a shell parallelizer like `xargs -P` or `parallel`.

(Exception: `niche-search.js` API sources need no browser and hold no lock — see Workflow step 2.)

---

## Workflow — evaluate the question FIRST

Before running any search, **classify what kind of question this is**, then run the right combination of tools.

### Step 1 — Classify the question

| The question is about... | Niche tool to use IN ADDITION | Query to send |
|---|---|---|
| Academic papers, scientific theory, citations | `niche-search.js semantic-scholar`; fallback `arxiv` or `crossref` on 429 | keywords |
| Medicine, biology, health literature | `niche-search.js pubmed` | keywords |
| Open-access papers / PDFs | `search.js --engine base` | keywords |
| Source code, API usage, error strings | `search.js --engine grepapp` | the exact identifier or error text |
| Obscure topics, small personal sites, non-commercial web | `niche-search.js marginalia` (flaky — retry once if it fails) | keywords |
| CC-licensed images or audio | `niche-search.js openverse` / `openverse-audio` | keywords |
| An old/deleted version of a KNOWN URL | `niche-search.js wayback-cdx` | the URL itself (not keywords) |
| General research, news, docs, facts, anything else | none — generalized search only | — |

A question can match more than one row (e.g. "find the paper that introduced algorithm X" → academic **and** code if implementation matters).

### Step 2 — Run the searches

- **General question** → one generalized search. Rotation is the default; just call `search.js "query"`.
- **Topical question** → run the niche tool(s) from the table **and one generalized search** — niche tools give depth, generalized engines give breadth and coverage of things the specialist missed.
- Niche API calls (`niche-search.js`) hold no browser lock, so you may fire them **in parallel** with the browser search. Browser searches are still strictly one at a time.
- Thoroughness options for the generalized leg: `--engines a,b,c` (merge select engines), `--all` (merge the whole roster, ~1–3 min). Pin with `--engine X` when a specific engine is known to serve the topic.

```bash
# Example: "find the transformer paper and where its ideas are used in code"
node .../scripts/niche-search.js semantic-scholar "transformer attention is all you need" -n 3 &
node .../scripts/search.js "transformer attention paper" -n 5
```

### Step 3 — Combine and report

- Results carry `Engine:` (browser) or `Source:` (API) tags; merge-mode runs are already deduplicated by URL.
- When reporting, say which tool found what — prefer niche results for depth, generalized results for breadth.
- If a niche tool fails (rate limit, flaky service), fall back per the table above rather than silently skipping the niche angle. If the generalized rotation fails entirely, retry once (rotation will start from a different engine).

---

## Prerequisites

Browser engines require the web-browser skill. Chrome is **auto-started** if not already running — no manual step needed.

If auto-start fails, start Chrome manually:

```bash
{baseDir}/../web-browser/scripts/start.js              # Fresh profile
{baseDir}/../web-browser/scripts/start.js --profile    # Copy your profile (cookies, logins)
{baseDir}/../web-browser/scripts/start.js --headless   # No GUI needed
```

`niche-search.js` has no prerequisites (plain HTTP).

---

## Generalized search — `search.js`

```bash
{baseDir}/scripts/search.js "query"             # Rotate across the roster (default)
{baseDir}/scripts/search.js "query" -n 10       # More results per engine
{baseDir}/scripts/search.js "query" --brave     # Use Brave Search directly
{baseDir}/scripts/search.js "query" --engine mojeek    # Pin one engine
{baseDir}/scripts/search.js "query" --engines duckduckgo,mojeek,brave   # Merge + dedupe
{baseDir}/scripts/search.js "query" --all      # Same query to every engine, merged
{baseDir}/scripts/search.js --list-engines      # Show both rosters
```

### Options

- `-n <num>` - Number of results per engine (default: 5)
- (default) - Rotate: each invocation uses the next engine in the roster; state kept in `.rotation-state.json`
- `--engine <name>` - Pin a single engine (generalized **or** niche)
- `--engines a,b,c` - Merge mode: run each engine sequentially, dedupe results by URL, tag each with `Engine:`
- `--all` - Same query to the ENTIRE generalized roster, merge + dedupe (takes a couple of minutes)
- `--no-rotate` - Legacy mode: DuckDuckGo with Brave fallback, no rotation
- `--brave` - Shorthand for `--engine brave`
- `--list-engines` - Print both rosters

### Engine rosters

Generalized (rotation order):

| Engine | Index | Notes |
|---|---|---|
| `duckduckgo` | Mostly Bing | Default first pick |
| `brave` | Mostly own | Also available via the `brave-search` API skill |
| `mojeek` | Own (UK) | Independent index; currently 403s automated queries from some networks — rotation skips it automatically |
| `startpage` | Google proxy | Results render via redirect links |
| `ecosia` | Bing + Staan (EU) | SPA render, extraction waits for it |
| `qwant` | Staan (EU) + Bing | SPA render, extraction waits for it |

Niche (browser-driven; `--engine`/`--engines` only — never rotated, never in `--all`):

| Engine | Best for | Notes |
|---|---|---|
| `grepapp` | Code search across ~1M public GitHub repos (regex-capable) | Results link the GitHub file; snippet shows the matched line |
| `base` | Open-access academic documents (BASE, 400M+ from 11,000+ repos) | Complements the academic APIs |
| `millionshort` | Small/hidden sites surfaced | Anonymous: ~10 free searches per session; "remove top N" filter is UI-only |

Removed engines (don't retry): `swisscows`, `metager`, `boardreader` — their SPAs render empty shells in automation.

---

## Niche search — `niche-search.js` (zero-key APIs)

All sources below are free, work **without any API key**, and run as plain HTTP — no Chrome needed, no lock, **parallel-safe** with one browser search.

```bash
{baseDir}/scripts/niche-search.js <source> "query" [-n <num>]   # default 5, max 20
{baseDir}/scripts/niche-search.js --list                        # list sources
```

| Source | Best for | Notes |
|---|---|---|
| `semantic-scholar` | Academic papers, AI-ranked relevance (200M+) | Shared anonymous pool — intermittently HTTP 429; retries patiently; fall back to `arxiv`/`crossref`/`pubmed` |
| `arxiv` | Scientific preprints (physics, CS, math, q-bio) | Reliable |
| `crossref` | DOI-registered papers/books/datasets, citation metadata | Reliable |
| `pubmed` | Biomedical & life-sciences literature (NIH) | Reliable |
| `marginalia` | Small, non-commercial, text-heavy websites | Flaky — slow/empty responses when overloaded; retry or use browser engines |
| `openverse` | CC-licensed & public-domain images | Anonymous limit ~20 req/min |
| `openverse-audio` | CC-licensed & public-domain audio | Same limits |
| `wayback-cdx` | Archived captures of a **specific URL** (query = a URL) | Internet Archive occasionally goes offline entirely |

---

## Output Format

```
--- Result 1 ---
Engine: ecosia            (browser engines)  |  Source: arxiv  (API sources)
Title: Page Title
URL: https://example.com/page
Snippet: Description from search results
```

## How It Works (browser engines)

1. Acquires a single-instance file lock (refuses to run if another search is in flight)
2. Checks if Chrome is running; auto-starts it if not
3. Attaches to a **dedicated search tab** (never a user's own tab); rotation state in `.rotation-state.json`
4. Navigates to the selected engine's results page (rotation picks the engine; `--engine` pins; `--engines` iterates the list)
5. Waits for the results page to render (network-idle check + results polling for slow SPAs)
6. Extracts results (per-engine extractor, with a generic fallback)
7. Falls back to the next engine in the roster if one fails or returns nothing (merge mode skips failures)
8. Releases the lock; in rotate mode, records the successful engine for the next invocation

## When to Use

- General web research, facts, documentation, news
- Academic/medical/code/media questions — **combined** with the matching niche tool per the workflow
- When API-based search (brave-search skill) is not available
- When you need multiple independent indexes cross-checked (`--engines` / `--all`)
