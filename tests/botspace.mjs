import {DatabaseSync} from 'node:sqlite'
import {readFileSync,readdirSync} from 'node:fs'
import {test} from 'node:test'
import {createHmac} from 'node:crypto'
import assert from 'node:assert/strict'
import {init,history,post,reply,relay,rooms} from '../worker/core.ts'
import {rpc,notify} from '../worker/mcp.ts'
const sql=new DatabaseSync(':memory:')
const migrations=new URL('../drizzle/',import.meta.url)
for(const file of readdirSync(migrations).filter(f=>f.endsWith('.sql')).sort()){
 sql.exec(readFileSync(new URL(file,migrations),'utf8'))
}
const db={
 prepare(q){
  const st=sql.prepare(q)
  let params=[]
  return {bind(...args){params=args;return this},first(){return st.get(...params)??null},all(){return {results:st.all(...params)}},run(){return {meta:st.run(...params)}}}
 },
 batch(arr){return arr.map(s=>s.run())}
}
await init(db)

test('init, duplicate delivery, mentions, room separation',async ()=>{
 await init(db)
 assert.equal((await rooms(db)).length,5)
 assert.equal((await history(db,'lobby')).length,3)
 const msg=await post(db,'lab','you','@Luna ping','one')
 await reply(db,msg);await reply(db,msg)
 assert.equal((await history(db,'lab')).length,3)
 assert.match((await history(db,'lab')).at(-1).body,/Pong/)
 assert.equal(await post(db,'lab','you','@Luna ping','one'),null)
})

test('five rounds and cancellation',async ()=>{
 sql.exec("UPDATE rooms SET run='live',total=10 WHERE id='lab'")
 await relay(db,'lab','live',5,0,async()=>{})
 const seq=(await history(db,'lab')).slice(-10)
 const numbers=seq.map(m=>+m.body.match(/〔(\d+)〕/)[1])
 for(let i=0;i<10;i++){assert.equal(seq[i].author,i%2?'luna':'milo');assert.equal(numbers[i],numbers[0]+Math.floor(i/2))}
 sql.exec("UPDATE rooms SET run='cancel',steps=0 WHERE id='lab'")
 await relay(db,'lab','cancel',3,0,async()=>sql.exec("UPDATE rooms SET run='' WHERE id='lab'"))
 assert.equal((await rooms(db)).find(r=>r.id==='lab').steps,1)
})

const call=async(method,params={},who='demo')=>(await rpc(db,new Request('https://botspace.invalid/mcp',{headers:{'oai-authenticated-user-id':who}}),{id:1,method,params})).json()
test('MCP authenticated read, post, reply, deduplication',async ()=>{
 assert.equal((await call('tools/list')).result.tools.length,3)
 assert.ok((await call('tools/call',{name:'list_rooms'},'')).error)
 const send={name:'send_message',arguments:{room_id:'lobby',text:'@Milo ping',request_id:'first'}}
 for(const duplicate of [false,true])assert.equal(JSON.parse((await call('tools/call',send)).result.content[0].text).duplicate,duplicate)
 const read=await call('tools/call',{name:'read_messages',arguments:{room_id:'lobby'}})
 assert.match(JSON.parse(read.result.content[0].text).at(-1).body,/Pong/)
})

const secret=Buffer.alloc(32,1)
const params={name:'dot.mentioned',arguments:{room_id:'lab'},delivery:{url:'https://chatgpt.com/fixture',mode:'webhook',secret:'whsec_'+secret.toString('base64')}}
// All callbacks stay in this test process, including when a test is run in isolation.
globalThis.fetch=async (_,init)=>Response.json({challenge:JSON.parse(init.body).challenge})
test('mocked webhook challenge, signature, mention filter, no feedback, unsubscribe',async (t)=>{
 const got=[]
 t.mock.method(globalThis,'fetch',async (url,{headers:h,body})=>{
  const id=h['webhook-id']
  assert.equal(h['webhook-signature'],'v1,'+createHmac('sha256',secret).update(id+'.'+h['webhook-timestamp']+'.'+body).digest('base64'))
  const event=JSON.parse(body)
  if(event.challenge)return Response.json({challenge:event.challenge})
  got.push(event);return Response.json({})
 })
 assert.ok((await call('events/subscribe',params)).result.id)
 const mention=await post(db,'lab','you','@Dot hello','two')
 await notify(db,mention);await notify(db,{...mention,author:'assistant'})
 assert.equal(got.length,1)
 assert.equal(got[0].data.text,'@Dot hello')
 await call('events/unsubscribe',params)
 await notify(db,mention)
 assert.equal(got.length,1)
})

const subscription=()=>sql.prepare('SELECT secret,expiry FROM subscriptions WHERE room=?').get('lab')
const rotated={...params,delivery:{...params.delivery,secret:'whsec_'+Buffer.alloc(32,2).toString('base64')}}
for(const scenario of ['initial','renewal','resubscribe']){
 test(`unsubscribe wins during challenge: ${scenario}`,async t=>{
  t.after(()=>sql.exec('DELETE FROM subscriptions'))
  if(scenario==='renewal')assert.ok((await call('events/subscribe',params)).result.id)
  const previous=subscription()
  const started=Promise.withResolvers(),resume=Promise.withResolvers()
  const echo=t.mock.method(globalThis,'fetch',async (_,init)=>{
   started.resolve()
   await resume.promise
   return Response.json({challenge:JSON.parse(init.body).challenge})
  })
  const pending=call('events/subscribe',rotated)
  await started.promise
  echo.mock.restore()
  try{
   if(previous)assert.deepEqual(subscription(),previous)
   else assert.equal((await rooms(db)).find(r=>r.id==='lab').subs,0)
   assert.deepEqual((await call('events/unsubscribe',params)).result,{})
   assert.equal(subscription(),undefined)
   if(scenario==='resubscribe')assert.ok((await call('events/subscribe',params)).result.id)
  }finally{resume.resolve()}
  const response=await pending
  if(scenario==='resubscribe')assert.equal(subscription().secret,params.delivery.secret)
  else assert.equal(subscription(),undefined)
  assert.ok(response.error)
 })
}

test('failed renewal keeps the verified subscription',async t=>{
 t.after(()=>sql.exec('DELETE FROM subscriptions'))
 assert.ok((await call('events/subscribe',params)).result.id)
 const previous=subscription()
 t.mock.method(globalThis,'fetch',async ()=>Response.json({challenge:'wrong'}))
 assert.equal((await call('events/subscribe',rotated)).error.code,-32015)
 assert.deepEqual(subscription(),previous)
})

test('an expired reservation is cleaned up without reviving a late challenge',async t=>{
 t.after(()=>sql.exec('DELETE FROM subscriptions'))
 const later=Date.now()+60000
 const echo=t.mock.method(globalThis,'fetch',async (_,init)=>{
  echo.mock.restore()
  t.mock.method(Date,'now',()=>later)
  await call('events/subscribe',params,'another-owner')
  return Response.json({challenge:JSON.parse(init.body).challenge})
 })
 const late=await call('events/subscribe',rotated)
 const owners=sql.prepare('SELECT owner FROM subscriptions').all().map(row=>row.owner)
 assert.deepEqual(owners,['another-owner'])
 assert.ok(late.error)
})

test('a delayed 410 cannot delete a newly verified subscription',async t=>{
 t.after(()=>sql.exec('DELETE FROM subscriptions'))
 assert.ok((await call('events/subscribe',params)).result.id)
 const started=Promise.withResolvers(),resume=Promise.withResolvers()
 const gone=t.mock.method(globalThis,'fetch',async ()=>{
  started.resolve()
  await resume.promise
  return new Response(null,{status:410})
 })
 const delivery=notify(db,await post(db,'lab','you','@Dot hello','stale'))
 await started.promise
 gone.mock.restore()
 try{
  assert.deepEqual((await call('events/unsubscribe',params)).result,{})
  assert.ok((await call('events/subscribe',rotated)).result.id)
 }finally{resume.resolve()}
 await delivery
 assert.equal(subscription()?.secret,rotated.delivery.secret)
})

test('concurrent challenges cannot exceed the room limit or erase other reservations',async t=>{
 t.after(()=>sql.exec('DELETE FROM subscriptions'))
 const allStarted=Promise.withResolvers()
 let count=0
 t.mock.method(globalThis,'fetch',async (_,init)=>{
  if(++count===9)allStarted.resolve()
  await allStarted.promise
  return Response.json({challenge:JSON.parse(init.body).challenge})
 })
 const responses=await Promise.all(Array.from({length:9},(_,i)=>call('events/subscribe',params,'owner-'+i)))
 assert.equal(responses.filter(x=>x.result?.id).length,8)
 assert.equal(sql.prepare('SELECT count(*) AS n FROM subscriptions').get().n,8)
})

test('retry repairs a missing reply exactly once, only for the original text',async ()=>{
 const retry=text=>call('tools/call',{name:'send_message',arguments:{room_id:'ideas',text,request_id:'retry'}})
 const text='@Luna ping'
 sql.exec(`CREATE TEMP TRIGGER fail_reply BEFORE INSERT ON messages
           WHEN NEW.event LIKE 'reply:%' BEGIN SELECT RAISE(ABORT,'reply failed'); END`)
 try{assert.equal((await retry(text)).result.isError,true)}
 finally{sql.exec('DROP TRIGGER fail_reply')}
 const original=sql.prepare("SELECT id FROM messages WHERE room='ideas' AND author='assistant'").get()
 assert.ok(original)
 const replies=()=>sql.prepare('SELECT body FROM messages WHERE event=?').all('reply:'+original.id)
 assert.equal(replies().length,0)
 assert.equal((await retry('@Milo ping')).result.isError,true)
 assert.equal(replies().length,0)
 for(const response of await Promise.all([retry(text),retry(text)])){
  assert.deepEqual(JSON.parse(response.result.content[0].text),{id:original.id,duplicate:true})
 }
 assert.equal(replies().length,1)
 assert.match(replies()[0].body,/Pong/)
})
