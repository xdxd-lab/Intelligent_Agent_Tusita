import type {Seat} from '../worker/seats'
import {parseReply,type Msg} from './model.ts'

// Preserve row identity when a new page arrives. A roster change creates a new resolver.
export function seatResolver(seats:Seat[]){
  const byId=new Map(seats.map(s=>[s.id,s]))
  const resolved=new WeakMap<Msg,Msg>()
  return (items:Msg[])=>!seats.length?items:items.map(m=>{
    const prior=resolved.get(m)
    if(prior)return prior
    const seat=byId.get(m.author)
    const quoted=m.author==='you'&&m.body.startsWith('「dot')?parseReply(m):null
    const quoteName=quoted&&byId.get(quoted.author)?.name
    const item=seat?{...m,seatName:seat.name,seatAvatar:seat.avatar}:quoteName?{...m,quoteName}:m
    resolved.set(m,item)
    return item
  })
}

export function displaySeats(items:Msg[],seats:Seat[]){
  return seatResolver(seats)(items)
}

// Match a partial display name up to the caret without opening the picker in email addresses.
export const mentionPattern=/(?:^|[^\w.\\+%\-])@([^@\r\n]{0,24})$/u
