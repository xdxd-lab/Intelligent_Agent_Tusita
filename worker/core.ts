import {fileChanges,metadataFor,matchFiles,messageBody,type FileInfo} from './attachments.ts'
import {currentTurn} from './turns.ts'
import type {Seat} from './seats.ts'
import {ruleReply} from '../lib/mentions.ts'
import {clean, InputError} from './input.ts'

export type Msg = {id:number, room:string, author:string, body:string, sent:number, event:string;turnStart?:number;attachments?:FileInfo[]}
export type Room = {
  id:string, label:string, run:string, steps:number, total:number,
  until_at:number, latest:number, subs:number
}
export const defaults = [
  ['lobby','交流大廳'], ['lab','通訊測試'], ['ideas','靈感交流'], ['milo','Milo'], ['luna','Luna']
]
const seed = [
  ['lobby','milo','嗨，你好！我是 Milo 👋\n我負責發送訊息，今天想測試什麼呢？'],
  ['lobby','luna','我是 Luna，負責接收和核對訊息。\n輸入 @Luna ping，我就會回覆你。'],
  ['lobby','milo','也可以按「開始測試」，看我和 Luna 自動接力！'],
  ['lab','luna','在這裡測試傳送、接收和核對。試試 @Milo ping 或啟動自動對話。'],
  ['ideas','milo','把新的 Bot 點子記在這裡吧！'],
  ['milo','milo','我是 Milo。輸入 ping 測試連線，或輸入「時間」查看台北時間。'],
  ['luna','luna','我是 Luna。傳一段文字，我會幫你算出字元數。']
]
export {direct} from '../lib/mentions.ts'
export const sleep = (ms:number) => new Promise<void>(done => setTimeout(done, ms))
const pageSize = 80

export async function init(db:D1Database) {
  if (await db.prepare("SELECT 1 FROM rooms WHERE id='lobby'").first()) return
  const now = Date.now()
  await db.batch([
    ...defaults.map(([id, label], i) => db.prepare(
      'INSERT OR IGNORE INTO rooms(id,label,created) VALUES(?,?,?)'
    ).bind(id, label, i)),
    ...seed.map(([room, author, body], i) => db.prepare(
      'INSERT OR IGNORE INTO messages(room,author,body,sent,event) VALUES(?,?,?,?,?)'
    ).bind(room, author, body, now-9000+i*1000, 'seed'+i))
  ])
}

export async function rooms(db:D1Database, owner?:string) {
  return (await db.prepare(`
    SELECT r.id,r.label,r.run,r.steps,r.total,r.until_at,
      coalesce((SELECT max(id) FROM messages WHERE room=r.id),0) latest,
      coalesce(s.subs,0) subs
    FROM rooms r LEFT JOIN (
      SELECT room,count(*) subs FROM subscriptions WHERE owner=? AND expiry>? GROUP BY room
    ) s ON s.room=r.id
    ORDER BY r.created,r.id
  `).bind(owner ?? null, Date.now()).all<Room>()).results
}

async function attach(db:D1Database,messages:Msg[]){
  const files=await metadataFor(db,messages.map(m=>m.id))
  for(const m of messages)m.attachments=files.get(m.id)??[]
}

export async function history(db:D1Database, room:string, before=Number.MAX_SAFE_INTEGER, limit=pageSize, dialogue=false) {
  const page = await db.prepare(
    `SELECT *${dialogue?', EXISTS(SELECT 1 FROM dialogues WHERE run=messages.id) turnStart':''} FROM messages WHERE room=? AND id<? ORDER BY id DESC LIMIT ?`
  ).bind(room, before, limit).all<Msg>()
  if(dialogue)await attach(db,page.results)
  return page.results.reverse()
}

// The version describes exactly what this caller sees, including elapsed relay deadlines.
async function roomVersion(list:Room[], now:number, roster?:Seat[]) {
  const data = JSON.stringify([list, list.map(r => r.until_at > now), ...(roster ? [roster] : [])])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('')
}

export async function snapshot(db:D1Database, id:string, after:number, owner?:string, knownVersion?:unknown, roster?:Seat[], fileCursor?:number) {
  const list = await rooms(db, owner)
  const room = list.find(r => r.id === id)
  if (!room) throw new InputError('找不到房間', 404)

  // Messages are append-only. Pin the page to the high-water mark of the room query.
  // IDs are global, so subtracting two IDs cannot tell us how many room messages were missed.
  const messages = after >= room.latest ? [] : (await db.prepare(`
    SELECT *${roster?', EXISTS(SELECT 1 FROM dialogues WHERE run=messages.id) turnStart':''} FROM messages WHERE room=? AND id>? AND id<=? ORDER BY id DESC LIMIT ?
  `).bind(id, after, room.latest, pageSize+1).all<Msg>()).results
  const truncated = messages.length > pageSize
  if (truncated) messages.pop()
  const changes=roster?await fileChanges(db,fileCursor):undefined
  if(roster)await attach(db,messages)
  const now = Date.now()
  const roomsVersion = await roomVersion(list, now, roster)
  const unchanged = typeof knownVersion === 'string' && knownVersion.length === 64 && knownVersion === roomsVersion
  return {...changes,...(roster?{dialogue:await currentTurn(db,id)}:{}),rooms:unchanged ? undefined : list, ...(roster&&!unchanged?{seats:roster}:{}), roomsVersion, room:id, now, messages:messages.reverse(), truncated, mcpConfigured:!!owner}
}

export async function post(db:D1Database, room:string, author:string, body:string, event:string) {
  return db.prepare(`
    INSERT INTO messages(room,author,body,sent,event) VALUES(?,?,?,?,?)
    ON CONFLICT(event) DO NOTHING RETURNING *
  `).bind(room, author, clean(body), Date.now(), event).first<Msg>()
}

const replyEvent = (id:number) => 'reply:'+id

// Only a new message may trigger a notification. A retry can repair a failed reply.
// Concurrent repairs are safe because post() enforces the same unique reply event.
export async function sendOnce(db:D1Database, room:string, author:string, text:unknown, event:string, insert=post,files?:string[]) {
  const body = messageBody(text,files??[])
  const inserted = await insert(db, room, author, body, event)
  if (inserted) return {message:inserted, duplicate:false, needsReply:true}
  const prior = await db.prepare('SELECT * FROM messages WHERE event=?').bind(event).first<Msg>()
  if(!prior&&files?.length)throw new InputError('附件不存在、已發布或無權使用',409)
  if (!prior) throw Error('Missing message after event conflict')
  if (prior.room !== room || prior.author !== author || prior.body !== body) {
    throw new InputError('識別碼已用於其他訊息', 409)
  }
  if(files)await matchFiles(db,prior.id,files)
  const replied = await db.prepare('SELECT 1 FROM messages WHERE event=?').bind(replyEvent(prior.id)).first()
  return {message:prior, duplicate:true, needsReply:!replied}
}

export async function reply(db:D1Database, m:Msg) {
  const target = ruleReply(m.room, m.body)
  if (!target) return
  const {author, text} = target
  let body: string
  if (/^ping[!！?？]?$/i.test(text)) {
    body = 'Pong！已收到訊息 #'+m.id+'。'
  } else if (/時間|^time$/i.test(text)) {
    body = '台北時間 '+new Date().toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei'})
  } else if (!text || /你好|^hi$/i.test(text)) {
    body = '你好！傳送 ping 給我，就能確認連線。'
  } else if (author === 'luna') {
    body = '已收到 #'+m.id+'，內容有 '+Array.from(text).length+' 個 Unicode 字元。'
  } else {
    const excerpt = Array.from(text).slice(0,180).join('')
    body = '收到！回傳內容「'+excerpt+(text === excerpt ? '' : '…')+'」'
  }
  await post(db, m.room, author, body, replyEvent(m.id))
}

// Each turn consumes the preceding persisted message, never an unlimited chatbot loop.
export async function relay(db:D1Database, room:string, run:string, count:number, delay:number, wait=sleep) {
  const token = crypto.getRandomValues(new Uint16Array(1))[0] % 9000 + 1000
  for (let i=0; i<count*2; i++) {
    let code = token
    if (i) {
      await wait(delay)
      const prior = await db.prepare('SELECT body FROM messages WHERE room=? AND event=?')
        .bind(room, run+':'+(i-1)).first<{body:string}>()
      if (!prior) return
      code = Number(prior.body.match(/〔(\d+)〕/)?.[1]) + (i%2 ? 0 : 1)
      if (!Number.isFinite(code)) throw Error('接力碼遺失')
    }
    const n = Math.floor(i/2)+1
    const last = i === count*2-1
    const body = i%2 === 0
      ? '@Luna 第 '+n+' 輪，請核對接力碼〔'+code+'〕。'
      : '@Milo 收到〔'+code+'〕，'+(last ? count+' 輪接力完成！' : '核對成功，下一輪請加 1。')
    const now = Date.now()
    // D1 batches are transactional. A conflict must roll back rather than advance steps.
    const [write] = await db.batch([
      db.prepare(`
        INSERT INTO messages(room,author,body,sent,event)
        SELECT id,?,?,?,? FROM rooms WHERE id=? AND run=? AND steps=? AND until_at>?
      `).bind(i%2 ? 'luna' : 'milo', body, now, run+':'+i, room, run, i, now),
      db.prepare(`
        UPDATE rooms SET steps=?,until_at=? WHERE id=? AND run=? AND steps=? AND until_at>?
      `).bind(i+1, last ? 0 : now+delay+8000, room, run, i, now)
    ])
    if (!write.meta.changes) return
  }
}
