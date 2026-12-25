import type {FanAvatar} from '../types';
import {limits,validArt,validDoodle,type AvatarPatch} from './avatarPreferences';

export const shelfKey='syncstage_guest_wardrobe_v1',capacity=12,maxFile=12*1024;
const fields=['hairStyle','accessory','jacketColor','glowstickColor','eyewear','headwear','art','doodle',
  ...Object.keys(limits)] as (keyof AvatarPatch)[];
export type Look=Omit<FanAvatar,'badgeText'|'teamId'>;
export type Slot={slot:number;revision:number;updated:number;label:string|null;avatar:Look|null;locked?:'unsupported'|'invalid'};
export type Shelf={epoch?:string;version:number;rows:Slot[];profileRevision?:number};
export type Change={op:'save';slot:number;revision:number;avatar:Look;label:string}|{op:'delete';slot:number;revision:number};
export class ArchiveConflict extends Error{
  constructor(){super('此存档已在其他窗口或设备更新。已保留预览，可另存为新造型。')}
}
function requireData(ok:unknown,message='造型数据不完整或超出支持范围'):asserts ok{
  if(!ok)throw new Error(message);
}
function record(v:unknown):v is Record<string,unknown>{
  return !!v&&typeof v==='object'&&!Array.isArray(v);
}
export function labelFor(v:unknown){
  requireData(typeof v==='string'&&v.trim()&&v.length<=24&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v),'请输入 1～24 字的存档名称');
  return v.trim();
}
function validate(data:unknown):Look{
  requireData(record(data)&&Object.keys(data).every(k=>fields.includes(k as keyof AvatarPatch)));
  requireData(Number.isInteger(data.hairStyle)&&Number(data.hairStyle)>=0&&Number(data.hairStyle)<=8);
  requireData(['none','glasses','headband','cap'].some(a=>a===data.accessory));
  for(const v of [data.jacketColor,data.glowstickColor])requireData(typeof v==='string'&&/^#[a-f0-9]{6}$/i.test(v));
  for(const [key,[lo,hi]] of Object.entries(limits)){
    const v=data[key];
    if(v!==undefined)requireData(typeof v==='number'&&Number.isInteger(v)&&v>=lo&&v<=hi);
  }
  if(data.eyewear!==undefined)requireData(['none','round','square','sun'].some(a=>a===data.eyewear));
  if(data.headwear!==undefined)requireData(['none','band','cap','beanie'].some(a=>a===data.headwear));
  if(data.art!==undefined)requireData(validArt(data.art),'分层彩绘格式或容量无效');
  if(data.doodle!==undefined)requireData(validDoodle(data.doodle),'经典涂鸦格式或容量无效');
  return data as Look;
}
// Only portable appearance keys leave the editor. Omitted traits must clear
// the previous look on application, including drawings and accessories.
export function snapshot(a:FanAvatar|Look):Look{
  return validate(Object.fromEntries(fields.filter(k=>a[k]!==undefined).map(k=>[k,a[k]])));
}
export function restoreLook(a:Look):AvatarPatch{
  const value=validate(a);
  return Object.fromEntries(fields.map(k=>[k,value[k]]));
}
export function exportLook(a:FanAvatar|Look){
  return JSON.stringify({format:'syncstage.avatar',version:1,avatar:snapshot(a)},null,2);
}
export function importLook(text:string){
  requireData(text.length<=maxFile&&new TextEncoder().encode(text).length<=maxFile,'文件超过 12 KiB');
  let value:unknown;
  try{value=JSON.parse(text)}catch{throw new Error('无法解析文件，请选择导出的造型 JSON')}
  requireData(record(value)&&value.format==='syncstage.avatar'&&value.version===1&&Object.keys(value).length===3,
    '文件不是支持的造型版本');
  return validate(value.avatar);
}
export function shelf(value:unknown,previous?:Shelf):Shelf{
  requireData(record(value)&&Number.isSafeInteger(value.version));
  const version=Number(value.version);
  const {epoch,profileRevision}=value;
  requireData(epoch===undefined||typeof epoch==='string'&&/^[a-f0-9]{32}$/.test(epoch));
  requireData(profileRevision===undefined||typeof profileRevision==='number'&&Number.isSafeInteger(profileRevision)&&profileRevision>0);
  if(value.rows===undefined&&previous&&previous.version===version&&epoch===previous.epoch)return {...previous,profileRevision};
  requireData(Array.isArray(value.rows)&&value.rows.length<=capacity,'存档数据异常，未覆盖本机数据');
  const ids=new Set<number>();
  const rows=value.rows.map((r:unknown):Slot=>{
    requireData(record(r));
    const {slot,updated,revision,avatar,label}=r;
    requireData(typeof slot==='number'&&Number.isInteger(slot)&&slot>=1&&slot<=capacity&&!ids.has(slot));
    ids.add(slot);
    requireData(typeof updated==='number'&&Number.isSafeInteger(updated)&&updated>0&&updated<8640000000000000);
    requireData(typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>0);
    const meta={slot,revision,updated};
    const protect=(locked:Slot['locked']):Slot=>({...meta,avatar:null,label:null,locked});
    // An invalid slot identity would make writes unsafe for the whole shelf.
    // Invalid content with an intact identity only locks this particular slot.
    if(r.locked!==undefined)return protect(r.locked==='invalid'?'invalid':'unsupported');
    if(Object.keys(r).some(k=>!['slot','revision','updated','avatar','label'].includes(k)))return protect('unsupported');
    if(avatar===null&&label===null)return {...meta,label:null,avatar:null};
    if(record(avatar)&&Object.keys(avatar).some(k=>!fields.includes(k as keyof AvatarPatch)))return protect('unsupported');
    try{return {...meta,label:labelFor(label),avatar:validate(avatar)}}
    catch{return protect('invalid')}
  });
  requireData(rows.reduce((sum,row)=>sum+row.revision,0)===version);
  return {version,rows,profileRevision,epoch};
}
export function localShelf(storage:Storage,change?:Change):Shelf{
  const raw=storage.getItem(shelfKey);
  const source:unknown=raw===null?{version:0,rows:[]}:JSON.parse(raw);
  requireData(record(source)&&Array.isArray(source.rows)&&Object.keys(source).every(k=>k==='rows'||k==='version'));
  const current=shelf(source);
  if(!change)return current;
  const {slot,revision}=change,prior=current.rows.find(r=>r.slot===slot);
  if(prior?.locked||revision!==(prior?.revision??0)||change.op==='delete'&&!prior?.avatar)throw new ArchiveConflict();
  const row={slot,revision:revision+1,updated:Date.now(),label:change.op==='save'?labelFor(change.label):null,
    avatar:change.op==='save'?validate(change.avatar):null};
  // Never serialize the sanitized placeholders over the original records.
  const payload={version:current.version+1,rows:[...source.rows.filter(r=>r.slot!==slot),row]};
  const next=shelf(payload);
  storage.setItem(shelfKey,JSON.stringify(payload));
  return next;
}
export function emptySlot(data:Shelf){
  for(let slot=1;slot<=capacity;slot++){
    const prior=data.rows.find(r=>r.slot===slot);
    if(!prior?.avatar&&!prior?.locked)return {slot,revision:prior?.revision??0};
  }
}
export async function downloadLook(a:Look){
  const text=exportLook(a),suggestedName='SyncStage-造型.json';
  type Picker=(options:unknown)=>Promise<{createWritable:()=>Promise<{write:(s:string)=>Promise<void>;close:()=>Promise<void>;abort?:()=>Promise<void>}>}>;
  const picker=(window as Window&{showSaveFilePicker?:Picker}).showSaveFilePicker;
  if(picker){
    const file=await picker.call(window,{suggestedName,types:[{description:'SyncStage 人物造型',accept:{'application/json':['.json']}}]});
    const writer=await file.createWritable();
    try{await writer.write(text);await writer.close()}
    catch(error){await writer.abort?.().catch(()=>{});throw error}
    return '造型文件已保存';
  }
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([text],{type:'application/json'}));
  link.download=suggestedName;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  return '已请求下载造型文件';
}
