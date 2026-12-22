"""Offline libplacebo reference and a separate, display-bounded LUT experiment.

Run from the repository root: python web/tests/hdrPlacebo.py
Uses a local FFmpeg with Vulkan/libplacebo and NumPy. No system HDR toggle.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np


def run(args, data=None):
    out = subprocess.run(args, input=data, capture_output=True, timeout=45)
    if out.returncode:
        raise RuntimeError(out.stderr.decode(errors="replace")[:1000])
    return out.stdout


def convert(filename, curve, ramp=False, target=None):
    # Planar RGB16 output avoids using Y' codes as a proxy for PQ luminance.
    args = ["ffmpeg", "-v", "error", "-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk"]
    data = None
    if ramp:
        args += ["-f", "rawvideo", "-pixel_format", "gbrp16le", "-video_size", "1024x16", "-i", "-"]
        data = np.tile(np.linspace(0, 65535, 1024).round().astype("<u2"), (3, 16, 1)).tobytes()
    else:
        args += ["-i", str(filename)]
    vf = (("" if ramp else "format=gbrp,") +
          "setparams=range=full:colorspace=gbr:color_primaries=bt709:color_trc=bt709,"
          "libplacebo=format=gbrp16le:colorspace=gbr:color_primaries=bt2020:"
          "color_trc=smpte2084:range=full:dithering=none:"
          f"tonemapping={curve or 'spline'}:inverse_tonemapping={int(bool(curve))}")
    if target:
        vf += f":extra_opts=target_peak={target}"
    args += ["-vf", vf, "-frames:v", "1", "-pix_fmt", "gbrp16le", "-f", "rawvideo", "-"]
    raw = np.frombuffer(run(args, data), dtype="<u2").reshape(3, -1)
    if ramp:
        raw = raw.reshape(3, 16, 1024).mean(axis=1)
    # ST 2084 EOTF on each RGB component before computing linear BT.2020 Y.
    p = (raw / 65535.0) ** (32 / 2523)
    return 10000 * (np.maximum(p-3424/4096, 0)/(2413/128-2392/128*p)) ** (16384/2610)


def luminance(gbr):
    return .6780*gbr[0]+.0593*gbr[1]+.2627*gbr[2]


def stats(gbr, peak):
    y = luminance(gbr)
    high = np.max(gbr, axis=0)
    return {k: round(float(v), 4) for k, v in {
        "meanY": y.mean(), "p50Y": np.median(y), "p95Y": np.percentile(y, 95),
        "p99Y": np.percentile(y, 99), "maxY": y.max(), "maxRGB": high.max(),
        "pctYOverPeak": 100*np.mean(y > peak),
        "pctAnyChannelOverPeak": 100*np.mean(high > peak+1e-6),
    }.items()}


def constrained_lut(base_ramp, curve_ramp, white, peak):
    # This is a custom adaptation, NOT libplacebo's built-in target mapping.
    # Measure its neutral axis and use that shape only for extra highlights.
    x = np.linspace(0, 1, 1024)
    domain = np.maximum.accumulate(base_ramp / base_ramp[-1])
    shape = np.maximum.accumulate(curve_ramp / curve_ramp[-1])
    extra = np.interp(x, domain, shape)
    t = np.clip((x-.24)/.26, 0, 1)
    lut = white*x+(peak-white)*extra*t*t*(3-2*t)
    assert np.all(np.diff(lut) >= 0) and np.isclose(lut[-1], peak)
    return lut


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--frame", type=Path, default=Path("data/hdr310/frame.png"))
    parser.add_argument("--out", type=Path, default=Path("data/hdr310"))
    parser.add_argument("--peak", type=float, default=507.6)
    parser.add_argument("--white", type=float, default=203.)
    args = parser.parse_args()
    if not 0 < args.white <= args.peak <= 10000:
        parser.error("Require 0 < white <= peak <= 10000")
    path = args.frame
    args.out.mkdir(parents=True, exist_ok=True)
    report = {
        "ffmpeg": run(["ffmpeg", "-version"]).decode(errors="replace").splitlines()[0],
        "source": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "input": "RGB full BT.709", "output": "RGB 16-bit full BT.2020 PQ, decoded to linear nits",
        "peak": args.peak, "constrainedWhite": args.white,
        "lut": "custom 1024 LE float32, input relative linear max RGB, output max nits",
    }
    try:
        convert(path, "spline", ramp=True, target=args.peak)
        report["target_peak"] = "accepted, check actual output before relying on this option"
    except RuntimeError as exc:
        if "target_peak" not in str(exc):
            raise
        report["target_peak"] = "FFmpeg extra_opts=target_peak unsupported"
    base = convert(path, None)
    base_ramp = luminance(convert(path, None, ramp=True))
    report["noInverse"] = stats(base, args.peak)
    relative = np.clip(base/base_ramp[-1], 0, 1)
    hi = relative.max(axis=0)
    for curve in ("bt.2446a", "spline"):
        actual = convert(path, curve)
        ramp = luminance(convert(path, curve, ramp=True))
        lut = constrained_lut(base_ramp, ramp, args.white, args.peak)
        lut.astype("<f4").tofile(args.out/f"placebo-{curve}.f32")
        mapped = relative*(np.interp(hi, np.linspace(0, 1, 1024), lut) / np.maximum(hi, 1e-8))
        assert mapped.max() <= args.peak+1e-6
        report[curve] = {"unbounded": stats(actual, args.peak),
                         "rampWhite": round(float(ramp[-1]), 3),
                         "customBounded": stats(mapped, args.peak)}
    text = json.dumps(report, indent=2)
    (args.out/"placebo.json").write_text(text+"\n", encoding="utf8")
    print(text)


if __name__ == "__main__":
    main()
