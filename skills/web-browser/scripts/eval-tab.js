#!/usr/bin/env node
// Evaluate JS in a tab matched by a URL substring (avoids the "last tab" ambiguity).
// Usage: eval-tab.js <urlSubstring> '<js code>'
import { connect } from "./cdp.js";

const needle = process.argv[2];
const code = process.argv.slice(3).join(" ");
if (!needle || !code) {
  console.log("Usage: eval-tab.js <urlSubstring> '<js code>'");
  process.exit(1);
}

const globalTimeout = setTimeout(() => {
  console.error("✗ Global timeout exceeded (60s)");
  process.exit(1);
}, 60000);

try {
  const cdp = await connect(5000);
  const pages = await cdp.getPages();
  const match = pages.find((p) => (p.url || "").includes(needle));
  if (!match) {
    console.error("✗ No tab matching: " + needle);
    console.error("Open tabs:");
    for (const p of pages) console.error("  " + p.targetId + "  " + p.url);
    process.exit(1);
  }
  const sessionId = await cdp.attachToPage(match.targetId);
  const result = await cdp.evaluate(sessionId, `(async () => { return ${code}; })()`);
  if (typeof result === "object" && result !== null) {
    for (const [k, v] of Object.entries(result)) console.log(`${k}: ${v}`);
  } else {
    console.log(result);
  }
} catch (e) {
  console.error("✗", e.message);
  process.exit(1);
} finally {
  clearTimeout(globalTimeout);
  setTimeout(() => process.exit(0), 100);
}
