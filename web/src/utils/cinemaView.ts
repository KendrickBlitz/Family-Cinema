export const cinemaDistances = ['远', '标准', '近'] as const;
export const cinemaHeights = ['低', '居中', '高'] as const;
export type CinemaView = { distance: typeof cinemaDistances[number]; height: typeof cinemaHeights[number] };
const fill = { 远: 0.74, 标准: 0.86, 近: 0.94 };
const elevation = { 低: -1, 居中: 0, 高: 1 };
const storageKey = 'syncstage_cinema_view';

export function readCinemaView(): CinemaView {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (cinemaDistances.includes(saved?.distance) && cinemaHeights.includes(saved?.height)) {
      return { distance: saved.distance, height: saved.height };
    }
  } catch { /* Restricted storage or invalid data. */ }
  return { distance: '标准', height: '居中' };
}

export function saveCinemaView(view: CinemaView) {
  try { localStorage.setItem(storageKey, JSON.stringify(view)); } catch { /* Session only. */ }
}

// Work in world units on the screen plane, after the host's crop/aspect mapping.
// Parallel axes keep the picture rectangular. Use only the available margin for elevation.
export function frameCinema(view: CinemaView, width: number, height: number, aspect: number) {
  const visibleHeight = Math.max(height, width / Math.max(0.01, aspect)) / fill[view.distance];
  const rise = elevation[view.height] * Math.min(0.55, (visibleHeight - height) * 0.4);
  const distance = 5.7;
  return { distance, rise, fov: Math.atan2(visibleHeight / 2, distance) * 360 / Math.PI };
}
