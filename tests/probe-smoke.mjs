import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {createServer} from 'node:net'
import {webcrypto} from 'node:crypto'

const root = resolve(new URL('..', import.meta.url).pathname)
const config = join(root, 'probe/wrangler.jsonc')
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js')
const encoder = new TextEncoder()
const temp = await mkdtemp(join(tmpdir(), 'tusita-probe-smoke-'))
const persist = join(temp, 'state')
let server
let serverOutput = ''

function portAvailable() {
  return new Promise((resolvePort, reject) => {
    const socket = createServer()
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', () => {
      const {port} = socket.address()
      socket.close(error => error ? reject(error) : resolvePort(port))
    })
  })
}

function run(args, {capture = false} = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [wrangler, ...args], {
      cwd: root,
      env: {
        ...process.env,
        HOME: temp,
        XDG_CONFIG_HOME: join(temp, 'config'),
        XDG_CACHE_HOME: join(temp, 'cache'),
        CLOUDFLARE_TELEMETRY: '0',
        WRANGLER_SEND_METRICS: 'false',
        WRANGLER_DISABLE_UPDATE_CHECK: 'true',
        WRANGLER_HIDE_BANNER: 'true',
        WRANGLER_WRITE_LOGS: 'false',
        WRANGLER_LOG_PATH: join(temp, 'logs'),
        CLOUDFLARE_CF_FETCH_ENABLED: 'false',
        NO_UPDATE_NOTIFIER: '1',
      },
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    if (!capture) {
      child.once('error', reject)
      child.once('exit', (code, signal) => code === 0
        ? resolveRun()
        : reject(Error(`wrangler exited (${signal ?? code})`)))
      return
    }
    let output = ''
    child.stdout.on('data', chunk => { output += chunk.toString(); serverOutput = output })
    child.stderr.on('data', chunk => { output += chunk.toString(); serverOutput = output })
    child.once('error', reject)
    child.once('exit', (code, signal) => resolveRun({code, signal, output}))
    server = child
  })
}

const b64url = value => Buffer.from(value).toString('base64url')
async function token(privateKey, claims) {
  const head = b64url(JSON.stringify({alg:'RS256', typ:'JWT'}))
  const body = b64url(JSON.stringify(claims))
  const input = `${head}.${body}`
  const sig = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, encoder.encode(input))
  return `${input}.${b64url(sig)}`
}

async function waitForWorker(url, proc) {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw Error(`wrangler dev exited before becoming ready: ${serverOutput}`)
    try {
      const response = await fetch(`${url}/mcp`, {method:'POST', redirect:'error', headers:{'content-type':'application/json'}, body:'{}'})
      if (response.status === 401) return
    } catch {}
    await new Promise(resolveWait => setTimeout(resolveWait, 250))
  }
  throw Error('wrangler dev did not become ready on loopback')
}

try {
  const {privateKey, publicKey} = await webcrypto.subtle.generateKey(
    {name:'RSASSA-PKCS1-v1_5', modulusLength:2048, publicExponent:new Uint8Array([1,0,1]), hash:'SHA-256'},
    true, ['sign','verify'])
  const publicJwk = JSON.stringify(await webcrypto.subtle.exportKey('jwk', publicKey))
  const issuer = 'https://issuer.probe.invalid'
  const audience = 'https://probe.probe.invalid'
  const subjectA = 'probe-smoke-a'
  const subjectB = 'probe-smoke-b'
  const common = ['--config', config, '--local', '--persist-to', persist]
  for (const file of ['probe/schema.sql', 'probe/events.sql', 'probe/dialogue.sql']) {
    const result = await run(['d1', 'execute', 'tusita-probe-local', ...common, '--file', file], {capture:true})
    assert.equal(result.code, 0, `local D1 schema failed: ${result.output}`)
  }

  const port = await portAvailable()
  const vars = [
    `ISSUER:${issuer}`, `AUDIENCE:${audience}`, `SUBJECT_A:${subjectA}`, `SUBJECT_B:${subjectB}`,
    `PUBLIC_JWK:${publicJwk}`,
  ]
  const args = ['dev', '--config', config, '--local', '--persist-to', persist,
    '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0']
  for (const value of vars) args.push('--var', value)
  const running = run(args, {capture:true})
  // run() resolves only when the server exits; it exposes the child immediately.
  const proc = server
  const base = `http://127.0.0.1:${port}`
  await waitForWorker(base, proc)
  const now = Math.floor(Date.now() / 1000)
  const makeCall = async (who, method, params, overrides = {}) => {
    const sub = who === 'A' ? subjectA : subjectB
    const jwt = await token(privateKey, {iss:issuer, aud:audience, sub, scope:'probe:read probe:write',
      iat:now, exp:now + 300, ...overrides})
    return fetch(`${base}/mcp`, {method:'POST', redirect:'error', headers:{'content-type':'application/json', authorization:`Bearer ${jwt}`},
      body:JSON.stringify({jsonrpc:'2.0', id:'smoke', method, params})})
  }
  const readArgs = {name:'read_probe', arguments:{room_id:'probe'}}
  const writeArgs = (code, request_id) => ({name:'write_probe', arguments:{room_id:'probe', code, request_id}})

  const unauthorized = await fetch(`${base}/mcp`, {method:'POST', redirect:'error', headers:{'content-type':'application/json'}, body:'{}'})
  assert.equal(unauthorized.status, 401, 'missing JWT must be rejected')
  const bad = await makeCall('A', 'tools/call', readArgs, {iss:'https://wrong.probe.invalid'})
  assert.equal(bad.status, 401, 'wrong issuer must be rejected')
  const events = await makeCall('A', 'events/list', {})
  assert.equal(events.status, 200, 'authenticated events/list must be accepted')
  const catalog = (await events.json()).result.events
  assert.ok(catalog.some(item => item.name === 'probe.test'))
  assert.ok(catalog.some(item => item.name === 'dialogue.message'))
  const dialogue = await makeCall('A', 'tools/call', {
    name:'start_dialogue', arguments:{body:'本機測試',request_id:'offline'},
  })
  assert.equal(dialogue.status, 503, 'no transport must disable dialogue writes')

  const write = await makeCall('A', 'tools/call', writeArgs('TEST-1234ABCD', 'smoke-write'))
  assert.equal(write.status, 200, 'valid JWT write must be accepted')
  const writeJson = await write.json()
  const saved = JSON.parse(writeJson.result.content[0].text)
  assert.equal(saved.duplicate, false)

  const read = await makeCall('B', 'tools/call', readArgs)
  assert.equal(read.status, 200, 'valid JWT read must be accepted')
  const readJson = await read.json()
  assert.deepEqual(JSON.parse(readJson.result.content[0].text), {
    actor:'B', messages:[{id:saved.id, actor:'A', code:'TEST-1234ABCD'}],
  })
  console.log('probe smoke passed: local D1 schema, JWT rejection, authenticated write and cross-identity read')
  server.kill('SIGTERM')
  const stopped = await running
  if (stopped.code !== 0 && stopped.signal !== 'SIGTERM') throw Error(`wrangler dev shutdown failed (${stopped.signal ?? stopped.code})`)
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM')
    await new Promise(resolveExit => server.once('exit', resolveExit))
  }
  await rm(temp, {recursive:true, force:true})
}
