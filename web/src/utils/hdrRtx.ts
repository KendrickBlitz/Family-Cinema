import { knownSdr } from './hdrOutput';

// Built-in Windows driver worker. A successful session also requires an output probe.
type OpenHdr = (size:number[], engine:'rtx-hdr', texture:false, peak:number) => {
  ready:Promise<ArrayBuffer|null>;
  frame(request:number):Promise<number>;
  close():void;
};

export async function hasRtxHdr():Promise<boolean> {
  try {
    const info = await window.syncstageDesktop?.videoEngines?.() as
      {'rtx-hdr'?:{verified?:boolean}|null}|undefined;
    return info?.['rtx-hdr']?.verified === true;
  } catch { return false; }
}

export class RtxHdrPass {
  private session?:ReturnType<OpenHdr>;
  private config='';
  private cancel?:()=>void;
  private input?:Uint8Array<ArrayBuffer>;
  private output?:Uint16Array<ArrayBuffer>;

  close() {
    this.cancel?.();
    this.cancel=undefined;
    this.session?.close();
    this.session=undefined;
    this.input=this.output=undefined;
    this.config='';
  }

  // One frame in flight. Upload the returned scRGB view synchronously before
  // submitting another frame. The buffer is owned by the WebView2 session.
  async process(video:VideoFrame,peak:number,target?:readonly [number,number]):Promise<Uint16Array<ArrayBuffer>> {
    const w=video.displayWidth, h=video.displayHeight;
    if (this.cancel) throw new Error('TrueHDR busy');
    if (w<128 || h<128 || w>2560 || h>2560 || w*h>2073600 ||
        video.visibleRect?.width!==w || video.visibleRect.height!==h ||
        !knownSdr(video.colorSpace) ||
        !Number.isFinite(peak) || peak<400)
      throw new Error('Unsupported TrueHDR input');
    const nits=Math.min(2000,Math.round(peak));
    const [x,y]=target??[w,h];
    if(x<w||y<h||x*y>2073600||x>w*2||y>h*2)throw Error('Invalid video target');
    const config=[w,h,x,y,nits].join(':');
    if (!this.session || config!==this.config) {
      this.close();
      const open=window.syncstageDesktop?.openRtxVideo as unknown as OpenHdr|undefined;
      if (!open) throw new Error('TrueHDR unavailable');
      this.session=open([w,h,x,y],'rtx-hdr',false,nits);
      this.config=config;
    }
    const session=this.session;
    const frame=video.clone();
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const cancelled=new Promise<never>((_,reject)=>{
      this.cancel=()=>reject(new Error('TrueHDR interrupted'));
      timeout=setTimeout(this.cancel,this.output?1000:18000);
    });
    try {
      if (!this.input) {
        const data=await Promise.race([session.ready,cancelled]);
        if (session!==this.session || data?.byteLength!==w*h*4+x*y*8)
          throw new Error('TrueHDR buffer unavailable');
        this.input=new Uint8Array(data,0,w*h*4);
        this.output=new Uint16Array(data,w*h*4,x*y*4);
      }
      await Promise.race([frame.copyTo(this.input,{format:'RGBA'}),cancelled]);
      if (session!==this.session) throw new Error('TrueHDR superseded');
      await Promise.race([session.frame(1),cancelled]);
      if (session!==this.session || !this.output?.byteLength) throw new Error('TrueHDR closed');
      return this.output;
    } catch (error) {
      if (this.session===session) this.close();
      throw error;
    } finally {
      clearTimeout(timeout);
      frame.close();
      if (this.session===session) this.cancel=undefined;
    }
  }
}
