import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { Plug, X, Hash, Orbit as OrbitIcon, Radio, Lightbulb, Check, CircleAlert, Focus, type LucideIcon } from 'lucide-react'
import { Face } from './Art'
import { bots } from './model'

export function Avatar({id,size=44,status=false}:{id:string;size?:number;status?:boolean}){
  return <span aria-hidden="true" className={'avatar '+id} style={{width:size,height:size}}>
    {bots.includes(id)?<Face id={id} size={size}/>:id==='you'?'我':<Plug size={size*.48}/>}
    {status && <i className="presence"/>}
  </span>
}

const icons:Record<string,LucideIcon>={lobby:OrbitIcon,lab:Radio,ideas:Lightbulb}
export function RoomIcon({id,size=20}:{id:string;size?:number}){
  const Icon=icons[id]||Hash
  return <Icon aria-hidden="true" size={size}/>
}

export function IconButton({label,children,className='',...props}: ButtonHTMLAttributes<HTMLButtonElement>&{label:string}){
  return <button type="button" className={'icon '+className} title={label} aria-label={label} {...props}>{children}</button>
}

export function Dialog({title,icon:Icon=Focus,close,children,kind='',notice}:{
  title:string;icon?:LucideIcon;close:()=>void;children:ReactNode;kind?:string;notice?:Notice|null
}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog=ref.current!
    const returnTo=document.activeElement
    dialog.showModal()
    const initial=dialog.querySelector<HTMLElement>('[data-initial]')
    initial?.focus({preventScroll:true})
    return ()=>{
      dialog.close()
      if(returnTo instanceof HTMLElement){
        // A setting can move its launcher between the status line and the composer.
        const launcher=returnTo.isConnected?returnTo:document.getElementById(returnTo.id)
        launcher?.focus({preventScroll:true})
      }
    }
  },[])
  return <dialog ref={ref} aria-label={title} className={'dialog '+kind}
    onCancel={e=>{e.preventDefault();close()}} onClick={e=>{
      if(e.target!==ref.current)return
      const rect=ref.current.getBoundingClientRect()
      if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)close()
    }}>
    {!kind.includes('drawer')&&<div className="dialog-head">
      <h2><span className="heading-icon"><Icon size={21}/></span>{title}</h2>
      <IconButton label="關閉" onClick={close}><X/></IconButton>
    </div>}
    <div className="dialog-content">{children}</div>
    {notice&&<Toast notice={notice}/>}
  </dialog>
}

export type Notice={id:number;message:string;warning?:boolean}
export function Toast({notice}:{notice:Notice}){
  return <div className={'toast'+(notice.warning?' error':'')} key={notice.id} role={notice.warning?'alert':'status'}>
    {notice.warning?<CircleAlert size={18}/>:<Check size={18}/>}{notice.message}
  </div>
}

export function Segments<T extends number|string>({label,items,value,change,disabled=false}:{
  label:string;items:{key:T;title:string;icon?:LucideIcon}[];value:T;change:(key:T)=>void;disabled?:boolean
}){
  return <div className="segments" role="group" aria-label={label}>
    {items.map(({key,title,icon:Icon})=>
      <button key={key} type="button" disabled={disabled} aria-pressed={value===key} onClick={()=>change(key)}>
        {Icon&&<Icon size={16}/>}{title}
      </button>)}
  </div>
}
