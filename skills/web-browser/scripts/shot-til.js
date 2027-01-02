#!/usr/bin/env node
/* URL-substring-targeted screenshot — like screenshot.js but picks the tab
   whose URL contains argv[2] instead of pages.at(-1). Usage:
   node shot-til.js 127.0.0.1:8791 [--mobile] [--out /path.png] [--wait N] */
import { writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { connect } from "./cdp.js";

const substr = process.argv[2] || "";
const MOBILE = process.argv.includes("--mobile");
const outIdx = process.argv.indexOf("--out");
const OUT = outIdx > -1 ? process.argv[outIdx + 1] : null;
const waitIdx = process.argv.indexOf("--wait");
const SETTLE = waitIdx > -1 ? Number(process.argv[waitIdx + 1]) : 800;
const globalTimeout = setTimeout(() => { console.error("✗ timeout"); process.exit(1); }, 20000);

try {
  const cdp = await connect(5000);
  const pages = await cdp.getPages();
  const page = pages.find((p) => (p.url || "").includes(substr));
  if (!page) {
    console.error("✗ No tab matching: " + substr);
    console.error("Open tabs:");
    for (const p of pages) console.error("  " + p.targetId + "  " + p.url);
    process.exit(1);
  }
  const sessionId = await cdp.attachToPage(page.targetId);
  if (MOBILE) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    }, sessionId);
    await new Promise((r) => setTimeout(r, 2500));
  }
  await cdp.send("Page.bringToFront", {}, sessionId);
  await new Promise((r) => setTimeout(r, SETTLE));
  const data = await cdp.screenshot(sessionId);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filepath = OUT || join(tmpdir(), `shot-${timestamp}.png`);
  writeFileSync(filepath, data);
  console.log(filepath);
  cdp.close();
} catch (e) {
  console.error("✗", e.message);
  process.exit(1);
} finally {
  clearTimeout(globalTimeout);
  setTimeout(() => process.exit(0), 100);
}
