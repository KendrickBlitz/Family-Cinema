// A bounded, pull-only viewer diagnostic. No URL, display ID, frame or free-text
// error is retained, and no React subscription is triggered by video frames.
const allowed=new Set(['bt709','bt2020','smpte170m','bt470bg','bt2020-ncl','rgb',
  'iec61966-2-1','pq','smpte2084','hlg','arib-std-b67','NV12','I420','I420P10','P010','RGBA','BGRA','BGRX','RGBX']);
const label=(s?:string|null)=>s&&allowed.has(s)?s:'未知';
const nit=(v:number|null|undefined)=>v&&Number.isFinite(v)?Math.round(v)+' nit':'—';
export class HdrTrace {
  input:'video'|'frame'|'none'='none';
  state:'等待'|'系统处理'|'保留原片'|'原画对比'|'色彩标记不完整'|'性能保护'|'不可读取'|'设备回退'|'正在准备'|'原生 HDR'|'HDR 转 SDR'|'SDR 高光增强'|'RTX HDR'='等待';
  white?:number|null;
  peak?:number;
  film?:number|null;
  room='直绘';
  panel?:boolean|null;
  visual='pending';
  active=false;
  extended=false;
  private cs?:VideoColorSpace;
  private format?:string|null;
  frame(frame:VideoFrame){
    this.cs=frame.colorSpace;
    this.format=frame.format;
  }
  clear(){
    this.input='none';
    this.state='等待';
    this.cs=undefined;
    this.format=undefined;
    this.film=null;
  }
  report(){
    if(this.input==='none')return '';
    const cs=this.cs;
    const range=cs?.fullRange==null?'未知范围':cs.fullRange?'全范围':'有限范围';
    return [
      '色彩输入  '+(this.input==='video'?'视频元素':'解码帧')+' · '+label(this.format)+' · '+range,
      '原色 / 传递 / 矩阵  '+[cs?.primaries,cs?.transfer,cs?.matrix].map(label).join(' / '),
      'Windows HDR  '+(this.active?'开':'关')+' · 扩展输出 '+(this.extended?'支持':'未确认'),
      '显示器 HDR  '+(this.panel==null?'未确认':this.panel?'开启':'关闭')+
        (this.visual==='gray'?' · 用户反馈发灰，已回退':this.visual==='good'?' · 观感已确认':''),
      '系统白 / 峰值  '+nit(this.white)+' / '+nit(this.peak),
      '影院环境  '+this.room,
      '实际路径  '+this.state+(this.film?' · 影片白 '+nit(this.film):''),
    ].join('\n');
  }
}
export const hdrTrace=new HdrTrace();
