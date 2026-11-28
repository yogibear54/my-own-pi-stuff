#!/usr/bin/env python3
"""Platform exports off the finished master — the companion-cut trick,
generalized.

The master is always 1080x1920. Every variant is one extra ffmpeg pass off
the master (crop with a per-ratio anchor, video re-encode, `-c:a copy`),
so the timeline, audio and burnt-in graphics stay identical — never cut
variants from the source again. `profiles.json` (beside this script)
carries the variant list and the per-platform safe zones (TikTok/Reels/
Shorts chrome sits in different pixel bands — captions designed for Reels
can sit under TikTok's caption block; check the annotated frames).

    usage: exports.py <plan.json> <master.mp4> [--out DIR] [--variants list]
           [--srt captions.srt] [--annotate] [--frame-time 1.0]

  --variants   comma list from profiles.json export_variants (default: all)
  --srt        copied into --out as captions.srt (one SRT serves every
               variant — same timeline)
  --annotate   render one QA frame per platform profile with its safe
               zones drawn (red = top band, orange = bottom band, green =
               right rail, cyan = caption band)

Run with the reel-tools venv python (stdlib + ffmpeg):
    ~/.local/share/reel-tools/venv/bin/python exports.py plan.json reel.mp4 --annotate
"""
import json
import pathlib
import shutil
import subprocess
import sys


def find_ffmpeg():
    import os
    import shutil
    for cand in (os.environ.get("REEL_FFMPEG"),
                 os.path.expanduser("~/.local/share/reel-tools/bin/ffmpeg"),
                 shutil.which("ffmpeg")):
        if cand and pathlib.Path(cand).exists():
            return cand
    raise SystemExit("ffmpeg not found — run this skill's setup.sh, or set REEL_FFMPEG")


def run(cmd, tag):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        tail = [ln for ln in r.stderr.splitlines() if ln.strip()][-12:]
        raise SystemExit(f"{tag} failed:\n" + "\n".join(tail))


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        raise SystemExit(__doc__)
    plan = json.loads(pathlib.Path(args[0]).read_text())
    master = pathlib.Path(args[1])
    ff = find_ffmpeg()
    profiles = json.loads((pathlib.Path(__file__).parent / "profiles.json")
                          .read_text())
    out = pathlib.Path(args[args.index("--out") + 1]) if "--out" in args \
        else master.parent / "exports"
    out.mkdir(parents=True, exist_ok=True)

    total = plan.get("opening_card", {}).get("seconds", 0.0) + \
        sum(e - s for s, e in (x["src"] for x in plan["segments"]))

    # platform length caps — warn, the agent decides
    for pid, p in profiles["platforms"].items():
        if "max_seconds" in p and total > p["max_seconds"]:
            print(f"# WARNING {p['label']}: {total:.1f}s exceeds its "
                  f"{p['max_seconds']}s cap — trim the plan or upload as video")

    variants = profiles["export_variants"]
    if "--variants" in args:
        want = args[args.index("--variants") + 1].split(",")
        variants = [v for v in variants if v["name"] in want]

    for v in variants:
        w, h, ay = v["w"], v["h"], v.get("anchor_y", (1920 - v["h"]) // 2)
        target = out / f"{master.stem}-{v['name']}.mp4"
        run([ff, "-y", "-i", str(master),
             "-vf", f"crop={w}:{h}:0:{ay}", "-c:a", "copy",
             "-c:v", "libx264", "-preset", "medium", "-crf", "20",
             "-profile:v", "high", "-pix_fmt", "yuv420p",
             "-movflags", "+faststart", str(target)], v["name"])
        note = f" — {v['note']}" if v.get("note") else ""
        print(f"# {v['name']}: {w}x{h} crop y={ay} -> {target.name}{note}")

    if "--srt" in args:
        srt = pathlib.Path(args[args.index("--srt") + 1])
        if srt.exists():
            shutil.copy(srt, out / "captions.srt")
            print(f"# captions.srt -> {out}/ (serves every variant)")

    if "--annotate" in args:
        ft = args[args.index("--frame-time") + 1] if "--frame-time" in args else "1.0"
        for pid, p in profiles["platforms"].items():
            boxes = [
                (0, 0, 1080, p["safe_top"], "red@0.35"),
                (0, 1920 - p["safe_bottom"], 1080, p["safe_bottom"], "orange@0.35"),
                (1080 - p["safe_right"], 0, p["safe_right"], 1920, "green@0.35"),
            ]
            if "caption_band" in p:
                cb0, cb1 = p["caption_band"]
                boxes.append((0, cb0, 1080, cb1 - cb0, "cyan@0.30"))
            vf = ",".join(f"drawbox=x={bx}:y={by}:w={bw}:h={bh}:color={c}:t=fill"
                          for bx, by, bw, bh, c in boxes)
            target = out / f"qa-safeframe-{pid}.png"
            run([ff, "-y", "-ss", str(ft), "-i", str(master),
                 "-frames:v", "1", "-vf", vf, str(target)], f"annotate-{pid}")
            print(f"# safe-zone frame [{p['label']}] -> {target.name}")


if __name__ == "__main__":
    main()
