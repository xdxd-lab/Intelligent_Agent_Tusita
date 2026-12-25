import assert from 'node:assert/strict'
import {webcrypto} from 'node:crypto'
import {withLocalWorker} from './local-worker.mjs'

const encoder = new TextEncoder()
const b64url = value => Buffer.from(value).toString('base64url')
async function token(privateKey, claims) {
  const head = b64url(JSON.stringify({alg:'RS256', typ:'JWT'}))
  const body = b64url(JSON.stringify(claims))
  const input = `${head}.${body}`
  const sig = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, encoder.encode(input))
  return `${input}.${b64url(sig)}`
}

const {privateKey, publicKey} = await webcrypto.subtle.generateKey(
  {name:'RSASSA-PKCS1-v1_5', modulusLength:2048, publicExponent:new Uint8Array([1,0,1]), hash:'SHA-256'},
  true, ['sign','verify'])
const publicJwk = JSON.stringify(await webcrypto.subtle.exportKey('jwk', publicKey))
const issuer = 'https://issuer.probe.invalid'
const audience = 'https://probe.probe.invalid'
const subjectA = 'probe-smoke-a'
const subjectB = 'probe-smoke-b'
const vars = [
  `ISSUER:${issuer}`, `AUDIENCE:${audience}`, `SUBJECT_A:${subjectA}`, `SUBJECT_B:${subjectB}`,
  `PUBLIC_JWK:${publicJwk}`,
]

await withLocalWorker({
  config:'probe/wrangler.jsonc',
  database:'tusita-probe-local',
  files:['probe/schema.sql','probe/events.sql','probe/dialogue.sql'],
  vars,
  ready:async base => (await fetch(base+'/mcp',{
    method:'POST', redirect:'error', headers:{'content-type':'application/json'},
    body:'{}', signal:AbortSignal.timeout(2000)
  })).status === 401
}, async base => {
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
  console.log('probe smoke passed: local D1 schema, JWT rejection, dialogue transport guard, authenticated write and cross-identity read')
})
