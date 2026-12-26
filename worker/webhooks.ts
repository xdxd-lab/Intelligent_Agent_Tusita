import {sleep, type Msg} from './core.ts'
import {InputError, record} from './input.ts'
import {mentionsDot} from '../lib/mentions.ts'

export const eventName = 'dot.mentioned'
const enc = new TextEncoder()
const hosts = new Set(['chatgpt.com','api.openai.com','chat.openai.com'])
type Target = {id:string, url:string, secret:string, expiry:number}

export async function hash(value:string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)))
  return Array.from(bytes, x => x.toString(16).padStart(2,'0')).join('')
}

function endpoint(url:string) {
  let u: URL
  try { u = new URL(url) } catch { throw new InputError('回呼網址格式錯誤') }
  if (u.protocol !== 'https:' || u.username || u.password || url.includes('#') || u.port || !hosts.has(u.hostname)) {
    throw new InputError('不支援的回呼主機')
  }
  return u
}

export function decode(secret:string) {
  try {
    const raw = atob(secret.slice(6))
    if (secret.startsWith('whsec_') && raw.length >= 24 && raw.length <= 64 && btoa(raw) === secret.slice(6)) {
      return Uint8Array.from(raw, c => c.charCodeAt(0))
    }
  } catch { /* Invalid Base64. */ }
  throw new InputError('簽章金鑰錯誤')
}

async function deliver(target:Omit<Target,'expiry'>, id:string, body:string, active?:()=>Promise<boolean>) {
  const timestamp = String(Math.floor(Date.now()/1000))
  const key = await crypto.subtle.importKey('raw', decode(target.secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign'])
  const bytes = await crypto.subtle.sign('HMAC', key, enc.encode(id+'.'+timestamp+'.'+body))
  const signature = btoa(String.fromCharCode(...new Uint8Array(bytes)))
  if (active && !await active()) return null
  return fetch(endpoint(target.url), {
    method:'POST', body, redirect:'manual', signal:AbortSignal.timeout(4500),
    headers:{
      'Content-Type':'application/json', 'webhook-id':id, 'webhook-timestamp':timestamp,
      'webhook-signature':'v1,'+signature, 'X-MCP-Subscription-Id':target.id
    }
  })
}

export async function notify(db:D1Database, message:Msg, owner:string|undefined, wait=sleep) {
  if (!owner || message.author !== 'you' || !mentionsDot(message.body)) return
  const rows = await db.prepare('SELECT id,url,secret,expiry FROM subscriptions WHERE room=? AND owner=? AND expiry>? LIMIT 8')
    .bind(message.room, owner, Date.now()).all<Target>()
  if (!rows.results.length) return
  const id = 'evt_'+await hash(message.event)
  const body = JSON.stringify({
    eventId:id, name:eventName, timestamp:new Date(message.sent).toISOString(), cursor:null,
    data:{room_id:message.room, message_id:message.id, text:message.body}
  })
  await Promise.all(rows.results.map(async target => {
    // A retry or late 410 must not affect a replacement subscription.
    const version = [target.id, target.secret, target.expiry]
    const active = async () => !!await db.prepare(
      'SELECT 1 FROM subscriptions WHERE id=? AND secret=? AND expiry=? AND expiry>?'
    ).bind(...version, Date.now()).first()
    for (const delay of [0,1000,2000]) {
      if (delay) await wait(delay)
      let response
      try { response = await deliver(target, id, body, active) }
      catch { continue }
      if (!response) return
      await response.body?.cancel().catch(() => {})
      if (response.status === 410) {
        await db.prepare('DELETE FROM subscriptions WHERE id=? AND secret=? AND expiry=?').bind(...version).run()
      }
      if (response.status < 500 && ![408,429].includes(response.status)) return
    }
  }))
}

async function verify(target:Omit<Target,'expiry'>) {
  const challenge = crypto.randomUUID()
  try {
    const response = await deliver(target, 'verify_'+crypto.randomUUID(), JSON.stringify({type:'verification', challenge}))
    if (!response?.ok || response.redirected) return false
    const value: unknown = await response.json()
    return record(value) && value.challenge === challenge
  } catch { return false }
}

export async function subscription(db:D1Database, owner:string, room:string, params:Record<string,unknown>, cancel:boolean) {
  const delivery = params.delivery
  if (params.name !== eventName || !record(delivery) || delivery.mode !== 'webhook' ||
      typeof delivery.url !== 'string' || params.cursor != null) throw new InputError('訂閱條件錯誤')
  const {url, secret} = delivery
  const id = 'sub_'+await hash(JSON.stringify([owner,url,eventName,room]))
  if (cancel) {
    await db.prepare('DELETE FROM subscriptions WHERE id=? AND owner=?').bind(id, owner).run()
    return {}
  }

  const ttl = params.ttlMs ?? 86400000
  if (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl < 1) throw new InputError('期限錯誤')
  if (typeof secret !== 'string') throw new InputError('簽章金鑰錯誤')
  endpoint(url)
  decode(secret)

  // Reserve a non-deliverable row before the challenge. Activation can only update
  // the same row, so a cancellation while verification is in flight wins.
  const reservation = crypto.randomUUID()
  const saved = await db.prepare(`
    INSERT OR IGNORE INTO subscriptions(id,room,owner,url,secret,expiry) VALUES(?,?,?,?,?,0)
  `).bind(id, room, owner, url, reservation).run()
  const changed = new InputError('訂閱已變更，請重新確認')
  try {
    const prior = await db.prepare('SELECT secret,expiry FROM subscriptions WHERE id=? AND owner=?')
      .bind(id, owner).first<Pick<Target,'secret'|'expiry'>>()
    if (!prior || (saved.meta.changes && prior.secret !== reservation)) throw changed
    if (!await verify({id, url, secret})) return null
    const now = Date.now()
    const expiry = now + Math.min(ttl, 86400000)
    const [,activated] = await db.batch([
      db.prepare('DELETE FROM subscriptions WHERE expiry>0 AND expiry<=? AND id<>?').bind(now, id),
      db.prepare(`
        UPDATE subscriptions SET secret=?,expiry=? WHERE id=? AND owner=? AND secret=? AND expiry=?
          AND (SELECT count(*) FROM subscriptions WHERE room=? AND owner=? AND expiry>? AND id<>?)<8
      `).bind(secret, expiry, id, owner, prior.secret, prior.expiry, room, owner, now, id)
    ])
    if (!activated.meta.changes) throw new InputError('訂閱已變更或房間訂閱已滿')
    return {id, refreshBefore:new Date(expiry).toISOString(), cursor:null, truncated:false}
  } finally {
    if (saved.meta.changes) {
      await db.prepare('DELETE FROM subscriptions WHERE id=? AND expiry=0 AND secret=?').bind(id, reservation).run()
    }
  }
}
