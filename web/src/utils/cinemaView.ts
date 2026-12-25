import type { ScreenFrame } from './screenTransport';
export const cinemaDistances = ['远', '标准', '近'] as const;
export const cinemaHeights = ['低', '居中', '高'] as const;
export type CinemaView = { distance: typeof cinemaDistances[number]; height: typeof cinemaHeights[number] };
const fill = { 远: 0.74, 标准: 0.86, 近: 0.94 };
const elevation = { 低: -1, 居中: 0, 高: 1 };
const storageKey = 'syncstage_cinema_view';

// Lateral turns must keep a level horizon. Only looking down removes the
// off-axis framing, so the armrest still aligns with the gaze ray.
export function seatedLensShift(shift:number,pitch:number){
  const down=Math.max(0,Math.min(1,(-pitch-.14)/.62));
  return shift*(1-down*down*(3-2*down));
}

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

// Level two-point perspective from the occupied seat. Fit the nearest
// screen edge as well as the centre, especially in the front corner seats.
export const seatEye={height:.805,depth:.155} as const;
export function frameSeat(x:number, eyeY:number, eyeZ:number, aspect:number, frame:ScreenFrame){
  const depth=eyeZ-frame.z, distance=Math.hypot(depth,x);
  const near=distance-frame.width*.5*Math.abs(x)/distance;
  const extent=frame.width*.5*depth/distance;
  const span=Math.max(.95,frame.height/(near*.81),2*extent/(near*.865*Math.max(.01,aspect)));
  const centre=(frame.y-eyeY)/distance/span;
  // Leave enough headroom on the near side even in an oblique seat.
  const shift=Math.max(centre-.073,(frame.y+frame.height*.5-eyeY)/near/span-.442);
  return { fov:Math.atan(span/2)*360/Math.PI, shift };
}

// The whole near rectangle must fit in the eye's clear sphere, even with
// lens shift and an ultrawide window. Preserve the original depth range
// whenever possible. Changing near does not change the framing or FOV.
export function seatNearPlane(projection: ArrayLike<number>){
  const x=(1+Math.abs(projection[8]))/projection[0];
  const y=(1+Math.abs(projection[9]))/projection[5];
  return Math.min(.1,.16/Math.sqrt(1+x*x+y*y));
}
