"""Decode one HEIC/HEIF still to JPEG with the bundled ffmpeg.

Runs as a runtime-owned helper: the agent runtime spawns this file with the
bundled Python interpreter and passes a JSON request on stdin, so no model
source, shell or PATH lookup is involved. stdout carries one JSON object and
nothing else, because the caller parses it instead of scraping ffmpeg output.
"""

import json
import os
import subprocess
import sys


def fail(code, message):
    print(json.dumps({"ok": False, "error": {"code": code, "message": message}}))
    raise SystemExit(0)


def ffmpeg_executable():
    try:
        import imageio_ffmpeg
    except Exception:
        fail(
            "dependency-missing",
            "HEIC decoding needs the bundled imageio-ffmpeg wheel: install it into the "
            "runtime (pip install imageio-ffmpeg==0.6.0) or point SYNAX_PYTHON_RUNTIME at "
            "the staged runtime under python-runtime/",
        )
    try:
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as error:  
        fail("dependency-broken", f"bundled ffmpeg is unusable: {error}")


def main():
    try:
        request = json.load(sys.stdin)
    except Exception as error:
        fail("bad-request", f"request must be JSON: {error}")
    source = request.get("src")
    target = request.get("out")
    if not source or not target:
        fail("bad-request", "src and out are required")
    if not os.path.isfile(source):
        fail("missing-input", f"input file not found: {source}")
    ffmpeg = ffmpeg_executable()
    result = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-nostdin",
            "-y",
            "-i",
            source,
            "-frames:v",
            "1",
            "-update",
            "1",
            "-f",
            "image2",
            "-q:v",
            str(request.get("quality", 3)),
            target,
        ],
        capture_output=True,
        text=True,
        timeout=request.get("timeout", 60),
    )
    if result.returncode != 0 or not os.path.isfile(target) or os.path.getsize(target) == 0:
        lines = [line for line in (result.stderr or "").splitlines() if line.strip()]
        fail("decode-failed", lines[-1] if lines else "ffmpeg produced no image")
    print(json.dumps({"ok": True, "bytes": os.path.getsize(target)}))


main()
