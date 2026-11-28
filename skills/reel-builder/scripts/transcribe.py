#!/usr/bin/env python3
"""Word-level transcript of a video, as JSON.

Output: [{"start": .., "end": .., "text": "...",
          "words": [{"w": " word", "s": .., "e": ..}, ...]}, ...]

The words array is the input for caption timing and cut planning.

MULTI-LANGUAGE: default is the English-only model (small.en, fastest for
English talking heads). For other languages pass --language (ISO code:
es, fr, de, pt...) — this switches to the multilingual model, which is
somewhat slower and downloads on first use. --task translate yields
ENGLISH text from foreign speech; without it the transcript stays in the
source language. CAVEAT for non-English reels: fillers.txt and the
segments.py hook markers are English-centric — skip the filler pass and
weight the agent's ranking over the marker flags.

    usage: transcribe.py <video-or-audio> [out.json]
           [--language es] [--task transcribe|translate]

Run with the reel-tools venv python (it has faster-whisper + numpy):
    ~/.local/share/reel-tools/venv/bin/python transcribe.py clip.mp4 words.json
"""
import json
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


def decode_16k_mono(ff, src):
    """Whisper wants 16 kHz mono float PCM; decode via ffmpeg to a temp wav."""
    tmp = pathlib.Path(tempfile.mkdtemp()) / "a.wav"
    subprocess.run([ff, "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
                    "-c:a", "pcm_s16le", str(tmp)], check=True, capture_output=True)
    return tmp


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    language = task = None
    pos = []
    i = 0
    while i < len(args):
        if args[i] == "--language":
            language = args[i + 1]; i += 2
        elif args[i] == "--task":
            task = args[i + 1]; i += 2
        else:
            pos.append(args[i]); i += 1
    if task not in (None, "transcribe", "translate"):
        raise SystemExit("--task must be transcribe or translate")
    src = pathlib.Path(pos[0])
    out = pathlib.Path(pos[1]) if len(pos) > 1 else src.with_suffix(".words.json")

    ff = find_ffmpeg()
    wav = decode_16k_mono(ff, src)

    import numpy as np
    from faster_whisper import WhisperModel

    w = wave.open(str(wav), "rb")
    audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0

    # English-only model for plain English jobs; multilingual when a
    # language is given or translation is requested (downloads on first use)
    multilingual = bool(language) or task == "translate"
    model_name = "small" if multilingual else "small.en"
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    kwargs = dict(beam_size=5, vad_filter=True, word_timestamps=True)
    if language:
        kwargs["language"] = language
    if task:
        kwargs["task"] = task
    segments, info = model.transcribe(audio, **kwargs)
    if multilingual and not language:
        print(f"# detected language: {info.language} "
              f"({getattr(info, 'language_probability', 0):.2f})")
    result = []
    for s in segments:
        result.append({
            "start": round(s.start, 3), "end": round(s.end, 3),
            "text": s.text.strip(),
            "words": [{"w": x.word, "s": round(x.start, 3), "e": round(x.end, 3)}
                      for x in s.words],
        })
    out.write_text(json.dumps(result, indent=1))
    n_words = sum(len(r["words"]) for r in result)
    print(f"# model {model_name}" + (f", language {language}" if language else "")
          + (f", task {task}" if task else ""))
    print(f"{len(result)} segments, {n_words} words -> {out}")

    wav.unlink()


if __name__ == "__main__":
    main()
