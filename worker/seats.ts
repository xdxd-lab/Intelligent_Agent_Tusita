import {InputError,readObject} from './input.ts'
import {replyJson} from './admin.ts'

export const seatIds=['dot1','dot2','dot3','dot4'] as const
const avatars=['mint','violet','amber','pink']
export type Seat={id:string;name:string;avatar:string;enabled:boolean;authorized?:boolean;subscribed?:boolean;watching?:boolean}

// A refresh rotates bearer tokens but preserves the grant family for both subscriptions and watches.
export const activeSubscription=`EXISTS(SELECT 1 FROM oauth_tokens t JOIN seats a ON a.id=t.seat
  WHERE t.family=s.family AND t.seat=s.seat AND t.generation=a.generation AND a.enabled=1
    AND t.revoked=0 AND t.claim IS NULL AND t.expires>?)`
export async function seats(db:D1Database,withStatus=false):Promise<Seat[]>{
  if(withStatus){
    const now=Date.now()
    const rows=await db.prepare(`SELECT id,name,avatar,enabled,EXISTS(
      SELECT 1 FROM oauth_tokens t WHERE t.seat=seats.id AND t.generation=seats.generation AND seats.enabled=1
        AND t.revoked=0 AND t.claim IS NULL AND t.expires>?
    ) authorized,EXISTS(
      SELECT 1 FROM turn_subscriptions s WHERE s.seat=seats.id AND s.expires>? AND ${activeSubscription}
    ) subscribed,EXISTS(
      SELECT 1 FROM inbox_watches s WHERE s.seat=seats.id AND s.expires>? AND ${activeSubscription}
    ) watching FROM seats ORDER BY id`).bind(now,now,now,now,now).all<Seat>()
    return rows.results.map(row=>({...row,enabled:!!row.enabled,authorized:!!row.authorized,subscribed:!!row.subscribed,watching:!!row.watching}))
  }
  const list=await db.prepare('SELECT id,name,avatar,enabled FROM seats ORDER BY id').all<Seat>()
  return list.results.map(row=>({...row,enabled:!!row.enabled}))
}

export async function manageSeats(request:Request,db:D1Database){
  if(request.method==='POST'){
    const data=await readObject(request,4096)
    const {id,enabled,avatar,revoke}=data
    if(typeof id!=='string'||!seatIds.some(seat=>seat===id)||
      Object.keys(data).some(k=>!['id','enabled','avatar','name','revoke'].includes(k))||
      Object.keys(data).length<2||
      (enabled!==undefined&&typeof enabled!=='boolean')||
      (avatar!==undefined&&(typeof avatar!=='string'||!avatars.includes(avatar)))||
      (revoke!==undefined&&revoke!==true))throw new InputError('請檢查席位與操作內容')
    let name:string|null=null,key:string|null=null
    if(data.name!==undefined){
      if(typeof data.name!=='string'||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(data.name))throw new InputError('名稱格式錯誤')
      name=data.name.normalize('NFKC').trim().replace(/ +/g,' ')
      key=name.toLowerCase()
      if(!name||seatIds.some(id=>id===key)||Array.from(name).length>24||/[@「」#：:]/u.test(name)||
        ['milo','luna','dot','我','使用者','assistant','you','mcp 助理','ai 助理'].includes(key)){
        throw new InputError('請選擇其他席位名稱')
      }
    }
    // Keep the duplicate check and revocation generation in the same D1 write.
    const result=await db.prepare(`
      UPDATE seats SET name=coalesce(?,name),name_key=coalesce(?,name_key),
        avatar=coalesce(?,avatar),enabled=coalesce(?,enabled),generation=generation+?
      WHERE id=? AND NOT EXISTS(SELECT 1 FROM seats WHERE name_key=? AND id<>?)
    `).bind(name,key,avatar??null,enabled===undefined?null:Number(enabled),revoke||enabled===false?1:0,id,key,id).run()
    if(!result.meta.changes)throw new InputError('名稱已使用或席位不存在')
  }
  return replyJson({seats:await seats(db,true)})
}
