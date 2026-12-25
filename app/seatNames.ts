import type {Seat} from '../worker/seats'
import type {Msg} from './model'

export function displaySeats(items:Msg[],seats:Seat[]){
  if(!seats.length)return items
  const byId=new Map(seats.map(s=>[s.id,s]))
  return items.map(m=>{
    const seat=byId.get(m.author)
    return seat?{...m,seatName:seat.name}:m
  })
}

// Match a partial display name up to the caret without opening the picker in email addresses.
export const mentionPattern=/(?:^|[^\w.\\+%\-])@([^@\r\n]{0,24})$/u
