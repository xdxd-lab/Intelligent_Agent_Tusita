import {mentionPattern} from './seatNames'
import { mentionsDot } from '../lib/mentions'
import {useEffect, useRef, useState, useLayoutEffect, type ComponentProps, type KeyboardEvent, type MutableRefObject} from 'react'
import {AtSign, Smile, Send, LoaderCircle, Play, X, CircleAlert, Radio, Plug, Quote} from 'lucide-react'
import { api, bots, isOnline, isRun, names, quotedMessage, withQuote, type Msg, type Quoted, type Notifier } from './model'
import type { Space } from './useSpace'
import { Avatar, IconButton } from './Elements'
import { StatusButton, StatusLine } from './StatusLine'
import { Face } from './Art'

const emoji=['👋','👍','🙌','🤝','💛','🎉','🙂','😆','🤔','🤖','👀','🚀','✨','🌙','🪐','💡','⚡','✅','❌','🛠️','📡','🔍','📌','📝']
const builtins=['milo','luna','dot']
const descriptions:Record<string,string>={milo:'傳送與回音',luna:'接收與核對',dot:'需先訂閱通知'}

type Draft={text:string;key:string;quote?:Quoted}
export type Writer=(value:string|Msg)=>void
type Props={
  id:string;space:Space;onSent:()=>void;notify:Notifier;test:()=>void;result:()=>void;connect:()=>void
  writer:MutableRefObject<Writer>;onDrafts:(ids:string[])=>void
  status?:ComponentProps<typeof StatusLine>
}
export function Composer({id,space,onSent,notify,test,result,connect,writer,onDrafts,status}:Props){
  const [drafts,setDrafts]=useState<Record<string,Draft>>({})
  // Only propagate a changed set of room IDs, never the content of drafts.
  const draftIds=Object.keys(drafts).filter(key=>drafts[key].quote||drafts[key].text.trim()).join(',')
  useEffect(()=>onDrafts(draftIds?draftIds.split(','):[]),[draftIds,onDrafts])
  const [popup,setPopup]=useState<'emoji'|'mention'|'auto'|null>(null)
  const [cursor,setCursor]=useState(0)
  const [choose,setChoose]=useState(0)
  const [sending,setSending]=useState<Record<string,boolean>>({})
  const [errors,setErrors]=useState<Record<string,string>>({})
  const input=useRef<HTMLTextAreaElement>(null)
  const root=useRef<HTMLDivElement>(null)
  const current=useRef(id)
  const composing=useRef(false)
  const lock=useRef(new Set<string>())
  const dm=bots.includes(id)
  const text=drafts[id]?.text||''
  const busy=sending[id]||false
  const online=isOnline(space.transport)
  const quote=drafts[id]?.quote
  const length=withQuote(text,quote).length
  const tooLong=length>2000
  const problem=errors[id]
  const latest=space.log.at(-1)
  const hasResult=!!space.selected?.steps&&!!latest&&isRun(latest)&&!space.running
  const matches=popup==='auto'?text.slice(0,cursor).match(mentionPattern):null
  const enabled=space.seats.filter(s=>s.enabled)
  const who=[...builtins,...enabled.map(s=>s.id)]
  const label=(id:string)=>enabled.find(s=>s.id===id)?.name||names[id]
  const choices=who.filter(b=>label(b).toLowerCase().startsWith(matches?.[1].toLowerCase()||''))
  const hasDot=mentionsDot(enabled.reduce((value,seat)=>value.replaceAll('@'+seat.name,' '),text))
  const blocked=hasDot&&!space.selected?.subs
  useLayoutEffect(()=>{
    current.current=id
    setPopup(null)
    setChoose(0)
    const el=input.current
    if(el){el.selectionStart=el.selectionEnd=el.value.length;setCursor(el.value.length)}
  },[id])
  useLayoutEffect(()=>{
    const el=input.current
    if(!el||CSS.supports('field-sizing','content'))return
    let lastWidth=0
    function fit(){
      if(!el||!el.clientWidth||lastWidth===el.clientWidth)return
      lastWidth=el.clientWidth
      el.style.height='auto'
      if(text)el.style.height=el.scrollHeight+'px'
    }
    fit()
    const observer=new ResizeObserver(fit)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[text,id])
  useEffect(()=>{
    if(!popup)return
    const out=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setPopup(null)}
    const esc=(event:globalThis.KeyboardEvent)=>{
      if(event.key==='Escape'){
        setPopup(null)
        input.current?.focus()
        event.stopPropagation()
      }
    }
    addEventListener('pointerdown',out)
    addEventListener('keydown',esc,true)
    return ()=>{removeEventListener('pointerdown',out);removeEventListener('keydown',esc,true)}
  },[popup])
  function change(t:string,pos:number,auto=false){
    setDrafts(all=>({...all,[id]:{text:t,key:'',quote}}))
    setCursor(pos)
    setChoose(0)
    setErrors(prev=>({...prev,[id]:''}))
    const match=t.slice(0,pos).match(mentionPattern)
    if(auto&&match&&who.some(w=>label(w).toLowerCase().startsWith(match[1].toLowerCase())))setPopup('auto')
    else setPopup(null)
  }
  function updateQuote(next?:Quoted){
    if(busy)return
    setDrafts(all=>({...all,[id]:{text,key:'',quote:next}}))
    setPopup(null)
    setErrors(prev=>({...prev,[id]:''}))
    input.current?.focus({preventScroll:true})
  }
  function insert(item:string){
    const el=input.current
    if(!el||busy)return
    const start=popup==='auto'&&matches&&item.startsWith('@')?cursor-matches[1].length-1:el.selectionStart
    const end=el.selectionEnd
    const left=text.slice(0,start)
    const chunk=left&&!/\s$/.test(left)&&item.startsWith('@')?' '+item:item
    const next=left+chunk+text.slice(end)
    if(withQuote(next,quote).length>2000){notify('每則訊息最多 2,000 字元。',true);return}
    change(next,start+chunk.length)
    el.focus({preventScroll:true})
    requestAnimationFrame(()=>{
      if(current.current!==id)return
      el.setSelectionRange(start+chunk.length,start+chunk.length)
      if(end===text.length)el.scrollTop=el.scrollHeight
    })
  }
  useLayoutEffect(()=>{writer.current=value=>{
    if(typeof value==='string')insert(value)
    else if(busy)notify('正在傳送訊息，請稍後再引用。',true)
    else updateQuote(quotedMessage(value))
  }})
  async function send(){
    if(tooLong||!text.trim()||!space.loaded||!online||lock.current.has(id))return
    lock.current.add(id)
    setSending(old=>({...old,[id]:true}))
    setErrors(prev=>({...prev,[id]:''}))
    setPopup(null)
    const key=drafts[id]?.key||crypto.randomUUID()
    try{
      await api('send',{room:id,text:withQuote(text.trim(),quote),key})
      setDrafts(prev=>({...prev,[id]:{text:'',key:''}}))
      if(current.current===id){
        onSent()
        space.refresh.current()
        if(blocked)notify('已儲存訊息。此房間尚未訂閱 Dot。')
      }
    }catch{
      setDrafts(prev=>({...prev,[id]:{text,key,quote}}))
      setErrors(prev=>({...prev,[id]:'尚未確認送達，草稿已保留。'}))
    }finally{
      lock.current.delete(id)
      setSending(prev=>({...prev,[id]:false}))
    }
  }
  function keys(e:KeyboardEvent<HTMLTextAreaElement>){
    if(e.nativeEvent.isComposing||composing.current||e.keyCode===229)return
    if(!popup&&quote&&e.key==='Escape'){e.stopPropagation();updateQuote();return}
    if(popup==='auto'&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key))setPopup(null)
    if((popup==='auto'||popup==='mention')&&choices.length){
      if(e.key==='ArrowUp'||e.key==='ArrowDown'){
        e.preventDefault()
        setChoose((choose+(e.key==='ArrowUp'?-1:1)+choices.length)%choices.length)
        return
      }
      if((e.key==='Enter'&&!e.shiftKey)||e.key==='Tab'&&!e.shiftKey){
        e.preventDefault()
        insert('@'+label(choices[choose]||choices[0])+' ')
        return
      }
    }
    if(e.key==='Enter'&&!e.shiftKey){
      if(!e.ctrlKey&&!e.metaKey&&matchMedia('(pointer: coarse)').matches)return
      e.preventDefault()
      void send()
    }
  }
  return <footer className="write-area" ref={root}>
    {hasResult&&!dm&&<button className="result-link" onClick={result}>
      <Radio size={15}/>{space.selected?.steps===space.selected?.total?'測試完成':'測試已停止'} · {space.selected?.steps} 則
      <b>查看詳情</b>
    </button>}
    <div className="quick">
      {!dm&&<button className={'compact-test'+(space.running?' active':'')} onClick={test}>
        {space.running?<Radio size={15}/>:<Play fill="currentColor" size={13}/>}
        {space.running?space.selected?.steps+' / '+space.selected?.total+' 則':'開始測試'}
      </button>}
      <span className="quick-label">快速測試</span>
      {(dm?[id]:bots).map(b=><button key={b} disabled={busy} className={'quick-mention '+b} title={'插入 '+(dm?'':'@'+names[b]+' ')+'ping'} onClick={()=>insert((dm?'':'@'+names[b]+' ')+'ping')}>
        <Face id={b} size={23}/>{dm?'ping':'@'+names[b]}{!dm&&<span>ping</span>}
      </button>)}
      {dm&&<button disabled={busy} onClick={()=>insert('時間')}>台北時間</button>}
    </div>
    {tooLong&&<div role="alert" className="write-error"><CircleAlert size={15}/>上限 2,000，請刪減 {length-2000} 個字元。</div>}
    {problem&&<div role="alert" className="write-error"><CircleAlert size={15}/>{problem}<button disabled={busy||!online} onClick={send}>重試</button></div>}
    {blocked&&!problem&&!tooLong&&<div className="dot-warning"><Plug size={15}/>Dot 尚未訂閱，訊息只會留在房間。<button onClick={connect}>連接</button></div>}
    <div className={'compose'+(problem||tooLong?' fault':'')}>
      {quote&&<div className="draft-quote">
        <Quote size={16}/><div><b>引用 {quote.author}</b><span>{quote.excerpt}</span></div>
        <IconButton label="取消引用" disabled={busy} onClick={()=>updateQuote()}><X size={17}/></IconButton>
      </div>}
      {popup&&<div className={'chooser '+(popup==='emoji'?'emoji':'mentions')}>
        {popup==='emoji'?<>
          <div className="picker-title">表情符號<IconButton label="關閉表情符號" onClick={()=>setPopup(null)}><X size={16}/></IconButton></div>
          <div className="emoji-grid">{emoji.map(v=><button key={v} onClick={()=>insert(v)}>{v}</button>)}</div>
        </>:choices.map((b,i)=><button type="button" className={i===choose?'highlight':''} key={b}
          onPointerMove={()=>setChoose(i)} onMouseDown={e=>e.preventDefault()} onClick={()=>insert('@'+label(b)+' ')}>
          <Avatar id={b} size={32}/><b>@{label(b)}</b><small>{b==='dot'&&space.selected?.subs?'已訂閱':descriptions[b]||'AI 席位'}</small>
        </button>)}
      </div>}
      <textarea id="message-field" ref={input} rows={1} aria-invalid={tooLong} readOnly={busy} value={text}
        aria-label="撰寫訊息" placeholder={dm?'傳給 '+names[id]+'…':'輸入訊息或 @Bot…'}
        onChange={e=>change(e.target.value,e.target.selectionStart,!composing.current)}
        onClick={()=>setPopup(null)}
        onCompositionStart={()=>{composing.current=true;setPopup(null)}}
        onCompositionEnd={e=>{composing.current=false;change(e.currentTarget.value,e.currentTarget.selectionStart,true)}}
        onKeyDown={keys}/>
      <div className="compose-bar">
        <IconButton label="提及 Bot" aria-expanded={popup==='mention'||popup==='auto'} disabled={busy}
          onClick={()=>{setChoose(0);setPopup(popup==='mention'||popup==='auto'?null:'mention')}}><AtSign/></IconButton>
        <IconButton label="表情符號" aria-expanded={popup==='emoji'} disabled={busy}
          onClick={()=>setPopup(popup==='emoji'?null:'emoji')}><Smile/></IconButton>
        {status&&!status.rows.length&&<StatusButton open={status.open}/>}
        <div className="hint">
          {length>=1700?<span className={length>=2000?'danger':'tabular'}>{length} / 2,000</span>:
            <span className="key-hint"><kbd>Enter</kbd> 傳送 <i/> <kbd>Shift + Enter</kbd> 換行</span>}
        </div>
        <button className="send" disabled={tooLong||!online||!space.loaded||!text.trim()||busy} aria-label="傳送" title="傳送"
          onMouseDown={e=>e.preventDefault()} onClick={send}>
          {busy?<LoaderCircle size={18} className="spin"/>:<Send size={18}/>}<span>傳送</span>
        </button>
      </div>
    </div>
    {status&&status.rows.length>0&&<StatusLine key={id} {...status}/>}
  </footer>
}
