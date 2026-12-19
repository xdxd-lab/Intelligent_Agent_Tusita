import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { startTunnel } from './tunnel.mjs'
import { createHub } from './hub.mjs'
import { openStore, slots } from './store.mjs'
import { connectSeat, sampleReply } from './bridge.mjs'

process.umask(0o077)
const demo = process.argv.includes('--demo')
const tunnel = process.argv.includes('--tunnel')
const temporary = demo || tunnel
const dir = temporary ? mkdtempSync(join(tmpdir(), 'tusita-trial-'))
  : resolve(process.env.TUSITA_DATA || fileURLToPath(new URL('../data', import.meta.url)))
if (process.argv.includes('--reset')) {
  const store = openStore(dir, true)
  console.log('已清除登入與連線授權。owner 新密碼', store.password)
  store.close()
  process.exit(0)
}
const port = tunnel ? 0 : Number(process.env.PORT || (demo ? 4311 : 4310))
const stableCallback = 'https://chatgpt.com/connector_platform_oauth_redirect'
const { app, store, origin, attachTunnel } = await createHub({
  dir, demo, tunnel, publicOrigin: temporary ? undefined : process.env.TUSITA_ORIGIN,
  redirects: demo ? [] : (process.env.TUSITA_REDIRECTS || (tunnel ? stableCallback : '')).split(',').map(v => v.trim()).filter(Boolean)
})
const clients = []
let remote
let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  for (const close of clients) close()
  remote?.stop()
  await app.close()
  if (temporary) rmSync(dir, { recursive: true, force: true })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

try {
  await app.listen({ host: '127.0.0.1', port })
  if (tunnel) {
    console.log('即將透過 Cloudflare 暫時公開獨立測試站。請只用虛構內容，按 Ctrl+C 結束並清除暫存資料。')
    remote = startTunnel(app.server.address().port, () => {
      console.error('測試隧道已中斷，正在關閉服務。')
      shutdown()
    })
    attachTunnel(await remote.url)
    console.log('自訂 MCP 網址', origin() + '/mcp')
  }
} catch (err) {
  console.error(err.message)
  if (store.password && !temporary) console.error('首次啟動密碼，請私下保存', store.password)
  await shutdown()
  process.exit(1)
}
if (demo) {
  store.run("UPDATE users SET enabled=1 WHERE id='dot2'")
  store.run("INSERT INTO topics(name) VALUES('靈感筆記'),('連線測試')")
  // Seed only the disposable demonstration database, through a real owner login.
  const headers = { 'content-type': 'application/json', origin: origin() }
  const login = await fetch(origin() + '/api/login', {
    method: 'POST', headers, body: JSON.stringify({ username: 'owner', password: store.password })
  })
  headers.cookie = login.headers.get('set-cookie').split(';')[0]
  await fetch(origin() + '/api/messages', { method: 'POST', headers, body: JSON.stringify({
    topic: 1, request_id: randomUUID(), relay: 'dot1', text: '請把接力詞「月光」傳給下一位，再跟我確認。'
  }) })
  await fetch(origin() + '/api/logout', { method: 'POST', headers, body: '{}' })
  for (const slot of slots) clients.push(connectSeat({ origin: origin(), token: store.issue(slot), answer: sampleReply }))
  console.log('Tusita v0.1 · 兩個模擬席位，正常關閉後清除資料。')
  console.log('本機試用連結（含臨時密碼，請勿分享）', origin() + '/#demo=' + store.password)
} else {
  console.log('Tusita v0.1', origin(), '· 帳號 owner')
  if (store.password) console.log('首次啟動密碼，請私下保存', store.password)
}
