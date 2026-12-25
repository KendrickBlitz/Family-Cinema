import {supportedSchema} from './accountUpgrade.js';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const digest = (s:string) => createHash('sha256').update(s).digest('hex');
const day = 86_400_000;

// The administrator runs the CLI inside the coordinator container. There is
// deliberately no public endpoint to create invitations or enumerate members.
export class DeviceAccess {
  private db: DatabaseSync;

  constructor(path: string, pilot=false) {
    this.db = new DatabaseSync(path);
    try{
      const schema=supportedSchema(this.db);
      const tables=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      if(tables.some(t=>t.name==='grants')){
        this.db.prepare('SELECT id,device,activated,revoked FROM grants LIMIT 0').get();
      }else if(schema!==0||tables.some(t=>t.name!=='account_pilot')){
        throw Error('未识别的授权库，已停止写入');
      }
    }catch(error){this.db.close();throw error}
    const marked=!!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_pilot'").get();
    if(marked!==pilot){
      this.db.close();
      throw Error('Account pilot and ordinary databases must be kept separate');
    }
    this.db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS grants (
        id TEXT PRIMARY KEY, label TEXT NOT NULL, invite TEXT UNIQUE,
        created INTEGER NOT NULL, redeemBy INTEGER NOT NULL,
        device TEXT UNIQUE, activated INTEGER, expires INTEGER, revoked INTEGER
      ) STRICT;`);
  }
  hasAccountPolicy() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_policy'").get();
  }
  canEnrollPilotDevice() {
    return !this.hasAccountPolicy() && !!this.db.prepare('SELECT 1 FROM account_pilot WHERE ready=0').get();
  }
  close() { this.db.close(); }

  issue(label: string, days = 0, now = Date.now()) {
    if (!label.trim() || label.length > 40 || /[\x00-\x1f\x7f]/.test(label) ||
        !Number.isInteger(days) || days < 0 || days > 3650) throw Error('Invalid label or expiry');
    const id = randomBytes(8).toString('hex');
    const code = 'SS-' + randomBytes(16).toString('base64url');
    const redeemBy = now + day;
    this.db.prepare('INSERT INTO grants (id,label,invite,created,redeemBy,expires) VALUES (?,?,?,?,?,?)')
      .run(id,label.trim(),digest(code),now,redeemBy,days ? now + days*day : null);
    return {id,code,redeemBy};
  }

  list(now = Date.now()) {
    return this.db.prepare(`SELECT id,label,created,redeemBy,activated,expires,revoked,
      CASE WHEN revoked IS NOT NULL THEN 'revoked'
           WHEN expires<=? OR (activated IS NULL AND redeemBy<=?) THEN 'expired'
           WHEN activated IS NULL THEN 'pending' ELSE 'active' END AS status
      FROM grants ORDER BY created DESC`).all(now,now);
  }

  revoke(id:string) {
    return this.db.prepare('UPDATE grants SET revoked=?, invite=NULL WHERE id=? AND revoked IS NULL')
      .run(Date.now(),id).changes === 1;
  }

  allow(token:unknown, invitation:unknown, now = Date.now()):boolean {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
    const device = digest(token);
    const existing = this.db.prepare('SELECT revoked,expires FROM grants WHERE device=?').get(device);
    if (existing) return existing.revoked === null && (existing.expires === null || Number(existing.expires)>now);
    if (typeof invitation !== 'string' || !/^SS-[A-Za-z0-9_-]{22}$/.test(invitation)) return false;
    // Consume and bind in one SQLite update. A retry with the original device
    // succeeds even when the reply was lost. A second device cannot claim it.
    return this.db.prepare(`UPDATE grants SET device=?, activated=?, invite=NULL
      WHERE invite=? AND device IS NULL AND revoked IS NULL AND redeemBy>?
      AND (expires IS NULL OR expires>?)`).run(device,now,digest(invitation),now,now).changes === 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.env.LAB_DEVICE_DB;
  if (!file) throw Error('LAB_DEVICE_DB is required');
  const db = new DeviceAccess(file);
  try {
    const [op,arg,days] = process.argv.slice(2);
    if (op === 'issue') console.log(JSON.stringify(db.issue(Buffer.from(arg,'base64url').toString('utf8'), Number(days || 0))));
    else if (op === 'list') console.log(JSON.stringify(db.list()));
    else if (op === 'revoke' && /^[0-9a-f]{16}$/.test(arg)) console.log(JSON.stringify({revoked:db.revoke(arg)}));
    else throw Error('Expected issue <base64url-label> [days], list or revoke <id>');
  } finally { db.close(); }
}
