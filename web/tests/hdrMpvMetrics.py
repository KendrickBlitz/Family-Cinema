# Compare the WGC window to same-PTS 1920x1080 mpv gpu-next sRGB screenshots.
# Requires ffmpeg. Does not access a live display, remote media or user profile.
import json, statistics as stats, subprocess, math, sys
from array import array
from pathlib import Path
lab=Path('data/hdr-gray-test')
def linear(v):
    return v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4
lut=[linear(i/65535) for i in range(65536)]
def ref(t):
    path=Path('data/compare312')/f'srgb-{round(1000*t):04d}.png'
    pixels=array('H')
    pixels.frombytes(subprocess.check_output(['ffmpeg','-v','error','-i',str(path),
        '-pix_fmt','rgba64le','-frames:v','1','-f','rawvideo','-']))
    if sys.byteorder!='little': pixels.byteswap()
    assert len(pixels)==1920*1080*4
    taps=[int((i+.5)*40/12) for i in range(12)]
    offsets=[(j*1920+i)*4 for i in taps for j in taps]
    patches=[]
    for y in range(27):
        for x in range(48):
            start=(y*1920+x)*40*4
            patches.append([sum(lut[pixels[start+i+c]] for i in offsets)/144 for c in range(3)])
    return patches
def luma(rgb):
    return sum(a*b for a,b in zip((.2126,.7152,.0722),rgb))
def compare(sample,white):
    a=list(map(luma,refs[sample['t']]))
    b=[luma(p)/white for p in sample['patches']]
    assert len(a)==len(b)==1296 and all(map(math.isfinite,b))
    mid=[(x,y) for x,y in zip(a,b) if .04<=x<=.4]
    # Preserve the mpv-selected regions for all variants. RGB patches
    # are compared in the same linear 709 space after white normalization.
    def spread(p):
        return max(p)-min(p)
    colors=[(ref,[v/white for v in patch]) for ref,patch,x in zip(refs[sample['t']],sample['patches'],a)
            if .04<=x<=.4 and spread(ref)>.02]
    chroma=100*stats.mean(spread(y)-spread(x) for x,y in colors) if colors else None
    return dict(color_count=len(colors),spread_delta_pp=round(chroma,3) if chroma is not None else None,pts=sample['pts'],white=white,path=sample['path'],room=sample['precision'],
        correlation=round(stats.correlation(a,b),5),mid_count=len(mid),
        mpv_mid=round(100*stats.mean(x for x,y in mid),2) if mid else None,
        hall_mid=round(100*stats.mean(y for x,y in mid),2) if mid else None,
        mae_below_half_pct=round(100*stats.mean(abs(x-y) for x,y in zip(a,b) if x<.5),3),
        brightest_patch_nits=round(max(b)*white,2))
if __name__=='__main__':
    data=json.loads((lab/'report.json').read_text())
    refs={t:ref(t) for t in [.5,3.5,7.5]}
    rows=[compare(s,s['film'] or data[mode]['white']) for mode in ('base','hdr') for s in data[mode]['samples']]
    for row in rows:print(row)
    if len(rows)!=8 or any(row['correlation']<.92 for row in rows):
        raise ValueError('Missing or misaligned samples. Check the PTS, aspect and viewport.')
    for row in rows:
        if row['mid_count']<50 or abs(row['mpv_mid']-row['hall_mid'])>1 or row['mae_below_half_pct']>1:
            raise ValueError('Midtone drift at PTS '+str(row['pts']))
    (lab/'mpv-metrics.json').write_text(json.dumps(rows,indent=2))
