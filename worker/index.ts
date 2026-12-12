import next from 'vinext/server/fetch-handler'
import {direct,init,post,rooms,history,relay,reply,clean} from './core'
import {rpc,notify} from './mcp'
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}})
async function snapshot(db:D1Database,id:string,after:number){
 const list=await rooms(db),r=list.find(r=>r.id===id)
 if(!r)throw Error()
 return {rooms:list,room:id,now:Date.now(),messages:r.latest>after?await history(db,id):[]}
}
export default {
 async fetch(req:Request,env:Cloudflare.Env,ctx:ExecutionContext){
 const u=new URL(req.url),path=u.pathname
 if(!path.startsWith('/api/')&&path!=='/mcp')return (next as any).fetch(req,env,ctx)
 try{
  const db=env.DB
  if(req.headers.has('origin')&&req.headers.get('origin')!==u.origin&&path!=='/mcp')return json({error:'來源不符'},403)
  if(req.method==='POST'&&!req.headers.get('content-type')?.includes('application/json'))return json({},415)
  const raw=req.method==='POST'?await req.text():'{}'
  if(raw.length>24000)return json({},413)
  const data=JSON.parse(raw)
  if(path==='/mcp')return req.method==='POST'?await rpc(db,req,data):json({},405)
  if(path==='/api/ping')return json({now:Date.now()})
  if(path==='/api/live'&&req.headers.get('Upgrade')?.toLowerCase()==='websocket'){
   const [client,server]=Object.values(new WebSocketPair())
   server.accept()
   let busy=false
   server.addEventListener('message',async e=>{
    if(busy||typeof e.data!=='string'||e.data.length>256)return
    busy=true
    try{
     const x=JSON.parse(e.data)
     server.send(JSON.stringify(await snapshot(db,x.room,Number(x.after))))
    }catch{server.close(1011,'retry')}finally{busy=false}
   })
   return new Response(null,{status:101,webSocket:client})
  }
  const id=data.room||u.searchParams.get('room')||'lobby'
  if(path==='/api/state'){
    if(!u.searchParams.has('after'))await init(db)
    return json(await snapshot(db,id,Number(u.searchParams.get('after'))))
  }
  if(path==='/api/history')return json(await history(db,id,Number(u.searchParams.get('before'))))
  if(req.method!=='POST')return json({},405)
  if(path==='/api/rooms'){
   const room=crypto.randomUUID()
   const x=await db.prepare('INSERT OR IGNORE INTO rooms(id,label,created) SELECT ?,?,? WHERE (SELECT count(*) FROM rooms)<35').bind(room,clean(data.label,24),Date.now()).run()
   if(!x.meta.changes)return json({error:'名稱重複或房間已滿'},409)
   return json({room})
  }
  if(path==='/api/send'){
    const m=await post(db,id,'you',clean(data.text),'user:'+clean(data.key,80))
    if(m){ctx.waitUntil(notify(db,m));ctx.waitUntil(reply(db,m))}
    return json({id:m?.id})
  }
  if(path==='/api/stop'){
    await db.prepare("UPDATE rooms SET run='',until_at=0 WHERE id=?").bind(id).run()
    return json({ok:true})
  }
  if(path==='/api/start'&&!direct(id)&&[1,3,5].includes(data.count)&&[500,1000,2000].includes(data.delay)){
    const run=crypto.randomUUID()
    const x=await db.prepare('UPDATE rooms SET run=?,until_at=?,steps=0,total=? WHERE id=? AND until_at<=?').bind(run,Date.now()+10000,data.count*2,id,Date.now()).run()
    if(!x.meta.changes)return json({error:'這個房間已有測試進行中'},409)
    ctx.waitUntil(relay(db,id,run,data.count,data.delay))
    return json({run})
  }
  return json({},404)
 }catch{return json({error:'操作失敗，請重新整理後重試。'},400)}
 }}
