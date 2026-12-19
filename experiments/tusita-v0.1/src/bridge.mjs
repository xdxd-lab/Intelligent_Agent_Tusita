import WebSocket from 'ws'
import { setTimeout as wait } from 'node:timers/promises'

// The inbox is durable. WebSocket is only a wake-up hint and never the source of truth.
export function connectSeat({ origin, token, answer, reconcileMs = 180000, warn = console.warn }) {
  const headers = { authorization: 'Bearer ' + token }
  const controller = new AbortController()
  const { signal } = controller
  let socket, reconnect, running = false, dirty = false, failures = 0
  async function request(path, body) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      try {
        const response = await fetch(origin + path, {
          headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
          method: body ? 'POST' : 'GET', redirect: 'error',
          body: body && JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
        })
        if (response.ok) return await response.json()
        throw Object.assign(new Error('HTTP ' + response.status), { status: response.status })
      } catch (err) {
        if (attempt >= 4 || (err.status && err.status !== 429 && err.status < 500)) throw err
        await wait(5000 * 2 ** attempt, undefined, { signal })
      }
    }
  }
  async function sync() {
    dirty = true
    if (running || signal.aborted) return
    running = true
    try {
      while (dirty && !signal.aborted) {
        dirty = false
        const { slot, jobs } = await request('/api/inbox')
        for (const job of jobs) {
          if (signal.aborted) break
          const reply = { topic: job.topic, run: job.id, reply_to: job.last, request_id: job.request_id }
          try {
            const result = await answer({ slot, job, signal })
            reply.text = result.text
            if (result.attachments) reply.attachments = result.attachments
          } catch {
            reply.failed = true
            reply.text = '暫時無法回覆，處理訊息時發生錯誤。'
          }
          try { await request('/api/messages', reply) }
          catch (err) { if (![403, 409].includes(err.status)) throw err }
        }
        if (jobs.length === 10) dirty = true
      }
    } catch (err) {
      if (!signal.aborted) warn('席位同步失敗，將於下次對帳再試。', err.status ?? 'offline')
    } finally { running = false }
  }
  function listen() {
    socket = new WebSocket(origin.replace(/^http/, 'ws') + '/api/live', { headers, handshakeTimeout: 10000 })
    socket.on('open', () => { failures = 0; sync() })
    socket.on('message', bytes => {
      if (['message', 'runs'].includes(JSON.parse(bytes.toString()).type)) sync()
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      if (!signal.aborted) reconnect = setTimeout(listen, Math.min(40000, 1000 * 2 ** failures++))
    })
  }
  listen()
  sync()
  const timer = setInterval(sync, reconcileMs)
  return () => { controller.abort(); clearInterval(timer); clearTimeout(reconnect); socket.terminate() }
}

export async function sampleReply({ slot, job, signal }) {
  await wait(700, undefined, { signal })
  const prompt = job.prompt.text.replace(/@dot[12]/ig, '').trim().slice(0, 80)
  if (job.plan.length === 3) {
    const token = text => /「([^「」\r\n]{1,16})」/.exec(text)?.[1]
    if (job.step === 0) {
      const word = token(prompt) || '訊息 ' + job.root
      return { text: '收到！請下一席讀取接力詞「' + word + '」，再把它傳回來。' }
    }
    const received = token(job.previous.text)
    if (!received) throw Error('no relay word')
    if (job.step === 1) return { text: '我在第 ' + job.previous.id + ' 則訊息讀到了「' + received + '」。換你確認！' }
    if (received !== (token(prompt) || '訊息 ' + job.root)) throw Error('relay mismatch')
    return { text: '核對完成，兩邊收到的都是「' + received + '」。這一輪接力成功！' }
  }
  if (job.prompt.attachments.length) return { text: '收到 ' + job.prompt.attachments.length + ' 個附件。模擬模式只核對數量。' }
  if (/ping/i.test(prompt)) return { text: 'Pong！已收到第 ' + job.root + ' 則訊息。' }
  return { text: (slot === 'dot1' ? '收到你的訊息' : '我也收到了') + (prompt ? '「' + prompt + '」' : '') + '。這是規則式測試回覆。' }
}
