import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {roomDB} from './room-db.mjs'
import {init} from '../worker/core.ts'
import {startTurn,answerTurn,stopTurn,currentTurn,inbox} from '../worker/turns.ts'

async function fixture(t){
 const {db,sql}=roomDB(t)
 for(const name of ['0001_seats','0002_dialogue','0003_turn_events','0004_attachments','0005_attachment_deletion','0006_image_previews','0007_inbox_watches'])sql.exec(readFileSync(new URL('../drizzle/'+name+'.sql',import.meta.url),'utf8'))
 await init(db)
 sql.exec('UPDATE seats SET enabled=1')
 const room='lobby'
 const start=async(body='@Dot 1 @Dot 2',limit=3,key='user:q')=>(await startTurn(db,room,body,key,limit)).message.id
 const answer=(seat,run,last,text,key=crypto.randomUUID())=>answerTurn(db,room,seat,text,key,run,last,{sql:'1',args:[]})
 const state=()=>currentTurn(db,room)
 return {db,sql,start,answer,state}
}

test('first enabled mention, four seats, quoted names, live rename, stable receipts and cap',async t=>{
 const {db,sql,start,answer,state}=await fixture(t)
 sql.exec("UPDATE seats SET enabled=0 WHERE id='dot4'")
 const run=await start('@Dot 4 @Dot 1 @Dot 2',6)
 assert.equal(await start('@Dot 4 @Dot 1 @Dot 2',6),run)
 await assert.rejects(start('@Dot 4 @Dot 1 @Dot 2',10))
 await assert.rejects(start('@Dot 2',3,'other'),/停止/)
 sql.exec("UPDATE seats SET enabled=1; UPDATE seats SET name='小 雪',name_key='小 雪' WHERE id='dot2'")
 assert.equal((await inbox(db,'dot2')).length,0)
 assert.deepEqual((await inbox(db,'dot1'))[0].names,['小 雪','Dot 3','Dot 4'])
 const text='「AI 助理 #2：@Dot 1」\n> @Dot 3\n`@Dot 4` @小 雪，請接 @Dot 3'
 const first=await answer('dot1',run,run,text,'first')
 assert.equal((await state()).seat,'dot2')
 assert.equal((await answer('dot1',run,run,text,'first')).message.id,first.message.id)
 await assert.rejects(answer('dot1',run,run,'changed','first'))
 await assert.rejects(answer('dot2',run,run,'stale'),/不要改用一般發言重送/)
 sql.exec("UPDATE seats SET name='太 陽',name_key='太 陽' WHERE id='dot2'")
 let last=first.message.id
 for(const [seat,next] of [[2,3],[3,4],[4,1],[1,3],[3,4]]){
  last=(await answer('dot'+seat,run,last,'@Dot '+next)).message.id
 }
 assert.equal((await state()).steps,6)
 assert.match((await state()).reason,/上限/)
 assert.equal((await inbox(db,'dot4')).length,0)
 await assert.rejects(answer('dot4',run,last,'extra'),/不要改用一般發言重送/)
})

for(const [body,reason] of [['結束',/沒有點名/],['@Dot 1 @Dot 1',/自己/],['@Milo @Luna',/Milo/],['@Luna',/Luna/],['@我',/使用者/],['@Dot 3',/停用/],['> @Dot 2\n~~~js\n@Dot 2\n~~~\n    @Dot 2\n`@Dot 2`',/沒有點名/]]){
 test('end reason for '+body,async t=>{
  const {sql,start,answer,state}=await fixture(t)
  sql.exec("UPDATE seats SET enabled=0 WHERE id='dot3'")
  const run=await start()
  await answer('dot1',run,run,body)
  assert.match((await state()).reason,reason)
 })
}
test('single answer default, invalid limits and mutual exclusion with the rule relay',async t=>{
 const {sql,start,answer,state}=await fixture(t)
 for(const n of [0,2,4,12,21,'3'])await assert.rejects(start('@Dot 1',n))
 sql.exec("UPDATE rooms SET until_at=9000000000000 WHERE id='lobby'")
 await assert.rejects(start(),/停止/)
 sql.exec("UPDATE rooms SET until_at=0 WHERE id='lobby'")
 const run=await start('@Dot 1',1)
 await answer('dot1',run,run,'@Dot 2')
 assert.match((await state()).reason,/一次/)
})
test('only one simultaneous answer wins and stop invalidates that job alone',async t=>{
 const {db,sql,start,answer,state}=await fixture(t)
 const run=await start()
 const race=await Promise.allSettled(['dot2','dot1','dot1'].map(id=>answer(id,run,run,'@Dot 2')))
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
 const last=(await state()).last
 await Promise.allSettled([stopTurn(db,'lobby',run),answer('dot2',run,last,'@Dot 3')])
 assert.match((await state()).reason,/停止/)
 await assert.rejects(answer('dot2',run,last,'late'),/不要改用一般發言重送/)
 const next=await start('@Dot 2',3,'next')
 await assert.rejects(stopTurn(db,'lobby',run))
 assert.equal((await state()).run,next)
 assert.equal(sql.prepare("SELECT count(*) n FROM messages WHERE author='dot1'").get().n,1)
})
for(const [change,reason] of [["UPDATE seats SET enabled=0 WHERE id='dot1'",/停用/],["UPDATE seats SET generation=generation+1 WHERE id='dot1'",/撤銷/],['UPDATE dialogues SET deadline=1',/10 分鐘/],['UPDATE dialogues SET started=1',/60 分鐘/]]){
 test('expire or cancel active work on '+change,async t=>{
  const {sql,start,answer,state}=await fixture(t)
  const run=await start()
  sql.exec(change)
  await assert.rejects(answer('dot1',run,run,'late'),/不要改用一般發言重送/)
  assert.match((await state()).reason,reason)
 })
}

test('a failed queue write rolls back the message, receipt and handoff',async t=>{
 const {db,sql,start,state}=await fixture(t)
 const run=await start()
 const file=crypto.randomUUID()
 sql.prepare("INSERT INTO attachments(id,owner,name,mime,size,created) VALUES(?,'dot1','a.txt','text/plain',1,0)").run(file)
 const submit=()=>answerTurn(db,'lobby','dot1','@Dot 2','again',run,run,{sql:'1',args:[]},[file])
 sql.exec(`INSERT INTO turn_subscriptions VALUES('s','dot2','family','v','mock','mock',NULL,NULL,9000000000000);
 CREATE TRIGGER fail_queue BEFORE INSERT ON turn_outbox BEGIN SELECT RAISE(ABORT,'queue failure'); END;`)
 await assert.rejects(submit(),/queue failure/)
 assert.equal(sql.prepare('SELECT message FROM attachments').get().message,null)
 assert.equal((await state()).steps,0)
 for(const table of ['messages','turn_receipts'])assert.equal(sql.prepare("SELECT count(*) n FROM "+table+" WHERE event='again'").get().n,0)
 sql.exec('DROP TRIGGER fail_queue')
 const saved=await submit()
 assert.equal(sql.prepare('SELECT message FROM attachments').get().message,saved.message.id)
 assert.equal(sql.prepare('SELECT count(*) n FROM turn_outbox').get().n,1)
 await stopTurn(db,'lobby',run)
 assert.equal(sql.prepare('SELECT count(*) n FROM turn_outbox').get().n,0)
})

test('Chinese and Japanese adjacency, aliases, longest name and fullwidth exclusions',async t=>{
 const {db,sql,start,answer,state}=await fixture(t)
 sql.exec("UPDATE seats SET name='小 明',name_key='小 明' WHERE id='dot3';UPDATE seats SET name='小',name_key='小' WHERE id='dot4'")
 for(const [text,seat] of [['@Dot 2你覺得呢','dot2'],['請@Dot 2接著說','dot2'],['@Dot2','dot2'],['@dot2','dot2'],
  ['@Dot 10 @Dot 1','dot1'],['＠Dot 1 @dot2です','dot2'],['@小 明你好','dot3'],['@小花','dot4']]){
  const run=await start(text,3,crypto.randomUUID())
  assert.equal((await state()).seat,seat,text)
  await stopTurn(db,'lobby',run)
 }
 sql.exec("UPDATE seats SET name='小明',name_key='小明' WHERE id='dot3'")
 const run=await start('@小明你怎麼看')
 assert.equal((await state()).seat,'dot3')
 sql.exec("UPDATE seats SET enabled=0 WHERE id='dot2'")
 await answer('dot3',run,run,'我是 @小明，@Dot2 @dot1 請接')
 assert.equal((await state()).seat,'dot1')
})
test('racing rename reparses the current roster once',async t=>{
 const {db,sql,start,state}=await fixture(t)
 const batch=db.batch.bind(db)
 let calls=0
 db.batch=statements=>{
  if(!calls++)sql.exec("UPDATE seats SET name='別名',name_key='別名' WHERE id='dot1'")
  return batch(statements)
 }
 await start('@Dot 1 @Dot 2')
 assert.equal((await state()).seat,'dot2')
 assert.equal(calls,2)
})

test('expired session cannot bind files or start a dialogue',async t=>{
 const {db,sql}=await fixture(t)
 const id=crypto.randomUUID()
 sql.prepare("INSERT INTO attachments(id,owner,name,mime,size,created) VALUES(?,'you','a.txt','text/plain',1,0)").run(id)
 await assert.rejects(startTurn(db,'lobby','@Dot1','expired',3,[id],'expired'),{status:401})
 assert.equal(sql.prepare('SELECT message FROM attachments').get().message,null)
 assert.equal(sql.prepare("SELECT 1 FROM messages WHERE event='expired'").get(),undefined)
})
