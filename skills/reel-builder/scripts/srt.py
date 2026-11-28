#!/usr/bin/env python3
"""Platform-caption SRT from a word-level transcript.

Turns the JSON from transcribe.py (or fillers.py --clean) into an .srt for
NATIVE caption upload. It rides alongside the burnt-in pills, not instead
of them — burned + CC both is the accessibility best practice; styling
lives in the burnt-in layer, the SRT stays plain.

Sentences become cues. Over-long sentences split at commas (nudged toward
the middle), else at the word nearest the middle. Each cue wraps to at
most two lines of --max-chars (default 42).

    usage: srt.py <words.json> <out.srt> [--max-chars 42]

Run with the reel-tools venv python (stdlib only):
    ~/.local/share/reel-tools/venv/bin/python srt.py words.json captions.srt
"""
import json
import pathlib
import sys

ENDS = (".", "!", "?")
MAX_UNIT = 120          # chars; stream-of-consciousness speakers skip periods,
                        # so units get pre-split or cues() recursion exhausts


def srt_ts(t):
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def text_of(ws):
    """Rebuild readable text; raw tokens carry their own leading spaces."""
    return "".join(w["w"] for w in ws).strip()


def sentences(words):
    """Terminal-punctuation breaks PLUS whisper segment boundaries — a
    segment is a breath group, and unpunctuated speech must still chunk."""
    sents, cur = [], []
    for w in words:
        cur.append(w)
        if w["w"].strip().endswith(ENDS):
            sents.append(cur)
            cur = []
    if cur:
        sents.append(cur)
    return sents


def units(segments):
    """Sentence-ish display units, each guaranteed splittable by cues():
    punctuation breaks, then segment boundaries, then comma/word pre-splits."""
    us = []
    for seg in segments:
        us.extend(sentences(seg["words"]))
    out = []
    for u in us:
        out.extend(pre_split(u, MAX_UNIT, 3))
    return out


def pre_split(ws, limit, depth):
    if len(text_of(ws)) <= limit or depth == 0 or len(ws) < 2:
        return [ws]
    a, b = split_at(ws, 1, len(ws) - 1)
    return pre_split(a, limit, depth - 1) + pre_split(b, limit, depth - 1)


def split_at(ws, lo, hi):
    """Split ws at the word boundary nearest the text midpoint, preferring
    a comma (natural spoken break) — one pass, caller recurses if needed."""
    n = len(ws)
    mid = n // 2
    comma = [i for i in range(lo, min(hi, n)) if ws[i]["w"].strip().endswith(",")]
    if comma:
        i = min(comma, key=lambda i: abs(i - mid)) + 1
    else:
        i = mid
    return ws[:i], ws[i:]


def cues(ws, budget, width, depth=3):
    t = text_of(ws)
    if len(t) <= budget and wrap2(t, width) is not None:
        return [ws]
    if depth == 0 or len(ws) < 2:
        return [ws]
    a, b = split_at(ws, 1, len(ws) - 1)
    return cues(a, budget, width, depth - 1) + cues(b, budget, width, depth - 1)


def wrap2(text, width):
    """At most two lines split at a space near the middle; None if no split
    keeps both lines within width (caller must then re-chunk instead)."""
    if len(text) <= width:
        return text
    ok = [i for i, c in enumerate(text) if c == " "
          and i <= width and len(text) - i - 1 <= width]
    if not ok:
        return None
    i = min(ok, key=lambda i: abs(i - len(text) // 2)) + 1
    return text[:i].rstrip() + "\n" + text[i:].lstrip()


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        raise SystemExit(__doc__)
    width = 42
    if "--max-chars" in args:
        width = int(args[args.index("--max-chars") + 1])
    segments = json.loads(pathlib.Path(args[0]).read_text())

    words = [w for seg in segments for w in seg["words"]]
    budget = width * 2                                   # two lines per cue
    groups = []
    for u in units(segments):
        groups.extend(cues(u, budget, width))

    out = []
    for gi, g in enumerate(groups):
        start = g[0]["s"]
        end = max(g[-1]["e"] + 0.3, start + 1.2)         # readable, not sticky
        if gi + 1 < len(groups):                         # never overlap next cue
            limit = groups[gi + 1][0]["s"] - 0.05
            end = min(end, limit)
            end = max(end, min(g[-1]["e"], limit))       # cover last word if it fits
        out.append((start, end, wrap2(text_of(g), width)))

    with open(args[1], "w") as f:
        for i, (a, b, txt) in enumerate(out, 1):
            f.write(f"{i}\n{srt_ts(a)} --> {srt_ts(b)}\n{txt}\n\n")
    print(f"{len(out)} cues -> {args[1]}")


if __name__ == "__main__":
    main()
