import {imagePreview} from './imagePreview'
import {useEffect,useRef,useState} from 'react'
import {Download,Trash2,FileText,ImageIcon,Paperclip,RotateCw,X} from 'lucide-react'
import type {FileInfo} from '../worker/attachments'
import type {Notifier} from './model'
import {Dialog,IconButton} from './Elements'

const url=(id:string)=>'/api/attachments/'+id
const size=(n:number)=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KiB':(n/1048576).toFixed(1)+' MiB'

type Management={message:number;refresh:()=>void}
export function Attachments({files,manage}:{files:FileInfo[];manage?:Management}){
  const [view,setPreview]=useState<FileInfo>()
  const preview=files.find(f=>!f.deleted&&f.id===view?.id)
  const [confirm,setConfirm]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function remove(file:FileInfo){
    if(!manage||busy)return
    setBusy(true)
    setError('')
    try{
      const response=await fetch(url(file.id)+'?message='+manage.message,{method:'DELETE',redirect:'error'})
      if(response.status!==204)throw Error()
      manage.refresh()
      setConfirm('')
    }catch{setError('未確認附件是否刪除，請重新整理或再試一次。')}
    finally{setBusy(false)}
  }
  return <div className="file-list">
    {files.map(f=>f.deleted?<div key={f.id} className="file-deleted" role="status">附件已刪除</div>:<div key={f.id} className="file-card">
      {f.mime.startsWith('image/')&&<button className="file-thumb" aria-label={'放大 '+f.name} onClick={()=>setPreview(f)}>
        <img src={url(f.id)} alt={f.name} loading="lazy"/>
      </button>}
      <a href={url(f.id)} download={f.name} aria-label={'下載 '+f.name+'，'+size(f.size)}>
        <FileText size={18}/><span>{f.name}<small>{size(f.size)}</small></span><Download size={17}/>
      </a>
      {manage&&<div className="file-delete">
        {confirm===f.id?<>
          <p>刪除後無法復原，訊息會保留。</p>
          {error&&<p role="alert">{error}</p>}
          <button disabled={busy} onClick={()=>setConfirm('')}>取消</button>
          <button disabled={busy} onClick={()=>void remove(f)}>{busy?'刪除中…':'確認刪除'}</button>
        </>:<button disabled={busy} aria-label={'刪除附件 '+f.name} onClick={()=>{setConfirm(f.id);setError('')}}><Trash2 size={15}/>刪除附件</button>}
      </div>}
    </div>)}
    {preview&&<div onKeyDown={e=>e.stopPropagation()}>
      <Dialog kind="file-view" title="圖片預覽" icon={ImageIcon} closing={false} close={()=>setPreview(undefined)}>
        <img src={url(preview.id)} alt={preview.name}/>
        <a href={url(preview.id)} download={preview.name}><Download size={17}/>{preview.name} · {size(preview.size)}</a>
      </Dialog>
    </div>}
  </div>
}

type Pending={key:string;file:File;progress:number;preview?:boolean;error?:string;saved?:FileInfo}
type Queues=Record<string,Pending[]>

export function useUploads(room:string,enabled:boolean,busy:boolean,notify:Notifier,changed:()=>void){
  const [queues,setQueues]=useState<Queues>({})
  const all=useRef<Queues>({})
  const transfers=useRef(new Map<string,XMLHttpRequest>())
  const picker=useRef<HTMLInputElement>(null)
  const list=queues[room]??[]
  useEffect(()=>{
    const active=transfers.current
    return ()=>{for(const xhr of active.values()){xhr.onloadend=null;xhr.abort()}active.clear()}
  },[])
  function update(next:Pending[]){
    all.current={...all.current,[room]:next}
    setQueues(all.current)
  }
  async function upload(item:Pending,originalOnly=false){
    const {file,key}=item
    const patch=(change:Partial<Pending>)=>update(all.current[room].map(f=>f.key===key?{...f,...change}:f))
    if(!file.size||file.size>4194304){
      patch({error:'每個檔案須介於 1 byte 到 4 MiB'})
      return
    }
    patch({error:undefined,progress:0})
    const xhr=new XMLHttpRequest()
    transfers.current.set(key,xhr)
    const preview=originalOnly?undefined:await imagePreview(file).catch(()=>undefined)
    if(transfers.current.get(key)!==xhr)return
    patch({preview:!!preview})
    const body=preview?new Blob([file,preview]):file
    xhr.open('POST','/api/attachments?name='+encodeURIComponent(file.name)+(preview?'&preview='+preview.size:''))
    xhr.responseType='json'
    xhr.timeout=60000
    xhr.upload.onprogress=e=>patch({progress:Math.min(99,Math.round(e.loaded/body.size*100))})
    xhr.onloadend=()=>{
      transfers.current.delete(key)
      // Some browsers encode progressive JPEG. A rejected preview saved neither part.
      if(preview&&xhr.status===415){void upload(item,true);return}
      if(xhr.status===201&&xhr.response?.id)patch({saved:xhr.response,progress:100})
      else patch({error:xhr.response?.error||'上傳中斷，請重試'})
    }
    xhr.send(body)
  }

  function add(files:File[]){
    if(!enabled||busy||!files.length)return
    const existing=all.current[room]??[]
    if(existing.length+files.length>4){notify('每則最多 4 個附件，請減少檔案後再試。',true);return}
    const entries=files.map(file=>({key:crypto.randomUUID(),file,progress:0}))
    changed()
    update([...existing,...entries])
    entries.forEach(item=>void upload(item))
  }
  function remove(item:Pending){
    const active=transfers.current.get(item.key)
    if(active){
      active.onloadend=null
      active.abort()
      transfers.current.delete(item.key)
    }
    update(all.current[room].filter(f=>f.key!==item.key))
    changed()
    if(item.saved)void fetch(url(item.saved.id),{method:'DELETE'}).catch(()=>{})
  }
  const tray=!!list.length&&<div className="file-tray" aria-label="待傳送附件" role="group">
    {list.map(item=><div className={'file-chip'+(item.error?' failed':'')} key={item.key}>
      <FileText size={17}/>
      <div><b title={item.file.name}>{item.file.name}</b>
        {item.error?<small role="alert">{item.error}</small>:item.saved
          ?<><small>{size(item.file.size)} · 已上傳{item.preview?' · AI 用縮小版':''}</small>
            {item.file.size>524288&&!item.preview&&<small role="status">AI 讀不到這個檔案，仍可下載</small>}</>
          :<small role="status">上傳中 {item.progress}%</small>}
      </div>
      {item.error&&<IconButton label={'重試上傳 '+item.file.name} disabled={busy} onClick={()=>upload(item)}><RotateCw size={16}/></IconButton>}
      <IconButton label={'移除 '+item.file.name} disabled={busy} onClick={()=>remove(item)}><X size={17}/></IconButton>
    </div>)}
  </div>
  const button=enabled&&<>
    <input type="file" hidden ref={picker} multiple accept=".png,.jpg,.jpeg,.webp,.pdf,.txt,.md,.csv,.json"
      onChange={e=>{add(Array.from(e.target.files??[]));e.target.value=''}}/>
    <IconButton label="加入附件" disabled={busy||list.length>=4} onClick={()=>picker.current?.click()}><Paperclip/></IconButton>
  </>
  const queued=Object.values(queues).flat()
  const uploading=queued.filter(item=>!item.saved&&!item.error).length
  return {tray,button,add,uploading,files:queued.length-uploading,ids:list.flatMap(item=>item.saved?[item.saved.id]:[]),
    pending:list.some(item=>!item.saved),clear:()=>update([]),
    rooms:Object.keys(queues).filter(id=>queues[id].length)}
}
