#!/usr/bin/env python3
"""Find filler words and dead air in a word-level transcript.

Reads the JSON this skill's transcribe.py produces and reports:

  fillers   every matched filler word/phrase with a ROUGH cut range.
            Rough — run cutpoints.py on every boundary before cutting.
  dead_air  inter-word gaps > 0.6 s (tightening candidates).

NEVER cut automatically. core fillers (um, uh, hmm...) are safe
suggestions; soft fillers (like, you know, basically...) sometimes carry
meaning — the user decides each one. This script only proposes, and its
--clean output is a PLANNING artifact (for segments.py / caption drafting),
not an edited video.

    usage: fillers.py <words.json> [out.json]
           [--lexicon fillers.txt]       default: beside this script
           [--clean clean.words.json]    transcript minus approved fillers
           [--include "like,you know"]   soft entries to treat as approved
           [--all]                       clean drops soft + stutters too

Run with the reel-tools venv python (stdlib only, no ffmpeg needed):
    ~/.local/share/reel-tools/venv/bin/python fillers.py words.json fillers.json
"""
import json
import pathlib
import sys

PUNCT = " \t.,!?;:\"'()[]…\u2014\u2013-"
DEAD_AIR_S = 0.6          # inter-word gap worth flagging
STUTTER_MAX_GAP_S = 0.8   # identical word repeated faster than this = stutter


def norm(w):
    """Normalize a raw word token: lowercase, unpunctuated."""
    return w.strip().strip(PUNCT).lower().replace("\u2019", "'")


def variants(entry):
    """'um' -> {um, umm, ummm, ummmm, ummmmm}: whisper transcribes elongated
    hesitation sounds with unpredictable run lengths."""
    v = {entry}
    for k in range(1, 5):
        v.add(entry + entry[-1] * k)
    return v


def load_lexicon(path):
    core, soft = [], []
    for line in pathlib.Path(path).read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        tier, _, entry = line.partition(":")
        entry = entry.strip().lower()
        if entry:
            (core if tier.strip().lower() == "core" else soft).append(entry)
    return core, soft


def flat_tokens(segments):
    """Every word in order: (seg_i, word_i, normalized, raw, start, end)."""
    toks = []
    for si, seg in enumerate(segments):
        for wi, w in enumerate(seg["words"]):
            toks.append((si, wi, norm(w["w"]), w["w"], w["s"], w["e"]))
    return toks


def match_fillers(toks, core, soft):
    """Longest-match phrases first, then single words, then stutters.
    Returns list of match dicts (span indices inclusive, tier, entry)."""
    singles = {}
    phrases = {}
    for entry, tier in [(e, "core") for e in core] + [(e, "soft") for e in soft]:
        parts = [norm(p) for p in entry.split()]
        if len(parts) == 1:
            for v in variants(parts[0]):
                singles[v] = (entry, tier)
        else:
            phrases[tuple(parts)] = (entry, tier)

    matched = []
    used = set()
    i = 0
    while i < len(toks):
        hit = None
        for k in (3, 2):                       # phrases up to 3 words
            if i + k <= len(toks):
                key = tuple(toks[j][2] for j in range(i, i + k))
                if key in phrases:
                    hit = (i, i + k - 1) + phrases[key]
                    break
        if not hit and toks[i][2] in singles:
            entry, tier = singles[toks[i][2]]
            hit = (i, i, entry, tier)
        if hit:
            a, b, entry, tier = hit
            matched.append({"a": a, "b": b, "entry": entry, "tier": tier})
            used.update(range(a, b + 1))
            i = b + 1
        else:
            i += 1

    # stutters: same word twice in a row (fast) — usually a false start,
    # but "never never" can be emphasis, so soft tier, human decides.
    for i in range(1, len(toks)):
        if i in used or i - 1 in used:
            continue
        a, b = toks[i - 1], toks[i]
        if (a[2] == b[2] and b[2] and b[2].isalpha()
                and b[4] - a[5] < STUTTER_MAX_GAP_S):
            matched.append({"a": i, "b": i, "entry": b[2], "tier": "stutter"})
            used.add(i)
    return matched


def with_cuts(matched, toks):
    """Attach rough cut ranges + context. The range spans prev-word-end to
    next-word-start — cutting the filler AND its surrounding pause. When
    there is no adjacent silence the range collapses; cutpoints.py will
    flag that as NOT SILENT and the cut must be dropped."""
    out = []
    for m in matched:
        a, b = m["a"], m["b"]
        lo = toks[a - 1][5] if a > 0 else toks[a][4] - 0.15
        hi = toks[b + 1][4] if b + 1 < len(toks) else toks[b][5] + 0.15
        if hi <= lo:                            # no room — never cut here
            lo, hi = toks[a][4] - 0.05, toks[b][5] + 0.05
        ctx = (toks[a - 1][3].strip() if a > 0 else "\u2026") + " [" \
            + " ".join(toks[j][3].strip() for j in range(a, b + 1)) + "] " \
            + (toks[b + 1][3].strip() if b + 1 < len(toks) else "\u2026")
        out.append({
            "text": m["entry"], "tier": m["tier"],
            "start": round(toks[a][4], 3), "end": round(toks[b][5], 3),
            "cut": [round(lo, 3), round(hi, 3)],
            "segment": toks[a][0], "word": toks[a][1],
            "context": ctx,
        })
    return out


def dead_air(toks):
    gaps = []
    for a, b in zip(toks, toks[1:]):
        if b[4] - a[5] > DEAD_AIR_S:
            gaps.append({
                "start": round(a[5], 3), "end": round(b[4], 3),
                "duration": round(b[4] - a[5], 3),
                "before": a[3].strip(), "after": b[3].strip(),
            })
    return gaps


def clean_segments(segments, marked):
    """Transcript minus the marked (seg_i, word_i) entries. Remaining word
    timings are UNCHANGED — this file plans, the cut list edits."""
    out = []
    for si, seg in enumerate(segments):
        words = [w for wi, w in enumerate(seg["words"]) if (si, wi) not in marked]
        if not words:
            continue
        out.append({
            "start": words[0]["s"], "end": words[-1]["e"],
            "text": "".join(w["w"] for w in words).strip(),
            "words": words,
        })
    return out


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    src = pathlib.Path(args[0])
    segments = json.loads(src.read_text())
    toks = flat_tokens(segments)

    lex = pathlib.Path(__file__).parent / "fillers.txt"
    clean_path = included = None
    clean_all = False
    pos = []
    i = 0
    while i < len(args):
        if args[i] == "--lexicon":
            lex = pathlib.Path(args[i + 1]); i += 2
        elif args[i] == "--clean":
            clean_path = pathlib.Path(args[i + 1]); i += 2
        elif args[i] == "--include":
            included = args[i + 1]; i += 2
        elif args[i] == "--all":
            clean_all = True; i += 1
        else:
            pos.append(args[i]); i += 1

    core, soft = load_lexicon(lex)
    include_set = set()
    if included:
        include_set = {norm(x) for x in included.split(",") if x.strip()}

    matched = with_cuts(match_fillers(toks, core, soft), toks)
    for m in matched:
        if m["tier"] == "soft" and m["text"] in include_set:
            m["tier"] = "soft-approved"
    gaps = dead_air(toks)

    marked = set()
    if clean_path:
        for m in matched:
            t = m["tier"]
            if t == "core" or t == "soft-approved" or (clean_all and t in ("soft", "stutter")):
                marked.add((m["segment"], m["word"]))
        clean_path.write_text(json.dumps(clean_segments(segments, marked), indent=1))

    out = pathlib.Path(pos[1]) if len(pos) > 1 else src.with_suffix(".fillers.json")
    stats = {
        "words": len(toks),
        "core": sum(m["tier"] == "core" for m in matched),
        "soft": sum(m["tier"] in ("soft", "soft-approved") for m in matched),
        "stutters": sum(m["tier"] == "stutter" for m in matched),
        "dead_air_gaps": len(gaps),
        "dead_air_seconds": round(sum(g["duration"] for g in gaps), 1),
    }
    out.write_text(json.dumps({
        "source": src.name,
        "fillers": matched,
        "dead_air": gaps,
        "stats": stats,
    }, indent=1))

    by_entry = {}
    for m in matched:
        if m["tier"] in ("soft", "soft-approved"):
            by_entry[m["text"]] = by_entry.get(m["text"], 0) + 1
    s = stats
    print(f"# {s['core']} core, {s['soft']} soft, {s['stutters']} stutters "
          f"in {s['words']} words -> {out}")
    print(f"# dead air: {s['dead_air_gaps']} gaps, {s['dead_air_seconds']} s")
    if by_entry:
        print("# soft (decide each one): "
              + ", ".join(f"{k} x{v}" for k, v in sorted(by_entry.items(),
                                                        key=lambda kv: -kv[1])))
    print("# cut ranges are ROUGH — measure every boundary with cutpoints.py")
    if clean_path:
        print(f"# clean transcript (planning only): {clean_path}")


if __name__ == "__main__":
    main()
