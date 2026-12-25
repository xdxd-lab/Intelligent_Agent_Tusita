import assert from 'node:assert/strict'
import {readdirSync,readFileSync} from 'node:fs'
import {test} from 'node:test'
import {offlineWorker} from './offline.mjs'
import ts from 'typescript'

const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
// Like the production bundler, expose package.json as an ES module. Raw workerd
// modules do not support Node's JSON import attribute.
const compile=path=>ts.transpile(
 source(path).replace("from '../package.json' with {type:'json'}","from '../package.json'"),
 {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}
)
const secret='whsec_'+Buffer.alloc(32,7).toString('base64')
const callback='https://chatgpt.com/callback'
const owner='worker-test-user'
const origin='https://botspace.test'
const outbound=[]
let status=200

// Drain background work before inspecting the database and counting callback attempts.
const entry=`
 import app from './worker/index.ts'
 export default {
  async fetch(req,env){
   const pending=[]
   const response=await app.fetch(req,env,{waitUntil(promise){pending.push(promise)}})
   await Promise.all(pending)
   return response
  }
 }`
const mf=offlineWorker({
 modules:[
  {type:'ESModule',path:'entry.js',contents:entry},
  ...['worker/index.ts','worker/api.ts','worker/admin.ts','worker/oauth.ts','worker/seats.ts','worker/turns.ts','worker/core.ts','worker/input.ts','worker/mcp.ts',
      'worker/webhooks.ts','lib/mentions.ts'].map(path=>({type:'ESModule',path,contents:compile(path)})),
  {type:'ESModule',path:'package.json',contents:'export default '+source('package.json')},
  {type:'ESModule',path:'worker/vinext/server/fetch-handler',contents:'export default {fetch(){throw Error("Unexpected page request")}}'},
 ],
 compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],
 d1Databases:{DB:'worker-tests'},bindings:{BOTSPACE_OWNER_ID:owner},
 // Intercept every outbound request, including any unexpected redirect hop.
 outboundService:async request=>{
  const body=JSON.parse(await request.text()||'{}')
  outbound.push({url:request.url,method:request.method,body})
  const headers=status===200?{}:{location:'https://chatgpt.com/should-not-follow'}
  return Response.json({challenge:body.challenge},{status,headers})
 }
},['POST '+callback])
test.after(()=>mf.dispose())
const db=await mf.getD1Database('DB')
for(const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort()){
 for(const statement of source('drizzle/'+file).split('--> statement-breakpoint')){
  if(statement.trim())await db.prepare(statement.trim()).run()
 }
}
const post=(path,body,headers={})=>mf.dispatchFetch(origin+path,{
 method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':owner,...headers},body:JSON.stringify(body)
})
const subscribe=()=>post('/mcp',{
 jsonrpc:'2.0',id:1,method:'events/subscribe',
 params:{name:'dot.mentioned',arguments:{room_id:'lobby'},delivery:{mode:'webhook',url:callback,secret}}
})

test.before(async()=>{
 const init=await mf.dispatchFetch(origin+'/api/state',{headers:{'oai-authenticated-user-id':owner}})
 assert.equal(init.status,200)
})
test.beforeEach(async()=>{
 outbound.length=0
 status=200
 await db.prepare('DELETE FROM subscriptions').run()
})

test('workerd rejects the wrong owner before writes or outgoing callbacks',async()=>{
 const headers={'oai-authenticated-user-id':'other'}
 const send=await post('/api/send',{room:'lobby',text:'@Dot ping',key:'forbidden'},headers)
 assert.equal(send.status,403)
 assert.equal(await db.prepare("SELECT id FROM messages WHERE event='user:forbidden'").first(),null)
 const sub=await post('/mcp',{jsonrpc:'2.0',id:1,method:'events/subscribe'},headers)
 assert.equal((await sub.json()).error.code,-32001)
 assert.equal(outbound.length,0)
})

test('workerd sends the verification challenge and mention to the subscribed URL',async()=>{
 const sub=await subscribe()
 assert.equal(outbound.length,1)
 assert.equal(outbound[0].body.type,'verification')
 const {result}=await sub.json()
 assert.ok(result.id)
 const data={room:'lobby',text:'@Dot check notification',key:'notify'}
 const receipt=await (await post('/api/send',data)).json()
 assert.equal(receipt.duplicate,false)
 assert.deepEqual(await (await post('/api/send',data)).json(),{...receipt,duplicate:true})
 assert.equal(outbound.length,2)
 assert.equal(outbound[1].body.name,'dot.mentioned')
 assert.ok(outbound.every(x=>x.url===callback&&x.method==='POST'))
})

test('workerd rejects a 302 challenge despite a correct echo, without following or retrying',async()=>{
 status=302
 const response=await subscribe()
 assert.equal((await response.json()).error.code,-32015)
 assert.equal(outbound.length,1)
 assert.equal(await db.prepare('SELECT id FROM subscriptions').first(),null)
})

test('workerd does not follow or retry a 307 notification',async()=>{
 await db.prepare('INSERT INTO subscriptions(id,room,owner,url,secret,expiry) VALUES(?,?,?,?,?,?)')
  .bind('fixture','lobby',owner,callback,secret,Date.now()+60000).run()
 status=307
 const response=await post('/api/send',{room:'lobby',text:'@Dot notification 307',key:'redirect'})
 assert.equal(response.status,200)
 assert.equal(outbound.length,1)
 assert.equal(outbound[0].body.name,'dot.mentioned')
 assert.ok(await db.prepare("SELECT id FROM subscriptions WHERE id='fixture'").first())
})

test('send deduplicates the key and stores one message and one reply',async()=>{
 const body={room:'lobby',text:'@Luna ping',key:'dedupe'}
 for(let i=0;i<2;i++)assert.equal((await post('/api/send',body)).status,200)
 const {results}=await db.prepare("SELECT id FROM messages WHERE event='user:dedupe'").all()
 assert.equal(results.length,1)
 const replies=await db.prepare('SELECT body FROM messages WHERE event=?').bind('reply:'+results[0].id).all()
 assert.equal(replies.results.length,1)
 assert.match(replies.results[0].body,/Pong/)
})

const activate=()=>db.prepare("UPDATE rooms SET run='active',until_at=? WHERE id='lobby'").bind(Date.now()+60000).run()
const currentRun=()=>db.prepare("SELECT run,until_at FROM rooms WHERE id='lobby'").first()

test('stop clears an active run for a same-origin request',async()=>{
 await activate()
 assert.equal((await post('/api/stop',{room:'lobby'},{origin})).status,200)
 assert.deepEqual(await currentRun(),{run:'',until_at:0})
})

test('start returns 409 without replacing an active run',async()=>{
 await activate()
 const response=await post('/api/start',{room:'lobby',count:1,delay:500})
 assert.equal(response.status,409)
 assert.equal((await currentRun()).run,'active')
})

test('a mismatched Origin is rejected before changing room state',async()=>{
 await activate()
 const response=await post('/api/stop',{room:'lobby'},{origin:'https://other.test'})
 assert.equal(response.status,403)
 assert.equal((await currentRun()).run,'active')
})

// Optional browser coverage uses the same isolated workerd and intercepted callbacks.
if(process.env.TUSITA_REPLY_BROWSER==='1'){
 test('browser repairs a missing rule reply without sending another mention',async()=>{
  const {checkReplyUI}=await import('./reply-browser.mjs')
  await db.prepare("UPDATE rooms SET run='',until_at=0 WHERE id='lobby'").run()
  await db.prepare('INSERT INTO subscriptions VALUES(?,?,?,?,?,?)')
   .bind('browser','lobby',owner,callback,secret,Date.now()+300000).run()
  await checkReplyUI({db,outbound,request:(path,method,body)=>mf.dispatchFetch(origin+path,{
   method,headers:{'content-type':'application/json','oai-authenticated-user-id':owner},body
  })})
 })
}
