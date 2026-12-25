import {timingSafeEqual} from 'node:crypto'
import {readObject} from './input.ts'

const encoder=new TextEncoder()
const ttl=12*60*60
const iterations=100_000
const cookieName='tusita_session'
export const randomToken=()=>toBase64(crypto.getRandomValues(new Uint8Array(32)))
function toBase64(bytes:Uint8Array){
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
export async function digest(value:string){
  return toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))))
}
export function same(a:string,b:string){
  const x=encoder.encode(a), y=encoder.encode(b)
  return x.length===y.length&&timingSafeEqual(x,y)
}
async function verifier(password:string,salt:string,iterations:number){
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits'])
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt),iterations},key,256)
  return toBase64(new Uint8Array(bits))
}
function cookie(request:Request,value:string){
  const secure=new URL(request.url).protocol==='https:'?'; Secure':''
  return cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(value?ttl:0)+secure
}
export const replyJson=(body:unknown,status=200,headers:Record<string,string>={})=>
  Response.json(body,{status,headers:{'Cache-Control':'no-store',...headers}})
export const denied=(status=401)=>replyJson({error:status===403?'無法授權此操作':'請先以管理者身分登入'},status)

export async function sessionKey(request:Request,db:D1Database){
  const raw=request.headers.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1)
  if(!raw||!/^[-_a-zA-Z0-9]{43}$/.test(raw))return
  const hash=await digest(raw)
  if(await sessionValid(db,hash))return hash
}
export function sessionValid(db:D1Database,hash:string){
  return db.prepare('SELECT 1 FROM admin_sessions WHERE hash=? AND expires>?').bind(hash,Date.now()).first()
}

// Count only attempts admitted by the source bucket towards the global limit.
// The trusted edge supplies CF-Connecting-IP. Local traffic shares one fallback bucket.
export async function reserve(db:D1Database,request:Request,action:string,limit:number){
  const source=await digest(request.headers.get('cf-connecting-ip')||'local')
  const key=action+':'+source, global=action+':all'
  const now=Date.now(), expires=now+60_000
  const results=await db.batch([
    db.prepare('DELETE FROM auth_attempts WHERE expires<=?').bind(now),
    db.prepare(`
      INSERT INTO auth_attempts(bucket,attempts,expires)
        SELECT ?,1,? WHERE NOT EXISTS(SELECT 1 FROM auth_attempts WHERE bucket=? AND attempts>=?)
      ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 WHERE attempts<?
    `).bind(key,expires,global,limit*10,limit),
    db.prepare(`
      INSERT INTO auth_attempts(bucket,attempts,expires) SELECT ?,1,? WHERE changes()=1
      ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1
    `).bind(global,expires)
  ])
  return results[1].meta.changes?key:undefined
}

export async function admin(request:Request,env:Cloudflare.Env,path:string){
  const db=env.DB
  if(path==='/api/admin/logout'){
    const key=await sessionKey(request,db)
    if(!key)return denied()
    await db.prepare('DELETE FROM admin_sessions WHERE hash=?').bind(key).run()
    return replyJson({ok:true},200,{'Set-Cookie':cookie(request,'')})
  }
  const setup=path==='/api/admin/setup'
  if(setup&&!env.TUSITA_SETUP_CODE)return denied(403)
  const data=await readObject(request,4096)
  const bucket=await reserve(db,request,setup?'setup':'login',6)
  if(!bucket)return replyJson({error:'嘗試次數過多，請稍後再試。'},429,{'Retry-After':'60'})
  const password=data.password
  const account=await db.prepare('SELECT salt,verifier,iterations FROM administrator WHERE id=1')
    .first<{salt:string;verifier:string;iterations:number}>()
  if(setup){
    if(account)return replyJson({error:'已完成初次設定'},409)
    if(typeof data.setupCode!=='string'||!same(await digest(data.setupCode),await digest(env.TUSITA_SETUP_CODE!)))return denied(403)
    if(typeof password!=='string'||password.length<12||password.length>256||!password.trim()){
      return replyJson({error:'密碼請使用 12 至 256 個字元。'},400)
    }
    const salt=randomToken()
    const saved=await db.prepare('INSERT OR IGNORE INTO administrator(id,salt,verifier,iterations) VALUES(1,?,?,?)')
      .bind(salt,await verifier(password,salt,iterations),iterations).run()
    return saved.meta.changes?replyJson({ok:true}):replyJson({error:'已完成初次設定'},409)
  }
  if(!account||typeof password!=='string'||password.length>256||
    !same(account.verifier,await verifier(password,account.salt,account.iterations)))return denied()
  const token=randomToken()
  const now=Date.now()
  await db.batch([
    db.prepare('DELETE FROM auth_attempts WHERE bucket=?').bind(bucket),
    db.prepare('DELETE FROM admin_sessions WHERE expires<=?').bind(now),
    db.prepare('INSERT INTO admin_sessions(hash,expires) VALUES(?,?)').bind(await digest(token),now+ttl*1000)
  ])
  return replyJson({ok:true},200,{'Set-Cookie':cookie(request,token)})
}
