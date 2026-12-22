# Test-only. Each run uses its own app profile and a distinct copy of the shell.
from pathlib import Path
from driver52 import base,root
import os,shutil,subprocess as sp, json,sys,hashlib,re
def hall(tag,engine,rate,kind,count):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,50}',tag) or rate not in (3,4,5) or count<120:
        raise ValueError('Invalid test case')
    if engine not in ('sdk','driver','plain','off','smart') or kind not in ('sr','hdr','sim'):
        raise ValueError('Unknown engine or mode')
    high=kind!='sr'
    if high and engine=='plain': raise ValueError('Never display untagged SDR as PQ')
    lab=root/(tag+'-'+kind+'-'+str(rate)+'-'+engine)
    lab.mkdir(parents=True,exist_ok=True)
    shell=base
    if engine in ('driver','plain'):
        shell=lab/'probe'
        shell.mkdir(exist_ok=True)
        shutil.copyfile(base/'SyncStage3D.exe',shell/'SyncStage3D.exe')
        feature='rtx-hdr' if high else 'rtx'
        # The inventory still expects the two SDK release files. Only the EXE
        # is replaced, in a disposable fixture. The probe does not load NGX.
        dest=shell/'resources/bin'/feature
        shutil.copytree(base/'resources/bin'/feature,dest,dirs_exist_ok=True)
        if not high:(shell/'resources/bin/gaming').mkdir(exist_ok=True)
        program='SyncStageTrueHdr.exe' if high else 'SyncStageVsr.exe'
        shutil.copyfile(root/'driver.exe',dest/program)
        manifest=dest/'component.json'
        meta=json.loads(manifest.read_text(encoding='utf-8-sig'))
        meta['version']='local-driver-experiment'
        meta['files'][program]=hashlib.sha256((dest/program).read_bytes()).hexdigest().upper()
        manifest.write_text(json.dumps(meta))
    env=dict(os.environ,SRE_LAB_DIR=str(lab),SRE_APP=str(shell),SRE_RATE=str(rate),SRE_TAG='result',
        SRE_COUNT=str(count),SRE_SHOTS=('1' if high and os.environ.get('SRE_READBACK')=='1' else '0'),SRE_MODES=(('off' if high else 'original-off') if engine=='off' else
        'smart' if engine=='smart' else 'rtx' if high else 'rtx-gpu'))
    for key in ['SIM_WHITE','SRE_DISABLE_EXTENSION','SRE_FAIL','SRE_HDR','SRE_SETTINGS','HDR_PICTURE','SRE_QUALITY']:env.pop(key,None)
    if engine=='plain':env['SRE_DISABLE_EXTENSION']='1'
    if high:env['HDR_FILE']=str(Path('data/hdr310/clip'+str(rate)+'.h264').resolve())
    if kind=='sim':env['SIM_WHITE']='203'
    with open(lab/'test.log','w') as f:
        rc=sp.run(['node','web/tests/'+('hdrEnhance' if high else 'srHall')+'.mjs'],env=env,stdout=f,stderr=sp.STDOUT,timeout=95)
    if rc.returncode!=0:
        print(lab.name,'failed',(lab/'test.log').read_text(errors='replace')[-480:],flush=True)
        return False
    result=json.loads((lab/'result.json').read_text())[0]
    print(lab.name, {k:result.get(k) for k in ('fps','gpu','vram','ai','shared','paths','p95','elapsed')},flush=True)
    if engine in ('driver','sdk','plain'):
        if high:
            if result['paths'].get('RTX HDR',0)!=result['frames']:
                raise RuntimeError('Unexpected fallback from HDR worker')
        elif result['shared']!=result['frames']:
            raise RuntimeError('Unexpected fallback from shared textures')
    return True
if __name__=='__main__':
    tag,kind,rate,count,*engines=sys.argv[1:]
    for engine in engines:
        if not hall(tag,engine,int(rate),kind,int(count)):sys.exit(1)
