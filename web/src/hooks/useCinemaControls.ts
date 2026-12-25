import { useEffect, useRef } from 'react';

// Idle fades only change the overlay. Avoid React renders on pointer movement,
// and keep the WebGL drawing buffer the same size when controls disappear.
export function useCinemaControls(enabled: boolean, interactive: boolean) {
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = shell.current;
    if (!enabled || !root) return;
    let timeout = 0;
    let deadline = 0;
    const hide = () => {
      const remaining = deadline - performance.now();
      if (remaining > 0) {
        timeout = window.setTimeout(hide, remaining);
        return;
      }
      timeout = 0;
      root.dataset.cinemaIdle = 'true';
    };
    const wake = () => {
      if(root.dataset.freeLook)return;
      deadline = performance.now() + 2500;
      if (timeout) return;
      delete root.dataset.cinemaIdle;
      timeout = window.setTimeout(hide, 2500);
    };
    const events = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focusin', 'fullscreenchange'];
    for (const name of events) document.addEventListener(name, wake, { capture: true, passive: true });
    root.addEventListener('syncstage-unlock',wake);
    wake();
    return () => {
      root.removeEventListener('syncstage-unlock',wake);
      window.clearTimeout(timeout);
      delete root.dataset.cinemaIdle;
      for (const name of events) document.removeEventListener(name, wake, true);
    };
  }, [enabled]);

  // Hover feedback belongs to the room, even while the idle timer is
  // disabled for an open panel or before a movie has been selected.
  useEffect(()=>{
    const root=shell.current;
    if(!root||!interactive)return;
    // A single pointer sample per display frame. Move light inside the
    // hovered hit area, never the panel or the pointer targets themselves.
    const reduce=window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame=0,latest:Element|null=null,x=0,y=0;
    const light=()=>{
      frame=0;
      const hit=latest;
      latest=null;
      if(!hit?.isConnected||root.dataset.freeLook||reduce.matches||
          document.documentElement.dataset.uiMotion==='false')return;
      // A high polling rate mouse can deliver many events per frame.
      // Resolve the final target once, including moves between SVG children.
      const button=hit.closest('button:enabled');
      if(!(button instanceof HTMLButtonElement)||
          !button.closest('.rp-tools,.sc-shelf,.rp-sheet[data-center=true]'))return;
      const rect=button.getBoundingClientRect();
      const left=Math.round(x-rect.left)+'px',top=Math.round(y-rect.top)+'px';
      if(button.style.getPropertyValue('--sc-x')!==left)button.style.setProperty('--sc-x',left);
      if(button.style.getPropertyValue('--sc-y')!==top)button.style.setProperty('--sc-y',top);
    };
    const follow=(event:PointerEvent)=>{
      if(root.dataset.freeLook||event.pointerType!=='mouse'||event.buttons||
        reduce.matches||document.documentElement.dataset.uiMotion==='false')return;
      latest=event.target instanceof Element?event.target:null;
      x=event.clientX;y=event.clientY;
      if(!frame)frame=requestAnimationFrame(light);
    };
    root.addEventListener('pointermove',follow,{passive:true});
    return ()=>{
      root.removeEventListener('pointermove',follow);
      cancelAnimationFrame(frame);
    };
  },[interactive]);
  return shell;
}
