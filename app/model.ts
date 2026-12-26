import {ruleReply} from '../lib/mentions.ts'
import type { Msg as StoredMessage, Room } from '../worker/core'
import type { Seat } from '../worker/seats'
export type Msg=StoredMessage & {seatName?:string;seatAvatar?:string;quoteName?:string}
export type { Seat, Room }
export const canWake=(seat:Seat)=>!!(seat.subscribed||seat.watching)
export const wakeStatus=(seat:Seat)=>seat.watching?(seat.subscribed?'已訂閱、監看中':'監看中'):seat.subscribed?'已訂閱':'未訂閱'
export const bots = ['milo', 'luna']
export const names: Record<string, string> = { milo: 'Milo', luna: 'Luna', assistant: 'AI 助理', you: '我', dot: 'Dot' }
const timeFormat=new Intl.DateTimeFormat('zh-TW',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const dayFormat=new Intl.DateTimeFormat('zh-TW',{year:'numeric',month:'numeric',day:'numeric'})
export const clock = (t:number) => timeFormat.format(t)
export const date = (t:number) => dayFormat.format(t)
export const isRun = (m:Msg) => /^[a-f0-9-]{36}:\d+$/.test(m.event)
const legacyAssistant='MCP 助理'
const authorName=(author:string)=>author===legacyAssistant?names.assistant:names[author]||author
export const speaker = (m:Msg) => m.seatName || authorName(m.author)
export const isOnline = (via:string) => via === 'WebSocket' || via === 'HTTP'
export type Connection = '連線中'|'WebSocket'|'HTTP'|'離線'
export type Modal = 'shortcuts'|'new'|'preferences'|'status'|'mcp'|'export'|'switch'|'members'|'help'|'message'|'network'|'result'|'update'
export type Paper = 'plain'|'stars'|'squares'
export type Prefs = {paper:Paper;theme:'system'|'light'|'dark'; size:'normal'|'large'; density:'normal'|'compact'; motion:'system'|'reduce';status:StatusPrefs}
export const statusGroups = [
  {title:'狀態',fields:[
    {key:'connection',label:'狀態',short:'',help:'顯示連線或接力狀態。'},
    {key:'model',label:'模型',short:'模型',help:'Bot 使用的模型。'},
    {key:'relay',label:'接力進度',short:'接力',help:'目前已傳送的則數與總數。'},
    {key:'latency',label:'延遲',short:'延遲',help:'與伺服器往返一次的時間。'},
    {key:'subscriptions',label:'訂閱數',short:'訂閱',help:'本房間有效的 Dot 訂閱數。'}
  ]},
  {title:'用量',fields:[
    {key:'context',label:'對話容量',short:'對話容量',help:'這段對話已占用的容量比例。'},
    {key:'fiveHours',label:'5h 用量',short:'5h',help:'五小時額度已用比例。'},
    {key:'week',label:'本週用量',short:'本週',help:'本週額度已用比例。'},
    {key:'reset',label:'重置時間',short:'重置',help:'在兩種額度旁顯示重置時間。'}
  ]}
] as const
type StatusKey = typeof statusGroups[number]['fields'][number]['key']
export type StatusPrefs = Record<StatusKey,boolean>
export function parseStatus(raw:string|null):StatusPrefs{
  let data:Record<string,unknown>|null
  try {data=JSON.parse(raw||'{}')} catch {data=null}
  // Keep valid choices when a future version adds another field.
  return Object.fromEntries(statusGroups.flatMap(group=>group.fields.map(({key})=>
    [key,typeof data?.[key]==='boolean'?data[key]:true]
  ))) as StatusPrefs
}
export const defaults:Prefs={paper:'plain',theme:'system',size:'normal',density:'normal',motion:'system',status:parseStatus(null)}
export type Notifier = (message:string,warning?:boolean)=>void

type BotUsage = {
  model:string|null;context:number|null
  fiveHours:number|null;fiveReset:string|null;week:number|null;weekReset:string|null
}
// The name suffix, live preview and private chat share this source. Never infer account data.
export function botUsage(_id:string):BotUsage{
  return {model:null,context:null,fiveHours:null,fiveReset:null,week:null,weekReset:null}
}
export function statusValue(value:string|null){
  return {text:value??'-',spoken:value??'無資料'}
}
export function usageValue(percent:number|null){
  const used=percent!=null&&Number.isFinite(percent)&&percent>=0&&percent<=100?percent:null
  const level=used==null?'unknown':used<70?'green':used<90?'yellow':'red'
  return {...statusValue(used==null?null:used+'%'),meter:{used,level}}
}
type StatusReading=ReturnType<typeof statusValue>&{
  meter?:ReturnType<typeof usageValue>['meter']
  reset?:ReturnType<typeof statusValue>
}
type StatusSource={transport:Connection;ms?:number;room?:Room;running:boolean;usage:BotUsage}
export function statusRows(prefs:StatusPrefs,{transport,ms,room,running,usage}:StatusSource){
  const online=isOnline(transport)
  const active=running&&online
  const quota=(percent:number|null,reset:string|null)=>({
    ...usageValue(percent),reset:prefs.reset?statusValue(reset):undefined
  })
  const values:Record<Exclude<StatusKey,'reset'>,StatusReading>={
    connection:statusValue(online?(active?'接力中':'閒置'):transport),
    model:statusValue(usage.model),
    relay:statusValue(active&&room?.total?`${room.steps} / ${room.total} 則`:null),
    latency:statusValue(online&&ms!=null?ms+' ms':null),
    subscriptions:statusValue(room?.subs==null?null:String(room.subs)),
    context:usageValue(usage.context),
    fiveHours:quota(usage.fiveHours,usage.fiveReset),
    week:quota(usage.week,usage.weekReset)
  }
  return statusGroups.map(group=>group.fields.flatMap(field=>
    field.key!=='reset'&&prefs[field.key]?[{...field,...values[field.key]}]:[]
  )).filter(row=>row.length)
}

export function roomError(label:string,rooms:Pick<Room,'label'>[]){
  if(rooms.length>=35)return '房間數量已達上限（35 間），請使用現有聊天室。'
  if(label.length>24)return '名稱最多 24 個字元，請縮短後再建立。'
  if(label&&!label.trim())return '請輸入聊天室名稱。'
  if(rooms.some(r=>r.label.toLowerCase()===label.trim().toLowerCase()))return '已有同名聊天室，請換個名稱。'
  return ''
}
export function matchMessage(m:Msg, key:string) {
  const k=key.trim().toLocaleLowerCase()
  const who=speaker(m)
  return !k || who.toLocaleLowerCase().includes(k) || m.body.toLocaleLowerCase().includes(k)
    || !!m.quoteName?.toLocaleLowerCase().includes(k)
    || (who===names.assistant&&legacyAssistant.toLocaleLowerCase().includes(k))
}
export function mergeMessages(before:Msg[],incoming:Msg[]){
  if(!incoming.length)return before
  if(!before.length || before[before.length-1].id<incoming[0].id)return before.concat(incoming)
  if(incoming[incoming.length-1].id<before[0].id)return incoming.concat(before)
  const ids=new Set(before.map(m=>m.id))
  const fresh=incoming.filter(m=>!ids.has(m.id))
  return fresh.length?before.concat(fresh).sort((a,b)=>a.id-b.id):before
}
export type Feed = {id:string; loaded:boolean; items:Msg[]; older:boolean}
export type Snapshot = {fileCursor?:number;deletedFiles?:string[];dialogue?:import('../worker/turns').Turn|null;seats?:Seat[]; rooms?:Room[]; roomsVersion?:string; room:string; now:number; messages:Msg[]; truncated?:boolean; mcpConfigured?:boolean}

// A concurrent response may omit a list that a newer request has already replaced.
// Reject the entire delta in that case and ask for the full list on the next poll.
export function acceptsRooms(update:Snapshot,version?:string){
  return !!update.rooms || !!version && update.roomsVersion===version
}

export function clockChanged(previous:number, now:number, rooms:Room[], replyAt:number){
  return !previous || date(previous)!==date(now) || previous<replyAt && now>=replyAt ||
    rooms.some(room=>(room.until_at>previous)!==(room.until_at>now))
}

// Concurrent initial requests have no delta. Only the first may establish a
// baseline; advancing it twice could skip a deletion between two snapshots.
export function nextFileCursor(previous:number|undefined,update:Pick<Snapshot,'fileCursor'|'deletedFiles'>){
  if(previous===undefined)return update.fileCursor
  return update.deletedFiles?Math.max(previous,update.fileCursor??0):previous
}

export function markDeleted(items:Msg[],ids:Set<string>){
  if(!ids.size)return items
  let changed=false
  const result=items.map(m=>{
    if(!m.attachments?.some(f=>!f.deleted&&ids.has(f.id)))return m
    changed=true
    return {...m,attachments:m.attachments.map(f=>ids.has(f.id)?
      {id:f.id,name:'附件已刪除',size:0,mime:'',deleted:true as const}:f)}
  })
  return changed?result:items
}

export function applySnapshot(old:Feed, update:Snapshot):Feed {
  const {room, messages} = update
  if (!messages.length && old.loaded && old.id === room) return old
  const last = old.items.at(-1)?.id ?? 0
  // A pre-upgrade Worker has no truncation flag. Keep its conservative full-page fallback.
  const truncated = update.truncated ?? messages.length >= 80
  const reset = old.id !== room || !last || (truncated && messages[0]?.id > last)
  return {
    id:room, loaded:true,
    items:mergeMessages(reset ? [] : old.items, messages),
    older:reset ? truncated : old.older
  }
}

export function prependHistory(old:Feed, room:string, before:number, page:Msg[]):Feed {
  // A room switch or gap reset invalidates the boundary of a pending history request.
  if (old.id !== room || old.items[0]?.id !== before) return old
  return {...old, items:mergeMessages(old.items, page), older:page.length === 80}
}

// applySnapshot discards the old prefix on a gap. History can only extend that
// contiguous suffix backwards. An answer always follows its question, even when
// other rooms consume IDs. Never infer failure from a page missing the newest row.
export function unanswered(items:Msg[], room?:Pick<Room,'id'|'latest'>) {
  const pending = new Set<number>()
  if (!room || items.at(-1)?.id !== room.latest) return pending
  const answered = new Set<string>()
  for (let i=items.length-1; i>=0; i--) {
    const m = items[i]
    if (m.room !== room.id) continue
    if (m.event.startsWith('reply:')) answered.add(m.event)
    if (!m.turnStart && m.author === 'you' && m.event.startsWith('user:') && m.event.length > 5 &&
        !answered.has('reply:'+m.id) && ruleReply(m.room,m.body)) pending.add(m.id)
  }
  return pending
}
export const replyWaitMs = 5000
export const replyDue = (m:Msg, now:number) => now >= m.sent + replyWaitMs
export const retryRequest = (m:Msg) => ({room:m.room,text:m.body,key:m.event.slice('user:'.length),...(m.attachments?.length?{attachments:m.attachments.map(f=>f.id)}:{})})

export function lastRelay(messages:Msg[], room?:Room){
  if(!room?.total||!room.steps)return []
  const last=messages.findLast(isRun)
  if(!last)return []
  const id=last.event.split(':')[0]
  const series=messages.filter(m=>m.event.startsWith(id+':'))
  return series.length===room.steps && series[0].event.endsWith(':0') ? series : []
}
export function relayStats(series:Msg[]){
  const intervals=series.slice(1).map((m,i)=>m.sent-series[i].sent)
  const duration=intervals.reduce((a,b)=>a+b,0)
  const average=intervals.length?Math.round(duration/intervals.length):null
  return {average,duration,intervals}
}
export const ownBuild=typeof __TUSITA_BUILD__==='string'?__TUSITA_BUILD__:undefined
const isBuild=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{16}$/.test(value)
export const updateReady=(own:unknown,latest:unknown,dismissed:unknown)=>
  isBuild(own)&&isBuild(latest)&&latest!==own&&latest!==dismissed

// Rooms lists every room with a draft, quote or attachment. Drafts lists only those with text or a quote.
export type Unsent={rooms:string[];drafts:string[];files:number;uploading:number}
export const nothingUnsent:Unsent={rooms:[],drafts:[],files:0,uploading:0}
export const hasUnsent=(unsent:Unsent)=>unsent.rooms.length>0

export function stored(key:string){
  try {return localStorage.getItem('botspace-'+key)} catch {return null}
}
export function persist(key:string,value:string){
  try {localStorage.setItem('botspace-'+key,value);return true} catch {return false}
}
export const loadStatus=()=>parseStatus(stored('status'))
export const saveStatus=(value:StatusPrefs)=>persist('status',JSON.stringify(value))
export async function copyText(value:string,notify:Notifier){
  try{
    await navigator.clipboard.writeText(value)
    notify('已複製到剪貼簿')
    return true
  }catch{notify('無法使用剪貼簿，請選取文字後複製。',true);return false}
}
export class RequestError extends Error {
  status:number
  constructor(status:number,message:string){
    super(message)
    this.status=status
  }
}
export function deliveryError(error:unknown){
  // A timeout or server failure may follow a successful write. Preserve the key.
  if(error instanceof RequestError&&error.status>=400&&error.status<500&&error.status!==408){
    return {message:'沒有送出：'+error.message,retry:false}
  }
  return {message:'尚未確認送達，草稿已保留。',retry:true}
}
export async function api<T=unknown>(path:string,body?:object,signal?:AbortSignal):Promise<T>{
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  if(signal?.aborted)cancel()
  signal?.addEventListener('abort',cancel)
  const timeout=setTimeout(cancel,10000)
  try{
    const r=await fetch('/api/'+path,{
      method:body?'POST':'GET',cache:'no-store',signal:controller.signal,
      ...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
    })
    const json=r.headers.get('content-type')?.includes('json')
    if(!r.ok){
      const reason=json?(await r.json().catch(()=>null) as {error?:unknown}|null)?.error:null
      throw new RequestError(r.status,typeof reason==='string'&&reason.trim()?reason:'請確認登入狀態與訊息內容。')
    }
    if(!json)throw Error('無法連線，請確認登入狀態並重新整理。')
    return await r.json() as T
  }catch(e){
    if(e instanceof TypeError||controller.signal.aborted)throw Error('連線中斷或逾時，請稍後重試。')
    throw e
  }finally{
    clearTimeout(timeout)
    signal?.removeEventListener('abort',cancel)
  }
}
export const historyPage=(room:string,before:number,signal?:AbortSignal)=>api<Msg[]>('history?room='+encodeURIComponent(room)+'&before='+before,undefined,signal)
export function toTranscript(label:string,all:Msg[]){
  return [label,'',...all.map(m=>'['+date(m.sent)+' '+clock(m.sent)+'] '+speaker(m)+'\n'+m.body+'\n')].join('\n')
}
export const relayTime=(ms:number)=>(ms/1000).toFixed(1)+' 秒'
export const asSeconds=(ms:number)=>Number((ms/1000).toFixed(2))+' 秒'

// The chart uses a fixed 360 × 116 viewBox, with a ten-pixel horizontal inset.
export function pingPoints(values:number[]){
  const top=Math.max(1,...values)
  return values.map((v,i)=>({
    x:values.length===1?180:10+i*340/(values.length-1),
    y:104-90*v/top
  }))
}
export function sampleStats(values:number[]){
  if(!values.length)return null
  return {min:Math.min(...values),max:Math.max(...values),mean:Math.round(values.reduce((a,b)=>a+b,0)/values.length)}
}

// Quotes remain plain text for MCP and exported transcripts. Full-width mentions
// keep a quoted @Dot from being mistaken for a new request to notify a subscriber.
export type Quoted = {author:string;id:number;excerpt:string}
export function quotedMessage(m:Msg):Quoted{
  const line=(m.body||m.attachments?.map(f=>f.name).join('、')||'').replaceAll('@','＠').replace(/\s+/g,' ').trim()
  const head=Array.from(line).slice(0,150).join('')
  return {author:m.seatName?m.author:speaker(m),id:m.id,excerpt:head+(line===head?'':'…')}
}
export function withQuote(text:string,quote?:Quoted){
  return quote?'「'+quote.author+' #'+quote.id+'：'+quote.excerpt+'」\n'+text:text
}
export function parseReply(m:Msg){
  if(m.author!=='you')return null
  const match=/^「(Milo|Luna|MCP 助理|AI 助理|我|Dot|dot[1-4]) #([0-9]+)：([^\n]+)」\n/.exec(m.body)
  if(!match)return null
  return {author:m.quoteName || authorName(match[1]),id:Number(match[2]),excerpt:match[3],text:m.body.slice(match[0].length)}
}
