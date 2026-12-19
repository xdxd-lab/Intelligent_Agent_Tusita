import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { fixture, callback } from './fixture.mjs'
import { createHub } from '../src/hub.mjs'
import { quickUrl, startTunnel } from '../src/tunnel.mjs'
import { openStore } from '../src/store.mjs'

test('a clean restart preserves the next turn and the original receipt, reset retires credentials', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tusita-restart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let token, payload, id, next
  await t.test('before restart', async sub => {
    const ctx = await fixture(sub, { dir })
    token = await ctx.seat('dot1')
    next = await ctx.seat('dot2')
    await ctx.send('test', { relay: 'dot1' })
    payload = ctx.respond((await ctx.inbox(token))[0])
    id = (await ctx.ok('/api/messages', payload, token)).message.id
  })
  await t.test('after restart', async sub => {
    const ctx = await fixture(sub, { dir, login: false })
    assert.equal(ctx.store.password, undefined)
    assert.equal((await ctx.inbox(next))[0].last, id)
    assert.equal((await ctx.ok('/api/messages', payload, token)).duplicate, true)
    assert.equal((await ctx.ok('/api/messages?topic=1', undefined, next)).messages.length, 2)
  })
  const reset = openStore(dir, true)
  try {
    assert.ok(reset.password)
    assert.equal(reset.one('SELECT count(*) n FROM sessions').n, 0)
    assert.equal(reset.one('SELECT count(*) n FROM users WHERE api IS NOT NULL').n, 0)
    assert.equal(reset.one('SELECT count(*) n FROM messages').n, 2)
  } finally { reset.close() }
})

test('the tunnel command accepts only a complete hostname and closes with its child, no real network', async () => {
  assert.equal(quickUrl('https://fake.trycloudflare.com.example.org'), undefined)
  const child = Object.assign(new EventEmitter(), {
    stderr: new PassThrough(), stdout: new PassThrough(), kill() {}, exitCode: null
  })
  let exited = false
  const remote = startTunnel(4310, () => { exited = true }, (executable, args, opts) => {
    assert.equal(executable, 'cloudflared')
    assert.equal(args.at(-1), 'http://127.0.0.1:4310')
    assert.equal(opts.shell, false)
    return child
  })
  child.stderr.write('  | https://demo-tes')
  child.stderr.write('t.trycloudflare.com  |\n')
  assert.equal(await remote.url, 'https://demo-test.trycloudflare.com')
  child.emit('exit')
  assert.ok(exited)
})

test('remote mode fails closed before activation and binds host, issuer, cookie and callback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tusita-fake-'))
  const { app, store, attachTunnel } = await createHub({ dir, tunnel: true, redirects: [callback] })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const host = 'demo-test.trycloudflare.com'
  const origin = 'https://' + host
  const meta = () => app.inject({ url: '/.well-known/oauth-authorization-server', headers: { host } })
  assert.equal((await meta()).statusCode, 503)
  assert.throws(() => attachTunnel('http://example.org'))
  attachTunnel(origin)
  assert.equal((await meta()).json().issuer, origin)
  assert.equal((await app.inject({ url: '/', headers: { host: 'other.example.org' } })).statusCode, 403)
  const res = await app.inject({ method: 'POST', url: '/api/login', headers: { host, origin },
    payload: { username: 'owner', password: store.password } })
  assert.equal(res.statusCode, 200)
  assert.match(res.headers['set-cookie'], /^__Host-tusita=.*HttpOnly.*Secure/)
  assert.throws(() => attachTunnel('https://other.trycloudflare.com'))
})
