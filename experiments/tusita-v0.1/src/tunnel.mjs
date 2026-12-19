import { spawn } from 'node:child_process'
import { check } from './store.mjs'

export function quickUrl(line) {
  return /(?:^|\s)(https:\/\/[a-z0-9-]+\.trycloudflare\.com)\/?(?=\s|$)/.exec(line)?.[1]
}

// The caller has already bound its own loopback socket on an unused port.
export function startTunnel(port, onExit, launch = spawn) {
  check(Number.isInteger(port) && port > 0 && port <= 65535, 400, '測試埠錯誤')
  const child = launch('cloudflared', ['tunnel', '--url', 'http://127.0.0.1:' + port], {
    shell: false, stdio: ['ignore','pipe','pipe']
  })
  let closed = false, ready = false
  function stop() {
    closed = true
    if (child.exitCode === null && !child.killed) child.kill()
  }
  const url = new Promise((resolve, reject) => {
    function fail(message) {
      clearTimeout(timer)
      if (closed) return
      stop()
      if (ready) onExit()
      else reject(new Error(message))
    }
    const timer = setTimeout(() => fail('無法在 45 秒內建立測試隧道。'), 45000)
    for (const stream of [child.stderr, child.stdout]) {
      let pending = ''
      stream.setEncoding('utf8')
      stream.on('data', chunk => {
        if (closed || ready) return
        pending = (pending + chunk).slice(-8192)
        const lines = pending.split(/[\r\n]/)
        pending = lines.pop()
        for (const line of lines) {
          const address = quickUrl(line)
          if (!address) continue
          clearTimeout(timer)
          ready = true
          resolve(address)
          break
        }
      })
    }
    child.once('error', () => fail('找不到 cloudflared 或無法啟動，請先安裝並確認 PATH。'))
    child.once('exit', () => fail('測試隧道已結束，請檢查 cloudflared 設定與網路。'))
  })
  return { url, stop }
}
