import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { fixture } from './fixture.mjs'
import { secret } from '../src/store.mjs'

test('discovery, redirect allowlist, denied consent, S256 and resource binding', async t => {
  const { ok, request, origin, grant, rpc } = await fixture(t)
  const protectedInfo = await ok('/.well-known/oauth-protected-resource/mcp', undefined, null)
  assert.equal(protectedInfo.resource, origin + '/mcp')
  assert.deepEqual((await ok('/.well-known/oauth-authorization-server')).code_challenge_methods_supported, ['S256'])
  const invalid = await request('/oauth/register', { redirect_uris: ['https://example.org/fake'] }, null)
  assert.equal(invalid.status, 400)
  const missing = await rpc('get_profile', {}, null)
  assert.equal(missing.status, 401)
  assert.match(missing.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/)
  const { form, query, redeem } = await grant('dot1')
  const denied = await ok('/api/consent', { query, slot: 'dot1', allow: false })
  assert.equal(new URL(denied.redirect).searchParams.get('error'), 'access_denied')
  assert.equal((await request('/api/consent', { query: { ...query, code_challenge_method: 'plain' }, slot: 'dot1', allow: true })).status, 400)
  for (const change of [{ code_verifier: secret() }, { resource: 'https://example.org/mcp' }, { redirect_uri: origin }]) {
    assert.equal((await request('/oauth/token', new URLSearchParams({ ...form, ...change }), null)).status, 400)
  }
  await redeem(form)
  assert.equal((await request('/oauth/token', new URLSearchParams(form), null)).status, 400)
})

test('refresh rotation, replay invalidates family, scope and REST isolation', async t => {
  const { grant, request, rpc, seat } = await fixture(t)
  const token = await seat('dot1')
  const { form, redeem } = await grant('dot1', 'chat.read', 'client_secret_post')
  const first = await redeem(form)
  assert.equal((await rpc('send_message', {}, first.access_token)).status, 403)
  assert.equal((await request('/api/topics', undefined, first.access_token)).status, 401)
  assert.equal((await rpc('get_profile', {}, token)).status, 401)
  const input = { grant_type: 'refresh_token', refresh_token: first.refresh_token,
    client_id: form.client_id, client_secret: form.client_secret }
  const renewed = await redeem(input)
  assert.notEqual(renewed.refresh_token, first.refresh_token)
  assert.equal((await rpc('get_profile', {}, first.access_token)).status, 401)
  assert.equal((await rpc('get_profile', {}, renewed.access_token)).status, 200)
  assert.equal((await request('/oauth/token', new URLSearchParams(input), null)).status, 400)
  assert.equal((await rpc('get_profile', {}, renewed.access_token)).status, 401)
})

test('official MCP SDK connects two distinct OAuth profiles, reads attachments and replies A-B-A', async t => {
  const { origin, grant, ok, send, respond, rpc } = await fixture(t)
  await ok('/api/seats', { slot: 'dot2', action: 'enable' })
  const clients = [], profiles = [], tokens = []
  for (const slot of ['dot1','dot2']) {
    const { form, redeem } = await grant(slot)
    const { access_token } = await redeem(form)
    tokens.push(access_token)
    const client = new Client({ name: 'test-' + slot, version: '0.1.0' })
    clients.push(client)
    t.after(() => client.close())
    const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
      requestInit: { headers: { authorization: 'Bearer ' + access_token } }
    })
    await client.connect(transport)
    const { tools } = await client.listTools()
    assert.equal(tools.length, 7)
    assert.equal(tools.find(t => t.name === 'send_message').annotations.readOnlyHint, false)
    assert.equal(tools.find(t => t.name === 'get_profile')._meta['openai/profile'], true)
    const profile = await client.callTool({ name: 'get_profile', arguments: {} })
    assert.equal(profile.structuredContent.name, slot)
    profiles.push(profile.structuredContent.id)
  }
  assert.notEqual(profiles[0], profiles[1])
  await send('接力', { relay: 'dot1' })
  const file = await clients[0].callTool({ name: 'upload_attachment', arguments: {
    name: 'test.txt', data: Buffer.from('你好').toString('base64')
  } })
  const fileId = file.structuredContent.id
  for (const index of [0, 1, 0]) {
    const client = clients[index]
    const { structuredContent } = await client.callTool({ name: 'check_inbox', arguments: {} })
    const [job] = structuredContent.jobs
    const payload = respond(job, job.step === 0 ? { attachments: [fileId] } : {})
    const result = await client.callTool({ name: 'send_message', arguments: payload })
    assert.ok(result.structuredContent?.message, result.content[0].text)
    if (index === 1) {
      const download = await client.callTool({ name: 'read_attachment', arguments: { id: fileId } })
      assert.equal(download.content[0].text, '你好')
    }
  }
  assert.equal((await ok('/api/runs?topic=1')).runs[0].state, 'done')
  assert.equal((await clients[0].callTool({ name: 'read_messages', arguments: { topic: 1, since: 1 } })).structuredContent.messages.length, 3)
  await ok('/api/seats', { slot: 'dot2', action: 'disable' })
  assert.equal((await rpc('get_profile', {}, tokens[1])).status, 401)
  assert.equal((await rpc('get_profile', {}, tokens[0])).status, 200)
})

test('client_secret_basic, same-seat relinking, strict tool input and single-use codes', async t => {
  const { grant, request, rpc, ok } = await fixture(t)
  const { form } = await grant('dot1', 'chat.read chat.reply', 'client_secret_basic')
  const { client_secret, client_id, ...data } = form
  const header = { authorization: 'Basic ' + Buffer.from(client_id + ':' + client_secret).toString('base64') }
  assert.equal((await request('/oauth/token', new URLSearchParams(form), null)).status, 401)
  const first = await ok('/oauth/token', new URLSearchParams(data), null, header)
  const bad = await (await rpc('get_profile', { author: 'owner' }, first.access_token)).json()
  assert.ok(bad.result?.isError || bad.error)
  const id = (await (await rpc('get_profile', {}, first.access_token)).json()).result.structuredContent.id
  const next = await grant('dot1')
  const second = await next.redeem(next.form)
  assert.equal((await rpc('get_profile', {}, first.access_token)).status, 401)
  assert.equal((await (await rpc('get_profile', {}, second.access_token)).json()).result.structuredContent.id, id)
})
