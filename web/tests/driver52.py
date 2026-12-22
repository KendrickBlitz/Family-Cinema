# Isolated driver vs SDK probe, local video fixtures only.
from pathlib import Path
import ctypes as c, os, subprocess as sp, struct, sys
import numpy as np
root=Path('data/rtx52').resolve()
base=Path(os.environ.get('SRE_APP','data/preview-looks/SyncStage3D')).resolve()
k=c.WinDLL('kernel32',use_last_error=True)
k.CreateFileMappingW.restype=k.MapViewOfFile.restype=c.c_void_p
def pipeline(images,mode,high):
    if mode not in ('plain','driver','sdk') or (mode=='plain' and high):
        raise ValueError("Disabled HDR does not guarantee a PQ surface")
    h,w=images.shape[1:3]
    a,b=(500,50) if high else (1920,1080)
    size=w*h*4+(w*h*8 if high else a*b*4)
    handle=c.c_void_p(k.CreateFileMappingW(c.c_void_p(-1),None,4,0,size,None))
    data=k.MapViewOfFile(handle,2,0,0,size)
    assert handle and data and k.SetHandleInformation(handle,1,1)
    si=sp.STARTUPINFO()
    si.lpAttributeList={'handle_list':[handle.value]}
    exe=base/'resources/bin'/('rtx-hdr/SyncStageTrueHdr.exe' if high else 'rtx/SyncStageVsr.exe') if mode=='sdk' else root/'driver.exe'
    env=dict(os.environ)
    env.pop('SRE_DISABLE_EXTENSION',None)
    if mode=='plain':env['SRE_DISABLE_EXTENSION']='1'
    proc=sp.Popen([exe],cwd=exe.parent,stdin=sp.PIPE,stdout=sp.PIPE,startupinfo=si,env=env)
    def send(msg):
        proc.stdin.write(msg)
        proc.stdin.flush()
        rc=proc.stdout.read(1)
        if rc!=b'\x00':raise RuntimeError((mode,high,rc))
    try:
        send(struct.pack('<QIIII',handle.value,w,h,a,b))
        buf=np.ctypeslib.as_array((c.c_uint8*size).from_address(data))
        out=[]
        for i in range(len(images)+6):
            img=images[max(0,i-6)]
            buf[:img.size]=img.reshape(-1)
            send(bytes([1 if high else 4]))
            if i<6:continue
            v=buf[img.size:].copy()
            out.append(v.view('<f2').reshape(h,w,4)[:,:,:3] if high else v.reshape(b,a,4)[:,:,:3])
        return np.stack(out)
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
        k.UnmapViewOfFile(c.c_void_p(data))
        k.CloseHandle(handle)
def rgb(file,sz,fmt,frames,filter=''):
    cmd=['ffmpeg','-loglevel','error']
    if fmt=='rawvideo':cmd+=['-video_size',sz,'-pix_fmt','yuv420p']
    cmd+=['-f',fmt,'-i',str(file),'-vf',filter+'scale=in_color_matrix=bt709:in_range=tv','-frames:v',str(frames),'-pix_fmt','rgba','-f','rawvideo','-']
    w,h=map(int,sz.split('x'))
    return np.frombuffer(sp.check_output(cmd),dtype=np.uint8).reshape(frames,h,w,4)
if __name__=='__main__':
    tag=sys.argv[1]
    if not tag.replace('-','').replace('_','').isalnum():raise ValueError('Invalid tag')
    for high in [False,True]:
        frames=rgb('data/sr36/av1-3.obu','1280x720','obu',1,r'select=eq(n\,60),').copy()
        if high:frames[0,:120,:,:3]=np.linspace(0,255,1280).astype(np.uint8)[None,:,None]
        suffix=tag+('-hdr' if high else '-vsr')
        outputs={}
        for mode in (sys.argv[2:] or ['plain','driver','sdk']):
            if high and mode=='plain':
                x=frames[0,:,:,:3].astype(float)/255
                v=80*np.where(x<=.04045,x/12.92,((x+.055)/1.055)**2.4)
            else:
                v=pipeline(frames,mode,high)[0].astype(float)*(80 if high else 1)
            print(suffix,mode,'pcts',np.round(np.percentile(v,[0,5,50,95,99,100]),3),flush=True)
            if high:print('ramp',np.round(v[45,20::125,1],2))
            outputs[mode]=v
            np.save(root/(suffix+'-'+mode+'.npy'),v.astype('f2') if high else v.astype('u1'))
            if 'plain' in outputs: print('MAE from control',np.mean(np.abs(v-outputs['plain'])))
