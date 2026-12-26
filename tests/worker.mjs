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
  ...['worker/index.ts','worker/api.ts','worker/attachments.ts','worker/imagePreview.ts','worker/admin.ts','worker/oauth.ts','worker/seats.ts','worker/turns.ts','worker/events.ts','worker/core.ts','worker/input.ts','worker/mcp.ts',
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

test('workerd delivers signed turns to four OAuth seats, stops at ten and retries offline under a lease',async t=>{
 const {createHmac,createHash,randomBytes,randomUUID}=await import('node:crypto')
 const setupCode=randomUUID(),password=randomUUID(),redirect_uri='https://client.invalid/callback'
 const ids=['dot1','dot2','dot3','dot4']
 const urls=ids.map(id=>'https://events.openai.com/'+id)
 const events=[],tokens=[],refreshTokens=[],subscriptions=[],keys=ids.map(()=>randomBytes(32))
 let status=200,verification='ok'
 const instance=offlineWorker({
  modules:[
   {type:'ESModule',path:'turn-entry.js',contents:entry.replace('export default',`
    const now=Date.now
    let offset=0
    Date.now=()=>now()+offset
    export default`).replace('const pending=[]',`
    if(new URL(req.url).pathname==='/clock'){
      offset=Number(new URL(req.url).searchParams.get('minutes'))*60000
      return new Response('ok')
    }
    if(new URL(req.url).pathname==='/tick'){await app.scheduled({},env);return new Response('ok')}
    const pending=[]`)},
   ...readdirSync(new URL('../worker/',import.meta.url)).filter(f=>f.endsWith('.ts')).map(f=>'worker/'+f)
     .concat('lib/mentions.ts').map(path=>({type:'ESModule',path,contents:compile(path)})),
   {type:'ESModule',path:'package.json',contents:'export default '+source('package.json')},
   {type:'ESModule',path:'worker/vinext/server/fetch-handler',contents:'export default {fetch(){throw Error("Unexpected page")}}'}
  ],
  compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'turn-test'},
  bindings:{TUSITA_ADMIN_LOGIN:'1',TUSITA_SETUP_CODE:setupCode,TUSITA_CALLBACKS:redirect_uri},
  outboundService:async request=>{
   const text=await request.text(),body=JSON.parse(text),headers=request.headers
   const index=urls.indexOf(request.url)
   const id=headers.get('webhook-id'),stamp=headers.get('webhook-timestamp')
   const sign=key=>'v1,'+createHmac('sha256',key).update(id+'.'+stamp+'.'+text).digest('base64')
   const signed=headers.get('webhook-signature').split(' ')
   const valid=signed[0]===sign(keys[index])&&headers.has('x-mcp-subscription-id')
   if(body.type==='verification'){
    if(!valid)return new Response(null,{status:403})
    if(verification==='large')return new Response(JSON.stringify(body)+' '.repeat(8192))
    if(verification==='redirect')return Response.redirect('https://client.invalid/blocked',307)
    return Response.json({challenge:verification==='ok'?body.challenge:'wrong'})
   }
   events.push({index,body,valid,id,signed,sign})
   return new Response(null,{status})
  }
 },urls.map(url=>'POST '+url))
 t.after(()=>instance.dispose())
 const store=await instance.getD1Database('DB')
 for(const f of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort()){
  for(const stmt of source('drizzle/'+f).split('--> statement-breakpoint'))if(stmt.trim())await store.prepare(stmt.trim()).run()
 }
 let cookie=''
 const send=(path,data,headers={})=>instance.dispatchFetch(origin+path,{
  method:'POST',headers:{origin,cookie,...(data instanceof URLSearchParams?{'content-type':'application/x-www-form-urlencoded'}:
   {'content-type':'application/json'}),...headers},body:data instanceof URLSearchParams?data:JSON.stringify(data)
 })
 const mcp=async(i,method,params={})=>(await send('/mcp',{jsonrpc:'2.0',id:1,method,params},{authorization:'Bearer '+tokens[i]})).json()
 const tool=async(i,name,args={})=>{
  const {result}=await mcp(i,'tools/call',{name,arguments:args})
  assert.equal(result.isError,false)
  return JSON.parse(result.content[0].text)
 }
 const sub=(i,url=urls[i],cancel=false,ttlMs=9999999)=>mcp(i,cancel?'events/unsubscribe':'events/subscribe',{
  name:'turn.ready',arguments:{},ttlMs,delivery:{mode:'webhook',url,secret:'whsec_'+keys[i].toString('base64')}
 })
 assert.ok((await send('/api/admin/setup',{setupCode,password})).ok)
 cookie=(await send('/api/admin/login',{password})).headers.get('set-cookie').split(';')[0]
 const resource=origin+'/mcp'
 const {client_id}=await (await send('/oauth/register',{redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})).json()
 for(const [i,seat] of ids.entries()){
  assert.ok((await send('/api/seats',{id:seat,enabled:true})).ok)
  const code_verifier=randomBytes(32).toString('base64url')
  const approved=await send('/oauth/authorize',new URLSearchParams({client_id,redirect_uri,resource,
   scope:'chat.read chat.reply',state:randomUUID(),response_type:'code',seat,allow:'yes',
   code_challenge_method:'S256',code_challenge:createHash('sha256').update(code_verifier).digest('base64url')}))
  assert.equal(approved.status,303)
  const code=new URL(approved.headers.get('location')).searchParams.get('code')
  const token=await send('/oauth/token',new URLSearchParams({grant_type:'authorization_code',code,client_id,resource,redirect_uri,code_verifier}))
  const issued=await token.json()
  assert.equal(issued.scope,'chat.read chat.reply')
  assert.equal(issued.expires_in,3600)
  assert.ok(issued.refresh_token)
  tokens.push(issued.access_token)
  refreshTokens.push(issued.refresh_token)
  assert.ok(tokens[i])
  assert.equal((await mcp(i,'events/list')).result.events[0].name,'turn.ready')
  const {result}=await sub(i)
  subscriptions.push(result.id)
  assert.ok(result.id&&Date.parse(result.refreshBefore)<=Date.now()+3600000)
 }
 const roster=async()=> (await (await instance.dispatchFetch(origin+'/api/seats',{headers:{cookie}})).json()).seats
 assert.ok((await roster()).every(s=>s.authorized&&s.subscribed))
 for(const url of ['https://evilopenai.com/','https://openai.com.evil.test','http://events.openai.com/dot1','https://events.openai.com:8443/dot1']){
  assert.equal((await sub(0,url)).error.code,-32602)
 }
 for(verification of ['wrong','large','redirect'])assert.equal((await sub(0)).error.code,-32015)
 verification='ok'
 // Subscription and token clocks are independent. Renew at minute 45,
 // then leave the first turn pending across access-token expiry.
 const advance=async minutes=>assert.ok((await instance.dispatchFetch(origin+'/clock?minutes='+minutes)).ok)
 await advance(45)
 for(const i of ids.keys())assert.equal((await sub(i)).result.id,subscriptions[i])
 await advance(59)
 const old=keys[0]
 keys[0]=randomBytes(32)
 assert.ok((await sub(0)).result.id)
 const ask=async()=> (await (await send('/api/send',{room:'lobby',text:'請 @Dot1開始',key:randomUUID(),dialogueLimit:10})).json()).id
 const run=await ask()
 assert.ok(run)
 assert.equal(events[0].signed[1],events[0].sign(old))
 await advance(59.75)
 assert.deepEqual(await tool(1,'watch_inbox'),{jobs:[]})
 await advance(61)
 const expired=await send('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'check_inbox',arguments:{}}},
   {authorization:'Bearer '+tokens[0]})
 assert.equal(expired.status,401)
 assert.doesNotMatch(expired.headers.get('www-authenticate'),/offline_access/)
 assert.ok((await roster()).every(s=>s.subscribed))
 for(const i of ids.keys()){
  const rotated=await send('/oauth/token',new URLSearchParams({grant_type:'refresh_token',client_id,resource,
   refresh_token:refreshTokens[i],...(i===0?{scope:'chat.read chat.reply'}:{})}))
  assert.equal(rotated.status,200)
  const next=await rotated.json()
  assert.equal(next.scope,'chat.read chat.reply')
  assert.ok(next.refresh_token&&next.refresh_token!==refreshTokens[i])
  assert.ok(next.access_token&&next.access_token!==tokens[i])
  tokens[i]=next.access_token
  refreshTokens[i]=next.refresh_token
 }
 assert.ok((await roster()).every(s=>s.subscribed))
 assert.equal((await sub(0)).result.id,subscriptions[0])
 assert.equal((await roster())[1].watching,true,'the same family survives refresh')
 await advance(61.25)
 assert.equal((await roster())[1].watching,false,'90 seconds have elapsed')
 assert.equal((await roster())[1].subscribed,true)
 // The simulated seats react only to webhooks. No browser polls the room.
 let last=run
 for(let n=0;n<10;n++){
  assert.equal(events.length,n+1)
  const {index,body,valid,id}=events[n]
  assert.ok(valid)
  assert.equal(index,n%4)
  assert.equal(body.eventId,id)
  assert.deepEqual(body.data,{run,message:last})
  const {jobs:[job]}=await tool(index,'check_inbox')
  assert.equal(job.remaining,10-n)
  assert.equal(job.run,run)
  assert.equal(job.reply_to,last)
  const args={room_id:job.room_id,run,reply_to:last,request_id:job.request_id,text:'@'+ids[(index+1)%4]+'接話'}
  const receipt=await tool(index,'send_message',args)
  last=receipt.id
  assert.deepEqual(await tool(index,'send_message',args),{id:last,duplicate:true})
 }
 assert.equal(events.length,10)
 assert.equal(new Set(events.map(e=>e.id)).size,10)
 assert.equal((await store.prepare('SELECT steps FROM dialogues WHERE run=?').bind(run).first()).steps,10)
 for(let i=0;i<4;i++)assert.deepEqual((await tool(i,'check_inbox')).jobs,[])
 const tick=async()=>assert.equal((await instance.dispatchFetch(origin+'/tick')).status,200)
 const due=()=>store.prepare('UPDATE turn_outbox SET due=0').run()
 status=503
 const again=await ask()
 assert.equal(events.length,11)
 await due()
 status=200
 await Promise.all([tick(),tick()])
 assert.equal(events.length,12)
 assert.equal(events[10].id,events[11].id)
 assert.deepEqual(events[10].body,events[11].body)
 assert.ok((await send('/api/dialogue/stop',{room:'lobby',run:again})).ok)
 status=429
 const cancelled=await ask()
 assert.ok((await send('/api/dialogue/stop',{room:'lobby',run:cancelled})).ok)
 await due()
 await tick()
 assert.equal(events.length,13)
 await ask()
 await store.prepare('UPDATE dialogues SET deadline=0 WHERE seat IS NOT NULL').run()
 await due()
 await tick()
 assert.equal(events.length,14)
 assert.match((await store.prepare('SELECT reason FROM dialogues ORDER BY run DESC LIMIT 1').first()).reason,/10 分鐘/)
 // A terminated Worker may have sent the request before recording its outcome.
 const lost=await ask()
 assert.equal((await store.prepare('SELECT attempts FROM turn_outbox').first()).attempts,1)
 await store.prepare("UPDATE turn_outbox SET lease='crashed',attempts=3,due=0").run()
 await tick()
 assert.equal(events.length,15)
 assert.equal(await store.prepare('SELECT 1 FROM turn_outbox').first(),null)
 assert.ok((await send('/api/dialogue/stop',{room:'lobby',run:lost})).ok)
 status=410
 await ask()
 assert.equal((await roster())[0].subscribed,false)
 assert.equal((await roster())[0].authorized,true)
 assert.ok((await sub(1,urls[1],true)).result)
 await send('/oauth/revoke',new URLSearchParams({client_id,token:tokens[2]}))
 // A subscription with time left cannot outlive its last usable credential.
 assert.equal((await roster())[1].subscribed,false)
 assert.equal((await sub(1)).result.id,subscriptions[1])
 assert.equal((await roster())[1].subscribed,true)
 await store.prepare("UPDATE oauth_tokens SET expires=0 WHERE seat='dot2'").run()
 assert.equal((await roster())[1].subscribed,false)
 assert.equal((await send('/oauth/token',new URLSearchParams({grant_type:'refresh_token',client_id,resource,
   refresh_token:refreshTokens[1]}))).status,400)
 await send('/api/seats',{id:'dot4',revoke:true})
 const finalSeats=await roster()
 assert.ok(finalSeats.every(s=>!s.subscribed))
 assert.deepEqual(finalSeats.map(s=>s.authorized),[true,false,false,false])
 await tick()
 assert.equal(await store.prepare('SELECT 1 FROM turn_subscriptions').first(),null)
})

test('legacy mode does not expose attachments',async()=>{
 assert.equal((await post('/api/attachments?name=x.txt',{})).status,404)
 assert.equal((await mf.dispatchFetch(origin+'/api/attachments/'+crypto.randomUUID())).status,404)
})
