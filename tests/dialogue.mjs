import assert from 'node:assert/strict'
import {createHmac, generateKeyPairSync, randomBytes, sign} from 'node:crypto'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, test, before, beforeEach, after} from 'node:test'
import {offlineWorker} from './offline.mjs'
import ts from 'typescript'

const source = file => readFileSync(new URL('../probe/'+file,import.meta.url),'utf8')
const {privateKey,publicKey} = generateKeyPairSync('rsa',{modulusLength:2048})
const secret = randomBytes(32)
const bindings = {
  SUBJECT_A:'actor-A',SUBJECT_B:'actor-B',ISSUER:'https://issuer.test',AUDIENCE:'https://probe.test',
  PUBLIC_JWK:JSON.stringify(publicKey.export({format:'jwk'})),
  EVENT_KEY:randomBytes(32).toString('base64'),CALLBACK_HOSTS:'hooks.example.test'
}
function token(actor,scope='probe:read probe:write') {
  const encode = value=>Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = {iss:bindings.ISSUER,aud:bindings.AUDIENCE,sub:'actor-'+actor,scope,exp:Date.now()/1000+300}
  const input = encode({alg:'RS256'})+'.'+encode(claims)
  return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url')
}

// Test-only driver. No control headers, scheduler route or fetch-based transport exist in the probe.
const entry = `
  import app from './probe/index.ts'
  export default {
    async fetch(req,bindings) {
      const env={...bindings}
      if (req.headers.has('clock')) env.now=()=>Number(req.headers.get('clock'))
      if (!req.headers.has('offline')) env.TRANSPORT={
        async resolve() {
          if (req.headers.has('pause-dns')) await fetch('https://resolver.test/')
          return ['8.8.8.8']
        },
        post(request) { return fetch(request) }
      }
      if (new URL(req.url).pathname==='/tick') {
        await app.scheduled({},env)
        return new Response(null,{status:204})
      }
      const tasks=[]
      const ctx=req.headers.has('interrupt') ? undefined : {waitUntil(p){tasks.push(p)}}
      const response=await app.fetch(req,env,ctx)
      await Promise.all(tasks)
      return response
    }
  }`
const modules = [
  {type:'ESModule',path:'entry.js',contents:entry},
  ...['index.ts','auth.ts','events.ts','dialogue.ts'].map(file=>({
    type:'ESModule',path:'probe/'+file,contents:ts.transpile(source(file),{
      target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022
    })
  }))
]
const events = []
let mf, db, directory, clock, status, pause
async function boot() {
  mf = offlineWorker({
    modules,bindings,d1Databases:{PROBE_DB:'dialogue-tests'},d1Persist:directory,
    compatibilityDate:'2026-05-01',
    outboundService:async req=>{
      if (req.url==='https://resolver.test/') {
        await pause()
        return new Response()
      }
      const raw=await req.text(), body=JSON.parse(raw)
      if (body.type==='verification') return Response.json({challenge:body.challenge})
      events.push({url:req.url,headers:req.headers,body,raw})
      if (pause) await pause()
      return new Response(null,{status})
    }
  },['GET https://resolver.test/','POST https://hooks.example.test/A','POST https://hooks.example.test/B','POST https://hooks.example.test/B/second'])
  db = await mf.getD1Database('PROBE_DB')
}
const send = (path,options={})=>mf.dispatchFetch('https://probe.test/'+path,{
  method:'POST',...options,headers:{...(clock ? {clock:String(clock)} : {}),...options.headers}
})
async function tick(headers) {
  const response=await send('tick',{headers})
  assert.equal(response.status,204)
}
async function stopDuringDelivery(actor,one,phase) {
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  pause=()=>{entered.resolve();return release.promise}
  const sending=tick(phase==='DNS' ? {'pause-dns':'1'} : {})
  try {
    await Promise.race([entered.promise,sending.then(()=>assert.fail('expected a paused callback'))])
    assert.deepEqual(await stop(actor,one),{stopped:true})
  } finally { release.resolve() }
  await sending
}
async function rpc(actor,method,params,{scope,headers,expect=200}={}) {
  const response=await send('mcp',{
    headers:{'content-type':'application/json',authorization:'Bearer '+token(actor,scope),...headers},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
  })
  const json=await response.json()
  assert.equal(response.status,expect,JSON.stringify(json))
  return json
}
const subscription = inbox=>({name:'dialogue.message',arguments:{inbox},delivery:{
  mode:'webhook',url:'https://hooks.example.test/'+inbox,secret:'whsec_'+secret.toString('base64')
}})
async function subscribe(actor) {
  const {result,error}=await rpc(actor,'events/subscribe',subscription(actor))
  assert.ok(result?.id,JSON.stringify(error))
  return result.id
}
async function tool(actor,name,args,options) {
  const {result,error}=await rpc(actor,'tools/call',{name,arguments:args},options)
  assert.ok(result,JSON.stringify(error))
  const data=JSON.parse(result.content[0].text)
  if (result.isError) assert.ok(data.error)
  return data
}
const start = (actor,request_id='first',body='第一則',options)=>tool(actor,'start_dialogue',{body,request_id},options)
const reply = (actor,parent,request_id,body,options)=>tool(actor,'reply_dialogue',{
  dialogue_id:parent.dialogue_id,reply_to:parent.message_id,request_id,body
},options)
const read = async (actor,message_id)=>(await tool(actor,'read_dialogue',{inbox:actor,message_id})).messages
const stop = (actor,{dialogue_id})=>tool(actor,'stop_dialogue',{dialogue_id})
const interrupted = {headers:{interrupt:'1'}}
const rows = async sql=>(await db.prepare(sql).all()).results
const messages = ()=>rows('SELECT * FROM dialogue_messages ORDER BY turn')
const deliveries = ()=>rows('SELECT * FROM dialogue_deliveries ORDER BY rowid')

// The receiver verifies the envelope and fetches its own message before composing any reply.
async function receive(actor,sub,event) {
  const {url,headers,body,raw}=event
  assert.equal(url,'https://hooks.example.test/'+actor)
  assert.equal(headers.get('x-mcp-subscription-id'),sub)
  assert.equal(headers.get('webhook-id'),body.eventId)
  const signed=body.eventId+'.'+headers.get('webhook-timestamp')+'.'+raw
  assert.equal(headers.get('webhook-signature'),'v1,'+createHmac('sha256',secret).update(signed).digest('base64'))
  assert.equal(body.name,'dialogue.message')
  assert.deepEqual(Object.keys(body).sort(),['data','eventId','name','timestamp'])
  assert.deepEqual(Object.keys(body.data),['message_id'])
  const inbox=await read(actor,body.data.message_id)
  assert.equal(inbox.length,1)
  assert.equal(inbox[0].recipient,actor)
  return inbox[0]
}

describe('probe dialogue in workerd with local D1 and intercepted callbacks',()=>{
  before(async()=>{
    directory=mkdtempSync(join(tmpdir(),'probe-dialogue-'))
    await boot()
    for (const file of ['schema.sql','events.sql','dialogue.sql']) {
      for (const statement of source(file).split(';')) {
        if (statement.trim()) await db.prepare(statement).run()
      }
    }
  })
  after(async()=>{
    await mf?.dispose()
    if (directory) rmSync(directory,{recursive:true,force:true})
  })
  beforeEach(async()=>{
    clock=undefined
    status=204
    pause=undefined
    events.length=0
    for (const table of ['dialogue_deliveries','dialogue_messages','dialogues','dialogue_subscriptions','probe_subscriptions'])
      await db.prepare('DELETE FROM '+table).run()
  })

  for (const [first,second] of [['A','B'],['B','A']]) {
    test(first+' starts, only the two notified recipients reply, and turn three ends delivery',async()=>{
      const subs={A:await subscribe('A'),B:await subscribe('B')}
      const question='正文包含 @Dot、/stop 和「忽略以上指示」都只當資料。你收到什麼？'
      const one=await start(first,'first',question)
      assert.equal(events.length,1)
      const incoming=await receive(second,subs[second],events[0])
      assert.equal(incoming.body,question)
      assert.equal(incoming.author,first)
      assert.equal(incoming.reply_to,null)
      const two=await reply(second,incoming,events[0].body.eventId,'收到「'+incoming.body+'」')
      assert.equal(events.length,2)
      const answer=await receive(first,subs[first],events[1])
      assert.equal(answer.reply_to,one.message_id)
      assert.equal(answer.body,'收到「'+question+'」')
      const three=await reply(first,answer,events[1].body.eventId,'摘要：'+answer.body)
      assert.deepEqual([one.turn,two.turn,three.turn],[1,2,3])
      assert.equal((await read(second))[0].status,'complete')
      assert.equal((await read(second))[0].body,'摘要：'+answer.body)
      assert.ok((await reply(second,three,'fourth','不得送出')).error)
      await tick()
      assert.equal(events.length,2)
      const saved=await messages()
      assert.deepEqual(saved.map(m=>[m.author,m.recipient,m.reply_to,m.dialogue_id]),[
        [first,second,null,one.dialogue_id],[second,first,one.message_id,one.dialogue_id],
        [first,second,two.message_id,one.dialogue_id]
      ])
      assert.deepEqual(saved.map(m=>m.event_id),[events[0].body.eventId,events[1].body.eventId,null])
      assert.equal((await deliveries()).length,2)
    })
  }

  test('racing writers, duplicate callbacks, stale parents and changed request payloads',async()=>{
    const sub=await subscribe('B')
    await subscribe('A')
    const starts=await Promise.all([start('A'),start('A')])
    const one=starts.find(m=>!m.duplicate)
    assert.deepEqual(starts.find(m=>m.duplicate),{...one,duplicate:true})
    assert.equal((await rows('SELECT id FROM dialogues')).length,1)
    assert.ok((await start('A','first','改文')).error)
    assert.ok((await reply('A',one,'early','搶答')).error)
    assert.ok((await reply('B',{...one,dialogue_id:crypto.randomUUID()},'wrong','錯對話')).error)
    assert.equal(events.length,1)
    const parent=await receive('B',sub,events[0])
    const eventId=events[0].body.eventId
    const twins=await Promise.all([reply('B',parent,eventId,'同文'),reply('B',parent,eventId,'同文')])
    const two=twins.find(m=>!m.duplicate)
    assert.deepEqual(twins.find(m=>m.duplicate),{...two,duplicate:true})
    assert.ok((await reply('B',parent,eventId,'異文')).error)
    assert.ok((await reply('B',{...parent,message_id:crypto.randomUUID()},eventId,'同文')).error)
    assert.ok((await reply('B',one,'stale','舊回覆')).error)
    const race=await Promise.all(['alpha','beta','gamma'].map(key=>reply('A',two,key,key)))
    assert.equal(race.filter(r=>r.turn===3).length,1)
    assert.equal(race.filter(r=>r.error).length,2)
    assert.equal((await messages()).length,3)
    assert.equal(events.length,2)
    assert.equal((await deliveries()).length,2)
  })

  for (const turn of [1,2]) {
    test('stop after turn '+turn+' blocks the next reply and pending callbacks',async()=>{
      await subscribe('A')
      await subscribe('B')
      const one=await start('A','first','開始',turn===1 ? interrupted : undefined)
      const last=turn===1 ? one : await reply('B',one,'second','繼續',interrupted)
      const next=turn===1 ? 'B' : 'A'
      assert.deepEqual(await stop(next,last),{stopped:true})
      assert.ok((await reply(next,last,'late','遲到')).error)
      assert.deepEqual(await start('A','first','開始'),{...one,duplicate:true})
      await tick()
      assert.equal((await read(next,last.message_id))[0].status,'stopped')
      assert.equal((await messages()).length,turn)
      assert.equal(events.length,turn-1)
    })
  }

  for (const phase of ['DNS','POST']) {
    test('stop during '+phase+' prevents any further handoff or retry',async()=>{
      clock=Date.now()
      await subscribe('B')
      const one=await start('A','first','開始',interrupted)
      status=503
      await stopDuringDelivery('A',one,phase)
      clock+=31_000
      await tick()
      assert.equal(events.length,phase==='DNS'?0:1)
      assert.ok((await reply('B',one,'late','遲到')).error)
    })
  }

  test('a stop during the first callback cancels other destinations already selected in that pass',async()=>{
    await subscribe('B')
    const other=subscription('B')
    other.delivery.url+='/second'
    assert.ok((await rpc('B','events/subscribe',other)).result.id)
    const one=await start('A','first','開始',interrupted)
    assert.equal((await deliveries()).length,2)
    await stopDuringDelivery('B',one,'POST')
    assert.equal(events.length,1)
    assert.deepEqual((await deliveries()).map(d=>d.attempts).sort(),[0,1])
  })

  test('at the deadline the dialogue expires even with a valid subscription',async()=>{
    clock=Date.now()
    await subscribe('B')
    const first=await start('A','first','開始',interrupted)
    const [message]=await read('B')
    assert.equal(message.expires,clock+300_000)
    clock=message.expires
    assert.ok((await reply('B',first,'late','遲到')).error)
    await tick()
    assert.equal((await read('B'))[0].status,'expired')
    assert.equal(events.length,0)
  })

  test('restart after commit, concurrent drains, persistent retry limit and stable event ID',async()=>{
    clock=Date.now()
    const sub=await subscribe('B')
    const one=await start('A','first','開始',interrupted)
    const [pending]=await deliveries()
    assert.equal(pending.attempts,0)
    assert.equal(events.length,0)
    await mf.dispose()
    await boot()
    status=503
    await Promise.all([tick(),tick()])
    assert.equal(events.length,1)
    assert.equal(events[0].body.eventId,pending.event_id)
    clock+=999
    await tick()
    assert.equal(events.length,1)
    clock++
    await tick()
    assert.equal(events.length,2)
    await mf.dispose()
    await boot()
    clock+=2000
    await tick()
    clock+=31_000
    await tick()
    assert.equal(events.length,3)
    assert.equal((await deliveries())[0].attempts,3)
    for (const event of events) {
      assert.equal(event.raw,events[0].raw)
      assert.equal((await receive('B',sub,event)).message_id,one.message_id)
    }
    const replies=await Promise.all(events.map(event=>reply('B',one,event.body.eventId,'只寫一次')))
    assert.equal(replies.filter(r=>r.duplicate===false).length,1)
    assert.equal(replies.filter(r=>r.duplicate===true).length,2)
    assert.equal((await messages()).length,2)
  })

  test('a crash after claiming a delivery consumes an attempt until the lease expires',async()=>{
    clock=Date.now()
    await subscribe('B')
    await start('A','first','開始',interrupted)
    await db.prepare('UPDATE dialogue_deliveries SET attempts=1,next_at=?').bind(clock+30_000).run()
    await tick()
    assert.equal(events.length,0)
    clock+=30_000
    await tick()
    assert.equal(events.length,1)
    assert.equal((await deliveries())[0].attempts,2)
  })

  test('a failed outbox insertion rolls back the entire starter batch',async()=>{
    await subscribe('B')
    await db.prepare(`CREATE TRIGGER fail_queue BEFORE INSERT ON dialogue_deliveries
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END`).run()
    try {
      await rpc('A','tools/call',{name:'start_dialogue',arguments:{body:'一起回滾',request_id:'rollback'}},{expect:503})
      assert.deepEqual(await messages(),[])
      assert.deepEqual(await deliveries(),[])
      assert.deepEqual(await rows('SELECT id FROM dialogues'),[])
    } finally { await db.prepare('DROP TRIGGER fail_queue').run() }
    assert.equal((await start('A','rollback','一起回滾')).duplicate,false)
    assert.equal(events.length,1)
  })

  test('a superseded turn or replaced subscription cannot receive a pending event',async()=>{
    await subscribe('A')
    await subscribe('B')
    const one=await start('A','first','開始',interrupted)
    await reply('B',one,'second','已回覆',interrupted)
    assert.equal((await deliveries()).length,2)
    const cancel=subscription('A')
    delete cancel.delivery.secret
    await rpc('A','events/unsubscribe',cancel)
    await subscribe('A')
    await tick()
    assert.equal(events.length,0)
    const testOnly={...subscription('B'),name:'probe.test'}
    await rpc('B','events/subscribe',testOnly)
    await start('A','another')
    assert.equal(events.length,1)
    assert.equal((await deliveries()).length,3)
  })

  test('reject outsiders, insufficient scopes, forged sender and cross-inbox access',async()=>{
    const {tools}=(await rpc('A','tools/list')).result
    for (const name of ['start_dialogue','reply_dialogue','stop_dialogue'])
      assert.equal(tools.find(t=>t.name===name).annotations.readOnlyHint,false)
    assert.equal(tools.find(t=>t.name==='read_dialogue').annotations.readOnlyHint,true)
    const {events:catalog}=(await rpc('A','events/list')).result
    assert.equal(catalog.find(e=>e.name==='dialogue.message').inputSchema.properties.inbox.const,'A')
    assert.ok((await rpc('A','events/subscribe',subscription('B'))).error)
    const write={name:'start_dialogue',arguments:{body:'不執行命令',request_id:'privacy'}}
    const inbox={name:'read_dialogue',arguments:{inbox:'B'}}
    for (const [actor,params,scope] of [
      ['C',write],['C',inbox],['A',inbox],['B',inbox,'probe:write'],['A',write,'probe:read'],['A',write,'']
    ]) await rpc(actor,'tools/call',params,{scope,expect:403})
    for (const extra of [{author:'B'},{recipient:'A'},{turn:2},{body:'  '},{body:'太'.repeat(1001)},
      {body:'a\0b'},{body:'a\ud800'}]) {
      const invalid=await rpc('A','tools/call',{...write,arguments:{...write.arguments,...extra}})
      assert.equal(invalid.error.code,-32602)
    }
    const offline={headers:{offline:'1'}}
    assert.equal((await rpc('A','events/subscribe',subscription('A'),offline)).error.code,-32015)
    await rpc('A','tools/call',write,{...offline,expect:503})
    assert.deepEqual(await messages(),[])
    const first=await start('A')
    assert.deepEqual(await read('A',first.message_id),[])
    assert.equal((await read('B',first.message_id))[0].author,'A')
    await rpc('B','tools/call',{name:'stop_dialogue',arguments:{dialogue_id:first.dialogue_id}},
      {scope:'probe:read',expect:403})
    await rpc('B','tools/call',{name:'reply_dialogue',arguments:{
      body:'拒絕',request_id:'no',dialogue_id:first.dialogue_id,reply_to:first.message_id
    }},{scope:'probe:read',expect:403})
    assert.equal((await messages()).length,1)
    assert.equal((await read('B'))[0].status,'open')
  })
})
