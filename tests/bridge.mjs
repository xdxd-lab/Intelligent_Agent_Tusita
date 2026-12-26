import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {get} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import ts from 'typescript'
import {hasEmail} from '../bridge/email.mjs'
import {offlineWorker} from './offline.mjs'

const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const compile=path=>ts.transpile(source(path).replace("from '../package.json' with {type:'json'}","from '../package.json'"),{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022})
const setupCode=randomUUID(),password=randomUUID()+randomUUID()
// On request, the wrapper loses one stored reply, refuses the next replies or delays one refresh. It also counts refreshes.
const entry=`import app from './worker/index.ts'
let lose=false,slow=false,down=0,refreshes=0
export default {async fetch(req,env){
  const path=new URL(req.url).pathname
  if(path==='/lose'){lose=true;return new Response('ok')}
  if(path==='/slow'){slow=true;return new Response('ok')}
  if(path==='/down'){down=3;return new Response('ok')}
  if(path==='/refreshes')return new Response(String(refreshes))
  const body=req.method==='POST'?await req.clone().text():''
  if(path==='/oauth/token'&&body.includes('grant_type=refresh_token'))refreshes++
  if(down&&path==='/mcp'&&body.includes('send_message')){down--;return new Response('down',{status:502})}
  const pending=[]
  const response=await app.fetch(req,env,{waitUntil(p){pending.push(p)}})
  await Promise.all(pending)
  if(lose&&path==='/mcp'&&body.includes('send_message')){lose=false;return new Response('lost',{status:502})}
  if(slow&&path==='/oauth/token'){slow=false;await new Promise(done=>setTimeout(done,1000))}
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
const ask=(text,dialogueLimit,room='lobby')=>api('/api/send',{room,text,key:randomUUID(),...(dialogueLimit?{dialogueLimit}:{})})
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

const bridge=fileURLToPath(new URL('../bridge/',import.meta.url))
function start(args,env={},command=[process.execPath,join(bridge,'index.mjs')]){
  const child=spawn(command[0],[...command.slice(1),...args],{
    env:{...process.env,TUSITA_HOME:home,TUSITA_NO_BROWSER:'1',TUSITA_POLL_MS:'150',TUSITA_PUSH_MS:'1200',...env}})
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
  const read=async()=>JSON.parse((await tool('read_turn')).text)
  const answer=(turn,text)=>tool('reply_turn',{turn,text})
  const open=async()=>{
    const result=await request('initialize',{protocolVersion:'2025-11-25'})
    send({method:'notifications/initialized'})
    return result
  }
  const pushed=async count=>until(()=>pushes().length>=count,'push '+count)
  return {...run,run,request,tool,read,answer,open,pushes,pushed,close:()=>{run.child.stdin.end();return run.done}}
}

async function grant(run,seat,allow='yes'){
  const url=new URL(await until(()=>/http\S+authorize\S+/.exec(run.out)?.[0],'login address'))
  const callback=new URL(url.searchParams.get('redirect_uri'))
  // Neither an unrelated request nor a forged answer consumes the attempt.
  assert.equal((await fetch(callback.origin+'/favicon.ico')).status,404)
  assert.equal((await fetch(callback+'?error=access_denied&state=forged&iss='+encodeURIComponent(site))).status,404)
  // An address that cannot be parsed must not end the login either.
  assert.equal(await new Promise((resolve,reject)=>get({host:callback.hostname,port:callback.port,path:'//'},response=>{
    response.resume();resolve(response.statusCode)}).on('error',reject)),404)
  const answer=await web('/oauth/authorize',{method:'POST',body:new URLSearchParams({...Object.fromEntries(url.searchParams),...(seat?{seat}:{}),allow})})
  if(!seat){assert.equal(answer.status,403);return url}
  assert.equal(answer.status,303)
  assert.equal((await fetch(answer.headers.get('location'))).status,200)
  return url
}
async function login(allow='yes'){
  const run=start(['login',site])
  await grant(run,'dot2',allow)
  assert.equal(await run.done,allow==='yes'?0:1,run.err)
  return run
}

await api('/api/admin/setup',{setupCode,password})
cookie=(await api('/api/admin/login',{password})).headers.get('set-cookie').split(';')[0]
await api('/api/seats',{id:'dot1',enabled:true})
await api('/api/seats',{id:'dot2',name:'小克',enabled:true})

test('replies with an email address are recognized, mentions are not',()=>{
  for(const text of ['me@example.com','信箱是me.name+x@mail.example.com.tw。','ME＠EXAMPLE．COM','ｍｅ＠ｅｘａｍｐｌｅ．ｃｏｍ','me﹫example.com',
    'me @ example.com','me @example.com','me@ example.com','me　＠　example.com','me @ example . com','me@example. com','me@example 。com',
    'me @ example . io','me\u200b@example\u200b.com','<mailto:me@example.com>','me@example.com是我的','@Dot 1 me@example.com'])
    assert.equal(hasEmail(text),true,text)
  for(const text of ['@Dot 1','＠Dot 1','好 @Dot 1','OK @Dot 1','OK@Dot 1','OK ＠Dot 1。','OK @Dot. Next','OK @Dot, see example.com','OK @Dot…Next','OK @Dot。Next',
    'v0.3 @Claude 5.6 請接','OK @GPT-5.6 請接','OK @小克.','OK\n@Dot 1','OK @Dot 1.5','react@18.2.0','react@latest. Then','meet @ noon. Then','example.com'])
    assert.equal(hasEmail(text),false,text)
  assert.equal(hasEmail('OK @GPT.mini 請接',['GPT.mini']),false)
  assert.equal(hasEmail('OK @GPT.mini me@example.com',['GPT.mini']),true)
})

test('local Claude Code seat signs in, wakes, replies once and recovers',{timeout:90000},async()=>{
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

  let seat=early
  const secret='閒聊內容-'+randomUUID()
  let count=seat.pushes().length
  assert.equal((await seat.answer(1,'搶先')).isError,true)
  await ask('@小克 '+secret,3)
  await seat.pushed(count+1)
  assert.ok(!seat.pushes().join().includes(secret),'notifications must not contain chat text')
  // An unread notification repeats once, never more.
  await seat.pushed(count+2)
  await wait(1700)
  assert.equal(seat.pushes().length,count+2)
  const turn=await seat.read()
  assert.match(turn.原始問題,new RegExp(secret))
  assert.deepEqual(turn.可點名,['Dot 1'])
  assert.ok(!JSON.stringify(turn).includes('reply:'),'work identifiers stay in the bridge')
  assert.equal((await seat.tool('reply_turn',{turn:turn.工作編號,text:'x',run:1})).isError,true)
  assert.equal((await seat.tool('reply_turn',{text:'沒有編號'})).isError,true)

  // The site stores this reply, but its answer is lost.
  await fetch(site+'/lose')
  const sent=await Promise.all([seat.answer(turn.工作編號,'第一則 @Dot 1'),seat.answer(turn.工作編號,'第二則')])
  assert.deepEqual(sent.map(r=>r.isError),[false,true])
  assert.deepEqual(await replies(),['第一則 @Dot 1'])
  assert.equal((await seat.answer(turn.工作編號,'再一則')).isError,true)
  assert.match((await seat.tool('read_turn')).text,/沒有輪到/)
  await stop()

  // A reply never moves to newer work.
  count=seat.pushes().length
  await ask('@小克 舊工作')
  await seat.pushed(count+1)
  const old=await seat.read()
  await stop()
  await ask('@小克 新工作')
  assert.match((await seat.answer(old.工作編號,'舊回覆')).text,/重新呼叫 read_turn/)
  assert.equal((await replies()).length,1)
  const fresh=await seat.read()
  assert.match(fresh.原始問題,/新工作/)
  assert.notEqual(fresh.工作編號,old.工作編號)
  assert.equal((await seat.answer(fresh.工作編號,'新回覆')).isError,false)
  assert.deepEqual(await replies(),['第一則 @Dot 1','新回覆'])

  // Work that was read but not answered is announced once more, never a third time.
  count=seat.pushes().length
  await ask('@小克 忘了回')
  await seat.pushed(count+1)
  await wait(900)
  await seat.read()
  await wait(700)
  assert.equal(seat.pushes().length,count+1,'reading restarts the interval')
  await seat.pushed(count+2)
  const forgotten=await seat.read()
  await wait(1700)
  assert.equal(seat.pushes().length,count+2)
  assert.equal((await seat.answer(forgotten.工作編號,'補回')).isError,false)

  // An outage outlasts the retries. The next announcement confirms the original text.
  count=seat.pushes().length
  await ask('@小克 斷線')
  await seat.pushed(count+1)
  const offline=await seat.read()
  await fetch(site+'/down')
  assert.match((await seat.answer(offline.工作編號,'斷線原文')).text,/尚未確認/)
  assert.equal(seat.pushes().length,count+1,'no announcement while sending')
  await wait(700)
  assert.equal(seat.pushes().length,count+1,'sending restarts the interval')
  await seat.pushed(count+2)
  assert.equal((await seat.read()).工作編號,offline.工作編號)
  assert.match((await seat.answer(offline.工作編號,'另一段文字')).text,/先前的原文/)
  assert.equal((await replies()).at(-1),'斷線原文')

  // Unusable text never leaves the bridge, so an outage cannot make it the text to confirm.
  await ask('@小克 太長')
  const strict=await seat.read()
  await fetch(site+'/down')
  for(const text of ['長'.repeat(2001),' \n '])assert.match((await seat.answer(strict.工作編號,text)).text,/2000 字/)
  const kept=(await replies()).length
  for(const text of ['寫信到 private@example.com','寫信到 private ＠ example．com']){
    const refused=await seat.answer(strict.工作編號,text)
    assert.equal(refused.isError,true)
    assert.match(refused.text,/電子郵件地址，沒有送出/)
    assert.doesNotMatch(refused.text+seat.run.err,/private|example/)
  }
  assert.equal((await replies()).length,kept)
  assert.match((await seat.answer(strict.工作編號,'短')).text,/尚未確認/)
  assert.match((await seat.answer(strict.工作編號,'短')).text,/已送出/)

  // A continuous dialogue asks for the next mention and hides the number of replies left.
  await ask('@小克 請和 @Dot 1 持續聊',100)
  const open=await seat.read()
  assert.match(open.說明,/持續對話.*可點名/)
  assert.equal('剩餘則數' in open,false)
  assert.ok(open.可點名.length)
  await stop()

  // Two rooms wait at once. An answer to the first is refused after the second was read.
  count=seat.pushes().length
  await ask('@小克 甲工作')
  await seat.pushed(count+1)
  const first=await seat.read()
  await ask('@小克 乙工作',undefined,'ideas')
  await seat.pushed(count+3)
  const next=await seat.read()
  assert.match(next.原始問題,/乙工作/)
  const sofar=(await replies()).length
  assert.match((await seat.answer(first.工作編號,'答甲')).text,/編號不符/)
  assert.equal((await replies()).length,sofar)
  assert.equal((await seat.answer(next.工作編號,'答乙')).isError,false)
  const again=await seat.read()
  assert.match(again.原始問題,/甲工作/)
  assert.equal((await seat.answer(again.工作編號,'答甲')).isError,false)
  assert.deepEqual((await db.prepare("SELECT room,body FROM messages WHERE author='dot2' ORDER BY id DESC LIMIT 2").all()).results,
    [{room:'lobby',body:'答甲'},{room:'ideas',body:'答乙'}])

  // Attachments are limited to the current turn.
  const upload=async(name,body)=>(await (await web('/api/attachments?name='+name,{method:'POST',body})).json()).id
  const note=await upload('note.txt','字'.repeat(21000)),pdf=await upload('a.pdf','%PDF-1.4 test'),other=await upload('b.txt','其他')
  await api('/api/send',{room:'lobby',text:'@小克 看附件',key:randomUUID(),attachments:[note,pdf]})
  assert.equal((await seat.tool('read_file',{id:note})).isError,true)
  await seat.tool('read_turn')
  const shown=(await seat.tool('read_file',{id:note})).text
  assert.match(shown,/只顯示前 10,000 字/)
  assert.equal(shown.split('字'.repeat(10000)).length,2)
  assert.ok(shown.length<10100)
  assert.match((await seat.tool('read_file',{id:pdf})).text,/PDF/)
  assert.equal((await seat.tool('read_file',{id:other})).isError,true)

  // Simultaneous expired requests share one rotation.
  const before=await refreshes()
  await db.prepare("UPDATE oauth_tokens SET expires=1 WHERE kind='access'").run()
  const reads=await Promise.all([1,2,3,4].map(()=>seat.tool('read_turn')))
  assert.ok(reads.every(r=>!r.isError))
  await wait(400)
  assert.equal(await refreshes(),before+1)

  // Closing the window during a rotation must save the new token first. Otherwise the next start revokes the seat.
  for(const end of [run=>run.child.stdin.end(),...['SIGTERM','SIGINT','SIGHUP'].map(signal=>run=>run.child.kill(signal))]){
    const seen=await refreshes()
    await fetch(site+'/slow')
    await db.prepare("UPDATE oauth_tokens SET expires=1 WHERE kind='access'").run()
    await until(async()=>await refreshes()>seen,'rotation')
    end(seat.run)
    await seat.run.done
    seat=claude()
    await seat.open()
    await until(()=>seat.run.err.includes('connected'),'restart')
    assert.equal((await seat.tool('read_turn')).isError,false)
  }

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

test('the launcher signs in once, then starts an isolated Claude Code window',{timeout:60000},async t=>{
  const place=mkdtempSync(join(tmpdir(),'tusita-start-')),report=join(place,'report.json'),fake=join(place,'claude')
  t.after(()=>rmSync(place,{recursive:true,force:true}))
  writeFileSync(fake,`#!${process.execPath}
const {MCP_PROTOCOL_NEGOTIATION,CLAUDE_CODE_DISABLE_CLAUDE_MDS,CLAUDE_CODE_DISABLE_AUTO_MEMORY,TUSITA_NODE,TUSITA_BRIDGE}=process.env
require('node:fs').writeFileSync(${JSON.stringify(report)},JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),
  env:{MCP_PROTOCOL_NEGOTIATION,CLAUDE_CODE_DISABLE_CLAUDE_MDS,CLAUDE_CODE_DISABLE_AUTO_MEMORY,TUSITA_NODE,TUSITA_BRIDGE}}))
process.exit(7)`,{mode:0o755})
  const env={TUSITA_HOME:join(place,'home'),TUSITA_CLAUDE:fake,TUSITA_MODEL:''}
  const says=(run,text)=>until(()=>run.out.includes(text),text)
  const type=(run,text)=>{run.out='';run.child.stdin.write(text+'\n')}

  const first=start(['start'],env)
  await says(first,'請貼上 Tusita 網址')
  type(first,'tusita.example')
  await says(first,'網址格式不對')
  type(first,site)
  // The page makes a local program choose. Nothing is granted without a seat.
  const url=await grant(first)
  const consent=async()=>(await web(url.pathname+url.search)).text()
  const page=await consent()
  assert.match(page,/這台電腦上的程式/)
  assert.match(page,/<option value="" selected disabled>請選擇席位<\/option><option value="dot1">/)
  await grant(first,'dot1')
  await says(first,'席位「Dot 1」')
  type(first,'r')
  await says(first,'直接按 Enter 沿用 '+site)
  assert.match(await consent(),/>Dot 1（已授權）</)
  type(first,'')
  await grant(first,'dot2')
  await says(first,'席位「小克」')
  // Choosing again revokes the seat that was picked by mistake.
  assert.equal((await db.prepare("SELECT count(*) n FROM oauth_tokens WHERE seat='dot1' AND revoked=0").first()).n,0)
  assert.equal(existsSync(report),false)
  type(first,'')
  assert.equal(await first.done,7)
  const {args,cwd,env:passed}=JSON.parse(readFileSync(report,'utf8'))
  assert.deepEqual(args,['--model','sonnet','--tools','','--setting-sources','project','--strict-mcp-config',
    '--mcp-config','mcp.json','--dangerously-load-development-channels','server:tusita'])
  assert.deepEqual(passed,{MCP_PROTOCOL_NEGOTIATION:'legacy',CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',
    TUSITA_NODE:process.execPath,TUSITA_BRIDGE:join(bridge,'index.mjs')})
  assert.ok(cwd.endsWith('/home/workspace'),'Claude Code must not start inside the repository')
  assert.deepEqual(JSON.parse(readFileSync(join(cwd,'.claude/settings.json'),'utf8')),
    {permissions:{allow:['mcp__tusita__read_turn','mcp__tusita__reply_turn','mcp__tusita__read_file']}})
  assert.ok(!readFileSync(join(cwd,'mcp.json'),'utf8').includes(site))

  // Later starts need no input. A busy seat waits instead of signing in again.
  rmSync(report)
  const holder=start(['serve'],env)
  holder.child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  await until(()=>holder.err.includes('connected'),'holder')
  await until(async()=>/>小克（監看中）</.test(await consent()),'watching label')
  await db.prepare(`INSERT INTO turn_subscriptions(id,seat,family,version,url,secret,expires)
    SELECT 'label',seat,family,'v','https://client.invalid','s',? FROM oauth_tokens WHERE seat='dot2' AND revoked=0 AND claim IS NULL LIMIT 1`)
    .bind(Date.now()+60000).run()
  assert.match(await consent(),/>小克（已訂閱）</)
  const again=start(['start'],{...env,TUSITA_MODEL:'opus'})
  await says(again,'席位正在使用中')
  holder.child.stdin.end()
  await holder.done
  type(again,'')
  await says(again,'5 秒後啟動')
  assert.equal(await again.done,7)
  assert.equal(JSON.parse(readFileSync(report,'utf8')).args[1],'opus')

  await api('/api/seats',{id:'dot2',revoke:true})
  const expired=start(['start'],env)
  await says(expired,'席位授權已失效')
  await says(expired,'沿用 '+site)
  type(expired,'q')
  assert.equal(await expired.done,0)

  const missing=start(['start'],{...env,TUSITA_CLAUDE:'',PATH:'',HOME:place})
  // A copy installed for the whole computer is still found.
  if(!['/opt/homebrew/bin/claude','/usr/local/bin/claude'].some(existsSync)){
    assert.equal(await missing.done,1)
    assert.match(missing.err,/找不到 Claude Code/)
  }else missing.child.kill()

  if(!existsSync('/bin/zsh'))return
  const file=[join(bridge,'start.command')]
  const clicked=start([],{...env,TUSITA_NODE:process.execPath},file)
  await says(clicked,'席位授權已失效')
  type(clicked,'q')
  assert.equal(await clicked.done,0)
  assert.doesNotMatch(clicked.err,/Warning/)
  if(['/opt/homebrew/bin/node','/usr/local/bin/node'].some(existsSync))return
  const none=start([],{...env,PATH:'/usr/bin:/bin'},file)
  assert.equal(await none.done,1)
  assert.match(none.out,/找不到 Node.js，需要 22.13 以上/)
  writeFileSync(join(place,'node'),'#!/bin/sh\n[ "$1" = --version ] && echo v18.0.0\nexit 1',{mode:0o755})
  const older=start([],{...env,PATH:place+':/usr/bin:/bin'},file)
  assert.equal(await older.done,1)
  assert.match(older.out,/v18.0.0，版本太舊/)
})
