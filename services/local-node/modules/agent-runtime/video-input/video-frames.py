"""Extract evenly spaced keyframe stills from a video with the bundled ffmpeg.

Runs as a runtime-owned helper: the agent runtime spawns this file with the
bundled Python interpreter and passes a JSON request on stdin, so no model
source, shell or PATH lookup is involved. Frames are written to `out_dir` as
JPEG files; stdout carries one JSON object and nothing else, because the caller
parses it instead of scraping ffmpeg diagnostics.
"""

import json
import os
import re
import subprocess
import sys

DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
FPS_RE = re.compile(r"(\d+(?:\.\d+)?)\s*fps")
DIMENSION_RE = re.compile(r"Video:.*?(\d{2,5})x(\d{2,5})")
AUDIO_RE = re.compile(r"Stream #\d+:\d+.*: Audio:")


def fail(code, message):
    print(json.dumps({"ok": False, "error": {"code": code, "message": message}}))
    raise SystemExit(0)


def ffmpeg_executable():
    try:
        import imageio_ffmpeg
    except Exception:
        fail(
            "dependency-missing",
            "video decoding needs the bundled imageio-ffmpeg wheel: install it into the "
            "runtime (pip install imageio-ffmpeg==0.6.0) or point SYNAX_PYTHON_RUNTIME at "
            "the staged runtime under python-runtime/",
        )
    try:
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as error:  
        fail("dependency-broken", f"bundled ffmpeg is unusable: {error}")


def run(args, timeout=120):
    return subprocess.run(
        args, capture_output=True, text=True, timeout=timeout, check=False
    )


def probe(ffmpeg, video):
    
    
    result = run([ffmpeg, "-hide_banner", "-i", video])
    text = result.stderr or ""
    duration_match = DURATION_RE.search(text)
    seconds = None
    if duration_match:
        seconds = (
            int(duration_match.group(1)) * 3600
            + int(duration_match.group(2)) * 60
            + float(duration_match.group(3))
        )
    fps_match = FPS_RE.search(text)
    dimension_match = DIMENSION_RE.search(text)
    if not duration_match or not dimension_match:
        detail = next(
            (line.strip() for line in text.splitlines() if line.strip()), "unknown error"
        )
        fail("unsupported", f"ffmpeg could not read this video as a decodable stream: {detail}")
    return {
        "durationSeconds": round(float(seconds), 3),
        "fps": float(fps_match.group(1)) if fps_match else None,
        "width": int(dimension_match.group(1)),
        "height": int(dimension_match.group(2)),
        "hasAudio": bool(AUDIO_RE.search(text)),
    }


def extract(ffmpeg, video, out_dir, max_frames, cell_width, seconds):
    
    
    step = seconds / max_frames if max_frames else seconds
    rate = 1.0 / step if step > 0 else 1.0
    pattern = os.path.join(out_dir, "frame-%03d.jpg")
    result = run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-i",
            video,
            "-an",
            "-vf",
            f"fps={rate:.6f},scale={cell_width}:-2",
            "-frames:v",
            str(max_frames),
            "-q:v",
            "4",
            pattern,
        ]
    )
    if result.returncode != 0:
        detail = (result.stderr or "").strip().splitlines()
        fail(
            "decode-failed",
            f"ffmpeg failed to extract frames: {detail[-1] if detail else 'unknown error'}",
        )
    frames = sorted(name for name in os.listdir(out_dir) if name.endswith(".jpg"))
    if not frames:
        fail("decode-failed", "ffmpeg produced no frames for this video")
    return [
        {
            "index": index + 1,
            "timeSeconds": round(min(seconds, (index + 0.5) * step), 3),
            "file": os.path.join(out_dir, name),
            "bytes": os.path.getsize(os.path.join(out_dir, name)),
        }
        for index, name in enumerate(frames)
    ]


def main():
    try:
        request = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError as error:
        fail("bad-request", f"invalid request JSON: {error}")
    video = request.get("video")
    out_dir = request.get("out_dir")
    if not isinstance(video, str) or not isinstance(out_dir, str):
        fail("bad-request", "video and out_dir are required")
    if not os.path.isfile(video):
        fail("missing-video", "the video file does not exist")
    max_frames = max(1, int(request.get("max_frames") or 12))
    cell_width = max(80, int(request.get("cell_width") or 320))
    max_seconds = float(request.get("max_seconds") or 900)
    ffmpeg = ffmpeg_executable()
    meta = probe(ffmpeg, video)
    if meta["durationSeconds"] > max_seconds:
        fail(
            "too-long",
            f"video runs {meta['durationSeconds']:.0f}s, over the {max_seconds:.0f}s limit",
        )
    os.makedirs(out_dir, exist_ok=True)
    frames = extract(
        ffmpeg, video, out_dir, max_frames, cell_width, max(meta["durationSeconds"], 0.01)
    )
    print(
        json.dumps(
            {
                "ok": True,
                "meta": {**meta, "frameCount": len(frames), "sampleStepSeconds": round(
                    max(meta["durationSeconds"], 0.01) / max_frames, 3
                )},
                "frames": frames,
            }
        )
    )


if __name__ == "__main__":
    main()
