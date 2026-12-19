import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, createHash, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

export const slots = ['dot1', 'dot2']
export const secret = () => randomBytes(32).toString('base64url')
export const digest = value => createHash('sha256').update(value).digest('base64url')
export const day = 86400000
export class Problem extends Error {
  constructor(statusCode, message) { super(message); this.statusCode = statusCode }
}
export function check(ok, status, message) {
  if (!ok) throw new Problem(status, message)
}

const schema = `
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, profile TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL,
  password TEXT, api TEXT UNIQUE, seen INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS topics (id INTEGER PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, topic INTEGER NOT NULL REFERENCES topics, author TEXT NOT NULL REFERENCES users,
  text TEXT NOT NULL, sent INTEGER NOT NULL, reply_to INTEGER REFERENCES messages, request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL, UNIQUE(author,request_id)
);
CREATE INDEX IF NOT EXISTS timeline ON messages(topic,id);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users, name TEXT NOT NULL, mime TEXT NOT NULL,
  size INTEGER NOT NULL, created INTEGER NOT NULL, message INTEGER REFERENCES messages
);
CREATE INDEX IF NOT EXISTS attached ON files(message);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, topic INTEGER NOT NULL REFERENCES topics, root INTEGER NOT NULL REFERENCES messages,
  last INTEGER NOT NULL REFERENCES messages, plan TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL, expires INTEGER NOT NULL, reason TEXT
);
CREATE INDEX IF NOT EXISTS queue ON runs(state,topic);
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY, redirect TEXT NOT NULL, method TEXT NOT NULL, secret_hash TEXT, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS codes (
  hash TEXT PRIMARY KEY, slot TEXT REFERENCES users, client TEXT REFERENCES clients,
  challenge TEXT NOT NULL, scope TEXT NOT NULL, resource TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY, kind TEXT NOT NULL, family TEXT NOT NULL, slot TEXT REFERENCES users,
  client TEXT REFERENCES clients, scope TEXT NOT NULL, resource TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS family_id ON tokens(family);
`

function derive(pass, salt) {
  return scryptSync(pass, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
}

export function openStore(dir, reset = false) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const files = join(realpathSync(dir), 'files')
  mkdirSync(files, { recursive: true, mode: 0o700 })
  check(realpathSync(files) === files, 500, '附件資料夾不可為連結')
  const db = new DatabaseSync(join(dir, 'chat.sqlite'))
  db.exec(schema)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  // Transactions contain synchronous SQLite statements only, never a network await.
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const out = fn(); db.exec('COMMIT'); return out }
    catch (err) { db.exec('ROLLBACK'); throw err }
  }
  let password
  atomic(() => {
    for (const id of ['owner', ...slots]) {
      run('INSERT OR IGNORE INTO users(id,profile,enabled) VALUES(?,?,?)', id, randomUUID(), Number(id !== 'dot2'))
    }
    run("INSERT OR IGNORE INTO topics VALUES(1,'交流大廳')")
    if (!one("SELECT password FROM users WHERE id='owner'").password || reset) {
      if (reset) run("UPDATE runs SET state='stopped',reason='已重設授權' WHERE state='pending'")
      password = secret().slice(0, 22)
      const salt = secret()
      run("UPDATE users SET password=? WHERE id='owner'", salt + '.' + derive(password, salt).toString('hex'))
      db.exec('DELETE FROM sessions; DELETE FROM codes; DELETE FROM tokens; UPDATE users SET api=NULL,seen=NULL;')
    }
  })
  function verify(pass) {
    const [salt, key] = one("SELECT password FROM users WHERE id='owner'").password.split('.')
    return timingSafeEqual(derive(pass, salt), Buffer.from(key, 'hex'))
  }
  function active(slot) {
    return slots.includes(slot) && !!one('SELECT enabled FROM users WHERE id=?', slot)?.enabled
  }
  function revoke(slot) {
    run('DELETE FROM codes WHERE slot=?', slot)
    run('DELETE FROM tokens WHERE slot=?', slot)
    run('UPDATE users SET api=NULL,seen=NULL WHERE id=?', slot)
    run("UPDATE runs SET state='stopped',reason='席位已撤銷' WHERE state='pending' AND instr(plan,?)>0", slot)
  }
  function issue(slot) {
    check(active(slot), 400, '請先啟用這個席位')
    const token = 'tus_' + secret()
    run('UPDATE users SET api=? WHERE id=?', digest(token), slot)
    return token
  }
  function cleanup() {
    for (const table of ['sessions','codes','tokens']) run(`DELETE FROM ${table} WHERE expires<=?`, Date.now())
    run(`DELETE FROM clients WHERE created<? AND id NOT IN (SELECT client FROM tokens UNION SELECT client FROM codes)`,
      Date.now() - 90 * day)
  }
  return { files, run, one, all, atomic, password, verify, active, issue, revoke, cleanup, close: () => db.close() }
}
