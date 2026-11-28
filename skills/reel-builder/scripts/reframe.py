#!/usr/bin/env python3
"""Measure the face and derive the layout numbers — the automated version
of the skill's step-7 'worst-case hair top and chin bottom' ritual.

Samples the KEPT ranges of the source at ~1 fps, finds the face with
MediaPipe FaceLandmarker (forehead 10, chin 152, cheeks 234/454), builds a
worst-case face envelope per range, then:

  portrait sources  -> maximal fit scale + pad so the face clears the
                       reserved bands (top UI / bottom caption zone) —
                       the numbers that used to come from eyeballing tiles
  landscape sources -> a 9:16 crop window around the face (static when the
                       envelope fits, per-segment crops when the subject
                       moves), full-bleed fill; band violations become
                       warnings, not errors

Everything lands in layout.json (or back into plan.json with --into).
FaceLandmarker misses some frames? That's fine — only >= 3 detections per
range are required; below that the script refuses and you fall back to the
manual tile measurement, which stays the verification pass either way.

    usage: reframe.py <plan.json> [layout.json]
           [--gap 40] [--top 250] [--bottom 400]   # reserved bands, out px
           [--hair 0.35] [--chin 0.10]              # margins, face-height
           [--sample-fps 1] [--into]                # also patch plan.json

Run with the reel-tools venv python (needs mediapipe + PyAV; see setup.sh):
    ~/.local/share/reel-tools/venv/bin/python reframe.py plan.json layout.json
"""
import json
import pathlib
import sys

import numpy as np

MODEL = pathlib.Path.home() / ".local/share/reel-tools/models/face_landmarker.task"
# mediapipe FaceLandmarker mesh indices: forehead top centre, chin bottom,
# left / right cheek extremes
FOREHEAD, CHIN, CHEEK_L, CHEEK_R = 10, 152, 234, 454
MIN_DETECTIONS = 3


def even(n):
    v = int(round(n)) // 2 * 2
    return v  # 0 is legal (crop offsets); dimensions passed here are >= 2


def load_landmarker():
    if not MODEL.exists():
        raise SystemExit(
            f"model missing: {MODEL}\n"
            "install with: curl -sSL -o ~/.local/share/reel-tools/models/"
            "face_landmarker.task https://storage.googleapis.com/mediapipe-models"
            "/face_landmarker/face_landmarker/float16/1/face_landmarker.task\n"
            "or measure manually from frame tiles (SKILL step 7) and write\n"
            "video_area into the plan yourself.")
    try:
        import mediapipe as mp
        from mediapipe.tasks.python import vision
    except ImportError:
        raise SystemExit(
            "mediapipe not installed in the venv —\n"
            "  ~/.local/share/reel-tools/venv/bin/pip install mediapipe\n"
            "or measure manually from frame tiles (SKILL step 7).")
    opts = vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(MODEL)),
        running_mode=mp.tasks.vision.RunningMode.IMAGE, num_faces=1)
    return mp, vision, vision.FaceLandmarker.create_from_options(opts)


def sample_frames(src, ranges, sample_fps):
    """Decode only the kept ranges (seek to each), ~1 frame per sample step.
    Yields (t_seconds, rgb ndarray)."""
    import av
    container = av.open(str(src))
    stream = container.streams.video[0]
    src_fps = float(stream.average_rate or 30)
    tb = float(stream.time_base)
    for a, b in ranges:
        try:
            container.seek(int(max(0.0, a - 0.5) / tb), stream=stream,
                           backward=True)
        except Exception:
            pass
        last = -1e9
        for frame in container.decode(stream):
            t = float(frame.time) if frame.time is not None else 0.0
            if t >= b:
                break
            if t < a:
                continue
            if t - last < 1.0 / sample_fps:
                continue
            last = t
            arr = frame.to_ndarray(format="rgb24")
            yield t, np.ascontiguousarray(arr), src_fps


def fit_scale(sw0, sh0, face_t, face_b, W, H, top, bottom, gap, matte):
    """Maximal scale so the face (at [face_t, face_b] in virtual-source px)
    clears the reserved bands, with the whole video inside the canvas.
    matte: cap the scale to a fraction of full-bleed so cards/captions sit
    on background instead of on the subject (the skill's ~86-90% rule).
    Returns (k, pad_y, gaps) or None."""
    def window(k):
        lo = max(0.0, top + gap - face_t * k)
        hi = min(H - sh0 * k, H - bottom - gap - face_b * k)
        return lo, hi

    k_lo, k_hi = 0.0, matte * min(W / sw0, H / sh0)
    if window(k_hi)[0] > window(k_hi)[1]:
        # walk k down until the pad window opens
        for _ in range(60):
            mid = (k_lo + k_hi) / 2
            lo, hi = window(mid)
            if lo <= hi:
                k_lo = mid
            else:
                k_hi = mid
    k = k_hi if window(k_hi)[0] <= window(k_hi)[1] else k_lo
    lo, hi = window(k)
    if lo > hi:
        return None
    pad_y = (lo + hi) / 2.0
    return k, pad_y, (face_t * k + pad_y - top,
                      (H - bottom - gap) - (face_b * k + pad_y))


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    gap, top, bottom = 40.0, 250.0, 400.0
    hair, chin_m = 0.35, 0.10
    sfps = 1.0
    into = False
    style, matte = "matte", 0.88
    pos = []
    i = 0
    while i < len(args):
        if args[i] == "--gap":
            gap = float(args[i + 1]); i += 2
        elif args[i] == "--top":
            top = float(args[i + 1]); i += 2
        elif args[i] == "--bottom":
            bottom = float(args[i + 1]); i += 2
        elif args[i] == "--hair":
            hair = float(args[i + 1]); i += 2
        elif args[i] == "--chin":
            chin_m = float(args[i + 1]); i += 2
        elif args[i] == "--sample-fps":
            sfps = float(args[i + 1]); i += 2
        elif args[i] == "--style":
            style = args[i + 1]; i += 2
        elif args[i] == "--matte":
            matte = float(args[i + 1]); i += 2
        elif args[i] == "--into":
            into = True; i += 1
        else:
            pos.append(args[i]); i += 1

    plan = json.loads(pathlib.Path(pos[0]).read_text())
    src = pathlib.Path(plan["source"])
    ranges = [tuple(s["src"]) for s in plan["segments"]]

    global landmarker, mp
    mp, vision, landmarker = load_landmarker()

    import av
    with av.open(str(src)) as container:
        vstream = container.streams.video[0]
        src_w, src_h = vstream.codec_context.width, vstream.codec_context.height

    notes = []
    per_range = {}
    for a, b in ranges:
        tops, bots, lefts, rights, misses = [], [], [], [], 0
        for t, arr, _ in sample_frames(src, [(a, b)], sfps):
            res = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB,
                                             data=arr))
            if not res.face_landmarks:
                misses += 1
                continue
            lm = res.face_landmarks[0]
            fy = lambda ix: lm[ix].y * arr.shape[0]
            fx = lambda ix: lm[ix].x * arr.shape[1]
            forehead_y, chin_y = fy(FOREHEAD), fy(CHIN)
            face_h = max(1.0, chin_y - forehead_y)
            tops.append(forehead_y - hair * face_h)
            bots.append(chin_y + chin_m * face_h)
            lefts.append(fx(CHEEK_L))
            rights.append(fx(CHEEK_R))
        if len(tops) < MIN_DETECTIONS:
            raise SystemExit(
                f"range [{a},{b}]: only {len(tops)} face detections "
                f"({misses} misses) — measure manually from frame tiles "
                "(SKILL step 7) and write video_area yourself.")
        per_range[f"{a:.2f}-{b:.2f}"] = {
            "top": round(min(tops), 1), "bottom": round(max(bots), 1),
            "left": round(min(lefts), 1), "right": round(max(rights), 1),
            "detections": len(tops), "misses": misses}
        notes.append(f"[{a:.1f}-{b:.1f}] face envelope "
                     f"y {min(tops):.0f}..{max(bots):.0f}, "
                     f"x {min(lefts):.0f}..{max(rights):.0f} "
                     f"({len(tops)} of {len(tops) + misses} frames)")

    # worst case over ALL kept ranges drives the layout
    T = min(r["top"] for r in per_range.values())
    B = max(r["bottom"] for r in per_range.values())
    L = min(r["left"] for r in per_range.values())
    R = max(r["right"] for r in per_range.values())
    W, H = plan["canvas"]["w"], plan["canvas"]["h"]
    portrait = src_h >= src_w * 1.05
    segments_crop = None

    if portrait:
        fit = fit_scale(src_w, src_h, T, B, W, H, top, bottom, gap,
                        matte if style == "matte" else 1.0)
        if fit is None:
            raise SystemExit("no scale satisfies the reserved bands — "
                             "adjust --top/--bottom/--gap")
        k, pad_y, gaps = fit
        w, h = even(src_w * k), even(src_h * k)
        x, y = even((W - w) / 2), even(pad_y)
        area = {"w": w, "h": h, "x": x, "y": y}
        notes.append(f"portrait fit: scale {k:.3f} -> {w}x{h} at ({x},{y}); "
                     f"card gap {gaps[0]:.0f}px, caption gap {gaps[1]:.0f}px")
    else:
        cw = even(min(src_w, src_h * 9 / 16))
        margin = 0.15 * cw
        if R - L + 2 * margin <= cw:
            x = min(max((L + R) / 2 - cw / 2, 0), src_w - cw)
            # the crop must ship even for a STATIC window — full-bleed video_area
            # only makes sense if the assembler actually crops to the window
            segments_crop = [[even(x), 0, even(cw), even(src_h)]
                             for _ in ranges]
            notes.append(f"landscape: static 9:16 window x={x:.0f} "
                         f"(w {cw}) covers face x {L:.0f}..{R:.0f}")
        else:
            crops = []
            for a, b in ranges:
                r = next(v for key, v in per_range.items()
                         if key.startswith(f"{a:.2f}"))
                cx = (r["left"] + r["right"]) / 2
                crops.append([even(min(max(cx - cw / 2, 0), src_w - cw)),
                              0, even(cw), even(src_h)])
            segments_crop = crops
            jumps = [round(crops[i + 1][0] - crops[i][0])
                     for i in range(len(crops) - 1)
                     if abs(crops[i + 1][0] - crops[i][0]) > 0.2 * cw]
            if jumps:
                notes.append(f"WARNING crop jumps at junctions {jumps} — "
                             "a dip transition there hides the jump")
            x = crops[0][0]
            notes.append(f"landscape: per-segment 9:16 windows (w {cw}) — "
                         f"face x {L:.0f}..{R:.0f} too wide for one window")
        # full-bleed fill of the window; y is unchanged by a horizontal crop
        k = W / cw
        if T * k < top + gap or B * k > H - bottom - gap:
            notes.append(f"WARNING full-bleed fill puts the face "
                         f"y {T * k:.0f}..{B * k:.0f} vs bands "
                         f"{top:.0f}/{H - bottom:.0f} — overlays may cover it")
        area = {"w": even(W), "h": even(H), "x": 0, "y": 0}

    layout = {
        "source": src.name,
        "source_px": [src_w, src_h],
        "orientation": "portrait" if portrait else "landscape",
        "video_area": area,
        "segments_crop": segments_crop,
        "bands": {"top": top, "bottom": bottom, "gap": gap},
        "face_envelopes": per_range,
        "notes": notes,
    }
    out = pathlib.Path(pos[1]) if len(pos) > 1 else pathlib.Path("layout.json")
    out.write_text(json.dumps(layout, indent=1))
    for n in notes:
        print("#", n)
    print(f"# layout -> {out}"
          + (" (+ plan.json patched)" if into else ""))

    if into:
        plan["video_area"] = area
        if segments_crop:
            for seg, crop in zip(plan["segments"], segments_crop):
                seg["crop"] = crop
        elif "crop" in json.dumps(plan):
            for seg in plan["segments"]:
                seg.pop("crop", None)
        pathlib.Path(pos[0]).write_text(json.dumps(plan, indent=1))


if __name__ == "__main__":
    main()
