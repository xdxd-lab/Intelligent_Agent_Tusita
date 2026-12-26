import {Attachments} from './Attachments'
import {mentionSpans} from '../lib/mentions'
import { memo, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react'
import { Search, X, ChevronDown, ChevronUp, MoreHorizontal, Copy, Quote, WifiOff, RotateCw, Check, LoaderCircle, AtSign } from 'lucide-react'
import { Avatar, IconButton } from './Elements'
import { Orbit, Scene } from './Art'
import { api, isOnline, replyDue, retryRequest, replyWaitMs, persist, stored, bots, date, clock, copyText, matchMessage, parseReply, speaker, isRun, type Notifier, type Msg } from './model'
import type { Space } from './useSpace'
import type { Writer } from './Composer'

function highlight(text:string,key:string){
  if(!key)return text
  const needle=key.toLowerCase(),phrase=text.toLowerCase()
  const parts:ReactNode[]=[]
  let from=0
  for(let pos=phrase.indexOf(needle);pos>=0;pos=phrase.indexOf(needle,from)){
    if(pos>from)parts.push(text.slice(from,pos))
    parts.push(<mark key={pos}>{text.slice(pos,pos+key.length)}</mark>)
    from=pos+key.length
  }
  parts.push(text.slice(from))
  return parts
}

function body(text:string,key:string,relay:boolean,seats:Space['seats']){
  if(key)return highlight(text,key)
  function fragment(value:string){
    if(!relay)return value
    return value.split(/〔(\d+)〕/g).map((v,i)=>i%2?<code key={i}>{v}</code>:v)
  }
  const parts:ReactNode[]=[]
  let from=0
  for(const {target,start,end} of mentionSpans(text,seats)){
    parts.push(fragment(text.slice(from,start)))
    parts.push(<strong className={'tag '+target.id.toLowerCase()} key={start}>{text.slice(start,end)}</strong>)
    from=end
  }
  parts.push(fragment(text.slice(from)))
  return parts
}
type RetryProps={m:Msg;online:boolean;refresh:Space['refresh']}
function ReplyRetry({m,online,refresh}:RetryProps){
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  const request=useRef<AbortController|null>(null)
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null)
  useEffect(()=>()=>{
    request.current?.abort()
    if(timer.current)clearTimeout(timer.current)
  },[])
  function release(){
    lock.current=false
    setBusy(false)
  }
  async function retry(){
    if(lock.current||!online)return
    lock.current=true
    setBusy(true)
    const controller=new AbortController()
    request.current=controller
    try{
      await api('send',retryRequest(m),controller.signal)
      if(controller.signal.aborted)return
      // The receipt confirms only the original write. Stay busy until the reply
      // removes this control, or allow another attempt after a background failure.
      refresh.current()
      timer.current=setTimeout(release,replyWaitMs)
    }catch{
      if(!controller.signal.aborted)release()
    }
  }
  const label=busy?'重試中…':'回覆失敗，重試'
  return <button className="reply-retry" tabIndex={-1} disabled={busy||!online} aria-busy={busy}
    aria-label={'訊息 #'+m.id+' '+label+(online?'':'，目前離線')} onClick={e=>{
      // The retry button becomes disabled and may disappear after a successful repair.
      if(e.currentTarget===document.activeElement)e.currentTarget.closest('article')?.focus({preventScroll:true})
      void retry()
    }}>
    {busy?<LoaderCircle aria-hidden="true" size={16} className="spin"/>:<RotateCw aria-hidden="true" size={16}/>}
    {label}
  </button>
}

type RowProps=RetryProps&{seats:Space["seats"];active:boolean;failed:boolean;keyText:string;highlighted:boolean;newDay:string;details:(m:Msg)=>void;notify:Notifier;quote:(m:Msg)=>void}
const Row=memo(function Row({m,seats,active,failed,online,refresh,keyText,highlighted,newDay,details,notify,quote}:RowProps){
  const mine=m.author==='you'
  const bot=bots.includes(m.author)
  const who=speaker(m)
  const reply=parseReply(m)
  return <div>
    {newDay&&<div className="day"><span>{newDay}</span></div>}
    <article data-msg={m.id} tabIndex={active?0:-1} aria-describedby="message-keys" className={(mine?'mine ':'')+(highlighted?'hit':'')} aria-label={who+' '+date(m.sent)+' '+clock(m.sent)}>
      <Avatar id={m.author} avatar={m.seatAvatar}/>
      <div className="message">
        <div className="byline">
          <b>{highlight(who,keyText)}</b>
          {bot&&<span className={'bot-label '+m.author}>BOT</span>}
          <time dateTime={new Date(m.sent).toISOString()} title={date(m.sent)+' '+clock(m.sent)}>{clock(m.sent)}</time>
          {mine&&<Check size={15} aria-label="已儲存"/>}
          <IconButton tabIndex={-1} label={'訊息選項 #'+m.id} className="touch-options" onClick={()=>details(m)}><MoreHorizontal size={18}/></IconButton>
        </div>
        <div className="bubble" dir="auto">
          {reply&&<blockquote className="quoted">
            <b><Quote size={14}/>{highlight(reply.author+' #'+reply.id,keyText)}</b>
            {highlight(reply.excerpt,keyText)}
          </blockquote>}
          <span className={m.body.length<80?'short-copy':undefined}>{body(reply?.text??m.body,keyText,isRun(m),seats)}</span>
          {!!m.attachments?.length&&<Attachments files={m.attachments}/>}
          <div className="message-buttons">
            <IconButton tabIndex={-1} label="複製訊息" onClick={()=>void copyText(m.body,notify)}><Copy size={16}/></IconButton>
            <IconButton tabIndex={-1} label="引用訊息" onClick={()=>quote(m)}><Quote size={16}/></IconButton>
            <IconButton tabIndex={-1} label="訊息詳情" onClick={()=>details(m)}><MoreHorizontal size={17}/></IconButton>
          </div>
        </div>
        {failed&&<ReplyRetry m={m} online={online} refresh={refresh}/>}
      </div>
    </article>
  </div>
})

export function MessageInfo({message:m,notify,quote,refresh}:{message:Msg;refresh:()=>void;notify:Notifier;quote:(m:Msg)=>void}){
  return <>
    <div className="message-meta"><Avatar id={m.author} avatar={m.seatAvatar} size={38}/><span><b>{speaker(m)}</b>
      <small>{date(m.sent)+' '+clock(m.sent)} · #{m.id}</small></span></div>
    {m.body&&<div className="prompt">{m.body}</div>}
    {!!m.attachments?.length&&<Attachments files={m.attachments} manage={{message:m.id,refresh}}/>}
    <div className="message-options">
      <button className="secondary" onClick={()=>quote(m)}><Quote size={17}/>引用</button>
      <button className="primary" onClick={()=>void copyText(m.body,notify)}><Copy size={17}/>複製文字</button>
    </div>
  </>
}

type Props={
  id:string;space:Space;notify:Notifier;details:(m:Msg)=>void;quote:(m:Msg)=>void;writer:MutableRefObject<Writer>
  members:()=>void;search:boolean;endSearch:()=>void;jump:MutableRefObject<()=>void>
}
export function Thread({id,space,notify,details,members,quote,writer,search,endSearch,jump}:Props){
  const {log,loaded,older,loadOlder,paging,markRead,transport}=space
  const [key,setKey]=useState('')
  const [welcome,setWelcome]=useState(()=>stored('welcome')!=='hidden')
  const [index,setIndex]=useState(0)
  const [active,setActive]=useState<number>()
  const [away,setAway]=useState(false)
  const [unread,setUnread]=useState(0)
  const viewport=useRef<HTMLDivElement>(null)
  const pinned=useRef(true)
  const previousLast=useRef(0)
  const first=log[0]?.id
  const last=log.at(-1)?.id||0
  const onlyIntro=!!log.length&&log.every(m=>m.event.startsWith('seed'))
  const needle=search?key.trim():''
  const at=useRef<{first:number;offset:number}|null>(null)
  const matches=useMemo(()=>needle?log.filter(m=>matchMessage(m,needle)):[],[needle,log])
  const pending=space.pending
  const total=matches.length
  const hit=matches[total-1-index]?.id
  const focusId=log.some(m=>m.id===active)?active:hit??last
  function navigate(e:KeyboardEvent<HTMLDivElement>){
    if(e.nativeEvent.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return
    const target=e.target as HTMLElement
    const row=target.closest<HTMLElement>('article[data-msg]')
    if(!row)return
    const index=log.findIndex(m=>m.id===Number(row.dataset.msg))
    if(index<0)return
    if(e.key==='Enter'&&target===row){
      e.preventDefault()
      details(log[index])
    }else if(e.key==='ArrowUp'||e.key==='ArrowDown'||e.key==='Home'||e.key==='End'){
      e.preventDefault()
      const next=e.key==='Home'?first:e.key==='End'?last:log[index+(e.key==='ArrowUp'?-1:1)]?.id
      if(next)viewport.current?.querySelector<HTMLElement>('[data-msg="'+next+'"]')?.focus()
    }else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      e.preventDefault()
      const actions=[row,...Array.from(row.querySelectorAll<HTMLButtonElement>('button:enabled')).filter(b=>b.getClientRects().length)]
      actions[(actions.indexOf(target)+(e.key==='ArrowLeft'?-1:1)+actions.length)%actions.length].focus()
    }else if(e.key==='Escape'&&target!==row){
      e.stopPropagation()
      row.focus()
    }
  }
  const today=date(space.now)
  const dayBreaks=useMemo(()=>{
    let previous=''
    return log.map(m=>{
      const day=date(m.sent)
      const changed=previous!==day
      previous=day
      return changed?(day===today?'今天':day):''
    })
  },[log,today])
  const reading=useRef<{node:HTMLElement;offset:number}|null>(null)
  const [readingDate,setReadingDate]=useState('')
  const hideDate=useRef<ReturnType<typeof setTimeout>|null>(null)
  // Resolve the visible row without measuring every message on each scroll.
  const capture=useCallback((showDate=false)=>{
    const el=viewport.current
    const rows=el?.firstElementChild?.children
    if(!el||!rows?.length)return
    const top=el.getBoundingClientRect().top
    let lo=0,hi=rows.length
    while(lo<hi){
      const mid=(lo+hi)>>1
      if(rows[mid].getBoundingClientRect().bottom<top+8)lo=mid+1
      else hi=mid
    }
    const node=rows[lo]?.querySelector<HTMLElement>('[data-msg]')
    if(!node)return
    reading.current={node,offset:node.getBoundingClientRect().top-top}
    if(!showDate)return
    const iso=node.querySelector('time')?.dateTime
    if(!iso)return
    const label=date(Date.parse(iso))
    setReadingDate(label===today?'今天':label)
    if(hideDate.current)clearTimeout(hideDate.current)
    hideDate.current=setTimeout(()=>setReadingDate(''),600)
  },[today])
  useEffect(()=>()=>{if(hideDate.current)clearTimeout(hideDate.current)},[])
  const gotoEnd=useCallback(()=>{
    const el=viewport.current
    if(!el)return
    pinned.current=true
    setAway(false)
    setReadingDate('')
    reading.current=null
    setUnread(0)
    el.scrollTop=onlyIntro?0:el.scrollHeight
    if(!document.hidden)markRead(id,last)
  },[id,last,markRead,onlyIntro])
  useLayoutEffect(()=>{jump.current=gotoEnd},[jump,gotoEnd])
  useLayoutEffect(()=>{
    const el=viewport.current
    if(!el)return
    const prev=previousLast.current
    if(at.current&&first!==at.current.first){
      const anchor=el.querySelector<HTMLElement>('[data-msg="'+at.current.first+'"]')
      if(anchor)el.scrollTop+=anchor.getBoundingClientRect().top-at.current.offset
      at.current=null
    }
    if(pinned.current&&!needle){
      gotoEnd()
    }else if(last>prev&&prev){
      setUnread(n=>n+log.filter(m=>m.id>prev).length)
    }
    previousLast.current=last
  },[log,first,last,gotoEnd,needle])
  useEffect(()=>{
    const el=viewport.current
    if(!el)return
    const onChange=()=>{
      if(document.hidden||hit)return
      if(pinned.current&&!needle){gotoEnd();return}
      const anchor=reading.current
      if(anchor?.node.isConnected){
        const shift=anchor.node.getBoundingClientRect().top-el.getBoundingClientRect().top-anchor.offset
        if(Math.abs(shift)>1)el.scrollTop+=shift
      }
    }
    const resize=new ResizeObserver(onChange)
    resize.observe(el)
    if(el.firstElementChild)resize.observe(el.firstElementChild)
    document.addEventListener('visibilitychange',onChange)
    return ()=>{resize.disconnect();document.removeEventListener('visibilitychange',onChange)}
  },[gotoEnd,needle,hit])
  useLayoutEffect(()=>{
    if(!search){setKey('');setIndex(0);return}
    if(!hit)return
    const el=viewport.current
    if(!el)return
    pinned.current=false
    const match=el.querySelector<HTMLElement>('[data-msg="'+hit+'"]')
    if(!match)return
    // Recenter the hit after rotation, pane changes or a virtual keyboard resize.
    const center=()=>{
      const box=match.getBoundingClientRect()
      el.scrollTop+=box.top-el.getBoundingClientRect().top-Math.max(8,(el.clientHeight-box.height)/2)
      capture()
      setAway(el.scrollHeight-el.scrollTop-el.clientHeight>42)
    }
    center()
    const observer=new ResizeObserver(center)
    observer.observe(el)
    observer.observe(match)
    return ()=>observer.disconnect()
  },[hit,search,capture])
  const previousTop=useRef(0)
  function onScroll(){
    const el=viewport.current
    if(!el)return
    const near=el.scrollHeight-el.scrollTop-el.clientHeight<=42
    pinned.current=near||onlyIntro
    setAway(!near&&!onlyIntro)
    const fast=Math.abs(el.scrollTop-previousTop.current)>32
    previousTop.current=el.scrollTop
    if(!near&&!onlyIntro)capture(fast&&!needle&&el.scrollTop>42&&log.length>12)
    else{reading.current=null;setReadingDate('')}
    if(near&&!document.hidden&&!needle){setUnread(0);markRead(id,last)}
  }
  function earlier(){
    const anchor=viewport.current?.querySelector<HTMLElement>('[data-msg]')
    if(!anchor||!first||paging)return
    pinned.current=false
    at.current={first,offset:anchor.getBoundingClientRect().top}
    void loadOlder()
  }
  return <>
    {search&&<div className="search-wrap"><div className="find">
      <Search size={17}/>
      <input autoFocus aria-label="搜尋已載入的訊息" placeholder="搜尋已載入的訊息" maxLength={120}
        value={key} onChange={e=>{setIndex(0);setKey(e.target.value)}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||e.keyCode===229)return
          if(e.key==='Escape'){endSearch();e.stopPropagation()}
          if(e.key==='Enter'&&total){e.preventDefault();setIndex((index+(e.shiftKey?-1:1)+total)%total)}
        }}/>
      {needle&&<small aria-live="polite">{total?total-index+' / '+total:'0 則'}</small>}
      <IconButton label="更早的結果" disabled={total<2} onClick={()=>setIndex((index+1)%total)}><ChevronUp size={18}/></IconButton>
      <IconButton label="較新的結果" disabled={total<2} onClick={()=>setIndex((index-1+total)%total)}><ChevronDown size={18}/></IconButton>
      <IconButton label="關閉搜尋" onClick={endSearch}><X size={18}/></IconButton>
    </div>{needle&&!total&&<div className="no-result">目前的訊息中沒有相符內容。{older&&<button disabled={paging} onClick={earlier}>載入更早訊息</button>}</div>}</div>}
    <span className="status-sr" id="message-keys">上下鍵選訊息，Enter 查看詳情，左右鍵選操作，Esc 回到訊息。</span>
    <div className="read-area">
      <div className="thread" ref={viewport} onScroll={onScroll} role="region" aria-label="訊息紀錄" tabIndex={-1}
        onKeyDown={navigate} onFocus={e=>{
          const row=e.target.closest<HTMLElement>('article[data-msg]')
          if(row)setActive(Number(row.dataset.msg))
        }}>
        <div className="messages" role="log" aria-live="polite" aria-relevant="additions" aria-label="對話">
          {welcome&&!search&&id==='lobby'&&loaded&&log.length===3&&onlyIntro&&
            <div className="welcome">
              <button onClick={members} className="intro">
                <Scene/>
                <b>Tusita</b><span>認識 Milo 和 Luna <ChevronDown size={15}/></span>
              </button>
              <IconButton label="關閉介紹" onClick={()=>{persist('welcome','hidden');setWelcome(false)}}><X size={16}/></IconButton>
            </div>}
          {older&&log.length>0&&<button className="earlier" disabled={paging} onClick={earlier}>
            {paging?<LoaderCircle className="spin" size={16}/>:<ChevronUp size={16}/>}載入更早訊息</button>}
          {!loaded&&transport!=='離線'&&<div className="skeleton" aria-label="載入訊息中">{[1,2,3].map(i=><div key={i}><i/><div><i/><i/></div></div>)}</div>}
          {loaded&&!log.length&&<div className="empty">
            <Orbit/><h2>開啟第一段對話</h2>
            <p>輸入訊息，或先向 Milo 打聲招呼。</p>
            <button className="secondary" onClick={()=>writer.current('@Milo 你好')}><AtSign size={16}/>向 Milo 打招呼</button>
          </div>}
          {!loaded&&transport==='離線'&&<div className="empty"><WifiOff size={32}/><h2>暫時無法讀取訊息</h2><p>連線恢復後會自動更新。</p>
            <button className="secondary" onClick={()=>space.refresh.current()}><RotateCw size={16}/>再試一次</button>
          </div>}
          {log.map((m,i)=><Row key={m.id} m={m} seats={space.seats} active={focusId===m.id} keyText={needle} highlighted={m.id===hit} quote={quote}
            failed={pending.has(m.id)&&replyDue(m,space.now)} online={isOnline(transport)} refresh={space.refresh}
            details={details} notify={notify} newDay={dayBreaks[i]}/>)}
        </div>
      </div>
      {away&&readingDate&&!needle&&<span className="scroll-date" aria-hidden="true">{readingDate}</span>}
      {away&&<button className="jump" onClick={()=>{endSearch();gotoEnd()}} aria-label={unread?unread+' 則新訊息':'回到最新'}>
        <ChevronDown size={17}/>{unread||null}<span>{unread?' 則新訊息':'回到最新'}</span>
      </button>}
    </div>
  </>
}
