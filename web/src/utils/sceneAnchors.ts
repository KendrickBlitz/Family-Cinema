import {Vector3,type Camera,type Mesh} from 'three';
import {apronProfile,screenFrame} from './screenTransport';

// Independent of the movie mesh (which changes with crop and aspect).
const railZ=-6.3;
export const stageRail=new Vector3(0,apronProfile(railZ).y+.33,railZ);

// Reserve the personal controls once in the neutral pose. Applying this
// constant inset to the projection preserves motion even near the bottom.
export function neutralRail(eye:Vector3,fov:number,shift:number,out:{x:number;y:number}){
  const z=eye.z-screenFrame.z;
  const depth=(eye.x*eye.x+z*(eye.z-railZ))/Math.hypot(eye.x,z);
  const scale=1/(2*depth*Math.tan(fov*Math.PI/360));
  out.y=.5+shift+(eye.y-stageRail.y)*scale;
  out.x=-scale*eye.x*(railZ-screenFrame.z)/Math.hypot(eye.x,z);
  return out;
}

type Point={x:number;y:number;z:number};
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(v,max));
const inDepth=(p:Point)=>p.z>=-1&&p.z<=1;

// The primary stage starts at the top left, including split-screen layouts.
// Use both lower corners so a tilted image never covers the transport.
export function screenEdge(a:Point,b:Point,width:number,height:number){
  if(!inDepth(a)||!inDepth(b)||b.x<=a.x||a.x>=1||b.x<=-1||Math.max(a.y,b.y)<-1||Math.min(a.y,b.y)>1)return;
  return {
    x:Math.round((2+Math.max(-1,a.x)+Math.min(1,b.x))*width/4),
    y:Math.round((1-Math.min(a.y,b.y))*height/2)+12,
  };
}

// A shallow roll follows the projected sill. The interactive plane stays
// affine so a pointer at 50% still seeks to 50% on either side of the hall.
export function screenRoll(a:Point,b:Point,width:number,height:number){
  const angle=Math.atan2((a.y-b.y)*height,(b.x-a.x)*width)*180/Math.PI;
  return Math.round(clamp(angle,-1.2,1.2)*10)/10;
}

export function personPosition(p:Point,width:number,height:number,w:number,h:number){
  if(!inDepth(p)||Math.abs(p.x)>1||Math.abs(p.y)>1)return;
  const x=(1+p.x)*width/2,y=(1-p.y)*height/2;
  const left=x+w+32<width?x+22:x-w-22;
  const top=height>=h+160?68:10;
  const bottom=height>=h+160?92:10;
  return {x:Math.round(clamp(left,10,width-w-10)),y:Math.round(clamp(y-h*.45,top,height-h-bottom))};
}

// Observe layout off the render path. Only publish coordinates when a pixel changes.
export function sceneAnchors(stage:HTMLElement,shelf:HTMLElement|null,card:HTMLElement){
  const a=new Vector3(),b=new Vector3();
  let width=stage.clientWidth,height=stage.clientHeight,w=0,h=0;
  const range=shelf?.parentElement;
  const shell=range?.closest?.<HTMLElement>('.room-shell');
  const projected=new Vector3(),center=new Vector3();
  let pinned=false,centerX=NaN,centerY=NaN,anchorSeat=0;
  let sheet:HTMLElement|null=null;
  function unpin(){
    if(!pinned)return;
    pinned=false;
    shell?.removeAttribute('data-pinned');
    if(sheet)sheet.style.translate='';
    sheet=null;
    centerX=centerY=NaN;
  }
  let gazing=false,halfWidth=0,shelfHeight=0;
  let world=false,railWidth=0,illumination=-1,referenceY=0;
  function conceal(hidden:boolean){
    if(shelf&&shelf.inert!==hidden)shelf.inert=hidden;
  }
  let available=range?.clientHeight??height;
  let lastX:number|undefined,lastY:number|undefined,position='';
  let initialized=false,roll=0,previousWorld=false;
  function incline(degrees:number){
    if(!shelf||degrees===roll)return;
    roll=degrees;
    shelf.style.setProperty('--sill-roll',roll+'deg');
    shelf.style.setProperty('--sill-gap',Math.ceil(Math.abs(roll)*6)+'px');
  }
  function compact(){
    if(!shelf)return;
    // Reserve space for a second row without measuring the expanded menu itself.
    const tight=lastY===undefined||available-(world?referenceY:lastY)<(available<480?118:94);
    if(shelf.dataset.tight!==String(tight))shelf.dataset.tight=String(tight);
  }
  const observer=new ResizeObserver(entries=>{
    for(const item of entries){
      if(item.target===stage){
        width=item.contentRect.width;height=item.contentRect.height;
      }else if(item.target===range){
        available=item.contentRect.height;
        compact();
      }else if(item.target===card){
        w=card.offsetWidth;h=card.offsetHeight;
        if(!w||!h)card.style.visibility='hidden';
      }else if(shelf){
        halfWidth=shelf.offsetWidth/2;shelfHeight=shelf.offsetHeight;
        shelf.style.setProperty('--shelf-height',shelfHeight+'px');
        if(shelf.dataset.expanded!=='true')shelf.style.setProperty('--closed-height',shelfHeight+'px');
        shelf.style.setProperty('--shelf-half',halfWidth+'px');
      }
    }
  });
  observer.observe(stage);
  observer.observe(card);
  if(shelf)observer.observe(shelf);
  if(range)observer.observe(range);
  function updateShelf(point?:{x:number;y:number}){
    if(!shelf)return;
    if(initialized&&previousWorld===world&&point?.x===lastX&&point?.y===lastY)return;
    initialized=true;
    previousWorld=world;
    lastX=point?.x;lastY=point?.y;
    compact();
    shelf.style.setProperty('--screen-x',point?point.x+'px':'50%');
    shelf.style.setProperty('--screen-y',point?point.y+'px':'100%');
    shelf.dataset.placement=world?'world':point?'screen':'viewport';
  }
  return {
    // Project a single frozen point throughout navigation within the center.
    // The pointer layout stays attached to its toolbar at all window sizes.
    panel(camera:Camera,open:boolean,light:number,seat=0,beforeMove?:(dx:number,dy:number)=>void){
      if(!shell)return true;
      const level=Math.round(clamp(light,0,1)*12);
      if(illumination!==level){
        illumination=level;
        shell.style.setProperty('--stage-glow',(.07+level*.009).toFixed(3));
      }
      if(!open||(!shell.dataset.freeLook&&!shell.dataset.lookReturn)){
        unpin();
        return true;
      }
      if(!pinned||anchorSeat!==seat){
        anchorSeat=seat;
        center.set(0,.04,0).unproject(camera).sub(camera.position).setLength(1.25);
        pinned=true;
        shell.dataset.pinned='true';
      }
      // Keep the world direction but follow the seat through its entire
      // camera flight, not just the first frame after the new seat arrives.
      projected.copy(center).add(camera.position).project(camera);
      if(!inDepth(projected)||Math.abs(projected.x)>.92||Math.abs(projected.y)>.85)return false;
      const x=Math.round((1+projected.x)*width*4)/8,y=Math.round((1-projected.y)*height*4)/8;
      // A room-level custom property invalidates every descendant at
      // mouse rate. Move just the sheet, independently of its animations.
      if(!sheet?.isConnected){
        sheet=shell.querySelector<HTMLElement>('#room-side-panel');
        centerX=centerY=NaN;
      }
      if(sheet&&(x!==centerX||y!==centerY)){
        // Read geometry before the style write. Translate the ray in the
        // opposite direction so hover matches the frame about to be painted.
        if(Number.isFinite(centerX))beforeMove?.(x-centerX,y-centerY);
        centerX=x;centerY=y;
        sheet.style.translate='calc('+x+'px - 50%) calc('+y+'px - 50%)';
      }
      return true;
    },
    world(camera:Camera,neutral:{x:number;y:number},occluded:()=>boolean){
      if(!shelf||shell?.dataset.freeLook&&shell.dataset.panel)return;
      projected.copy(stageRail).project(camera);
      const p=projected;
      const hidden=!inDepth(p)||Math.abs(p.x)>=1||Math.abs(p.y)>=1||occluded();
      if(hidden&&shelf.matches?.(':has([data-recording],[data-playback-issue])')){
        world=false;conceal(false);incline(0);updateShelf();return;
      }
      conceal(hidden);
      if(hidden)return;
      world=true;
      a.copy(stageRail);a.x-=1.9;a.project(camera);
      b.copy(stageRail);b.x+=1.9;b.project(camera);
      const span=Math.round(clamp(360+(b.x-a.x)*width*.20,500,650));
      referenceY=neutral.y*height;
      const reserve=width<=500?94:60;
      const inset=Math.max(0,referenceY+reserve-available);
      // Keep the entire rail accessible at rest, including a corner seat on
      // portrait screens. The correction stays constant while turning.
      const room=Math.max(0,(width-680)/2-12);
      const base=neutral.x*height;
      // Preserve subpixel motion during fine adjustment on the rail.
      const x=Math.round(((p.x+1)*width/2+clamp(base,-room,room)-base)*8)/8;
      const y=Math.round(((1-p.y)*height/2-inset)*8)/8;
      // Hysteresis at the edges keeps native mouse jitter from flashing
      // the glass. Never use the system pointer as a gaze ray.
      const radius=gazing?1.3:1;
      // Reveal the glass before the reticle enters its 32px approach band.
      const near=Math.abs(x-width/2)<Math.max(halfWidth+40,Math.min(width*.24,span*.46))*radius&&
        Math.abs(y+32-height/2)<Math.max(72,shelfHeight+8,Math.min(94,height*.115))*radius;
      if(near!==gazing){
        gazing=near;
        shelf.dataset.gaze=String(near);
      }
      // The hidden glass does not need style invalidation on every turn.
      if(shell?.dataset.freeLook&&!near)return;
      if(railWidth!==span){
        railWidth=span;
        shelf.style.setProperty('--rail-width',span+'px');
      }
      updateShelf({x,y});
      incline(screenRoll(a,b,width,height));
    },
    screen(camera:Camera,mesh:Mesh,fallback:boolean){
      world=false;
      conceal(false);
      if(!shelf||fallback){incline(0);updateShelf();return}
      const dx=screenFrame.width*mesh.scale.x/2;
      const {x,y,z}=mesh.position;
      const bottom=y-screenFrame.height*mesh.scale.y/2;
      a.set(x-dx,bottom,z).project(camera);
      b.set(x+dx,bottom,z).project(camera);
      const edge=screenEdge(a,b,width,height);
      updateShelf(edge);
      incline(edge?screenRoll(a,b,width,height):0);
    },
    person(point:Point){
      if(!w||!h)return true;
      const next=personPosition(point,width,height,w,h);
      if(!next)return false;
      const key=next.x+','+next.y;
      if(key!==position){
        card.style.transform='translate3d('+next.x+'px,'+next.y+'px,0)';
        position=key;
      }
      if(card.style.visibility!=='visible')card.style.visibility='visible';
      return true;
    },
    reset(){world=false;conceal(false);incline(0);updateShelf();card.style.visibility='hidden'},
    dispose(){observer.disconnect();unpin();world=false;conceal(false);incline(0);updateShelf()}
  };
}
