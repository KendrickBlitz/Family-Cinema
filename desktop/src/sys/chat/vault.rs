use super::super::cookies::dpapi;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use vodozemac::{
    Curve25519PublicKey, Ed25519PublicKey, Ed25519Signature,
    olm::{Account, OlmMessage, Session, SessionConfig},
};

const WEEK: i64 = 604800000;
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn random() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
fn wrap<T: Serialize>(v: &T) -> Result<Vec<u8>> {
    dpapi(&serde_json::to_vec(v)?, true)
}
fn unwrap<T: DeserializeOwned>(b: &[u8]) -> Result<T> {
    Ok(serde_json::from_slice(&dpapi(b, false)?)?)
}
fn get<T: DeserializeOwned>(db: &Connection, k: &str) -> Result<Option<T>> {
    let data: Option<Vec<u8>> = db
        .query_row("SELECT data FROM vault WHERE k=?", [k], |r| r.get(0))
        .optional()?;
    data.map(|d| unwrap(&d)).transpose()
}
fn put<T: Serialize>(db: &Connection, k: &str, v: &T) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO vault VALUES(?,?)",
        params![k, wrap(v)?],
    )?;
    Ok(())
}
fn account(db: &Connection) -> Result<Account> {
    Ok(Account::from_pickle(
        get(db, "account")?.context("missing chat identity")?,
    ))
}
fn pin(p: &Value) -> String {
    format!(
        "{}.{}",
        p["sign"].as_str().unwrap_or_default(),
        p["curve"].as_str().unwrap_or_default()
    )
}
fn field<'a>(p: &'a Value, k: &str) -> Result<&'a str> {
    p[k].as_str().context("invalid envelope")
}
fn peer(db: &Connection, handle: &str) -> Result<Value> {
    let peers: Vec<Value> = get(db, "peers")?.unwrap_or_default();
    peers
        .into_iter()
        .find(|p| p["handle"] == handle)
        .context("unknown chat peer")
}
fn identities(group: &[Value]) -> String {
    let mut items: Vec<_> = group.iter().map(pin).collect();
    items.sort();
    items.join("|")
}
fn identity(p: &Value) -> String {
    p["identity"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| pin(p))
}
fn trusted(db: &Connection, p: &Value) -> Result<bool> {
    Ok(get::<String>(db, &format!("pin/{}", field(p, "handle")?))? == Some(identity(p)))
}
fn valid_id(mid: &str) -> bool {
    mid.len() == 32 && mid.bytes().all(|b| b.is_ascii_hexdigit())
}
fn pref(db: &Connection) -> Result<Value> {
    Ok(get(db, "local")?.unwrap_or_else(|| json!({"quiet":false,"cinema":true,"days":0})))
}
fn settings(db: &Connection) -> Result<Value> {
    Ok(get(db, "settings")?
        .unwrap_or_else(|| json!({"accept":true,"receipt":"none","hidden":false})))
}
fn queue(db: &Connection, p: &Value, event: &str, reference: &Value, text: &str) -> Result<()> {
    let devices: Vec<Value> = get(db, "devices")?.context("missing device list")?;
    let content = json!({"text":text,"edge":p["edge"],"identity":identity(p),
        "own":identities(&devices),"ref":reference,"event":event});
    db.execute("INSERT INTO lines(peer,mid,mine,stamp,unread,state,content,event) VALUES(?,?,1,?,0,'pending',?,?)",
   params![field(p,"handle")?,random(),now(),wrap(&content)?,event])?;
    Ok(())
}
fn redact(db: &Connection, handle: &str, mid: &str, mine: bool) -> Result<()> {
    // Persist a tombstone even if the control frame arrived before the original.
    db.execute("INSERT INTO lines(peer,mid,mine,stamp,unread,state,content) VALUES(?,?,?,?,0,'recalled',?)
 ON CONFLICT(peer,mine,mid) DO UPDATE SET unread=0,state='recalled',content=excluded.content,packet=NULL",
     params![handle,mid,mine,now(),wrap(&json!({"text":""}))?])?;
    Ok(())
}
fn receipt(db: &Connection, p: &Value, kind: &str, mid: &str) -> Result<()> {
    let policy = settings(db)?;
    let choice = policy["receipt"].as_str().unwrap_or("none");
    if policy["hidden"] != true
        && policy["accept"] == true
        && (choice == "read" || choice == "delivered" && kind == "delivered")
    {
        queue(db, p, kind, &json!({"id":mid}), "")?;
    } else if kind == "read" && policy["accept"] == true {
        let devices: Vec<Value> = get(db, "devices")?.unwrap_or_default();
        if devices.iter().filter(|d| d["ready"] == true).count() > 1 {
            queue(db, p, "state", &json!({"id":mid}), "")?;
        }
    }
    Ok(())
}
fn active(p: &Value) -> Result<String> {
    Ok(format!("active/{}/{}", field(p, "edge")?, pin(p)))
}
fn save_session(db: &Connection, p: &Value, session: &Session) -> Result<()> {
    let id = session.session_id();
    put(db, &active(p)?, &id)?;
    put(
        db,
        &format!("session/{}/{id}", active(p)?),
        &session.pickle(),
    )
}
pub struct Vault {
    pub db: Connection,
    pub viewer: String,
    pub curve: String,
}
impl Vault {
    pub fn open(path: &Path, viewer: &str) -> Result<Self> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(std::time::Duration::from_secs(2))?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let db = &tx;
        let schema: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        ensure!(
            matches!(schema, 0 | 1),
            "私聊设备数据版本较新，请升级播放器"
        );
        let initialized: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='vault')",
            [],
            |r| r.get(0),
        )?;
        ensure!(initialized || schema == 0, "私聊设备资料缺失");
        if !initialized {
            let other: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table')",
                [],
                |r| r.get(0),
            )?;
            ensure!(!other, "无法识别私聊设备库");
        }
        db.execute_batch(
            "PRAGMA secure_delete=ON; PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS vault(k TEXT PRIMARY KEY,data BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS lines(
          seq INTEGER PRIMARY KEY,peer TEXT NOT NULL,mid TEXT NOT NULL,mine INTEGER NOT NULL,
          stamp INTEGER NOT NULL,unread INTEGER NOT NULL,state TEXT NOT NULL,
          content BLOB NOT NULL,packet BLOB,UNIQUE(peer,mine,mid));
        CREATE INDEX IF NOT EXISTS timeline ON lines(peer,seq);
        CREATE INDEX IF NOT EXISTS pending ON lines(state,seq);",
        )?;
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('lines') WHERE name='event')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            db.execute_batch(
                "ALTER TABLE lines ADD COLUMN event TEXT NOT NULL DEFAULT 'message';",
            )?;
        }
        if let Some(owner) = get::<String>(db, "viewer")? {
            ensure!(owner == viewer, "私聊设备与当前账号不匹配");
        } else {
            ensure!(schema == 0, "私聊设备缺少账号标记");
            put(db, "viewer", &viewer)?;
        }
        let a = if let Some(p) = get(db, "account")? {
            Account::from_pickle(p)
        } else {
            ensure!(!initialized, "私聊设备身份缺失，已保留原始记录");
            let a = Account::new();
            put(db, "account", &a.pickle())?;
            a
        };
        if schema == 0 {
            let status: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
            ensure!(status == "ok", "私聊设备库校验失败");
            db.execute_batch("PRAGMA user_version=1")?;
        }
        tx.commit()?;
        Ok(Self {
            db: connection,
            viewer: viewer.to_owned(),
            curve: a.curve25519_key().to_base64(),
        })
    }
    pub fn register(&mut self, sid: &str, join: bool, refill: bool) -> Result<Value> {
        let tx = self.db.transaction()?;
        let mut a = account(&tx)?;
        let mut req = json!({"op":"register","sign":a.ed25519_key().to_base64(),"join":join,
        "proof":a.sign(format!("SyncStage/chat/v1/{}/{sid}/{}",self.viewer,self.curve)).to_base64()});
        let mut batch = get::<String>(&tx, "batch")?;
        if batch.is_none() && (refill || get::<bool>(&tx, "published")?.is_none()) {
            a.generate_one_time_keys(50);
            let id = random();
            put(&tx, "account", &a.pickle())?;
            put(&tx, "batch", &id)?;
            batch = Some(id);
        }
        if let Some(id) = batch {
            let keys: Vec<_> = a
                .one_time_keys()
                .values()
                .map(|k| {
                    let otk = k.to_base64();
                    let sig = a
                        .sign(format!("SyncStage/key/v1/{}/{otk}", self.curve))
                        .to_base64();
                    json!({"otk":otk,"sig":sig})
                })
                .collect();
            req["batch"] = json!(id);
            req["keys"] = json!(keys);
        }
        tx.commit()?;
        Ok(req)
    }
    pub fn published(&mut self) -> Result<()> {
        let tx = self.db.transaction()?;
        if get::<String>(&tx, "batch")?.is_some() {
            let mut a = account(&tx)?;
            a.mark_keys_as_published();
            put(&tx, "account", &a.pickle())?;
            put(&tx, "published", &true)?;
            tx.execute("DELETE FROM vault WHERE k='batch'", [])?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn directory(&mut self, snapshot: &Value) -> Result<()> {
        let tx = self.db.transaction()?;
        let own = snapshot["devices"]
            .as_array()
            .context("missing device directory")?;
        let local = account(&tx)?.ed25519_key().to_base64();
        ensure!(
            own.iter()
                .any(|d| d["curve"] == self.curve && d["sign"] == local)
                && own.len() <= 4,
            "invalid local identity"
        );
        for item in own {
            Ed25519PublicKey::from_base64(field(item, "sign")?)?;
            Curve25519PublicKey::from_base64(field(item, "curve")?)?;
        }
        // A directory response alone must never authorize a self-copy destination.
        if own.len() == 1 {
            put(&tx, "own-pins", &identities(own))?;
        }
        let mut contacts = std::collections::BTreeMap::<String, Vec<Value>>::new();
        for item in snapshot["peers"].as_array().context("directory")? {
            Ed25519PublicKey::from_base64(field(item, "sign")?)?;
            Curve25519PublicKey::from_base64(field(item, "curve")?)?;
            contacts
                .entry(field(item, "handle")?.to_owned())
                .or_default()
                .push(item.clone());
        }
        let mut peers = Vec::new();
        for (name, devices) in contacts {
            let k = format!("pin/{name}");
            let keys = identities(&devices);
            if get::<String>(&tx, &k)?.is_none() {
                put(&tx, &k, &keys)?;
            }
            peers.push(
                json!({"handle":name,"identity":keys,"edge":devices[0]["edge"],"devices":devices}),
            );
        }
        // Never flush receipts queued before a privacy change.
        let policy = &snapshot["settings"];
        if policy["hidden"] == true || policy["accept"] != true || policy["receipt"] != "read" {
            let keep_delivered = policy["hidden"] != true
                && policy["accept"] == true
                && policy["receipt"] == "delivered";
            tx.execute("DELETE FROM lines WHERE state='pending' AND (event='read' OR (event='delivered' AND ?=0))",[keep_delivered])?;
        }
        put(&tx, "peers", &peers)?;
        for name in ["devices", "settings", "pending"] {
            put(&tx, name, &snapshot[name])?;
        }
        tx.commit()?;
        self.prune()
    }
    pub fn own_verified(&self) -> Result<bool> {
        let devices: Vec<Value> = get(&self.db, "devices")?.context("missing directory")?;
        Ok(get::<String>(&self.db, "own-pins")? == Some(identities(&devices)))
    }
    pub fn confirm_devices(&self, expected: &str) -> Result<()> {
        let devices: Vec<Value> = get(&self.db, "devices")?.context("missing directory")?;
        let pins = identities(&devices);
        ensure!(
            format!("{:X}", Sha256::digest(pins.as_bytes())) == expected,
            "device list changed"
        );
        put(&self.db, "own-pins", &pins)
    }
    pub fn trust(&self, handle: &str, expected: &str) -> Result<()> {
        let p = peer(&self.db, handle)?;
        ensure!(identity(&p) == expected, "device changed");
        put(&self.db, &format!("pin/{handle}"), &identity(&p))
    }
    pub fn local(&self, options: &Value) -> Result<()> {
        let days = options["days"].as_i64().context("missing retention")?;
        ensure!(
            [0, 7, 30, 90].contains(&days)
                && options["quiet"].is_boolean()
                && options["cinema"].is_boolean(),
            "invalid preferences"
        );
        put(
            &self.db,
            "local",
            &json!({"days":days,"quiet":options["quiet"],"cinema":options["cinema"]}),
        )?;
        self.prune()
    }
    pub fn mute(&self, handle: &str, muted: bool) -> Result<()> {
        peer(&self.db, handle)?;
        put(&self.db, &format!("mute/{handle}"), &muted)
    }
    fn prune(&self) -> Result<()> {
        let days = pref(&self.db)?["days"].as_i64().unwrap_or_default();
        if days > 0 {
            self.db.execute(
                "DELETE FROM lines WHERE stamp<? AND state!='pending'",
                [now() - days * 86400000],
            )?;
        }
        self.db.execute(
            "DELETE FROM lines WHERE event!='message' AND state!='pending' AND stamp<?",
            [now() - WEEK],
        )?;
        Ok(())
    }
    pub fn enqueue(&self, handle: &str, text: &str, reply: &Value) -> Result<()> {
        let p = peer(&self.db, handle)?;
        ensure!(
            trusted(&self.db, &p)?
                && settings(&self.db)?["accept"] == true
                && !text.trim().is_empty()
                && text.len() <= 3072,
            "unavailable"
        );
        let mut target = Value::Null;
        if !reply.is_null() {
            let id = field(reply, "id")?;
            let mine = reply["mine"].as_bool().context("missing author")?;
            let bytes:Vec<u8>=self.db.query_row("SELECT content FROM lines WHERE peer=? AND mine=? AND mid=? AND event='message' AND state NOT IN ('failed','pending','recalled')",
                params![handle,mine,id],|r|r.get(0))?;
            ensure!(
                unwrap::<Value>(&bytes)?["edge"] == p["edge"],
                "expired reference"
            );
            target = json!({"id":id,"author":if mine{&self.viewer}else{handle}});
        }
        queue(&self.db, &p, "message", &target, text)
    }
    pub fn recall(&self, handle: &str, mid: &str) -> Result<()> {
        let p = peer(&self.db, handle)?;
        ensure!(trusted(&self.db, &p)? && valid_id(mid), "unverified");
        let data: Vec<u8> = self.db.query_row(
            "SELECT content FROM lines WHERE peer=? AND mid=? AND mine=1 AND event='message'
            AND state IN ('sent','delivered','read') AND stamp>?",
            params![handle, mid, now() - 86400000],
            |r| r.get(0),
        )?;
        ensure!(
            unwrap::<Value>(&data)?["edge"] == p["edge"],
            "previous friendship"
        );
        queue(&self.db, &p, "recall", &json!({"id":mid}), "")
    }
    pub fn read(&mut self, handle: &str) -> Result<()> {
        let tx = self.db.transaction()?;
        let p = peer(&tx, handle)?;
        ensure!(trusted(&tx, &p)?, "unverified");
        let latest: Option<String> = tx
            .query_row(
                "SELECT mid FROM lines WHERE peer=? AND unread=1 ORDER BY seq DESC LIMIT 1",
                [handle],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = latest {
            tx.execute(
                "UPDATE lines SET unread=0 WHERE peer=? AND unread=1",
                [handle],
            )?;
            receipt(&tx, &p, "read", &id)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn pending(&self) -> Result<Vec<(i64, String)>> {
        self.db.execute(
            "UPDATE lines SET state='failed',packet=NULL WHERE state='pending' AND stamp<=?",
            [now() - WEEK],
        )?;
        let mut q = self
            .db
            .prepare("SELECT seq,peer FROM lines WHERE state='pending' ORDER BY seq LIMIT 24")?;
        Ok(q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn status(&mut self, seq: i64, state: &str) -> Result<()> {
        let tx = self.db.transaction()?;
        let (peer, event, data): (String, String, Vec<u8>) = tx.query_row(
            "SELECT peer,event,content FROM lines WHERE seq=?",
            [seq],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if event == "recall" && state == "sent" {
            let value: Value = unwrap(&data)?;
            redact(&tx, &peer, field(&value["ref"], "id")?, true)?;
        }
        tx.execute(
            "UPDATE lines SET state=?,packet=NULL WHERE seq=?",
            params![state, seq],
        )?;
        tx.commit()?;
        Ok(())
    }
    // Encrypt separately to every current device. Persist all ratchets and
    // the retryable bundle in the same transaction before the first send.
    pub fn prepare(&mut self, seq: i64, handle: &str, claims: &Value) -> Result<Value> {
        let tx = self.db.transaction()?;
        let p = peer(&tx, handle)?;
        ensure!(trusted(&tx, &p)?, "device changed");
        let (mid,content,packet,event):(String,Vec<u8>,Option<Vec<u8>>,String)=tx.query_row(
          "SELECT mid,content,packet,event FROM lines WHERE seq=? AND peer=? AND state='pending'",params![seq,handle],
          |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
        let content: Value = unwrap(&content)?;
        ensure!(
            content["edge"] == p["edge"] && content["identity"] == identity(&p),
            "stale relationship"
        );
        let mine: Vec<Value> = get(&tx, "devices")?.context("no local devices")?;
        ensure!(
            content["own"] == identities(&mine) || (content["own"].is_null() && mine.len() == 1),
            "device list changed"
        );
        if let Some(bytes) = packet {
            return unwrap(&bytes);
        }
        let mut devices = if event == "state" {
            Vec::new()
        } else {
            p["devices"].as_array().context("peers")?.clone()
        };
        devices.extend(
            mine.into_iter()
                .filter(|d| d["ready"] == true && d["curve"] != self.curve),
        );
        let mut packets = Vec::new();
        for mut d in devices {
            d["edge"] = p["edge"].clone();
            let curve = field(&d, "curve")?;
            let mut session = if let Some(id) = get::<String>(&tx, &active(&d)?)? {
                Session::from_pickle(
                    get(&tx, &format!("session/{}/{id}", active(&d)?))?
                        .context("missing session")?,
                )
            } else if let Some(k) = claims.get(curve) {
                let otk = field(k, "otk")?;
                Ed25519PublicKey::from_base64(field(&d, "sign")?)?.verify(
                    format!("SyncStage/key/v1/{curve}/{otk}").as_bytes(),
                    &Ed25519Signature::from_base64(field(k, "sig")?)?,
                )?;
                account(&tx)?.create_outbound_session(
                    SessionConfig::version_1(),
                    Curve25519PublicKey::from_base64(curve)?,
                    Curve25519PublicKey::from_base64(otk)?,
                )?
            } else {
                return Ok(
                    json!({"op":"claim","handle":handle,"edge":p["edge"],"target":curve,"action":event}),
                );
            };
            let msg=session.encrypt(serde_json::to_vec(&json!({"v":2,"from":self.viewer,"to":handle,
                "mid":mid,"edge":p["edge"],"target":curve,"source":self.curve,"text":content["text"],
                "event":event,"ref":content["ref"]}))?)?;
            let encoded = serde_json::to_value(msg)?;
            packets.push(json!({"target":curve,"session":session.session_id(),"kind":encoded["type"],"body":encoded["body"]}));
            save_session(&tx, &d, &session)?;
        }
        let req = json!({"op":"send","handle":handle,"edge":p["edge"],"mid":mid,"action":event,
            "packets":packets,"undo":if event=="recall"{content["ref"]["id"].clone()}else{Value::Null}});
        tx.execute(
            "UPDATE lines SET packet=? WHERE seq=?",
            params![wrap(&req)?, seq],
        )?;
        tx.commit()?;
        Ok(req)
    }
    // Only a newly committed incoming message can be a notification candidate.
    pub fn receive(&mut self, m: &Value) -> Result<bool> {
        let tx = self.db.transaction()?;
        let handle = field(m, "handle")?;
        let p = peer(&tx, handle)?;
        ensure!(
            trusted(&tx, &p)? && m["edge"] == p["edge"],
            "unverified device"
        );
        let mid = field(m, "mid")?;
        let mine = m["mine"] == true;
        let source = field(m, "source")?;
        let devices: Vec<Value> = if mine {
            get(&tx, "devices")?.unwrap_or_default()
        } else {
            p["devices"].as_array().context("devices")?.clone()
        };
        let mut sender = devices
            .into_iter()
            .find(|d| d["curve"] == source)
            .context("unknown sender")?;
        sender["edge"] = p["edge"].clone();
        ensure!(valid_id(mid) && source != self.curve, "invalid id");
        if tx
            .query_row(
                "SELECT 1 FROM lines WHERE peer=? AND mid=? AND mine=?",
                params![handle, mid, mine],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Ok(false);
        }
        let msg: OlmMessage = serde_json::from_value(json!({"type":m["kind"],"body":m["body"]}))?;
        let id = field(m, "session")?;
        let (session, bytes) =
            if let Some(data) = get(&tx, &format!("session/{}/{id}", active(&sender)?))? {
                let mut s = Session::from_pickle(data);
                ensure!(s.session_id() == id, "wrong session");
                let bytes = s.decrypt(&msg)?;
                (s, bytes)
            } else {
                let OlmMessage::PreKey(pre) = msg else {
                    anyhow::bail!("missing session")
                };
                let mut a = account(&tx)?;
                let r = a.create_inbound_session(
                    SessionConfig::version_1(),
                    Curve25519PublicKey::from_base64(source)?,
                    &pre,
                )?;
                put(&tx, "account", &a.pickle())?;
                (r.session, r.plaintext)
            };
        let content: Value = serde_json::from_slice(&bytes)?;
        let event = m["action"].as_str().unwrap_or("message");
        ensure!(
            session.session_id() == id
                && content["mid"] == mid
                && content["edge"] == p["edge"]
                && content["from"] == if mine { self.viewer.as_str() } else { handle }
                && content["to"] == if mine { handle } else { self.viewer.as_str() }
                && field(&content, "text")?.len() <= 3072,
            "invalid message"
        );
        ensure!(
            (content["v"] == 2
                && content["event"] == event
                && content["target"] == self.curve
                && content["source"] == source)
                || (content["v"] == 1 && event == "message" && !mine),
            "invalid routing"
        );
        save_session(&tx, &sender, &session)?;
        let mut state = if mine { "sent" } else { "received" };
        if event != "message" {
            let original = field(&content["ref"], "id")?;
            ensure!(valid_id(original) && original != mid, "invalid reference");
            match event {
                "recall" => {
                    ensure!(m["undo"] == original, "wrong recall target");
                    redact(&tx, handle, original, mine)?;
                }
                "state" | "read" | "delivered" => {
                    ensure!(mine || event != "state", "unexpected device event");
                    if !mine {
                        tx.execute("UPDATE lines SET state=? WHERE peer=? AND mine=1 AND event='message' AND state IN ('sent','delivered')
                      AND seq<=(SELECT seq FROM lines WHERE peer=? AND mid=? AND mine=1 AND event='message')",
                      params![event,handle,handle,original])?;
                    } else if event == "read" || event == "state" {
                        tx.execute("UPDATE lines SET unread=0 WHERE peer=? AND mine=0 AND seq<=(SELECT seq FROM lines WHERE peer=? AND mid=? AND mine=0)",
                        params![handle,handle,original])?;
                    }
                }
                _ => anyhow::bail!("unknown control"),
            }
            state = "control";
        } else if !mine {
            receipt(&tx, &p, "delivered", mid)?;
        }
        tx.execute("INSERT INTO lines(peer,mid,mine,stamp,unread,state,content,event) VALUES(?,?,?,?,?,?,?,?)",
           params![handle,mid,mine,m["created"].as_i64().unwrap_or_else(now),!mine&&event=="message",state,wrap(&content)?,event])?;
        tx.commit()?;
        Ok(!mine && event == "message")
    }

    // Recheck the exact row after the entire batch, including sibling reads
    // and recalls. Never use total unread counts or the 24-hour recall flag.
    pub fn may_notify(&self, peer: &str, mid: &str, reading: &str, view: &Value) -> Result<bool> {
        if peer == reading
            || view["unverified"] != false
            || view["local"]["quiet"] != false
            || view["local"]["cinema"] != false
            || !view["cards"].as_array().is_some_and(|cards| {
                cards.iter().any(|card| {
                    card["handle"] == peer && card["muted"] == false && card["changed"] == false
                })
            })
        {
            return Ok(false);
        }
        let at = now();
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM lines WHERE peer=? AND mid=? AND mine=0 AND unread=1 AND state='received' AND event='message' AND stamp BETWEEN ? AND ?)",
            params![peer, mid, at - 15000, at + 2000], |row| row.get(0),
        )?)
    }

    pub fn view(&self, handle: &str, offset: i64) -> Result<Value> {
        let peers: Vec<Value> = get(&self.db, "peers")?.unwrap_or_default();
        let mut cards = Vec::new();
        let local = pref(&self.db)?;
        let devices: Vec<Value> = get(&self.db, "devices")?.unwrap_or_default();
        let pending: Vec<Value> = get(&self.db, "pending")?.unwrap_or_default();
        let me = format!("{}:{}", self.viewer, identities(&devices));
        for p in &peers {
            let name = field(p, "handle")?;
            let (unread, last): (i64, Option<i64>) = self.db.query_row(
                "SELECT coalesce(sum(unread),0),max(stamp) FROM lines WHERE peer=? AND event='message'",
                [name],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let identity = identity(p);
            let mut pair = [me.clone(), format!("{name}:{identity}")];
            pair.sort();
            let digest = format!("{:X}", Sha256::digest(pair.join("|").as_bytes()));
            let safety = digest
                .as_bytes()
                .chunks(8)
                .map(|c| String::from_utf8_lossy(c))
                .collect::<Vec<_>>()
                .join(" ");
            cards.push(
                json!({"handle":name,"last":last,"unread":unread,"identity":identity,
          "changed":!trusted(&self.db,p)?,"safety":safety,"muted":get::<bool>(&self.db,&format!("mute/{name}"))?.unwrap_or_default()}),
            );
        }
        let mut rows = Vec::new();
        let mut older = false;
        if self.own_verified()? && peers.iter().any(|p| p["handle"] == handle) {
            let mut q=self.db.prepare("SELECT mid,mine,stamp,state,content FROM lines WHERE peer=? AND event='message' ORDER BY seq DESC LIMIT 61 OFFSET ?")?;
            let mut cursor = q.query(params![handle, offset.max(0)])?;
            while let Some(row) = cursor.next()? {
                if rows.len() == 60 {
                    older = true;
                    break;
                }
                let content: Value = unwrap(&row.get::<_, Vec<u8>>(4)?)?;
                let mut quote = Value::Null;
                let r = &content["ref"];
                if let (Some(id), Some(author)) = (r["id"].as_str(), r["author"].as_str()) {
                    let mine = author == self.viewer;
                    if mine || author == handle {
                        let original:Option<Vec<u8>>=self.db.query_row("SELECT content FROM lines WHERE peer=? AND mid=? AND mine=? AND event='message' AND state!='recalled'",
                            params![handle,id,mine],|r|r.get(0)).optional()?;
                        let mut preview = None;
                        if let Some(data) = original {
                            let line: Value = unwrap(&data)?;
                            if line["edge"] == content["edge"] {
                                preview = Some(
                                    field(&line, "text")?.chars().take(80).collect::<String>(),
                                );
                            }
                        }
                        quote = json!({"mine":mine,"text":preview});
                    }
                }
                let stamp = row.get::<_, i64>(2)?;
                rows.push(json!({"id":row.get::<_,String>(0)?,"mine":row.get::<_,bool>(1)?,
                    "at":stamp,"recent":stamp>now()-86400000,"state":row.get::<_,String>(3)?,"text":content["text"],"quote":quote}));
            }
            rows.reverse();
        }
        Ok(
            json!({"cards":cards,"lines":rows,"older":older,"devices":devices,"pending":pending,"local":local,"settings":settings(&self.db)?,
            "deviceCode":format!("{:X}",Sha256::digest(identities(&devices).as_bytes())),"unverified":!self.own_verified()?}),
        )
    }
}

#[test]
fn legacy_upgrade_preserves_device_and_refuses_wrong_owner_or_future_schema() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("vault.sqlite");
    let initial = Vault::open(&path, "alice")?;
    let curve = initial.curve.clone();
    initial.db.execute_batch("DELETE FROM vault WHERE k='viewer'; ALTER TABLE lines DROP COLUMN event; PRAGMA user_version=0")?;
    drop(initial);
    let upgraded = Vault::open(&path, "alice")?;
    assert_eq!(curve, upgraded.curve);
    drop(upgraded);
    assert!(Vault::open(&path, "bob").is_err());
    let same = Vault::open(&path, "alice")?;
    same.db.execute_batch("PRAGMA user_version=2")?;
    drop(same);
    assert!(Vault::open(&path, "alice").is_err());
    let db = Connection::open(path)?;
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
        2
    );
    Ok(())
}
