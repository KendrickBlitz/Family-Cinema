# Windows. Read back the actual isolated workers, without changing display settings.
from driver52 import root, pipeline, rgb
import numpy as np
import json, sys, subprocess as sp, re

def yuv_metrics(frames,reference):
    # FFmpeg compares decoded luma after the same RGB -> YUV transform.
    args=['ffmpeg','-nostdin','-hide_banner','-loglevel','info']
    for path in (frames, reference):
        args+=['-f','rawvideo','-s','1920x1080','-pix_fmt','rgb24','-i',str(path)]
    filters='[0:v]format=yuv420p,split[a][b];[1:v]format=yuv420p,split[c][d];[a][c]ssim[out];[b][d]psnr[p]'
    log=sp.run(args+['-filter_complex',filters,'-map','[out]','-map','[p]','-f','null','-'],stderr=sp.PIPE,check=True,text=True).stderr
    return dict(ssimY=float(re.search(r'SSIM Y:([\d.]+)',log)[1]),psnrY=float(re.search(r'PSNR y:([\d.]+)',log)[1]))

def compare(tag,rate,count,kind):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,50}',tag):raise ValueError('Invalid tag')
    sel=r'select=between(n\,45\,'+str(44+count)+'),'
    name=root/f'{tag}-{kind}-{rate}'
    results={}
    if kind=='sr':
        images=rgb(f'data/sr36/av1-{rate}.obu','1280x720','obu',count,sel)
        ref=rgb('data/sr36/ref.yuv','1920x1080','rawvideo',count,sel)[:,:,:,:3].copy()
        from tempfile import TemporaryDirectory
        with TemporaryDirectory(dir=root) as temp:
            ref.tofile(temp+'/ref')
            groups=[ref[count//2]]
            for mode in ['plain','driver','sdk']:
                result=pipeline(images,mode,False)
                if mode=='plain':control=result
                groups.append(result[count//2])
                result.tofile(temp+'/out')
                stats=yuv_metrics(temp+'/out',temp+'/ref')
                stats['differentPixels']=int(sum(np.any(a!=b,axis=-1).sum() for a,b in zip(result,control)))
                stats['mae']=float(np.mean([np.abs(a.astype('i2')-b).mean() for a,b in zip(result,control)]))
                results[mode]=stats
            # Lossless inspection crop of exactly the same frame in all four paths.
            sp.run(['ffmpeg','-v','error','-y','-f','rawvideo','-s','1920x1080','-pix_fmt','rgb24','-i','-',
                '-vf','crop=640:360:640:360,tile=2x2','-frames:v','1',str(name)+'.png'],input=np.stack(groups).tobytes(),check=True)
    elif kind=='hdr':
        images=rgb(f'data/hdr310/clip{rate}.h264','1920x1080','h264',count,sel)
        for mode in ['sdr','driver','sdk']:
            samples=[]
            result=images if mode=='sdr' else pipeline(images,mode,True)
            for v in result:
                v=v[:,:,:3].astype('f4')
                if mode=='sdr':
                    v/=255
                    v=np.where(v<=.04045,v/12.92,((v+.055)/1.055)**2.4)
                y=(v[:,:,0]*.2126+v[:,:,1]*.7152+v[:,:,2]*.0722)*80
                assert np.isfinite(y).all()
                samples.append([*np.percentile(y,[50,99,99.9]),y.max(),100*(y>100).mean()])
            a=np.array(samples)
            results[mode]=dict(zip(['median','p99','p999','max','pctAbove100'],[*a[:,:3].mean(axis=0),a[:,3].max(),a[:,4].mean()]))
    else:raise ValueError(kind)
    print(name.name,results,flush=True)
    name.with_suffix('.json').write_text(json.dumps(dict(frames=count,start=45,results=results),indent=2))
if __name__=='__main__':
    for k in ('sr','hdr'):
        for r in (3,5):
            compare(sys.argv[1],r,24,k)
