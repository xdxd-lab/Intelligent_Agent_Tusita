import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {roomDB} from './room-db.mjs'
import {handleApi} from '../worker/api.ts'
import {digest,randomToken} from '../worker/admin.ts'
import {bearer} from '../worker/oauth.ts'
import {init} from '../worker/core.ts'

const origin='https://tusita.test'
const setupCode=crypto.randomUUID()
const password=crypto.randomUUID()
function fixture(t){
  const {db,sql}=roomDB(t)
  const env={DB:db,TUSITA_ADMIN_LOGIN:'1',TUSITA_SETUP_CODE:setupCode}
  const call=(path,data,cookie='',source=origin)=>handleApi(new Request(origin+path,{
    method:data?'POST':'GET',headers:{'content-type':'application/json',cookie,...(source?{origin:source}:{})},
    body:data?JSON.stringify(data):undefined
  }),env,{waitUntil(){}})
  const migrate=()=>{for(const f of ['0001_seats','0002_dialogue','0003_turn_events','0004_attachments','0005_attachment_deletion'])sql.exec(readFileSync(new URL('../drizzle/'+f+'.sql',import.meta.url),'utf8'))}
  return {call,env,db,sql,migrate}
}

test('upgrade 0004 with a published file, reclaim its quota and preserve the original receipt',async t=>{
  const {db,sql}=roomDB(t)
  for(const name of ['0001_seats','0002_dialogue','0003_turn_events','0004_attachments'])
    sql.exec(readFileSync(new URL('../drizzle/'+name+'.sql',import.meta.url),'utf8'))
  await init(db)
  const {saveFile,readFile,attachmentApi,matchFiles,adminAccess}=await import('../worker/attachments.ts')
  const session='local-test',id=crypto.randomUUID()
  sql.prepare('INSERT INTO admin_sessions VALUES(?,?)').run(session,Date.now()+60000)
  sql.prepare("INSERT INTO attachments VALUES(?,'you','old.txt','text/plain',1,0,1,0)").run(id)
  sql.prepare("INSERT INTO attachment_chunks VALUES(?,0,'YQ==')").run(id)
  sql.exec(readFileSync(new URL('../drizzle/0005_attachment_deletion.sql',import.meta.url),'utf8'))
  const access=adminAccess(session)
  assert.equal((await readFile(db,access,id)).bytes.toString(),'a')
  sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<32)
    INSERT INTO attachments(id,owner,name,mime,size,created) SELECT 'other'||i,'other','q.txt','text/plain',4194304-(i=1),0 FROM n`)
  const upload=()=>saveFile(db,access,'new.txt',Uint8Array.of(65))
  await assert.rejects(upload,/全站/)
  const request=new Request(origin+'/api/attachments/'+id+'?message=1',{method:'DELETE'})
  assert.equal((await attachmentApi(db,request,session,id)).status,204)
  await matchFiles(db,1,[id])
  assert.equal((await upload()).size,1)
  assert.equal(sql.prepare('SELECT count(*) AS n FROM messages').get().n,7)
})

test('new mode requires a session even with a forged legacy identity or missing setup configuration',async t=>{
  const {call,env}=fixture(t)
  delete env.TUSITA_SETUP_CODE
  assert.equal((await call('/api/state')).status,401)
  assert.equal((await call('/api/admin/setup',{setupCode,password})).status,403)
  env.BOTSPACE_OWNER_ID='legacy'
  const response=await handleApi(new Request(origin+'/api/state',{headers:{'oai-authenticated-user-id':'legacy'}}),env,{})
  assert.equal(response.status,401)
})
test('migration preserves the old rooms, messages and subscriptions and prepares four disabled seats',async t=>{
  const {db,sql,migrate}=fixture(t)
  await init(db)
  sql.exec("INSERT INTO subscriptions VALUES('id','lab','x','https://example.invalid','mock',10)")
  const dump=()=>['rooms','messages','subscriptions'].map(table=>sql.prepare('SELECT * FROM '+table).all())
  const before=dump()
  migrate()
  assert.deepEqual(dump(),before)
  assert.deepEqual(sql.prepare('SELECT name FROM seats WHERE enabled=0 ORDER BY id').all().map(x=>x.name),['Dot 1','Dot 2','Dot 3','Dot 4'])
  for(const table of ['oauth_codes','oauth_clients','oauth_tokens','admin_sessions']){
    assert.equal(sql.prepare('SELECT count(*) n FROM '+table).get().n,0)
  }
})
test('single-use bootstrap, exact Origin, salted login and session invalidation',async t=>{
  const {call,env,sql,migrate}=fixture(t)
  migrate()
  for(const source of ['',origin+'.invalid','null']){
    assert.equal((await call('/api/admin/setup',{setupCode,password},'',source)).status,403)
  }
  assert.equal((await call('/api/admin/setup',{setupCode:'incorrect',password})).status,403)
  const setup=()=>call('/api/admin/setup',{setupCode,password})
  const responses=await Promise.all([setup(),setup()])
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
  assert.equal((await setup()).status,409)
  delete env.TUSITA_SETUP_CODE
  const bad=await call('/api/admin/login',{password:'incorrect'})
  assert.equal(bad.status,401)
  assert.ok(!(await bad.text()).includes('incorrect'))
  const login=await call('/api/admin/login',{password})
  assert.equal(login.status,200)
  const header=login.headers.get('set-cookie')
  for(const property of ['HttpOnly','SameSite=Lax','Secure','Path=/'])assert.ok(header.includes(property))
  const cookie=header.split(';')[0]
  assert.ok(!(await login.text()).includes(cookie.split('=')[1]))
  const saved=JSON.stringify(['administrator','admin_sessions'].map(table=>sql.prepare('SELECT * FROM '+table).all()))
  assert.ok(![password,setupCode,cookie.split('=')[1]].some(value=>saved.includes(value)))
  assert.equal((await call('/api/state',undefined,cookie)).status,200)
  assert.equal((await call('/api/send',{room:'lab',text:'x',key:'y'},cookie,'')).status,403)
  assert.equal((await call('/api/admin/logout',{},cookie)).status,200)
  assert.equal((await call('/api/state',undefined,cookie)).status,401)
  const again=await call('/api/admin/login',{password})
  sql.exec('UPDATE admin_sessions SET expires=0')
  assert.equal((await call('/api/state',undefined,again.headers.get('set-cookie').split(';')[0])).status,401)
})
test('failed sign-in attempts are bounded even in parallel',async t=>{
  const {call,migrate}=fixture(t)
  migrate()
  await call('/api/admin/setup',{setupCode,password})
  const failures=await Promise.all(Array.from({length:9},()=>call('/api/admin/login',{password:'incorrect'})))
  assert.ok(failures.some(r=>r.status===429))
  assert.equal((await call('/api/admin/login',{password})).status,429)
})

test('only the administrator can manage seats, normalize names and invalidate grants',async t=>{
  const {call,migrate,sql}=fixture(t)
  migrate()
  const path='/api/seats'
  assert.equal((await call(path)).status,401)
  await call('/api/admin/setup',{setupCode,password})
  const login=await call('/api/admin/login',{password})
  const cookie=login.headers.get('set-cookie').split(';')[0]
  const edit=(data,id='dot1')=>call(path,{id,...data},cookie)
  const list=async()=> (await (await call(path,undefined,cookie)).json()).seats
  assert.equal((await list()).length,4)
  for(const name of ['','  ','dot','ＤＯＴ','DOT1','dot2','Ｄｏｔ３','dot4','MILO','LuNa','我','Dot 2','dot  2','x\ny','\u202ex','x'.repeat(25),'@bad']){
    assert.equal((await edit({name})).status,400,name)
  }
  assert.equal((await edit({enabled:true},'dot5')).status,400)
  assert.equal((await edit({avatar:'other'})).status,400)
  assert.equal((await edit({generation:10})).status,400)
  const results=await Promise.all([edit({name:'小鹿'}),edit({name:'小鹿'},'dot2')])
  assert.deepEqual(results.map(x=>x.status).sort(),[200,400])
  assert.equal((await edit({name:'小晴',enabled:true,avatar:'pink'})).status,200)
  assert.deepEqual((await list())[0],{id:'dot1',name:'小晴',enabled:true,avatar:'pink',authorized:false,subscribed:false})
  const generation=()=>sql.prepare("SELECT generation n FROM seats WHERE id='dot1'").get().n
  const first=generation()
  assert.equal((await edit({revoke:true})).status,200)
  assert.equal(generation(),first+1)
  assert.equal((await edit({enabled:false})).status,200)
  assert.equal(generation(),first+2)
  assert.equal((await edit({enabled:true})).status,200)
  assert.equal(generation(),first+2)
  assert.equal(sql.prepare("SELECT generation n FROM seats WHERE id='dot2'").get().n,0)
})

test('discovery and dynamic registration are opt-in and reject unlisted callbacks',async t=>{
  const {call,migrate,env}=fixture(t)
  migrate()
  const path='/.well-known/oauth-authorization-server'
  const meta=await (await call(path)).json()
  assert.equal(meta.issuer,origin)
  assert.deepEqual(meta.code_challenge_methods_supported,['S256'])
  const register=uri=>call('/oauth/register',{redirect_uris:[uri],token_endpoint_auth_method:'none'})
  const allowed='https://claude.ai/api/mcp/auth_callback'
  assert.equal((await register(allowed)).status,201)
  for(const suffix of ['?next=x','#x','/','x'])assert.equal((await register(allowed+suffix)).status,400)
  env.TUSITA_CALLBACKS='https://client.invalid/callback'
  assert.equal((await register(env.TUSITA_CALLBACKS)).status,201)
  env.TUSITA_ADMIN_LOGIN='0'
  assert.equal((await call(path)).status,404)
})

test('per-source throttling preserves other sources and sessions, with a bounded global budget',async t=>{
  const {call,migrate,env,sql}=fixture(t)
  migrate()
  await call('/api/admin/setup',{setupCode,password})
  const login=(ip,value)=>handleApi(new Request(origin+'/api/admin/login',{
    method:'POST',headers:{origin,'content-type':'application/json','cf-connecting-ip':ip},body:JSON.stringify({password:value})
  }),env,{})
  sql.exec("INSERT INTO auth_attempts VALUES('old',3,1)")
  for(let i=0;i<6;i++)assert.equal((await login('192.0.2.1','invalid')).status,401)
  assert.equal((await login('192.0.2.1',password)).status,429)
  const other=await login('192.0.2.2',password)
  assert.equal(other.status,200)
  assert.equal(sql.prepare("SELECT count(*) n FROM auth_attempts WHERE bucket='old'").get().n,0)
  const cookie=other.headers.get('set-cookie').split(';')[0]
  let blocked=false
  for(let i=3;i<70;i++){
    const response=await login('192.0.2.'+i,'wrong')
    if(response.status===429){blocked=true;break}
  }
  assert.ok(blocked)
  assert.equal((await call('/api/state',undefined,cookie)).status,200)
})

test('seat names accept Unicode, spaces and 24 characters while dot1 through dot4 stay stable',async t=>{
  const {call,migrate}=fixture(t)
  migrate()
  await call('/api/admin/setup',{setupCode,password})
  const login=await call('/api/admin/login',{password})
  const cookie=login.headers.get('set-cookie').split(';')[0]
  const edit=(id,name)=>call('/api/seats',{id,name},cookie)
  const list=async()=>(await (await call('/api/seats',undefined,cookie)).json()).seats
  const before=await list()
  assert.deepEqual(before.map(seat=>seat.id),['dot1','dot2','dot3','dot4'])
  const cases=[['dot1','小 雪','小 雪'],['dot2','Morning   Star','Morning Star'],['dot3','長名稱'.repeat(8),'長名稱'.repeat(8)],['dot4','第四席位','第四席位']]
  for(const [id,input,expected] of cases){
    assert.equal((await edit(id,input)).status,200)
    assert.equal((await list()).find(seat=>seat.id===id).name,expected)
  }
  assert.equal((await edit('dot1','長'.repeat(25))).status,400)
  assert.equal((await edit('seat1','嘗試更換固定識別')).status,400)
  assert.deepEqual((await list()).map(seat=>seat.id),['dot1','dot2','dot3','dot4'])
})

for(const change of [{enabled:false},{revoke:true}]){
  test('a previously authorized write cannot race past '+Object.keys(change)[0],async t=>{
    const {call,migrate,db,env,sql}=fixture(t)
    migrate()
    await init(db)
    await call('/api/admin/setup',{setupCode,password})
    const login=await call('/api/admin/login',{password})
    const cookie=login.headers.get('set-cookie').split(';')[0]
    const edit=values=>call('/api/seats',{id:'dot1',...values},cookie)
    await edit({enabled:true})
    sql.exec("INSERT INTO oauth_clients VALUES('test','https://claude.ai/api/mcp/auth_callback','none',NULL,0)")
    const access=randomToken()
    sql.prepare("INSERT INTO oauth_tokens VALUES(?,'access','family','dot1',0,'test','chat.read chat.reply',?,?,NULL,0)")
      .run(await digest(access),origin+'/mcp',Date.now()+60000)
    const req=new Request(origin+'/mcp',{headers:{authorization:'Bearer '+access}})
    const grant=await bearer(req,env)
    assert.ok(grant?.write)
    assert.equal((await edit(change)).status,200)
    await assert.rejects(grant.insert(db,'lobby','dot1','late','race'),{status:401})
    assert.equal(sql.prepare("SELECT count(*) n FROM messages WHERE event='race'").get().n,0)
  })
}

test('seat metadata and room list are versioned together for each tab',async t=>{
  const {call,migrate}=fixture(t)
  migrate()
  await call('/api/admin/setup',{setupCode,password})
  const login=await call('/api/admin/login',{password})
  const cookie=login.headers.get('set-cookie').split(';')[0]
  const state=async(version='')=>(await call('/api/state?roomsVersion='+version,undefined,cookie)).json()
  let current=await state()
  assert.equal(current.seats.length,4)
  const old=current.roomsVersion
  for(const change of [{name:'星 光'},{enabled:true},{avatar:'pink'},{enabled:false}]){
    const idle=await state(current.roomsVersion)
    assert.ok(!('rooms' in idle)&&!('seats' in idle))
    assert.equal((await call('/api/seats',{id:'dot1',...change},cookie)).status,200)
    const next=await state(current.roomsVersion)
    assert.notEqual(next.roomsVersion,current.roomsVersion)
    assert.deepEqual(next.rooms,current.rooms)
    assert.deepEqual(next.seats[0],{...current.seats[0],...change})
    current=next
  }
  assert.deepEqual((await state(old)).seats,current.seats)
  assert.deepEqual((await state()).rooms,current.rooms)
})

test('deletion sync bounds catch-up and never skips the next page',async t=>{
  const {sql,db,migrate}=fixture(t)
  migrate()
  await init(db)
  const {fileChanges}=await import('../worker/attachments.ts')
  sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<101)
    INSERT INTO messages(id,room,author,body,sent,event) SELECT i+10,'lobby','you','',0,'test'||i FROM n`)
  sql.exec(`INSERT INTO attachments(id,owner,name,mime,size,created,message,position,deleted)
    SELECT event,'you','','',1,0,id,0,id-10 FROM messages WHERE id>10`)
  assert.deepEqual(await fileChanges(db),{fileCursor:101})
  const page=await fileChanges(db,0)
  assert.equal(page.deletedFiles.length,100)
  assert.equal(page.fileCursor,100)
  assert.deepEqual(await fileChanges(db,page.fileCursor),{fileCursor:101,deletedFiles:['test101']})
})
