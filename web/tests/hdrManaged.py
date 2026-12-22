"""Local QA, Windows 11, single output. --toggle is required to change HDR.
Run from repo root. Start with HDR off. Recheck using DisplayConfig after
the native worker has had its own chance to restore the original setting.
"""
import json,os,sys,subprocess as sp,time
from pathlib import Path
from hdrLab import screen,switch
root=Path('data/hdr311')
def wait_original(addr,before,seconds=11):
    end=time.monotonic()+seconds
    while True:
        try:
            current,state=screen()
            if current!=addr:raise RuntimeError('Active display changed, manual verification required')
            if state==before:return True
        except OSError:pass
        if time.monotonic()>=end:return False
        time.sleep(.12)
def main():
    addr,before=screen()
    if sys.argv[1:]==['--manual-off'] and os.environ.get('HDR_SCENARIO')=='manual' and os.environ.get('HDR_ADDR')==addr.hex():
        if not before['enabled']:raise RuntimeError('Expected an enabled test session')
        switch(addr,False)
        return
    if len(sys.argv)<3 or sys.argv[1]!='--toggle' or before['enabled'] or not before['supported']:
        raise RuntimeError('Use --toggle and scenario names, one supported display, initially HDR off')
    for case in sys.argv[2:]:
        if case not in ['quality','crash','manual','external','restore','joint','review']:raise ValueError(case)
        entry=dict(scenario=case,before=before)
        print(json.dumps(entry),flush=True)
        try:
            if case=='external':switch(addr,True)
            sp.run(['node','web/tests/hdrEnhance.mjs','--manage-hdr'],check=True,timeout=230,
                env=dict(os.environ,HDR_SCENARIO=case,HDR_ADDR=addr.hex(),SRE_APP=os.environ.get('SRE_APP',str(root.resolve()))))
            start=time.monotonic()
            if case=='external':
                entry['retained']=screen()[1]['enabled']
                assert entry['retained']
                switch(addr,False)
            entry['automatic']=wait_original(addr,before)
            entry['afterExitWaitMs']=round((time.monotonic()-start)*1000)
            if not entry['automatic']:raise RuntimeError('Automatic restoration failed')
        finally:
            if not wait_original(addr,before,3):
                current,state=screen()
                entry['safetyRestore']=True
                if current==addr and state['enabled']:switch(addr,False)
            entry['after']=screen()[1]
            print(json.dumps(entry),flush=True)
            (root/(case+'-os.json')).write_text(json.dumps(entry,indent=2))
            if entry['after']!=before:raise RuntimeError('Unexpected OS state')
if __name__=='__main__':main()
