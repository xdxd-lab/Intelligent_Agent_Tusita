import {Buffer} from 'node:buffer'
import {InputError,readBytes} from './input.ts'

const maxFile=4*1024*1024
export const mcpLimit=512*1024
// 384 KiB encodes to a 512 KiB D1 string. BLOB bindings would expand to JSON number arrays.
const chunk=384*1024
export type FileInfo={id:string;name:string;mime:string;size:number}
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

export async function saveFile(db:D1Database,{owner,guard}:Access,filename:unknown,bytes:Uint8Array){
  if(!bytes.length||bytes.length>maxFile)throw new InputError('單檔須介於 1 byte 到 4 MiB',413)
  if(typeof filename!=='string'||!filename.trim()||filename.length>120||/[\p{C}\\/]/u.test(filename))
    throw new InputError('請使用不超過 120 字的檔名')
  const name=filename.trim(),mime=sniff(name,bytes),id=crypto.randomUUID(),size=bytes.length
  const statements=[db.prepare(`INSERT INTO attachments(id,owner,name,mime,size,created)
    SELECT ?,?,?,?,?,? WHERE (${guard.sql}) AND (SELECT coalesce(sum(size),0) FROM attachments)+?<=134217728`)
    .bind(id,owner,name,mime,size,Date.now(),...guard.args,size)]
  for(let start=0;start<size;start+=chunk){
    const data=Buffer.from(bytes.subarray(start,start+chunk)).toString('base64')
    statements.push(db.prepare('INSERT INTO attachment_chunks(file,part,data) SELECT id,?,? FROM attachments WHERE id=?')
      .bind(start/chunk,data,id))
  }
  const [saved]=await db.batch(statements)
  if(!saved.meta.changes){
    if(!await db.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.args).first())throw new InputError('授權已失效',401)
    throw new InputError('全站附件已達 128 MiB 上限',413)
  }
  return {id,name,mime,size}
}

export async function readFile(db:D1Database,{owner,guard}:Access,id:string,limit=maxFile){
  const file=await db.prepare(`SELECT id,name,mime,size FROM attachments WHERE id=? AND (message IS NOT NULL OR owner=?)
    AND (${guard.sql})`).bind(id,owner,...guard.args).first<FileInfo>()
  if(!file)throw new InputError('找不到附件',404)
  if(file.size>limit)throw new InputError('超過 512 KiB，請登入網頁下載',413)
  const parts=await db.prepare(`SELECT data FROM attachment_chunks WHERE file=? AND (${guard.sql}) ORDER BY part`)
    .bind(id,...guard.args).all<{data:string}>()
  const bytes=Buffer.concat(parts.results.map(p=>Buffer.from(p.data,'base64')))
  if(bytes.length!==file.size)throw new InputError('附件無法讀取',404)
  return {file,bytes}
}

export async function attachmentApi(db:D1Database,request:Request,session:string,id?:string){
  const access=()=>({owner:'you',guard:{sql:'EXISTS(SELECT 1 FROM admin_sessions WHERE hash=? AND expires>?)',args:[session,Date.now()]}})
  if(!id){
    const bytes=await readBytes(request,maxFile)
    const file=await saveFile(db,access(),new URL(request.url).searchParams.get('name'),bytes)
    return Response.json(file,{status:201,headers:{'Cache-Control':'no-store'}})
  }
  const {file,bytes}=await readFile(db,access(),id)
  const disposition=file.mime.startsWith('image/')?'inline':'attachment'
  const encoded=encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
  return new Response(new Uint8Array(bytes),{headers:{
    'Content-Type':file.mime,'Content-Disposition':disposition+"; filename*=UTF-8''"+encoded,
    'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin'
  }})
}
