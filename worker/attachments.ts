import {validatePreview} from './imagePreview.ts'
import {Buffer} from 'node:buffer'
import {clean,cursor,InputError,readBytes} from './input.ts'

const maxFile=4*1024*1024
export const mcpLimit=512*1024
// 384 KiB encodes to a 512 KiB D1 string. BLOB bindings would expand to JSON number arrays.
const chunk=384*1024
export type FileInfo={id:string;name:string;mime:string;size:number;deleted?:true}
type Access={owner:string;guard:{sql:string;args:(string|number)[]}}

function sniff(name:string,bytes:Uint8Array){
  const header=Buffer.from(bytes.subarray(0,12))
  if(/\.png$/i.test(name)&&header.toString('hex',0,8)==='89504e470d0a1a0a')return 'image/png'
  if(/\.jpe?g$/i.test(name)&&header.toString('hex',0,3)==='ffd8ff')return 'image/jpeg'
  if(/\.webp$/i.test(name)&&header.toString('latin1',0,4)==='RIFF'&&header.toString('latin1',8)==='WEBP')return 'image/webp'
  if(/\.pdf$/i.test(name)&&header.toString('latin1',0,5)==='%PDF-')return 'application/pdf'
  if(/\.(txt|md|csv|json)$/i.test(name)&&!bytes.includes(0)){
    let text:string
    try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}
    catch{throw new InputError('請使用 UTF-8 文字檔',415)}
    if(!/<(?:!doctype\s+html|html|head|body|svg|script|iframe)\b/i.test(text)&&!text.startsWith('%PDF-'))return 'text/plain'
  }
  throw new InputError('檔案內容與格式不符，請用 PNG、JPEG、WebP、PDF 或 UTF-8 的 txt、md、csv、json',415)
}

export async function saveFile(db:D1Database,{owner,guard}:Access,filename:unknown,bytes:Uint8Array,preview?:Uint8Array){
  if(!bytes.length||bytes.length>maxFile)throw new InputError('單檔須介於 1 byte 到 4 MiB',413)
  if(typeof filename!=='string'||!filename.trim()||filename.length>120||/[\p{C}\\/]/u.test(filename))
    throw new InputError('請使用不超過 120 字的檔名')
  const name=filename.trim(),mime=sniff(name,bytes),id=crypto.randomUUID(),size=bytes.length
  if(preview&&(size<=mcpLimit||!preview.length||preview.length>mcpLimit))throw new InputError('僅大圖可附 1 byte 至 512 KiB 的縮小版',413)
  const dimensions=preview?validatePreview(mime,bytes,preview):null
  const total=size+(preview?.length??0)
  // Private reads use the grant family. The unpublished quota spans all grants of the seat.
  const uploader=owner.split(':')[0]
  const pending=`(SELECT count(*)<16 AND coalesce(sum(size+preview_size),0)+?<=33554432 FROM attachments
    WHERE message IS NULL AND (owner=? OR owner GLOB ?))`
  const quotaArgs=[total,uploader,uploader+':*']
  const statements=[db.prepare(`INSERT INTO attachments(id,owner,name,mime,size,created,preview_size,dimensions)
    SELECT ?,?,?,?,?,?,?,? WHERE (${guard.sql}) AND (SELECT coalesce(sum(size+preview_size),0) FROM attachments WHERE deleted IS NULL)+?<=134217728 AND ${pending}`)
    .bind(id,owner,name,mime,size,Date.now(),preview?.length??0,dimensions,...guard.args,total,...quotaArgs)]
  for(let start=0;start<size;start+=chunk){
    const data=Buffer.from(bytes.subarray(start,start+chunk)).toString('base64')
    statements.push(db.prepare('INSERT INTO attachment_chunks(file,part,data) SELECT id,?,? FROM attachments WHERE id=?')
      .bind(start/chunk,data,id))
  }
  // Part -1 shares the attachment's publication and deletion lifecycle.
  if(preview)statements.push(db.prepare('INSERT INTO attachment_chunks(file,part,data) SELECT id,-1,? FROM attachments WHERE id=?')
    .bind(Buffer.from(preview).toString('base64'),id))
  const [saved]=await db.batch(statements)
  if(!saved.meta.changes){
    if(!await db.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.args).first())throw new InputError('授權已失效',401)
    if(await db.prepare('SELECT 1 WHERE (SELECT coalesce(sum(size+preview_size),0) FROM attachments WHERE deleted IS NULL)+?>134217728').bind(total).first())
      throw new InputError('全站附件容量不足，總上限為 128 MiB',413)
    throw new InputError('每人未發布附件上限為 16 個、合計 32 MiB，請先移除或發布附件',413)
  }
  return {id,name,mime,size}
}

export async function readFile(db:D1Database,{owner,guard}:Access,id:string,limit=maxFile){
  const file=await db.prepare(`SELECT id,name,mime,size,preview_size,dimensions FROM attachments WHERE id=? AND deleted IS NULL AND (message IS NOT NULL OR owner=?)
    AND (${guard.sql})`).bind(id,owner,...guard.args).first<FileInfo&{preview_size:number;dimensions:string|null}>()
  if(!file)throw new InputError('找不到附件',404)
  const reduced=file.size>limit
  if(reduced&&(!file.preview_size||file.preview_size>limit))throw new InputError('原檔超過 512 KiB，沒有可讀的縮小版，請登入網頁下載',413)
  const parts=await db.prepare(`SELECT data FROM attachment_chunks WHERE file=? AND ${reduced?'part=-1':'part>=0'} AND (${guard.sql}) ORDER BY part`)
    .bind(id,...guard.args).all<{data:string}>()
  const bytes=Buffer.concat(parts.results.map(p=>Buffer.from(p.data,'base64')))
  if(bytes.length!==(reduced?file.preview_size:file.size))throw new InputError('附件無法讀取',404)
  const {id:fileId,name,mime,size,dimensions}=file
  return {file:{id:fileId,name,mime,size},bytes,reduced,dimensions}
}

export const adminAccess=(session:string)=>({owner:'you',guard:{
  sql:'EXISTS(SELECT 1 FROM admin_sessions WHERE hash=? AND expires>?)',args:[session,Date.now()]
}})

export async function attachmentApi(db:D1Database,request:Request,session:string,id?:string){
  if(!id){
    const params=new URL(request.url).searchParams
    const length=params.has('preview')?cursor(params.get('preview'),1):0
    if(length>mcpLimit)throw new InputError('縮小版超過 512 KiB',413)
    const bytes=await readBytes(request,maxFile+length)
    if(length&&length>=bytes.length)throw new InputError('缺少原始檔')
    const file=await saveFile(db,adminAccess(session),params.get('name'),bytes.subarray(0,bytes.length-length),
      length?bytes.subarray(-length):undefined)
    return Response.json(file,{status:201,headers:{'Cache-Control':'no-store'}})
  }
  if(request.method==='DELETE'){
    const {owner,guard}=adminAccess(session)
    // A late discard of a draft must never delete a file published in the meantime.
    const message=new URL(request.url).searchParams.get('message')
    if(message!==null){
      const mid=cursor(message,1)
      const [marked]=await db.batch([
        db.prepare(`UPDATE attachments SET deleted=(SELECT coalesce(max(deleted),0)+1 FROM attachments WHERE deleted IS NOT NULL),
          name='',mime='',dimensions=NULL,preview_size=0 WHERE id=? AND message=? AND deleted IS NULL AND ${guard.sql}`)
          .bind(id,mid,...guard.args),
        db.prepare(`DELETE FROM attachment_chunks WHERE file=? AND EXISTS(
          SELECT 1 FROM attachments WHERE id=? AND message=? AND deleted IS NOT NULL)`).bind(id,id,mid)
      ])
      if(!marked.meta.changes&&!await db.prepare(`SELECT 1 FROM attachments WHERE id=? AND message=? AND deleted IS NOT NULL AND ${guard.sql}`)
        .bind(id,mid,...guard.args).first())throw new InputError('找不到附件',404)
      return new Response(null,{status:204})
    }
    await db.prepare(`DELETE FROM attachments WHERE id=? AND owner=? AND message IS NULL AND ${guard.sql}`)
      .bind(id,owner,...guard.args).run()
    return new Response(null,{status:204})
  }
  const {file,bytes}=await readFile(db,adminAccess(session),id)
  const disposition=file.mime.startsWith('image/')?'inline':'attachment'
  const encoded=encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
  return new Response(new Uint8Array(bytes),{headers:{
    'Content-Type':file.mime,'Content-Disposition':disposition+"; filename*=UTF-8''"+encoded,
    'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin'
  }})
}

export function messageBody(text:unknown,ids:string[]){
  if(ids.length&&(text===undefined||typeof text==='string'&&text.length<=2000&&!text.trim()))return ''
  return clean(text)
}

export function fileIds(value:unknown):string[]{
  if(value===undefined)return []
  if(!Array.isArray(value)||value.length>4||new Set(value).size!==value.length||
    value.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)))throw new InputError('每則最多四個附件，編號須有效且不可重複')
  return value
}

// Read the deletion cursor before loading messages so a concurrent delete is
// always visible in either the metadata or the next poll. Bound catch-up pages.
export async function fileChanges(db:D1Database,since?:number){
  if(since===undefined){
    const latest=await db.prepare('SELECT coalesce(max(deleted),0) AS n FROM attachments WHERE deleted IS NOT NULL').first<{n:number}>()
    return {fileCursor:latest!.n}
  }
  const {results}=await db.prepare('SELECT id,deleted FROM attachments WHERE deleted>? ORDER BY deleted LIMIT 100')
    .bind(since).all<{id:string;deleted:number}>()
  return {fileCursor:results.at(-1)?.deleted??since,deletedFiles:results.map(row=>row.id)}
}

export async function metadataFor(db:D1Database,ids:number[]){
  const files=new Map<number,FileInfo[]>()
  if(!ids.length)return files
  const rows=await db.prepare(`SELECT message,id,name,mime,size,deleted FROM attachments WHERE message IN
    (SELECT value FROM json_each(?)) ORDER BY message,position`).bind(JSON.stringify(ids)).all<Omit<FileInfo,'deleted'>&{message:number;deleted:number|null}>()
  for(const {message,deleted,...file} of rows.results){
    const list=files.get(message)??[]
    list.push(deleted?{id:file.id,name:'附件已刪除',mime:'',size:0,deleted:true}:file)
    files.set(message,list)
  }
  return files
}

export async function matchFiles(db:D1Database,message:number,ids:string[]){
  const actual=(await metadataFor(db,[message])).get(message)??[]
  if(actual.length!==ids.length||actual.some((f,i)=>f.id!==ids[i]))throw new InputError('識別碼已用於其他附件清單',409)
}

// A claim can only be acquired if every requested file is still unbound. The
// claim, ordered bindings and message share a single D1 batch.
export const claimed='EXISTS(SELECT 1 FROM turn_receipts WHERE event=? AND claim=?)'
export function binding(db:D1Database,event:string,claim:string,owner:string,ids:string[]){
  if(!ids.length)return {sql:'1',args:[],updates:[]}
  const list=JSON.stringify(ids)
  return {
    sql:`(SELECT count(*) FROM attachments WHERE owner=? AND message IS NULL AND id IN (SELECT value FROM json_each(?)))=?`,
    args:[owner,list,ids.length],
    updates:[db.prepare(`UPDATE attachments SET message=(SELECT id FROM messages WHERE event=?),
      position=(SELECT key FROM json_each(?) WHERE value=attachments.id)
      WHERE id IN (SELECT value FROM json_each(?)) AND ${claimed}`).bind(event,list,list,event,claim)]
  }
}

export async function publish(db:D1Database,room:string,author:string,body:string,event:string,ids:string[],access:Access){
  const claim=crypto.randomUUID(),files=binding(db,event,claim,access.owner,ids)
  const [saved]=await db.batch([
    db.prepare(`INSERT INTO turn_receipts(event,claim) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM messages WHERE event=?)
      AND (${access.guard.sql}) AND ${files.sql} ON CONFLICT DO NOTHING`)
      .bind(event,claim,event,...access.guard.args,...files.args),
    db.prepare(`INSERT INTO messages(room,author,body,sent,event) SELECT ?,?,?,?,? WHERE ${claimed}`)
      .bind(room,author,body,Date.now(),event,event,claim),
    ...files.updates,
    // Only dialogue receipts need to retain run/last/total. A plain message's event is its receipt.
    db.prepare('DELETE FROM turn_receipts WHERE event=? AND claim=?').bind(event,claim)
  ])
  if(saved.meta.changes)return db.prepare('SELECT * FROM messages WHERE event=?').bind(event).first<import('./core.ts').Msg>()
  return null
}
