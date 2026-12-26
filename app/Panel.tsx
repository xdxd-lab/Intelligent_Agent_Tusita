import {useId, useState} from 'react'
import {
  Activity, Clock3, Radio, ChevronRight, X, Play, Square, SlidersHorizontal, Timer,
  RefreshCw, Plug, Repeat2, Wifi, WifiOff, CircleCheck, CirclePause, LoaderCircle,
  Info
} from 'lucide-react'
import { Scene } from './Art'
import { Avatar, IconButton, Segments } from './Elements'
import { canWake, relayTime, asSeconds, bots, pingPoints, sampleStats, isOnline, lastRelay, relayStats, speaker, type Modal, type Msg, type Room } from './model'
import type { Ping, Space } from './useSpace'

export type Tuning={count:number;delay:number}
type Props={
  space:Space;ping:Ping;tuning:Tuning;setTuning:(v:Tuning)=>void;open:(modal:Modal)=>void
  onTest:()=>void;working:boolean;dismiss:()=>void;drawer?:boolean
}
export function RunStatus({room,running,series,open}:{room:Room; running:boolean;series:Msg[];open:()=>void}){
  const done=room.steps===room.total
  const {average}=relayStats(series)
  const Icon=running?Radio:done?CircleCheck:CirclePause
  return <button type="button" className={'run-summary '+(running?'running':done?'done':'stopped')} onClick={open} aria-label="查看測試詳情">
    <span className="summary-top"><Icon size={16}/><b>{running?'接力中':done?'測試完成':'已停止'}</b>
      <span className="tabular">{room.steps} / {room.total} 則</span><ChevronRight size={15}/></span>
    <span className="progress-bars" aria-hidden="true">
      {Array.from({length:room.total},(_,i)=><span key={i} className={i<room.steps?'filled':''}/>)}
    </span>
     {(average!=null||running)&&<span className="summary-time">平均發訊間隔 <b>{average==null?'量測中…':relayTime(average)}</b></span>}
  </button>
}

export function Panel({space,ping,tuning,setTuning,open,onTest,working,dismiss,drawer}:Props){
  const {running,log,selected,transport}=space
  const dm=bots.includes(selected?.id||'')
  const online=isOnline(transport)
  const {count,delay}=tuning
  const series=lastRelay(log,selected)
  const latest=series.at(-1)
  return <div className="panel-body">
    <div className="panel-head">
      <h2><SlidersHorizontal size={19}/>接力測試</h2>
      {drawer&&<IconButton label="關閉測試面板" onClick={dismiss}><X/></IconButton>}
    </div>
    <div className="panel-main">
      <div className="art-frame"><Scene running={running} steps={selected?.steps||0}/></div>
      <div className="test-info">
        <div className="test-title"><h3>接力傳訊</h3>
          <IconButton label="測試說明" onClick={()=>open('help')}><Info size={17}/></IconButton>
        </div>
        <p>{dm?'接力測試需要兩個 Bot，請切換到群組聊天室。':'Milo 傳送接力碼，Luna 核對後回覆。每輪共兩則訊息。'}</p>
      </div>
      {!dm&&running&&selected?<>
        <div className="setting live-status">
          <div className="setting-label"><Repeat2 size={17}/>第 {Math.floor(selected.steps/2)+1} / {selected.total/2} 輪</div>
          <div className="live-turn">
            <Avatar id={selected.steps%2?'luna':'milo'} size={31}/>
            <span>{selected.steps%2?'等待 Luna 核對':'等待 Milo 發送'}</span>
            {latest&&<code>{latest.body.match(/〔(\d+)〕/)?.[1]}</code>}
          </div>
        </div>
        <RunStatus room={selected} running series={series} open={()=>open('result')}/>
      </>:!dm&&<>
        <div className="setting">
          <div className="setting-label"><Repeat2 size={17}/>測試輪數</div>
          <Segments label="測試輪數" value={count} change={n=>setTuning({...tuning,count:n})}
            disabled={working} items={[1,3,5].map(key=>({key,title:key+' 輪'}))}/>
        </div>
        <div className="setting">
          <div className="setting-label"><Timer size={17}/>發訊間隔</div>
          <Segments label="發訊間隔" value={delay} change={n=>setTuning({...tuning,delay:n})}
            disabled={working} items={[500,1000,2000].map(key=>({key,title:asSeconds(key)}))}/>
        </div>
      </>}
      <div className="test-buttons">
        <button className={'primary test-start '+(running?'stop':'')} disabled={working||!space.loaded||!online||!!space.dialogue?.seat&&!dm} onClick={onTest}>
          {working?<LoaderCircle className="spin" size={18}/>:running?<Square size={15} fill="currentColor"/>:<Play size={16} fill="currentColor"/>}
          {working?'處理中…':dm?'前往通訊測試':space.dialogue?.seat?'請先停止 AI 對話':running?'停止測試':'開始測試'}
        </button>
        {transport==='離線'&&<small className="send-state">連線恢復後可使用</small>}
        {!dm&&!running&&online&&<div className="estimate">{count*2} 則訊息<span/>預計約 {asSeconds((count*2-1)*delay)}</div>}
      </div>
      {!!selected?.total&&!dm&&!running&&<RunStatus room={selected} running={false} series={series} open={()=>open('result')}/>}
      <section className="network">
        <div className="network-title"><h3><Activity size={19}/>連線狀態</h3>
          <IconButton label="重新量測網路延遲" disabled={ping.measuring} onClick={ping.measure}>
            <RefreshCw className={ping.measuring?'spin':''} size={16}/>
          </IconButton>
        </div>
        <button className="metric" onClick={()=>open('network')}>
          {online?<Wifi size={17}/>:<WifiOff size={17}/>}連線方式
          <b><i className={'status '+(online?'ok':'')}/>{transport==='WebSocket'?'即時':transport==='HTTP'?'一般':transport}</b>
        </button>
        <button className="metric" onClick={()=>open('network')}>
          <Clock3 size={17}/>網路延遲
          <b>{ping.ms&&online?ping.ms+' ms':ping.measuring?'量測中':'—'}<ChevronRight size={14}/></b>
        </button>
        <button className="metric" onClick={()=>open('mcp')}>
          <Plug size={17}/>{space.seats.length?'自動喚醒':'Dot 訂閱'}<b>{space.seats.length?space.seats.filter(canWake).length+' / 4 席':!space.loaded?'—':selected?.subs?selected.subs+' 個':'未訂閱'}<ChevronRight size={14}/></b>
        </button>
      </section>
    </div>
  </div>
}

export function Result({space}:{space:Space}){
  const {selected,log,running}=space
  const series=lastRelay(log,selected)
  const {duration,average,intervals}=relayStats(series)
  if(!selected)return null
  return <div className="results">
    <p className="dialog-lead">{selected.label} · {running?'接力中':selected.total===selected.steps?'測試完成':'測試已停止'}</p>
    <dl className="stats">
      <div><dt>收發則數</dt><dd>{selected.steps} / {selected.total}</dd></div>
      <div><dt>總耗時</dt><dd>{average==null?'—':relayTime(duration)}</dd></div>
      <div><dt>平均間隔</dt><dd>{average==null?'—':relayTime(average)}</dd></div>
    </dl>
    {series.length?<><div className="stage-list">
      {series.map((m,i)=><div key={m.id} className="stage">
        <Avatar id={m.author} avatar={m.seatAvatar} size={30}/>
        <span><b>{speaker(m)}</b> · 第 {Math.floor(i/2)+1} 輪</span>
        <code>{m.body.match(/〔(\d+)〕/)?.[1]}</code>
        <small>{i===0?'起點':'+'+relayTime(intervals[i-1])}</small>
      </div>)}
    </div>
    <p className="fine-print">時間包含你設定的等待間隔。</p></>:
    <p className="fine-print">{running?'等待第一則訊息…':'目前載入的紀錄不足以顯示這次測試。請先載入更早訊息。'}</p>}
  </div>
}
const preciseTime=(ts:number)=>new Date(ts).toLocaleTimeString('zh-TW',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'})

function PingPlot({ping}:{ping:Ping}){
  const k=useId().replace(/[^a-zA-Z0-9_-]/g,'')
  const [selection,setSelection]=useState<number|null>(null)
  const samples=ping.samples
  const series=samples.map(x=>x.ms)
  const stats=sampleStats(series)
  const last=series.length-1
  const chosen=samples.findIndex(s=>s.at===selection)
  const index=chosen<0?last:chosen
  const sample=samples[index]
  const plot=pingPoints(series)
  const active=plot[index]
  const path=plot.map(({x,y},i)=>(i?'L':'M')+x+' '+y).join(' ')
  function pointAt(e:React.PointerEvent<HTMLDivElement>){
    const bounds=e.currentTarget.getBoundingClientRect()
    const unit=(e.clientX-bounds.left)/bounds.width
    const i=Math.max(0,Math.min(last,Math.round((unit*360-10)*last/340)))
    setSelection(i<last?samples[i].at:null)
  }
  if(!stats||!sample)return <div role="status" className="plot-empty">
    {ping.measuring?<LoaderCircle className="spin" size={23}/>:<WifiOff size={23}/>}
    {ping.measuring?'正在量測網路延遲…':'尚無成功的量測紀錄'}
  </div>
  return <>
    <div className="ping-plot">
      <div><span>{chosen<0?(ping.error?'上次成功量測':'最新網路延遲'):preciseTime(sample.at)}</span>
        <strong>{sample.ms} <em>ms</em></strong>
      </div>
      <div className="ping-graph" role="slider" aria-label="網路延遲紀錄"
        aria-valuemin={1} aria-valuemax={series.length} aria-valuenow={index+1}
        aria-valuetext={preciseTime(sample.at)+'，'+sample.ms+' 毫秒'} tabIndex={0}
        onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);pointAt(e)}}
        onPointerMove={e=>{if(e.pointerType==='mouse'||e.buttons)pointAt(e)}}
        onPointerLeave={e=>{if(e.pointerType==='mouse')setSelection(null)}}
        onKeyDown={e=>{
          let pos=index
          switch(e.key){
            case 'Home':pos=0;break
            case 'End':pos=last;break
            case 'ArrowLeft':case 'ArrowDown':pos--;break
            case 'ArrowRight':case 'ArrowUp':pos++;break
            default:return
          }
          e.preventDefault()
          setSelection(pos>=last?null:samples[Math.max(pos,0)].at)
        }}>
        <svg viewBox="0 0 360 116" aria-hidden="true">
          <defs><linearGradient id={k+'fill'} x1="0" y1="0" x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".22"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
          {[14,59,104].map(y=><path key={y} d={'M10 '+y+' h340'} stroke="currentColor" opacity=".27" strokeDasharray="3 5"/>)}
          {plot.length>1&&<><path fill={'url(#'+k+'fill)'} d={path+'L350 104 H10Z'}/><path d={path} stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinejoin="round"/></>}
          <line x1={active.x} x2={active.x} y1={14} y2={104} stroke="currentColor" strokeDasharray="3 3" opacity=".56"/>
          {plot.map(({x,y},i)=><circle key={i} cx={x} cy={y} r="3" fill="currentColor"/>)}
          <circle cx={active.x} cy={active.y} r="10" fill="currentColor" opacity=".18"/>
          <circle cx={active.x} cy={active.y} r="5" fill="currentColor" stroke="var(--tint)" strokeWidth="2"/>
        </svg>
      </div>
      <div><small>最近 {samples.length} 次成功量測</small>
        {chosen>=0?<button className="newest" onClick={()=>setSelection(null)}>回到最新</button>:
          <small>{preciseTime(sample.at)}</small>}
      </div>
    </div>
    <dl className="stats ping-stats">
      <div><dt>最短</dt><dd>{stats.min} ms</dd></div>
      <div><dt>平均</dt><dd>{stats.mean} ms</dd></div>
      <div><dt>最長</dt><dd>{stats.max} ms</dd></div>
    </dl>
  </>
}

export function Network({ping,space}:{ping:Ping;space:Space}){
  return <>
    <p className="dialog-lead">{space.transport==='離線'?'聊天室暫時離線，連線恢復時會自動重試。':space.transport==='HTTP'?'目前使用一般連線，系統會自動嘗試恢復即時更新。':space.transport==='WebSocket'?'訊息即時更新中。':'正在建立連線…'}</p>
    <PingPlot ping={ping}/>
    {ping.error&&<p role="status" className="fine-print danger">最近一次量測沒有回應。</p>}
    <p className="fine-print">分頁在前景時每 30 秒量測一次網路延遲，不含 Bot 回覆。圖表保留最近 20 筆，點選資料點可查看數值。</p>
    <button className="primary" onClick={ping.measure} disabled={ping.measuring}><RefreshCw size={17} className={ping.measuring?'spin':''}/>{ping.measuring?'量測中…':'重新量測'}</button>
  </>
}

export function TestHint(){
  return <>
    <p className="dialog-lead">測試同一個房間能否依序傳送、接收及保存訊息。兩個 Bot 都按固定規則行動，不會呼叫語言模型。</p>
    <div className="step-list">
      <div><Avatar id="milo"/><div><h3>Milo 發出接力碼</h3><p>第一輪產生四位數字，之後每輪讀取 Luna 的回覆並加一。</p></div></div>
      <div><Avatar id="luna"/><div><h3>Luna 讀回接力碼</h3><p>從上一則訊息取出數字，傳回相同的接力碼。</p></div></div>
      <div><span className="tool-tile"><Activity/></span><div><h3>檢視每次發訊間隔</h3><p>按下進度列，查看接力碼、收發則數和每一步的耗時。</p></div></div>
    </div>
    <p className="fine-print">隨時可以停止。已傳送的訊息會保留在房間中。</p>
  </>
}
