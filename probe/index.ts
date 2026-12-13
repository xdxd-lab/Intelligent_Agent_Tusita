import {createAuthenticator, type IdentityConfig} from './auth.ts'

import {catalog, subscription, type EventEnv} from './events.ts'

type Env = IdentityConfig & EventEnv
type Message = {id:number; actor:string; code:string}

const room = {room_id:{type:'string', const:'probe'}}
const codePattern = '^TEST-[0-9A-F]{8}$'
const keyPattern = '^[a-zA-Z0-9_.:-]{1,80}$'
const fields = {...room, code:{type:'string', pattern:codePattern}, request_id:{type:'string', pattern:keyPattern}}
const schema = (properties:object) => ({
  type:'object', properties, required:Object.keys(properties), additionalProperties:false
})
const tools = [
  {name:'read_probe', description:'讀取本人代號和測試房最近 40 筆測試碼。',
    inputSchema:schema(room), annotations:{readOnlyHint:true}},
  {name:'write_probe', description:'寫入一筆測試碼。重試時沿用 request_id。',
    inputSchema:schema(fields), annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true}}
]
const versions = ['2025-11-25','2025-06-18','2025-03-26']
const info = {serverInfo:{name:'local-probe', version:'0.1.0'}, capabilities:{tools:{},events:{}}}
const json = (body:unknown, status=200) => Response.json(body, {
  status, headers:{'Cache-Control':'no-store', ...(status === 401 ? {'WWW-Authenticate':'Bearer'} : {})}
})
const denied = (status:number) => json({error:'Request denied'}, status)
const matches = (value:unknown, pattern:string) => typeof value === 'string' && new RegExp(pattern).test(value)

export function createProbe(env:Env) {
  // Validate both identities before serving even the discovery methods.
  const authenticate = createAuthenticator(env)
  const db = env.PROBE_DB
  if (!db) throw Error('Missing isolated PROBE_DB')

  return async function handle(request:Request):Promise<Response> {
    if (new URL(request.url).pathname !== '/mcp') return denied(404)
    if (request.method !== 'POST') return denied(405)
    const user = await authenticate(request)
    if (typeof user === 'number') return denied(user)
    if (!user.scopes.has('probe:read') && !user.scopes.has('probe:write')) return denied(403)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return denied(415)
    const body = await request.text()
    if (body.length > 4096) return denied(413)
    let rpc
    try { rpc = JSON.parse(body) } catch { return denied(400) }
    if (rpc?.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return denied(400)
    const {id, method, params} = rpc
    if (method === 'notifications/initialized' && id === undefined) return new Response(null,{status:202})
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return denied(400)
    const ok = (result:unknown) => json({jsonrpc:'2.0', id, result})
    const fail = (code:number, message:string) => json({jsonrpc:'2.0', id, error:{code,message}})
    const result = (data:unknown, isError=false) => ok({content:[{type:'text',text:JSON.stringify(data)}], isError})
    switch (method) {
      case 'initialize':
        return ok({...info, protocolVersion:versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0]})
      case 'events/list':
        return user.scopes.has('probe:read') ? ok(catalog(user.actor)) : denied(403)
      case 'events/subscribe':
      case 'events/unsubscribe':
        if (!user.scopes.has('probe:read')) return denied(403)
        return json({jsonrpc:'2.0',id,...await subscription(env,user.actor,params,method==='events/unsubscribe')})
      case 'ping': return ok({})
      case 'tools/list': return ok({tools})
      case 'tools/call': break
      default: return fail(-32601,'Method not found')
    }

    const name = params?.name
    if (name !== 'read_probe' && name !== 'write_probe') return fail(-32602,'Unknown tool')
    const read = name === 'read_probe'
    const args = params.arguments
    if (!user.scopes.has(read ? 'probe:read' : 'probe:write') || args?.room_id !== 'probe') return denied(403)
    if (Object.keys(args).length !== (read ? 1 : 3)) return fail(-32602,'Unexpected arguments')
    const {actor} = user
    if (read) {
      // A and B share the test room. Only event inboxes are actor-specific.
      const rows = await db.prepare('SELECT id, actor, code FROM probe_messages ORDER BY id DESC LIMIT 40').all<Message>()
      return result({actor, messages:rows.results.reverse()})
    }

    const {code, request_id} = args
    if (!matches(code,codePattern) || !matches(request_id,keyPattern)) return fail(-32602,'Invalid test code or request_id')
    // The database resolves concurrent retries. The first payload is immutable.
    const inserted = await db.prepare(
      'INSERT INTO probe_messages(actor, code, request_id) VALUES(?,?,?) ON CONFLICT(actor, request_id) DO NOTHING RETURNING id'
    ).bind(actor, code, request_id).first<{id:number}>()
    if (inserted) return result({id:inserted.id, duplicate:false})
    const prior = await db.prepare('SELECT id, code FROM probe_messages WHERE actor=? AND request_id=?')
      .bind(actor, request_id).first<Pick<Message,'id'|'code'>>()
    if (!prior) throw Error('Missing prior write')
    if (prior.code !== code) return result({error:'request_id 已用於其他測試碼'},true)
    return result({id:prior.id, duplicate:true})
  }
}

export default {
  async fetch(request:Request, env:Env) {
    try { return await createProbe(env)(request) }
    catch { return json({error:'Probe unavailable'},503) }
  }
}
