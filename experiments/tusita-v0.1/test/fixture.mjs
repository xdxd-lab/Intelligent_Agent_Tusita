import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHub } from '../src/hub.mjs'
import { secret, digest } from '../src/store.mjs'

export const callback = 'https://example.org/test/callback'

export async function fixture(t, { dir, login = true } = {}) {
  const path = dir || mkdtempSync(join(tmpdir(), 'trial-test-'))
  const { app, store, origin } = await createHub({ dir: path, redirects: [callback] })
  await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    if (!dir) rmSync(path, { recursive: true, force: true })
  })
  let cookie
  async function request(path, body, auth = 'owner', extra = {}) {
    const headers = {}
    if (auth === 'owner') {
      if (cookie) headers.cookie = cookie
      headers.origin = origin()
    } else if (auth) headers.authorization = 'Bearer ' + auth
    if (body !== undefined && !(body instanceof FormData || body instanceof URLSearchParams)) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(body)
    }
    return fetch(origin() + path, {
      method: body === undefined ? 'GET' : 'POST', headers: { ...headers, ...extra }, body
    })
  }
  async function ok(...args) {
    const res = await request(...args)
    const result = await res.json()
    assert.ok(res.ok, String(res.status) + ' ' + JSON.stringify(result.error))
    return result
  }
  if (login) {
    const res = await request('/api/login', { username: 'owner', password: store.password })
    assert.equal(res.status, 200)
    cookie = res.headers.get('set-cookie').split(';')[0]
  }
  const send = (text, other = {}) => ok('/api/messages', { topic: 1, text, request_id: randomUUID(), ...other })
  const seat = async slot => {
    if (slot === 'dot2') await ok('/api/seats', { slot, action: 'enable' })
    return (await ok('/api/seats', { slot, action: 'issue' })).token
  }
  const inbox = async token => (await ok('/api/inbox', undefined, token)).jobs
  const respond = (job, extra = {}) => ({
    run: job.id, reply_to: job.last, topic: job.topic, text: '收到 @Dot2 @Dot1', request_id: job.request_id, ...extra
  })
  async function grant(slot, scope = 'chat.read chat.reply', method = 'none') {
    const registration = await ok('/oauth/register', { redirect_uris: [callback], token_endpoint_auth_method: method }, null)
    const { client_id, client_secret } = registration
    const code_verifier = secret(), state = secret(), resource = origin() + '/mcp'
    const query = {
      response_type: 'code', client_id, redirect_uri: callback, state, scope, resource,
      code_challenge_method: 'S256', code_challenge: digest(code_verifier)
    }
    assert.equal((await request('/oauth/authorize?' + new URLSearchParams(query), undefined, null)).status, 200)
    const consent = await ok('/api/consent', { query, slot, allow: true })
    const params = new URL(consent.redirect).searchParams
    assert.equal(params.get('iss'), origin())
    assert.equal(params.get('state'), state)
    const form = {
      grant_type: 'authorization_code', code: params.get('code'), redirect_uri: callback, client_id, resource, code_verifier
    }
    if (client_secret) form.client_secret = client_secret
    const redeem = data => ok('/oauth/token', new URLSearchParams(data), null)
    return { redeem, form, query }
  }
  function rpc(name, args, token) {
    return request('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      token, { accept: 'application/json, text/event-stream' })
  }
  return { app, store, origin: origin(), request, ok, send, seat, inbox, respond, grant, rpc, cookie }
}
