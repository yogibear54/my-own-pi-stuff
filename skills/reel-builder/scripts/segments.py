#!/usr/bin/env python3
"""Cut-plan candidates: sentence groups for the agent to rank, user to pick.

Chops a transcript (fillers.py --clean output, or raw transcribe.py JSON)
into candidate segments of --min..--max seconds at sentence boundaries and
annotates each with what ranking needs:

  hook      the first sentence, verbatim — does it earn second 0-3?
  topic     top content words
  markers   question / number / claim / second-person (direct address)
  energy    mean RMS of the span (only with --audio)

The AGENT ranks candidates (hook strength, story completeness, payoff) and
the USER picks. Neither this script nor the agent ever cuts unilaterally.

    usage: segments.py <words.json> <out.json> [--audio src] [--min 15] [--max 60]

Run with the reel-tools venv python (numpy only needed for --audio):
    ~/.local/share/reel-tools/venv/bin/python segments.py clean.json candidates.json --audio src.mp4
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import wave

ENDS = (".", "!", "?")
MAX_UNIT = 120          # chars; stream-of-consciousness speakers skip periods,
                        # so unit pre-splits keep packing granular
NUMBER_WORDS = {"one", "two", "three", "four", "five", "six", "seven", "eight",
                "nine", "ten", "hundred", "thousand", "percent", "half",
                "twice", "double"}
CLAIM_WORDS = {"best", "worst", "most", "least", "never", "always", "biggest",
               "largest", "only", "stop", "mistake", "mistakes", "secret",
               "truth", "nobody", "everyone"}
QUESTION_OPENERS = {"who", "what", "why", "how", "when", "where", "which",
                    "do", "does", "did", "have", "has", "is", "are", "can",
                    "could", "should", "would", "will"}
STOPWORDS = {"this", "that", "these", "those", "with", "from", "have", "has",
             "will", "would", "could", "should", "there", "their", "they",
             "them", "then", "than", "when", "what", "your", "you're", "just",
             "like", "about", "into", "over", "also", "because", "really",
             "going", "gonna", "want", "know", "think", "thing", "things",
             "make", "made", "very", "much", "more", "some", "here"}


def find_ffmpeg():
    for cand in (os.environ.get("REEL_FFMPEG"),
                 os.path.expanduser("~/.local/share/reel-tools/bin/ffmpeg"),
                 shutil.which("ffmpeg")):
        if cand and pathlib.Path(cand).exists():
            return cand
    raise SystemExit("ffmpeg not found — run this skill's setup.sh, or set REEL_FFMPEG")


def text_of(ws):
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
    """Sentence-ish units, each short enough for sane packing:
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
    """Split ws at the boundary nearest the midpoint, preferring a comma."""
    n = len(ws)
    mid = n // 2
    comma = [i for i in range(lo, min(hi, n)) if ws[i]["w"].strip().endswith(",")]
    if comma:
        i = min(comma, key=lambda i: abs(i - mid)) + 1
    else:
        i = mid
    return ws[:i], ws[i:]


def markers(text):
    """Cheap deterministic hook markers; the agent's ranking goes on top."""
    m = []
    words = re.findall(r"[a-z']+", text.lower())
    first = words[0] if words else ""
    if text.rstrip().endswith("?") or first in QUESTION_OPENERS:
        m.append("question")
    if any(ch.isdigit() for ch in text) or any(w in NUMBER_WORDS for w in words):
        m.append("number")
    if any(w in CLAIM_WORDS for w in words):
        m.append("claim")
    if re.search(r"\b(you|your|yours)\b", text.lower()):
        m.append("second-person")
    return m


def topic(sents):
    from collections import Counter
    c = Counter()
    for w in [w for s in sents for w in s["words"]]:
        t = w["w"].strip().strip(".,!?;:\"'()[]").lower()
        if len(t) > 3 and t not in STOPWORDS and t.isalpha():
            c[t] += 1
    return [t for t, _ in c.most_common(3)]


def rms_envelope(ff, src):
    """(10 ms hop RMS values) — same envelope cutpoints.py uses."""
    tmp = pathlib.Path(tempfile.mkdtemp()) / "a.wav"
    subprocess.run([ff, "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
                    "-c:a", "pcm_s16le", str(tmp)], check=True, capture_output=True)
    import numpy as np
    w = wave.open(str(tmp), "rb")
    a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    hop = int(w.getframerate() * 0.01)
    rms = [float((a[i * hop:(i + 1) * hop] ** 2).mean()) ** 0.5
           for i in range(len(a) // hop)]
    tmp.unlink()
    return rms


def pack(sents, mind, maxd):
    """Greedy sentence packing: grow until min, close before exceeding max.
    Candidates that can't respect the window get over/short flags — never
    merge across a strong boundary just to hit a number."""
    cands, cur = [], []

    def close():
        cands.append(cur[:])

    for s in sents:
        if not cur:
            cur = [s]
            continue
        if s["e"] - cur[0]["s"] > maxd:
            if cur[-1]["e"] - cur[0]["s"] >= mind:
                close()
                cur = [s]
            else:                       # under min: exceed max, flag it
                cur.append(s)
        else:
            cur.append(s)
    if cur:
        if len(cands) and cur[-1]["e"] - cur[0]["s"] < mind * 0.6 \
                and cands[-1][-1]["e"] - cands[-1][0]["s"] + (cur[-1]["e"] - cur[0]["s"]) <= maxd * 1.25:
            cands[-1].extend(cur)       # tail too small alone — fold back
        else:
            cands.append(cur)
    return cands


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        raise SystemExit(__doc__)
    mind, maxd = 15.0, 60.0
    audio = None
    pos = []
    i = 0
    while i < len(args):
        if args[i] == "--min":
            mind = float(args[i + 1]); i += 2
        elif args[i] == "--max":
            maxd = float(args[i + 1]); i += 2
        elif args[i] == "--audio":
            audio = args[i + 1]; i += 2
        else:
            pos.append(args[i]); i += 1

    segments = json.loads(pathlib.Path(pos[0]).read_text())
    sents = [{"text": text_of(ws), "words": ws, "s": ws[0]["s"], "e": ws[-1]["e"]}
             for ws in units(segments)]

    rms = rms_envelope(find_ffmpeg(), audio) if audio else None

    out = []
    for n, group in enumerate(pack(sents, mind, maxd), 1):
        start, end = group[0]["s"], group[-1]["e"]
        dur = end - start
        cand = {
            "id": n,
            "start": round(start, 2), "end": round(end, 2),
            "duration": round(dur, 2),
            "words": sum(len(s["words"]) for s in group),
            "sentences": len(group),
            "hook": group[0]["text"],
            "topic": topic(group),
            "markers": markers(group[0]["text"]),
            "text": " ".join(s["text"] for s in group),
            "over": dur > maxd,
            "short": dur < mind,
        }
        if rms:
            lo, hi = max(0, int(start * 100)), min(len(rms), int(end * 100))
            cand["energy_rms"] = round(sum(rms[lo:hi]) / max(1, hi - lo), 4)
        out.append(cand)

    pathlib.Path(pos[1]).write_text(json.dumps({
        "source": pathlib.Path(pos[0]).name,
        "min_s": mind, "max_s": maxd, "candidates": out,
    }, indent=1))

    print(f"# {len(out)} candidates in {mind:.0f}-{maxd:.0f}s window -> {pos[1]}")
    for c in out:
        flags = (" over" if c["over"] else "") + (" short" if c["short"] else "")
        energy = f"  energy {c['energy_rms']:.3f}" if "energy_rms" in c else ""
        print(f"#  {c['id']:3d} [{c['start']:7.2f} -> {c['end']:7.2f}] "
              f"{c['duration']:5.1f}s {c['words']:3d}w  "
              f"({', '.join(c['markers']) or 'no markers'}){energy}{flags}")
        print(f"      \"{c['hook'][:90]}\"")


if __name__ == "__main__":
    main()
