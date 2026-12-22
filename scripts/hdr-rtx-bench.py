"""Windows TrueHDR local bench. Supply an SDR clip and an existing local worker.

    python scripts/hdr-rtx-bench.py data/hdr310/clip.h264 data/hdr310

GPU load is whole-card telemetry. DXGI memory is the worker's local allocation.
Timings include the native upload, NGX, FP16 readback, copy and pipe round trip,
but not FFmpeg decoding, WebView input conversion, upload or theater drawing.
"""
import argparse
import ctypes as c
import json
import mmap
from pathlib import Path
import re
import struct
import subprocess as sp
import time
import uuid

import numpy as np


def require_handle(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


def duplicate_mapping(name, pid):
    dll = c.WinDLL('kernel32', use_last_error=True)
    handle = c.c_void_p
    dll.OpenFileMappingW.restype = dll.OpenProcess.restype = handle
    dll.OpenFileMappingW.argtypes = [c.c_uint, c.c_int, c.c_wchar_p]
    src = handle(require_handle(dll.OpenFileMappingW(2, 0, name)))
    try:
        target = handle(require_handle(dll.OpenProcess(0x40, 0, pid)))
        try:
            out = handle()
            require_handle(dll.DuplicateHandle(handle(-1), src, target, c.byref(out), 0, 0, 2))
            return out.value
        finally:
            dll.CloseHandle(target)
    finally:
        dll.CloseHandle(src)


def respond(worker, command):
    worker.stdin.write(command)
    worker.stdin.flush()
    result = worker.stdout.read(1)
    if result != b'\0':
        raise RuntimeError(f'worker error {result!r}')


def measure(options):
    root = options.folder
    exe = root / 'resources/bin/rtx-hdr/SyncStageTrueHdr.exe'
    w, h = options.width, options.height
    name = 'SyncStageHDR-' + str(uuid.uuid4())
    times = []
    with mmap.mmap(-1, w*h*12, tagname=name) as buf:
        with sp.Popen([str(exe.resolve()), '--report-memory'], stdin=sp.PIPE, stdout=sp.PIPE,
                      stderr=sp.PIPE, cwd=exe.parent) as worker:
            mapping = duplicate_mapping(name, worker.pid)
            start = time.perf_counter()
            respond(worker, struct.pack('<QIIII', mapping, w, h, options.peak, 50))
            init_ms = (time.perf_counter()-start)*1000
            command = ['ffmpeg', '-v', 'error', '-i', str(options.clip), '-vf',
                       f'scale={w}:{h}:in_color_matrix=bt709:in_range=tv:out_range=pc',
                       '-frames:v', str(options.frames), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']
            with sp.Popen(command, stdout=sp.PIPE) as clip:
                telemetry = sp.Popen(['nvidia-smi', '-i', '0', '--query-gpu=utilization.gpu,memory.used',
                                      '--format=csv,noheader,nounits', '-lms', '250'], stdout=sp.PIPE)
                try:
                    for i in range(options.frames):
                        with memoryview(buf)[:w*h*4] as dst:
                            if clip.stdout.readinto(dst) != len(dst):
                                raise ValueError('short clip')
                        if not i:
                            for _ in range(10):
                                respond(worker, b'\1')
                            epoch = time.perf_counter()
                        if options.fps:
                            time.sleep(max(0, epoch+i/options.fps-time.perf_counter()))
                        start = time.perf_counter()
                        respond(worker, b'\1')
                        times.append((time.perf_counter()-start)*1000)
                        if i == options.sample:
                            raw = buf[w*h*4:]
                    elapsed = time.perf_counter() - epoch
                finally:
                    telemetry.terminate()
                    records = telemetry.communicate(timeout=5)[0].decode().splitlines()
            worker.stdin.close()
            worker.wait(timeout=10)
            stderr = worker.stderr.read().decode(errors='replace')
            if worker.returncode:
                raise RuntimeError(stderr)
    match = re.search(r'peak_local_bytes=(\d+)', stderr)
    samples = np.array([[int(v) for v in row.split(',')] for row in records[2:]
                        if re.fullmatch(r'\d+,\s*\d+', row)])
    (root / 'rtx.scrgb').write_bytes(raw)
    rgb = np.frombuffer(raw, dtype='<f2').reshape(h, w, 4)[:, :, :3].astype(np.float32)
    if not np.all(np.isfinite(rgb)):
        raise ValueError('non-finite output')
    nits = rgb @ np.array([.2126, .7152, .0722]) * 80
    return dict(frames=len(times), elapsed_s=elapsed, worker_init_ms=init_ms,
                ms_p50_p95_max=np.percentile(times, [50, 95, 100]).tolist(),
                over_16ms=int(np.count_nonzero(np.array(times)>1000/60)),
                worker_peak_MiB=int(match[1])/2**20 if match else None,
                card_avg_percent_and_MiB=np.mean(samples, axis=0).tolist() if samples.size else None,
                nits_p50_p95_p99_9_max=np.percentile(nits, [50,95,99.9,100]).tolist(),
                sample=options.sample, peak=options.peak)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('clip', type=Path)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--width', type=int, default=1920)
    parser.add_argument('--height', type=int, default=1080)
    parser.add_argument('--frames', type=int, default=360)
    parser.add_argument('--sample', type=int, default=120)
    parser.add_argument('--fps', type=float, default=60)
    parser.add_argument('--peak', type=int, default=508)
    args = parser.parse_args()
    if not (0 <= args.sample < args.frames and 128 <= args.width <= 2560 and
            128 <= args.height <= 2560 and args.width*args.height <= 2073600):
        parser.error('check dimensions, frame count and sample index')
    report = json.dumps(measure(args), indent=2)
    (args.folder / 'rtx.json').write_text(report, encoding='utf8')
    print(report)
