import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import formbody from '@fastify/formbody'
import websocket from '@fastify/websocket'
import rateLimit from '@fastify/rate-limit'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { openStore, check, digest, secret, slots, Problem } from './store.mjs'
import { createChat } from './chat.mjs'
import { createFiles, fileLimit } from './files.mjs'
import { setupOAuth } from './oauth.mjs'
import { setupMcp } from './mcp.mjs'

const sessionTTL = 12 * 3600
const id = z.coerce.number().int().positive()
const querySchema = z.strictObject({
  topic: id, since: z.coerce.number().int().nonnegative().optional(), before: id.optional(),
  limit: id.max(80).optional()
})

export async function createHub({ dir, publicOrigin, redirects = [], demo = false, tunnel = false }) {
  check(!tunnel || (!demo && !publicOrigin), 400, '臨時隧道必須使用獨立模式')
  if (publicOrigin) {
    const url = new URL(publicOrigin)
    check(!demo && url.protocol === 'https:' && publicOrigin === url.origin, 400, '公開網址須為 HTTPS origin，示範模式只供本機使用')
  }
  for (const redirect of redirects) {
    const url = new URL(redirect)
    check(url.protocol === 'https:' && !url.username && !url.password && !url.hash, 400, '回呼網址須為 HTTPS')
  }
  const app = Fastify({ bodyLimit: 32768, requestTimeout: 30000, logger: false })
  const store = openStore(dir)
  const origin = () => publicOrigin || 'http://127.0.0.1:' + app.server.address().port
  const files = createFiles(store)
  const sockets = new Map()
  const secure = Boolean(publicOrigin || tunnel)
  const sessionName = secure ? '__Host-tusita' : 'tusita'
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' }
  await app.register(cookie)
  await app.register(formbody)
  await app.register(multipart, { limits: { fileSize: fileLimit, files: 1, fields: 0, parts: 2 } })
  await app.register(websocket, { options: { maxPayload: 1024, perMessageDeflate: false } })
  await app.register(rateLimit, { max: 1200, timeWindow: 60000 })
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: '參數格式有誤，請檢查欄位與長度' })
    const status = error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500
    const fallback = { 400: '格式有誤', 401: '需要登入或重新授權', 403: '權限不足', 413: '檔案或內容過大', 415: '格式不支援', 429: '操作太頻繁，稍後再試' }
    reply.code(status).send({ error: error instanceof Problem ? error.message : fallback[status] || '暫時無法處理' })
  })
  app.addHook('onRequest', async (req, reply) => {
    check(!tunnel || publicOrigin, 503, '隧道尚未連接')
    reply.headers({
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; img-src 'self' blob:; connect-src 'self' " + origin().replace(/^http/, 'ws')
    })
    check(req.headers.host === new URL(origin()).host, 403, '主機名稱不符，請使用啟動時顯示的網址')
    const source = req.headers.origin
    if (source !== undefined) check(source === origin(), 403, '來源不符')
  })
  const page = readFileSync(new URL('../public/index.html', import.meta.url))
  const accessPage = reply => reply.type('text/html; charset=utf-8').send(page)
  app.get('/', async (_, reply) => accessPage(reply))
  for (const [file, type] of [['app.js', 'text/javascript'], ['app.css', 'text/css'], ['mark.svg','image/svg+xml']]) {
    const bytes = readFileSync(new URL('../public/' + file, import.meta.url))
    app.get('/' + file, async (_, reply) => reply.type(type).send(bytes))
  }

  function credentials(req) {
    if (req.headers.authorization !== undefined) {
      const token = /^Bearer (tus_[\w-]+)$/i.exec(req.headers.authorization)
      if (token) return { api: digest(token[1]) }
      return {}
    }
    if (req.cookies[sessionName]) return { session: digest(req.cookies[sessionName]) }
    return {}
  }
  function principal({ api, session }) {
    if (api) return store.one("SELECT id FROM users WHERE api=? AND enabled=1 AND id!='owner'", api)?.id
    if (session && store.one('SELECT 1 FROM sessions WHERE hash=? AND expires>?', session, Date.now())) return 'owner'
  }
  function touch(actor) {
    if (actor === 'owner') return
    store.run('UPDATE users SET seen=? WHERE id=? AND (seen IS NULL OR seen<?)', Date.now(), actor, Date.now() - 5000)
  }
  function broadcast(event) {
    for (const [socket, auth] of sockets) {
      if (!principal(auth)) { socket.close(1008, 'expired'); continue }
      if (socket.bufferedAmount > 1000000) { socket.terminate(); continue }
      if (socket.readyState === 1) socket.send(JSON.stringify(event))
    }
  }
  const chat = createChat(store, broadcast)
  app.decorateRequest('actor', '')
  async function member(req) {
    req.actor = principal(credentials(req))
    check(req.actor, 401, '請先登入')
    if (req.actor === 'owner' && (req.method === 'POST' || req.headers.upgrade)) {
      check(req.headers.origin === origin(), 403, '請使用同源連線')
    }
    touch(req.actor)
  }
  async function owner(req) {
    await member(req)
    check(req.actor === 'owner', 403, '僅供管理者操作')
  }
  const admin = { preHandler: owner }
  const auth = { preHandler: member }
  const identify = setupOAuth(app, { store, origin, redirects, owner, accessPage, broadcast })
  setupMcp(app, { origin, chat, store, files, identify, touch })

  app.post('/api/login', { config: { rateLimit: { max: 8, timeWindow: 60000 } } }, async (req, reply) => {
    check(req.headers.origin === origin(), 403, '來源不符')
    const { username, password } = z.strictObject({ username: z.string().max(64), password: z.string().min(1).max(200) }).parse(req.body)
    check(store.verify(password) && username === 'owner', 401, '帳號或密碼有誤')
    const value = secret()
    store.run('INSERT INTO sessions VALUES(?,?)', digest(value), Date.now() + sessionTTL * 1000)
    reply.setCookie(sessionName, value, { ...cookieOptions, maxAge: sessionTTL })
    return { id: 'owner' }
  })
  app.post('/api/logout', admin, async (req, reply) => {
    store.run('DELETE FROM sessions WHERE hash=?', credentials(req).session)
    reply.clearCookie(sessionName, cookieOptions)
    broadcast({ type: 'seats' })
    return { ok: true }
  })
  app.get('/api/me', auth, async req => ({ id: req.actor, demo,
    ...(req.actor === 'owner' && { mcp: origin() + '/mcp', configured: secure && !!redirects.length }) }))
  app.get('/api/seats', admin, async () => ({
    seats: store.all(`SELECT id, enabled, seen, api IS NOT NULL AS rest,
      EXISTS(SELECT 1 FROM tokens WHERE users.id=slot AND used=0 AND expires>?) AS linked
      FROM users WHERE id!='owner' ORDER BY id`, Date.now())
  }))
  app.post('/api/seats', admin, async req => {
    check(!demo, 403, '示範模式無法修改授權')
    const { slot, action } = z.strictObject({
      slot: z.enum(slots), action: z.enum(['enable','disable','issue','revoke'])
    }).parse(req.body)
    check(slot !== 'dot1' || !['enable','disable'].includes(action), 400, '請用撤銷來停用第一個憑證')
    const result = store.atomic(() => {
      if (action === 'issue') return { token: store.issue(slot) }
      if (action !== 'enable') store.revoke(slot)
      if (action !== 'revoke') store.run('UPDATE users SET enabled=? WHERE id=?', Number(action === 'enable'), slot)
      return { ok: true }
    })
    broadcast({ type: 'seats' })
    return result
  })
  app.get('/api/topics', auth, async () => ({ topics: chat.topics() }))
  app.post('/api/topics', admin, async req => chat.createTopic(req.body))
  app.get('/api/messages', auth, async req => {
    const query = querySchema.parse(req.query)
    return chat.history(query.topic, query)
  })
  app.post('/api/messages', auth, async req => chat.send(req.actor, req.body))
  app.get('/api/inbox', auth, async req => {
    check(req.actor !== 'owner', 403, '限 Dot 席位')
    return chat.inbox(req.actor)
  })
  app.get('/api/runs', admin, async req => ({ runs: chat.runs(id.parse(req.query.topic)) }))
  app.post('/api/stop', admin, async req => chat.stop(id.parse(req.body?.run)))
  app.post('/api/attachments', { ...auth, bodyLimit: fileLimit + 4096 }, async req => {
    let upload
    for await (const part of req.parts()) {
      check(!upload && part.type === 'file' && part.filename, 400, '請選擇一個附件')
      const data = await part.toBuffer()
      check(!part.file.truncated, 413, '附件過大')
      upload = { name: part.filename, data }
    }
    check(upload, 400, '缺少附件')
    check(principal(credentials(req)) === req.actor, 401, '授權失效')
    return files.save(req.actor, upload.name, upload.data)
  })
  app.get('/api/attachments/:id', auth, async (req, reply) => {
    const file = files.read(req.actor, req.params.id)
    reply.header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(file.name))
    return reply.type(file.mime).send(file.data)
  })
  app.get('/api/live', { ...auth, websocket: true }, (socket, req) => {
    sockets.set(socket, credentials(req))
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => sockets.delete(socket))
    socket.on('message', () => socket.close(1008, 'receive-only'))
    socket.send(JSON.stringify({ type: 'ready', actor: req.actor }))
  })
  function cleanup() { store.cleanup(); files.cleanup() }
  cleanup()
  const janitor = setInterval(cleanup, 3600000)
  const heartbeat = setInterval(() => {
    chat.expire()
    for (const [socket, key] of sockets) {
      if (!principal(key)) socket.close(1008, 'expired')
      else if (socket.readyState === 1) socket.ping()
    }
  }, 15000)
  app.addHook('onClose', async () => {
    clearInterval(heartbeat)
    clearInterval(janitor)
    store.close()
  })
  function attachTunnel(address) {
    check(tunnel && !publicOrigin && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(address), 400, '無法使用此隧道')
    publicOrigin = address
  }
  return { app, store, origin, attachTunnel }
}
