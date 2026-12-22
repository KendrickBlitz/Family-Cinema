"""Build an immutable decoder or RTX asset and pin its identity BEFORE cargo build."""
from pathlib import Path
import argparse, hashlib, json, zipfile

FILES = ['SyncStageDecode.exe','avcodec-63.dll','avutil-61.dll',
         'COPYING.LGPLv2.1.txt','FFmpeg.txt','build-codec-libs.sh']

def sha(data):
    return hashlib.sha256(data).hexdigest()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--worker', type=Path, default=Path('data/codec38/codec'))
    ap.add_argument('--dest', type=Path, default=Path('data/codecHI'))
    ap.add_argument('--pin', action='store_true')
    ap.add_argument('--rtx', action='store_true', help='Use a signature-checked directory from copy-video-engines.ps1')
    ap.add_argument('--previous', type=Path, help='Explicit compatible previous RTX lock for this worker ABI')
    args = ap.parse_args()
    names = FILES
    component = 'decoder-win64-v2'
    lock = Path('desktop/codec/codec-lock.json')
    if args.rtx:
        component = 'rtx-win64-v1'
        lock = Path('desktop/rtx/rtx-lock.json')
        names = ['SyncStageVsr.exe', 'nvngx_vsr.dll','NVIDIA_RTX_Video_SDK_License.pdf','component.json']
        meta = json.loads((args.worker/'component.json').read_bytes())
        if {name:sha((args.worker/name).read_bytes()).upper() for name in names[:-1]} != meta['files']:
            raise SystemExit('Unexpected RTX inventory')
    args.dest.mkdir(exist_ok=True, parents=True)
    import io
    output = io.BytesIO()
    entries = {}
    with zipfile.ZipFile(output,'w') as z:
        for name in names:
            data = (args.worker/name).read_bytes()
            item = zipfile.ZipInfo(name)
            item.create_system = 0
            z.writestr(item,data,compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
            entries[name] = sha(data)
    archive = output.getvalue()
    digest = sha(archive)
    manifest = {'size':len(archive),'sha256':digest,'files':entries}
    if args.previous:
        if not args.rtx:
            raise SystemExit('Previous pins apply to RTX only')
        prior=json.loads(args.previous.read_bytes())
        prior.pop('previous',None)
        if set(prior['files'])!=set(names) or prior['sha256']==digest:
            raise SystemExit('Expected a different, compatible RTX lock')
        manifest['previous']=prior
    file = args.dest / f'syncstage-{component}-{digest[:16]}.zip'
    file.write_bytes(archive)
    print(file, len(archive), digest)
    if args.pin:
        lock.write_bytes((json.dumps(manifest, indent=2)+'\n').encode())
    elif json.loads(lock.read_text()) != manifest:
        raise SystemExit("Mismatch with the compiled pin. Verify artifacts before using --pin.")

if __name__ == '__main__':
    main()
