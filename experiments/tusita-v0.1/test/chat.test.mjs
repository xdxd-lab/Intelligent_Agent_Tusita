import { test } from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { mentions } from '../src/chat.mjs'
import { connectSeat } from '../src/bridge.mjs'

test('owner cookie, origin, bearer separation and forbidden author fields', async t => {
  const { request, seat, cookie } = await fixture(t)
  const token = await seat('dot1')
  assert.match(cookie, /^tusita=/)
  for (const path of ['/api/messages?topic=1','/api/me','/api/topics','/api/inbox','/api/seats']) {
    assert.equal((await request(path, undefined, null)).status, 401)
  }
  assert.equal((await request('/api/seats', undefined, token)).status, 403)
  assert.equal((await request('/api/topics', { name: 'x' }, token)).status, 403)
  assert.equal((await request('/api/topics', { name: 'x' }, 'owner', { origin: 'https://elsewhere.test' })).status, 403)
  assert.equal((await request('/api/messages', { topic: 1, author: 'dot2', text: 'hi', request_id: 'a' })).status, 400)
  assert.equal((await request('/api/messages', { topic: 1, text: 'hi', request_id: 'b' }, token)).status, 400)
  assert.equal((await request('/api/logout', {})).status, 200)
  assert.equal((await request('/api/me')).status, 401)
})

test('recognise mentions in prose only', () => {
  assert.deepEqual(mentions('`@Dot1`\n> @Dot2\n```js\n@Dot1\n```\nme@dot1.com @dot10 \\@dot2'), [])
  assert.deepEqual(mentions('請@Dot1回覆 @dot2！ @DOT1'), ['dot1', 'dot2'])
})

test('one or two independent replies, disabled seats, no bot loops', async t => {
  const { send, request, seat, inbox, respond, ok } = await fixture(t)
  const a = await seat('dot1')
  await send('@Dot1 ping')
  assert.equal((await request('/api/messages', { topic: 1, text: '@Dot2', request_id: 'new' })).status, 409)
  await ok('/api/messages', respond((await inbox(a))[0]), a)
  assert.deepEqual(await inbox(a), [])
  const b = await seat('dot2')
  await send('@Dot2 @Dot1')
  for (const token of [a, b]) {
    const jobs = await inbox(token)
    assert.equal(jobs.length, 1)
    await ok('/api/messages', respond(jobs[0]), token)
  }
  assert.equal((await ok('/api/runs?topic=1')).runs.filter(r => r.state === 'done').length, 3)
})

for (const first of ['dot1','dot2']) {
  test('bounded relay from ' + first + ', wrong actor, wrong parent, concurrent retries and no fourth turn', async t => {
    const { send, seat, inbox, respond, request, ok } = await fixture(t)
    const keys = { dot1: await seat('dot1'), dot2: await seat('dot2') }
    const second = first === 'dot1' ? 'dot2' : 'dot1'
    const { message: root } = await send('接力', { relay: first })
    let last = root
    for (const actor of [first, second, first]) {
      const [job] = await inbox(keys[actor])
      const wrong = keys[actor === first ? second : first]
      assert.equal(job.last, last.id)
      const payload = respond(job)
      assert.equal((await request('/api/messages', payload, wrong)).status, 403)
      assert.equal((await request('/api/messages', { ...payload, reply_to: 999 }, keys[actor])).status, 409)
      const batch = await Promise.all(Array.from({ length: 6 }, () => ok('/api/messages', payload, keys[actor])))
      assert.equal(batch.filter(r => !r.duplicate).length, 1)
      assert.equal((await request('/api/messages', { ...payload, text: 'changed' }, keys[actor])).status, 409)
      last = batch[0].message
      assert.equal(last.author, actor)
    }
    const [job] = (await ok('/api/runs?topic=1')).runs
    assert.equal(job.state, 'done')
    assert.equal((await request('/api/messages', respond(job, { request_id: 'fourth' }), keys[second])).status, 409)
    assert.equal((await ok('/api/messages?topic=1')).messages.length, 4)
  })
}

test('manual stop, timeout and late retries never complete a new job', async t => {
  const { ok, send, seat, inbox, respond, request, store } = await fixture(t)
  const key = await seat('dot1')
  await send('@dot1')
  const [job] = await inbox(key)
  await ok('/api/stop', { run: job.id })
  await send('@dot1')
  assert.equal((await request('/api/messages', respond(job), key)).status, 409)
  assert.equal((await inbox(key)).length, 1)
  store.run('UPDATE runs SET expires=0')
  assert.deepEqual(await inbox(key), [])
  assert.equal((await ok('/api/runs?topic=1')).runs[0].state, 'expired')
})

test('per-topic cursors, full pages, backwards pagination and conflicting retries', async t => {
  const { ok, send, request } = await fixture(t)
  await ok('/api/topics', { name: '測試' })
  for (let i = 0; i < 12; i++) await send('編號' + i, { topic: i % 2 + 1, request_id: 'key' + i })
  const a = await ok('/api/messages?topic=1&since=0&limit=3')
  assert.deepEqual(a.messages.map(m => m.id), [1,3,5])
  assert.equal(a.more, true)
  const b = await ok('/api/messages?topic=1&since=' + a.cursor + '&limit=3')
  assert.equal(b.more, false)
  assert.deepEqual(b.messages.map(m => m.id), [7,9,11])
  assert.deepEqual((await ok('/api/messages?topic=1&before=7')).messages, a.messages)
  assert.equal((await request('/api/messages', { topic: 2, text: '編號0', request_id: 'key0' })).status, 409)
})

test('unpublished file isolation, atomic attachment binding, content type, UUID and symlink checks', async t => {
  const { ok, send, seat, request, store } = await fixture(t)
  const token = await seat('dot1')
  const form = new FormData()
  form.set('file', new Blob(['hello']), '../紀錄.txt')
  const f = await ok('/api/attachments', form)
  assert.equal(f.name, '紀錄.txt')
  const url = '/api/attachments/' + f.id
  assert.equal((await request(url, undefined, token)).status, 404)
  assert.equal((await request(url, undefined, null)).status, 401)
  assert.equal((await request('/api/attachments/..%2Ffile')).status, 400)
  await send('附件', { attachments: [f.id] })
  assert.equal(await (await request(url, undefined, token)).text(), 'hello')
  assert.equal((await request('/api/messages', { topic: 1, request_id: 'dup', text: 'again', attachments: [f.id] })).status, 400)
  assert.equal((await ok('/api/messages?topic=1')).messages.length, 1)
  form.set('file', new Blob(['<svg/>'], { type: 'image/png' }), 'picture.png')
  assert.equal((await request('/api/attachments', form)).status, 415)
  form.set('file', new Blob([Buffer.alloc(4194305)]), 'big.txt')
  assert.equal((await request('/api/attachments', form)).status, 413)
  const path = join(store.files, f.id)
  unlinkSync(path)
  symlinkSync(join(store.files, '../chat.sqlite'), path)
  assert.equal((await request(url)).status, 404)
})

test('push after commit and immediate socket revocation', { timeout: 8000 }, async t => {
  const { ok, origin, seat, send, request } = await fixture(t)
  const token = await seat('dot1')
  const ws = new WebSocket(origin.replace('http','ws') + '/api/live', { headers: { authorization: 'Bearer ' + token } })
  t.after(() => ws.terminate())
  assert.equal(JSON.parse((await once(ws, 'message'))[0]).type, 'ready')
  const received = once(ws, 'message')
  const sent = await send('同步')
  assert.deepEqual(JSON.parse((await received)[0]).message, sent.message)
  const closed = once(ws, 'close')
  await ok('/api/seats', { slot: 'dot1', action: 'revoke' })
  assert.equal((await closed)[0], 1008)
  assert.equal((await request('/api/me', undefined, token)).status, 401)
})

test('two separate REST / WS clients catch up on startup and expose failures', { timeout: 10000 }, async t => {
  const { ok, origin, seat, send } = await fixture(t)
  const a = await seat('dot1'), b = await seat('dot2')
  await send('先發後連', { relay: 'dot1' })
  const answer = async ({ job }) => {
    if (job.prompt.text === '@dot1 fail') throw Error('private details')
    return { text: '收 ' + job.last }
  }
  const stops = [a,b].map(token => connectSeat({ origin, token, answer, reconcileMs: 100 }))
  try {
    for (const state of ['done', 'failed']) {
      if (state === 'failed') await send('@dot1 fail')
      for (let i = 0; i < 50; i++) {
        if ((await ok('/api/runs?topic=1')).runs[0].state === state) break
        await delay(50)
      }
      assert.equal((await ok('/api/runs?topic=1')).runs[0].state, state)
    }
    const { messages } = await ok('/api/messages?topic=1')
    assert.equal(messages.length, 6)
    assert.doesNotMatch(messages.at(-1).text, /private/)
  } finally { stops.forEach(stop => stop()) }
})

test('websocket handshake rejects anonymous and cross-origin requests; rotation disconnects old token only', { timeout: 8000 }, async t => {
  const { origin, cookie, seat, request } = await fixture(t)
  function reject(headers) {
    return new Promise((resolve, fail) => {
      const ws = new WebSocket(origin.replace('http','ws') + '/api/live', { headers })
      ws.on('open', () => { ws.terminate(); fail(new Error('unexpectedly connected')) })
      ws.on('unexpected-response', (_, response) => { response.resume(); resolve(response.statusCode) })
      ws.on('error', fail)
    })
  }
  assert.equal(await reject({}), 401)
  assert.equal(await reject({ cookie, origin: 'https://example.org' }), 403)
  const first = await seat('dot1')
  const second = await seat('dot2')
  const replacement = await seat('dot1')
  assert.equal((await request('/api/me', undefined, first)).status, 401)
  assert.equal((await request('/api/me', undefined, second)).status, 200)
  assert.equal((await request('/api/me', undefined, replacement)).status, 200)
})

test('a waiting queue is recoverable in 10-job pages, multiple mentions in a single post trigger once', async t => {
  const { seat, send, ok, inbox, respond } = await fixture(t)
  const a = await seat('dot1')
  for (let n = 0; n < 12; n++) await send('@dot1 @DOT1 #' + n)
  const first = await inbox(a)
  assert.equal(first.length, 10)
  for (const job of first) await ok('/api/messages', respond(job), a)
  const remaining = await inbox(a)
  assert.deepEqual(remaining.map(job => job.root), [11,12])
  assert.equal((await ok('/api/runs?topic=1')).runs.length, 12)
})
