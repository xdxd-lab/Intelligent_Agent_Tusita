import {namedSeats} from '../lib/mentions.ts'
import {adminAccess,binding,claimed,matchFiles,messageBody,metadataFor} from './attachments.ts'
import {InputError} from './input.ts'
import {seats,type Seat} from './seats.ts'
import type {Msg} from './core.ts'

export type Turn={run:number;room:string;last:number;seat:string|null;steps:number;total:number;started:number;deadline:number;reason:string|null}
const stale='工作已停止、過時或未輪到本席，請重新查看收件匣，不要改用一般發言重送'
const minute=60000
// A continuous dialogue runs until the user stops it. The number of replies and the 60 minutes are only safety caps.
export const limits=[3,6,10,20,100]
const continuous=100
const keepGoing='這是持續對話，由使用者決定何時停止。每則都要寫「@名稱」請下一席接話，不必總結、道別或湊滿則數。'
export const busy='這個房間已有對話或接力進行中，請先按停止'
export const idleRoom='NOT EXISTS(SELECT 1 FROM dialogues WHERE room=? AND seat IS NOT NULL)'

export function expireTurns(db:D1Database,now=Date.now()){
  // This may run late. Report the limit that was reached first.
  return db.prepare(`UPDATE dialogues SET seat=NULL,
    reason=CASE WHEN deadline<started+? THEN '等待回覆超過 10 分鐘' ELSE '整段對話已滿 60 分鐘' END
    WHERE seat IS NOT NULL AND (started<=? OR deadline<=?)`).bind(60*minute,now-60*minute,now).run()
}

export async function currentTurn(db:D1Database,room:string){
  const read=()=>db.prepare('SELECT * FROM dialogues WHERE room=? ORDER BY run DESC LIMIT 1').bind(room).first<Turn>()
  const row=await read()
  if(!row?.seat||Math.min(row.deadline,row.started+60*minute)>Date.now())return row
  await expireTurns(db)
  return read()
}

export async function stopTurn(db:D1Database,room:string,run:number){
  await expireTurns(db)
  const result=await db.prepare("UPDATE dialogues SET seat=NULL,reason='使用者已停止對話' WHERE room=? AND run=? AND seat IS NOT NULL")
    .bind(room,run).run()
  if(!result.meta.changes)throw new InputError('這段對話已結束',409)
  return {stopped:run}
}

export async function inbox(db:D1Database,id:string){
  await expireTurns(db)
  const roster=await seats(db)
  const names=roster.filter(s=>s.enabled&&s.id!==id).map(s=>s.name)
  const rows=await db.prepare(`SELECT d.run,d.room room_id,d.last reply_to,d.total,d.total-d.steps remaining,
    q.body question,p.body previous,p.author author FROM dialogues d
    JOIN messages q ON q.id=d.run JOIN messages p ON p.id=d.last WHERE d.seat=? ORDER BY d.run`)
    .bind(id).all<{run:number;reply_to:number;author:string;total:number;remaining:number}>()
  const files=await metadataFor(db,rows.results.flatMap(row=>[row.run,row.reply_to]))
  return rows.results.map(({total,...row})=>({...row,...(total===continuous&&row.remaining>1?{note:keepGoing}:{}),names,attachments:files.get(row.reply_to)??[],
    question_attachments:files.get(row.run)??[],author:roster.find(s=>s.id===row.author)?.name??row.author,
    request_id:'reply:'+row.run+':'+row.reply_to}))
}

function handoff(body:string,roster:Seat[],author:string){
  const mentions=namedSeats(body,roster)
  const target=mentions.find(s=>s.enabled&&s.id!==author)??mentions[0]
  if(!target)return {reason:'沒有點名下一席'}
  if(target.id===author)return {reason:'點名了自己'}
  if(['Milo','Luna'].includes(target.id))return {reason:'點名了規則助理 '+target.id}
  if(!target.id.startsWith('dot'))return {reason:'點名了使用者'}
  if(!target.enabled)return {reason:'點名的席位已停用'}
  return {seat:target.id}
}

type Guard={sql:string;args:(string|number)[]}
type Answer={author:string;run:number;last:number;guard:Guard}
export function answerTurn(db:D1Database,room:string,author:string,text:unknown,event:string,run:number,last:number,guard:Guard,ids:string[]=[],owner=author){
  return writeTurn(db,room,text,event,null,ids,owner,{author,run,last,guard})
}

export function startTurn(db:D1Database,room:string,text:unknown,event:string,total:number,ids:string[]=[],session?:string){
  if(total!==1&&!limits.includes(total))throw new InputError('請選擇有效的對話則數')
  return writeTurn(db,room,text,event,total,ids,'you',undefined,session)
}

async function writeTurn(db:D1Database,room:string,text:unknown,event:string,total:number|null,ids:string[],owner:string,answer?:Answer,session?:string,retry=true):Promise<{message:Msg;duplicate:boolean}>{
  const body=messageBody(text,ids), author=answer?.author??'you'
  const run=answer?.run??null, last=answer?.last??null
  const roster=await seats(db)
  const next=answer?handoff(body,roster,author):{seat:namedSeats(body,roster).find(s=>s.enabled)?.id,reason:undefined}
  const now=Date.now(),claim=crypto.randomUUID()
  // A racing rename must not silently move a mention to a different seat.
  const sameRoster=roster.map(()=>'EXISTS(SELECT 1 FROM seats WHERE id=? AND name=? AND enabled=?)').join(' AND ')
  const guard=answer?{
    sql:`EXISTS(SELECT 1 FROM dialogues WHERE room=? AND run=? AND last=? AND seat=?
      AND steps<total AND deadline>? AND started>?) AND (${answer.guard.sql})`,
    args:[room,run,last,author,now,now-60*minute,...answer.guard.args]
  }:{
    sql:`EXISTS(SELECT 1 FROM rooms WHERE id=? AND until_at<=?) AND ${idleRoom} AND ? IS NOT NULL`,
    args:[room,now,room,next.seat??null]
  }
  if(session){
    const auth=adminAccess(session).guard
    guard.sql+=' AND '+auth.sql
    guard.args.push(...auth.args)
  }
  await expireTurns(db,now)
  // A fresh claim gates every following statement in the same D1 batch.
  // No reliance on connection-local last_insert_rowid() or changes().
  const files=binding(db,event,claim,owner,ids)
  const [saved]=await db.batch([
    db.prepare(`INSERT INTO turn_receipts(event,claim,run,reply_to,total)
      SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM messages WHERE event=?)
        AND ${guard.sql} AND ${sameRoster} AND ${files.sql} ON CONFLICT(event) DO NOTHING`)
      .bind(event,claim,run,last,total,event,...guard.args,...roster.flatMap(s=>[s.id,s.name,Number(s.enabled)]),...files.args),
    db.prepare(`INSERT INTO messages(room,author,body,sent,event) SELECT ?,?,?,?,? WHERE ${claimed}`)
      .bind(room,author,body,now,event,event,claim),
    ...files.updates,
    answer?db.prepare(`UPDATE dialogues SET last=(SELECT id FROM messages WHERE event=?),steps=steps+1,
      seat=CASE WHEN steps+1<total THEN ? END,deadline=?,
      reason=CASE WHEN total=1 THEN '已回覆一次' WHEN steps+1>=total THEN '已滿 '||total||' 則上限' ELSE ? END
      WHERE run=? AND ${claimed}`).bind(event,next.seat??null,now+10*minute,next.reason??null,run,event,claim)
    :db.prepare(`INSERT INTO dialogues(run,room,last,seat,total,started,deadline)
      SELECT id,room,id,?,?,?,? FROM messages WHERE event=? AND ${claimed}`)
      .bind(next.seat??null,total,now,now+10*minute,event,event,claim),
    db.prepare(`INSERT INTO turn_outbox(event,subscription,run,message,created,due)
      SELECT lower(hex(randomblob(16))),s.id,d.run,d.last,?,? FROM dialogues d
      JOIN turn_subscriptions s ON s.seat=d.seat WHERE d.last=(SELECT id FROM messages WHERE event=?)
      AND s.expires>? AND ${claimed}`).bind(now,now,event,now,event,claim)
  ])
  const message=await db.prepare('SELECT * FROM messages WHERE event=?').bind(event).first<Msg>()
  if(!message){
    if(session){
      const auth=adminAccess(session).guard
      if(!await db.prepare('SELECT 1 WHERE '+auth.sql).bind(...auth.args).first())throw new InputError('登入已失效',401)
    }
    if(JSON.stringify(roster)!==JSON.stringify(await seats(db))){
      if(retry)return writeTurn(db,room,text,event,total,ids,owner,answer,session,false)
      throw new InputError('席位剛剛變更，請確認名稱後再試',409)
    }
    if(ids.length&&await db.prepare('SELECT 1 WHERE NOT ('+files.sql+')').bind(...files.args).first())
      throw new InputError('附件不存在、已發布或無權使用。不要改用一般發言重送',409)
    throw new InputError(answer?stale:next.seat?busy:'請先點名已啟用的 AI 席位',409)
  }
  if(!saved.meta.changes){
    await matchFiles(db,message.id,ids)
    const match=await db.prepare('SELECT 1 FROM turn_receipts WHERE event=? AND run IS ? AND reply_to IS ? AND total IS ?')
      .bind(event,run,last,total).first()
    if(!match||message.room!==room||message.author!==author||message.body!==body)throw new InputError('識別碼已用於其他訊息',409)
  }
  return {message,duplicate:!saved.meta.changes}
}
