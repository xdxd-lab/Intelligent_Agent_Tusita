import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import ts from 'typescript'
import {offlineWorker} from './offline.mjs'

const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const compile=path=>ts.transpile(source(path).replace("from '../package.json' with {type:'json'}","from '../package.json'"),{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022})
const setupCode=randomUUID(),password=randomUUID()+randomUUID()
// The wrapper loses one confirmed reply on request and counts refreshes.
const entry=`import app from './worker/index.ts'
let lose=false,refreshes=0
export default {async fetch(req,env){
  const path=new URL(req.url).pathname
  if(path==='/lose'){lose=true;return new Response('ok')}
  if(path==='/refreshes')return new Response(String(refreshes))
  const body=req.method==='POST'?await req.clone().text():''
  if(path==='/oauth/token'&&body.includes('grant_type=refresh_token'))refreshes++
  const pending=[]
  const response=await app.fetch(req,env,{waitUntil(p){pending.push(p)}})
  await Promise.all(pending)
  if(lose&&path==='/mcp'&&body.includes('send_message')){lose=false;return new Response('lost',{status:502})}
  return response
}}`
const worker=['index','api','attachments','imagePreview','admin','oauth','seats','turns','events','core','input','mcp','webhooks'].map(name=>'worker/'+name+'.ts')
const mf=offlineWorker({modules:[
  {type:'ESModule',path:'entry.js',contents:entry},
  ...[...worker,'lib/mentions.ts'].map(path=>({type:'ESModule',path,contents:compile(path)})),
  {type:'ESModule',path:'package.json',contents:'export default '+source('package.json')},
  {type:'ESModule',path:'worker/vinext/server/fetch-handler',contents:'export default {fetch(){throw Error("Unexpected page request")}}'}
],compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'bridge'},
bindings:{TUSITA_ADMIN_LOGIN:'1',TUSITA_SETUP_CODE:setupCode}})
const home=mkdtempSync(join(tmpdir(),'tusita-bridge-'))
const children=new Set()
test.after(async()=>{
  for(const child of children)child.kill()
  await mf.dispose()
  rmSync(home,{recursive:true,force:true})
})

const site=(await mf.ready).origin
const db=await mf.getD1Database('DB')
for(const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())
  for(const statement of source('drizzle/'+file).split('--> statement-breakpoint'))if(statement.trim())await db.prepare(statement.trim()).run()

let cookie=''
const web=(path,options={})=>fetch(site+path,{redirect:'manual',...options,headers:{origin:site,cookie,...options.headers}})
const api=async(path,body)=>{
  const response=await web(path,{method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json'}})
  assert.equal(response.status,200,path+' '+await response.clone().text())
  return response
}
const refreshes=async()=>Number(await (await fetch(site+'/refreshes')).text())
const ask=(text,dialogueLimit)=>api('/api/send',{room:'lobby',text,key:randomUUID(),...(dialogueLimit?{dialogueLimit}:{})})
const replies=async()=>(await db.prepare("SELECT body FROM messages WHERE author='dot2' ORDER BY id").all()).results.map(row=>row.body)
const stop=async()=>{
  const {run}=await db.prepare('SELECT max(run) run FROM dialogues').first()
  await api('/api/dialogue/stop',{room:'lobby',run})
}
async function until(check,label){
  for(let i=0;i<200;i++){
    const value=await check()
    if(value)return value
    await wait(50)
  }
  assert.fail('Timed out: '+label)
}

function start(args){
  const child=spawn(process.execPath,[fileURLToPath(new URL('../bridge/index.mjs',import.meta.url)),...args],{
    env:{...process.env,TUSITA_HOME:home,TUSITA_NO_BROWSER:'1',TUSITA_POLL_MS:'150',TUSITA_PUSH_MS:'1200'}})
  children.add(child)
  const run={child,out:'',err:'',done:new Promise(resolve=>child.once('close',code=>{children.delete(child);resolve(code)}))}
  child.stdout.on('data',data=>run.out+=data)
  child.stderr.on('data',data=>run.err+=data)
  return run
}
function claude(){
  const run=start(['serve']);let id=0
  const messages=()=>run.out.split('\n').slice(0,-1).map(line=>JSON.parse(line))
  const pushes=()=>messages().filter(m=>m.method==='notifications/claude/channel').map(m=>m.params.content)
  const send=message=>run.child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
  const request=async(method,params)=>{
    const key=++id
    send({id:key,method,params})
    return (await until(()=>messages().find(m=>m.id===key),method)).result
  }
  const tool=async(name,args={})=>{
    const {content,isError}=await request('tools/call',{name,arguments:args})
    return {content,isError:!!isError,text:content[0].text}
  }
  const open=async()=>{
    const result=await request('initialize',{protocolVersion:'2025-11-25'})
    send({method:'notifications/initialized'})
    return result
  }
  const pushed=async count=>until(()=>pushes().length>=count,'push '+count)
  return {...run,run,request,tool,open,pushes,pushed,close:()=>{run.child.stdin.end();return run.done}}
}

async function login(allow='yes'){
  const run=start(['login',site])
  const url=new URL(await until(()=>/http\S+authorize\S+/.exec(run.out)?.[0],'login address'))
  const callback=new URL(url.searchParams.get('redirect_uri'))
  // Neither an unrelated request nor a forged answer consumes the attempt.
  assert.equal((await fetch(callback.origin+'/favicon.ico')).status,404)
  assert.equal((await fetch(callback+'?error=access_denied&state=forged&iss='+encodeURIComponent(site))).status,404)
  const answer=await web('/oauth/authorize',{method:'POST',body:new URLSearchParams({...Object.fromEntries(url.searchParams),seat:'dot2',allow})})
  assert.equal(answer.status,303)
  assert.equal((await fetch(answer.headers.get('location'))).status,200)
  assert.equal(await run.done,allow==='yes'?0:1,run.err)
  return run
}

test('local Claude Code seat signs in, wakes, replies once and recovers',{timeout:60000},async()=>{
  await api('/api/admin/setup',{setupCode,password})
  cookie=(await api('/api/admin/login',{password})).headers.get('set-cookie').split(';')[0]
  await api('/api/seats',{id:'dot1',enabled:true})
  await api('/api/seats',{id:'dot2',name:'小克',enabled:true})

  const early=claude()
  const hello=await early.open()
  assert.deepEqual(hello.capabilities.experimental,{'claude/channel':{}})
  assert.deepEqual((await early.request('tools/list')).tools.map(t=>t.name),['read_turn','reply_turn','read_file'])
  await early.pushed(1)
  assert.match(early.pushes()[0],/尚未登入/)
  await login('no')

  // A window opened before login starts working as soon as login finishes.
  assert.match((await login()).out,/小克/)
  assert.equal(statSync(join(home,'seat.json')).mode&0o777,0o600)
  assert.equal(statSync(home).mode&0o777,0o700)
  await until(()=>early.run.err.includes('connected'),'connection')
  const watching=async()=>(await (await web('/api/seats')).json()).seats.find(s=>s.id==='dot2').watching
  await until(watching,'watching status')

  // Only one process may hold the seat.
  const second=claude()
  await second.open()
  await second.pushed(1)
  assert.match(second.pushes()[0],/另一個視窗/)
  assert.equal(await start(['login',site]).done,1)
  await second.close()

  const seat=early
  const secret='閒聊內容-'+randomUUID()
  let count=seat.pushes().length
  assert.equal((await seat.tool('reply_turn',{text:'搶先'})).isError,true)
  await ask('@小克 '+secret,3)
  await seat.pushed(count+1)
  assert.ok(!seat.pushes().join().includes(secret),'notifications must not contain chat text')
  // An unread notification repeats once, never more.
  await seat.pushed(count+2)
  await wait(1700)
  assert.equal(seat.pushes().length,count+2)
  const turn=JSON.parse((await seat.tool('read_turn')).text)
  assert.match(turn.原始問題,new RegExp(secret))
  assert.deepEqual(turn.可點名,['Dot 1'])
  assert.ok(!JSON.stringify(turn).includes('reply:'),'work identifiers stay in the bridge')
  assert.equal((await seat.tool('reply_turn',{text:'x',run:1})).isError,true)
  const long=await seat.tool('reply_turn',{text:'長'.repeat(2001)})
  assert.equal(long.isError,true)

  // The site stores this reply, but its answer is lost.
  await fetch(site+'/lose')
  const sent=await Promise.all([seat.tool('reply_turn',{text:'第一則 @Dot 1'}),seat.tool('reply_turn',{text:'第二則'})])
  assert.deepEqual(sent.map(r=>r.isError),[false,true])
  assert.deepEqual(await replies(),['第一則 @Dot 1'])
  assert.equal((await seat.tool('reply_turn',{text:'再一則'})).isError,true)
  assert.match((await seat.tool('read_turn')).text,/沒有輪到/)
  await stop()

  // A reply never moves to newer work.
  count=seat.pushes().length
  await ask('@小克 舊工作')
  await seat.pushed(count+1)
  await seat.tool('read_turn')
  await stop()
  await ask('@小克 新工作')
  assert.match((await seat.tool('reply_turn',{text:'舊回覆'})).text,/重新呼叫 read_turn/)
  assert.equal((await replies()).length,1)
  assert.match((await seat.tool('read_turn')).text,/新工作/)
  // Read work is not announced again.
  await wait(200)
  count=seat.pushes().length
  await wait(1700)
  assert.equal(seat.pushes().length,count)
  assert.equal((await seat.tool('reply_turn',{text:'新回覆'})).isError,false)
  assert.deepEqual(await replies(),['第一則 @Dot 1','新回覆'])

  // Attachments are limited to the current turn.
  const upload=async(name,body)=>(await (await web('/api/attachments?name='+name,{method:'POST',body})).json()).id
  const note=await upload('note.txt','字'.repeat(21000)),pdf=await upload('a.pdf','%PDF-1.4 test'),other=await upload('b.txt','其他')
  await api('/api/send',{room:'lobby',text:'@小克 看附件',key:randomUUID(),attachments:[note,pdf]})
  assert.equal((await seat.tool('read_file',{id:note})).isError,true)
  await seat.tool('read_turn')
  assert.match((await seat.tool('read_file',{id:note})).text,/只顯示前 20,000 字/)
  assert.match((await seat.tool('read_file',{id:pdf})).text,/PDF/)
  assert.equal((await seat.tool('read_file',{id:other})).isError,true)

  // Simultaneous expired requests share one rotation.
  const before=await refreshes()
  await db.prepare("UPDATE oauth_tokens SET expires=1 WHERE kind='access'").run()
  const reads=await Promise.all([1,2,3,4].map(()=>seat.tool('read_turn')))
  assert.ok(reads.every(r=>!r.isError))
  await wait(400)
  assert.equal(await refreshes(),before+1)

  // Revocation ends polling and asks once for a new login. Login then revives the same window.
  count=seat.pushes().length
  await api('/api/seats',{id:'dot2',revoke:true})
  await seat.pushed(count+1)
  assert.match(seat.pushes().at(-1),/重新登入/)
  await wait(600)
  assert.equal(seat.pushes().length,count+1)
  assert.equal((await seat.tool('read_turn')).isError,true)
  await login()
  await until(async()=>!(await seat.tool('read_turn')).isError,'recovery')

  const {access,refresh}=JSON.parse(readFileSync(join(home,'seat.json'),'utf8'))
  for(const value of [access,refresh,secret])assert.ok(!seat.run.err.includes(value))
  for(const value of [access,refresh])assert.ok(!seat.run.out.includes(value))
  await seat.close()
  const out=start(['logout'])
  assert.equal(await out.done,0,out.err)
  assert.match(out.out,/已登出/)
  assert.equal((await db.prepare("SELECT count(*) n FROM oauth_tokens WHERE seat='dot2' AND revoked=0").first()).n,0)
})
