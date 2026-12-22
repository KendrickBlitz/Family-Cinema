"""Prepare a local-only 60 Hz SDR fixture. Never upload user media or include audio."""
import sys, json, subprocess as sp
from pathlib import Path
root=Path('data/sr36')
root.mkdir(exist_ok=True,parents=True)
source=Path(sys.argv[1])
start=float(sys.argv[2])
count=180
def enc(*args):
    sp.run(['ffmpeg','-hide_banner','-loglevel','error','-nostdin','-y',*args],check=True)
ref=root/'ref.yuv'
enc('-ss',str(start),'-i',source,'-an','-frames:v',str(count),'-vf','fps=60,scale=1920:1080:flags=lanczos:out_color_matrix=bt709:out_range=tv','-pix_fmt','yuv420p','-f','rawvideo',ref)
assert ref.stat().st_size==count*1920*1080*3//2
for rate in [3,4,5]:
    dst=root/f'av1-{rate}.obu'
    enc('-f','rawvideo','-s','1920x1080','-pix_fmt','yuv420p','-r','60','-i',ref,'-vf','scale=1280:720:flags=lanczos','-c:v','av1_nvenc','-preset','p4','-tune','ll',
        '-rc','cbr','-b:v',f'{rate}M','-maxrate',f'{rate}M','-bufsize',f'{rate*200}k','-bf','0','-rc-lookahead','0','-zerolatency','1','-g','180',
        '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv','-f','obu',dst)
    packets=json.loads(sp.check_output(['ffprobe','-v','error','-f','obu','-show_packets','-show_entries','packet=pos,size,flags','-of','json',dst]))['packets']
    assert len(packets)==count and packets[0]['flags'].startswith('K')
    print(rate,len(packets),round(dst.stat().st_size*8/(count/60)/1e6,3))
