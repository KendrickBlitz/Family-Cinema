"""Local WGC lab. Use 'prepare' then pass a video-* profile after treeBench."""
import json, sys, subprocess as sp
from pathlib import Path
root = Path("data/tree-bench")
w,h = 1920,1080
def ff(*args):
    sp.run(['ffmpeg','-loglevel','error','-y',*args], check=True)
def prepare(name,src,count):
    clip = root/(name+'.rgba')
    ff('-f','lavfi','-i',src,'-frames:v',str(count),'-pix_fmt','rgba','-f','rawvideo',clip)
    # Six small squares carry the original index across non-integral WGC cadence.
    with clip.open('r+b') as f:
        for i in range(count):
            row=b''.join((b'\xff' if i>>k&1 else b'\x00')*3+b'\xff' for k in range(6) for _ in range(32))
            for y in range(32):
                f.seek((i*h+y)*w*4)
                f.write(row)
    ff('-f','rawvideo','-pix_fmt','rgba','-s','1920x1080','-i',clip,'-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-f','rawvideo',root/(name+'.yuv'))
if sys.argv[1]=='dense':
    prepare('dense','mandelbrot=size=960x540:rate=60:end_pts=135:end_scale=0.03,scale=1920:1080:flags=lanczos',60)
    sys.exit()
if sys.argv[1]=='prepare':
    prepare('motion','testsrc2=size=1920x1080:rate=60',60)
    import shutil,os
    shutil.copyfile(Path(os.environ['WINDIR'])/'Fonts/arial.ttf', root/'arial.ttf')
    prepare('text',"color=c=0x192432:size=1920x1080,drawgrid=w=160:h=80:t=2:c=white@0.3,"+','.join(f"drawtext=fontfile=data/tree-bench/arial.ttf:text='SyncStage 3D    |    TEAM {i:02d}     SCORE  12   -   10      ABCDEFGHIJKLMNOPQRSTUVWXYZ   0123456789':fontsize={14+i%5*4}:fontcolor=white:x=40:y={i*80+24}" for i in range(13)),1)
    sys.exit()
for profile in sys.argv[1:]:
    raw=json.loads((root/(profile+'.json')).read_text(encoding='utf8'))
    a=raw['data']['A']; g=raw['data']['G']; n=raw['seconds']
    count = g['sample']['end']-g['sample']['start']
    assert g['sample']['received']==count
    size=w*h*3//2
    dec=root/'measured.yuv'
    ref=root/'aligned.yuv'
    first=max(0,count-100)
    ff('-f',dict(av1='obu',h264='h264',h265='hevc')[raw['codec']],'-i',root/(profile+'.bin'),'-vf',f'trim=start_frame={first},scale=1920:1080:flags=lanczos,format=yuv420p','-f','rawvideo',dec)
    assert dec.stat().st_size==(count-first)*size
    with dec.open('rb') as inp,ref.open('wb') as dst,(root/(profile.split('-')[-1]+'.yuv')).open('rb') as src:
        for _ in range(count-first):
            pixels=inp.read(size)
            index=sum((pixels[16*w+32*k+16]>126)<<k for k in range(6))
            src.seek(index*size)
            frame=src.read(size)
            assert len(frame)==size
            dst.write(frame)
    args=['-f','rawvideo','-s','1920x1080','-pix_fmt','yuv420p','-i']
    ff(*args,dec,*args,ref,'-filter_complex','libvmaf=n_threads=6:log_fmt=json:log_path=data/tree-bench/vmaf.json','-f','null','-')
    scores=json.loads((root/'vmaf.json').read_text())['pooled_metrics']
    intervals=sorted(b-a for a,b in zip(g['uploads'],g['uploads'][1:]))
    assert intervals
    summary={
        'profile':profile, 'codec':raw['codec'], 'qualityFrames':count-first,
        'vmaf':round(scores['vmaf']['mean'],2),
        'senderMbps':round(sum(x[0] for x in a['counters'].values())*8/n/1e6,3),
        'uploadsFPS':round(len(g['uploads'])/n,2),
        'p95ms':round(intervals[int(.95*len(intervals))],1),
        'maxMs':round(intervals[-1],1), 'cutsMs':[round(c['gap'],1) for c in g['cuts']],
        'height':a['capture'][-1]['height'], 'sent':sum(bool(t) for t in a['tx']),
        'minDraw':min(sum(bool(t) for t in d['draw']) for k,d in raw['data'].items() if k!='A'),
        'gpuMean':[round(sum(row[i] for row in raw['gpu'])/len(raw['gpu']),2) for i in (1,2,3)] if raw['gpu'] else [],
    }
    (root/(profile+'.score.json')).write_text(json.dumps(summary,indent=2),encoding='utf8')
    print(json.dumps(summary))
