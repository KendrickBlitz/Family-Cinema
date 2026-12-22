"""Export pinned teachers and measure DirectML model cost with same-frame input."""
import argparse
import ctypes as C
import json
import os
import subprocess
import time
import threading
from teacher import LAB, Teacher, torch, np
import onnxruntime as ort

class Value(C.Structure):
    _fields_ = [('status', C.c_uint32), ('value', C.c_double)]

class Item(C.Structure):
    _fields_ = [('name', C.c_wchar_p), ('value', Value)]

class Meter:
    """Process-local WDDM counters. Report only the busiest engine, not summed engines."""
    def __init__(self):
        self.lib = C.WinDLL('pdh')
        self.q = C.c_void_p()
        self.handles = []
        self.lib.PdhOpenQueryW(None, 0, C.byref(self.q))
        for counter in (r'\GPU Process Memory(*)\Dedicated Usage', r'\GPU Engine(*)\Utilization Percentage'):
            handle = C.c_void_p()
            self.lib.PdhAddEnglishCounterW(self.q, counter, 0, C.byref(handle))
            self.handles.append(handle)
        self.poll()

    def poll(self):
        self.lib.PdhCollectQueryData(self.q)
        return [self.read(h) for h in self.handles]

    def read(self, h):
        if not h:
            return None
        size, count = C.c_uint(), C.c_uint()
        read = self.lib.PdhGetFormattedCounterArrayW
        read(h, 0x200, C.byref(size), C.byref(count), None)
        buf = C.create_string_buffer(size.value)
        if read(h, 0x200, C.byref(size), C.byref(count), buf):
            return None
        data = C.cast(buf, C.POINTER(Item))
        return max((data[i].value.value for i in range(count.value)
                    if data[i].name.startswith(f'pid_{os.getpid()}_') and data[i].value.status <= 1),
                   default=None)

def export(name, width, height):
    model = Teacher(name).eval()
    with torch.inference_mode():
        torch.onnx.export(model, torch.zeros(1,3,height,width), LAB / (name+'.onnx'),
            input_names=['rgb'], output_names=['pq'], dynamo=False, opset_version=17)

def sample():
    return list(map(int,subprocess.check_output(['nvidia-smi','--query-gpu=utilization.gpu,memory.used',
        '--format=csv,noheader,nounits','-i','0']).decode().strip().split(',')))

def monitor(samples, done):
    while not done.is_set():
        samples.append(sample())
        done.wait(.09)

def bench(args):
    source = LAB.parent / 'hdr310/frame.png'
    raw = subprocess.check_output(['ffmpeg','-loglevel','error','-i',str(source),'-vf',
        f'scale={args.width}:{args.height}','-pix_fmt','rgb24','-f','rawvideo','-'])
    frame = np.frombuffer(raw, 'uint8').reshape(1,args.height,args.width,3)
    x = np.ascontiguousarray(frame.transpose(0,3,1,2),dtype='float32') / 255
    if args.name in ('LE','HG'):
        parent='AGCM' if args.name=='LE' else 'HR'
        x = np.load(LAB/f'{parent}-{args.width}.npy')
    meter = Meter()
    baseline = sample()
    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    opts.enable_mem_pattern = False
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.intra_op_num_threads = 2
    sess = ort.InferenceSession(str(LAB/(args.name+'.onnx')), opts,
        providers=['DmlExecutionProvider'])
    if sess.get_providers()[0] != 'DmlExecutionProvider':
        raise RuntimeError('No DirectML')
    sess.disable_fallback()
    def run():
        return sess.run(None,{'rgb':x})[0]
    for _ in range(3):
        run()
    meter.poll()
    samples, done = [], threading.Event()
    worker = threading.Thread(target=monitor,args=(samples,done),daemon=True)
    worker.start()
    ms, mem, gpu = [], [], []
    start = time.perf_counter()
    while len(ms) < args.frames or time.perf_counter()-start < 1.2:
        t = time.perf_counter()
        y = run()
        ms.append((time.perf_counter()-t)*1000)
        if len(ms)%5 == 0:
            m, g = meter.poll()
            if m is not None:
                mem.append(m/2**20)
            if g is not None:
                gpu.append(g)
    done.set()
    worker.join()
    if not np.all(np.isfinite(y)):
        raise ValueError('Nonfinite output')
    out = LAB / f'{args.name}-{args.width}'
    np.save(out.with_suffix('.npy'), y)
    stats = dict(name=args.name, frames=len(ms), w=args.width, h=args.height,
        baseline=baseline, cardSamples=len(samples),
        cardGpuMean=np.mean([g for g,m in samples]), cardMiBMax=max(m for g,m in samples),
        meanMs=np.mean(ms), p95Ms=np.percentile(ms,95),
        maxDedicatedMiB=max(mem,default=None), busyPct=np.mean(gpu) if gpu else None,
        **measure(y))
    print(json.dumps(stats))
    out.with_suffix('.json').write_text(json.dumps(stats,indent=2))

def measure(y):
    z = np.clip(y[0],0,1)**(32/2523)
    nits = (np.maximum(z-3424/4096,0)/(2413/128-2392/128*z))**(16384/2610)*10000
    L = np.einsum('chw,c->hw',nits,[.2627,.6780,.0593])
    return dict(nits=np.percentile(L,[1,50,95,99.9,100]).tolist(),
                above500Pct=100*np.mean(L>500),
                above1000Pct=100*np.mean(L>1000),
                outsidePct=100*np.mean((y<0)|(y>1)))

if __name__ == '__main__':
    torch.set_num_threads(2)
    p = argparse.ArgumentParser()
    p.add_argument('name', choices=['AGCM','LE','Ensemble_AGCM_LE','HR','HG'])
    p.add_argument('--export',action='store_true')
    p.add_argument('--width',type=int,default=1920)
    p.add_argument('--height',type=int,default=1080)
    p.add_argument('--frames',type=int,default=24)
    args = p.parse_args()
    if args.export:
        export(args.name,args.width,args.height)
    else:
        bench(args)
