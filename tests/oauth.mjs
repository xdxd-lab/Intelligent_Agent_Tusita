import assert from 'node:assert/strict'
import {randomBytes,createHash,randomUUID} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {test} from 'node:test'
import {offlineWorker} from './offline.mjs'
import ts from 'typescript'

const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const compile=path=>ts.transpile(source(path).replace("from '../package.json' with {type:'json'}","from '../package.json'"),{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022})
const origin='https://tusita.test', setupCode=randomUUID(), password=randomUUID()+randomUUID()
const entry=`import app from './worker/index.ts'; export default {async fetch(req,env){const pending=[];const response=await app.fetch(req,env,{waitUntil(p){pending.push(p)}});await Promise.all(pending);return response}}`
const mf=offlineWorker({modules:[
 {type:'ESModule',path:'entry.js',contents:entry},
 ...['worker/index.ts','worker/api.ts','worker/admin.ts','worker/oauth.ts','worker/seats.ts','worker/core.ts','worker/input.ts','worker/mcp.ts','worker/webhooks.ts','lib/mentions.ts'].map(path=>({type:'ESModule',path,contents:compile(path)})),
 {type:'ESModule',path:'package.json',contents:'export default '+source('package.json')},
 {type:'ESModule',path:'worker/vinext/server/fetch-handler',contents:'export default {fetch(){throw Error("Unexpected page request")}}'}
],compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'oauth-red'},bindings:{TUSITA_ADMIN_LOGIN:'1',TUSITA_SETUP_CODE:setupCode,TUSITA_CALLBACKS:'https://client.invalid/callback'}})
test.after(()=>mf.dispose())
const db=await mf.getD1Database('DB')
for(const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())for(const statement of source('drizzle/'+file).split('--> statement-breakpoint'))if(statement.trim())await db.prepare(statement.trim()).run()
const call=(path,method='GET',body,headers={})=>mf.dispatchFetch(origin+path,{method,headers,body,redirect:'manual'})
const form=(fields,headers={})=>call('/oauth/token','POST',new URLSearchParams(fields),{'content-type':'application/x-www-form-urlencoded',...headers})
function verifier(){return randomBytes(32).toString('base64url')}
function challenge(v){return createHash('sha256').update(v).digest('base64url')}
async function setupAndEnable(){
 const set=await call('/api/admin/setup','POST',JSON.stringify({setupCode,password}),{'content-type':'application/json',origin})
 assert.equal(set.status,200,'admin setup must succeed in isolated D1')
 const login=await call('/api/admin/login','POST',JSON.stringify({password}),{'content-type':'application/json',origin})
 assert.equal(login.status,200,'admin login must create a session')
 const cookie=login.headers.get('set-cookie').split(';')[0]
 const seat=await call('/api/seats','POST',JSON.stringify({id:'dot1',enabled:true}),{'content-type':'application/json',origin,cookie})
 assert.equal(seat.status,200,'admin must enable dot1')
 return cookie
}

test('workerd OAuth DCR, seat consent, PKCE, resource binding, rotation and replay revocation',async()=>{
 const cookie=await setupAndEnable()
 const listing=await call('/mcp','POST',JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}),{'content-type':'application/json'})
 const tools=(await listing.json()).result.tools
 assert.equal(tools.length,4)
 for(const tool of tools){
  assert.deepEqual(tool.securitySchemes,[{type:'oauth2',scopes:tool.name==='send_message'?['chat.read','chat.reply']:['chat.read']}])
  assert.deepEqual(tool._meta.securitySchemes,tool.securitySchemes)
  assert.equal(tool._meta['openai/profile'],tool.name==='get_profile'?true:undefined)
 }
 const metadata=await call('/.well-known/oauth-authorization-server')
 assert.equal(metadata.status,200,'authorization server discovery must be available')
 const meta=await metadata.json()
 assert.equal(meta.authorization_endpoint,origin+'/oauth/authorize')
 assert.equal(meta.token_endpoint,origin+'/oauth/token')
 const protectedResource=await call('/.well-known/oauth-protected-resource/mcp')
 assert.equal(protectedResource.status,200)
 assert.equal((await protectedResource.json()).authorization_servers[0],origin)
 const badDcr=await call('/oauth/register','POST',JSON.stringify({redirect_uris:['https://evil.invalid/cb'],token_endpoint_auth_method:'none'}),{'content-type':'application/json'})
 assert.ok(badDcr.status>=400&&badDcr.status<500)
 const redirectUri='https://client.invalid/callback'
 const registration=await call('/oauth/register','POST',JSON.stringify({redirect_uris:[redirectUri],token_endpoint_auth_method:'none'}),{'content-type':'application/json'})
 assert.equal(registration.status,201)
 const client=(await registration.json()).client_id
 assert.ok(client)
 const resource=origin+'/mcp',scope='chat.read chat.reply offline_access',v=verifier(),state=randomUUID()
 const params=new URLSearchParams({client_id:client,redirect_uri:redirectUri,resource,scope,code_challenge_method:'S256',code_challenge:challenge(v),response_type:'code',state})
 const missingPkce=await call('/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirectUri,resource,scope,response_type:'code'}))
 assert.ok(missingPkce.status>=400&&missingPkce.status<500)
 const page=await call('/oauth/authorize?'+params,'GET',undefined,{cookie})
 assert.equal(page.headers.get('referrer-policy'),'same-origin')
 assert.ok(page.status===200||page.status===303,'GET authorize must present same-origin consent')
 const consent=await call('/oauth/authorize','POST',new URLSearchParams({client_id:client,redirect_uri:redirectUri,resource,scope,code_challenge_method:'S256',code_challenge:challenge(v),response_type:'code',state,seat:'dot1',allow:'yes'}),{'content-type':'application/x-www-form-urlencoded',origin,cookie})
 assert.equal(consent.status,303)
 assert.equal(consent.headers.get('referrer-policy'),'no-referrer')
 const location=new URL(consent.headers.get('location'))
 assert.equal(location.origin+location.pathname,redirectUri)
 assert.equal(location.searchParams.get('state'),state)
 assert.equal(location.searchParams.get('iss'),origin)
 const code=location.searchParams.get('code');assert.ok(code)
 const noResourceCode=await form({grant_type:'authorization_code',client_id:client,code,redirect_uri:redirectUri,code_verifier:v})
 assert.ok(noResourceCode.status>=400&&noResourceCode.status<500,'token endpoint must require resource')
 const mismatch=await form({grant_type:'authorization_code',client_id:client,code,redirect_uri:redirectUri,code_verifier:v,resource:origin+'/other'})
 assert.ok(mismatch.status>=400&&mismatch.status<500)
 assert.equal((await form({grant_type:'authorization_code',client_id:client,code,redirect_uri:redirectUri,code_verifier:verifier(),resource})).status,400)
 assert.equal((await call('/oauth/authorize?'+params+'&state=x')).status,400)
 const approve=(source=origin)=>call('/oauth/authorize','POST',new URLSearchParams({...Object.fromEntries(params),seat:'dot1',allow:'yes'}),{'content-type':'application/x-www-form-urlencoded',origin:source,cookie})
 assert.equal((await approve('https://other.invalid')).status,403)
 const redeem=()=>form({grant_type:'authorization_code',client_id:client,code,redirect_uri:redirectUri,code_verifier:v,resource})
 const exchanges=await Promise.all([redeem(),redeem()])
 assert.deepEqual(exchanges.map(r=>r.status).sort(),[200,400])
 const token=exchanges.find(response=>response.ok)
 assert.equal(token.status,200)
 const replayed=await token.json()
 assert.equal((await form({grant_type:'refresh_token',client_id:client,refresh_token:replayed.refresh_token,resource})).status,400)
 const fresh=new URL((await approve()).headers.get('location')).searchParams.get('code')
 const issued=await (await form({grant_type:'authorization_code',client_id:client,code:fresh,redirect_uri:redirectUri,code_verifier:v,resource})).json()
 assert.ok(issued.access_token&&issued.refresh_token)
 const mcp=(access,name,args={})=>call('/mcp','POST',JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}),{
  'content-type':'application/json',authorization:'Bearer '+access
 })
 const unauthenticated=await call('/mcp','POST',JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_profile',arguments:{}}}),{'content-type':'application/json'})
 assert.equal(unauthenticated.status,401,'MCP must reject missing Bearer credentials')
 const payload=async response=>{
  const data=await response.json()
  assert.equal(data.error,undefined)
  return JSON.parse(data.result.content[0].text)
 }
 assert.equal((await mcp(replayed.access_token,'get_profile')).status,401)
 const profile=await payload(await mcp(issued.access_token,'get_profile'))
 assert.deepEqual(profile,{id:'dot1',name:'Dot 1',avatar:'mint',enabled:true})
 assert.ok(Array.isArray(await payload(await mcp(issued.access_token,'list_rooms'))))
 assert.ok(Array.isArray(await payload(await mcp(issued.access_token,'read_messages',{room_id:'lobby'}))))
 const firstSend=await payload(await mcp(issued.access_token,'send_message',{room_id:'lobby',text:'OAuth seat one',request_id:'same-request'}))
 assert.equal(firstSend.duplicate,false)
 const mint=async(seat,requestedScope)=>{
  const pkce=verifier(),csrf=randomUUID(),query=new URLSearchParams({client_id:client,redirect_uri:redirectUri,resource,scope:requestedScope,
   code_challenge_method:'S256',code_challenge:challenge(pkce),response_type:'code',state:csrf})
  const view=await call('/oauth/authorize?'+query,'GET',undefined,{cookie})
  assert.equal(view.status,200)
  const approved=await call('/oauth/authorize','POST',new URLSearchParams({client_id:client,redirect_uri:redirectUri,resource,scope:requestedScope,
   code_challenge_method:'S256',code_challenge:challenge(pkce),response_type:'code',state:csrf,seat,allow:'yes'}),
   {'content-type':'application/x-www-form-urlencoded',origin,cookie})
  assert.equal(approved.status,303)
  const oneTimeCode=new URL(approved.headers.get('location')).searchParams.get('code')
  const response=await form({grant_type:'authorization_code',client_id:client,code:oneTimeCode,redirect_uri:redirectUri,code_verifier:pkce,resource})
  assert.equal(response.status,200)
  return (await response.json()).access_token
 }
 const readAccess=await mint('dot1','chat.read')
 assert.ok(Array.isArray(await payload(await mcp(readAccess,'list_rooms'))))
 assert.equal((await mcp(readAccess,'send_message',{room_id:'lobby',text:'forbidden',request_id:'read-only'})).status,403)
 const enable=async(id,changes)=>call('/api/seats','POST',JSON.stringify({id,...changes}),{'content-type':'application/json',origin,cookie})
 assert.equal((await enable('dot2',{enabled:true})).status,200)
 const secondAccess=await mint('dot2','chat.read chat.reply')
 const secondSend=await payload(await mcp(secondAccess,'send_message',{room_id:'lobby',text:'OAuth seat two',request_id:'same-request'}))
 assert.equal(secondSend.duplicate,false)
 assert.notEqual(secondSend.id,firstSend.id,'same request_id in different seats must not collide')
 const again=await payload(await mcp(issued.access_token,'send_message',{room_id:'lobby',text:'OAuth seat one',request_id:'same-request'}))
 assert.deepEqual(again,{id:firstSend.id,duplicate:true})
 const log=await payload(await mcp(readAccess,'read_messages',{room_id:'lobby'}))
 assert.equal(log.find(item=>item.id===firstSend.id).author,'dot1')
 assert.equal(log.find(item=>item.id===secondSend.id).author,'dot2')
 const spoof=await mcp(secondAccess,'send_message',{room_id:'lobby',text:'spoof',request_id:'bad',author:'dot1'})
 assert.ok((await spoof.json()).result.isError)
 const rotate=()=>form({grant_type:'refresh_token',client_id:client,refresh_token:issued.refresh_token,resource})
 const racing=await Promise.all([rotate(),rotate()])
 assert.equal(racing.filter(r=>r.status===200).length,1,'only one concurrent refresh replay may rotate')
 assert.equal(racing.filter(r=>r.status>=400&&r.status<500).length,1)
 const newer=await racing.find(r=>r.status===200).json();assert.ok(newer.refresh_token)
 const revokedFamily=await form({grant_type:'refresh_token',client_id:client,refresh_token:newer.refresh_token,resource})
 assert.ok(revokedFamily.status>=400&&revokedFamily.status<500,'replaying an old refresh token must revoke its family')
 const revoke=await call('/oauth/revoke','POST',new URLSearchParams({token:issued.access_token,token_type_hint:'access_token',client_id:client}),{'content-type':'application/x-www-form-urlencoded'})
 assert.equal(revoke.status,200)
 const noResource=await form({grant_type:'refresh_token',client_id:client,refresh_token:issued.refresh_token})
 assert.ok(noResource.status>=400&&noResource.status<500)
 assert.equal((await mcp(newer.access_token,'get_profile')).status,401)
 const expiring=await mint('dot2','chat.read')
 await db.prepare('UPDATE oauth_tokens SET expires=0 WHERE hash=?').bind(challenge(expiring)).run()
 assert.equal((await mcp(expiring,'get_profile')).status,401)
 await db.prepare("UPDATE oauth_clients SET created=0").run()
 await db.prepare("INSERT INTO oauth_clients VALUES('stale',?,'none',NULL,0)").bind(redirectUri).run()
 await db.prepare("UPDATE oauth_codes SET expires=0").run()
 const another=await call('/oauth/register','POST',JSON.stringify({redirect_uris:[redirectUri]}),{'content-type':'application/json'})
 assert.equal(another.status,201)
 assert.equal(await db.prepare("SELECT 1 FROM oauth_clients WHERE id='stale'").first(),null)
 assert.equal(await db.prepare("SELECT 1 FROM oauth_tokens WHERE expires=0").first(),null)
 assert.equal(await db.prepare("SELECT 1 FROM oauth_codes WHERE expires=0").first(),null)
 assert.equal((await mcp(secondAccess,'get_profile')).status,200)
 const revoked=await mint('dot2','chat.read')
 assert.equal((await call('/oauth/revoke','POST',new URLSearchParams({token:revoked,client_id:client}))).status,200)
 assert.equal((await mcp(revoked,'get_profile')).status,401)
 const outstanding=new URL((await approve()).headers.get('location')).searchParams.get('code')
 assert.equal((await enable('dot1',{enabled:false})).status,200)
 assert.equal((await enable('dot1',{enabled:true})).status,200)
 assert.equal((await mcp(readAccess,'get_profile')).status,401,'disabled then re-enabled seat must not revive old token')
 assert.equal((await enable('dot2',{revoke:true})).status,200)
 assert.equal((await enable('dot2',{enabled:true})).status,200)
 assert.equal((await mcp(secondAccess,'get_profile')).status,401,'revoked then re-enabled seat must not revive old token')
 assert.equal((await form({grant_type:'authorization_code',client_id:client,code:outstanding,redirect_uri:redirectUri,code_verifier:v,resource})).status,400)
 const old=new URL((await approve()).headers.get('location')).searchParams.get('code')
 await db.prepare('UPDATE oauth_codes SET expires=0').run()
 assert.equal((await form({grant_type:'authorization_code',client_id:client,code:old,redirect_uri:redirectUri,code_verifier:v,resource})).status,400)
 assert.ok((await db.prepare("SELECT attempts FROM auth_attempts WHERE bucket='/oauth/token:all'").first()).attempts>=8)
 for(const path of ['register','authorize','token']){
  await db.prepare('UPDATE auth_attempts SET attempts=1000 WHERE bucket=?').bind('/oauth/'+path+':all').run()
  assert.equal((await call('/oauth/'+path,'POST',undefined,{origin})).status,429)
 }
})
