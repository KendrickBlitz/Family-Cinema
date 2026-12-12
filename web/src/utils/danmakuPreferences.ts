export const densities = ['正常', '较多', '重叠'] as const;
export const speeds = ['很慢', '较慢', '适中', '较快', '很快'] as const;
export interface DanmakuPreferences {
  area: number;
  density: typeof densities[number];
  opacity: number;
  size: number;
  speed: number;
}

export const defaults: DanmakuPreferences = { area: 100, density: '正常', opacity: 65, size: 100, speed: 2 };

export function parsePreferences(raw: string | null): DanmakuPreferences {
  if (!raw) return defaults;
  try {
    const data = JSON.parse(raw);
    const read = (key: 'area' | 'opacity' | 'size' | 'speed', min: number, max: number, step: number) =>
      Number.isInteger(data?.[key]) && data[key] >= min && data[key] <= max && data[key] % step === 0
        ? data[key] as number : defaults[key];
    return {
      area: read('area', 20, 100, 20),
      density: densities.includes(data?.density) ? data.density : defaults.density,
      opacity: read('opacity', 10, 100, 5),
      size: read('size', 50, 175, 5),
      speed: read('speed', 0, 4, 1),
    };
  } catch { return defaults; }
}

export function danmakuGeometry(prefs: DanmakuPreferences, height: number, lowLoad: boolean) {
  const fontSize = Math.round(34 * prefs.size / 100);
  const stroke = Math.max(3, Math.round(fontSize * 0.16));
  const available = Math.floor(height * prefs.area / 100);
  const dense = prefs.density !== '正常';
  const step = Math.ceil(fontSize * (dense ? 1.28 : 1.55));
  const rows = Math.max(1, Math.min(lowLoad ? (dense ? 8 : 5) : (dense ? 20 : 12), Math.floor(available / step)));
  return {
    rows, step, top: Math.floor((step - fontSize) / 2),
    font: 'bold ' + fontSize + 'px "Microsoft YaHei", "PingFang SC", sans-serif',
    stroke, speed: [100, 145, 195, 260, 340][prefs.speed],
    gap: dense ? 24 : 72, overlap: prefs.density === '重叠',
    alpha: prefs.opacity / 100, available,
  };
}
