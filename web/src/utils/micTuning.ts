// Persist linear gain for compatibility. The bottom detent is digital silence.
export const minDb=-24, maxDb=18, silentDb=-24.5;
export const maxGain=10**(maxDb/20);
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
export function dbToGain(db:number){
  return !Number.isFinite(db)||db<minDb?0:10**(Math.min(db,maxDb)/20);
}
export function gainDb(gain:number){
  return gain>0?clamp(Math.round(20*Math.log10(gain)*2)/2,minDb,maxDb):silentDb;
}
export function formatDb(db:number){
  return db<minDb?'静音':(db>0?'+':'')+db+' dB';
}
export function gateThreshold(floor:number,manual:number|null){
  return manual??clamp(floor+12,-56,-25);
}
export interface MicTuning {gain:number;sensitivity:number|null;autoGain:boolean|null}
export const initialTuning:MicTuning={gain:1,sensitivity:null,autoGain:null};
export function parseTuning(raw:Partial<MicTuning>):MicTuning{
  return {
    gain:typeof raw.gain==='number'&&Number.isFinite(raw.gain)?clamp(raw.gain,0,maxGain):1,
    sensitivity:typeof raw.sensitivity==='number'&&Number.isFinite(raw.sensitivity)?clamp(raw.sensitivity,-70,-15):null,
    autoGain:typeof raw.autoGain==='boolean'?raw.autoGain:null
  };
}
export type Devices=Array<MicTuning&{id:string}>;
export function parseDevices(data:unknown):Devices{
  if(!Array.isArray(data))return [];
  return data.filter(d=>typeof d?.id==='string'&&d.id.length<=1024).slice(0,16)
    .map(d=>({id:d.id,...parseTuning(d)}));
}
export function updateVoicePreferences<T extends MicTuning&{input:string;devices:Devices}>(prev:T,patch:Partial<T>):T{
  const input=patch.input??prev.input;
  if(input===prev.input)return {...prev,...patch,...parseTuning({...prev,...patch})};
  const saved=prev.devices.find(d=>d.id===input)??initialTuning;
  const devices=patch.devices??[{id:prev.input,...parseTuning(prev)},...prev.devices.filter(d=>d.id!==prev.input&&d.id!==input)].slice(0,16);
  return {...prev,...patch,...parseTuning({...saved,...patch}),devices};
}
export type Reading={rms:number;peak:number};
function percentile(values:number[],p:number){
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.floor((sorted.length-1)*p)];
}
// Input readings come from the post-denoise, pre-gain tap. Never use the
// compressed output to estimate headroom or the activity threshold.
export function recommendMic(quiet:Reading[],speech:Reading[],loud:Reading[]){
  if([quiet,speech,loud].some(group=>group.length<12||group.some(x=>!Number.isFinite(x.rms)||!Number.isFinite(x.peak))))
    return {error:'采样不足，请保持窗口在前台重试'};
  const floor=percentile(quiet.map(v=>v.rms),.8);
  const voice=percentile(speech.map(v=>v.rms),.75);
  const peak=Math.max(...speech.map(v=>v.peak),...loud.map(v=>v.peak));
  if(voice<-65||voice-floor<9||percentile(loud.map(v=>v.rms),.8)<voice-6)
    return {error:'人声与底噪太接近，请靠近麦克风，在安静环境下重试'};
  if(peak>=-.15)return {error:'采集已过载，请降低设备音量或离麦克风远一点再试'};
  const db=clamp(Math.floor(Math.min(-20-voice,-4-peak)),minDb,maxDb);
  const sensitivity=clamp(Math.round(floor+clamp((voice-floor)*.45,5,14)),-70,-15);
  return {db,sensitivity,floor:Math.round(floor)};
}
