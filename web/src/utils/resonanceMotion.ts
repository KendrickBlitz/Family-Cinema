// Shared visual cues and zero-based seating coordinates.
export const resonanceInk={ice:'#65DACB',gold:'#E8BE86',silver:'#C9DDEA',violet:'#847CAF'};
export const resonanceGlyphs='.:+*#01<>/=S';
export function heartbeatAt(seconds:number){
  const a=seconds*5,b=(seconds-.45)*6;
  return Math.exp(-a*a)+.444*Math.exp(-b*b);
}
// One double beat per second, with a gentle six-second variation that
// closes cleanly on the 24-second team loop. Independent of morph speed.
export const glyphBeatSpread=.055;
export function teamHeartbeatAt(seconds:number){
  const breath=Math.sin(seconds*Math.PI/3);
  const clock=seconds+.018*breath;
  const phase=clock-Math.floor(clock);
  return heartbeatAt((phase-.32)*1.7)*(.95+.05*breath);
}
export function archDepth(layer:number,forward:number){
  return 1/(1+.447*layer-.095*forward);
}
// Match the selector: seat 1 at the upper left, 11 at the centre.
export const seatRows=3,seatColumns=7;
export function seatCenter(slot:number,point:{x:number;y:number}){
  const row=Math.floor(slot/seatColumns),col=slot%seatColumns;
  point.x=(col-3)*(.171+row*.011);
  point.y=(1-row)*.192;
}
