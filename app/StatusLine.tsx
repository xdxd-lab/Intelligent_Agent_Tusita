import {useState} from 'react'
import {ChevronDown, Settings2} from 'lucide-react'
import {IconButton} from './Elements'
import {botUsage, defaults, statusGroups, usageValue, type StatusPrefs, type statusRows} from './model'

type Rows=ReturnType<typeof statusRows>
type Item=Rows[number][number]

function nameUsage(id:string){
  const usage=botUsage(id)
  const five=usageValue(usage.fiveHours)
  const week=usageValue(usage.week)
  return {text:'5h '+five.text+' · 週 '+week.text,spoken:'5 小時用量 '+five.spoken+'，本週用量 '+week.spoken}
}
export const usageLabel=(id:string)=>nameUsage(id).spoken

export function BotUsage({id}:{id:string}){
  const usage=nameUsage(id)
  return <span className="bot-usage">
    <span aria-hidden="true">{usage.text}</span>
    <span className="status-sr">{usage.spoken}</span>
  </span>
}

function Reading({item,summary}:{item:Item;summary:boolean}){
  const {key,short,text,label,spoken,meter,reset}=item
  const dot=text==='離線'?'bad':text==='連線中'?'':'ok'
  return <span className={'status-item'+(summary?' summary':'')}>
    <span className="status-sr">{label} {spoken}</span>
    <span className="status-reading" aria-hidden="true">
      {key==='connection'?<i className={'status '+dot}/>:short}
      {meter&&<span className="usage-meter" data-level={meter.level}>
        {meter.used!=null&&<i style={{width:meter.used+'%'}}/>}
      </span>}
      <b>{text}</b>
    </span>
    {reset&&<span className="status-reset">
      <span aria-hidden="true">(重置 {reset.text})</span>
      <span className="status-sr">{label}重置時間 {reset.spoken}</span>
    </span>}
  </span>
}

const compact=(item:Item)=>item.key==='connection'||item.key==='fiveHours'||item.key==='week'
function StatusFields({rows,id}:{rows:Rows;id?:string}){
  const fallback=!rows.some(row=>row.some(compact))
  return <div className="status-fields" id={id}>
    {rows.map(row=><div className="status-row" key={row[0].key}>
      {row.map(item=><Reading key={item.key} item={item} summary={compact(item)||(fallback&&item===rows[0][0])}/>)}
    </div>)}
  </div>
}

export function StatusSettings({prefs,rows,change}:{prefs:StatusPrefs;rows:Rows;change:(value:StatusPrefs)=>void}){
  return <div className="preferences status-options">
    <div className="status-preview">
      <h3>即時預覽</h3>
      {rows.length?<StatusFields rows={rows}/>:<p>狀態列已收起，可從輸入框的設定按鈕重新開啟。</p>}
    </div>
    {statusGroups.map(({title,fields})=><div className="pref-group" role="group" aria-label={title} key={title}>
      <h3>{title}</h3>
      <div className="status-choices">
        {fields.map(({key,label,help})=><label key={key}>
          <input type="checkbox" checked={prefs[key]} onChange={e=>change({...prefs,[key]:e.target.checked})}/>
          <span>{label}<small>{help}</small></span>
        </label>)}
      </div>
    </div>)}
    <div className="pref-foot"><small>設定儲存在此瀏覽器</small>
      <button onClick={()=>change(defaults.status)}>恢復預設</button>
    </div>
  </div>
}

export function StatusButton({open}:{open:()=>void}){
  return <IconButton id="status-settings" label="狀態列設定" className="status-settings" aria-haspopup="dialog" onClick={open}>
    <Settings2 size={18}/>
  </IconButton>
}

export function StatusLine({rows,open}:{rows:Rows;open:()=>void}){
  const [expanded,setExpanded]=useState(false)
  const items=rows.flat()
  const more=items.length>Math.max(1,items.filter(compact).length)||items.some(item=>item.reset)
  return <div className={'dm-status'+(more&&expanded?' expanded':'')} role="group" aria-label="私訊狀態">
    <StatusFields rows={rows} id="dm-fields"/>
    {more&&<IconButton className="status-expand" label={expanded?'收合狀態列':'展開狀態列'}
      aria-controls="dm-fields" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      <ChevronDown size={18}/>
    </IconButton>}
    <StatusButton open={open}/>
  </div>
}
