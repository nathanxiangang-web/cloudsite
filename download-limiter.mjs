import {lstatSync, openSync, closeSync} from 'node:fs';
import {isIP} from 'node:net';
import {join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export const DOWNLOAD_LIMIT = 3;
export const DOWNLOAD_WINDOW_MS = 60_000;
const DB_NAME = 'download-rate.sqlite3';

/** Canonicalizes an already trusted address; this does not trust HTTP headers. */
export function normalizeDownloadClientIp(value) {
  if (typeof value !== 'string' || value.length > 45 || value.includes('%')) {
    throw new TypeError('Verified client IP required');
  }
  const version = isIP(value);
  if (version === 4) return value;
  if (version !== 6) throw new TypeError('Verified client IP required');
  // WHATWG URL gives a stable compressed representation of validated IPv6.
  const ip = new URL('http://[' + value + ']/').hostname.slice(1,-1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (!mapped) return ip;
  const high = Number.parseInt(mapped[1],16);
  const low = Number.parseInt(mapped[2],16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join('.');
}

function privateStateDb(stateDir) {
  if (typeof stateDir !== 'string' || !stateDir || typeof process.geteuid !== 'function') {
    throw new Error('Download limiter requires a private POSIX state directory');
  }
  const dir = resolve(stateDir);
  const uid = process.geteuid();
  const isPrivate = stat => stat.uid === uid && (stat.mode & 0o077) === 0;
  const ds = lstatSync(dir);
  if (!ds.isDirectory() || !isPrivate(ds)) {
    throw new Error('Download limiter state directory must be private and owned by the application');
  }
  const filename = join(dir, DB_NAME);
  try {
    const fd = openSync(filename,'wx',0o600);
    closeSync(fd);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
  const fs = lstatSync(filename);
  if (!fs.isFile() || fs.nlink !== 1 || !isPrivate(fs)) {
    throw new Error('Download limiter database must be a private regular file');
  }
  return new DatabaseSync(filename);
}

/**
 * Opens the persistent quota database once per process. Throws on invalid input
 * or SQLite failure; callers must not issue a download if accounting fails.
 */
export function openDownloadLimiter(stateDir, {clock=Date.now} = {}) {
  if (typeof clock !== 'function') throw new TypeError('Invalid limiter clock');
  const db = privateStateDb(stateDir);
  function nowMs() {
    const ms = clock();
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > Number.MAX_SAFE_INTEGER-DOWNLOAD_WINDOW_MS) {
      throw new RangeError('Invalid limiter timestamp');
    }
    return ms;
  }
  try {
    db.exec(`PRAGMA busy_timeout=1500;
      PRAGMA journal_mode=DELETE;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS download_rate_events (
        client_ip TEXT NOT NULL,
        at_ms INTEGER NOT NULL CHECK(at_ms >= 0)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS download_rate_by_ip ON download_rate_events(client_ip,at_ms);
      CREATE INDEX IF NOT EXISTS download_rate_by_time ON download_rate_events(at_ms);`);
    const remove = db.prepare('DELETE FROM download_rate_events WHERE at_ms <= ?');
    const tally = db.prepare('SELECT COUNT(*) AS hits, MIN(at_ms) AS oldest FROM download_rate_events WHERE client_ip = ?');
    const insert = db.prepare('INSERT INTO download_rate_events(client_ip,at_ms) VALUES (?,?)');
    return {
      /**
       * Reserves one request from the common 3-attempt quota if allowed.
       * A denied request inserts no event and does not extend the window.
       */
      take(verifiedClientIp) {
        const ip = normalizeDownloadClientIp(verifiedClientIp);
        db.exec('BEGIN IMMEDIATE');
        try {
          // Sample time after acquiring the cross-process write lock.
          const now = nowMs();
          remove.run(now-DOWNLOAD_WINDOW_MS);
          const {hits,oldest} = tally.get(ip);
          const allowed = hits < DOWNLOAD_LIMIT;
          if (allowed) insert.run(ip,now);
          const retryAfterSeconds = allowed ? null :
            Math.max(1,Math.ceil((oldest+DOWNLOAD_WINDOW_MS-now)/1000));
          db.exec('COMMIT');
          return {allowed, remaining:allowed ? DOWNLOAD_LIMIT-hits-1 : 0, retryAfterSeconds};
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch {}
          throw error;
        }
      },
      /** Optional periodic cleanup; successful take() also clears expired events. */
      pruneExpired() {
        return Number(remove.run(nowMs()-DOWNLOAD_WINDOW_MS).changes);
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

