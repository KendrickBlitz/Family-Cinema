import {supportedSchema} from './accountUpgrade.js';
import type {DatabaseSync} from 'node:sqlite';
import {createHash,createPublicKey,verify,randomInt,randomBytes} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {WebSocket,WebSocketServer} from 'ws';
import {check,Refusal} from './accountMail.js';
import {supportsClient} from './clientVersion.js';

type Actor={id:string;sid:string;handle:string};
type Body=Record<string,unknown>;
const week=7*86400000;
const onlineWindow=30000;
const key=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9+/]{43}$/.test(x);
const msgId=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x);
const unavailable='暂时无法向该好友发送消息';
const live=`s.expires>? AND s.seen>?-CASE WHEN t.sid IS NULL THEN 7 ELSE 90 END*86400000`;

type Device={id:string;handle:string;edge:string;curve:string;sign:string};
const requestId=()=>randomBytes(16).toString('hex');
const digest=(owner:string,mid:string,edge:string)=>createHash('sha256').update(owner+':'+edge+':'+mid).digest('hex');

// Separate SQLite file, never included in the account snapshot. Only opaque
// envelopes, delivery metadata and public device material cross this boundary.
export class PrivateMessages{
  private sockets=new Map<string,WebSocket>();
  constructor(private db:DatabaseSync,path:string){
    db.prepare('ATTACH DATABASE ? AS dm').run(path+'.messages');
    const legacy=supportedSchema(db,'dm')===0;
    db.exec(`PRAGMA dm.secure_delete=ON;
      CREATE TABLE IF NOT EXISTS dm.devices(
        owner TEXT PRIMARY KEY,sid TEXT NOT NULL,curve TEXT UNIQUE NOT NULL,sign TEXT NOT NULL,batch TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dm.prekeys(
        owner TEXT NOT NULL,otk TEXT NOT NULL,sig TEXT NOT NULL,PRIMARY KEY(owner,otk)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dm.envelopes(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL,recipient TEXT NOT NULL,
        edge TEXT NOT NULL,mid TEXT NOT NULL,session TEXT NOT NULL,kind INTEGER NOT NULL,
        body TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dm.inbox ON envelopes(recipient,seq);
      CREATE INDEX IF NOT EXISTS dm.outbox ON envelopes(sender);
      CREATE INDEX IF NOT EXISTS dm.expiry ON envelopes(expires);
      CREATE INDEX IF NOT EXISTS dm.edge ON envelopes(edge);
      CREATE TABLE IF NOT EXISTS dm.usage(id INTEGER PRIMARY KEY,bytes INTEGER NOT NULL) STRICT;
      INSERT OR IGNORE INTO dm.usage SELECT 1,coalesce(sum(length(body)),0) FROM dm.envelopes;
      CREATE TRIGGER IF NOT EXISTS dm.add_bytes AFTER INSERT ON envelopes BEGIN
        UPDATE usage SET bytes=bytes+length(NEW.body) WHERE id=1;
      END;
      CREATE TRIGGER IF NOT EXISTS dm.remove_bytes AFTER DELETE ON envelopes BEGIN
        UPDATE usage SET bytes=bytes-length(OLD.body) WHERE id=1;
      END;
      CREATE TABLE IF NOT EXISTS dm.accepted(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS dm.dedup ON accepted(expires);
      CREATE TABLE IF NOT EXISTS main.chat_preferences(
        owner TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        accept INTEGER NOT NULL,offline INTEGER NOT NULL,receipt TEXT NOT NULL,revision INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dm.pairing(
        sid TEXT PRIMARY KEY,owner TEXT NOT NULL,curve TEXT UNIQUE NOT NULL,sign TEXT NOT NULL,
        ref TEXT UNIQUE NOT NULL,code TEXT NOT NULL,expires INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dm.revoked(sid TEXT PRIMARY KEY) STRICT;`);
    // Upgrade the single-device preview atomically, preserving queued envelopes.
    if(!db.prepare("PRAGMA dm.table_info(envelopes)").all().some(c=>c.name==='target')){
      db.exec(`
        CREATE TABLE dm.directory(owner TEXT NOT NULL,sid TEXT NOT NULL UNIQUE,
          curve TEXT PRIMARY KEY,sign TEXT NOT NULL,batch TEXT) STRICT;
        INSERT INTO dm.directory SELECT * FROM dm.devices;
        UPDATE dm.prekeys SET owner=(SELECT curve FROM dm.devices WHERE devices.owner=prekeys.owner);
        ALTER TABLE dm.envelopes ADD COLUMN source TEXT NOT NULL DEFAULT '';
        ALTER TABLE dm.envelopes ADD COLUMN target TEXT NOT NULL DEFAULT '';
        ALTER TABLE dm.envelopes ADD COLUMN action TEXT NOT NULL DEFAULT 'message';
        UPDATE dm.envelopes SET source=(SELECT curve FROM dm.devices WHERE owner=sender),
          target=(SELECT curve FROM dm.devices WHERE owner=recipient);
        DROP TABLE dm.devices;
        ALTER TABLE dm.directory RENAME TO devices;
        CREATE INDEX dm.by_owner ON devices(owner);
        CREATE INDEX dm.by_device ON envelopes(target,seq);
        CREATE INDEX dm.from_device ON envelopes(source);
      `);
    }
    if(!db.prepare('PRAGMA dm.table_info(envelopes)').all().some(c=>c.name==='undo')){
      db.exec(`
        ALTER TABLE dm.envelopes ADD COLUMN undo TEXT;
        ALTER TABLE dm.accepted ADD COLUMN action TEXT NOT NULL DEFAULT 'message';
      `);
    }
    db.exec(`CREATE TEMP TRIGGER dm_hidden AFTER UPDATE OF profile ON main.accounts
      WHEN json_extract(NEW.profile,'$.privacy.presence')='none' BEGIN
        DELETE FROM envelopes WHERE sender=NEW.id AND action IN ('read','delivered');
      END;
      CREATE TEMP TRIGGER dm_revoke AFTER DELETE ON main.account_sessions BEGIN
        DELETE FROM devices WHERE sid=OLD.id;
        DELETE FROM pairing WHERE sid=OLD.id;
        DELETE FROM revoked WHERE sid=OLD.id;
      END;
      CREATE TEMP TRIGGER dm_unfriend AFTER DELETE ON main.friend_relations BEGIN
        DELETE FROM envelopes WHERE edge=OLD.ref;
      END;
      CREATE TEMP TRIGGER dm_forget AFTER DELETE ON dm.devices BEGIN
        DELETE FROM prekeys WHERE owner=OLD.curve;
        DELETE FROM envelopes WHERE source=OLD.curve OR target=OLD.curve;
      END;`);
    // A restart ends every connection, including those lost without a close frame.
    db.prepare("DELETE FROM dm.envelopes WHERE expires-created=?").run(onlineWindow);
    // While chat is disabled the account DB remains writable, but these
    // temporary cross-database triggers are absent. Reconcile before serving.
    db.exec(`DELETE FROM dm.envelopes WHERE NOT EXISTS(
        SELECT 1 FROM main.friend_relations f WHERE f.ref=envelopes.edge AND f.accepted IS NOT NULL
      ) OR (action IN ('read','delivered') AND sender IN (
        SELECT id FROM main.accounts WHERE json_extract(profile,'$.privacy.presence')='none'
      ));
      DELETE FROM dm.pairing WHERE NOT EXISTS(
        SELECT 1 FROM main.account_sessions s WHERE s.id=pairing.sid AND s.owner=pairing.owner
      );
      DELETE FROM dm.revoked WHERE NOT EXISTS(
        SELECT 1 FROM main.account_sessions s WHERE s.id=revoked.sid
      );`);
    this.sweep();
    if(legacy){
      if(db.prepare('PRAGMA dm.quick_check(1)').get()?.quick_check!=='ok')throw Error('私聊投递库校验失败');
      db.exec('PRAGMA dm.user_version=1');
    }
  }
  private clearTransient(curve:string){
    this.db.prepare('DELETE FROM dm.envelopes WHERE target=? AND expires-created=?').run(curve,onlineWindow);
  }
  sweep(){
    const now=Date.now();
    this.db.prepare('DELETE FROM dm.envelopes WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM dm.pairing WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM dm.accepted WHERE expires<=?').run(now);
    this.db.prepare(`DELETE FROM dm.devices WHERE NOT EXISTS(SELECT 1 FROM account_sessions s
      LEFT JOIN account_trust t ON t.sid=s.id WHERE s.id=devices.sid AND s.owner=devices.owner AND ${live})`).run(now,now);
  }
  private peers(me:Actor){
    const now=Date.now();
    return this.db.prepare(`SELECT a.id,a.handle,f.ref edge,d.curve,d.sign FROM friend_relations f
      JOIN accounts a ON a.id=CASE WHEN f.lo=? THEN f.hi ELSE f.lo END
      JOIN dm.devices d ON d.owner=a.id JOIN account_sessions s ON s.id=d.sid AND s.owner=a.id
      LEFT JOIN account_trust t ON t.sid=s.id
      WHERE (f.lo=? OR f.hi=?) AND f.accepted IS NOT NULL AND d.batch IS NOT NULL AND ${live}
      AND NOT EXISTS(SELECT 1 FROM friend_blocks WHERE (owner=? AND target=a.id) OR (target=? AND owner=a.id))`)
      .all(me.id,me.id,me.id,now,now,me.id,me.id) as unknown as Device[];
  }
  private own(me:Actor){
    const now=Date.now();
    return this.db.prepare(`SELECT d.curve,d.sign,s.label,d.batch FROM dm.devices d
        JOIN account_sessions s ON d.sid=s.id AND d.owner=s.owner LEFT JOIN account_trust t ON t.sid=s.id
        WHERE d.owner=? AND ${live} ORDER BY d.curve`).all(me.id,now,now);
  }
  private policy(id:string){
    const row=this.db.prepare(`SELECT coalesce(c.accept,1) accept,coalesce(c.offline,1) offline,
      coalesce(c.receipt,'none') receipt,coalesce(c.revision,0) revision,
      json_extract(a.profile,'$.privacy.presence')='none' hidden
      FROM accounts a LEFT JOIN chat_preferences c ON c.owner=a.id WHERE a.id=?`).get(id)!;
    return {accept:!!row.accept,offline:!!row.offline,receipt:row.receipt,hidden:!!row.hidden,revision:row.revision};
  }
  private register(me:Actor,p:Body){
    check(key(p.curve)&&key(p.sign)&&typeof p.proof==='string','设备身份无效');
    const pub=createPublicKey({format:'der',type:'spki',key:Buffer.concat([
      Buffer.from('302a300506032b6570032100','hex'),Buffer.from(p.sign,'base64')
    ])});
    check(verify(null,Buffer.from('SyncStage/chat/v1/'+me.handle+'/'+me.sid+'/'+p.curve),pub,Buffer.from(p.proof,'base64')),'设备签名无效',403);
    const now=Date.now();
    const old=this.db.prepare('SELECT * FROM dm.devices WHERE sid=?').get(me.sid);
    if(old)check(old.owner===me.id&&old.curve===p.curve&&old.sign===p.sign,'登录设备不一致，请重新登录',403);
    if(!old){
      const other=this.own(me);
      const denied=this.db.prepare('SELECT 1 FROM dm.revoked WHERE sid=?').get(me.sid);
      if(other.length||denied){
        let pending=this.db.prepare('SELECT * FROM dm.pairing WHERE sid=? AND expires>?').get(me.sid,now);
        if(!pending&&p.join===true&&other.length){
          check(!other.some(x=>x.curve===p.curve),'此设备已有登录，请先退出旧会话',409);
          this.db.prepare('DELETE FROM dm.pairing WHERE sid=? OR expires<=?').run(me.sid,now);
          this.db.prepare('INSERT INTO dm.pairing VALUES(?,?,?,?,?,?,?)').run(me.sid,me.id,p.curve,p.sign,requestId(),
            randomInt(10000000,100000000).toString(),now+600000);
          pending=this.db.prepare('SELECT * FROM dm.pairing WHERE sid=?').get(me.sid);
        }
        return {other:true,code:pending?.curve===p.curve?pending.code:undefined,
          wake:p.join?other.map(d=>d.curve):[]};
      }
      this.db.prepare('INSERT INTO dm.devices(owner,sid,curve,sign) VALUES(?,?,?,?)').run(me.id,me.sid,p.curve,p.sign);
      this.db.prepare('DELETE FROM dm.pairing WHERE sid=?').run(me.sid);
    }
    const current=this.db.prepare('SELECT * FROM dm.devices WHERE sid=?').get(me.sid)!;
    if(p.keys!==undefined&&current.batch!==p.batch){
      check(msgId(p.batch)&&Array.isArray(p.keys)&&p.keys.length>0&&p.keys.length<=50,'设备密钥无效');
      const count=this.db.prepare('SELECT count(*) n FROM dm.prekeys WHERE owner=?').get(p.curve)!;
      check(Number(count.n)<20,'密钥尚未用完',409);
      const add=this.db.prepare('INSERT INTO dm.prekeys VALUES(?,?,?)');
      for(const k of p.keys){
        check(key(k?.otk)&&typeof k.sig==='string'&&/^[A-Za-z0-9+/]{86}$/.test(k.sig),'设备密钥无效');
        add.run(p.curve,k.otk,k.sig);
      }
      this.db.prepare('UPDATE dm.devices SET batch=? WHERE curve=?').run(p.batch,p.curve);
    }
    return this.db.prepare('SELECT count(*) remaining FROM dm.prekeys WHERE owner=?').get(p.curve);
  }
  call(me:Actor,p:Body){
    if(p.op==='register')return this.register(me,p);
    check(key(p.curve)&&this.db.prepare('SELECT 1 FROM dm.devices WHERE owner=? AND sid=? AND curve=?')
      .get(me.id,me.sid,p.curve),'请重新确认私聊设备',409);
    const own=this.own(me);
    if(p.op==='approve'||p.op==='reject'){
      check(msgId(p.ref),'设备申请无效');
      const q=this.db.prepare(`SELECT p.sid,p.curve,p.sign,p.code FROM dm.pairing p JOIN account_sessions s ON p.sid=s.id
        LEFT JOIN account_trust t ON t.sid=s.id WHERE p.owner=? AND s.owner=? AND p.ref=? AND p.expires>? AND ${live}`)
        .get(me.id,me.id,p.ref,Date.now(),Date.now(),Date.now());
      check(q,'申请已过期，请刷新',409);
      if(p.op==='approve'){
        check(own.length<4,'最多同时启用四台设备',409);
        check(p.code===q.code,'核对码不一致，请查看新设备上的号码',403);
        this.db.prepare('INSERT INTO dm.devices(owner,sid,curve,sign) VALUES(?,?,?,?)').run(me.id,q.sid,q.curve,q.sign);
        this.db.prepare('DELETE FROM dm.revoked WHERE sid=?').run(q.sid);
      }
      this.db.prepare('DELETE FROM dm.pairing WHERE ref=?').run(p.ref);
      return {ok:true,wake:[q.curve,...own.map(d=>d.curve)]};
    }
    if(p.op==='revoke'){
      check(key(p.target)&&p.target!==p.curve,'请选择其他设备');
      const row=this.db.prepare('DELETE FROM dm.devices WHERE owner=? AND curve=? RETURNING sid').get(me.id,p.target);
      check(row,'设备已经移除',409);
      this.db.prepare('INSERT OR IGNORE INTO dm.revoked VALUES(?)').run(row.sid);
      return {ok:true,wake:own.map(d=>d.curve)};
    }
    if(p.op==='preferences'){
      const settings=this.policy(me.id);
      check(typeof p.accept==='boolean'&&typeof p.offline==='boolean'&&
        (p.receipt==='none'||p.receipt==='delivered'||p.receipt==='read'),'隐私选项无效');
      check(p.revision===settings.revision,'其他设备已修改设置，请刷新后重试',409);
      this.db.prepare('INSERT OR REPLACE INTO chat_preferences VALUES(?,?,?,?,?)')
        .run(me.id,+p.accept,+p.offline,p.receipt,Number(settings.revision)+1);
      if(!p.accept||!p.offline&&settings.offline)this.db.prepare("DELETE FROM dm.envelopes WHERE recipient=? AND action!='recall'").run(me.id);
      if(!p.accept||p.receipt!==settings.receipt)this.db.prepare("DELETE FROM dm.envelopes WHERE sender=? AND action IN ('read','delivered')").run(me.id);
      return {ok:true,wake:own.map(d=>d.curve)};
    }
    if(p.op==='ack'){
      check(Array.isArray(p.ids)&&p.ids.length<=32&&p.ids.every(Number.isSafeInteger),'消息编号无效');
      const del=this.db.prepare('DELETE FROM dm.envelopes WHERE recipient=? AND target=? AND seq=?');
      for(const seq of p.ids)del.run(me.id,p.curve,seq);
      return {ok:true};
    }
    const peers=this.peers(me);
    const settings=this.policy(me.id);
    if(p.op==='sync'){
      const rows=this.db.prepare(`SELECT seq,e.edge,mid,session,kind,body,e.created,source,action,undo,
        e.sender=e.recipient mine FROM dm.envelopes e
        WHERE target=? AND recipient=? AND expires>? AND seq>? ORDER BY seq LIMIT 24`)
        .all(p.curve,me.id,Date.now(),Number.isSafeInteger(p.after)?Number(p.after):0);
      const messages=rows.flatMap(m=>{
        const peer=peers.find(x=>x.edge===m.edge&&(m.mine||x.curve===m.source));
        if(!peer||m.mine&&!own.some(d=>d.curve===m.source))return [];
        return [{...m,handle:peer.handle,mine:!!m.mine}];
      });
      const pending=this.db.prepare(`SELECT p.ref,s.label FROM dm.pairing p JOIN account_sessions s ON p.sid=s.id
        WHERE p.owner=? AND p.expires>?`).all(me.id,Date.now());
      return {peers:peers.map(({id,...entry})=>entry),messages,pending,settings,
        devices:own.map(d=>({curve:d.curve,sign:d.sign,label:d.label,ready:!!d.batch,current:d.curve===p.curve})),
        next:rows.length===24?rows.at(-1)!.seq:0};
    }
    const group=peers.filter(x=>x.handle===p.handle&&x.edge===p.edge);
    const peer=group[0];
    check(peer,unavailable,403);
    const policy=this.policy(peer.id);
    const targets=new Map<string,string>();
    // Sync local read position privately even when friend receipts are off.
    if(p.action!=='state')for(const d of group)targets.set(d.curve,peer.id);
    for(const d of own)if(d.batch&&d.curve!==p.curve)targets.set(String(d.curve),me.id);
    const action=p.action??'message';
    check(action==='message'||action==='recall'||action==='read'||action==='delivered'||action==='state','未知消息类型');
    check(targets.size>0,'设备列表发生变化，请重新确认',409);
    if(action!=='recall')check(settings.accept&&policy.accept,unavailable,403);
    if(action==='read'||action==='delivered'){
      check(!settings.hidden&&(settings.receipt==='read'||settings.receipt==='delivered'&&action==='delivered'),'回执已关闭',403);
    }
    if(p.op==='claim'){
      check(key(p.target)&&targets.has(p.target),unavailable,403);
      const k=this.db.prepare(`DELETE FROM dm.prekeys WHERE rowid=(SELECT rowid FROM dm.prekeys WHERE owner=? LIMIT 1)
        RETURNING otk,sig`).get(p.target);
      check(k,'设备需上线补充密钥',425);
      return k;
    }
    check(p.op==='send'&&msgId(p.mid),'消息格式无效');
    const now=Date.now();
    const token=digest(me.id,p.mid,peer.edge);
    if(this.db.prepare('SELECT 1 FROM dm.accepted WHERE digest=?').get(token))return {ok:true};
    const packets=Array.isArray(p.packets)?p.packets:[p];
    check(packets.length===targets.size&&new Set(packets.map(k=>k.target)).size===targets.size,'设备列表发生变化，请重新确认',409);
    if(action==='recall'){
      check(msgId(p.undo)&&this.db.prepare("SELECT 1 FROM dm.accepted WHERE digest=? AND action='message' AND expires>?")
        .get(digest(me.id,p.undo,peer.edge),now+week-86400000),'只能撤回自己在 24 小时内发送的消息',403);
      this.db.prepare('DELETE FROM dm.envelopes WHERE sender=? AND edge=? AND mid=?').run(me.id,peer.edge,p.undo);
    }
    const wake:string[]=[];
    for(const k of packets){
      const recipient=targets.get(k.target);
      check(recipient&&key(k.session)&&(k.kind===0||k.kind===1)&&typeof k.body==='string'
        &&/^[A-Za-z0-9+/]{32,8192}$/.test(k.body),'设备或消息格式无效',409);
      const offline=action==='recall'||(recipient===me.id?settings.offline:policy.offline);
      // Do not return different results based on the recipient's connection state.
      if(!offline&&this.sockets.get(k.target)?.readyState!==WebSocket.OPEN)continue;
      const used=this.db.prepare('SELECT count(*) n,coalesce(sum(length(body)),0) bytes FROM dm.envelopes WHERE recipient=?').get(recipient)!;
      const total=this.db.prepare('SELECT bytes FROM dm.usage WHERE id=1').get()!;
      check(Number(used.n)<2000&&Number(used.bytes)+k.body.length<=5*1024**2&&
        Number(total.bytes)+k.body.length<=512*1024**2,'投递空间暂满，请稍后重试',507);
      this.db.prepare(`INSERT INTO dm.envelopes(sender,recipient,edge,mid,session,kind,body,created,expires,source,target,action,undo)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(me.id,recipient,peer.edge,p.mid,k.session,k.kind,k.body,now,now+(offline?week:onlineWindow),p.curve,k.target,action,action==='recall'?String(p.undo):null);
      wake.push(k.target);
    }
    this.db.prepare('INSERT INTO dm.accepted VALUES(?,?,?)').run(token,now+week,action);
    return {ok:true,wake};
  }

  listen(app:FastifyInstance,authenticate:(digest:string,op:string)=>Actor,run:(me:Actor,p:Body)=>unknown){
    const wss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});
    const seen=new WeakMap<WebSocket,number>();
    const bound=new WeakMap<WebSocket,{id:string;sid:string}>();
    app.server.on('upgrade',(req,socket,head)=>{
      if(req.url!=='/api/chat')return;
      const deny=(status:string)=>socket.end('HTTP/1.1 '+status+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      const token=req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
      try{
        if(req.headers.origin)return deny('403 Forbidden');
        if(!token)return deny('401 Unauthorized');
        if(!supportsClient(req.headers['x-syncstage-version']))return deny('426 Upgrade Required');
        if(wss.clients.size>=512)return deny('503 Service Unavailable');
        const sessionDigest=createHash('sha256').update(token).digest('hex');
        const me=authenticate(sessionDigest,'connect');
        wss.handleUpgrade(req,socket,head,ws=>{
          seen.set(ws,Date.now());
          bound.set(ws,{id:me.id,sid:me.sid});
          ws.on('error',()=>ws.terminate());
          const ready=()=>ws.readyState===WebSocket.OPEN&&ws.bufferedAmount<512*1024;
          let device='';
          ws.on('close',()=>{
            if(this.sockets.get(device)!==ws)return;
            this.sockets.delete(device);
            // An online-only mailbox must not become a backlog on reconnect.
            if(this.db.isOpen)this.clearTransient(device);
          });
          ws.send(JSON.stringify({viewer:me.handle,sid:me.sid}));
          ws.on('message',(raw,binary)=>{
            if(binary||!ready())return ws.terminate();
            try{
              const p=JSON.parse(raw.toString());
              const live=authenticate(sessionDigest,p?.op);
              check(live.sid===me.sid&&p?.viewer===me.handle,'账号登录状态已变化',401);
              seen.set(ws,Date.now());
              const result=run(live,p) as Body;
              if(p.op==='register'){
                if(result.other){
                  if(this.sockets.get(device)===ws)this.sockets.delete(device);
                  device='';
                }else{
                  device=p.curve;
                  const old=this.sockets.get(device);
                  if(old!==ws){
                    this.clearTransient(device);
                    old?.terminate();
                  }
                  this.sockets.set(device,ws);
                }
              }
              if(Array.isArray(result.wake)){
                for(const curve of result.wake){
                  const target=this.sockets.get(curve);
                  if(target&&target!==ws&&target.readyState===WebSocket.OPEN&&target.bufferedAmount<1024)target.send('!');
                }
                delete result.wake;
              }
              ws.send(JSON.stringify(result));
            }catch(err){
              const e=err instanceof Refusal?err:new Refusal(400,'私聊请求无效');
              ws.send(JSON.stringify({status:e.status,error:e.message}));
              if(e.status===401)ws.close();
            }
          });
        });
      }catch(error){
        if(error instanceof Refusal){
          if(error.status===429)return deny('429 Too Many Requests');
          return deny('401 Unauthorized');
        }
        socket.destroy();
      }
    });
    const timer=setInterval(()=>{
      try{this.sweep()}catch{console.warn('chat retention sweep unavailable')}
      for(const ws of wss.clients){
        const actor=bound.get(ws);
        const now=Date.now();
        try{
          if(!actor||now-(seen.get(ws)??0)>90000||
             !this.db.prepare(`SELECT 1 FROM account_sessions s LEFT JOIN account_trust t ON t.sid=s.id
               WHERE s.owner=? AND s.id=? AND ${live}`).get(actor.id,actor.sid,now,now))ws.terminate();
          else if(ws.readyState===WebSocket.OPEN)ws.ping();
        }catch{ws.terminate()}
      }
    },30000).unref();
    app.addHook('preClose',async()=>{
      clearInterval(timer);
      for(const ws of wss.clients)ws.terminate();
      wss.close();
    });
  }
}
