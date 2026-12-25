import {trackPanelClip} from '../utils/spatialAim';
import {useLayoutEffect,useRef,type MouseEvent} from 'react';

type Source={x:number;y:number;scroll:number;height:number};
type Page={depth:number;height?:number};

// Animate only the local glass and its contents. The scene owns the
// position. Never keep a second, interactive copy of the previous page.
export function usePanelTransition(page:string|undefined,depth:number){
  const sheet=useRef<HTMLElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const previous=useRef<Page>();
  const origin=useRef<Source>();
  const path=useRef<Source[]>([]);
  // Ignore the common zero-to-zero reset. Even assigning scrollTop=0
  // synchronously flushes style and layout on a newly mounted page.
  const scrolled=useRef(false);
  function onScroll(){scrolled.current=!!scroll.current?.scrollTop}
  function capture(e:MouseEvent<HTMLElement>){
    const button=e.target instanceof Element?e.target.closest('button'):null;
    const body=scroll.current;
    if(!button||!body)return;
    const area=body.getBoundingClientRect(),hit=button.getBoundingClientRect();
    if(!area.width||!area.height)return;
    origin.current={
      x:(hit.left+hit.width/2-area.left)/area.width,
      y:(hit.top+hit.height/2-area.top)/area.height,
      scroll:body.scrollTop,height:e.currentTarget.getBoundingClientRect().height
    };
  }
  useLayoutEffect(()=>{
    const panel=sheet.current,body=scroll.current,old=previous.current;
    if(!page||!panel||!body){
      previous.current=origin.current=undefined;
      panel?.style.removeProperty('--sheet-rise');
      path.current.length=0;
      return;
    }
    const center=panel.dataset.center==='true';
    const source=origin.current;
    origin.current=undefined;
    const opening=!old;
    const forward=!!old&&depth>old.depth,back=!!old&&depth<old.depth;
    const place=back?path.current[depth-1]:source;
    if(forward&&source)path.current[old.depth-1]=source;
    if(back)path.current.length=Math.max(0,depth-1);
    const target=back?place?.scroll??0:0;
    // A smaller child should stay in view even when opened from the
    // highest row. Offset its glass once, never track the moving reticle.
    const shell=panel.closest<HTMLElement>('.room-shell');
    const motion=center&&document.documentElement.dataset.uiMotion!=='false'&&
      !matchMedia('(prefers-reduced-motion: reduce)').matches&&!!body.animate;
    const dock=motion&&opening&&!shell?.dataset.freeLook&&!shell?.dataset.lookReturn
      ?shell?.querySelector<HTMLElement>('.rp-tools button[aria-expanded=true]'):null;
    // A gaze opening is a pure scale. Only the dock needs exact pixels.
    // A later button press captures the actual (possibly resized) height.
    const measure=!!dock||!opening&&center&&(!!shell?.dataset.pinned||motion);
    const height=measure?panel.offsetHeight:0;
    previous.current={depth,height:height||undefined};
    const before=Number.parseFloat(panel.style.getPropertyValue('--sheet-rise'))||0;
    let shift=0;
    if(center&&!opening&&shell?.dataset.pinned){
      const bounds=panel.getBoundingClientRect();
      const top=bounds.top-before;
      const limit=Math.max(0,innerHeight*.41-height/2);
      shift=Math.min(limit,Math.max(-limit,Math.max(12-top,Math.min(0,innerHeight-12-top-bounds.height))));
    }
    if(target||scrolled.current||source?.scroll){
      body.scrollTop=target;
      scrolled.current=!!target;
    }
    if(shift!==before)panel.style.setProperty('--sheet-rise',shift+'px');
    if(!motion||(measure&&!height))return;
    const duration=dock?390:back?270:330;
    const ease='cubic-bezier(.2,.84,.23,1)';
    const settle='cubic-bezier(.22,.86,.24,1.045)';
    const animations:Animation[]=[];
    // Lay out the destination once, independently of its visual transition.
    const from=source?.height??old?.height??height;
    const reveal=dock?72:!opening&&Math.abs(from-height)>45?42:0;
    if(dock){
      // Keep the toolbar stationary. Grow a capsule at the actual button,
      // then round the expanding glass into its final silhouette.
      const r=dock.getBoundingClientRect(),p=panel.getBoundingClientRect();
      const dx=r.left+r.width/2-p.left-p.width/2,dy=r.bottom-p.bottom;
      animations.push(panel.animate([
        {opacity:.26,transform:'translate('+dx+'px,'+dy+'px) scale(.32,'+Math.min(.65,r.height/height)+')'},
        {opacity:1,transform:'translate(0px,0px) scale(1,1)'}
      ],{duration,easing:settle}));
    }else if(opening){
      animations.push(panel.animate([{opacity:0,scale:'.84'},{opacity:1,scale:'1'}],
        {duration,easing:settle}));
    }else if(!shell?.dataset.pinned&&Math.abs(from-height)<=45){
      // The dock has a fixed lower edge, independent of head movement.
      animations.push(panel.animate([
        {transform:'scale('+(back?1.012:.982)+','+Math.max(.15,Math.min(5,from/height))+')'},
        {transform:'scale(1,1)'}
      ],{duration,easing:settle}));
    }else{
      // Keep the frosted surface at native scale across large height changes.
      // Gaze expands around the centre, docked glass from the lower edge.
      if(Math.abs(from-height)>.5){
        const pinned=!!shell?.dataset.pinned;
        const delta=(height-from)/(pinned?2:1);
        const start=Math.max(0,delta),end=Math.max(0,-delta);
        const box=end?{height:from+'px',paddingTop:end+'px',paddingBottom:(pinned?end:0)+'px'}:{};
        const frame=(inset:number)=>({
          ...box,clipPath:'inset('+inset+'px 0px '+(pinned?inset:0)+'px round 30px)'
        });
        const clip=panel.animate([frame(start),frame(end)],{duration,easing:ease});
        if(pinned)trackPanelClip(panel,clip,start,end);
        animations.push(clip);
      }
      if(shift!==before)animations.push(panel.animate([
        {transform:'translateY('+(before-shift)+'px)'},{transform:'translateY(0px)'}
      ],{duration,easing:settle}));
    }
    const x=100*(place?.x??.5),y=100*(place?.y??.5);
    const anchor=x+'% '+y+'%';
    // Reproduce the centre's travel from the original 1.065x zoom
    // without resampling the entire returning grid above native size.
    const enter=back
      ? 'translate('+((50-x)*.065)+'%,'+((50-y)*.065)+'%)'
      : 'scale('+(forward ? .73 : .94)+')';
    animations.push(body.animate([
      {opacity:0,transformOrigin:anchor,transform:enter},
      {opacity:1,transformOrigin:anchor,transform:'none'}
    ],{duration:duration-reveal,delay:reveal,fill:'backwards',easing:ease}));
    const title=panel.querySelector('.rp-heading');
    if(title)animations.push(title.animate([
      {opacity:0,transform:'translateX('+(back?-8:9)+'px)'},{opacity:1,transform:'none'}
    ],{duration:210,delay:reveal,fill:'backwards',easing:ease}));
    return ()=>{for(const animation of animations)animation.cancel()};
  },[page,depth]);
  return {sheet,scroll,capture,onScroll};
}
