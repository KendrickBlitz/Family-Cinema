"""Read room FP16 snapshots once timing has finished. No desktop screenshots.
Run after hdrManaged.py --toggle quality. Output QC references use a fixed
BT.709 gamut and the current display peak, without dynamic HDR10+ metadata.
"""
from pathlib import Path
import json,subprocess as sp
import numpy as np
from hdrFidelity import pq,y,rgb
root=Path('data/hdr311')
s=json.loads((root/'quality.json').read_text(encoding='utf8'))
peak=s['activated']['display']['peak']
def read(name):
    a=np.fromfile(root/(name+'.fp16'),'<f2').reshape(1080,1920,4)[:,:,:3].astype(np.float32)
    assert np.isfinite(a).all()
    return a
def to709(a):
    return np.clip(a@np.array([[1.660491,-.587641,-.07285],[-.12455,1.1329,-.00835],[-.018151,-.100579,1.11873]],dtype=np.float32).T,0,peak)
def ref(i):
    raw=sp.check_output(['ffmpeg','-loglevel','error','-i','data/hdr310/indoor.mp4',
        '-vf',f'select=eq(n\\,{i}),zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,format=gbrpf32le',
        '-frames:v','1','-pix_fmt','gbrpf32le','-f','rawvideo','-'])
    return np.clip(rgb(raw)*100,0,peak)
report={}
for clip,i in [('clip',120),('indoor',40),('indoor',120)]:
    name=f'{clip}-{i}'
    original=ref(i) if clip=='indoor' else None
    report[name]={}
    for mode in ('plain','cal'):
        a=read(f'{clip}-{mode}-{i}')
        v=to709(a)
        lum=y(v)
        if mode=='plain':
            base=lum
            white=(v.min(axis=2)>375)&((np.arange(1080)[:,None]<108)|(np.arange(1080)[:,None]>850))
            dark=v.max(axis=2)<100
        m=dict(nits_p50_p95_p999_peak=np.round(np.percentile(lum,[50,95,99.9,100]),3).tolist(),
            darkMaxDelta=round(float(abs(lum[dark]-base[dark]).max()),3),
            whiteEdgeCount=int(white.sum()),whiteEdgeMean=round(float(lum[white].mean()),3) if white.any() else None)
        if original is not None:
            target=y(original)
            error=np.abs(pq(lum)-pq(target))*1023
            m.update(maePQ=round(float(error.mean()),3),maeHighlights=round(float(error[target>203].mean()),3))
        report[name][mode]=m
    print(name,report[name])
(root/'quality-metrics.json').write_text(json.dumps(report,indent=2))
