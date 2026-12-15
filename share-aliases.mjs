import {randomBytes} from 'node:crypto';
import {openSync, closeSync, lstatSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const validId = /^[a-f0-9]{32}$/;
const validCode = /^[A-Za-z0-9_-]{8}$/;

export function openShareAliases(directory) {
  const path = join(directory,'share-aliases.sqlite3');
  const owner=process.geteuid();
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || dir.uid!==owner || (dir.mode&0o077))
    throw new Error('Share aliases require a private state directory');
  try { closeSync(openSync(path,'wx',0o600)); }
  catch (e) { if (e.code!=='EEXIST') throw e; }
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink!==1 || info.uid!==owner || (info.mode&0o077))
    throw new Error('Invalid share alias store');
  const db=new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=1500; CREATE TABLE IF NOT EXISTS share_alias (code TEXT PRIMARY KEY NOT NULL, resource_id TEXT NOT NULL UNIQUE) STRICT;');
    const byCode=db.prepare('SELECT resource_id FROM share_alias WHERE code=?');
    const byId=db.prepare('SELECT code FROM share_alias WHERE resource_id=?');
    const insert=db.prepare('INSERT OR IGNORE INTO share_alias(code,resource_id) VALUES (?,?)');
    return {
      forId(id){
        if (typeof id!=='string' || !validId.test(id)) throw new TypeError('Invalid resource ID');
        for(let i=0;i<12;i++){
          const existing=byId.get(id)?.code;
          if (existing) return existing;
          const code=randomBytes(6).toString('base64url');
          if (insert.run(code,id).changes===1) return code;
        }
        throw new Error('Unable to allocate a share alias');
      },
      idFor(code){
        return typeof code==='string' && validCode.test(code) ? byCode.get(code)?.resource_id ?? null : null;
      },
      close(){db.close();},
    };
  } catch(e){db.close();throw e;}
}
