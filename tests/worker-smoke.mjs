import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {withLocalWorker} from './local-worker.mjs'

const options = {
  config:'dist/server/wrangler.json', database:'DB', files:['drizzle/0000_rooms.sql'],
  ready:async base => (await fetch(base+'/api/ping', {redirect:'error',signal:AbortSignal.timeout(2000)})).ok
}

await withLocalWorker(options, async base => {
  const get = async path => {
    const response = await fetch(base+path,{redirect:'error'})
    assert.equal(response.status, 200, path)
    return response.json()
  }
  const send = async (path, body, expected=200) => {
    const response = await fetch(base+path,{
      method:'POST', redirect:'error', headers:{'content-type':'application/json',origin:base}, body:JSON.stringify(body)
    })
    assert.equal(response.status, expected, path)
    return response.json()
  }
  const {room} = await send('/api/rooms',{label:'本機驗收'})
  const state = '/api/state?room='+room
  const initial = await get(state)
  assert.equal(initial.rooms.length, 6)
  assert.deepEqual(initial.messages, [])

  const ws = new WebSocket(base.replace('http:', 'ws:')+'/api/live')
  const event = name => once(ws,name,{signal:AbortSignal.timeout(5000)})
  try {
    await event('open')
    async function poll(after,roomsVersion) {
      const response = event('message')
      ws.send(JSON.stringify({room, after, roomsVersion}))
      return JSON.parse((await response)[0].data)
    }
    assert.equal((await poll(0,initial.roomsVersion)).rooms,undefined)
    for (const invalid of ['a'.repeat(500), 42, {}, [initial.roomsVersion]]) {
      assert.deepEqual((await poll(0,invalid)).rooms,initial.rooms)
    }
    const data = {room, key:'smoke', text:'驗證中文訊息 👋'}
    const receipts = await Promise.all(Array.from({length:4}, () => send('/api/send',data)))
    const id = receipts[0].id
    assert.ok(Number.isSafeInteger(id))
    assert.ok(receipts.every(receipt => receipt.id === id))
    assert.equal(receipts.filter(receipt => !receipt.duplicate).length, 1)
    await send('/api/send',{...data,text:'changed'},409)
    assert.deepEqual((await poll(0)).messages, (await get(state)).messages)
    assert.deepEqual((await poll(id)).messages, [])
    const changed=await poll(id,initial.roomsVersion)
    assert.equal(changed.rooms.find(item=>item.id===room).latest,id)
    assert.equal((await get(state+'&after='+id+'&roomsVersion='+changed.roomsVersion)).rooms,undefined)

    const config = {room, count:1, delay:500}
    const {run} = await send('/api/start',config)
    let update
    for (let i=0; i<40; i++) {
      await sleep(150)
      update = await poll(id)
      if (update.messages.length === 2) break
    }
    assert.deepEqual(update.messages.map(m => m.event), [run+':0',run+':1'])
    assert.deepEqual(update.messages, (await get(state+'&after='+id)).messages)
    assert.equal(update.rooms.find(r => r.id === room).until_at, 0)
    const next = await send('/api/start',{...config, count:5})
    await send('/api/stop',{room, run},409)
    await send('/api/stop',{room, run:next.run})
    const stopped = (await get(state)).messages
    await sleep(650)
    assert.deepEqual((await get(state)).messages, stopped)
    assert.equal((await get('/api/history?room='+room)).length, stopped.length)
    console.log('Main Worker passed: local D1, HTTP, WebSocket, concurrent retries, relay completion and cancellation')
  } finally {
    ws.close()
  }
})

// Keep the legacy smoke on its original schema and separately exercise Wrangler's SQL parser.
await withLocalWorker({...options,files:[...options.files,'drizzle/0001_seats.sql',
  'drizzle/0002_dialogue.sql','drizzle/0003_turn_events.sql','drizzle/0004_attachments.sql','tests/check-dialogue.sql']},async()=>{
  console.log('Wrangler D1 migrations 0000–0004 and both dialogue triggers passed')
})
