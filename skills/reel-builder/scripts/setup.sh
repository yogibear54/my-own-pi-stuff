#!/usr/bin/env bash
# One-time setup for the reel-builder skill.
# Installs into ~/.local/share/reel-tools/ (stable, outside the skill dir so
# the git repo stays clean). Idempotent — safe to re-run.
set -euo pipefail

BASE="$HOME/.local/share/reel-tools"
mkdir -p "$BASE/bin"

echo "== 1/3 ffmpeg =="
if [ -x "$BASE/bin/ffmpeg" ]; then
  echo "   already installed: $BASE/bin/ffmpeg"
else
  if command -v npx >/dev/null 2>&1; then
    echo "   installing ffmpeg-static via npm..."
    mkdir -p "$BASE/npmtmp" && cd "$BASE/npmtmp"
    [ -f package.json ] || npm init -y >/dev/null 2>&1
    npm install ffmpeg-static --silent
    cp node_modules/ffmpeg-static/ffmpeg "$BASE/bin/ffmpeg"
    chmod +x "$BASE/bin/ffmpeg"
  else
    echo "   downloading static build (johnvansickle)..."
    curl -sSL https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz \
      | tar -xJ -C "$BASE" --strip-components=1 --wildcards '*/ffmpeg'
    mv "$BASE/ffmpeg" "$BASE/bin/ffmpeg" 2>/dev/null || true
    chmod +x "$BASE/bin/ffmpeg"
  fi
  cd "$HOME"
fi
"$BASE/bin/ffmpeg" -version 2>&1 | head -1 | sed 's/^/   /'

echo "== 2/3 whisper venv (faster-whisper + numpy) =="
if [ -x "$BASE/venv/bin/python" ] && "$BASE/venv/bin/python" -c "import faster_whisper, numpy" 2>/dev/null; then
  echo "   already installed: $BASE/venv"
else
  python3 -m venv "$BASE/venv"
  "$BASE/venv/bin/pip" install --quiet --upgrade pip
  "$BASE/venv/bin/pip" install --quiet faster-whisper numpy av
  # faster-whisper pairs with a specific PyAV; upgrade av if the open() signature is old
  "$BASE/venv/bin/pip" install --quiet --upgrade av || true
  echo "   installed: $BASE/venv"
fi
"$BASE/venv/bin/python" -c "import faster_whisper, numpy" && echo "   imports OK"

echo "== 2.5/3 reframe: mediapipe + face model (best-effort) =="
if "$BASE/venv/bin/python" -c "import mediapipe" 2>/dev/null; then
  echo "   mediapipe already installed"
else
  "$BASE/venv/bin/pip" install --quiet mediapipe \
    && echo "   installed mediapipe" \
    || echo "   WARNING mediapipe install failed — reframe.py falls back to manual tile measurement"
fi
MODEL="$BASE/models/face_landmarker.task"
if [ -f "$MODEL" ]; then
  echo "   face model already downloaded"
else
  mkdir -p "$BASE/models"
  curl -sSL -o "$MODEL" \
    https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task \
    && echo "   face model downloaded" \
    || echo "   WARNING face model download failed — manual fallback applies"
fi

echo "== 3/3 Chrome + Playwright (brand-rendered graphics) =="
if python3 -c "import playwright" 2>/dev/null && [ -x /usr/bin/google-chrome ]; then
  echo "   already available"
else
  echo "   MISSING: needs system google-chrome and 'pip install playwright' (user scope)."
  echo "   The skill can still build reels with ffmpeg-drawn text, but brand-rendered"
  echo "   captions/cards require Chrome."
fi

cat <<EOF

Done. Use in commands:
  export REEL_FFMPEG="$BASE/bin/ffmpeg"      # or rely on the scripts' default
  PY="$BASE/venv/bin/python"                  # run the skill's python scripts with this
EOF
