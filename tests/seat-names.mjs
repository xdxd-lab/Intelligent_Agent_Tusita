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
