---
name: reel-builder
description: Build an Instagram Reel (or YouTube Shorts / TikTok) from a talking-head video — transcript-driven cutting, filler-word cleanup, ranked candidate segments, burnt-in brand captions, headline banners, cover card, feed-post stills, and platform caption exports. Use when the user wants to cut, caption, or assemble a short vertical video for social, or asks for reel captions/covers.
---

# Reel builder

Turn a raw talking-head video into a finished vertical reel with burnt-in
captions, headline cards, a cover, and a ready-to-paste caption — cutting
only what the user wants to keep. The technique renders every graphic in
Chrome at exact pixel sizes in the brand's own type (never ffmpeg-drawn
text, never libass), so captions and cards match the brand instead of a
fallback font.

**Reference implementation** (proven end-to-end, adapt rather than rewrite):
`~/Projects/lotus-creations.com/_PROJECTS/condofor.sale/website/condofor.sale/tools/build-ig-reel.py`
and `tools/build-ig-what-is.py`. They encode every rule below as working code.

## Setup (once per machine)

```bash
~/.pi/agent-git/skills/reel-builder/scripts/setup.sh
```

Installs into `~/.local/share/reel-tools/`: static ffmpeg, a venv with
faster-whisper + numpy (run the python scripts with
`~/.local/share/reel-tools/venv/bin/python`). Scripts also accept
`REEL_FFMPEG=/path/to/ffmpeg`. Brand-rendered graphics additionally need
system Chrome + `pip install playwright`. Auto-reframe additionally needs
mediapipe + the face model — setup installs them best-effort; without
them reframe.py refuses and the manual tile measurement below applies.

## Inputs to gather first

1. **Source video path** (any resolution; expect to upscale).
2. **What to keep** — the user chooses segments from the transcript (step 4),
   with filler cleanup (step 2) and ranked candidates (step 3) as input.
   Never decide the cut unilaterally beyond obvious dead air.
3. **Brand spec** — fonts + colour tokens. If the project has a design system
   (e.g. `design-system.md`) read it; self-hosted `.woff2` files render via
   `file://` URLs in Chrome. No brand spec → ask for fonts/colours or use a
   clean default (a serif display + a humanist sans + a mono for labels).
4. **Target length** (default: tightest honest cut) and any headline/banner
   beats the user wants called out.

## Workflow

### 1. Transcribe

```bash
~/.local/share/reel-tools/venv/bin/python <skill>/scripts/transcribe.py src.mp4 words.json
```

Gives per-segment text plus **word-level timestamps** — the input for both
the cut plan and the caption timing. Non-English sources: `--language es`
switches to the multilingual model (downloads on first use); `--task
translate` yields English text from foreign speech. Caveat: fillers.txt
and the segments.py hook markers are English-centric — skip the filler
pass on non-English reels and weight the agent's ranking over the marker
flags.

### 2. Filler & dead-air pass

```bash
~/.local/share/reel-tools/venv/bin/python <skill>/scripts/fillers.py words.json fillers.json --clean clean.json
```

- `fillers.json` lists every hit with a rough cut range and context. Tiers:
  **core** (um, uh, hmm — hesitation sounds, safe anywhere), **soft**
  ("like", "you know" — can carry meaning), **stutter** (same word twice in
  a row — "never never" may be emphasis). NEVER auto-apply: show the user
  the list with contexts and let them decide each soft/stutter entry, then
  re-run with `--include "like,you know"` (approved softs) and/or `--all`
  (soft + stutters) to regenerate `clean.json`. `clean.json` is a PLANNING
  transcript — its word timings are unchanged; only the cut list edits audio.
- **Whisper's VAD often swallows pure hesitation sounds** — a source can
  transcribe with zero um/uh even when the speaker says them. The pass
  catches what's transcribed; audible-but-untranscribed fillers are found
  by ear in QA, not here.
- Dead air: inter-word gaps > 0.6 s. A cut inside a gap is safe by
  construction, but measure both edges anyway — whisper word ends often sit
  inside trailing speech.
- Every filler cut range is ROUGH. Measure BOTH edges with `cutpoints.py`
  (step 4 boundary rule); if either edge reports NOT SILENT, drop that
  filler cut — the neighbouring word onset is live.

### 3. Candidates — ranked proposals (long sources)

```bash
~/.local/share/reel-tools/venv/bin/python <skill>/scripts/segments.py clean.json candidates.json --audio src.mp4
```

Chops the cleaned transcript into 15–60 s candidates at breath groups, each
with a hook line, topic words, hook markers (question / number / claim /
second-person) and RMS energy (`--audio`). Rank them YOURSELF — hook
strength, story completeness, payoff — and present the ranked list; the
USER still picks. Short sources can skip this step. `hook` is the verbatim
first line and may be mid-sentence — read `text` before judging.

MULTIPLE reels from one source: transcribe/fillers/candidates run ONCE;
the user picks N stories; render graphics and write one plan per story,
then `scripts/batch.py plan-*.json --exports --srt captions.srt` runs
reframe → pacing → assemble → qa_audio → exports for every plan with
per-reel failure isolation and a summary table.

### 4. Cut plan — WITH the user

Show the user a timestamped transcript (segment list, `[start → end] text`)
of `clean.json` — with approved fillers already proposed as drops, and any
step-3 candidate picks marked — and let them confirm keep / drop / trim.
Then apply these rules yourself:

- **Cut boundaries are MEASURED, never taken from the transcript.** Whisper
  reports a word's start at its vowel; cutting there clips the leading
  consonant ("So" → "o"). For every boundary, run
  `scripts/cutpoints.py audio.wav <rough-times>` — it finds the quietest
  120 ms window around each point on a 10 ms RMS envelope. Cut there.
- **Cut-outs keep ~0.2 s of trailing silence** so a line doesn't sound
  truncated — measured in the SOURCE, not assumed from whisper: a recording's
  final word can carry a sibilant/breath tail far past whisper's word-end
  (measured: 0.4 s past it; the reel then chopped mid-decay at file end and
  transcription QA still passed — energy must DECAY TO SILENCE before the
  last segment's out-point, so envelope the tail).
- **No-silence joins must stay one audio segment.** If two adjacent
  sentences have no pause between them (verify with cutpoints — it flags
  "NOT SILENT"), keep them as one segment and switch the headline card
  mid-segment instead. Cutting inside continuous speech always clips a word.
- **Every cut-in must land exactly on a word onset** in the kept text;
  every cut-out on the last kept word's end + tail. Verify programmatically.
- **Retention beats (P3):** with the user, mark punch-ins — emphasis words
  to zoom on (1.08–1.12×, hold 2–4 s, anchored at the MEASURED onset,
  visual-only, audio untouched) — and topic jumps worth a dip transition
  (~6 frames each side, assemble.py implements it; hard cuts stay the
  default, and never crossfade speech). Aim for a visual change every
  1.5–3 s; `pacing.py plan.json` audits it before any render.
- **B-roll question (P5):** after the cut plan, ask: any line that would
  benefit from a cutaway? Sourcing order: (a) user-supplied images/clips,
  (b) stock the user approves, (c) AI-generated stills via the image-gen
  skill as FALLBACK. Record as the segment's `broll` — mode `full`
  (cutaway: video replaced, voice keeps playing; optional src-time
  at/until window) or mode `pip` (picture-in-picture window, needs
  at/until). Schema in assemble.py's docstring. The b-roll has a job:
  show the point being made, never decorate.

### 5. Timeline

Map every kept word onto the OUTPUT timeline: `out = card_seconds +
Σ(previous segment durations) + (word.src - segment.src)`. Everything
downstream (captions, cards) hangs off this timeline. The output total =
opening-card seconds + Σ segment durations, and must match the final
encode's `-t` exactly.

### 6. Graphics — rendered in Chrome as transparent PNGs

One HTML template per graphic, brand tokens substituted in, screenshotted
at exact size with `omit_background=True` (transparent) or opaque for
full-bleed cards. Chrome flags: `--allow-file-access-from-files` (so
`file://` fonts/images load from a data-URL page), `--font-render-hinting=none`,
`--force-color-profile=srgb`. `device_scale_factor=1`; output pixel size =
viewport size.

**The four graphics:**

- **Caption pills** — burnt-in subtitles. 4–6 words or ≤46 chars per chunk;
  bold sans, high contrast on a ~90%-opaque pill; the key phrase of each
  chunk in an accent colour (resolve accent marks against the SEGMENT's word
  indices so a phrase straddling two captions stays marked in both).
  Chunk by sentence first; never split a sentence that fits; nudge splits
  onto commas; carry each word's segment-index with it (losing indices
  misplaces the highlights).
- **Headline cards / banners** — a full-width card at the top carrying the
  brand mark + eyebrow + a short headline. One per beat, changing on the
  transcript beats the user wants called out. A card can change mid-audio-
  segment (the audio and the card are independent tracks).
- **Cover card** — the reel's first ~2.5 s AND the uploaded cover image, one
  composition serving both. Full-bleed still or designed frame with the
  headline; keep content crop-safe (see safe zones).
- **Static illustration cards / stills** — on request: (a) designed
  full-frame cards that appear between segments (bumpers), (b) exported
  stills at chosen timestamps for feed posts (grab at `-ss <t>` frame-accurate,
  at native pixels — never upscale a still beyond the source), (c) if the
  user wants AI-generated illustrations, use the image-gen skill separately.

- **Pop-ups & progress bar** — pop-ups (emoji + short label) bounce in via
  `scripts/popup_frames.py`: a Chrome-rendered numbered frame sequence;
  after the frames end, overlay repeats the last frame, so it bounces in
  and holds for free. The progress bar needs no asset — assemble.py draws
  it with two drawboxes (track + fill tracking t/total).

**The substitution-order trap:** if the HTML uses shared CSS injected via
tokens (`__FONTS__`, `__BASE__`), expand those FIRST — the shared CSS itself
contains colour tokens, and substituting it after the token loop leaves
`color:__INK__` unresolved in the stylesheet. Symptoms: black text,
invisible ink. (Bug cost a full debug cycle once.)

### 7. Layout math — measure the face, then fit

**First pass: `scripts/reframe.py plan.json layout.json --into`.** It
samples the kept ranges (~1 fps, PyAV decode, MediaPipe FaceLandmarker:
forehead/chin/cheeks), builds the worst-case face envelope per range, and
emits `video_area` — portrait sources get the maximal matte fit (face
clears the bands at ~86–90% scale); landscape sources get a 9:16 crop
window around the face (per-segment crops when the subject moves),
full-bleed fill, with band-violation warnings. `--into` patches plan.json
including each segment's `crop`. Needs mediapipe + the face model; with
fewer than 3 detections per range it refuses and the manual path applies.

Fallback / verification — do not guess geometry. From ~1 fps frame tiles
of the kept ranges, find the
**worst-case hair top and chin bottom** in source pixels (people bob and
lean; the extremes decide). Then check the budget on the output canvas:

- Safe zones (1080×1920): top ~250 px (UI), bottom ~340–400 px (caption/
  username overlay; design content to end by ~y1670), right ~120 px rail
  (action buttons). Captions ~1450–1660 is the working band.
- card + face + caption + gaps must fit 250..1670. **They usually don't at
  full scale** — a webcam face at 2.26× is ~1000 px tall. The fix that
  works: scale the video to ~86–90%, pad onto the background colour, keep
  gaps ≥40 px at the measured extremes. Verify the four worst frames after
  building; iterate once if any element covers the face.

### 8. Assemble with ffmpeg

**Driver: `scripts/assemble.py plan.json`** — build a plan.json (schema in
its docstring: segments with measured cuts + punches, transitions, overlay
windows, popup sequences, progress bar, b-roll, opt-in music, SFX) and let
it emit + run the filter graph. For big plans (≥14 still overlays and ≥30 s)
it AUTO-STAGES — cut pass first, then ≤16-still overlay passes chained off
a CRF-16 intermediate with `-c:a copy`, last pass CRF 20 + faststart —
because one graph holding the cut branches AND ~40 looped-PNG inputs
swap-thrashes and gets OOM-killed on real-length reels (measured twice:
61 s × ~40 stalled at 58 s; 52 s × 39 was killed). Intermediates live in
`<out-dir>/_stages/` and are removed on success; a killed run leaves them
there — delete before retrying. If you hand-roll ffmpeg, stage it the same
way (tools/build-ig-reel-multilang.py is the worked example). It encodes
every rule below and the punch/transition/popup/b-roll/music machinery: punch windows become
per-segment video sub-branches (audio stays whole per segment); full-frame
b-roll swaps the branch to the b-roll input while the segment's voice
keeps playing; PiP windows overlay scaled; dips are fade-to-background on
the outgoing and incoming branches; an OPT-IN music bed loops under the
loudnorm'd voice with fades (fade-out ends 1 s before the end) and 4–8 dB
band-passed sidechain ducking — the sidechain MUST be band-passed
250 Hz–4 kHz: broadband room tone within a few dB of speech RMS keeps a
plain sidechain permanently engaged (measured 1.9 dB vs 5.9 dB); SFX mix
in after loudnorm via amix normalize=0. Run
`pacing.py plan.json` FIRST — pacing is fixed in the plan, not after a
render. The manual recipe remains the reference for what it does:

One `filter_complex` from the segments + PNG inputs:

```
[0:v]fps=30,trim=start=S:end=E,setpts=PTS-STARTPTS,
     scale=SW:SH:flags=lanczos,unsharp=5:5:0.5:5:5:0.0,
     pad=1080:1920:X:Y:color=0x…,setsar=1[vN];   # per segment
[0:a]aresample=48000,aformat=…,atrim=start=S:end=E,asetpts=PTS-STARTPTS[aN];
[card][sil][v0][a0][v1][a1]…concat=n=N+1:v=1:a=1[vcat][acat];   # + anullsrc for the card
[vcat][3]overlay=0:Y:enable='between(t,a,b)'[b0]; …             # cards, then captions
[vout]; [acat]loudnorm=I=-16:TP=-1.5:LRA=11[aout]
```

**Hard rules (each one cost a debug cycle once):**

- **`-t <total>` on the OUTPUT is mandatory.** `-loop 1` on a PNG input
  without an output bound encodes forever — a 6 s test once produced 1.25 GB
  before being killed.
- **Many looped-PNG inputs + the cut graph in ONE filter_complex OOMs on
  real-length reels** — stage it (assemble.py does this automatically; see
  its docstring). Do not "simplify" back to one graph.
- `-loop 1 -framerate 30` on EVERY PNG input (mismatched rates break timing).
- Strip the trailing `;` from every filter-graph segment (`;;` = "No such
  filter: ''").
- Log stderr to a file and print the tail on failure — the default
  `subprocess.run(check=True)` hides which filter failed.
- Upscale: `lanczos` + light `unsharp` (compare samples if unsure;
  nearest-neighbour is visibly blocky). Even output dimensions only
  (yuv420p): 1920−285 = 1635 is illegal, crop 284 → 1636.
- **`-r <fps>` on the OUTPUT is mandatory.** Filters like drawbox do not
  propagate frame_rate; with an unknown output rate ffmpeg's encoder path
  defaults to 25 fps and silently CFR-decimates the 30 fps timeline
  (586 frames in, 488 out — found in P3, cost a full debug cycle).
- Audio: the original voice stays the primary track (original audio
  outperforms trending audio for saves/shares over time). Music only when
  the USER supplies a licensed bed — assemble.py fades it (out ends 1 s
  before the end, never over the hook) and ducks it 4–8 dB under the
  voice; voice-only remains the default (takedown risk on trending beds).
  Then `loudnorm` on the voice.
- A shorter companion cut (e.g. 1080×1636) is one extra ffmpeg pass with
  `-vf crop=1080:1636:0:284 -c:a copy` off the finished file.
- Playwright is **async**: `await page.set_content / screenshot`. A missing
  await renders nothing and screenshots a blank page.

### 9. QA — both tracks

- **Pacing (before encoding):** `scripts/pacing.py plan.json` lists every
  visual change and flags static stretches > 4 s — fix them in the PLAN,
  not after a render.
- **Audio:** `scripts/qa_audio.py reel.mp4` re-transcribes the OUTPUT.
  Every line must be a whole sentence in order; any fragment means a cut
  clipped a word — re-measure that boundary. Transcription QA cannot catch a
  chopped FINAL word (the sentence still reads complete) — also verify the
  output's last speech energy decays to silence ~0.2 s before file end.
- **Visual:** tile ~20 scaled frames (`fps=1/3,scale=300:-1` →
  `tile=5x4`) and check: card never covers the head; captions never cover
  the chin; gold highlights land on the right words; the card's brand mark
  is legible on every background; cover crops survive 9:16 / 3:4 / 1:1
  (the 1:1 centre crop loses the footer — that's the right thing to lose);
  punch frames are actually zoomed (compare against the pre-punch frame);
  dip frames read as a clean flash to background; pop-ups legible where
  they sit; the progress bar reaches full width on the last frame.
- Fix by editing the script's constants/`CUTS`, never the MP4. Rebuild is
  ~1 minute.

### 10. Deliverables

1. `reel-1080x1920.mp4` (H.264 High, CRF ~20, 30 fps, AAC 48 kHz stereo,
   `-movflags +faststart`, ≤4 GB) + optional shorter-ratio v2.
2. `cover-1080x1920.jpg` (also the first frame of the video — the grid tile
   and the opening match by construction).
3. `captions.srt` — plain platform-caption track for native CC upload
   (`scripts/srt.py clean.json captions.srt`), riding alongside the
   burnt-in pills, never instead of them (burned + CC both).
4. **Caption text** — write it in the USER'S VOICE, not brand voice: the
   video is a person talking and the caption should sound like the same
   person. Reuse their spoken phrases; open with the observation, not the
   product name. Keep the mechanics: first line ≤125 chars (the mobile
   fold) with **→ link in bio** above it (caption links are NOT tappable —
   Mosseri, Aug 2026); the long URL past the fold for desktop/screenshot
   readers; **5 hashtags max** (IG cut the cap from 30 on 2025-12-18), all
   specific, none in the pinned comment; prices/claims exactly as the
   product states them (currency code form, discount always with its list
   fee). Plus **alt text** (no "image of" opener; concrete nouns) and a
   pinned comment (no hashtags).
5. Publishing notes: trial reels (72 h test to non-followers; professional
   account, 1k+ followers), a poll/Add-Yours sticker added in-app post-
   upload for engagement, and post order (reel → feed → story).
6. Platform exports — `scripts/exports.py plan.json reel.mp4 --out exports
   --srt captions.srt --annotate`: 1:1 / 4:5 / 3:4 grid crops off the
   MASTER (`-c:a copy`, never re-cut from source; anchors in
   `scripts/profiles.json`), one SRT serving every variant, and per-
   platform safe-zone QA frames — TikTok's bottom chrome (~500 px) is far
   deeper than Reels' (~420 px); check the annotated frames before
   publishing cross-platform.

## Platform facts (researched 2026-11-21 — re-verify before relying on them)

| Fact | Value | Source |
| --- | --- | --- |
| Canvas / ratio | 1080 × 1920, 9:16 | HopperHQ, Screensnap (Sep–Oct 2026) |
| Codec | H.264 + AAC, MP4/MOV, 30 fps, 4 GB max | Screensnap, Vidpal (2026) |
| Length | 90 s standard (up to 15 min some accounts); 15 s fully watched outranks 60 s at 20% retention | Screensnap; npprteam (Sep 2026) |
| Safe zones | top ~250 px, bottom ~340–400 px, right rail ~120 px; tightest of any IG surface | GrowCreator, CampaignSwift (2026) |
| Grid crop | covers designed at 1080 × 1920, cropped 3:4 in profile grid | Aragon, invideo (2026) |
| Burnt-in captions | best practice: bold, high-contrast, centre-third, word-timed; RNID recommends burned + CC both | OpusClip, Krumzi (2026) |
| Retention | first 3 seconds decide; slow build-ups (intros/pleasantries) are the top failure | OpusClip hook formulas; CreatorHouse (2026) |
| Interactive stickers | polls, quizzes, Add Yours work on Reels (added in-app, post-upload) | Metricool (2026) |
| Trial reels | 24–72 h non-follower test; auto-share on strong performance; needs public professional account 1k+ | Instagram @creators; PostFast (2026) |
| Audio | original audio outperforms trending for saves/shares long-term; trending boosts only ~48 h | Lilach Bullock (Sep 2026) |
| Caption field | caption text + on-screen text give a combined ranking signal | vsubtitle (2026) |
