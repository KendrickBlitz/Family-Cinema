"""Pack the Cycles scalar passes in a single linear RGB data texture."""
from pathlib import Path
import struct
import json
import hashlib
import zlib
import numpy as np

web = Path(__file__).resolve().parents[1]
root = web.parent / 'data' / 'hall-bake' / 'nordic-arc'
manifest = (root/'scene.json').read_bytes()
digest = hashlib.sha256(manifest)
for item in json.loads(manifest)['meshes']:
    digest.update((root/item['file']).read_bytes())
if (root/'passes.sha256').read_text() != digest.hexdigest():
    raise RuntimeError('Bake is incomplete or out of date')
light = np.load(root/'irradiance.npy')
ao = np.load(root/'occlusion.npy')[:,:,0]
assert light.shape == (2048,2048,3) and ao.shape == (2048,2048)
assert light[:,:,2].max() > .1 and ao.mean() > .1

def soften(a, passes):
    # Separable binomial filter. Keep the support inside the UV gutter.
    for _ in range(passes):
        for axis in (0,1):
            a = .25 * (np.roll(a,1,axis) + 2*a + np.roll(a,-1,axis))
    return a

# Square-root encoding keeps shadow detail. Isolate the short-range pools
# of the guide LEDs from the faint, noisy tail of their indirect bounce.
# Filter in linear light before encoding. The four-texel extension keeps
# these kernels inside their own charts, including the slim door reveals.
house = np.sqrt(soften(np.clip(light[:,:,0],0,4),4))*.5
guide = np.sqrt(np.clip((soften(np.clip(light[:,:,2],0,1),3)-.016)*2,0,1))
visibility = soften(ao,2)
rgb = np.stack((house, visibility, guide), axis=2)
assert np.isfinite(rgb).all()
# Cycles uses a bottom-left origin. PNG scanlines are top first.
pixels = np.rint(np.clip(rgb[::-1],0,1)*255).astype('uint8')
def chunk(tag, data):
    return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))

scanlines = b''.join(b'\x01'+row.tobytes() for row in
                     np.diff(pixels,axis=1,prepend=np.zeros((2048,1,3),'uint8')))
out = root/'hall-arc-light.png'
out.parent.mkdir(parents=True,exist_ok=True)
out.write_bytes(b'\x89PNG\r\n\x1a\n' +
                chunk(b'IHDR',struct.pack('>IIBBBBB',2048,2048,8,2,0,0,0)) +
                chunk(b'IDAT',zlib.compress(scanlines,9)) + chunk(b'IEND',b''))
print(out, out.stat().st_size)
