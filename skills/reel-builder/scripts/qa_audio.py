#!/usr/bin/env python3
"""QA a finished reel: transcribe the OUTPUT and print its sentences.

The point is to catch audio-edit damage — clipped word onsets at cut
boundaries, dropped syllables at joins — before upload. Read the output
and compare it against the planned keep-list: every sentence should be
intact and in order.

    usage: qa_audio.py <reel.mp4>

Run with the reel-tools venv python:
    ~/.local/share/reel-tools/venv/bin/python qa_audio.py reel.mp4
"""
import sys
import wave

from transcribe import find_ffmpeg, decode_16k_mono


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    ff = find_ffmpeg()
    wav = decode_16k_mono(ff, sys.argv[1])

    import numpy as np
    from faster_whisper import WhisperModel

    w = wave.open(str(wav), "rb")
    audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0

    model = WhisperModel("small.en", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(audio, beam_size=5, vad_filter=False)
    print(f"# output transcript of {sys.argv[1]} — every line should be a whole sentence:")
    for s in segments:
        print(f"  [{s.start:7.2f}] {s.text.strip()}")


if __name__ == "__main__":
    main()
