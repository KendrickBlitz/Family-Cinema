"""Windows-only, isolated HDR validation. Explicit --toggle temporarily switches one output."""
import ctypes as c
import json,struct,sys,time,subprocess as sp
from pathlib import Path
u=c.WinDLL("user32")
def check(err):
    if err:raise c.WinError(err)
def screen():
    n,m=c.c_uint(),c.c_uint()
    check(u.GetDisplayConfigBufferSizes(2,c.byref(n),c.byref(m)))
    if n.value!=1:raise RuntimeError("Single active display required")
    paths=c.create_string_buffer(72*n.value)
    modes=c.create_string_buffer(64*m.value)
    check(u.QueryDisplayConfig(2,c.byref(n),paths,c.byref(m),modes,None))
    addr=paths[20:32]
    def query(t,size):
        d=c.create_string_buffer(size)
        d[:20]=struct.pack('<II',t,size)+addr
        check(u.DisplayConfigGetDeviceInfo(d))
        return d.raw[20:]
    name=query(2,420)[16:144].decode('utf-16-le').rstrip('\0')
    f,enc,depth,mode=struct.unpack('<4I',query(15,36))
    state=dict(display=name,supported=bool(f&16),enabled=bool(f&32),mode=['SDR','WCG','HDR'][mode],
        bits=depth,encoding=enc,sdrWhite=int.from_bytes(query(11,24),'little')*.08)
    return addr,state
def switch(addr,target):
    if screen()[0]!=addr:raise RuntimeError('Active display changed')
    check(u.DisplayConfigSetDeviceInfo(c.create_string_buffer(struct.pack('<II',16,24)+addr+struct.pack('<I',int(target)))))
    for _ in range(40):
        time.sleep(.25)
        current,state=screen()
        if addr==current and state['enabled']==target and (state['mode']=='HDR')==target:
            time.sleep(1)
            return
    raise RuntimeError('Display change timeout')
def test():
    state=screen()[1]
    print(state,flush=True)
    result=sp.check_output(['data/sr36/hdrProbe.exe'],timeout=12,text=True)
    print(result,flush=True)
    state['native']=result.strip()
    sp.run(['node','web/tests/rebuildBench.mjs','hdr'],timeout=40,check=True)
    state['webview']=json.loads((lab/'receiver-hdr.json').read_text())[0]
    (lab/('hdr-'+state['mode']+'.json')).write_text(json.dumps(state,indent=2))
if __name__=='__main__':
    lab=Path("data/sr36")
    addr,before=screen()
    test()
    if '--toggle' in sys.argv and not before['enabled'] and before['supported']:
        try:
            switch(addr,True)
            test()
        finally:
            for _ in range(3):
                try:
                    if screen()[1]['enabled']:switch(addr,False)
                    if screen()[1]['mode']==before['mode']:break
                except OSError:time.sleep(1)
            restored=screen()[1]
            print('Restored:',restored,flush=True)
            if before!=restored:raise RuntimeError('Check display state')
