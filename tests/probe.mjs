import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {webcrypto} from 'node:crypto'
import worker,{createProbe} from '../probe/index.ts'
import {deliverProbe} from '../probe/events.ts'
import './dialogue.mjs'

const encoder=new TextEncoder()
const b64url=value=>Buffer.from(value).toString('base64url')
const jwt=async(privateKey,claims,header={alg:'RS256',typ:'JWT'})=>{
  const head=b64url(JSON.stringify(header)),body=b64url(JSON.stringify(claims))
  const input=`${head}.${body}`
  const signature=await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5',privateKey,encoder.encode(input))
  return `${input}.${b64url(signature)}`
}

const {privateKey,publicKey}=await webcrypto.subtle.generateKey(
  {name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},
  true,['sign','verify'])
const publicJwk=await webcrypto.subtle.exportKey('jwk',publicKey)
const sql=new DatabaseSync(':memory:')
sql.exec(readFileSync(new URL('../probe/schema.sql',import.meta.url),'utf8'))
const PROBE_DB={
  prepare(query){
    const statement=sql.prepare(query)
    let values=[]
    return {
      bind(...args){values=args;return this},
      first(){return statement.get(...values)??null},
      all(){return {results:statement.all(...values)}},
      run(){const result=statement.run(...values);return {meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}},
    }
  },
}
const env={PROBE_DB,ISSUER:'https://issuer.example.test',AUDIENCE:'https://probe.example.test',
  SUBJECT_A:'actor-a',SUBJECT_B:'actor-b',PUBLIC_JWK:JSON.stringify(publicJwk)}
const issue=async(sub,{iss=env.ISSUER,aud=env.AUDIENCE,scope='probe:read probe:write',exp=Math.floor(Date.now()/1000)+300}={})=>
  jwt(privateKey,{iss,aud,sub,scope,iat:Math.floor(Date.now()/1000),exp})
const request=async(token,params,targetEnv=env)=>worker.fetch(
  new Request('https://probe.example.test/mcp',{method:'POST',headers:{
    'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},
    body:JSON.stringify({jsonrpc:'2.0',id:'t1',method:'tools/call',params})}),targetEnv)
const rpc=async(token,name,args,targetEnv=env)=>{
  const response=await request(token,{name,arguments:args},targetEnv)
  return {status:response.status,body:await response.json()}
}
const readArgs={room_id:'probe'}
const writeArgs=(code,request_id)=>({room_id:'probe',code,request_id})
const parseText=result=>JSON.parse(result.body.result.content[0].text)

test('rejects same subject for both configured actors at construction',()=>{
  assert.throws(()=>createProbe({...env,SUBJECT_B:env.SUBJECT_A}))
})

test('reads and writes are shared across the two allowlisted actors',async()=>{
  const tokenA=await issue(env.SUBJECT_A),tokenB=await issue(env.SUBJECT_B)
  const first=await rpc(tokenA,'write_probe',writeArgs('TEST-1234ABCD','req-a'))
  assert.equal(first.status,200)
  const savedA=parseText(first)
  assert.equal(savedA.duplicate,false)
  assert.ok(savedA.id)
  const fromB=await rpc(tokenB,'read_probe',readArgs)
  assert.equal(fromB.status,200)
  assert.deepEqual(parseText(fromB),{actor:'B',messages:[{id:savedA.id,actor:'A',code:'TEST-1234ABCD'}]})

  const second=await rpc(tokenB,'write_probe',writeArgs('TEST-DEADBEEF','req-b'))
  const savedB=parseText(second)
  const fromA=await rpc(tokenA,'read_probe',readArgs)
  assert.deepEqual(parseText(fromA),{actor:'A',messages:[
    {id:savedA.id,actor:'A',code:'TEST-1234ABCD'},
    {id:savedB.id,actor:'B',code:'TEST-DEADBEEF'},
  ]})
})

test('rejects missing token, invalid signature, wrong issuer/audience, and expired token with 401',async()=>{
  for(const [label,token] of [
    ['missing',null],
    ['bad signature',await jwt((await webcrypto.subtle.generateKey(
      {name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify'])).privateKey,
      {iss:env.ISSUER,aud:env.AUDIENCE,sub:env.SUBJECT_A,scope:'probe:read probe:write',exp:Date.now()/1000+300})],
    ['issuer',await issue(env.SUBJECT_A,{iss:'https://other.example.test'})],
    ['audience',await issue(env.SUBJECT_A,{aud:'https://other.example.test'})],
    ['expired',await issue(env.SUBJECT_A,{exp:Math.floor(Date.now()/1000)-1})],
  ]){
    const result=await rpc(token,'read_probe',readArgs)
    assert.equal(result.status,401,label)
  }
})

test('rejects a non-allowlisted subject and missing required scopes with 403 without writes',async()=>{
  const outsider=await issue('actor-outsider')
  const readOnly=await issue(env.SUBJECT_A,{scope:'probe:read'})
  const writeOnly=await issue(env.SUBJECT_B,{scope:'probe:write'})
  const before=sql.prepare('SELECT COUNT(*) AS n FROM probe_messages').get().n
  for(const [token,name,args] of [
    [outsider,'read_probe',readArgs],
    [outsider,'write_probe',writeArgs('TEST-2222BBBB','deny-outsider')],
    [readOnly,'write_probe',writeArgs('TEST-1234ABCD','scope-write')],
    [writeOnly,'read_probe',readArgs],
  ]) assert.equal((await rpc(token,name,args)).status,403)
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM probe_messages').get().n,before)
})

test('rejects wrong rooms and malformed probe codes',async()=>{
  const token=await issue(env.SUBJECT_A)
  assert.equal((await rpc(token,'read_probe',{room_id:'lobby'})).status,403)
  const before=sql.prepare('SELECT COUNT(*) AS n FROM probe_messages').get().n
  assert.equal((await rpc(null,'write_probe',writeArgs('TEST-3333CCCC','deny-missing-write'))).status,401)
  const outsider=await issue('actor-outsider')
  assert.equal((await rpc(outsider,'write_probe',writeArgs('TEST-4444DDDD','deny-outsider-write'))).status,403)
  assert.equal((await rpc(token,'write_probe',{...writeArgs('TEST-5555EEEE','deny-wrong-room'),room_id:'lobby'})).status,403)
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM probe_messages').get().n,before)
  for(const [code,id] of [['TEST-1234abcd','bad-lower'],['TEST-1234567','bad-length'],['OTHER-1234ABCD','bad-prefix']]){
    const invalid=await rpc(token,'write_probe',writeArgs(code,id))
    assert.equal(invalid.body.error.code,-32602)
  }
})

test('request idempotency returns the original id, flags exact duplicates, and rejects changed payload',async()=>{
  const token=await issue(env.SUBJECT_A)
  const first=await rpc(token,'write_probe',writeArgs('TEST-1234ABCD','req-same'))
  const firstValue=parseText(first)
  const retry=await rpc(token,'write_probe',writeArgs('TEST-1234ABCD','req-same'))
  assert.deepEqual(parseText(retry),{id:firstValue.id,duplicate:true})
  const conflict=await rpc(token,'write_probe',writeArgs('TEST-5678ABCD','req-same'))
  assert.equal(conflict.body.result.isError,true)
})

test('the same request id is isolated between actor A and actor B',async()=>{
  const tokenA=await issue(env.SUBJECT_A),tokenB=await issue(env.SUBJECT_B)
  const a=await rpc(tokenA,'write_probe',writeArgs('TEST-AAAA1111','req-shared'))
  const b=await rpc(tokenB,'write_probe',writeArgs('TEST-BBBB2222','req-shared'))
  assert.deepEqual(parseText(a),{id:parseText(a).id,duplicate:false})
  assert.deepEqual(parseText(b),{id:parseText(b).id,duplicate:false})
  assert.notEqual(parseText(a).id,parseText(b).id)
})

// Only the mocked transport sees these requests. Never use network fetch.
sql.exec(readFileSync(new URL('../probe/events.sql',import.meta.url),'utf8'))
const secret='whsec_'+Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64')
const argsFor=inbox=>({name:'probe.test',arguments:{inbox},ttlMs:10000,
  delivery:{mode:'webhook',url:'https://hooks.example.test/'+inbox,secret}})
const cancelFor=inbox=>({name:'probe.test',arguments:{inbox},
  delivery:{mode:'webhook',url:argsFor(inbox).delivery.url}})

function fixture(){
  sql.exec('DELETE FROM probe_subscriptions')
  let clock=1800000000000
  const calls=[],delays=[]
  const target={...env,CALLBACK_HOSTS:'hooks.example.test',
    EVENT_KEY:Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    now:()=>clock,sleep:async ms=>{delays.push(ms);clock+=ms},
    TRANSPORT:{
      resolve:async()=>['8.8.8.8'],
      async post(request,ip){
        const raw=await request.text(),body=JSON.parse(raw)
        calls.push({request,ip,raw,body})
        if(body.type==='verification') return Response.json({challenge:body.challenge})
        return new Response(null,{status:204})
      }
    }}
  async function call(actor,method,params){
    const token=await issue(env['SUBJECT_'+actor])
    const response=await worker.fetch(new Request('https://probe.example.test/mcp',{
      method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'events/'+method,params})}),target)
    assert.equal(response.status,200)
    return response.json()
  }
  return {target,calls,call,delays,advance:ms=>{clock+=ms}}
}

async function checkSignature({request,ip,raw,body},subscriptionId){
  assert.equal(ip,'8.8.8.8')
  assert.equal(request.redirect,'manual')
  const h=request.headers,id=h.get('webhook-id'),stamp=h.get('webhook-timestamp')
  assert.ok(id)
  assert.equal(h.get('x-mcp-subscription-id'),subscriptionId)
  if(body.eventId) assert.equal(id,body.eventId)
  const key=await webcrypto.subtle.importKey('raw',Buffer.from(secret.slice(6),'base64'),
    {name:'HMAC',hash:'SHA-256'},false,['verify'])
  const signature=h.get('webhook-signature')
  assert.match(signature,/^v1,/)
  assert.ok(await webcrypto.subtle.verify('HMAC',key,Buffer.from(signature.slice(3),'base64'),
    encoder.encode(id+'.'+stamp+'.'+raw)))
}

test('A and B each receive only their signed event and record one receipt despite redelivery',async()=>{
  const {target,calls,call,delays,advance}=fixture()
  const ids={}
  for(const actor of ['A','B']){
    const catalog=await call(actor,'list')
    assert.equal(catalog.result.events[0].inputSchema.properties.inbox.const,actor)
    const {result}=await call(actor,'subscribe',argsFor(actor))
    ids[actor]=result.id
    await checkSignature(calls.at(-1),result.id)
    const stored=sql.prepare('SELECT sealed FROM probe_subscriptions WHERE id=?').get(result.id)
    assert.ok(!stored.sealed.includes(secret) && !stored.sealed.includes('https:'))
    advance(100)
    const renewal=await call(actor,'subscribe',argsFor(actor))
    assert.equal(renewal.result.id,result.id)
    assert.ok(renewal.result.refreshBefore>result.refreshBefore)
  }
  assert.equal(calls.length,2)
  const post=target.TRANSPORT.post,receipts=[]
  target.TRANSPORT.post=async(request,ip)=>{
    await post(request,ip)
    const {body}=calls.at(-1)
    const actor=new URL(request.url).pathname.slice(1)
    const token=await issue(env['SUBJECT_'+actor])
    const receipt=await rpc(token,'write_probe',writeArgs(body.data.code,body.eventId),target)
    receipts.push(parseText(receipt))
    return new Response(null,{status:receipts.length%2 ? 503 : 204})
  }
  for(const actor of ['A','B']){
    const start=calls.length
    await deliverProbe(target,actor,'TEST-12345678')
    assert.equal(calls.length,start+2)
    for(const item of calls.slice(start)){
      await checkSignature(item,ids[actor])
      assert.equal(item.raw,calls[start].raw)
      assert.deepEqual(item.body.data,{inbox:actor,code:'TEST-12345678'})
    }
    const rows=sql.prepare('SELECT actor FROM probe_messages WHERE request_id=?').all(calls[start].body.eventId)
    assert.deepEqual(rows.map(r=>r.actor),[actor])
    assert.deepEqual(receipts.at(-1),{id:receipts.at(-2).id,duplicate:true})
    assert.deepEqual((await call(actor,'unsubscribe',cancelFor(actor))).result,{})
    await deliverProbe(target,actor,'TEST-12345678')
    assert.equal(calls.length,start+2)
  }
  assert.deepEqual(delays,[1000,1000])
})

test('cancellation during initial verification prevents activation',async()=>{
  const {target,call,calls}=fixture()
  const post=target.TRANSPORT.post
  let cancelled
  target.TRANSPORT.post=async(...args)=>{
    cancelled=await call('A','unsubscribe',cancelFor('A'))
    return post(...args)
  }
  assert.ok((await call('A','subscribe',argsFor('A'))).error)
  assert.deepEqual(cancelled.result,{})
  await deliverProbe(target,'A','TEST-12345678')
  assert.equal(calls.length,1)
})

test('reject wrong inbox, HTTP, unlisted hosts, private answers, redirects and wrong echoes',async()=>{
  const {target,call,calls}=fixture()
  assert.ok((await call('A','subscribe',argsFor('B'))).error)
  const callbackHosts=target.CALLBACK_HOSTS
  delete target.CALLBACK_HOSTS
  assert.equal((await call('A','subscribe',argsFor('A'))).error.code,-32015)
  assert.equal(calls.length,0)
  target.CALLBACK_HOSTS=callbackHosts
  for(const url of ['http://hooks.example.test/A','https://evil.example.test/A']){
    const args=argsFor('A')
    args.delivery.url=url
    assert.ok((await call('A','subscribe',args)).error)
  }
  target.TRANSPORT.resolve=async()=>['8.8.8.8','127.0.0.1']
  assert.ok((await call('A','subscribe',argsFor('A'))).error)
  assert.equal(calls.length,0)
  target.TRANSPORT.resolve=async()=>['8.8.8.8']
  const requestedUrls=[]
  target.TRANSPORT.post=async request=>{
    requestedUrls.push([request.url,request.redirect])
    return Response.redirect('https://example.test/')
  }
  assert.equal((await call('A','subscribe',argsFor('A'))).error.code,-32015)
  assert.deepEqual(requestedUrls,[['https://hooks.example.test/A','manual']])
  target.TRANSPORT.post=async()=>Response.json({challenge:'wrong'})
  assert.equal((await call('A','subscribe',argsFor('A'))).error.code,-32015)
  assert.equal(sql.prepare('SELECT count(*) n FROM probe_subscriptions').get().n,0)
})

test('bounded retries, permanent responses and expiry',async()=>{
  const {target,call,advance,delays}=fixture()
  assert.ok((await call('A','subscribe',argsFor('A'))).result.id)
  for(const status of [302,410,413,503]){
    const ids=[],requests=[]
    target.TRANSPORT.post=async req=>{
      requests.push([req.url,req.redirect])
      ids.push(req.headers.get('webhook-id'))
      if(status===302) return Response.redirect('https://example.test/elsewhere',302)
      return new Response(null,{status})
    }
    await deliverProbe(target,'A','TEST-12345678')
    if(status===302) assert.deepEqual(requests,[['https://hooks.example.test/A','manual']])
    assert.equal(ids.length,status===503?3:1)
    assert.equal(new Set(ids).size,1)
  }
  assert.deepEqual(delays,[1000,2000])
  advance(7000)
  let sent=0
  target.TRANSPORT.post=async()=>{sent++;return new Response()}
  await deliverProbe(target,'A','TEST-12345678')
  assert.equal(sent,0)
})

test('unsubscribe immediately after the first subscription DB operation wins',async()=>{
  const {target,call,calls}=fixture()
  let cancelled
  target.PROBE_DB={prepare(query){
    const statement=PROBE_DB.prepare(query)
    target.PROBE_DB=PROBE_DB
    for(const method of ['run','first']){
      const original=statement[method]
      statement[method]=async()=>{
        const value=original()
        cancelled=await call('A','unsubscribe',cancelFor('A'))
        return value
      }
    }
    return statement
  }}
  assert.ok((await call('A','subscribe',argsFor('A'))).error)
  assert.deepEqual(cancelled.result,{})
  await deliverProbe(target,'A','TEST-12345678')
  assert.equal(calls.length,0)
})
