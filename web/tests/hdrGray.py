"""Windows viewer composition check. No display access without --toggle."""
import argparse
import json
import math
import subprocess
import time
from pathlib import Path


def capture(mode):
    raw = subprocess.check_output(
        ['node', 'web/tests/hdrEnhance.mjs', '--gray', mode], timeout=100)
    return json.loads(raw)


def run(screen, switch, measure=capture):
    addr, before = screen()
    if before['enabled'] or not before['supported'] or before['mode'] not in ('SDR', 'WCG'):
        raise RuntimeError('Start with one HDR-capable display and Windows HDR disabled')
    base = measure('sdr')
    if screen() != (addr, before):
        raise RuntimeError('Display changed during baseline')
    try:
        switch(addr, True)
        current, during = screen()
        if current != addr or not during['enabled'] or during['mode'] != 'HDR':
            raise RuntimeError('Unexpected HDR display')
        hdr = measure('hdr')
    finally:
        for _ in range(3):
            try:
                current, now = screen()
                if current != addr:
                    raise RuntimeError('Display changed. Check Windows HDR manually')
                if now['enabled']:
                    switch(addr, False)
                if screen() == (addr, before):
                    break
            except (OSError, RuntimeError):
                pass
            time.sleep(1)
        else:
            raise RuntimeError('Could not confirm restoration. Check Windows HDR manually')
    return dict(mode=before['mode'], base=base, hdr=hdr, system=during['sdrWhite'])


def validate(base, hdr, system, mode):
    # Independent expected midtone. Never take the shader's reported target as proof.
    peak = hdr['peak']
    limit = hdr.get('sustained') or peak
    if not 60 <= limit <= peak:
        limit = peak
    calibrated = min(system, 100, peak * .55, limit * .85)
    errors = []
    if abs(hdr['white'] - system) > 1:
        errors.append('Native and Windows reference whites disagree')
    for label, data in [(mode, base), ('HDR', hdr)]:
        for name in (['off', 'smart', 'uncal', 'black', 'darkroom'] if label == 'HDR'
                     else ['off', 'black', 'darkroom']):
            sample = data['cases'][name]
            film, room = sample['film'], sample.get('spatialMean',sample['room'])
            tag = label + '/' + name
            if len(film) != 16 or len(room) != 6 or not all(map(math.isfinite, film + room)):
                raise ValueError(tag + ' invalid samples')
            active = label == 'HDR' and name != 'off' and (name != 'uncal' or peak > system)
            if sample['active'] != active or (active and sample['path'] != 'SDR smart'):
                errors.append(tag + ' unexpected enhancement path')
            print(f'{tag:14} gray128={film[11]:7.2f} max={max(film):7.2f} room={sum(room)/6:.3f}')
            if name in ('black', 'darkroom'):
                if max(map(abs, film + room)) > .08:
                    errors.append(tag + ' lifted black or residual light')
                continue
            white = 80 if label != 'HDR' else calibrated if name == 'smart' else system
            if abs(film[0]) > .05 or any(x >= y for x, y in zip(film, film[1:])):
                errors.append(tag + ' clipped or non-monotonic ramp')
            if abs(film[11] - .21586 * white) > .012 * white:
                errors.append(tag + ' gray128 target %.2f' % (.21586 * white))
            if name == 'off' and abs(film[-1] - white) > .03 * white:
                errors.append(tag + ' unexpected white')
            if label == 'HDR':
                ref = base['cases']['off'].get('spatialMean',base['cases']['off']['room'])
                if sum(ref) < .1 or not .4 * sum(ref) <= sum(room) <= 1.5 * sum(ref):
                    errors.append(tag + ' room exposure differs from SDR')
    for group in (base,hdr):
        for sample in group.get('samples',[]):
            if len(sample['patches']) != 48*27 or abs(sample['pts']-sample['t']) > .02:
                errors.append('incorrect video time or viewport')
            if group is hdr:
                expected = min(system,sample['target'],peak*.55,limit*.85)
                if not sample['active'] or sample['path']!='SDR smart' or abs((sample['film'] or 0)-expected)>.05:
                    errors.append('selected video enhancement not active or stale brightness')
            elif sample['active']:
                errors.append('SDR reference unexpectedly enhanced')
    if errors:
        raise AssertionError(', '.join(errors))


def self_test():
    # Include a failed capture after enabling HDR, without importing Windows APIs.
    state = dict(mode='WCG', enabled=False, supported=True, sdrWhite=480)
    def switch(addr, value):
        state.update(enabled=value, mode='HDR' if value else 'WCG')
    def fail(mode):
        if mode == 'hdr':
            raise TimeoutError()
    try:
        run(lambda: (1, state.copy()), switch, fail)
    except TimeoutError:
        if state['mode'] == 'WCG' and not state['enabled']:
            print('Offline recovery test passed')
            return
    raise AssertionError('Recovery failed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(allow_abbrev=False)
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--toggle', action='store_true', help='temporarily enable Windows HDR')
    action.add_argument('--check', action='store_true', help='validate saved measurements offline')
    args = parser.parse_args()
    path = Path('data/hdr-gray-test/report.json')
    if args.toggle:
        from hdrLab import screen, switch
        report = run(screen, switch)
        print('Restored', report['mode'])
        path.write_text(json.dumps(report, indent=2))
        validate(**report)
    elif args.check:
        validate(**json.loads(path.read_text()))
    else:
        self_test()
