import type {TheaterMember} from '../types';
import {findFavoriteTeam} from './favoriteTeams';
import {seatCenter,seatRows,seatColumns} from './resonanceMotion';

type Member=Pick<TheaterMember,'userId'|'seatId'|'avatar'>;
const {sin,cos,PI}=Math;
const smooth=(x:number)=>{const v=Math.max(0,Math.min(x,1));return v*v*(3-2*v)};
export const capacity=seatRows*seatColumns;
class Spark {
  assigned=false;slot=0;age=0;voice=0;x=0;y=0;alpha=0;
  rgb=[0,0,0];colour=[0,0,0];team?:string|null;
  born:boolean;
  constructor(born:boolean){this.born=born}
  updateColour(team:string|null|undefined){
    if(this.team===team && this.colour[0])return;
    this.team=team;
    const hex=findFavoriteTeam(team)?.accentColor??(this.slot%2?'#E8BE86':'#65DACB');
    const colour=parseInt(hex.slice(1),16);
    for(let i=0;i<3;i++){
      this.colour[i]=.16+.84*((colour>>(16-8*i))&255)/255;
      if(this.age===0)this.rgb[i]=this.colour[i];
    }
  }
}

export class Audience {
  private lights=new Map<string,Spark>();
  private seen=false;
  private point={x:0,y:0};
  positions=new Float32Array(capacity*4);
  colours=new Float32Array(capacity*4);
  count=0;
  update(members:readonly Member[],speaking:readonly string[],time:number,dt:number){
    for(const member of members){
      let light=this.lights.get(member.userId);
      if(!light){
        light=new Spark(this.seen);
        this.lights.set(member.userId,light);
      }
      const seat=member.seatId;
      if(seat && Number.isInteger(seat) && seat>=1 && seat<=capacity){
        light.slot=seat-1;
        light.assigned=true;
      }else{
        light.assigned=false;
        light.slot=members.indexOf(member)%capacity;
      }
      light.updateColour(member.avatar?.teamId);
    }
    this.seen=true;
    const phase=time*2*PI/36;
    const layout=smooth((time-18.35)/2.5)*(1-smooth((time-23.65)/2.9));
    const gather=smooth((time-24.2)/3.9)*(1-smooth((time-31)/4.5));
    this.count=0;
    for(const [id,light] of this.lights){
      const here=members.some(m=>m.userId===id);
      const slot=light.slot;
      const seated=light.assigned?layout:0;
      light.age+=dt;
      const voice=speaking.includes(id);
      light.voice+=(Number(voice)-light.voice)*(1-Math.exp(-dt*(voice?12:4)));
      light.alpha+=(Number(here)-light.alpha)*(1-Math.exp(-dt*5));
      if(!here && light.alpha<.005){this.lights.delete(id);continue}
      if(this.count>=capacity || (!here && this.lights.size>capacity))continue;
      const i=4*this.count++;
      seatCenter(slot,this.point);
      const p=phase*2+slot*2.4+.14*cos(phase*3+slot);
      const orbitX=.62*cos(p),orbitY=.35*sin(p);
      const rise=light.born?smooth(light.age/1.35):1;
      const arrival=light.born?smooth(light.age/2.4):1;
      const arc=sin(PI*gather)*.13;
      const place=(slot*13)%capacity;
      const x=(orbitX*(1-seated)+this.point.x*seated)*(1-gather)+gather*(place%11-(place<11?5:4.5))*.112+arc*sin(p);
      const y=(orbitY*(1-seated)+this.point.y*seated)*(1-gather)+gather*(.151+.018*cos(p))*(place<11?1:-1)+arc*cos(p);
      const lag=light.age<=dt?1:1-Math.exp(-dt*18);
      light.x+=((slot%2?.82:-.82)*(1-rise)+x*rise-light.x)*lag;
      light.y+=(.34*(1-rise)+y*rise+.16*sin(PI*rise)-light.y)*lag;
      this.positions[i]=light.x;this.positions[i+1]=light.y;
      this.positions[i+2]=arrival;this.positions[i+3]=light.voice;
      for(let j=0;j<3;j++){
        light.rgb[j]+=(light.colour[j]-light.rgb[j])*(1-Math.exp(-dt*4));
        this.colours[i+j]=light.rgb[j];
      }
      this.colours[i+3]=light.alpha*(.24+.66*seated+.28*gather+.65*(1-arrival)+.33*light.voice);
    }
  }
}

