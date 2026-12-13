import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {webcrypto} from 'node:crypto'
import worker,{createProbe} from '../probe/index.ts'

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
const request=async(token,params)=>worker.fetch(
  new Request('https://probe.example.test/mcp',{method:'POST',headers:{
    'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},
    body:JSON.stringify({jsonrpc:'2.0',id:'t1',method:'tools/call',params})}),env)
const rpc=async(token,name,args)=>{
  const response=await request(token,{name,arguments:args})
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
