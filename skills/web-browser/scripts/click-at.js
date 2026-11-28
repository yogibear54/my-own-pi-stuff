#!/usr/bin/env node
// Click at (x, y) in a tab matched by URL substring.
// Usage: click-at.js <urlSubstring> <x> <y>
import { connect } from "./cdp.js";

const needle = process.argv[2];
const x = Number(process.argv[3]);
const y = Number(process.argv[4]);

try {
  const cdp = await connect(5000);
  const pages = await cdp.getPages();
  const match = pages.find((p) => (p.url || "").includes(needle));
  if (!match) {
    console.error("✗ no tab: " + needle);
    process.exit(1);
  }
  const sessionId = await cdp.attachToPage(match.targetId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sessionId);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
  }
  console.log(`clicked ${x},${y}`);
} catch (e) {
  console.error("✗", e.message);
  process.exit(1);
}
setTimeout(() => process.exit(0), 100);
