import {useUploads} from './Attachments'
import {mentionPattern} from './seatNames'
import {TurnBar} from './Dialogue'
import { mentionsDot,namedSeats } from '../lib/mentions'
import {useEffect, useRef, useState, useLayoutEffect, type ComponentProps, type KeyboardEvent, type MutableRefObject} from 'react'
import {AtSign, Smile, Zap, Send, LoaderCircle, Play, X, CircleAlert, Radio, Plug, Quote} from 'lucide-react'
import { api, deliveryError, bots, isOnline, isRun, names, quotedMessage, withQuote, type Msg, type Quoted, type Notifier, type Unsent } from './model'
import type { Space } from './useSpace'
import { Avatar, IconButton, Toast, type Notice } from './Elements'
import { StatusButton, StatusLine } from './StatusLine'
import { Face } from './Art'

const emoji=['👋','👍','🙌','🤝','💛','🎉','🙂','😆','🤔','🤖','👀','🚀','✨','🌙','🪐','💡','⚡','✅','❌','🛠️','📡','🔍','📌','📝']
const builtins=['milo','luna','dot']
const descriptions:Record<string,string>={milo:'傳送與回音',luna:'接收與核對',dot:'需先訂閱通知'}

type Draft={text:string;key:string;quote?:Quoted}
export type Writer=(value:string|Msg)=>void
type Props={
  notice?:Notice|null;id:string;space:Space;onSent:()=>void;notify:Notifier;test:()=>void;result:()=>void;connect:()=>void
  writer:MutableRefObject<Writer>;onUnsent:(unsent:Unsent)=>void
  status?:ComponentProps<typeof StatusLine>
}
export function Composer({id,notice,space,onSent,notify,test,result,connect,writer,onUnsent,status}:Props){
  const [limits,setLimits]=useState<Record<string,number>>({})
  const limit=limits[id]??0
  const [drafts,setDrafts]=useState<Record<string,Draft>>({})
  const [popup,setPopup]=useState<'emoji'|'mention'|'auto'|'quick'|null>(null)
  const [cursor,setCursor]=useState(0)
  const [choose,setChoose]=useState(0)
  const [sending,setSending]=useState<Record<string,boolean>>({})
  const [errors,setErrors]=useState<Record<string,ReturnType<typeof deliveryError>|undefined>>({})
  const input=useRef<HTMLTextAreaElement>(null)
  const emojiTrigger=useRef<HTMLButtonElement>(null)
  const quickTrigger=useRef<HTMLButtonElement>(null)
  const grid=useRef<HTMLDivElement>(null)
  const root=useRef<HTMLDivElement>(null)
  const current=useRef(id)
  const composing=useRef(false)
  const lock=useRef(new Set<string>())
  const dm=bots.includes(id)
  const text=drafts[id]?.text||''
  const busy=sending[id]||false
  const filesEnabled=!!space.seats.length
  const uploads=useUploads(id,filesEnabled,busy,notify,()=>{
    setDrafts(all=>({...all,[id]:{text,key:'',quote:all[id]?.quote}}))
    setErrors(prev=>({...prev,[id]:undefined}))
    setPopup(null)
  })
  const written=Object.keys(drafts).filter(key=>drafts[key].quote||drafts[key].text.trim())
  const unsent=JSON.stringify({rooms:Array.from(new Set([...uploads.rooms,...written])),drafts:written,
    files:uploads.files,uploading:uploads.uploading} satisfies Unsent)
  useEffect(()=>onUnsent(JSON.parse(unsent)),[unsent,onUnsent])
  const online=isOnline(space.transport)
  const quote=drafts[id]?.quote
  const length=withQuote(text,quote).length
  const tooLong=length>2000
  const problem=errors[id]
  const latest=space.log.at(-1)
  const hasResult=!!space.selected?.steps&&!!latest&&isRun(latest)&&!space.running
  const matches=popup==='auto'?text.slice(0,cursor).match(mentionPattern):null
  const enabled=space.seats.filter(s=>s.enabled)
  const targets=new Set(namedSeats(text.trim(),space.seats).filter(s=>s.enabled).map(s=>s.id))
  const firstId=targets.values().next().value
  const first=enabled.find(s=>s.id===firstId)
  const needsSeat=!!limit&&!first&&!space.dialogue?.seat
  const conflict=!!first&&(!!space.dialogue?.seat||space.running)&&!problem?.retry
  const cannotSend=conflict||needsSeat||tooLong||uploads.pending||(!text.trim()&&!uploads.ids.length)||!space.loaded||!online||busy
  const who=[...(space.seats.length?bots:builtins),...enabled.map(s=>s.id)]
  const label=(id:string)=>enabled.find(s=>s.id===id)?.name||names[id]
  const fits=(b:string,part:string)=>label(b).toLowerCase().startsWith(part.toLowerCase())||
    (enabled.some(s=>s.id===b)&&b.startsWith(part.toLowerCase()))
  const choices=who.filter(b=>fits(b,matches?.[1]||''))
  const hasDot=mentionsDot(enabled.reduce((value,seat)=>value.replaceAll('@'+seat.name,' '),text))
  useLayoutEffect(()=>{
    if(popup==='auto'&&!choices.length)setPopup(null)
    if(choose>=choices.length)setChoose(0)
  },[popup,choices.length,choose])
  const mentioning=popup==='auto'||popup==='mention'
  useLayoutEffect(()=>{
    if(popup==='emoji')grid.current?.querySelector('button')?.focus({preventScroll:true})
    else if(popup==='quick')root.current?.querySelector<HTMLButtonElement>('.quick button:enabled')?.focus({preventScroll:true})
    else if(mentioning){
      input.current?.focus({preventScroll:true})
      root.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
    }
  },[popup,mentioning,choose])
  const blocked=!space.seats.length&&hasDot&&!space.selected?.subs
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
      if(event.key==='Escape'&&!event.isComposing&&!composing.current&&event.keyCode!==229){
        setPopup(null)
        const trigger=popup==='emoji'?emojiTrigger:popup==='quick'?quickTrigger:input
        trigger.current?.focus({preventScroll:true})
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
    setErrors(prev=>({...prev,[id]:undefined}))
    const match=t.slice(0,pos).match(mentionPattern)
    if(auto&&match&&who.some(w=>fits(w,match[1])))setPopup('auto')
    else setPopup(null)
  }
  function updateQuote(next?:Quoted){
    if(busy)return
    setDrafts(all=>({...all,[id]:{text,key:'',quote:next}}))
    setPopup(null)
    setErrors(prev=>({...prev,[id]:undefined}))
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
    if(cannotSend||lock.current.has(id))return
    lock.current.add(id)
    setSending(old=>({...old,[id]:true}))
    setErrors(prev=>({...prev,[id]:undefined}))
    setPopup(null)
    const key=drafts[id]?.key||crypto.randomUUID()
    try{
      await api('send',{room:id,text:withQuote(text.trim(),quote),key,...(uploads.ids.length?{attachments:uploads.ids}:{}),...(limit&&first?{dialogueLimit:limit}:{})})
      uploads.clear()
      setLimits(all=>({...all,[id]:0}))
      setDrafts(prev=>({...prev,[id]:{text:'',key:''}}))
      if(current.current===id){
        onSent()
        space.refresh.current()
        if(blocked)notify('已儲存訊息。此房間尚未訂閱 Dot。')
      }
    }catch(error){
      const failure=deliveryError(error)
      setDrafts(prev=>({...prev,[id]:{text,key:failure.retry?key:'',quote}}))
      setErrors(prev=>({...prev,[id]:failure}))
    }finally{
      lock.current.delete(id)
      setSending(prev=>({...prev,[id]:false}))
    }
  }
  function moveEmoji(e:KeyboardEvent<HTMLDivElement>){
    if(e.nativeEvent.isComposing||e.keyCode===229)return
    const items=Array.from(e.currentTarget.querySelectorAll('button'))
    const index=items.indexOf(e.target as HTMLButtonElement)
    const columns=getComputedStyle(e.currentTarget).gridTemplateColumns.split(' ').length
    const steps:Record<string,number>={ArrowUp:-columns,ArrowDown:columns,ArrowLeft:-1,ArrowRight:1}
    if(index<0||!steps[e.key])return
    e.preventDefault()
    items[(index+steps[e.key]+items.length)%items.length].focus()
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
  return <footer className="write-area" ref={root}
    onDragOver={e=>{if(filesEnabled&&e.dataTransfer.types.includes('Files'))e.preventDefault()}}
    onDrop={e=>{
      if(!filesEnabled||!e.dataTransfer.files.length)return
      e.preventDefault()
      uploads.add(Array.from(e.dataTransfer.files))
    }}
    onPaste={e=>{
      if(!filesEnabled)return
      const images=Array.from(e.clipboardData.files).filter(f=>f.type.startsWith('image/'))
      if(images.length){e.preventDefault();uploads.add(images)}
    }}
    onBlur={e=>{
      if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))setPopup(null)
    }}>
    {notice&&<Toast notice={notice}/>}
    {hasResult&&!dm&&<button className="result-link" onClick={result}>
      <Radio size={15}/>{space.selected?.steps===space.selected?.total?'測試完成':'測試已停止'} · {space.selected?.steps} 則
      <b>查看詳情</b>
    </button>}
    <div id="quick-menu" className={'quick'+(popup==='quick'?' open':'')} onClick={()=>setPopup(null)}>
      {!dm&&<button className={'compact-test'+(space.running?' active':'')} onClick={test}>
        {space.running?<Radio size={15}/>:<Play fill="currentColor" size={13}/>}
        {space.running?space.selected?.steps+' / '+space.selected?.total+' 則':space.seats.length?'接力測試':'開始測試'}
      </button>}
      <span className="quick-label">快速測試</span>
      {(dm?[id]:bots).map(b=><button key={b} disabled={busy} className={'quick-mention '+b} title={'插入 '+(dm?'':'@'+names[b]+' ')+'ping'} onClick={()=>insert((dm?'':'@'+names[b]+' ')+'ping')}>
        <Face id={b} size={23}/>{dm?'ping':'@'+names[b]}{!dm&&<span>ping</span>}
      </button>)}
      {dm&&<button disabled={busy} onClick={()=>insert('時間')}>台北時間</button>}
    </div>
    {!!space.seats.length&&<TurnBar space={space} notify={notify} first={first} limit={limit}
      multiple={targets.size>1&&!conflict&&!problem&&!tooLong} connect={connect}
      busy={busy||!!problem?.retry} update={value=>setLimits(all=>({...all,[id]:value}))}/>}
    {conflict&&<div id="turn-conflict" role="alert" className="write-error"><CircleAlert size={15}/>
      {space.running?'請先停止接力測試':'請先停止目前對話'}，再點名席位。</div>}
    {tooLong&&<div role="alert" className="write-error"><CircleAlert size={15}/>上限 2,000，請刪減 {length-2000} 個字元。</div>}
    {problem&&<div role="alert" className="write-error"><CircleAlert size={15}/><span>{problem.message}</span>{problem.retry&&<button disabled={busy||!online} onClick={send}>重試</button>}</div>}
    {blocked&&!problem&&!tooLong&&<div className="dot-warning"><Plug size={15}/>Dot 尚未訂閱，訊息只會留在房間。<button onClick={connect}>連接</button></div>}
    {uploads.tray}
    <div className={'compose'+(problem||tooLong?' fault':'')}>
      {quote&&<div className="draft-quote">
        <Quote size={16}/><div><b>引用 {space.seats.find(s=>s.id===quote.author)?.name||quote.author}</b><span>{quote.excerpt}</span></div>
        <IconButton label="取消引用" disabled={busy} onClick={()=>updateQuote()}><X size={17}/></IconButton>
      </div>}
      {popup&&popup!=='quick'&&<div id="composer-choices" role={mentioning?'listbox':'group'} aria-label={mentioning?'提及對象':'表情符號'}
        className={'chooser '+(popup==='emoji'?'emoji':'mentions')}>
        {popup==='emoji'?<>
          <div className="picker-title">表情符號<IconButton label="關閉表情符號" onClick={()=>{setPopup(null);emojiTrigger.current?.focus()}}><X size={16}/></IconButton></div>
          <div className="emoji-grid" ref={grid} onKeyDown={moveEmoji}>{emoji.map((v,i)=><button key={v} tabIndex={i===0?0:-1} onClick={()=>insert(v)}>{v}</button>)}</div>
        </>:choices.map((b,i)=><button type="button" role="option" id={'mention-'+b} aria-selected={i===choose} tabIndex={-1} className={i===choose?'highlight':''} key={b}
          onPointerMove={()=>setChoose(i)} onMouseDown={e=>e.preventDefault()} onClick={()=>insert('@'+label(b)+' ')}>
          <Avatar id={b} avatar={enabled.find(s=>s.id===b)?.avatar} size={32}/><b>@{label(b)}</b><small>{b==='dot'&&space.selected?.subs?'已訂閱':descriptions[b]||b}</small>
        </button>)}
      </div>}
      <textarea id="message-field" ref={input} rows={1} aria-invalid={tooLong||conflict} aria-describedby={conflict?'turn-conflict':undefined} readOnly={busy} value={text}
        aria-controls={mentioning?'composer-choices':undefined} aria-autocomplete="list"
        aria-activedescendant={mentioning&&choices[choose]?'mention-'+choices[choose]:undefined}
        aria-label="撰寫訊息" placeholder={dm?'傳給 '+names[id]+'…':'輸入訊息或 @Bot…'}
        onChange={e=>change(e.target.value,e.target.selectionStart,!composing.current)}
        onClick={()=>setPopup(null)}
        onCompositionStart={()=>{composing.current=true;setPopup(null)}}
        onCompositionEnd={e=>{composing.current=false;change(e.currentTarget.value,e.currentTarget.selectionStart,true)}}
        onKeyDown={keys}/>
      <div className="compose-bar">
        <IconButton className="quick-toggle" ref={quickTrigger} label="快速測試" aria-expanded={popup==='quick'} aria-controls="quick-menu"
          onClick={()=>setPopup(popup==='quick'?null:'quick')}><Zap/></IconButton>
        {uploads.button}
        <IconButton label="提及 Bot" aria-expanded={popup==='mention'||popup==='auto'} disabled={busy}
          aria-haspopup="listbox" onClick={()=>{setChoose(0);setPopup(mentioning?null:'mention')}}><AtSign/></IconButton>
        <IconButton ref={emojiTrigger} label="表情符號" aria-expanded={popup==='emoji'} disabled={busy}
          onClick={()=>setPopup(popup==='emoji'?null:'emoji')}><Smile/></IconButton>
        {status&&!status.rows.length&&<StatusButton open={status.open}/>}
        <div className="hint">
          {length>=1700?<span className={length>=2000?'danger':'tabular'}>{length} / 2,000</span>:
            <span className="key-hint"><kbd>Enter</kbd> 傳送 <i/> <kbd>Shift + Enter</kbd> 換行</span>}
        </div>
        <button className="send" disabled={cannotSend} aria-label={busy?'傳送中':'傳送'} title={busy?'傳送中':'傳送'}
          onMouseDown={e=>e.preventDefault()} onClick={send}>
          {busy?<LoaderCircle size={18} className="spin"/>:<Send size={18}/>}<span>{busy?'傳送中':'傳送'}</span>
        </button>
      </div>
    </div>
    {busy&&<small className="send-state" role="status">傳送中…</small>}
    {space.transport==='離線'&&<small className="send-state">連線恢復後可使用傳送功能</small>}
    {status&&status.rows.length>0&&<StatusLine key={id} {...status}/>}
  </footer>
}
