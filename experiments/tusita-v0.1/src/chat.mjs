import { z } from 'zod'
import { check, digest, slots } from './store.mjs'

const positive = z.number().int().positive()
export const key = z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/)
export const replyShape = {
  topic: positive, run: positive, reply_to: positive, request_id: key,
  text: z.string().trim().max(4000), attachments: z.array(z.uuid()).max(4).optional(),
  failed: z.boolean().optional()
}
const human = z.strictObject({
  topic: positive, text: replyShape.text, request_id: key, attachments: replyShape.attachments,
  relay: z.enum(slots).optional()
})
const bot = z.strictObject(replyShape)

export function mentions(text) {
  let fence
  const plain = text.split(/\r?\n/).map(line => {
    const s = line.trimStart()
    if (fence) {
      if (s.startsWith(fence) && !s.replace(/^[`~]+/, '').trim()) fence = null
      return ''
    }
    if (s.startsWith('>') || /^「.*」$/.test(s) || /^( {4}|\t)/.test(line)) return ''
    fence = /^(`{3,}|~{3,})/.exec(s)?.[1]
    return fence ? '' : s.replace(/`+[^`]*`+|`+.*$/g, ' ')
  }).join('\n')
  return slots.filter(slot => new RegExp('(?<![a-z0-9_.+%\\\\-])@' + slot + '(?![a-z0-9_-])', 'i').test(plain))
}

const columns = 'id,topic,author,text,sent,reply_to'
export function createChat(store, broadcast) {
  const { run, one, all, atomic, active } = store
  const topicExists = id => check(one('SELECT 1 FROM topics WHERE id=?', id), 404, '找不到主題')
  function topics() {
    return all(`SELECT t.*,coalesce(max(m.id),0) AS latest FROM topics t
      LEFT JOIN messages m ON t.id=m.topic GROUP BY t.id ORDER BY t.id`)
  }
  function createTopic(input) {
    const { name } = z.strictObject({ name: z.string().trim().min(1).max(30) }).parse(input)
    check(topics().length < 50, 409, '主題數已達上限')
    const row = run('INSERT OR IGNORE INTO topics(name) VALUES(?)', name)
    check(row.changes, 409, '已經有同名主題')
    broadcast({ type: 'topics' })
    return { id: row.lastInsertRowid, name }
  }
  function withFiles(m) {
    return { ...m, attachments: all('SELECT id,name,mime,size FROM files WHERE message=? ORDER BY rowid', m.id) }
  }
  function message(id) { return withFiles(one(`SELECT ${columns} FROM messages WHERE id=?`, id)) }
  function history(topic, { since, before, limit = 50 } = {}) {
    topicExists(topic)
    check(since === undefined || before === undefined, 400, '只能選擇一個方向')
    const forward = since !== undefined
    const rows = all(`SELECT ${columns} FROM messages WHERE topic=? AND id ${forward ? '>' : '<'} ?
      ORDER BY id ${forward ? 'ASC' : 'DESC'} LIMIT ?`, topic, since ?? before ?? Number.MAX_SAFE_INTEGER, limit + 1)
    const more = rows.length > limit
    if (more) rows.pop()
    if (!forward) rows.reverse()
    return { messages: rows.map(withFiles), more, cursor: rows.at(-1)?.id ?? since ?? 0 }
  }
  function expire() {
    if (run("UPDATE runs SET state='expired',reason='等待逾時' WHERE state='pending' AND expires<=?", Date.now()).changes) {
      broadcast({ type: 'runs' })
    }
  }
  function describe(row) {
    const plan = row.plan.split(',')
    return { ...row, plan, next: row.state === 'pending' ? plan[row.step] : null }
  }
  function runs(topic) {
    expire()
    return all("SELECT * FROM runs WHERE topic=? ORDER BY state='pending' DESC,id DESC LIMIT 80", topic).map(describe)
  }
  function inbox(slot) {
    expire()
    const pending = all("SELECT * FROM runs WHERE state='pending' ORDER BY id").map(describe)
    const jobs = pending.filter(job => job.next === slot).slice(0, 10)
    return { slot, jobs: jobs.map(job => ({
      ...job, prompt: message(job.root), previous: job.last === job.root ? undefined : message(job.last),
      request_id: `reply:${job.id}:${job.last}`
    })) }
  }
  function stop(id) {
    check(run("UPDATE runs SET state='stopped',reason='已手動停止' WHERE state='pending' AND id=?", id).changes,
      409, '這次工作已經結束')
    broadcast({ type: 'runs' })
    return { stopped: id }
  }
  function send(author, input) {
    const isOwner = author === 'owner'
    const body = (isOwner ? human : bot).parse(input)
    const { topic, text, attachments = [], relay, request_id, reply_to = null, failed } = body
    check(text || attachments.length, 400, '請輸入文字或附加檔案')
    check(!failed || text, 400, '請填寫失敗原因')
    check(new Set(attachments).size === attachments.length, 400, '附件重複')
    const fingerprint = digest(JSON.stringify(body))
    expire()
    const result = atomic(() => {
      check(isOwner || active(author), 403, '席位未啟用')
      const old = one('SELECT id,fingerprint FROM messages WHERE author=? AND request_id=?', author, request_id)
      if (old) {
        check(old.fingerprint === fingerprint, 409, '重試識別碼已用於其他內容')
        return { message: message(old.id), duplicate: true }
      }
      topicExists(topic)
      let job
      const plans = []
      if (isOwner) {
        const targets = mentions(text)
        if (relay) {
          check(slots.every(active), 409, '接力需要兩個已啟用的席位')
          plans.push([relay, slots.find(s => s !== relay), relay])
        } else {
          for (const target of targets) {
            check(active(target), 409, '請先啟用 ' + target)
            plans.push([target])
          }
        }
        if (plans.length) check(one("SELECT count(*) n FROM runs WHERE state='pending'").n + plans.length <= 64,
          409, '待回覆工作已滿，請先停止部分工作')
      } else {
        const row = one("SELECT * FROM runs WHERE id=? AND topic=? AND state='pending'", body.run, topic)
        check(row && row.expires > Date.now(), 409, '工作已結束或不在這個主題')
        job = describe(row)
        check(job.next === author, 403, '目前不是這個席位的回合')
        check(job.last === reply_to, 409, '請回覆最新一則指定的訊息')
      }
      const now = Date.now()
      const id = run(`INSERT INTO messages(topic,author,text,sent,reply_to,request_id,fingerprint)
        VALUES(?,?,?,?,?,?,?)`, topic, author, text, now, reply_to, request_id, fingerprint).lastInsertRowid
      for (const file of attachments) {
        check(run('UPDATE files SET message=? WHERE id=? AND owner=? AND message IS NULL', id, file, author).changes,
          400, '附件不存在、已使用或不屬於這個帳號')
      }
      for (const plan of plans) {
        run(`INSERT INTO runs(topic,root,last,plan,state,expires)
          VALUES(?,?,?,?,'pending',?)`, topic, id, id, plan.join(','), now + 30 * 60000)
      }
      if (job) {
        const state = failed ? 'failed' : job.step + 1 === job.plan.length ? 'done' : 'pending'
        run('UPDATE runs SET last=?,step=step+1,state=?,reason=? WHERE id=?',
          id, state, failed ? text.slice(0, 120) : null, job.id)
      }
      return { message: message(id), duplicate: false }
    })
    if (!result.duplicate) broadcast({ type: 'message', message: result.message })
    return result
  }
  return { topics, createTopic, history, runs, inbox, send, stop, expire }
}
