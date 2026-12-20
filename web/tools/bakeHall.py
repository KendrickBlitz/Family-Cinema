"""Run Blender in background mode with --factory-startup --python-exit-code 1.
Input is produced by exportHall.mjs. No .blend file or Blender dependency ships.
"""
from pathlib import Path
import json
import sys
import hashlib
import bpy
import numpy as np
from mathutils import Matrix, Vector

root = Path(__file__).resolve().parents[2] / 'data' / 'hall-bake' / 'nordic-arc'
args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
if args not in (['--check'], ['--bake']):
    raise ValueError('Choose --check or --bake after --')
manifest = (root/'scene.json').read_bytes()
model = json.loads(manifest)
assert model['model'] == 'nordic-arc'
digest = hashlib.sha256(manifest)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.max_bounces = 3
scene.cycles.diffuse_bounces = 3
scene.cycles.use_adaptive_sampling = False
scene.cycles.use_denoising = False
scene.render.bake.margin_type = 'EXTEND'
if args == ['--bake']:
    devices = bpy.context.preferences.addons['cycles'].preferences
    try:
        devices.compute_device_type = 'OPTIX'
        devices.refresh_devices()
        for device in devices.devices:
            device.use = device.type == 'OPTIX'
        if any(d.use for d in devices.devices):
            scene.cycles.device = 'GPU'
    except (TypeError, RuntimeError):
        scene.cycles.device = 'CPU'
    print('Bake device', scene.cycles.device, flush=True)

# Use neutral diffuse reflectance so the two disjoint emitter channels remain
# separable even after several bounces. Apply lamp colour at runtime.
def diffuse(name, rho):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    output = nodes.new('ShaderNodeOutputMaterial')
    shader = nodes.new('ShaderNodeBsdfDiffuse')
    shader.inputs[0].default_value = (rho, rho, rho, 1)
    mat.node_tree.links.new(shader.outputs[0], output.inputs[0])
    return mat

receivers, blockers, masks = [], [], []
for item in model['meshes']:
    raw = (root/item['file']).read_bytes()
    digest.update(raw)
    data = np.frombuffer(raw, '<f4').reshape(-1,3,5)
    assert len(data) == item['triangles'] and np.isfinite(data).all()
    if item['name'] == 'mask':
        assert not data[:,:,3:].any()
        masks.append(data)
        continue
    valid = data[:,:,3] > 0
    assert (valid.all(1) == valid.any(1)).all()
    assert valid.all(1).sum() == item['receivers']
    receivers.append(data[valid.all(1)])
    blockers.append(data[~valid.any(1)])

def mesh(name, chunks, rho, uv=False):
    data = np.concatenate(chunks).reshape(-1,5)
    geo = bpy.data.meshes.new(name)
    geo.from_pydata(data[:,:3].tolist(), [], np.arange(len(data)).reshape(-1,3).tolist())
    geo.update()
    if uv:
        layer = geo.uv_layers.new(name='Lightmap')
        layer.data.foreach_set('uv', data[:,3:].flatten())
    obj = bpy.data.objects.new(name,geo)
    scene.collection.objects.link(obj)
    obj.data.materials.append(diffuse(name,rho))
    return obj

shell = mesh('Architecture', receivers, .29, True)
mesh('Seats and trim', blockers, .14)
# The screen is a black terminator. Its changing radiance belongs solely to
# the existing real-time screen transport.
assert len(masks) == 1
mesh('Mask', masks, 0.)

def lamp(name, pos, target, axis, width, depth, power, guide=False):
    light = bpy.data.lights.new(name, 'AREA')
    light.shape = 'RECTANGLE'
    light.size, light.size_y = width,depth
    light.energy = power
    light.color = (0,0,1) if guide else (1,0,0)
    obj = bpy.data.objects.new(name, light)
    scene.collection.objects.link(obj)
    obj.location = pos
    normal = (Vector(pos)-Vector(target)).normalized()
    right = (Vector(axis)-normal*normal.dot(Vector(axis))).normalized()
    assert normal.length > .99 and right.length > .99 and min(width,depth,power) > 0
    obj.rotation_euler = Matrix((right,normal.cross(right),normal)).transposed().to_euler()

for light in model['lights']:
    assert light['name'] in {'Cove','Lintel','Rear','Aisle'}
    lamp(**light)
assert sum(bool(light.get('guide')) for light in model['lights']) == 14

shell.select_set(True)
bpy.context.view_layer.objects.active = shell
tree = shell.data.materials[0].node_tree
target = tree.nodes.new('ShaderNodeTexImage')
tree.nodes.active = target
def bake(name, size, samples, kind, **options):
    scene.cycles.samples = samples
    img = bpy.data.images.new(name,size,size,float_buffer=True,alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    target.image = img
    tree.nodes.active = target
    bpy.ops.object.bake(type=kind,margin=size//410,use_clear=True,**options)
    pixels = np.empty(size*size*4,'f')
    img.pixels.foreach_get(pixels)
    a = pixels.reshape(size,size,4)[:,:,:3]
    assert np.isfinite(a).all() and a.max() > .01
    np.save(root/name,a)
    print(name, np.percentile(a,[25,50,90,99,100],axis=(0,1)),flush=True)

if args == ['--check']:
    print('Nordic Arc check OK:', len(shell.data.polygons), 'receivers,',
          len(model['lights']), 'static lamps, black mask. No bake.')
else:
    stamp = root/'passes.sha256'
    stamp.write_text('pending')
    # The long coves are small targets from the opposite wall. Give the
    # indirect pass enough samples to avoid fixed speckle in the felt.
    bake('irradiance',2048,1024,'DIFFUSE',pass_filter={'DIRECT','INDIRECT'})
    # Local occlusion only. Long-range shadowing is already present in irradiance.
    ao = tree.nodes.new('ShaderNodeAmbientOcclusion')
    ao.inputs['Distance'].default_value = .68
    ao.samples = 8
    emit = tree.nodes.new('ShaderNodeEmission')
    tree.links.new(ao.outputs[0],emit.inputs[0])
    tree.links.new(emit.outputs[0],tree.nodes.get('Material Output').inputs[0])
    bake('occlusion',2048,16,'EMIT')
    stamp.write_text(digest.hexdigest())
