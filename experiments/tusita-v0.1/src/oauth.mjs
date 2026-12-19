import { timingSafeEqual } from 'node:crypto'
import { check, secret, digest, day, slots } from './store.mjs'

const grants = ['authorization_code', 'refresh_token']
const methods = ['none', 'client_secret_post', 'client_secret_basic']
const permissions = ['chat.read', 'chat.reply']
const scopes = [...permissions, 'offline_access']
const accessTTL = 3600
const same = (hash, value) => typeof value === 'string' &&
  timingSafeEqual(Buffer.from(hash), Buffer.from(digest(value)))

export function setupOAuth(app, { store, origin, redirects, owner, accessPage, broadcast }) {
  const { one, run, atomic, active } = store
  const resource = () => origin() + '/mcp'
  const protectedInfo = async () => ({
    resource: resource(), resource_name: 'Tusita v0.1', authorization_servers: [origin()],
    bearer_methods_supported: ['header'], scopes_supported: permissions
  })
  app.get('/.well-known/oauth-protected-resource/mcp', protectedInfo)
  app.get('/.well-known/oauth-protected-resource', protectedInfo)
  app.get('/.well-known/oauth-authorization-server', async () => ({
    issuer: origin(), authorization_endpoint: origin() + '/oauth/authorize',
    registration_endpoint: origin() + '/oauth/register', token_endpoint: origin() + '/oauth/token',
    scopes_supported: scopes, response_types_supported: ['code'], grant_types_supported: grants,
    token_endpoint_auth_methods_supported: methods, code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true
  }))
  function client(id) {
    if (typeof id !== 'string') return
    const row = one('SELECT * FROM clients WHERE id=?', id)
    if (row && redirects.includes(row.redirect)) return row
  }
  app.post('/oauth/register', { config: { rateLimit: { max: 12, timeWindow: 60000 } } }, async (req, reply) => {
    const { redirect_uris: urls, token_endpoint_auth_method: method = 'client_secret_basic',
      grant_types = grants, response_types = ['code'] } = req.body ?? {}
    if (!Array.isArray(urls) || urls.length !== 1 || !redirects.includes(urls[0])) {
      return reply.code(400).send({ error: 'invalid_redirect_uri' })
    }
    if (!methods.includes(method) || !Array.isArray(grant_types) ||
      !grant_types.includes('authorization_code') || !grant_types.every(g => grants.includes(g)) ||
      !Array.isArray(response_types) || response_types.length !== 1 || response_types[0] !== 'code') {
      return reply.code(400).send({ error: 'invalid_client_metadata' })
    }
    check(one('SELECT COUNT(*) n FROM clients').n < 500, 429, '註冊數已滿')
    const id = secret()
    const password = method === 'none' ? null : secret()
    run('INSERT INTO clients VALUES(?,?,?,?,?)', id, urls[0], method, password && digest(password), Date.now())
    return reply.code(201).send({
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: urls,
      token_endpoint_auth_method: method, response_types, grant_types,
      ...(password ? { client_secret: password, client_secret_expires_at: 0 } : {})
    })
  })
  function validate(query) {
    const { client_id, redirect_uri, response_type, state, resource: audience, code_challenge_method,
      code_challenge, scope = permissions.join(' ') } = query ?? {}
    check(client(client_id)?.redirect === redirect_uri && typeof redirect_uri === 'string', 400, '連接器未註冊或回呼網址不符')
    check(response_type === 'code' && audience === resource(), 400, '資源網址或授權模式錯誤')
    check(code_challenge_method === 'S256' && typeof code_challenge === 'string' &&
      /^[\w-]{43}$/.test(code_challenge), 400, '需要 PKCE S256')
    check(typeof state === 'string' && state.length > 0 && state.length <= 2048, 400, '缺少有效的 state')
    check(typeof scope === 'string' && scope.split(' ').every(x => scopes.includes(x)) &&
      scope.split(' ').includes('chat.read'), 400, '範圍須含 chat.read')
    return { client_id, redirect_uri, state, scope, code_challenge }
  }
  app.get('/oauth/authorize', async (req, reply) => {
    validate(req.query)
    return accessPage(reply)
  })
  app.post('/api/consent', { preHandler: owner }, async (req) => {
    const { slot, query, allow } = req.body ?? {}
    const { client_id, redirect_uri, state, scope, code_challenge } = validate(query)
    const url = new URL(redirect_uri)
    url.searchParams.set('iss', origin())
    url.searchParams.set('state', state)
    if (allow === true) {
      check(active(slot), 400, '席位未啟用')
      const code = secret()
      run('INSERT INTO codes VALUES(?,?,?,?,?,?,?)', digest(code), slot, client_id,
        code_challenge, scope, resource(), Date.now() + 120000)
      url.searchParams.set('code', code)
    } else url.searchParams.set('error', 'access_denied')
    return { redirect: url.href }
  })

  function authenticateClient(req) {
    const b = req.body ?? {}
    if (req.headers.authorization) {
      const basic = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(req.headers.authorization)
      if (!basic || b.client_secret) return
      const [id, value, extra] = Buffer.from(basic[1], 'base64').toString().split(':')
      const row = client(id)
      if (extra === undefined && (!b.client_id || b.client_id === id) &&
          row?.method === 'client_secret_basic' && same(row.secret_hash, value)) return row
      return
    }
    const row = client(b.client_id)
    if (row?.method === 'none' && !b.client_secret) return row
    if (row?.method === 'client_secret_post' && same(row.secret_hash, b.client_secret)) return row
  }
  function mint(row, family = secret()) {
    const access_token = secret(), refresh_token = secret()
    const now = Date.now()
    for (const [value, kind, lifetime] of [[access_token, 'access', accessTTL * 1000], [refresh_token, 'refresh', 30 * day]]) {
      run(`INSERT INTO tokens(hash,kind,family,slot,client,scope,resource,expires) VALUES(?,?,?,?,?,?,?,?)`,
        digest(value), kind, family, row.slot, row.client, row.scope, row.resource, now + lifetime)
    }
    return { access_token, refresh_token, token_type: 'Bearer', expires_in: accessTTL, scope: row.scope }
  }
  app.post('/oauth/token', async (req, reply) => {
    const c = authenticateClient(req)
    if (!c) return reply.code(401).send({ error: 'invalid_client' })
    const b = req.body
    if (!grants.includes(b.grant_type)) return reply.code(400).send({ error: 'unsupported_grant_type' })
    const result = atomic(() => {
      const refresh = b.grant_type === 'refresh_token'
      const submitted = refresh ? b.refresh_token : b.code
      if (typeof submitted !== 'string') return
      const hash = digest(submitted)
      const row = refresh
        ? one("SELECT * FROM tokens WHERE hash=? AND kind='refresh'", hash)
        : one('SELECT * FROM codes WHERE hash=?', hash)
      if (!row || row.client !== c.id || row.expires <= Date.now() || !active(row.slot) ||
        row.resource !== resource() || (b.resource !== undefined && b.resource !== row.resource)) return
      if (refresh) {
        if (row.used) {
          // A reused refresh credential invalidates its entire chain, including the newest grant.
          run('DELETE FROM tokens WHERE family=?', row.family)
          return
        }
        if (b.scope !== undefined && b.scope !== row.scope) return
        run("UPDATE tokens SET used=1 WHERE family=? AND (hash=? OR kind='access')", row.family, hash)
        return mint(row, row.family)
      }
      if (b.redirect_uri !== c.redirect || b.resource !== row.resource || typeof b.code_verifier !== 'string' ||
          !/^[\w.~-]{43,128}$/.test(b.code_verifier) || !same(row.challenge, b.code_verifier)) return
      run('DELETE FROM codes WHERE hash=?', hash)
      // One active MCP connection per seat. Re-linking it retires the previous connection.
      run('DELETE FROM tokens WHERE slot=?', row.slot)
      return mint(row)
    })
    if (!result) return reply.code(400).send({ error: 'invalid_grant' })
    broadcast({ type: 'seats' })
    return result
  })
  function identify(req, reply, write) {
    const bearer = /^Bearer ([\w-]+)$/i.exec(req.headers.authorization ?? '')
    const row = bearer && one(`SELECT * FROM tokens WHERE hash=? AND kind='access' AND used=0
      AND resource=? AND expires>?`, digest(bearer[1]), resource(), Date.now())
    const valid = row && slots.includes(row.slot) && active(row.slot) && client(row.client)
    const required = write ? permissions : ['chat.read']
    if (!valid || !required.every(s => row.scope.split(' ').includes(s))) {
      const error = valid ? 'insufficient_scope' : 'invalid_token'
      reply.header('WWW-Authenticate', `Bearer resource_metadata="${origin()}/.well-known/oauth-protected-resource/mcp", scope="${required.join(' ')}", error="${error}"`)
      throw Object.assign(new Error(error), { statusCode: valid ? 403 : 401 })
    }
    return row.slot
  }
  return identify
}
