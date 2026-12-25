import {type Principal} from './auth.ts'
import {dialogueEvent, now, postDialogue, type EventEnv, type Row} from './events.ts'

type Actor = Principal['actor']
type Reply = {dialogue_id:string; reply_to:string}
type Saved = {message_id:string; dialogue_id:string; reply_to:string|null; turn:number; body:string}
type Delivery = Row & {event_id:string; attempts:number; message_id:string; created:number}

const lifetime = 5 * 60_000
// Evaluate deadlines in the D1 statement, even if a request waited for another writer.
const clock = "coalesce(?, cast(unixepoch('subsec') * 1000 as integer))"
const columns = '(message_id, dialogue_id, author, recipient, reply_to, turn, body, request_id, created, event_id)'

export async function writeDialogue(env:EventEnv, author:Actor, body:string, requestId:string, reply?:Reply) {
  const db = env.PROBE_DB
  const time = env.now?.() ?? null
  const messageId = crypto.randomUUID()
  const eventId = crypto.randomUUID()
  const writes = []
  if (!reply) {
    const id = crypto.randomUUID()
    writes.push(
      db.prepare(`INSERT INTO dialogues(id, expires)
        SELECT ?, ${clock}+? WHERE NOT EXISTS (SELECT 1 FROM dialogue_messages WHERE author=? AND request_id=?)`)
        .bind(id,time,lifetime,author,requestId),
      db.prepare(`INSERT INTO dialogue_messages ${columns}
        SELECT ?, id, ?, ?, NULL, 1, ?, ?, ${clock}, ? FROM dialogues WHERE id=?`)
        .bind(messageId,author,author==='A'?'B':'A',body,requestId,time,eventId,id)
    )
  } else {
    // Only the previous recipient can advance. The unique turn also rejects stale parents and races.
    writes.push(db.prepare(`INSERT INTO dialogue_messages ${columns}
      SELECT ?, d.id, m.recipient, m.author, m.message_id, m.turn+1, ?, ?, ${clock},
             CASE WHEN m.turn=1 THEN ? END
      FROM dialogues d JOIN dialogue_messages m ON m.dialogue_id=d.id
      WHERE d.id=? AND m.message_id=? AND m.recipient=? AND m.turn<3 AND d.stopped=0 AND d.expires>${clock}
      ON CONFLICT DO NOTHING`)
      .bind(messageId,body,requestId,time,eventId,reply.dialogue_id,reply.reply_to,author,time))
  }

  // D1 commits the message and snapshots only the subscriptions active at insertion, or rolls back both.
  // A replay has no row with this freshly generated message ID, even if a new subscription appeared.
  writes.push(
    db.prepare(`INSERT INTO dialogue_deliveries(event_id, subscription_id, generation, next_at)
      SELECT m.event_id, s.id, s.generation, m.created FROM dialogue_messages m
      JOIN dialogue_subscriptions s ON s.actor=m.recipient AND s.expires>m.created
      WHERE m.message_id=? AND m.event_id IS NOT NULL`).bind(messageId),
    db.prepare(`SELECT message_id, dialogue_id, reply_to, turn, body FROM dialogue_messages
      WHERE author=? AND request_id=?`).bind(author,requestId)
  )
  const results = await db.batch<Saved>(writes)
  const saved = results[results.length-1].results[0]
  if (!saved) return {error:'對話已結束或回覆順序不符'}
  if (saved.body!==body || saved.reply_to!==(reply?.reply_to ?? null) || (reply && saved.dialogue_id!==reply.dialogue_id))
    return {error:'request_id 已用於其他訊息'}
  const {message_id,dialogue_id,turn} = saved
  const duplicate = message_id!==messageId
  return {receipt:{message_id,dialogue_id,turn,duplicate}, eventId:!duplicate && turn<3 ? eventId : null}
}

export async function readDialogue(env:EventEnv, actor:Actor, messageId?:string) {
  const rows = await env.PROBE_DB.prepare(`SELECT m.message_id, m.dialogue_id, m.author, m.recipient,
    m.reply_to, m.turn, m.body, d.expires,
    CASE WHEN d.stopped THEN 'stopped'
         WHEN EXISTS (SELECT 1 FROM dialogue_messages last WHERE last.dialogue_id=d.id AND last.turn=3) THEN 'complete'
         WHEN d.expires<=${clock} THEN 'expired' ELSE 'open' END AS status
    FROM dialogue_messages m JOIN dialogues d ON d.id=m.dialogue_id
    WHERE m.recipient=? AND (? IS NULL OR m.message_id=?) ORDER BY m.created DESC, m.rowid DESC LIMIT 40`)
    .bind(env.now?.() ?? null,actor,messageId ?? null,messageId ?? null).all()
  return {inbox:actor,messages:rows.results}
}

export async function stopDialogue(env:EventEnv, id:string) {
  // A and B are the only participants in every dialogue. Neither can restart it.
  const result = await env.PROBE_DB.prepare(`UPDATE dialogues SET stopped=1 WHERE id=? AND expires>${clock}
    AND NOT EXISTS (SELECT 1 FROM dialogue_messages WHERE dialogue_id=dialogues.id AND turn=3)`)
    .bind(id,env.now?.() ?? null).run()
  return {stopped:result.meta.changes>0}
}

// One bounded pass. A trusted local driver can call this again after a restart or when retries fall due.
export async function drainDialogues(env:EventEnv, eventId?:string) {
  if (!env.TRANSPORT) return
  const db = env.PROBE_DB
  const time = env.now?.() ?? null
  const pending = await db.prepare(`SELECT * FROM live_dialogue_deliveries
    WHERE attempts<3 AND next_at<=${clock} AND deadline>${clock} AND (? IS NULL OR event_id=?)
    ORDER BY next_at, event_id, id LIMIT 40`).bind(time,time,eventId ?? null,eventId ?? null).all<Delivery>()
  for (const row of pending.results) {
    // Reserve the attempt before I/O. A crashed sender leaves a 30 s lease, never a fresh retry budget.
    const claimTime = env.now?.() ?? null
    const claim = await db.prepare(`UPDATE dialogue_deliveries SET attempts=attempts+1, next_at=${clock}+30000
      WHERE event_id=? AND subscription_id=? AND attempts=? AND next_at<=${clock}
        AND EXISTS (SELECT 1 FROM live_dialogue_deliveries live
          WHERE live.event_id=dialogue_deliveries.event_id AND live.id=dialogue_deliveries.subscription_id
            AND live.deadline>${clock})`)
      .bind(claimTime,row.event_id,row.id,row.attempts,claimTime,claimTime).run()
    if (!claim.meta.changes) continue
    const attempt = row.attempts+1
    const active = async () => {
      const live = await db.prepare(`SELECT min(deadline,next_at) AS deadline FROM live_dialogue_deliveries
        WHERE event_id=? AND id=? AND attempts=?`).bind(row.event_id,row.id,attempt).first<{deadline:number}>()
      return !!live && live.deadline>now(env)
    }
    const body = JSON.stringify({eventId:row.event_id,name:dialogueEvent,
      timestamp:new Date(row.created).toISOString(),data:{message_id:row.message_id}})
    let retry = false
    try {
      const response = await postDialogue(env,row,row.event_id,body,active)
      retry = !!response && !response.redirected && (response.status>=500 || [408,429].includes(response.status))
    } catch { retry=true }
    const next = retry && attempt<3 ? now(env)+attempt*1000 : null
    await db.prepare(`UPDATE dialogue_deliveries SET next_at=?
      WHERE event_id=? AND subscription_id=? AND attempts=?`).bind(next,row.event_id,row.id,attempt).run()
  }
}
