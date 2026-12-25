import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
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

test('an expired or replaced relay cannot write another turn after waiting', async t => {
  const {db, sql} = roomDB(t)
  await init(db)
  for (const run of ['expired','replaced']) {
    const start = sql.prepare("UPDATE rooms SET run=?,steps=0,total=2,until_at=? WHERE id='lab'")
    start.run(run,Date.now()+10000)
    await relay(db,'lab',run,1,0,async () => {
      if (run === 'expired') sql.exec("UPDATE rooms SET until_at=0 WHERE id='lab'")
      // Same step and a valid lease: only the run ID distinguishes the new job.
      else sql.exec("UPDATE rooms SET run='next' WHERE id='lab'")
    })
    const room = (await rooms(db)).find(r => r.id === 'lab')
    assert.equal(room.run, run === 'expired' ? run : 'next')
    assert.equal(room.steps, 1)
    assert.deepEqual((await history(db,'lab')).filter(m => m.event.startsWith(run+':')).map(m => m.event), [run+':0'])
  }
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

test('Tusita release matches the lockfile, current documentation and both MCP handshakes', async t => {
  const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8')
  const {version} = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
  for (const file of ['README.md','docs/TUSITA.md','docs/API.md','docs/HANDOFF.md']) {
    const heading = read(file).split('\n').find(line => line.startsWith(file==='README.md' ? '**' : '# '))
    assert.equal(heading?.match(/Tusita v([\d.]+)/)?.[1], version, file)
  }
  const {call} = fixture(t)
  for (const method of ['initialize','server/discover']) {
    assert.deepEqual((await call(method)).result.serverInfo, {name:'Tusita', version})
  }
})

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

test('MCP retries repair a missing reply exactly once, only for the original text', async t => {
  const {call, sql} = fixture(t)
  const retry = (text='@Luna ping') =>
    call('tools/call',{name:'send_message',arguments:{room_id:'ideas',text,request_id:'retry'}})
  sql.exec(`CREATE TEMP TRIGGER fail_reply BEFORE INSERT ON messages
    WHEN NEW.event LIKE 'reply:%' BEGIN SELECT RAISE(ABORT,'reply failed'); END`)
  t.mock.method(console,'error',()=>{})
  assert.equal((await retry()).error.code,-32603)
  sql.exec('DROP TRIGGER fail_reply')
  const original = sql.prepare("SELECT id FROM messages WHERE room='ideas' AND author='assistant'").get()
  assert.ok(original)
  const replies = () => sql.prepare('SELECT body FROM messages WHERE event=?').all('reply:'+original.id)
  assert.equal(replies().length,0)
  assert.equal((await retry('@Milo ping')).result.isError,true)
  assert.equal(replies().length,0)
  const check = async () => {
    const receipt = JSON.parse((await retry()).result.content[0].text)
    assert.deepEqual(receipt,{id:original.id,duplicate:true})
  }
  await Promise.all([check(),check()])
  assert.equal(replies().length,1)
  assert.match(replies()[0].body,/Pong/)
  await check()
  assert.equal(replies().length,1)
})

const secret = Buffer.alloc(32,1)
const params = {
  name:'dot.mentioned', arguments:{room_id:'lab'},
  delivery:{url:'https://chatgpt.com/fixture', mode:'webhook', secret:'whsec_'+secret.toString('base64')}
}
const mention = {id:42, author:'you', body:'@Dot hello', room:'lab', sent:Date.now(), event:'user:fixture'}
const replacement = {...params, delivery:{...params.delivery,secret:'whsec_'+Buffer.alloc(32,2).toString('base64')}}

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

test('invalid TTL makes no network request', async t => {
  const {call, sql} = fixture(t)
  const requests = webhooks(t, () => Response.json({}))
  assert.ok((await call('events/subscribe',{...params,ttlMs:0})).error)
  assert.equal(requests.length, 0)
  assert.equal(sql.prepare('SELECT count(*) n FROM subscriptions').get().n, 0)
})

for (const scenario of ['initial','renewal','resubscribe']) {
  test('unsubscribe wins during challenge: '+scenario, async t => {
    const {call, db, sql} = fixture(t)
    const subscription = () => sql.prepare('SELECT secret,expiry FROM subscriptions').get()
    const started = Promise.withResolvers(), resume = Promise.withResolvers()
    let pause = false
    const requests = webhooks(t, () => Response.json({}), async () => {
      if (pause) {
        started.resolve()
        await resume.promise
      }
    })
    if (scenario === 'renewal') assert.ok((await call('events/subscribe',params)).result.id)
    const previous = subscription()
    pause = true
    const pending = call('events/subscribe',replacement)
    try {
      await Promise.race([started.promise, pending.then(() => assert.fail('challenge was not sent'))])
      pause = false
      if (previous) assert.deepEqual(subscription(),previous)
      else assert.equal((await rooms(db,'demo')).find(r => r.id==='lab').subs,0)
      assert.deepEqual((await call('events/unsubscribe',params)).result,{})
      assert.equal(subscription(),undefined)
      if (scenario === 'resubscribe') assert.ok((await call('events/subscribe',params)).result.id)
    } finally { resume.resolve() }
    assert.ok((await pending).error)
    assert.equal(requests.length,scenario === 'initial' ? 1 : 2)
    if (scenario === 'resubscribe') assert.equal(subscription().secret,params.delivery.secret)
    else assert.equal(subscription(),undefined)
  })
}

test('failed renewal keeps the verified subscription', async t => {
  const {call, sql} = fixture(t)
  webhooks(t, () => Response.json({}))
  assert.ok((await call('events/subscribe',params)).result.id)
  const subscription = () => sql.prepare('SELECT secret,expiry FROM subscriptions').get()
  const previous = subscription()
  t.mock.method(globalThis,'fetch',async () => Response.json({challenge:'wrong'}))
  assert.equal((await call('events/subscribe',replacement)).error.code,-32015)
  assert.deepEqual(subscription(),previous)
})

test('a timed-out challenge releases its inactive reservation', async t => {
  const {call, sql} = fixture(t)
  let reserved
  t.mock.method(globalThis,'fetch',async () => {
    reserved = sql.prepare('SELECT expiry FROM subscriptions').get()
    throw new DOMException('Timed out','TimeoutError')
  })
  assert.equal((await call('events/subscribe',params)).error.code,-32015)
  assert.equal(reserved.expiry,0)
  assert.equal(sql.prepare('SELECT id FROM subscriptions').get(),undefined)
})

test('a late renewal cannot revive a subscription removed by expiry cleanup', async t => {
  const {call, sql} = fixture(t)
  const other = {...params,delivery:{...params.delivery,url:params.delivery.url+'/other'}}
  let expire = false
  webhooks(t, () => Response.json({}), async () => {
    if (!expire) return
    expire = false
    const later = Date.now()+60000
    t.mock.method(Date,'now',()=>later)
    await call('events/subscribe',other)
  })
  assert.ok((await call('events/subscribe',{...params,ttlMs:10000})).result.id)
  expire = true
  assert.ok((await call('events/subscribe',replacement)).error)
  assert.deepEqual(sql.prepare('SELECT url FROM subscriptions').all().map(row => row.url),[other.delivery.url])
})

test('a delayed 410 cannot delete a subscription created after unsubscribe', async t => {
  const {call, db, sql} = fixture(t)
  let cancelled, renewed
  webhooks(t, async () => {
    cancelled = await call('events/unsubscribe',params)
    renewed = await call('events/subscribe',replacement)
    return new Response(null,{status:410})
  })
  assert.ok((await call('events/subscribe',params)).result.id)
  await notify(db, mention, 'demo')
  assert.deepEqual(cancelled.result,{})
  assert.ok(renewed.result.id)
  assert.equal(sql.prepare('SELECT secret FROM subscriptions').get().secret,replacement.delivery.secret)
})

test('secret rotation invalidates pending retries and protects the new subscription from a late 410', async t => {
  const {call, db, sql} = fixture(t)
  let status = 500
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
  const allStarted = Promise.withResolvers()
  let count = 0
  webhooks(t, () => Response.json({}), async () => {
    if (++count === 10) allStarted.resolve()
    await allStarted.promise
  })
  const attempts = await Promise.all(Array.from({length:10}, (_,i) =>
    call('events/subscribe',{...params,delivery:{...params.delivery,url:params.delivery.url+'/'+i}})))
  assert.equal(attempts.filter(r => r.result?.id).length, 8)
  assert.equal(count,10)
  assert.equal(sql.prepare('SELECT count(*) n FROM subscriptions').get().n, 8)
})
