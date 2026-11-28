#!/usr/bin/env python3
"""Pacing audit: when does something VISUAL change, and how long are the
static stretches?

Doctrine: a visual reset every 1.5–3 s keeps momentum; anything static for
> 4 s risks swipe-away. This reads plan.json — the same file assemble.py
builds from — and lists every visual change (card end, segment boundary,
punch in/out, transition dip, overlay show/hide, popup start), then flags
the gaps. Cheap enough to run before encoding, so pacing is fixed in the
PLAN, not after a render.

    usage: pacing.py <plan.json> [--warn 4.0]

Run with the reel-tools venv python (stdlib only):
    ~/.local/share/reel-tools/venv/bin/python pacing.py plan.json
"""
import json
import pathlib
import sys


def changes(plan):
    pts = []
    segs = plan["segments"]
    card_s = plan.get("opening_card", {}).get("seconds", 0.0)
    if card_s:
        pts.append((card_s, "opening card ends"))
    t = card_s
    for i, seg in enumerate(segs):
        s, e = seg["src"]
        if i == 0 and not card_s:
            pts.append((0.0, "reel starts"))
        if i > 0:
            pts.append((round(t, 3), f"cut: segment {i - 1} -> {i}"))
        for p in seg.get("punches", []):
            pts.append((t + (p["at"] - s), f"punch-in x{p.get('zoom', 1.1):.2f}"))
            if p.get("until") is not None:
                pts.append((t + (p["until"] - s), "punch-out"))
        t += e - s
    for tr in plan.get("transitions", []):
        j = tr["junction"]
        tj = card_s + sum(e - s for s, e in (x["src"] for x in segs[:j]))
        pts.append((round(tj, 3), f"dip transition (junction {j})"))
    for i, ov in enumerate(plan.get("overlays", [])):
        pts.append((ov["start"], f"overlay {i} on"))
        pts.append((ov["end"], f"overlay {i} off"))
    for i, pp in enumerate(plan.get("popups", [])):
        pts.append((pp["start"], f"popup {i} in"))
    return sorted(pts)


def main():
    args = sys.argv[1:]
    warn = 4.0
    if "--warn" in args:
        warn = float(args[args.index("--warn") + 1])
        args = [a for a in args if a != "--warn" and a != str(warn)]
    if not args:
        raise SystemExit(__doc__)
    plan = json.loads(pathlib.Path(args[0]).read_text())
    pts = changes(plan)
    # de-dup times that coincide (a cut AND an overlay change at once is ONE
    # visual event)
    events = []
    for ts, what in pts:
        if events and abs(events[-1][0] - ts) < 0.05:
            events[-1][1].append(what)
        else:
            events.append([ts, [what]])

    total = plan.get("opening_card", {}).get("seconds", 0.0) + \
        sum(e - s for s, e in (x["src"] for x in plan["segments"]))
    gaps = [(b[0] - a[0], a[0], b[0], a[1]) for a, b in zip(events, events[1:])]
    gaps.append((total - events[-1][0], events[-1][0], total, events[-1][1]))
    n = len(events)
    print(f"# {n} visual events over {total:.1f}s — "
          f"one every {total / max(1, n):.1f}s on average")
    bad = 0
    for gap, a, b, what in gaps:
        mark = ""
        if gap > warn:
            bad += 1
            mark = "  # TOO LONG — after: " + "; ".join(what)
        print(f"  [{a:7.2f} -> {b:7.2f}] {gap:5.2f}s static{mark}")
    print(f"# {'FAIL: ' + str(bad) if bad else 'PASS:'} {bad} static stretch(es) over {warn}s")


if __name__ == "__main__":
    main()
