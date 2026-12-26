import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cpSync,mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {buildId} from '../scripts/build-id.mjs'
import {
  updateReady, nextFileCursor, markDeleted, acceptsRooms, clockChanged, api, deliveryError, relayTime, unanswered, applySnapshot, prependHistory, asSeconds,clock, date, isOnline, isRun, lastRelay, matchMessage, mergeMessages,
  parseReply, pingPoints, quotedMessage, relayStats, roomError, sampleStats,
  speaker, toTranscript, withQuote, botUsage, defaults, loadStatus, parseStatus, saveStatus, statusRows, statusValue, usageValue
} from '../app/model.ts'

const start=Date.parse('2026-12-12T15:59:59.000Z')
const event='12345678-0000-0000-0000-123456789abc'
const msg=(n,override={})=>({
  id:2*n+1, author:n%2?'luna':'milo', body:'第 '+n+' 則', room:'lab', sent:start+n*500,
  event:event+':'+n,...override
})
const batch=(n,count)=>Array.from({length:count},(_,i)=>msg(n+i))

test('80 + 80 + 5 earlier messages keep order when other rooms consume IDs',()=>{
  let seen=batch(85,80)
  seen=mergeMessages(seen,batch(5,80))
  seen=mergeMessages(seen,batch(0,5))
  assert.deepEqual(seen,batch(0,165))
  assert.equal(mergeMessages(seen,batch(85,80)),seen)
  assert.equal(mergeMessages(seen,[]),seen)
  const joined=mergeMessages(seen,batch(88,80))
  assert.deepEqual(joined,batch(0,168))
  assert.deepEqual(mergeMessages(joined,batch(168,2)),batch(0,170))
})
test('relay inspector ignores interleaved chat and previous runs',()=>{
  const messages=[msg(0,{event:crypto.randomUUID()+':0'}),msg(0),msg(1,{event:'user:1'}),msg(1)]
  const room={total:6,steps:2}
  assert.deepEqual(lastRelay(messages,room),batch(0,2))
  assert.deepEqual(lastRelay(messages.slice(2),room),[])
  assert.deepEqual(lastRelay(messages,{...room,steps:0}),[])
  assert.equal(isRun(msg(1,{event:'reply:7'})),false)
})
test('two messages form one interval, no fabricated measurement at the start',()=>{
  assert.deepEqual(relayStats([msg(0)]),{average:null,duration:0,intervals:[]})
  assert.deepEqual(relayStats(batch(0,2)),{average:500,duration:500,intervals:[500]})
  const s=relayStats(batch(0,10))
  assert.equal(s.intervals.length,9)
  assert.equal(s.duration,4500)
  assert.equal(asSeconds(s.duration),'4.5 秒')
})
test('search matches a speaker or body and treats punctuation literally',()=>{
  assert.equal(matchMessage(msg(0),' MiLo '),true)
  assert.equal(matchMessage(msg(0),'luNa'),false)
  assert.equal(matchMessage(msg(4),'4 則'),true)
  assert.equal(matchMessage(msg(0,{body:'[@Bot] 中文 👋'}),'[@bot]'),true)
  assert.equal(matchMessage(msg(0),'.*'),false)
  assert.equal(speaker(msg(0,{author:'assistant'})),'AI 助理')
})
test('assistant names in earlier transcripts and quotes stay recognizable',()=>{
  const assistant=msg(0,{author:'assistant'})
  assert.equal(relayTime(2005),'2.0 秒')
  assert.equal(quotedMessage(assistant).author,'AI 助理')
  assert.match(toTranscript('測試',[assistant]),/AI 助理/)
  for(const name of ['MCP 助理','AI 助理']){
    assert.equal(matchMessage(assistant,name),true)
    assert.equal(speaker(msg(0,{author:name})),'AI 助理')
    const body=withQuote('收到',{author:name,id:9,excerpt:'舊訊息'})
    assert.deepEqual(parseReply(msg(1,{author:'you',body})),{author:'AI 助理',id:9,excerpt:'舊訊息',text:'收到'})
  }
})
test('delivery errors distinguish rejection from an uncertain receipt',async t=>{
  for(const status of [400,403,404,409,408,503]){
    const reason='<b>房間不存在</b>'
    const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({error:reason},{status}))
    await assert.rejects(api('send',{}),error=>{
      assert.equal(error.status,status)
      const problem=deliveryError(error)
      assert.equal(problem.retry,status===408||status===503)
      if(!problem.retry)assert.equal(problem.message,'沒有送出：'+reason)
      return true
    })
    fetch.mock.restore()
  }
  assert.equal(deliveryError(new TypeError('offline')).retry,true)
})
test('only connected transports show the online indicator',()=>{
  for(const key of ['HTTP','WebSocket'])assert.equal(isOnline(key),true)
  for(const key of ['離線','連線中',''])assert.equal(isOnline(key),false)
})
const source={transport:'WebSocket',running:false,usage:botUsage('milo')}
test('model, context, usage and reset times have no source and missing values are accessible',()=>{
  for(const id of ['milo','luna','dot']){
    const usage=botUsage(id)
    assert.deepEqual(usage,{model:null,context:null,fiveHours:null,fiveReset:null,week:null,weekReset:null})
    const rows=statusRows(defaults.status,{...source,usage,transport:'離線',ms:50})
    assert.deepEqual(rows.map(row=>row.length),[5,3])
    for(const {text,spoken} of rows.flat().slice(1)){
      assert.equal(text,'-')
      assert.equal(spoken,'無資料')
    }
    assert.deepEqual(rows[1].slice(1).map(x=>x.reset),[statusValue(null),statusValue(null)])
    assert.ok(rows[1].every(x=>x.meter.level==='unknown'&&x.meter.used===null))
  }
})
test('progress preserves a measured zero, thresholds and numbers, never estimates missing usage',()=>{
  for(const [used,level] of [[0,'green'],[69,'green'],[70,'yellow'],[89,'yellow'],[90,'red'],[100,'red']]){
    assert.deepEqual(usageValue(used),{text:used+'%',spoken:used+'%',meter:{used,level}})
  }
  for(const missing of [null,undefined,NaN,-1,101]){
    assert.deepEqual(usageValue(missing),{text:'-',spoken:'無資料',meter:{used:null,level:'unknown'}})
  }
})
test('each quota is independent and one switch controls both reset times',()=>{
  for(const key of ['fiveHours','week']){
    const usage={...source.usage,[key]:70,[key==='week'?'weekReset':'fiveReset']:'12:30'}
    const rows=reset=>statusRows({...defaults.status,reset},{...source,usage})[1].slice(1)
    const quotas=rows(true)
    assert.equal(quotas.length,2)
    for(const item of quotas){
      assert.equal(item.text,item.key===key?'70%':'-')
      assert.equal(item.reset.text,item.key===key?'12:30':'-')
    }
    assert.ok(rows(false).every(item=>item.reset===undefined))
  }
})
test('status only shows active progress and distinguishes zero subscriptions from missing data',()=>{
  const metrics=overrides=>statusRows(defaults.status,{...source,ms:18,...overrides})[0].map(item=>item.text)
  const room={total:6,steps:2,subs:0}
  assert.deepEqual(metrics({transport:'HTTP'}),['閒置','-','-','18 ms','-'])
  assert.deepEqual(metrics({room}),['閒置','-','-','18 ms','0'])
  assert.deepEqual(metrics({room,running:true}),['接力中','-','2 / 6 則','18 ms','0'])
  for(const transport of ['連線中','離線']){
    assert.deepEqual(metrics({transport,room,running:true}),[transport,'-','-','-','0'])
  }
})
test('absent, legacy and invalid status fields default to enabled without losing valid choices',()=>{
  assert.deepEqual(Object.values(defaults.status),Array(9).fill(true))
  for(const raw of [null,'','{','null','[]','false','{}','{"week":"false","relay":0,"latency":null}']){
    assert.deepEqual(parseStatus(raw),defaults.status)
  }
  assert.deepEqual(parseStatus('{"fiveHours":false,"weekReset":123,"unknown":true}'),{...defaults.status,fiveHours:false})
})
test('browser storage preserves choices, including all off and reopening one item',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  t.after(()=>{
    if(original) Object.defineProperty(globalThis,'localStorage',original)
    else delete globalThis.localStorage
  })
  const data=new Map()
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)
  }})
  assert.deepEqual(loadStatus(),defaults.status)
  const choices={...defaults.status,connection:false,week:false,reset:false}
  const reload=value=>{
    assert.equal(saveStatus(value),true)
    assert.deepEqual(JSON.parse(data.get('botspace-status')),value)
    return loadStatus()
  }
  const visible=value=>statusRows(reload(value),source).flat().map(item=>item.key)
  assert.deepEqual(visible(choices),['model','relay','latency','subscriptions','context','fiveHours'])
  const hidden=Object.fromEntries(Object.keys(defaults.status).map(key=>[key,false]))
  assert.deepEqual(visible(hidden),[])
  assert.deepEqual(visible({...hidden,reset:true}),[])
  assert.deepEqual(visible({...hidden,fiveHours:true}),['fiveHours'])
  assert.equal(visible(defaults.status).length,8)
})
test('room validation matches the current server bounds before submit',()=>{
  assert.match(roomError('  milo ',[{label:'Milo'}]),/同名/)
  assert.match(roomError(' \t',[]),/輸入/)
  assert.match(roomError('訊'.repeat(25),[]),/24/)
  assert.equal(roomError('訊'.repeat(24),[]),'')
  assert.match(roomError('新房間',Array(35).fill({label:'A'})),/35/)
})
test('mobile quote round trips without a second notification',()=>{
  const quote=quotedMessage(msg(1,{body:'@Dot 你好\n\n@Milo ping'}))
  const text='確認收到！\n謝謝'
  const body=withQuote(text,quote)
  assert.doesNotMatch(body,/@/)
  assert.deepEqual(parseReply(msg(2,{body,author:'you'})),{...quote,text})
  assert.equal(parseReply(msg(2,{body})),null)
  assert.equal(withQuote(text),text)
  assert.equal(quotedMessage(msg(1,{body:'星'.repeat(149)+'🚀✨'})).excerpt,'星'.repeat(149)+'🚀…')
})
test('plot keeps one point centered and a stable range for equal values',()=>{
  assert.deepEqual(pingPoints([]),[])
  assert.deepEqual(pingPoints([35]),[{x:180,y:14}])
  assert.deepEqual(pingPoints([35,35]),[{x:10,y:14},{x:350,y:14}])
  const points=pingPoints(Array.from({length:20},(_,i)=>45+i))
  assert.equal(points.length,20)
  assert.ok(points.every(p=>p.x>=10&&p.x<=350&&p.y>=14&&p.y<=104))
  assert.equal(sampleStats([]),null)
  assert.deepEqual(sampleStats([39,40,44,47]),{min:39,max:47,mean:43})
})
test('transcript includes the local calendar date, author and original newlines',()=>{
  const s=msg(0,{body:'第一行\n第二行'})
  const next=msg(2)
  const t=toTranscript('跨日驗證',[s,next])
  assert.ok(t.includes('['+date(start)+' '+clock(start)+'] Milo\n第一行\n第二行'))
  assert.ok(t.includes('['+date(next.sent)+' '+clock(next.sent)+'] Milo'))
  assert.ok(t.startsWith('跨日驗證\n\n'))
  if(process.env.TZ==='Asia/Taipei')assert.notEqual(date(start),date(next.sent))
})

test('only saved user messages for a rule bot are eligible for a reply retry',()=>{
  const pending = (room,body,extra={})=>{
    const item=msg(1,{room,body,author:'you',event:'user:key',...extra})
    return unanswered([item],{id:room,latest:item.id}).has(item.id)
  }
  for(const room of ['milo','luna'])assert.ok(pending(room,'早安'))
  assert.equal(pending('milo','@Dot1 早安',{turnStart:1}),false)
  assert.equal(pending('lab','@Milo @Dot 1',{turnStart:1}),false)
  for(const text of ['@MiLo ping','請@Luna 回覆','> @Dot\n@Luna','@Dot @Milo @Luna'])assert.ok(pending('lab',text))
  for(const text of ['普通文字','@Dot','「我 #7：@Milo」\n好','> @Luna','`@Milo`','```ts\n@Luna\n```',
    '~~~\n@Milo\n~~~','team@Milo.test','\\@Luna','@Lunar'])assert.equal(pending('lab',text),false,text)
  for(const author of ['assistant','luna','milo'])assert.equal(pending('lab','@Luna',{author}),false)
  for(const event of ['seed1','user:','assistant:key','reply:1'])assert.equal(pending('milo','ping',{event}),false)
})

test('retry candidates require a complete suffix through the room cursor across pagination and gaps',()=>{
  const question=msg(1,{author:'you',body:'@Luna ping',event:'user:key'})
  const answer=msg(50,{event:'reply:'+question.id})
  const room={id:'lab',latest:answer.id}
  assert.equal(unanswered([question],room).size,0)
  assert.equal(unanswered([question],undefined).size,0)
  assert.equal(unanswered([question],{id:'ideas',latest:question.id}).size,0)
  const old={id:'lab',items:[question],older:false,loaded:true}
  const tail=batch(60,80)
  const reset=applySnapshot(old,{room:'lab',messages:tail,truncated:true})
  const current={id:'lab',latest:tail.at(-1).id}
  assert.equal(unanswered(reset.items,current).size,0)
  assert.equal(prependHistory(reset,'lab',question.id,[question]),reset)
  const loaded=page=>prependHistory(reset,'lab',tail[0].id,page).items
  assert.equal(unanswered(loaded([question,answer]),current).size,0)
  assert.deepEqual([...unanswered(loaded([question]),current)],[question.id])
  assert.equal(unanswered(loaded([question]),{...current,latest:current.latest+1}).size,0)
})

test('missing list requires the same local version even with concurrent pulls',()=>{
  assert.equal(acceptsRooms({rooms:[]}),true)
  assert.equal(acceptsRooms({roomsVersion:'A'},'A'),true)
  assert.equal(acceptsRooms({roomsVersion:'A'},'B'),false)
  assert.equal(acceptsRooms({}),false)
  assert.equal(acceptsRooms({roomsVersion:'A'}),false)
})
test('idle polls wake the view only at midnight, relay expiry or a missing reply deadline',()=>{
  const t=new Date(2026,1,1,23,59,59).getTime()
  const rooms=[{until_at:t+300}]
  assert.equal(clockChanged(t,t+200,rooms,Infinity),false)
  assert.equal(clockChanged(t,t+300,rooms,Infinity),true)
  assert.equal(clockChanged(t+300,t+400,rooms,t+500),false)
  assert.equal(clockChanged(t+300,t+500,rooms,t+500),true)
  assert.equal(clockChanged(t+500,t+800,rooms,t+500),false)
  assert.equal(clockChanged(t,t+1000,[],Infinity),true)
})

test('a second initial snapshot cannot skip deletions, including during a history load',()=>{
  const initial=nextFileCursor(undefined,{fileCursor:0})
  const second=nextFileCursor(initial,{fileCursor:1})
  assert.equal(second,0)
  const delta={fileCursor:1,deletedFiles:['gone']}
  assert.equal(nextFileCursor(second,delta),1)
  const stale=[msg(1,{attachments:[{id:'gone',name:'previous.png',mime:'image/png',size:99}]}),msg(2)]
  const removed=new Set(delta.deletedFiles)
  const corrected=markDeleted(stale,removed)
  assert.deepEqual(corrected[0].attachments,[{id:'gone',name:'附件已刪除',mime:'',size:0,deleted:true}])
  assert.equal(corrected[1],stale[1])
  assert.equal(markDeleted(corrected,removed),corrected)
})

test('an update is offered only for a different, valid and undismissed build',()=>{
  const [own,next,later]=['a','b','c'].map(c=>c.repeat(16))
  assert.equal(updateReady(own,next,undefined),true)
  assert.equal(updateReady(own,own,undefined),false)
  assert.equal(updateReady(own,next,next),false)
  assert.equal(updateReady(own,later,next),true)
  for(const bad of [undefined,null,'',7,{},'dev',own+'a','A'.repeat(16)]){
    assert.equal(updateReady(own,bad,undefined),false)
    assert.equal(updateReady(bad,next,undefined),false)
  }
})
test('the build ID depends on the sources, not on where or when they are built',()=>{
  const root=fileURLToPath(new URL('..',import.meta.url)),copy=mkdtempSync(join(tmpdir(),'tusita-build-'))
  try{
    for(const path of ['app','lib','public','worker','package.json','package-lock.json','vite.config.ts'])
      cpSync(join(root,path),join(copy,path),{recursive:true})
    const id=buildId(root)
    assert.match(id,/^[0-9a-f]{16}$/)
    assert.equal(buildId(copy),id)
    writeFileSync(join(copy,'app/.DS_Store'),'x')
    mkdirSync(join(copy,'docs'))
    writeFileSync(join(copy,'docs/API.md'),'x')
    assert.equal(buildId(copy),id)
    writeFileSync(join(copy,'worker/extra.ts'),'')
    const added=buildId(copy)
    assert.notEqual(added,id)
    writeFileSync(join(copy,'worker/extra.ts'),'//')
    assert.notEqual(buildId(copy),added)
  }finally{rmSync(copy,{recursive:true,force:true})}
})
