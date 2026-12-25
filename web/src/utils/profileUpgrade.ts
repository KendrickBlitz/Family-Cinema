import fields from './upgradeFields.json' with {type:'json'};
import {shelf, shelfKey} from './avatarArchive';
import {readShareDefaults, codecs} from './shareDefaults';

// The shelf revision counts edits and deletions. Never interpret it as a schema.
const schemaKey='syncstage_local_schema';
const journalKey='syncstage_local_pending';
const current=2;
type Values=Record<string,string>;
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;

function version(store:Store){
  const value=store.getItem(schemaKey);
  if(value===null)return 0;
  if(!['0','1','2'].includes(value))throw Error('本机资料格式较新或无法识别，请使用匹配版本。原数据已保留。');
  return Number(value);
}

export function checkpoint(store:Store){
  version(store);
  const values:Values={};
  for(const key of fields){
    const value=store.getItem(key);
    if(value!==null)values[key]=value;
  }
  if(new TextEncoder().encode(JSON.stringify(values)).length>512*1024)
    throw Error('本机资料超过备份上限，未执行升级。');
  return values;
}

function validate(values:Values){
  if(!values || typeof values!=='object' || Array.isArray(values) ||
    Object.entries(values).some(([k,v])=>!fields.includes(k)||typeof v!=='string')){
    throw Error('恢复资料格式无效');
  }
  if(values[shelfKey]!==undefined){
    // Validate references and edit counters without rewriting unknown slots.
    const data=JSON.parse(values[shelfKey]);
    if(!data || Object.keys(data).some(k=>k!=='version'&&k!=='rows'))throw Error('不支持的造型存档格式');
    shelf(data);
  }
}

// Only add keys. An interrupted migration can replay missing writes without
// replacing an edit made in a previous version. Publish the schema last.
function apply(store:Store,values:Values,to:number){
  validate(values);
  const raw=JSON.stringify({to,values});
  store.setItem(journalKey,raw);
  if(store.getItem(journalKey)!==raw)throw Error('无法验证迁移记录');
  const written:string[]=[];
  try{
    for(const [key,value] of Object.entries(values)){
      if(store.getItem(key)!==null)continue;
      store.setItem(key,value);
      written.push(key);
      if(store.getItem(key)!==value)throw Error('资料写入校验失败');
    }
    store.setItem(schemaKey,String(to));
  }catch(error){
    for(const key of written)if(store.getItem(key)===values[key])store.removeItem(key);
    store.removeItem(journalKey);
    throw error;
  }
  store.removeItem(journalKey);
  return written.length;
}

function resume(store:Store){
  const from=version(store);
  const raw=store.getItem(journalKey);
  if(raw===null)return;
  const entry=JSON.parse(raw);
  if(!entry||!Number.isInteger(entry.to)||entry.to<from||entry.to>current)
    throw Error('发现其他版本的迁移记录，已暂停写入');
  apply(store,entry.values,entry.to);
}

function additions(values:Values,from:number){
  const result:Values={};
  if(from<1){
    const old=values.syncstage_lobby_accessory;
    if(old==='glasses')result.syncstage_lobby_eyewear='round';
    if(old==='cap'||old==='headband')result.syncstage_lobby_headwear=old==='cap'?'cap':'band';
  }
  if(from<2 && Object.hasOwn(codecs,values.syncstage_share_codec)){
    result.syncstage_share_defaults_v1=JSON.stringify(readShareDefaults(null,values.syncstage_share_codec));
  }
  return result;
}

export async function migrateProfile(store:Store,backup:(values:Values)=>Promise<unknown>){
  resume(store);
  const from=version(store);
  if(from===current)return;
  const source=checkpoint(store);
  if(Object.keys(source).length)await backup(source);
  if(version(store)!==from || JSON.stringify(checkpoint(store))!==JSON.stringify(source))
    throw Error('备份时检测到本机资料变化，请重试');
  apply(store,additions(source,from),current);
}

export function restoreMissing(store:Store,values:Values){
  resume(store);
  validate(values);
  const live=checkpoint(store);
  // Do not merge a previous guest's nickname, cosmetics or team into another
  // guest. A shelf with only tombstones is still an existing shelf.
  const guest=(key:string)=>key.startsWith('syncstage_lobby_')||
    ['syncstage_nick','syncstage_favorite_team','syncstage_parivision_chosen'].includes(key);
  const hasGuest=Object.keys(live).some(guest);
  const missing:Values={};
  for(const [key,value] of Object.entries(values)){
    if(Object.hasOwn(live,key)||hasGuest&&guest(key))continue;
    missing[key]=value;
  }
  return apply(store,missing,version(store));
}
