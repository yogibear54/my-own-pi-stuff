#!/usr/bin/env python3
"""Turn rough cut boundaries into MEASURED ones.

Whisper reports a word's start at its vowel, so cutting on a reported
timestamp clips the leading consonant — "So" becomes "o", "but" becomes
"ut". This script scans a 10 ms RMS envelope of the audio and, for each
requested boundary, reports the quietest 120 ms window: cut there.

    usage: cutpoints.py <audio.wav> <sec> <sec> ...     (rough boundaries)

Output, one line per boundary:
    7.40  -> cut at 7.24  (window rms 0.0145)

Run with the reel-tools venv python (needs numpy):
    ~/.local/share/reel-tools/venv/bin/python cutpoints.py audio.wav 0.98 7.40 ...
"""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import wave


def find_ffmpeg():
    for cand in (os.environ.get("REEL_FFMPEG"),
                 os.path.expanduser("~/.local/share/reel-tools/bin/ffmpeg"),
                 shutil.which("ffmpeg")):
        if cand and pathlib.Path(cand).exists():
            return cand
    raise SystemExit("ffmpeg not found — run this skill's setup.sh, or set REEL_FFMPEG")


def envelope(ff, src):
    """(sample_rate, rms per 10ms hop) of the audio."""
    tmp = pathlib.Path(tempfile.mkdtemp()) / "a.wav"
    subprocess.run([ff, "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
                    "-c:a", "pcm_s16le", str(tmp)], check=True, capture_output=True)
    import numpy as np
    w = wave.open(str(tmp), "rb")
    sr = w.getframerate()
    a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    hop = int(sr * 0.01)
    rms = [float((a[i * hop:(i + 1) * hop] ** 2).mean()) ** 0.5 for i in range(len(a) // hop)]
    tmp.unlink()
    return rms


def quietest(rms, lo, hi, win=12):
    """Quietest 120 ms window (win hops of 10 ms) inside [lo, hi] seconds."""
    lo_i, hi_i = int(lo * 100), int(hi * 100)
    best = None
    for i in range(max(0, lo_i), max(lo_i + 1, hi_i - win)):
        seg = rms[i:i + win]
        if len(seg) < win:
            break
        m = max(seg)
        if best is None or m < best[0]:
            best = (m, i)
    return best[0], best[1] / 100.0


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    src = sys.argv[1]
    rough = [float(x) for x in sys.argv[2:]]
    ff = find_ffmpeg()
    rms = envelope(ff, src)
    duration = len(rms) / 100.0
    print(f"# audio {duration:.2f}s, boundaries requested: {rough}")
    for t in rough:
        # cut-ins search slightly before the word; cut-outs slightly after
        lo, hi = (t - 0.16, t + 0.02) if t < duration / 2 else (t, t)
        m, st = quietest(rms, max(0, t - 0.20), min(duration - 0.12, t + 0.20))
        flag = "" if m < 0.02 else "   # NOT SILENT — speech here; do not cut"
        print(f"  {t:7.2f} -> cut at {st:6.2f}  (rms {m:.4f}){flag}")


if __name__ == "__main__":
    main()
