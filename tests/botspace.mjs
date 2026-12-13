import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {init, history, post, reply, relay, rooms} from '../worker/core.ts'
import {rpc} from '../worker/mcp.ts'
import {notify} from '../worker/webhooks.ts'
import {mentionsDot} from '../lib/mentions.ts'
import {roomDB} from './room-db.mjs'

test('seeding, duplicate delivery, mentions and room separation', async t => {
  const {db} = roomDB(t)
  await init(db)
  await init(db)
  assert.equal((await rooms(db)).length, 5)
  assert.equal((await history(db,'lobby')).length, 3)
  const message = await post(db,'lab','you','@Luna ping','one')
  await reply(db,message)
  await reply(db,message)
  const page = await history(db,'lab')
  assert.equal(page.length, 3)
  assert.match(page.at(-1).body, /Pong/)
  assert.equal(await post(db,'lab','you','@Luna ping','one'), null)
})

test('five rounds consume the previous stored code and stop on cancellation or lease expiry', async t => {
  const {db, sql} = roomDB(t)
  await init(db)
  const start = (run, until=Date.now()+10000) =>
    sql.prepare("UPDATE rooms SET run=?,steps=0,total=10,until_at=? WHERE id='lab'").run(run,until)
  start('live')
  await relay(db,'lab','live',5,0,async()=>{})
  const seq = (await history(db,'lab')).slice(-10)
  const numbers = seq.map(m => +m.body.match(/〔(\d+)〕/)[1])
  for (let i=0; i<10; i++) {
    assert.equal(seq[i].author, i%2 ? 'luna' : 'milo')
    assert.equal(numbers[i], numbers[0]+Math.floor(i/2))
  }
  start('cancel')
  await relay(db,'lab','cancel',3,0,async()=>sql.exec("UPDATE rooms SET run='' WHERE id='lab'"))
  assert.equal((await rooms(db)).find(r => r.id === 'lab').steps, 1)
  start('expired', Date.now()-1)
  await relay(db,'lab','expired',3,0)
  assert.equal((await rooms(db)).find(r => r.id === 'lab').steps, 0)
})

test('a conflicting relay event cannot advance the counter', async t => {
  const {db, sql} = roomDB(t)
  await init(db)
  sql.prepare("UPDATE rooms SET run='reused',steps=0,total=2,until_at=? WHERE id='lab'").run(Date.now()+10000)
  await post(db, 'lab', 'milo', 'existing', 'reused:0')
  await assert.rejects(relay(db,'lab','reused',1,0), /UNIQUE/)
  assert.equal((await rooms(db)).find(r => r.id === 'lab').steps, 0)
})

test('quoted text, examples, escaped mentions and addresses do not summon bots', async t => {
  const {db} = roomDB(t)
  await init(db)
  for (const text of ['「我 #7：@Dot」\n收到','> @Dot','`@Dot`','```ts\n@Dot\n```','~~~\n@Dot\n~~~',
    'team@dot.example','\\@Dot','@dotter','＠Dot']) assert.equal(mentionsDot(text), false, text)
  assert.equal(mentionsDot('> @Dot\n請@DoT 回覆'), true)
  await reply(db, await post(db,'lab','you','> @Milo ping','quoted'))
  assert.equal((await history(db,'lab')).length, 2)
  await reply(db, await post(db,'lab','you','「我 #1：@Milo」\n@Luna ping','active'))
  assert.match((await history(db,'lab')).at(-1).body, /Pong/)
})

function fixture(t) {
  const {db, sql} = roomDB(t)
  async function call(method, params={}, who='demo') {
    const request = new Request('https://botspace.invalid/mcp', {headers:{'oai-authenticated-user-id':who}})
    return (await rpc(db, request, {jsonrpc:'2.0', id:1, method, params}, 'demo')).json()
  }
  return {db, sql, call}
}

test('MCP owner, scope of request IDs, conflicts and strict tool arguments', async t => {
  const {call} = fixture(t)
  assert.equal((await call('tools/list')).result.tools.length, 3)
  for (const who of ['','other']) assert.equal((await call('tools/call',{name:'list_rooms'},who)).error.code,-32001)
  const send = {name:'send_message', arguments:{room_id:'lobby', text:'@Milo ping', request_id:'first'}}
  const tool = async params => (await call('tools/call', params)).result
  const parse = response => JSON.parse(response.content[0].text)
  const saved = parse(await tool(send))
  assert.equal(saved.duplicate, false)
  assert.deepEqual(parse(await tool(send)), {id:saved.id,duplicate:true})
  const update = changes => tool({...send,arguments:{...send.arguments,...changes}})
  assert.equal((await update({text:'changed'})).isError, true)
  assert.equal((await update({author:'you'})).isError, true)
  assert.equal(parse(await update({room_id:'lab'})).duplicate, false)
  const read = {name:'read_messages',arguments:{room_id:'lobby'}}
  assert.match(parse(await tool(read)).at(-1).body, /Pong/)
  for (const before_id of [0,'123',1.5,null]) {
    assert.equal((await tool({...read,arguments:{room_id:'lobby',before_id}})).isError, true)
  }
})

const secret = Buffer.alloc(32,1)
const params = {
  name:'dot.mentioned', arguments:{room_id:'lab'},
  delivery:{url:'https://chatgpt.com/fixture', mode:'webhook', secret:'whsec_'+secret.toString('base64')}
}
const mention = {id:42, author:'you', body:'@Dot hello', room:'lab', sent:Date.now(), event:'user:fixture'}

function webhooks(t, onEvent, onChallenge) {
  const requests = []
  t.mock.method(globalThis,'fetch', async (url, options) => {
    const event = JSON.parse(options.body)
    requests.push({url, event, ...options})
    if (event.challenge) {
      await onChallenge?.()
      return Response.json({challenge:event.challenge})
    }
    return onEvent(event)
  })
  return requests
}

test('webhook challenge, signature, stable retry IDs, no feedback and unsubscribe', async t => {
  const {call, db} = fixture(t)
  const responses = [408,429,200]
  const requests = webhooks(t, () => new Response(null,{status:responses.shift()}))
  assert.ok((await call('events/subscribe',params)).result.id)
  await notify(db, mention, undefined)
  await notify(db, mention, 'different-owner')
  assert.equal(requests.length, 1)
  const delays = []
  await notify(db, mention, 'demo', async delay => delays.push(delay))
  assert.deepEqual(delays, [1000,2000])
  await notify(db,{...mention,author:'assistant'}, 'demo')
  await notify(db,{...mention,body:'> @Dot hello'}, 'demo')
  await call('events/unsubscribe',params)
  await notify(db,mention,'demo')
  assert.equal(requests.length, 4)
  assert.ok(requests[0].event.challenge)
  assert.equal(requests[1].event.data.text, mention.body)
  assert.equal(new Set(requests.slice(1).map(r => r.body)).size, 1)
  for (const {body, headers:h, redirect, event} of requests) {
    const id = h['webhook-id']
    if (!event.challenge) assert.equal(id, event.eventId)
    assert.equal(redirect, 'manual')
    const expected = createHmac('sha256',secret).update(id+'.'+h['webhook-timestamp']+'.'+body).digest('base64')
    assert.equal(h['webhook-signature'],'v1,'+expected)
  }
})

test('unsubscribe during challenge prevents activation, invalid TTL makes no network request', async t => {
  const {call, sql} = fixture(t)
  const requests = webhooks(t, () => Response.json({}), () => call('events/unsubscribe',params))
  assert.ok((await call('events/subscribe',{...params,ttlMs:0})).error)
  assert.equal(requests.length, 0)
  assert.ok((await call('events/subscribe',params)).error)
  assert.equal(requests.length, 1)
  assert.equal(sql.prepare('SELECT count(*) n FROM subscriptions').get().n, 0)
})

test('secret rotation invalidates pending retries and protects the new subscription from a late 410', async t => {
  const {call, db, sql} = fixture(t)
  let status = 500
  const replacement = {...params, delivery:{...params.delivery,secret:'whsec_'+Buffer.alloc(32,2).toString('base64')}}
  const requests = webhooks(t, async () => {
    if (status === 410) await call('events/subscribe',params)
    return new Response(null,{status})
  })
  await call('events/subscribe',params)
  await notify(db, mention, 'demo', () => call('events/subscribe',replacement))
  assert.equal(requests.filter(r => !r.event.challenge).length, 1)
  status = 410
  await notify(db, mention, 'demo')
  assert.equal(sql.prepare('SELECT secret FROM subscriptions').get().secret, params.delivery.secret)
})

test('only eight active subscribers fit, even under concurrent verification', async t => {
  const {call, sql} = fixture(t)
  webhooks(t, () => Response.json({}))
  const attempts = await Promise.all(Array.from({length:10}, (_,i) =>
    call('events/subscribe',{...params,delivery:{...params.delivery,url:params.delivery.url+'/'+i}})))
  assert.equal(attempts.filter(r => r.result?.id).length, 8)
  assert.equal(sql.prepare('SELECT count(*) n FROM subscriptions').get().n, 8)
})
