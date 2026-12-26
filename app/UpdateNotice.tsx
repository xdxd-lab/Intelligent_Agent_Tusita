import {RefreshCw,X} from 'lucide-react'
import {IconButton} from './Elements'
import {hasUnsent,type Unsent} from './model'
import type {Space} from './useSpace'

export function UpdateNotice({show,refresh,dismiss}:{show:boolean;refresh:()=>void;dismiss:()=>void}){
  // The empty status stays mounted, so a screen reader announces the text once when it appears.
  return <div className={show?'offline update':undefined}>
    {show&&<RefreshCw size={16}/>}
    <span role="status">{show&&'有新版本，請重新整理'}</span>
    {show&&<>
      <button onClick={refresh}>重新整理</button>
      <IconButton label="關閉更新提示" onClick={dismiss}><X size={17}/></IconButton>
    </>}
  </div>
}

export function ConfirmUpdate({unsent,space,refresh,close}:{unsent:Unsent;space:Space;refresh:()=>void;close:()=>void}){
  const {drafts,files,uploading}=unsent
  return <>
    <p className="dialog-lead">{hasUnsent(unsent)?'重新整理會清除這個分頁尚未送出的內容：':'目前沒有尚未送出的內容。'}</p>
    <ul className="update-loss">
      {!!drafts.length&&<li>草稿或引用（{drafts.map(id=>space.rooms.find(r=>r.id===id)?.label??id).join('、')}）</li>}
      {!!files&&<li>待傳送附件 {files} 個</li>}
      {!!uploading&&<li>上傳中的檔案 {uploading} 個</li>}
    </ul>
    <div className="update-actions">
      <button type="button" className="secondary" data-initial onClick={close}>先不要</button>
      <button type="button" className="primary" onClick={refresh}>{hasUnsent(unsent)?'清除並重新整理':'重新整理'}</button>
    </div>
  </>
}
