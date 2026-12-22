"""Offline reciprocal holographic radiance cascades for the 16:9 cinema.
Run with Python 3 + NumPy. No runtime solver, downloaded code or film frames.
A ray's two directional energies are linear in emission for fixed extinction.
Each sibling pair contributes a bilinear interaction. Its derivative sends
incident radiance back along exactly the same paths in reverse order.
"""
from pathlib import Path
import numpy as np


def joins(span):
    # A half displacement lies on integer rows. Interpolate odd slopes.
    for parity in (0, 1):
        slope = np.arange(-span + parity, span + 1, 2)[:, None]
        for bend in ((0,) if parity == 0 else (-1, 1)):
            left = (slope + bend) // 2
            right = slope - left
            yield (slice(parity, None, 2), left + span // 2,
                   right + span // 2, left, 1.0 if not parity else 0.5)


def sweep(optical_depth, emission):
    n = len(optical_depth)
    rows = np.arange(n + 1)[None, :]
    # A black guard row prevents transport wrapping across the domain.
    trans = np.pad(np.exp(-optical_depth * .5), ((0, 0), (0, 1)))
    source = np.pad(emission * trans[:, :n, None], ((0, 0), (0, 1), (0, 0)))
    count = source.shape[-1]
    stack = []
    span = 1
    # Entries are indexed by slab, vertical displacement and starting row.
    end = (rows + np.arange(-1, 2)[:, None]) % (n + 1)
    a = trans[:, None, :, None]
    b = trans[:, end, None]
    forward = .5 * (source[:, None] * b + source[:, end])
    reverse = .5 * (source[:, end] * a + source[:, None])
    attenuation = a * b
    while span < n:
        stack.append((forward, reverse, attenuation))
        span *= 2
        shape = (n // span, 2 * span + 1, n + 1)
        f, r = (np.zeros((*shape, count), 'f') for _ in range(2))
        t = np.zeros((*shape, 1), 'f')
        for sl, i, j, dy, w in joins(span):
            mid = (rows + dy) % (n + 1)
            l, h = (slice(0, None, 2), i, rows), (slice(1, None, 2), j, mid)
            f[:, sl] += w * (forward[h] + forward[l] * attenuation[h])
            r[:, sl] += w * (reverse[l] + reverse[h] * attenuation[l])
            t[:, sl] += w * attenuation[l] * attenuation[h]
        forward, reverse, attenuation = f, r, t
    # Angular integrals on [-pi/4,pi/4]. The transposed interpolation
    # propagates both the cone measure and the external illumination.
    edges = np.clip((np.arange(2*n+2)-n-.5)/n, -1., 1.)
    cones = np.diff(np.arctan(edges)).astype('f')
    df, dr = np.zeros_like(forward), np.zeros_like(reverse)
    while stack:
        forward, reverse, attenuation = stack.pop()
        cf, cr = np.zeros_like(forward), np.zeros_like(reverse)
        subtended = np.zeros(span + 1, 'f')
        for sl, i, j, dy, w in joins(span):
            mid = (rows + dy) % (n + 1)
            l, h = (slice(0, None, 2), i, rows), (slice(1, None, 2), j, mid)
            omega = cones[sl][None, :, None, None]
            cf[l] += w * (df[:, sl] * attenuation[h] + omega * reverse[h])
            cr[h] += w * (dr[:, sl] * attenuation[l] + omega * forward[l])
            cf[h] += w * df[:, sl]
            cr[l] += w * dr[:, sl]
            subtended[i[:, 0]] += w * cones[sl]
        cones, df, dr = subtended, cf, cr
        span //= 2
    response = np.zeros_like(source)
    for k in range(3):
        e = end[k]
        omega = cones[k]
        response += df[:, k]*b[:, k] + dr[:, k] + .5*omega*source[:, e]
        response[:, e] += dr[:, k]*a[:, 0] + df[:, k] + .5*omega*source
    return .5 * response[:, :n] * trans[:, :n, None]


def solve(depth, lights):
    return sweep(depth, lights) + sweep(depth.T, lights.swapaxes(0, 1)).swapaxes(0, 1)


def field():
    y, x = np.mgrid[-128:128, -128:128].astype('f') + .5
    radius = np.hypot(x, y)
    phase = np.arctan2(y, x)
    depth = .012 + np.clip(48.6-radius, 0, 1)*8
    # Two staggered, slotted baffles under the rim of the aperture.
    for r, shift, period, opening in [(55, .3, 11, .36), (61, .8, 7, .56)]:
        blade = np.cos(phase*period + shift + .27*(radius-r))
        depth += np.clip(1.95-np.abs(radius-r), 0, 1)*np.clip((blade-opening)*4, 0, 1)*2.3
    lamps = []
    for angle in np.arange(12) * np.pi/6:
        distance = np.hypot(x-50.6*np.cos(angle), y-50.6*np.sin(angle))
        lamps.append(np.exp(-.5*(distance/1.45)**2))
    lights = np.stack(lamps, -1).astype('f')
    # Batch to bound memory usage. R8 stores sqrt of linear irradiance.
    flux = np.concatenate([solve(depth, group) for group in np.split(lights, 3, -1)], -1)
    # Filter the grid-scale edges of oblique baffles in linear light.
    for axis in (0, 1):
        flux = .55*flux + .225*(np.roll(flux, 1, axis)+np.roll(flux, -1, axis))
    visible = flux[56:200].transpose(2, 0, 1)
    return np.rint(255*np.sqrt(np.clip(visible/6, 0, 1))).astype('u1')


if __name__ == '__main__':
    # Check reciprocity and superposition before quantizing.
    rng = np.random.default_rng(4)
    inputs = rng.random((32, 32, 2), dtype=np.float32)
    depth = rng.random((32, 32), dtype=np.float32)
    out = solve(depth, inputs)
    np.testing.assert_allclose((inputs[..., 0]*out[..., 1]).sum(),
                               (inputs[..., 1]*out[..., 0]).sum(), rtol=1e-5)
    np.testing.assert_allclose(solve(depth, inputs.sum(-1, keepdims=True))[..., 0],
                               out.sum(-1), rtol=1e-5)
    atlas = field()
    assert atlas.shape == (12, 144, 256) and atlas.max() > 100
    target = Path(__file__).resolve().parents[1]/'web/public/standby/arc-v1.bin'
    target.parent.mkdir(exist_ok=True)
    target.write_bytes(atlas.tobytes())
    print(target.name, atlas.nbytes, np.percentile(atlas, (50, 75, 90, 95, 99, 99.9, 100)))

