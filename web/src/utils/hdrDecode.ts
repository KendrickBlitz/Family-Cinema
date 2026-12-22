import type {AccessUnit} from './webcodecsScreen';
import {getHdrMode} from '../hooks/useHdr';

const capacity=2*1024*1024;
type Native=NonNullable<Window['syncstageDesktop']>;
type Session=ReturnType<NonNullable<Native['openHdrDecoder']|Native['openD3dDecoder']>>;
let textureCooldown=0;

// Both workers use the same bounded mailbox. The optional HDR precision
// upgrade waits for a key after startup. Standalone decode holds its first
// key and a bounded tail while the D3D11 device starts.
export function canTryD3d(codec:string,w:number,h:number){
  return codec!=='h264' && typeof window!=='undefined' && !!window.syncstageDesktop?.openD3dDecoder &&
    typeof VideoFrame!=='undefined' && w>=128 && h>=128 && w<=2560 && h<=2560 &&
    w*h<=3686400 && !((w|h)&1);
}
export class HdrDecode {
  private session?:Session;
  private memory?:ArrayBuffer;
  private queue:AccessUnit[]=[];
  private timer?:number;
  private standalone=false;
  sharedFrames=0;
  private seen=false;
  private useTexture=false;
  private mappedRetry=false;
  private waitingKey=false;
  private refresh?:()=>void;
  private queuedBytes=0;
  active=false;
  static available(){
    return typeof window!=='undefined' && !!window.syncstageDesktop?.openHdrDecoder &&
      getHdrMode()!=='system' && !document.hidden && !!navigator.gpu;
  }
  open(width:number,height:number,codec:'av1'|'h265',
      deliver:(frame:VideoFrame)=>void,fail:(unread:AccessUnit[])=>void,standalone=false,probe=false,
      texture=false,refresh?:()=>void){
    this.useTexture=standalone&&!probe&&texture&&performance.now()>=textureCooldown;
    this.refresh=refresh;
    this.standalone=standalone;
    this.deliver=deliver;
    this.fail=fail;
    try{
      const host=window.syncstageDesktop!;
      this.session=standalone?host.openD3dDecoder!(width,height,codec,probe,this.useTexture):host.openHdrDecoder!(width,height,codec);
      this.timer=window.setTimeout(()=>this.abort("decoder startup timeout"),3000);
      this.session.ready.then(memory=>{
        if(!this.session)return;
        clearTimeout(this.timer);
        if(!memory||memory.byteLength!==16+capacity+3*width*height)throw Error('Invalid HDR mapping');
        this.memory=memory;
        if(this.waitingKey)this.refresh?.();
        else if(this.queue.length)void this.run();
      }).catch(e=>{if(this.session)this.abort(e)});
    }catch(e){this.abort(e)}
  }
  private deliver!:(frame:VideoFrame)=>void;
  private fail!:(unread:AccessUnit[])=>void;
  private abort(reason:unknown='decoder timeout'){
    console.warn(this.standalone?'D3D11VA 解码回退':'HDR 原生解码回退',String(reason));
    const unread=this.queue;
    this.mappedRetry=this.useTexture&&!!this.memory?.byteLength;
    this.close();
    this.fail(unread);
  }
  close(){
    clearTimeout(this.timer);
    this.session?.close();
    this.session=undefined;
    this.memory=undefined;
    this.queue=[];
    this.queuedBytes=0;
    this.active=false;
  }
  get isOpen(){return !!this.session}
  get depth(){return this.queue.length}
  accept(frame:AccessUnit){
    if((!this.memory&&!this.standalone)||(!this.active&&!frame.keyframe))return false;
    if(this.waitingKey){
      if(!frame.keyframe)return true;
      this.waitingKey=false;
    }
    this.active=true;
    this.queue.push(frame);
    this.queuedBytes+=frame.bytes.length;
    if(this.queue.length>(this.standalone?(this.seen?10:36):4)||this.queuedBytes>8*1024*1024){
      if(!this.memory&&this.refresh){
        this.queue=[];this.queuedBytes=0;this.waitingKey=true;
      }else this.abort('decoder backlog');
    }
    else if(this.memory&&this.queue.length===1)void this.run();
    return true;
  }
  private finish(picture:VideoFrame,length:number){
    this.queue.shift();
    this.queuedBytes-=length;
    if(this.queue.length<=5)this.seen=true;
    this.deliver(picture);
  }
  retryMapped(){
    if(!this.mappedRetry)return false;
    textureCooldown=performance.now()+60000;
    return true;
  }
  private async run(){
    const session=this.session!;
    try{
      while(this.session===session && this.queue.length){
        const {bytes,width,height,timestampUs,keyframe}=this.queue[0];
        if(bytes.length>capacity||!bytes.length)throw Error('Invalid packet');
        const shared=this.memory!;
        new DataView(shared).setUint32(0,bytes.length,true);
        new Uint8Array(shared,16,bytes.length).set(bytes);
        this.timer=window.setTimeout(()=>this.abort(),this.standalone&&!this.seen?1200:200);
        const output=await session.frame(keyframe?1:2);
        if(this.session!==session){if(output&&typeof output!=='number')output.close();return}
        clearTimeout(this.timer);
        if(output&&typeof output!=='number'){
          let picture:VideoFrame;
          try{
            if(output.displayWidth!==width||output.displayHeight!==height)throw Error('Invalid shared frame');
            picture=new VideoFrame(output,{timestamp:timestampUs});
          }finally{output.close()}
          this.sharedFrames++;
          this.finish(picture,bytes.length);
          continue;
        }
        const [transfer,full,bits,wide]=new Uint8Array(shared,4,4);
        if(this.standalone?(bits!==10&&bits!==8):(transfer!==1&&transfer!==2))throw Error('Invalid decoder metadata');
        const ten=!this.standalone||bits===10;
        const bt2020=!this.standalone||!!wide;
        const init={format:ten?'I420P10':'NV12',codedWidth:width,codedHeight:height,timestamp:timestampUs,
          colorSpace:{matrix:bt2020?'bt2020-ncl':'bt709',primaries:bt2020?'bt2020':'bt709',
            transfer:transfer===1?'pq':transfer===2?'hlg':'bt709',fullRange:!!full}};
        const picture=new VideoFrame(new Uint8Array(shared,16+capacity,(ten?3:1.5)*width*height),init as VideoFrameBufferInit);
        this.finish(picture,bytes.length);
      }
    }catch(e){if(this.session===session)this.abort(e)}
  }
}
