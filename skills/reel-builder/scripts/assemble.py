#!/usr/bin/env python3
"""Plan-driven reel assembler: one ffmpeg run from a plan.json.

Encodes every retention feature from the plan — punch-in zooms, dip
transitions, static PNG overlays (cards/captions), popup frame sequences,
a progress bar, SFX — into ONE filter_complex, and enforces every hard
rule the manual recipe learned the expensive way:

  -t <total> on the OUTPUT (a looping PNG input otherwise encodes forever),
  -loop 1 -framerate on every still PNG (mismatched rates break timing),
  no trailing ';' in the graph ("No such filter: ''"),
  even dimensions everywhere (yuv420p), punch crop offsets even,
  lanczos + light unsharp upscale, loudnorm on the voice only,
  stderr logged to a file with the tail printed on failure,
  H.264 High CRF 20 30 fps + AAC 48 kHz stereo + +faststart.

  MEMORY: one filter_complex holding BOTH the cut graph (a branch per
  punch/b-roll segment) AND many looped-PNG overlay inputs swap-thrashes on
  real-length reels — 61 s × ~40 overlays stalled at 58 s, 52 s × 39 overlays
  was OOM-killed (both measured on a 62 GB machine). When the plan is big
  (≥14 still overlays/popups and ≥30 s, or count × seconds > 700) the script
  AUTO-STAGES: pass 1 is the cut (card + branches + progress bar + audio
  with loudnorm/music/sfx, CRF 16 intermediate, audio encoded once), then
  overlay passes chain ≤16 stills each off the intermediate with
  `-c:a copy`; the last pass re-encodes CRF 20 + +faststart. Intermediates
  live in <out-dir>/_stages and are deleted on success. If you hand-roll
  the ffmpeg recipe, stage it the same way (build-ig-reel-multilang.py is
  the worked example).

PLAN SCHEMA (times in seconds; "output time" 0 = first frame of the
opening card; punch times are SOURCE times, everything else output time):

{
  "source": "src.mp4", "out": "reel.mp4",
  "fps": 30, "bg": "071631",                     # hex, no '#'
  "canvas": {"w": 1080, "h": 1920},
  "video_area": {"w": 932, "h": 1658, "x": 74, "y": 250},  # fitted video,
                                      # from the step-7 layout measurement
  "opening_card": {"png": "cover.png", "seconds": 2.6},    # optional
  "segments": [
    {"src": [12.5, 40.0],                          # MEASURED boundaries
     "punches": [{"at": 18.2, "until": 21.0,       # source times; null
                  "zoom": 1.10}],                 #   until = to segment end
     "crop": [320, 0, 608, 1080],                 # optional, source px
                                                   # (reframe.py landscape)
     "broll": {"file": "cutaway.jpg",             # image or looped clip
               "mode": "full",                    # full = replace head video
               "at": 18.2, "until": 23.0}         #   optional src-time window
    }                                             # pip: needs at/until +
  ],                                              #   "pip": {w, x, y} (out px)
  "music": {"file": "bed.mp3",                    # OPT-IN: default is voice
            "volume_db": -12,                     #   only (see SKILL step 8)
            "fade_in_s": 0.5, "fade_out_s": 1.0,  # fades out before the end
            "duck": true, "duck_ratio": 8,
            "duck_threshold_db": -24, "release_ms": 250}
  "transitions": [{"junction": 1, "frames": 6}], # dip to bg between segment
                                      # j-1 and j (junction 0 = card->seg0)
  "overlays": [                                  # still PNGs, output times
    {"png": "cap_000.png", "x": 0, "y": 1460, "start": 2.6, "end": 5.1}],
  "popups": [                                    # frame sequences
    {"dir": "pop01", "pattern": "f%02d.png", "frames": 12, "fps": 30,
     "x": 600, "y": 700, "start": 12.3, "hold": null}],    # null = stay on
  "progress_bar": {"y": 1870, "h": 6, "color": "B8862F",
                   "track": "0A2347", "margin_x": 74},     # optional
  "sfx": [{"file": "whoosh.wav", "at": 43.2, "gain": 0.15, "dur": 1.0}],
  "loudnorm": {"I": -16, "TP": -1.5, "LRA": 11}
}

    usage: assemble.py <plan.json>

Run with the reel-tools venv python:
    ~/.local/share/reel-tools/venv/bin/python assemble.py plan.json
"""
import json
import pathlib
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


def even(n):
    v = int(n) // 2 * 2
    return v  # 0 is legal (crop offsets); dimensions passed here are >= 2


def zoom_dims(w, h, z):
    """Scaled w/h for a punch branch. The extra pixels come in multiples of
    4, so the centred crop offsets stay EVEN (yuv420p chroma alignment)."""
    dw = 4 * round(w * (z - 1.0) / 4.0)
    dh = 4 * round(h * (z - 1.0) / 4.0)
    return w + dw, h + dh


def run_ff(ff, cmd, log, fail_hint=""):
    """Run one ffmpeg pass; log stderr, print its tail on failure."""
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        pathlib.Path(log).write_text(r.stderr)
        tail = [ln for ln in r.stderr.splitlines() if ln.strip()][-25:]
        raise SystemExit(f"ffmpeg failed ({log}){fail_hint}:\n" + "\n".join(tail))
    if pathlib.Path(log).exists():
        pathlib.Path(log).unlink()


def stage_args(ff, fps, total, src_mp4, items, out_mp4, final):
    """One overlay pass: primary video + ≤16 still inputs, each enabled on
    its output-time window. Reference-proven chain (trim + setpts shift +
    eof_action=pass + repeatlast=0 + enable belt-and-braces) from
    build-ig-reel-multilang.py. Audio is copied — the cut pass already
    loudnorm'd it."""
    inputs = ["-i", str(src_mp4)]
    graph = []
    src, idx, n = "0:v", 1, 0
    for it in items:
        inputs += it["input"]
        lines = [g.format(idx=idx, src=src, n=n) for g in it["graph"]]
        graph += lines
        src = it["label"].format(n=n)
        idx += 1
        n += 1
    graph.append(f"[{src}]format=yuv420p[vout]")
    vcodec = (["-c:v", "libx264", "-preset", "medium", "-crf", "20"] if final
              else ["-c:v", "libx264", "-preset", "medium", "-crf", "16"])
    cmd = [ff, "-y", *inputs, "-filter_complex",
           ";".join(g.rstrip(";") for g in graph if g.strip()),
           "-map", "[vout]", "-map", "0:a?", "-c:a", "copy",
           "-t", f"{total:.3f}", "-r", str(fps),
           *vcodec, "-profile:v", "high", "-level", "4.1",
           "-pix_fmt", "yuv420p"]
    if final:
        cmd += ["-movflags", "+faststart"]
    cmd += [str(out_mp4)]
    return cmd


def branches(seg):
    """A segment's video as contiguous sub-branches: {a, b, zoom, broll}.
    zoom 1.0 outside punch windows; broll True inside a full-frame b-roll
    window (the b-roll input replaces the head video; punches inside it are
    ignored — there is no face to punch into). Audio is trimmed per SEGMENT,
    never per branch: cut boundaries and b-roll switches are visual-only."""
    s, e = seg["src"]
    punches = []
    for p in seg.get("punches", []):
        at, u = p["at"], p.get("until")
        u = e if u is None else min(u, e)
        if not (s <= at < u <= e):
            raise SystemExit(f"punch [{at},{u}] outside segment [{s},{e}]")
        punches.append((at, u, p.get("zoom", 1.10)))
    br = seg.get("broll") or {}
    bwin = None
    if br.get("mode") == "full":
        at = max(s, br.get("at", s))
        u = min(e, br.get("until", e))
        if at >= u:
            raise SystemExit(f"b-roll window [{at},{u}] empty in [{s},{e}]")
        bwin = (at, u)
    edges = sorted({s, e}
                   | {x for p in punches for x in (p[0], p[1])}
                   | (set(bwin) if bwin else set()))
    out = []
    for a, b in zip(edges, edges[1:]):
        zoom = 1.0
        for at, u, z in punches:
            if a >= at and b <= u:
                zoom = z
        out.append({"a": a, "b": b, "zoom": zoom,
                    "broll": bool(bwin and a >= bwin[0] and b <= bwin[1])})
    return out


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    plan = json.loads(pathlib.Path(sys.argv[1]).read_text())
    ff = find_ffmpeg()

    fps = plan.get("fps", 30)
    W = plan["canvas"]["w"]
    H = plan["canvas"]["h"]
    bg = plan["bg"].lstrip("#")
    va = plan["video_area"]                      # fitted video + pad position
    vw, vh, vx, vy = va["w"], va["h"], va["x"], va["y"]
    ln = plan.get("loudnorm", {"I": -16, "TP": -1.5, "LRA": 11})
    segs = plan["segments"]
    card = plan.get("opening_card")
    card_s = card["seconds"] if card else 0.0

    for seg in segs:
        if seg["src"][1] <= seg["src"][0]:
            raise SystemExit(f"empty segment {seg['src']}")

    total = card_s + sum(e - s for s, e in (x["src"] for x in segs))
    trans = {t["junction"]: t.get("frames", 6) for t in plan.get("transitions", [])}
    for j in trans:
        if not (0 <= j <= len(segs)):
            raise SystemExit(f"transition junction {j} out of range")

    # --- memory guard: big plan → staged encoding (see docstring) ---------
    n_stills = len(plan.get("overlays", [])) + len(plan.get("popups", []))
    staged = ((n_stills >= 14 and total >= 30.0) or n_stills * total > 700)
    work = pathlib.Path(plan["out"]).parent / "_stages"
    if staged:
        work.mkdir(exist_ok=True)

    inputs = ["-i", plan["source"]]
    graph = []
    vlabels, alabels = [], []
    idx = 1 + (2 if card else 0)              # 0 = source; card png + silence

    # --- opening card (also the cover) and its silence ---------------------
    # appended BEFORE b-roll inputs: the card graph hardcodes [1:v]/[2:a]
    if card:
        inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{card_s:.3f}",
                   "-i", card["png"],
                   "-f", "lavfi", "-t", f"{card_s:.3f}",
                   "-i", f"anullsrc=channel_layout=stereo:sample_rate=48000"]
        graph.append(f"[1:v]scale={W}:{H}:flags=lanczos,setsar=1,fps={fps},"
                     f"trim=duration={card_s:.3f},setpts=PTS-STARTPTS[card];")
        graph.append(f"[2:a]atrim=duration={card_s:.3f},asetpts=PTS-STARTPTS[sil];")
        vlabels.append("card")
        alabels.append("sil")

    # --- b-roll inputs (after the card, before overlays; running idx) ------
    broll_in = {}
    for i, seg in enumerate(segs):
        br = seg.get("broll")
        if not br:
            continue
        if br.get("mode") not in ("full", "pip"):
            raise SystemExit(f"segment {i}: b-roll mode must be full or pip")
        f = pathlib.Path(br["file"])
        if not f.exists():
            raise SystemExit(f"segment {i}: b-roll file missing: {f}")
        if br["mode"] == "pip" and (br.get("at") is None
                                    or br.get("until") is None):
            raise SystemExit(f"segment {i}: pip b-roll needs at/until (source s)")
        if staged and br["mode"] == "pip":
            continue                     # pip overlays are staged separately
        if f.suffix.lower() in (".jpg", ".jpeg", ".png"):
            inputs += ["-loop", "1", "-framerate", str(fps), "-i", str(f)]
        else:                                  # clip: loops if short (output
            inputs += ["-stream_loop", "-1", "-i", str(f)]   # -t bounds it)
        broll_in[i] = idx
        idx += 1

    # --- segment branches --------------------------------------------------
    # Video splits into punch sub-branches; audio stays whole per segment.
    # A dip transition fades the padded frame to the background colour on
    # the outgoing/incoming branch — visual-only, words stay intact.
    for i, seg in enumerate(segs):
        crop = ""
        if seg.get("crop"):
            cx, cy, cw0, ch0 = seg["crop"]
            crop = f"crop={even(cw0)}:{even(ch0)}:{even(cx)}:{even(cy)},"
        brs = branches(seg)
        for k, brn in enumerate(brs):
            a, b = brn["a"], brn["b"]
            fade = ""
            if k == 0 and i in trans and (i > 0 or card):
                d = min(trans[i] / fps, b - a)
                fade = f"fade=t=in:d={d:.3f}:color=0x{bg},"
            if k == len(brs) - 1 and (i + 1) in trans:
                d = min(trans[i + 1] / fps, b - a)
                fade += f"fade=t=out:st={b - a - d:.3f}:d={d:.3f}:color=0x{bg},"
            if brn["broll"]:
                # full-frame cutaway: the b-roll input replaces the head
                # video; the segment's voice branch keeps playing under it
                graph.append(
                    f"[{broll_in[i]}:v]fps={fps},trim=duration={b - a:.3f},"
                    f"setpts=PTS-STARTPTS,scale={vw}:{vh}:flags=lanczos,"
                    f"unsharp=5:5:0.5:5:5:0.0,{fade}"
                    f"pad={W}:{H}:{vx}:{vy}:color=0x{bg},setsar=1[v{i}_{k}];")
            else:
                punch = ""
                if brn["zoom"] != 1.0:
                    cw, ch = zoom_dims(vw, vh, brn["zoom"])
                    punch = (f"scale={cw}:{ch}:flags=lanczos,"
                             f"crop={vw}:{vh}:{(cw - vw) // 2}:{(ch - vh) // 2},")
                graph.append(
                    f"[0:v]fps={fps},trim=start={a:.3f}:end={b:.3f},setpts=PTS-STARTPTS,"
                    f"{crop}scale={vw}:{vh}:flags=lanczos,{punch}"
                    f"unsharp=5:5:0.5:5:5:0.0,{fade}"
                    f"pad={W}:{H}:{vx}:{vy}:color=0x{bg},setsar=1[v{i}_{k}];")
            vlabels.append(f"v{i}_{k}")
        s, e = seg["src"]
        graph.append(f"[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                     f"atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{i}];")
        alabels.append(f"a{i}")

    graph.append("".join(f"[{x}]" for x in vlabels)
                 + f"concat=n={len(vlabels)}:v=1:a=0[vcat];")
    graph.append("".join(f"[{x}]" for x in alabels)
                 + f"concat=n={len(alabels)}:v=0:a=1[acat];")

    # --- static overlays: cards, captions ----------------------------------
    # idx is the running input counter (source, card, b-roll already in)
    src = "vcat"
    for i, ov in enumerate([] if staged else plan.get("overlays", [])):
        inputs += ["-loop", "1", "-framerate", str(fps), "-i", ov["png"]]
        graph.append(f"[{src}][{idx}]overlay={ov['x']}:{ov['y']}:"
                     f"enable='between(t,{ov['start']:.3f},{ov['end']:.3f})'[ov{i}];")
        src = f"ov{i}"
        idx += 1

    # --- popup frame sequences (bounce-in rendered by popup_frames.py) -----
    for i, pp in enumerate([] if staged else plan.get("popups", [])):
        pat = pp.get("pattern", "f%02d.png")
        inputs += ["-framerate", str(pp.get("fps", fps)), "-start_number", "0",
                   "-i", str(pathlib.Path(pp["dir"]) / pat)]
        cond = (f"between(t,{pp['start']:.3f},{pp['start'] + pp['hold']:.3f})"
                if pp.get("hold") else f"gte(t,{pp['start']:.3f})")
        # after the sequence ends overlay repeats its last frame — bounce in,
        # then hold, for free
        graph.append(f"[{src}][{idx}]overlay={pp['x']}:{pp['y']}:"
                     f"enable='{cond}'[pp{i}];")
        src = f"pp{i}"
        idx += 1

    # --- b-roll PiP windows (voice keeps playing; the window shows the
    #     point being made; image or looped clip) ---------------------------
    for i, seg in enumerate([] if staged else segs):
        br = seg.get("broll")
        if not br or br.get("mode") != "pip":
            continue
        s = seg["src"][0]
        seg_out = card_s + sum(e2 - s2 for s2, e2 in
                               (x["src"] for x in segs[:i]))
        out_a = seg_out + (br["at"] - s)
        out_b = seg_out + (br["until"] - s)
        pip = br.get("pip", {})
        pw = even(pip.get("w", 560))
        px, py = pip.get("x", (W - pw) // 2), pip.get("y", 900)
        graph.append(f"[{broll_in[i]}:v]scale={pw}:-2[bpips{i}];")
        graph.append(f"[{src}][bpips{i}]overlay={px}:{py}:"
                     f"enable='between(t,{out_a:.3f},{out_b:.3f})'[bp{i}];")
        src = f"bp{i}"

    # --- progress bar: two drawboxes, fill width tracks t/total ------------
    pb = plan.get("progress_bar")
    if pb:
        mx, bw = pb.get("margin_x", 0), W - 2 * pb.get("margin_x", 0)
        graph.append(f"[{src}]drawbox=x={mx}:y={pb['y']}:w={bw}:h={pb['h']}:"
                     f"color=0x{pb['track'].lstrip('#')}@0.55:t=fill[pbt];")
        graph.append(f"[pbt]drawbox=x={mx}:y={pb['y']}:"
                     f"w='{bw}*min(1\\,t/{total:.3f})':h={pb['h']}:"
                     f"color=0x{pb['color'].lstrip('#')}@0.95:t=fill[pb];")
        src = "pb"

    graph.append(f"[{src}]format=yuv420p[vout];")

    # --- audio: loudnorm the voice, duck the opt-in music bed under it
    #     (voice-only remains the default), then lay SFX ---------------------
    graph.append(f"[acat]loudnorm=I={ln['I']}:TP={ln['TP']}:LRA={ln['LRA']}[aV];")
    mus = plan.get("music")
    if mus:
        if not pathlib.Path(mus["file"]).exists():
            raise SystemExit(f"music file missing: {mus['file']}")
        inputs += ["-stream_loop", "-1", "-i", mus["file"]]
        vol = 10 ** (mus.get("volume_db", -12.0) / 20)
        fi, fo = mus.get("fade_in_s", 0.5), mus.get("fade_out_s", 1.0)
        graph.append(
            f"[{idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
            f"atrim=duration={total:.3f},asetpts=PTS-STARTPTS,volume={vol:.4f},"
            f"afade=t=in:st=0:d={min(fi, total):.3f},"
            f"afade=t=out:st={max(0.0, total - fo):.3f}:d={min(fo, total):.3f}[mus];")
        idx += 1
    sfx = plan.get("sfx", [])
    if mus:
        # a label feeds exactly one consumer: split the voice so it can
        # drive the sidechain AND mix. The sidechain is BAND-PASSED first
        # (250 Hz-4 kHz): broadband room tone sits within a few dB of speech
        # RMS in typical webcam recordings and keeps a plain sidechain
        # permanently engaged (measured: plain = 1.9 dB duck, voice-band =
        # 3.9 dB with full release in pauses). threshold -24 dBFS + ratio 8
        # on the loudnorm'd voice lands the reduction in the researched
        # 4-8 dB band; ~250 ms release keeps it from pumping
        graph.append("[aV]asplit=2[avo][asc];")
        graph.append("[asc]highpass=f=250,lowpass=f=4000[ascf];")
        thr = 10 ** (mus.get("duck_threshold_db", -24.0) / 20)
        graph.append(f"[mus][ascf]sidechaincompress=threshold={thr:.4f}:"
                     f"ratio={mus.get('duck_ratio', 8)}:attack=20:"
                     f"release={mus.get('release_ms', 250)}:makeup=1[mduck];")
        mixes = "[avo][mduck]"
    else:
        mixes = "[aV]"
    if sfx:
        for k, s in enumerate(sfx):
            inputs += ["-i", s["file"]]
            ms = int(round(s["at"] * 1000))
            graph.append(f"[{idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                         f"atrim=duration={s.get('dur', 1.0):.3f},asetpts=PTS-STARTPTS,"
                         f"adelay={ms}:all=1,volume={s.get('gain', 0.15)}[s{k}];")
            mixes += f"[s{k}]"
            idx += 1
        nmix = (2 if mus else 1) + len(sfx)
        graph.append(f"{mixes}amix=inputs={nmix}:normalize=0[aout];")
    elif mus:
        graph.append(f"{mixes}amix=inputs=2:normalize=0[aout];")
    else:
        graph.append("[aV]anull[aout];")

    out_mp4 = plan["out"] if not staged else work / "_cut.mp4"
    cmd = [ff, "-y", *inputs, "-filter_complex",
           ";".join(g.rstrip(";") for g in graph if g.strip()),
           "-map", "[vout]", "-map", "[aout]",
           "-t", f"{total:.3f}",
           # -r is MANDATORY: filters like drawbox do not propagate frame_rate,
           # and with an unknown output rate ffmpeg's encoder path defaults to
           # 25 and silently CFR-decimates the 30fps timeline (cost a debug
           # cycle to find)
           "-r", str(fps),
           "-c:v", "libx264", "-preset", "medium",
           "-crf", "16" if staged else "20",
           "-profile:v", "high", "-level", "4.1", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"]
    if not staged:
        cmd += ["-movflags", "+faststart"]
    cmd += [str(out_mp4)]
    print(f"# {len(segs)} segments, {sum(len(branches(s)) for s in segs)} video branches, "
          f"{n_stills} still overlays, {len(sfx)} sfx, {total:.1f}s "
          f"-> {out_mp4}" + ("  [STAGED: memory guard]" if staged else ""))
    log = pathlib.Path(out_mp4).with_suffix(".ffmpeg.log")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        log.write_text(r.stderr)
        tail = [ln for ln in r.stderr.splitlines() if ln.strip()][-25:]
        raise SystemExit("ffmpeg failed (full stderr in " + str(log) + "):\n"
                         + "\n".join(tail))
    if log.exists():
        log.unlink()

    if staged:
        # pass 2..N — the stills, ≤16 per pass, chained off the cut
        # intermediate (CRF 16, audio already loudnorm'd and copied through)
        items = []
        for ov in plan.get("overlays", []):
            items.append({
                "input": ["-loop", "1", "-framerate", str(fps),
                          "-t", f"{ov['end'] - ov['start']:.3f}", "-i", ov["png"]],
                "graph": [f"[{{idx}}:v]trim=duration={ov['end'] - ov['start']:.3f},"
                          f"setpts=PTS-STARTPTS+{ov['start']:.3f}/TB[o{{n}}]",
                          f"[{{src}}][o{{n}}]overlay={ov['x']}:{ov['y']}:"
                          f"eof_action=pass:repeatlast=0:"
                          f"enable='between(t,{ov['start']:.3f},{ov['end']:.3f})'[s{{n}}]"],
                "label": "s{n}"})
        for pp in plan.get("popups", []):
            pat = pp.get("pattern", "f%02d.png")
            cond = (f"between(t,{pp['start']:.3f},{pp['start'] + pp['hold']:.3f})"
                    if pp.get("hold") else f"gte(t,{pp['start']:.3f})")
            items.append({
                "input": ["-framerate", str(pp.get("fps", fps)), "-start_number", "0",
                          "-i", str(pathlib.Path(pp["dir"]) / pat)],
                "graph": [f"[{{src}}][{{idx}}]overlay={pp['x']}:{pp['y']}:"
                          f"enable='{cond}'[p{{n}}]"],
                "label": "p{n}"})
        for i, seg in enumerate(segs):
            br = seg.get("broll")
            if not br or br.get("mode") != "pip":
                continue
            f = pathlib.Path(br["file"])
            if not f.exists():
                raise SystemExit(f"segment {i}: b-roll file missing: {f}")
            s = seg["src"][0]
            seg_out = card_s + sum(e2 - s2 for s2, e2 in
                                   (x["src"] for x in segs[:i]))
            out_a = seg_out + (br["at"] - s)
            out_b = seg_out + (br["until"] - s)
            pip = br.get("pip", {})
            pw = even(pip.get("w", 560))
            px, py = pip.get("x", (W - pw) // 2), pip.get("y", 900)
            inp = (["-loop", "1", "-framerate", str(fps), "-i", str(f)]
                   if f.suffix.lower() in (".jpg", ".jpeg", ".png")
                   else ["-stream_loop", "-1", "-i", str(f)])
            items.append({
                "input": inp,
                "graph": [f"[{{idx}}:v]scale={pw}:-2[bpips{{n}}]",
                          f"[{{src}}][bpips{{n}}]overlay={px}:{py}:"
                          f"enable='between(t,{out_a:.3f},{out_b:.3f})'[bp{{n}}]"],
                "label": "bp{n}"})

        CHUNK, cur = 16, str(out_mp4)
        for k in range(0, len(items), CHUNK):
            chunk = items[k:k + CHUNK]
            last = k + CHUNK >= len(items)
            dst = plan["out"] if last else work / f"_ov{k // CHUNK}.mp4"
            pass_log = pathlib.Path(dst).with_suffix(".ffmpeg.log")
            run_ff(ff, stage_args(ff, fps, total, cur, chunk, dst, final=last),
                   str(pass_log))
            print(f"# staged overlay pass {k // CHUNK + 1}: {len(chunk)} stills "
                  f"-> {dst}")
            if cur != str(out_mp4):
                pathlib.Path(cur).unlink()
            cur = str(dst)
        pathlib.Path(out_mp4).unlink(missing_ok=True)
        try:
            work.rmdir()
        except OSError:
            pass

    print(f"# done: {pathlib.Path(plan['out']).stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
