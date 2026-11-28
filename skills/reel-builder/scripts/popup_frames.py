#!/usr/bin/env python3
"""Render a popup's bounce-in as a numbered PNG frame sequence.

One HTML frame per animation step, screenshotted with Playwright at exact
pixel sizes with omit_background (transparent). assemble.py overlays the
sequence at a start time; after the input ends overlay repeats the last
frame, so the popup bounces in and then holds — for free.

Animation: scale 0.40 -> 1.15 (overshoot) -> 1.00, opacity 0 -> 1 over the
first third. Deterministic per frame — no CSS animation, no video decode.

    usage: popup_frames.py <out_dir> [--emoji "🏠"] [--label "SHORT TEXT"]
           [--frames 12] [--w 560] [--h 300]
           [--bg "rgba(7,22,49,.92)"] [--ink "#F1ECE1"] [--accent "#B8862F"]

Run with the reel-tools venv python (needs playwright + system Chrome):
    ~/.local/share/reel-tools/venv/bin/python popup_frames.py work/pop01 --emoji "📌" --label "KEY POINT"
"""
import argparse
import pathlib
import shutil

HTML = """<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:transparent}
body{display:flex;align-items:center;justify-content:center;
  -webkit-font-smoothing:antialiased}
.pop{display:flex;flex-direction:column;align-items:center;gap:10px;
  transform:scale(__SCALE__);opacity:__OPACITY__}
.pill{background:__BG__;border-radius:26px;padding:20px 34px;
  display:flex;align-items:center;gap:16px}
.emoji{font-size:64px;line-height:1}
.label{font-weight:600;font-size:44px;letter-spacing:-.01em;color:__INK__;
  white-space:nowrap}
</style></head><body>
  <div class="pop">
    <div class="pill">
      __EMOJI_HTML__<span class="label">__LABEL__</span>
    </div>
  </div>
</body></html>"""


def scale_at(t):
    """Overshoot then settle: 0.40 -> 1.15 at 55%, -> 1.00 at the end."""
    if t < 0.55:
        return 0.40 + 0.75 * (t / 0.55)
    return 1.15 - 0.15 * ((t - 0.55) / 0.45)


def find_chrome():
    for cand in (__import__("os").environ.get("CHROME_PATH"),
                 "/usr/bin/google-chrome", "/usr/bin/chromium",
                 "/usr/bin/chromium-browser", shutil.which("chromium")):
        if cand and pathlib.Path(cand).exists():
            return cand
    raise SystemExit("no Chrome/Chromium found — set CHROME_PATH")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out_dir")
    ap.add_argument("--emoji", default="")
    ap.add_argument("--label", default="")
    ap.add_argument("--frames", type=int, default=12)
    ap.add_argument("--w", type=int, default=560)
    ap.add_argument("--h", type=int, default=300)
    ap.add_argument("--bg", default="rgba(7,22,49,.92)")
    ap.add_argument("--ink", default="#F1ECE1")
    args = ap.parse_args()

    if not args.emoji and not args.label:
        raise SystemExit("give --emoji and/or --label")
    out = pathlib.Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)

    emoji_html = f'<span class="emoji">{args.emoji}</span>' if args.emoji else ""
    base = (HTML.replace("__EMOJI_HTML__", emoji_html)
                .replace("__LABEL__", args.label)
                .replace("__BG__", args.bg)
                .replace("__INK__", args.ink))

    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=find_chrome(), args=[
            "--force-color-profile=srgb", "--no-sandbox",
            "--font-render-hinting=none", "--allow-file-access-from-files"])
        page = b.new_page(viewport={"width": args.w, "height": args.h},
                          device_scale_factor=1)
        tmp = out / "_frame.html"
        for i in range(args.frames):
            t = i / max(1, args.frames - 1)
            html = (base.replace("__SCALE__", f"{scale_at(t):.4f}")
                        .replace("__OPACITY__", f"{min(1.0, t * 3):.3f}"))
            tmp.write_text(html)
            page.goto(f"file://{tmp.resolve()}")
            page.wait_for_timeout(120)
            page.screenshot(path=str(out / f"f{i:02d}.png"), omit_background=True)
        tmp.unlink()
        b.close()
    print(f"{args.frames} frames -> {out}/f00.png … f{args.frames - 1:02d}.png")


if __name__ == "__main__":
    main()
