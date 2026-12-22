"""Local-only, signal-domain A/B. Requires FFmpeg + NumPy.
Put indoor_av1_hdr10p.mp4 from WebM HDR Explorer in data/hdr310/indoor.mp4.
Run prepare, play the derived indoor.h264 via hdrEnhance.mjs at SIM_WHITE=203
and SRE_TAG=indoor, then run score indoor. No files are uploaded.
"""
import sys,json,subprocess as sp
import numpy as np
from pathlib import Path
root=Path('data/hdr310')
def rgb(data):
    return np.frombuffer(data,dtype='<f4').reshape(3,1080,1920)[[2,0,1]].transpose(1,2,0)
def decode(name,filter,fmt):
    return sp.check_output(['ffmpeg','-v','error','-i',root/name,'-an','-vf',
        r'select=eq(n\,120),'+filter,'-frames:v','1','-pix_fmt',fmt,'-f','rawvideo','-'])
def prepare():
    # Produce paired SDR/HDR masters with the same pixels and a fixed shoulder.
    # The dynamic metadata is deliberately excluded. Only PQ essence is tested.
    vf='zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,format=gbrpf32le'
    hdr=np.maximum(rgb(decode('indoor.mp4',vf,'gbrpf32le'))*100,0)
    np.save(root/'reference.npy',np.minimum(hdr,507.6))
    sp.run(['ffmpeg','-v','error','-y','-i',root/'indoor.mp4','-an','-vf',vf+
        ',tonemap=mobius:param=0.55:peak=49.26:desat=0,zscale=t=iec61966-2-1:m=bt709:r=limited,format=yuv420p',
        '-c:v','libx264','-preset','veryfast','-crf','12','-bf','0','-g','180',
        '-color_primaries','bt709','-colorspace','bt709','-color_trc','bt709','-color_range','tv',
        '-fps_mode','passthrough','-f','h264',root/'indoor.h264'],check=True)
def y(a):
    return a[:,:,0]*.2126+a[:,:,1]*.7152+a[:,:,2]*.0722
def pq(a):
    z=(np.maximum(0,a)/10000)**(2610/16384)
    return ((.8359375+18.8515625*z)/(1+18.6875*z))**(2523/32)
def score(tag):
    paired=tag.startswith('indoor')
    raw=decode('indoor.h264' if paired else 'clip.h264','scale=in_color_matrix=bt709,format=rgb24','rgb24')
    s=np.frombuffer(raw,np.uint8).reshape(1080,1920,3).astype(np.float32)/255
    white=json.loads((root/(tag+'.json')).read_text(encoding='utf8'))[0]['profile']['display']['white']
    base=np.where(s<=.04045,s/12.92,((s+.055)/1.055)**2.4)*white
    if paired: target=y(np.load(root/'reference.npy'))
    samples={'SDR':base}
    for p in root.glob(tag+'-*.fp16'):
        x=np.fromfile(p,'<f2').reshape(1080,1920,4)[:,:,:3].astype(np.float32)
        x=x*80 if p.stem.endswith('-rtx') else x@np.array([[1.660491,-.587641,-.07285],[-.12455,1.1329,-.00835],[-.018151,-.100579,1.11873]],dtype=np.float32).T
        samples[p.stem[len(tag)+1:]]=np.clip(x,0,507.6)
    if 'base' in samples:
        base=samples['SDR']=samples.pop('base')
    out={}
    mask=(base.min(axis=2)>.78*white)&((np.arange(1080)[:,None]<108)|(np.arange(1080)[:,None]>850))
    for k,x in samples.items():
        lum=y(x)
        r=dict(p50_p95_p999_max=np.round(np.percentile(lum,[50,95,99.9,100]),2).tolist(),
           whiteEdgePx=int(mask.sum()),whiteEdgeMean=round(float(lum[mask].mean()),2) if mask.any() else None,
           aboveWhitePct=round(100*float((lum>white+1).mean()),3))
        if paired:
            err=abs(pq(lum)-pq(target))*1023
            r.update(maePQ=round(float(err.mean()),2),maeBrightPQ=round(float(err[target>203].mean()),2))
        out[k]=r
    print(json.dumps(out,indent=1))
    (root/(tag+'-quality.json')).write_text(json.dumps(out,indent=2))
if __name__=='__main__':
    if sys.argv[1]=='prepare':prepare()
    else:score(sys.argv[2])
