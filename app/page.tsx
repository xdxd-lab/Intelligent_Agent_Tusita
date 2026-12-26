'use client'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Menu, Search, Keyboard, ChevronDown, FileDown, PanelRightOpen, PanelRightClose, Download,
  Radio, SlidersHorizontal, Plus, Plug, Activity, MessageCircle, UsersRound,
  RefreshCw, WifiOff, Palette, CircleHelp, Settings2
} from 'lucide-react'
import { Avatar, Dialog, IconButton, RoomIcon, type Notice } from './Elements'
import { Composer, type Writer } from './Composer'
import { BotUsage, StatusSettings } from './StatusLine'
import { ConfirmUpdate, UpdateNotice } from './UpdateNotice'
import { Thread, MessageInfo } from './Thread'
import { Panel, Result, TestHint, Network, type Tuning } from './Panel'
import { Sidebar, Shortcuts, Members, Preferences, ExportRoom, NewRoom, Switcher, Connect } from './Navigation'
import { useSpace, usePing } from './useSpace'
import { hasUnsent, nothingUnsent, ownBuild, updateReady, wakeStatus, api, bots, botUsage, defaults, isOnline, loadStatus, saveStatus, statusRows, stored, persist, type Modal, type Msg, type Prefs } from './model'

const titles={
  status:['狀態列設定',Settings2],
  shortcuts:['鍵盤快速鍵',Keyboard],new:['新增聊天室',Plus],switch:['尋找聊天室',Search],mcp:['連接 Dot',Plug],
  preferences:['外觀設定',Palette],export:['匯出對話',FileDown],members:['房間裡的 Bot',UsersRound],
  help:['接力傳訊說明',CircleHelp],network:['連線詳情',Activity],result:['測試詳情',Radio],message:['訊息詳情',MessageCircle],update:['重新整理前請確認',RefreshCw]
} as const

type Layer=Modal|'left'|'right'
function useCompactScreen(){
  const [screen,setScreen]=useState({phone:false,narrow:false})
  useEffect(()=>{
    const sync=()=>{
      const short=innerHeight<=500
      setScreen({phone:innerWidth<=740||short,narrow:innerWidth<=1070||short})
    }
    const vv=window.visualViewport
    function fitKeyboard(){
      if(!vv)return
      const keyOpen=vv.scale===1&&innerHeight-vv.height>90
      document.documentElement.style.setProperty('--ime',keyOpen?Math.round(vv.height)+'px':'100dvh')
    }
    sync()
    fitKeyboard()
    addEventListener('resize',sync)
    vv?.addEventListener('resize',fitKeyboard)
    return ()=>{removeEventListener('resize',sync);vv?.removeEventListener('resize',fitKeyboard)}
  },[])
  return screen
}

export default function Page(){
  const [id,setId]=useState('lobby')
  const [unsent,setUnsent]=useState(nothingUnsent)
  const [dismissed,setDismissed]=useState<unknown>()
  const [stack,setStack]=useState<Layer[]>([])
  const [prefs,setPrefs]=useState<Prefs>(defaults)
  const [slim,setSlim]=useState(false)
  const [hidden,setHidden]=useState(false)
  const [search,setSearch]=useState(false)
  const [notice,setNotice]=useState<Notice|null>(null)
  const [selectedMsg,setSelectedMsg]=useState<Msg|null>(null)
  const [configs,setConfigs]=useState<Record<string,Tuning>>({})
  const [working,setWorking]=useState(false)
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null)
  const writer=useRef<Writer>(()=>{})
  const jump=useRef<()=>void>(()=>{})
  const current=useRef(id)
  const {phone,narrow}=useCompactScreen()
  const notify=useCallback((message:string,warning=false)=>{
    if(timer.current)clearTimeout(timer.current)
    setNotice({message,warning,id:Date.now()})
    timer.current=setTimeout(()=>setNotice(null),warning?4700:2200)
  },[])
  const space=useSpace(id,notify)
  const ping=usePing()
  const {running,transport,selected}=space
  const dm=bots.includes(id)
  const layer=stack.at(-1)
  // Release focus immediately. Keep the closed, inert surface only while its CSS exit runs.
  const [previousLayer,setPreviousLayer]=useState<Layer>()
  const surface=layer??previousLayer
  useLayoutEffect(()=>{
    if(layer){setPreviousLayer(layer);return}
    if(!previousLayer)return
    const animations=document.querySelector<HTMLDialogElement>('.dialog')?.getAnimations()||[]
    if(!animations.length){setPreviousLayer(undefined);return}
    let cancelled=false
    void Promise.allSettled(animations.map(a=>a.finished)).then(()=>{
      if(!cancelled)setPreviousLayer(undefined)
    })
    return ()=>{cancelled=true}
  },[layer,previousLayer])
  const online=isOnline(transport)
  const tuning=configs[id]||{count:3,delay:1000}
  const open=useCallback((which:Layer)=>{
    setNotice(null)
    setStack(old=>old.at(-1)===which?old:[...old,which])
  },[])
  const close=useCallback(()=>setStack(old=>old.slice(0,-1)),[])
  const select=useCallback((room:string)=>{
    current.current=room
    setId(room)
    setSearch(false)
    setStack([])
    setSelectedMsg(null)
  },[])
  const showMessage=useCallback((m:Msg)=>{setSelectedMsg(m);open('message')},[open])
  const quote=useCallback((m:Msg)=>{
    setStack([])
    requestAnimationFrame(()=>{if(current.current===m.room)writer.current(m)})
  },[])
  const endSearch=useCallback(()=>setSearch(false),[])
  useEffect(()=>{
    const {theme,size,density,motion,paper}=document.documentElement.dataset
    document.documentElement.dataset.keys=/Mac|iPhone|iPad|iPod/i.test(navigator.platform)?'apple':'ctrl'
    setPrefs({paper:paper==='stars'||paper==='squares'?paper:'plain',theme:theme==='light'||theme==='dark'?theme:'system',
      size:size==='large'?'large':'normal',density:density==='compact'?'compact':'normal',
      motion:motion==='reduce'?'reduce':'system',status:loadStatus()})
    setSlim(stored('rail')==='slim')
    setHidden(stored('test')==='hidden')
    return ()=>{if(timer.current)clearTimeout(timer.current)}
  },[])
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if(e.isComposing||e.keyCode===229||layer)return
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault()
        open('switch')
      }else if(e.key==='Escape')setSearch(false)
      else if(e.key==='?'&&!e.metaKey&&!e.ctrlKey&&!['INPUT','TEXTAREA'].includes((e.target as HTMLElement)?.tagName)){
        e.preventDefault()
        open('shortcuts')
      }
      else if(e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!['INPUT','TEXTAREA'].includes((e.target as HTMLElement)?.tagName)){
        e.preventDefault()
        setSearch(true)
      }
    }
    addEventListener('keydown',onKey)
    return ()=>removeEventListener('keydown',onKey)
  },[layer,open])
  useEffect(()=>{
    setStack(prev=>prev.filter(item=>!(item==='left'&&!phone)&&!(item==='right'&&!narrow)))
  },[phone,narrow])
  useEffect(()=>{
    const media=matchMedia('(prefers-color-scheme: dark)')
    const apply=()=>{
      const dark=prefs.theme==='dark'||(prefs.theme==='system'&&media.matches)
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content',dark?'#171a23':'#ffffff')
    }
    apply()
    media.addEventListener('change',apply)
    return ()=>media.removeEventListener('change',apply)
  },[prefs.theme])
  function update(value:Prefs){
    setPrefs(value)
    const {status,...appearance}=value
    let success=saveStatus(status)
    for(const [key,v] of Object.entries(appearance)){
      document.documentElement.dataset[key]=v
      if(!persist(key,v))success=false
    }
    if(!success)notify('這次變更只在目前頁面有效。',true)
  }
  function toggleNav(){
    setSlim(v=>!v)
    persist('rail',slim?'full':'slim')
  }
  function togglePanel(){
    if(narrow){open('right');return}
    setHidden(v=>!v)
    persist('test',hidden?'visible':'hidden')
  }
  async function test(){
    if(dm){select('lab');if(narrow)open('right');return}
    if(working||!online)return
    setWorking(true)
    try{
      if(running)await api('stop',{room:id,run:selected?.run})
      else await api('start',{room:id,...tuning})
      if(current.current!==id)return
      setSearch(false)
      if(running)notify('測試已停止')
      setStack([])
      jump.current()
    }catch(e){notify((e as Error).message,true)}
    finally{setWorking(false);space.refresh.current()}
  }
  const drafts=unsent.rooms
  const reload=()=>location.reload()
  const sidebarProps={space,id,select,open,drafts}
  const rows=dm?statusRows(prefs.status,{transport,ms:ping.ms,room:space.loaded?selected:undefined,running,usage:botUsage(id)}):[]
  const panelProps={space,ping,tuning,setTuning:(value:Tuning)=>setConfigs(all=>({...all,[id]:value})),open,onTest:test,working,dismiss:close}
  const modals:Partial<Record<Modal,ReactNode>>={
    new:<NewRoom rooms={space.rooms} select={select}/>,
    switch:<Switcher space={space} select={select} drafts={drafts}/>,
    shortcuts:<Shortcuts/>,
    mcp:<Connect space={space} notify={notify} returnToChat={()=>{
      setStack([])
      requestAnimationFrame(()=>document.getElementById('message-field')?.focus({preventScroll:true}))
    }}/>,
    preferences:<Preferences prefs={prefs} update={update}/>,
    status:<StatusSettings prefs={prefs.status} rows={rows} change={status=>update({...prefs,status})}/>,
    export:<ExportRoom space={space} notify={notify} close={close}/>,
    members:<Members space={space} select={select} open={open}/>,
    help:<TestHint/>,
    network:<Network ping={ping} space={space}/>,
    result:<Result space={space}/>,
    update:<ConfirmUpdate unsent={unsent} space={space} refresh={reload} close={close}/>,
    message:selectedMsg&&<MessageInfo message={space.log.find(m=>m.id===selectedMsg.id)??selectedMsg} refresh={()=>space.refresh.current()} notify={notify} quote={quote}/>
  }
  const participants=space.seats.filter(s=>s.enabled)
  const roster=participants.map(s=>s.name+' '+wakeStatus(s)).join(' · ')
  const panelClosed=hidden||narrow
  const label=selected?.label||(transport==='離線'?'聊天室讀取失敗':'正在讀取聊天室')
  return <div className={'app'+(slim?' slim-nav':'')+(hidden?' hide-panel':'')}>
    <button className="skip" onClick={()=>document.getElementById('message-field')?.focus()}>跳至訊息輸入框</button>
    <aside className="desktop-nav" aria-label="空間導覽"><Sidebar {...sidebarProps} toggle={toggleNav} slim={slim}/></aside>
    <main>
      <header className="channel">
        <IconButton label="聊天室選單" className="open-nav" onClick={()=>open('left')}><Menu/></IconButton>
        <div className="channel-mark">{dm?<Avatar id={id} size={42}/>:<RoomIcon id={id} size={23}/>}</div>
        <div className="channel-info">
          <h1 title={label} className={dm?'dm-title':undefined}>
            <span className="room-title">{label}</span>
            <button className="room-members" onClick={()=>open('members')} aria-label={label+'，查看房間裡的 Bot'}>
              <span>{label}</span><ChevronDown size={16}/>
            </button>
            {dm&&<BotUsage id={id}/>}
          </h1>
          <div className="subtitle">
            {online&&roster&&!running?<span className="seat-subtitle" title={roster}>{roster}</span>:<>
              <i className={'status '+(online?'ok':transport==='離線'?'bad':'')}/>
              {online?dm?'測試 Bot（固定回覆）':running?'接力中 · '+selected?.steps+' / '+selected?.total+' 則':'Milo、Luna 在線':transport==='離線'?'離線 · 正在重連':'正在連線'}
            </>}
          </div>
        </div>
        <div className="actions">
          <button className="participants" aria-label="房間裡的 Bot" title={roster||'房間裡的 Bot'} onClick={()=>open('members')}>
            {(dm?[id]:bots).map(b=><Avatar key={b} id={b} size={31}/>)}
            {participants.map(s=><Avatar key={s.id} id={s.id} avatar={s.avatar} size={31}/>)}
          </button>
          <IconButton label="搜尋訊息" aria-pressed={search} onClick={()=>setSearch(!search)}><Search/></IconButton>
          <IconButton label="匯出對話" disabled={!space.log.length} onClick={()=>open('export')}><Download/></IconButton>
          <IconButton label={narrow?'接力測試':hidden?'展開測試面板':'收合測試面板'} className="panel-toggle"
            onClick={togglePanel} aria-expanded={!panelClosed||layer==='right'}>
            <span className="wide-toggle">{hidden?<PanelRightOpen/>:<PanelRightClose/>}</span><SlidersHorizontal className="narrow-toggle"/>
            {panelClosed&&running&&<i className="unread"/>}
          </IconButton>
        </div>
      </header>
      {transport==='離線'&&space.loaded&&<div role="status" className="offline">
        <WifiOff size={16}/>連線中斷，草稿會留在這個分頁。<button onClick={()=>space.refresh.current()}>重試</button>
      </div>}
      <UpdateNotice show={transport!=='離線'&&!ping.error&&updateReady(ownBuild,ping.build,dismissed)}
        refresh={()=>hasUnsent(unsent)?open('update'):reload()} dismiss={()=>setDismissed(ping.build)}/>
      <Thread key={id} id={id} space={space} notify={notify} details={showMessage} members={()=>open('members')} quote={quote} writer={writer} search={search} endSearch={endSearch} jump={jump}/>
      <Composer id={id} notice={layer?null:notice} space={space} onUnsent={setUnsent} notify={notify} onSent={()=>{setSearch(false);jump.current()}}
        status={dm?{rows,open:()=>open('status')}:undefined}
        connect={()=>open('mcp')} test={togglePanel} result={()=>open('result')} writer={writer}/>
    </main>
    <aside inert={panelClosed} className="desktop-panel" aria-label="測試與連線"><Panel {...panelProps}/></aside>
    {surface==='left'?<Dialog key="left" closing={!layer} title="聊天室選單" close={close} kind="drawer nav-drawer" notice={notice}>
      <Sidebar {...sidebarProps} toggle={close} drawer/>
    </Dialog>:surface==='right'?<Dialog key="right" closing={!layer} title="接力測試" close={close} kind="drawer panel-drawer" notice={notice}>
      <Panel {...panelProps} drawer/>
    </Dialog>:surface&&<Dialog key={surface} closing={!layer} title={surface==='mcp'&&space.seats.length?'連線設定':titles[surface][0]} icon={titles[surface][1]} close={close} kind={'modal-'+surface} notice={notice}>
      {modals[surface]}
    </Dialog>}
  </div>
}
