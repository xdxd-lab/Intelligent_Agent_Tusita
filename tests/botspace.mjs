import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createHmac} from 'node:crypto'
import assert from 'node:assert/strict'
import {init,history,post,reply,relay,rooms} from '../worker/core.ts'
import {rpc,notify} from '../worker/mcp.ts'
const sql=new DatabaseSync(':memory:')
sql.exec(readFileSync(new URL('../drizzle/0000_rooms.sql',import.meta.url),'utf8'))
const db={
 prepare(q){
  const st=sql.prepare(q)
  let params=[]
  return {bind(...args){params=args;return this},first(){return st.get(...params)??null},all(){return {results:st.all(...params)}},run(){return {meta:st.run(...params)}}}
 },
 batch(arr){return arr.map(s=>s.run())}
}
await init(db);await init(db)
assert.equal((await rooms(db)).length,5)
assert.equal((await history(db,'lobby')).length,3)
const msg=await post(db,'lab','you','@Luna ping','one')
await reply(db,msg);await reply(db,msg)
assert.equal((await history(db,'lab')).length,3)
assert.match((await history(db,'lab')).at(-1).body,/Pong/)
assert.equal(await post(db,'lab','you','@Luna ping','one'),null)
console.log('PASS init, duplicate delivery, mentions, room separation')
sql.exec("UPDATE rooms SET run='live',total=10 WHERE id='lab'")
await relay(db,'lab','live',5,0,async()=>{})
const seq=(await history(db,'lab')).slice(-10)
const numbers=seq.map(m=>+m.body.match(/〔(\d+)〕/)[1])
for(let i=0;i<10;i++){assert.equal(seq[i].author,i%2?'luna':'milo');assert.equal(numbers[i],numbers[0]+Math.floor(i/2))}
sql.exec("UPDATE rooms SET run='cancel',steps=0 WHERE id='lab'")
await relay(db,'lab','cancel',3,0,async()=>sql.exec("UPDATE rooms SET run='' WHERE id='lab'"))
assert.equal((await rooms(db)).find(r=>r.id==='lab').steps,1)
console.log('PASS five rounds and cancellation')
const call=async(method,params={},who='demo')=>(await rpc(db,new Request('https://botspace.invalid/mcp',{headers:{'oai-authenticated-user-id':who}}),{id:1,method,params})).json()
assert.equal((await call('tools/list')).result.tools.length,3)
assert.ok((await call('tools/call',{name:'list_rooms'},'')).error)
const send={name:'send_message',arguments:{room_id:'lobby',text:'@Milo ping',request_id:'first'}}
for(const duplicate of [false,true])assert.equal(JSON.parse((await call('tools/call',send)).result.content[0].text).duplicate,duplicate)
const read=await call('tools/call',{name:'read_messages',arguments:{room_id:'lobby'}})
assert.match(JSON.parse(read.result.content[0].text).at(-1).body,/Pong/)
console.log('PASS MCP authenticated read, post, reply, deduplication')
const secret=Buffer.alloc(32,1)
const params={name:'dot.mentioned',arguments:{room_id:'lab'},delivery:{url:'https://chatgpt.com/fixture',mode:'webhook',secret:'whsec_'+secret.toString('base64')}}
let got=[]
globalThis.fetch=async (url,{headers:h,body})=>{
 const id=h['webhook-id']
 assert.equal(h['webhook-signature'],'v1,'+createHmac('sha256',secret).update(id+'.'+h['webhook-timestamp']+'.'+body).digest('base64'))
 const event=JSON.parse(body)
 if(event.challenge)return Response.json({challenge:event.challenge})
 got.push(event);return Response.json({})
}
assert.ok((await call('events/subscribe',params)).result.id)
const mention=await post(db,'lab','you','@Dot hello','two')
await notify(db,mention);await notify(db,{...mention,author:'assistant'})
assert.equal(got.length,1)
assert.equal(got[0].data.text,'@Dot hello')
await call('events/unsubscribe',params)
await notify(db,mention)
assert.equal(got.length,1)
console.log('PASS mocked webhook challenge, signature, mention filter, no feedback, unsubscribe')
