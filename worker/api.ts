import {adminAccess,attachmentApi,fileIds,messageBody,publish} from './attachments.ts'
import {drain} from './events.ts'
import {namedSeats} from '../lib/mentions.ts'
import {limits,startTurn,stopTurn,busy,idleRoom,expireTurns} from './turns.ts'
import {oauth} from './oauth.ts'
import {manageSeats,seats} from './seats.ts'
import {admin,denied,sessionKey,sessionValid} from './admin.ts'
import {direct, history, init, relay, reply, sendOnce, snapshot} from './core.ts'
import {clean, cursor, InputError, readObject, record, roomId} from './input.ts'
import {rpc} from './mcp.ts'
import {notify} from './webhooks.ts'

const json = (value:unknown, status=200, headers:Record<string,string>={}) =>
  Response.json(value, {status, headers:{'Cache-Control':'no-store', ...headers}})

const build = typeof __TUSITA_BUILD__ === 'string' ? __TUSITA_BUILD__ : undefined

const methods = new Map([
  ['/api/ping', 'GET'], ['/api/live', 'GET'], ['/api/state', 'GET'], ['/api/history', 'GET'],
  ['/api/rooms', 'POST'], ['/api/send', 'POST'], ['/api/start', 'POST'], ['/api/stop', 'POST'],
  ['/mcp', 'POST']
])

function live(request:Request, db:D1Database, owner?:string, session?:string) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return json({error:'需要 WebSocket 連線'}, 426, {Upgrade:'websocket'})
  }
  const [client, server] = Object.values(new WebSocketPair())
  server.accept()
  // On abrupt TCP loss workerd can dispatch close (1006) while our end is
  // still OPEN. Finish it explicitly, without echoing the reserved code.
  const finish=()=>{
    if(server.readyState===WebSocket.OPEN)server.close()
  }
  server.addEventListener('close',finish)
  server.addEventListener('error',finish)
  let busy = false
  server.addEventListener('message', async e => {
    if (typeof e.data !== 'string' || e.data.length > 8192) {
      server.close(1008, 'invalid request')
      return
    }
    if (busy) return
    busy = true
    try {
      if (session && !await sessionValid(db,session)) {
        server.close(1008,'session expired')
        return
      }
      const query: unknown = JSON.parse(e.data)
      if (!record(query)) throw new InputError('格式錯誤')
      // Preserve the original query budget outside the optional version hint.
      if (e.data.length > 256 && JSON.stringify({...query,roomsVersion:undefined}).length > 256) {
        throw new InputError('格式錯誤')
      }
      const state = await snapshot(db, roomId(query.room), cursor(query.after ?? 0), owner, query.roomsVersion, session ? await seats(db,true) : undefined,
        session&&query.fileCursor!=null?cursor(query.fileCursor):undefined)
      if (server.readyState === WebSocket.OPEN) server.send(JSON.stringify(state))
    } catch (error) {
      if (error instanceof InputError || error instanceof SyntaxError) server.close(1008, 'invalid request')
      else server.close(1011, 'retry')
    } finally {
      busy = false
    }
  })
  return new Response(null, {status:101, webSocket:client})
}

async function createRoom(db:D1Database, label:string) {
  const room = crypto.randomUUID()
  // The capacity and duplicate checks must be in the write, even with two tabs open.
  const saved = await db.prepare(`
    INSERT INTO rooms(id,label,created)
    SELECT ?,?,? WHERE (SELECT count(*) FROM rooms)<35
      AND NOT EXISTS (SELECT 1 FROM rooms WHERE label=? COLLATE NOCASE)
  `).bind(room, label, Date.now(), label).run()
  if (!saved.meta.changes) throw new InputError('名稱重複或房間已滿', 409)
  return json({room})
}

type Background = Pick<ExecutionContext, 'waitUntil'>

async function write(db:D1Database, ctx:Background, path:string, data:Record<string,unknown>, id:string, owner?:string, enabled?:Cloudflare.Env,session?:string) {
  await init(db)
  if (path === '/api/rooms') return createRoom(db, clean(data.label, 24))
  if (!await db.prepare('SELECT 1 FROM rooms WHERE id=?').bind(id).first()) {
    throw new InputError('找不到房間', 404)
  }
  if(enabled&&path==='/api/dialogue/stop')return json(await stopTurn(db,id,cursor(data.run,1)))
  if (path === '/api/send') {
    const ids=enabled?fileIds(data.attachments):undefined
    if(enabled){
      const event='user:'+clean(data.key,80)
      const prior=await db.prepare('SELECT total FROM turn_receipts WHERE event=?').bind(event).first<{total:number}>()
      const text=messageBody(data.text,ids??[])
      const limit=data.dialogueLimit
      if(limit!==undefined&&!limits.some(n=>n===limit))throw new InputError('請選擇有效的對話則數')
      if(prior||limit!==undefined||namedSeats(text,await seats(db)).some(s=>s.enabled)){
        const {message,duplicate}=await startTurn(db,id,text,event,typeof limit==='number'?limit:1,ids,session)
        if(!duplicate)ctx.waitUntil(drain(enabled,message.id))
        return json({id:message.id,duplicate})
      }
    }
    const insert=ids?.length&&session
      ? (db:D1Database,room:string,author:string,body:string,event:string)=>publish(db,room,author,body,event,ids,
        adminAccess(session))
      : undefined
    const {message, duplicate, needsReply} = await sendOnce(db,id,'you',data.text,'user:'+clean(data.key,80),insert,ids)
    if (!duplicate) ctx.waitUntil(notify(db, message, owner))
    if (needsReply) ctx.waitUntil(reply(db, message))
    return json({id:message.id, duplicate})
  }
  if (direct(id)) throw new InputError('私訊房間不支援接力')
  if (path === '/api/stop') {
    // Legacy clients omit run. Updated clients only stop the run they observed.
    const expected = data.run === undefined ? null : clean(data.run, 64)
    const stopped = await db.prepare(`
      UPDATE rooms SET run='',until_at=0 WHERE id=? AND (? IS NULL OR run=?)
    `).bind(id, expected, expected).run()
    if (!stopped.meta.changes) throw new InputError('接力已變更，請重新確認', 409)
    return json({ok:true})
  }
  const {count, delay} = data
  if (typeof count !== 'number' || ![1,3,5].includes(count) ||
      typeof delay !== 'number' || ![500,1000,2000].includes(delay)) {
    throw new InputError('請選擇有效的接力輪數與間隔')
  }
  const run = crypto.randomUUID()
  const now = Date.now()
  if(enabled)await expireTurns(db)
  const started = await db.prepare(`
    UPDATE rooms SET run=?,until_at=?,steps=0,total=? WHERE id=? AND until_at<=?
      ${enabled?'AND '+idleRoom:''}
  `).bind(run, now+10000, count*2, id, now,...(enabled?[id]:[])).run()
  if (!started.meta.changes) throw new InputError(enabled?busy:'這個房間已有測試進行中', 409)
  ctx.waitUntil(relay(db, id, run, count, delay))
  return json({run})
}

export async function handleApi(request:Request, env:Cloudflare.Env, ctx:Background):Promise<Response> {
  const {pathname:path, origin, hostname, searchParams:params} = new URL(request.url)
  const enabled = env.TUSITA_ADMIN_LOGIN === '1'
  if (enabled && (path === '/admin'||path.startsWith('/oauth/')||path.startsWith('/.well-known/oauth-'))) {
    return oauth(request,env)
  }
  const credentials = enabled && ['/api/admin/setup','/api/admin/login','/api/admin/logout'].includes(path)
  const managing = enabled && path === '/api/seats'
  const upload=enabled&&path==='/api/attachments'
  const download=enabled&&path.match(/^\/api\/attachments\/([a-f0-9-]{36})$/)
  const method = upload?'POST':download?(request.method==='DELETE'?'DELETE':'GET'):enabled&&path==='/api/dialogue/stop'?'POST':managing ? (request.method==='GET'?'GET':'POST') : credentials ? 'POST' : methods.get(path)
  if (!method) return json({error:'找不到服務'}, 404)
  if (request.method !== method) return json({error:'請求方法錯誤'}, 405, {Allow:method})
  const source = request.headers.get('origin')
  if (source !== null && source !== origin) return json({error:'來源不符'}, 403)
  const db = env.DB
  const owner = enabled ? undefined : env.BOTSPACE_OWNER_ID
  let session:string|undefined
  // Host checks keep a fresh checkout local. They do not authenticate a public caller.
  // A hosted install also needs a trusted reverse proxy that overwrites the identity header.
  if (enabled && path !== '/mcp' && (method === 'POST' || method==='DELETE' || path === '/api/live') && source !== origin) return denied(403)
  if (!enabled && path !== '/mcp' && path !== '/api/ping') {
    if (owner) {
      if (request.headers.get('oai-authenticated-user-id') !== owner) return json({error:'需要網站擁有者身分'}, 403)
    } else if (!['localhost','127.0.0.1','[::1]'].includes(hostname)) {
      return json({error:'此環境尚未設定網站擁有者'}, 403)
    }
  }
  try {
    if (path === '/api/ping') return json({now:Date.now(),build})
    if (credentials) return await admin(request,env,path)
    if (enabled && path !== '/mcp') {
      session = await sessionKey(request,db)
      if (!session) return denied()
    }
    if (session&&(upload||download)) return await attachmentApi(db,request,session,download?download[1]:undefined)
    if (managing) return await manageSeats(request,db)
    if (path === '/api/live') return live(request, db, owner, session)
    if (method === 'POST') {
      const data = await readObject(request,enabled&&path==='/mcp'?724000:24000)
      if (path === '/mcp') return await rpc(db, request, data, owner, enabled ? env : undefined,ctx)
      const id = roomId(data.room === undefined ? params.get('room') ?? 'lobby' : data.room)
      return await write(db, ctx, path, data, id, owner, enabled?env:undefined,session)
    }
    const id = roomId(params.get('room') ?? 'lobby')
    if (path === '/api/state') {
      const after = cursor(params.get('after') ?? 0)
      if (!params.has('after')) await init(db)
      return json(await snapshot(db, id, after, owner, params.get('roomsVersion'), enabled ? await seats(db,true) : undefined,
        enabled&&params.has('fileCursor')?cursor(params.get('fileCursor')):undefined))
    }
    const before = cursor(params.get('before') ?? Number.MAX_SAFE_INTEGER, 1)
    return json(await history(db, id, before, undefined, enabled))
  } catch (error) {
    if (error instanceof InputError) return json({error:error.message}, error.status)
    console.error('Tusita request failed', path)
    return json({error:'服務暫時無法使用，請稍後重試。'}, 503)
  }
}
