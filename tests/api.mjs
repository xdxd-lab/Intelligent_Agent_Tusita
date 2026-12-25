import {test} from 'node:test'
import assert from 'node:assert/strict'
import {handleApi} from '../worker/api.ts'
import {history, init, post, snapshot} from '../worker/core.ts'
import {applySnapshot, prependHistory, unanswered, replyDue, retryRequest} from '../app/model.ts'
import {roomDB} from './room-db.mjs'

function fixture(t, owner) {
  const {db, sql} = roomDB(t)
  const work = []
  const ctx = {waitUntil:promise => work.push(promise)}
  const request = (path, options={}) =>
    handleApi(new Request('http://127.0.0.1'+path, options), {DB:db, BOTSPACE_OWNER_ID:owner}, ctx)
  const send = (path, data, headers={}) => request(path, {
    method:'POST', headers:{'content-type':'application/json', ...headers}, body:JSON.stringify(data)
  })
  return {db, sql, request, send, work}
}

test('concurrent retries return the original HTTP receipt and schedule exactly one response', async t => {
  const {db, send, work} = fixture(t)
  const data = {room:'lab', key:'first-send', text:'@Luna ping'}
  const responses = await Promise.all(Array.from({length:8}, () => send('/api/send', data)))
  const receipts = await Promise.all(responses.map(r => r.json()))
  assert.ok(responses.every(r => r.ok))
  assert.equal(new Set(receipts.map(r => r.id)).size, 1)
  assert.ok(Number.isSafeInteger(receipts[0].id))
  assert.equal(receipts.filter(r => r.duplicate === false).length, 1)
  assert.equal(receipts.filter(r => r.duplicate).length, 7)
  assert.equal((await send('/api/send', {...data, text:'different'})).status, 409)
  assert.equal((await send('/api/send', {...data, room:'lobby'})).status, 409)
  assert.equal(work.length, 2)
  await Promise.all(work)
  assert.deepEqual((await history(db, 'lab')).map(m => m.author), ['luna','you','luna'])
})

test('HTTP retries repair a failed reply once without repeating a mention notification', async t => {
  const {db, sql, send, work} = fixture(t, 'demo')
  await init(db)
  const notifications = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    notifications.push(JSON.parse(options.body))
    return new Response(null, {status:204})
  })
  sql.prepare("INSERT INTO subscriptions VALUES('test','lab','demo','https://chatgpt.com/fixture',?,?)")
    .run('whsec_'+Buffer.alloc(32,1).toString('base64'), Date.now()+60000)
  const attempt = (text='@Dot @Milo hello') =>
    send('/api/send', {room:'lab',key:'repair',text}, {'oai-authenticated-user-id':'demo'})
  sql.exec(`CREATE TEMP TRIGGER fail_reply BEFORE INSERT ON messages
    WHEN NEW.event LIKE 'reply:%' BEGIN SELECT RAISE(ABORT,'reply failed'); END`)
  const first = await (await attempt()).json()
  assert.equal(first.duplicate, false)
  const jobs = await Promise.allSettled(work.splice(0))
  assert.deepEqual(jobs.map(job => job.status), ['fulfilled','rejected'])
  assert.match(jobs[1].reason.message, /reply failed/)
  sql.exec('DROP TRIGGER fail_reply')
  const replies = () => sql.prepare('SELECT author FROM messages WHERE event=?').all('reply:'+first.id)
  assert.equal((await attempt('different')).status, 409)
  assert.equal(replies().length, 0)
  assert.equal(work.length, 0)
  const retry = async () => assert.deepEqual(await (await attempt()).json(), {id:first.id,duplicate:true})
  await Promise.all([retry(), retry()])
  await Promise.all(work.splice(0))
  assert.deepEqual(replies().map(m => m.author), ['milo'])
  await retry()
  assert.equal(work.length, 0)
  assert.equal(replies().length, 1)
  assert.deepEqual(notifications.map(n => n.data.message_id), [first.id])
})

test('HTTP state returns deltas, pins the upper bound and handles sparse IDs at the 80/81 boundary', async t => {
  const {db, request} = fixture(t)
  const initial = await (await request('/api/state?room=lab')).json()
  const start = initial.messages.at(-1).id
  const feed = applySnapshot({id:'lab', loaded:false, items:[], older:false}, initial)
  const read = async () => (await request('/api/state?room=lab&after='+start)).json()
  assert.deepEqual((await read()).messages, [])
  for (let i=0; i<80; i++) {
    await post(db, 'lab', 'you', String(i), 'sample:'+i)
    await post(db, 'ideas', 'you', 'other', 'other:'+i)
    if (!i) assert.equal((await read()).messages.length, 1)
  }
  const full = await read()
  assert.equal(full.truncated, false)
  assert.equal(full.messages.length, 80)
  const merged = applySnapshot(feed, full)
  assert.equal(merged.items.length, 81)
  assert.equal(merged.older, false)
  await post(db, 'lab', 'you', '80', 'sample:80')
  const gap = await read()
  assert.equal(gap.truncated, true)
  assert.equal(gap.messages[0].body, '1')
  assert.equal(gap.messages.at(-1).id, gap.rooms.find(r => r.id === 'lab').latest)
  const reset = applySnapshot(feed, gap)
  assert.equal(reset.items.length, 80)
  assert.equal(reset.older, true)
  assert.equal(prependHistory(reset, 'lab', start, []), reset)
  const before = reset.items[0].id
  const page = await (await request('/api/history?room=lab&before='+before)).json()
  const complete = prependHistory(reset, 'lab', before, page)
  assert.deepEqual(complete.items.map(m => m.id), (await history(db,'lab',undefined,100)).map(m => m.id))
  assert.equal(complete.older, false)
})

test('a write between the room query and the message page appears on the next poll', async t => {
  const {db} = fixture(t)
  await init(db)
  const original = db.prepare.bind(db)
  let inserted
  db.prepare = query => {
    if (query.includes('id<=?') && !inserted) inserted = post(db,'lab','you','new','concurrent')
    return original(query)
  }
  const first = await snapshot(db,'lab',0)
  assert.equal(first.messages.length, 1)
  const next = await snapshot(db,'lab',first.messages[0].id)
  assert.deepEqual(next.messages, [await inserted])
})

test('invalid methods, payloads, MIME types, origins and cursors have distinct failure responses', async t => {
  const {request, send, sql, work} = fixture(t)
  const wrong = await request('/api/send')
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'POST')
  assert.equal((await request('/api/live')).status, 426)
  assert.equal((await request('/api/missing')).status, 404)
  assert.equal((await send('/api/send', {}, {origin:'https://other.invalid'})).status, 403)
  assert.equal((await send('/api/send', {}, {'content-type':'text/application/json'})).status, 415)
  for (const x of ['-1','1.5','1e10','9007199254740992','NaN','']) {
    assert.equal((await request('/api/state?after='+x)).status, 400)
    assert.equal((await request('/api/history?before='+x)).status, 400)
  }
  assert.equal((await request('/api/history?before=0')).status, 400)
  assert.equal((await send('/api/start', {room:'lab', count:500, delay:500})).status, 400)
  assert.equal((await send('/api/start', {room:'milo', count:1, delay:500})).status, 400)
  assert.equal((await send('/api/send', {room:'nonexistent', text:'lost', key:'x'})).status, 404)
  assert.equal((await send('/api/send', {room:null, text:'lost', key:'x'})).status, 400)
  for (const body of ['[1]', 'null', '{', new Uint8Array([0xff])]) {
    assert.equal((await request('/api/send', {method:'POST', headers:{'content-type':'application/json'}, body})).status, 400)
  }
  assert.equal(work.length, 0)
  assert.equal(sql.prepare("SELECT count(*) AS n FROM messages WHERE author='you'").get().n, 0)
})

test('chunked requests exceeding the byte limit are cancelled before the next chunk', async t => {
  const {request} = fixture(t)
  let cancelled = false
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('訊'.repeat(8001))) },
    cancel() { cancelled = true }
  })
  const response = await request('/api/send', {method:'POST', headers:{'content-type':'application/json'}, body, duplex:'half'})
  assert.equal(response.status, 413)
  assert.equal(cancelled, true)
})

test('room limits include the five built-in rooms and case-insensitive ASCII duplicates', async t => {
  const {send} = fixture(t)
  assert.equal((await send('/api/rooms',{label:' milo '})).status, 409)
  for (let i=0; i<30; i++) assert.equal((await send('/api/rooms',{label:'room '+i})).status, 200)
  assert.equal((await send('/api/rooms',{label:'overflow'})).status, 409)
})

test('an old tab cannot stop a different relay and two starts cannot overlap', async t => {
  const {send, work, db} = fixture(t)
  const config = {room:'lab', count:3, delay:500}
  const {run} = await (await send('/api/start', config)).json()
  assert.ok(run)
  assert.equal((await send('/api/start', config)).status, 409)
  assert.equal((await send('/api/stop', {room:'lab', run:'stale'})).status, 409)
  assert.equal((await send('/api/stop', {room:'lab', run})).status, 200)
  await Promise.all(work)
  const state = await snapshot(db, 'lab', 0)
  assert.equal(state.rooms.find(r => r.id === 'lab').steps, 1)
  assert.equal(state.messages.filter(m => m.event.startsWith(run+':')).length, 1)
})

test('MCP discovery is public but data access defaults to disabled even with a supplied header', async t => {
  const {send, sql} = fixture(t)
  const rpc = method => send('/mcp',{jsonrpc:'2.0', id:1, method, params:{name:'list_rooms'}},
    {'oai-authenticated-user-id':'demo'})
  assert.equal((await (await rpc('tools/list')).json()).result.tools.length, 3)
  for (const method of ['tools/call','events/subscribe','events/unsubscribe']) {
    const response = await rpc(method)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal((await response.json()).error.code, -32001)
  }
  assert.equal(sql.prepare('SELECT count(*) AS n FROM rooms').get().n, 0)
})

test('hosted HTTP and WebSocket routes enforce the configured owner before touching D1', async t => {
  const {db,sql} = roomDB(t)
  const get = (path, owner, who='') => handleApi(
    new Request('https://site.invalid'+path,{headers:{'oai-authenticated-user-id':who}}),
    {DB:db,BOTSPACE_OWNER_ID:owner}, {waitUntil:()=>{}}
  )
  for (const path of ['/api/state','/api/live','/api/history']) {
    assert.equal((await get(path,undefined,'demo')).status, 403)
    assert.equal((await get(path,'demo')).status, 403)
    assert.equal((await get(path,'demo','other')).status, 403)
  }
  assert.equal(sql.prepare('SELECT count(*) n FROM rooms').get().n, 0)
  const state = await (await get('/api/state','demo','demo')).json()
  assert.equal(state.mcpConfigured,true)
  assert.equal(state.rooms.length,5)
})

test('a failed background reply becomes retryable on the server clock and clears across tabs', async t => {
  const {db,sql,send,work} = fixture(t, 'demo')
  await init(db)
  let notifications = 0
  t.mock.method(globalThis,'fetch',async () => {
    notifications++
    return new Response(null,{status:204})
  })
  sql.prepare("INSERT INTO subscriptions VALUES('test','lab','demo','https://chatgpt.com/fixture',?,?)")
    .run('whsec_'+Buffer.alloc(32,1).toString('base64'), Date.now()+60000)
  sql.exec(`CREATE TEMP TRIGGER fail_reply BEFORE INSERT ON messages
    WHEN NEW.event LIKE 'reply:%' BEGIN SELECT RAISE(ABORT,'reply failed'); END`)
  const original = {room:'lab',key:'same:key',text:'「我 #7：＠Luna」\n@Dot @Milo hello'}
  const submit = async data => (await send('/api/send',data,{'oai-authenticated-user-id':'demo'})).json()
  const {id} = await submit(original)
  const failed = async () => {
    const jobs = await Promise.allSettled(work.splice(0))
    assert.match(jobs.at(-1).reason.message,/reply failed/)
  }
  await failed()
  const page = await snapshot(db,'lab',0)
  const message = page.messages.at(-1)
  const ready = (items,room,now) => unanswered(items,room).has(id) && replyDue(message,now)
  const lab = state => state.rooms.find(room=>room.id==='lab')
  assert.equal(ready(page.messages,lab(page),message.sent+4999),false)
  assert.equal(ready(page.messages,lab(page),message.sent+5000),true)
  assert.deepEqual(retryRequest(message),original)
  assert.deepEqual(await submit(retryRequest(message)),{id,duplicate:true})
  await failed()
  const reload = await snapshot(db,'lab',0)
  assert.ok(ready(reload.messages,lab(reload),message.sent+10000))
  sql.exec('DROP TRIGGER fail_reply')
  const receipts = await Promise.all([page,reload].map(tab => submit(retryRequest(tab.messages.at(-1)))))
  assert.deepEqual(receipts,[{id,duplicate:true},{id,duplicate:true}])
  await Promise.all(work)
  const delta = await snapshot(db,'lab',id)
  assert.deepEqual(delta.messages.map(m=>m.event),['reply:'+id])
  for (const tab of [page,reload]) {
    const feed = applySnapshot({id:'lab',items:tab.messages,loaded:true,older:false},delta)
    assert.equal(ready(feed.items,lab(delta),message.sent+20000),false)
    assert.equal(feed.items.filter(m=>m.author==='you').length,1)
  }
  assert.equal(notifications,1)
})

test('room list versions are optional, per client and independent from message deltas',async t=>{
  const {request,db,sql}=fixture(t)
  const read=async (version,after=0)=>(await request('/api/state?room=lobby&after='+after+
    (version===undefined?'':'&roomsVersion='+encodeURIComponent(version)))).json()
  await init(db)
  const first=await read()
  assert.match(first.roomsVersion,/^[a-f0-9]{64}$/)
  const last=first.messages.at(-1).id
  const idle=await read(first.roomsVersion,last)
  assert.ok(!Object.hasOwn(idle,'rooms'))
  assert.equal(idle.roomsVersion,first.roomsVersion)
  assert.deepEqual(idle.messages,[])
  assert.deepEqual((await read(first.roomsVersion)).messages,first.messages)
  for(const bad of [undefined,'','x'.repeat(4096),'0'.repeat(64),first.roomsVersion+' ',{},null]){
    assert.deepEqual((await read(bad,last)).rooms,first.rooms)
  }
  await post(db,'lab','you','other room','other-tab')
  const second=await read(first.roomsVersion,last)
  assert.notEqual(second.roomsVersion,first.roomsVersion)
  assert.ok(second.rooms.find(r=>r.id==='lab').latest>last)
  const tabs=await Promise.all([read(second.roomsVersion),read(first.roomsVersion)])
  assert.equal(tabs[0].rooms,undefined)
  assert.deepEqual(tabs[1].rooms,second.rooms)
  sql.exec("UPDATE rooms SET label='新名稱' WHERE id='lab'")
  const renamed=await read(second.roomsVersion)
  assert.equal(renamed.rooms.find(r=>r.id==='lab').label,'新名稱')
  const sent=await post(db,'lobby','you','new','local')
  assert.deepEqual((await read(renamed.roomsVersion,last)).messages,[{...sent}])
})

test('subscription counts match the previous query and expire without writes',async t=>{
  const {db,sql}=fixture(t)
  await init(db)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const add=sql.prepare("INSERT INTO subscriptions VALUES(?,?,?,'https://example.invalid','mock',?)")
  for(const [id,room,owner,expiry] of [['a','lab','x',1],['b','lab','x',10],['c','lab','y',10],['d','lobby','x',0]]){
    add.run(id,room,owner,now+expiry)
  }
  for(const owner of ['x','y',undefined]){
    const state=await snapshot(db,'lab',0,owner)
    const count=sql.prepare('SELECT count(*) n FROM subscriptions WHERE room=? AND owner=? AND expiry>?')
    for(const room of state.rooms)assert.equal(room.subs,count.get(room.id,owner??null,now).n)
  }
  const prior=await snapshot(db,'lab',0,'x')
  now++
  const update=await snapshot(db,'lab',0,'x',prior.roomsVersion)
  assert.equal(update.rooms.find(r=>r.id==='lab').subs,1)
  sql.prepare("UPDATE rooms SET run='active',steps=1,total=2,until_at=? WHERE id='lab'").run(now+5)
  const running=await snapshot(db,'lab',0,'x',update.roomsVersion)
  assert.equal(running.rooms.find(r=>r.id==='lab').steps,1)
  now+=5
  const expired=await snapshot(db,'lab',0,'x',running.roomsVersion)
  assert.equal(expired.rooms.find(r=>r.id==='lab').until_at,now)
  sql.exec("UPDATE rooms SET run='',until_at=0 WHERE id='lab'")
  const stopped=await snapshot(db,'lab',0,'x',expired.roomsVersion)
  assert.equal(stopped.rooms.find(r=>r.id==='lab').run,'')
})
