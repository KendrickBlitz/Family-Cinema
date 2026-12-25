import type {DatabaseSync} from 'node:sqlite';
import {check} from './accountMail.js';
import {applyAvatar,createDefaultAvatar} from './roomStore.js';

// Tombstones retain just the counter so an offline device cannot resurrect a
// deleted slot. One account has at most twelve rows, including deleted slots.
export const wardrobeSchema=`
  CREATE TABLE IF NOT EXISTS account_looks(
    owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 12),
    revision INTEGER NOT NULL, updated INTEGER NOT NULL, label TEXT, avatar TEXT,
    PRIMARY KEY(owner,slot)
  ) STRICT;
`;

function snapshot(input:unknown){
  check(input&&typeof input==='object'&&!Array.isArray(input),'造型数据无效');
  const data=input as Record<string,unknown>;
  // Reject the entire save if the shared room allowlist drops a field.
  const {badgeText,teamId,...look}=applyAvatar(createDefaultAvatar(''),data);
  check(Object.keys(look).length===Object.keys(data).length&&
    Object.entries(look).every(([key,value])=>Object.hasOwn(data,key)&&data[key]===value),'造型不完整或包含不支持的字段');
  return JSON.stringify(look);
}

function validLabel(v:unknown):v is string{
  return typeof v==='string'&&!!v.trim()&&v.length<=24&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v);
}

// Isolate unreadable content. Never send opaque payloads to older renderers,
// or let a client treating the placeholder as a free slot overwrite it.
function content(row:{[key:string]:unknown}){
  if(row.avatar===null&&row.label===null)return {avatar:null,label:null};
  const invalid={avatar:null,label:null,locked:'invalid'};
  if(typeof row.avatar!=='string'||!validLabel(row.label))return invalid;
  let avatar:unknown;
  try{avatar=JSON.parse(row.avatar)}catch{return invalid}
  if(!avatar||typeof avatar!=='object'||Array.isArray(avatar))return invalid;
  try{snapshot(avatar)}catch{return {...invalid,locked:'unsupported'}}
  return {avatar,label:row.label};
}

export function wardrobe(db:DatabaseSync,owner:string,profileRevision:number,p:Record<string,unknown>,epoch:string){
  check(p.viewer===owner,'账号已切换，请重新打开存档',403);
  const {op,slot,revision}=p;
  const guarded=p.action==='wardrobeSync';
  if(guarded&&op!=='list')check(p.epoch===epoch,'存档服务已重新启动，请刷新后核对',409);
  check(op==='list'||op==='save'||op==='delete','未知存档操作');
  // The per-owner index is capped at twelve rows. Check the write basis
  // before any mutation, including on the legacy route.
  const stats=db.prepare(`SELECT coalesce(sum(revision),0) AS version,
    count(*) FILTER(WHERE revision<1 OR updated<1 OR updated>=8640000000000000) AS invalid
    FROM account_looks WHERE owner=?`).get(owner)!;
  check(stats.invalid===0&&typeof stats.version==='number'&&Number.isSafeInteger(stats.version+1),
    '存档版本异常，已暂停写入',409);
  if(op!=='list'){
    check(typeof slot==='number'&&Number.isInteger(slot)&&slot>=1&&slot<=12,'存档位置无效');
    check(typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0,'存档版本无效');
    const current=db.prepare('SELECT revision,avatar,label FROM account_looks WHERE owner=? AND slot=?').get(owner,slot);
    check(revision===(current?.revision??0),'另一台设备已更新此存档，请核对后另存或重试',409);
    const prior=current&&content(current);
    check(!prior||!('locked' in prior),'该位置含无法读取的内容，已保护原存档',409);
    const now=Date.now();
    if(op==='delete'){
      check(prior?.avatar,'存档已删除',409);
      db.prepare('UPDATE account_looks SET revision=revision+1,updated=?,label=NULL,avatar=NULL WHERE owner=? AND slot=?')
        .run(now,owner,slot);
    }else{
      const label=p.label;
      check(validLabel(label),'请输入 1～24 字的存档名称');
      const avatar=snapshot(p.avatar);
      db.prepare(`INSERT INTO account_looks(owner,slot,revision,updated,label,avatar) VALUES (?,?,?,?,?,?)
        ON CONFLICT(owner,slot) DO UPDATE SET revision=excluded.revision,updated=excluded.updated,
          label=excluded.label,avatar=excluded.avatar`).run(owner,slot,revision+1,now,label.trim(),avatar);
    }
  }
  const version=stats.version+(op==='list'?0:1);
  const rows=op==='list'&&p.since===version&&(!guarded||p.epoch===epoch)?undefined:
    db.prepare('SELECT slot,revision,updated,label,avatar FROM account_looks WHERE owner=? ORDER BY slot').all(owner)
      .map(row=>({...row,...content(row)}));
  return {wardrobe:{version,profileRevision,rows,...(guarded?{epoch}:{})}};
}
