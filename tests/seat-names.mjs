import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mentionPattern} from '../app/seatNames.ts'

const parsed=text=>text.match(mentionPattern)?.[1]

test('mentionPattern captures configured Unicode, spaced and long seat names in group one',()=>{
  assert.equal(parsed('first@domain'),undefined)
  assert.equal(parsed('@小 雪'),'小 雪')
  assert.equal(parsed('請@Morning Star'),'Morning Star')
  const long='長名稱'.repeat(8)
  assert.equal(parsed('@'+long),long)
  assert.equal(parsed('訊息後段 @小 雪'),'小 雪')
})

test('legacy assistants and seat quotations keep stable IDs and resolve current labels',async()=>{
  const {parseReply,quotedMessage,withQuote,speaker}=await import('../app/model.ts')
  const {displaySeats}=await import('../app/seatNames.ts')
  for(const author of ['MCP 助理','AI 助理','dot1','dot2','dot3','dot4']){
    const m={author:'you',body:withQuote('回應',{author,id:9,excerpt:'舊訊息'})}
    assert.equal(parseReply(m).author,author.startsWith('dot')?author:'AI 助理')
  }
  const [message]=displaySeats([{author:'dot2',body:'早安',id:9}],[{id:'dot2',name:'星 光',avatar:'pink'}])
  assert.equal(speaker(message),'星 光')
  assert.equal(quotedMessage(message).author,'dot2')
  assert.equal(message.seatAvatar,'pink')
  const body=withQuote('收到',quotedMessage(message))
  const [reply]=displaySeats([{author:'you',body}],[{id:'dot2',name:'新 名稱',avatar:'mint'}])
  assert.equal(parseReply(reply).author,'新 名稱')
  assert.ok(reply.body.startsWith('「dot2 #9：'))
})
