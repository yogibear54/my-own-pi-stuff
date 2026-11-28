#!/usr/bin/env python3
"""Batch reel production: many reels from one source, ONE run.

The transcription/selection/graphics stages stay agent-driven (transcribe
once, candidates once, user picks N stories, brand graphics render per
reel). Everything after that is deterministic — this script runs it for N
plans in sequence, per-reel failure isolated (one broken plan never stops
the others):

  1. reframe.py <plan> --into      face measurement -> video_area/crops
  2. pacing.py <plan>              cadence audit (WARN only, plan decides)
  3. assemble.py <plan>            the one ffmpeg build
  4. qa_audio.py <reel>            re-transcription must be whole sentences
  5. exports.py <plan> <reel>      optional (--exports)

Prints a summary table at the end; exits non-zero only if EVERY reel
failed. Run the per-reel steps by hand for any reel marked FAIL.

    usage: batch.py <plan1.json> [<plan2.json> ...]
           [--exports] [--srt captions.srt] [--skip-reframe]

Run with the reel-tools venv python:
    ~/.local/share/reel-tools/venv/bin/python batch.py plans/*.json --exports
"""
import json
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).parent


def run_step(script, args, cwd):
    r = subprocess.run([sys.executable, str(HERE / script), *map(str, args)],
                       capture_output=True, text=True, cwd=cwd)
    return r.returncode, (r.stdout + r.stderr)


def main():
    raw = sys.argv[1:]
    if not raw:
        raise SystemExit(__doc__)
    srt = raw[raw.index("--srt") + 1] if "--srt" in raw else None
    args, skip = [], False
    for a in raw:
        if skip:
            skip = False
            continue
        if a == "--srt":
            skip = True
            continue
        if a.startswith("--"):
            continue
        args.append(a)
    cwd = pathlib.Path(args[0]).resolve().parent
    results = []
    for plan_path in args:
        p = pathlib.Path(plan_path)
        name = p.stem
        row = {"plan": name}
        try:
            plan = json.loads(p.read_text())
            out = pathlib.Path(plan["out"])
            row["reel"] = out.name
        except Exception as e:
            results.append({**row, "status": f"BAD PLAN: {e}"})
            continue

        if "--skip-reframe" not in raw:
            code, log = run_step("reframe.py", [p, "--into"], cwd)
            if code:
                results.append({**row, "status": f"REFRAME FAIL (see below)"})
                row["log"] = log
                continue

        code, log = run_step("pacing.py", [p], cwd)
        row["pacing"] = "WARN" if "TOO LONG" in log else "ok"

        code, log = run_step("assemble.py", [p], cwd)
        if code or not out.exists():
            results.append({**row, "status": "ASSEMBLE FAIL"})
            row["log"] = log[-1500:]
            continue
        row["size_kb"] = out.stat().st_size // 1024

        code, log = run_step("qa_audio.py", [out], cwd)
        qa_lines = [l for l in log.splitlines() if l.strip().startswith("[")]
        row["qa_lines"] = len(qa_lines)
        row["qa"] = log
        row["status"] = "ok"

        if "--exports" in raw:
            exp_args = [p, out, "--out", out.parent / f"{name}-exports"]
            if srt:
                exp_args += ["--srt", srt]
            code, log = run_step("exports.py", exp_args + ["--annotate"], cwd)
            row["exports"] = "ok" if code == 0 else "EXPORT FAIL"
        results.append(row)

    print("\n# ===== batch summary =====")
    failed = 0
    for r in results:
        status = r.get("status", "?")
        if "FAIL" in status or "BAD" in status:
            failed += 1
        print(f"# {r['plan']}: {status}"
              + (f" -> {r.get('reel')} ({r.get('size_kb')} KB)"
                 if r.get("size_kb") else "")
              + f"  qa {r.get('qa_lines', '-')} lines, pacing {r.get('pacing', '-')}"
              + (f", exports {r.get('exports')}" if r.get("exports") else ""))
        if "log" in r:
            print("  ---- log tail ----")
            for ln in r["log"].splitlines()[-12:]:
                print("  " + ln)
    total = len(results)
    print(f"# {total - failed}/{total} reels ok")
    if failed == total:
        sys.exit(1)


if __name__ == "__main__":
    main()
