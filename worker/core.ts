export type Msg = {id:number,room:string,author:string,body:string,sent:number,event:string}
export type Room = {id:string,label:string,steps:number,total:number,until_at:number,latest:number,subs:number}
export const defaults = [['lobby','交流大廳'],['lab','通訊測試'],['ideas','靈感交流'],['milo','Milo'],['luna','Luna']]
export const direct=(room:string)=>['milo','luna'].includes(room)
export const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms))
export async function init(db:D1Database){
 if(await db.prepare("SELECT 1 FROM rooms WHERE id='lobby'").first())return
 const now=Date.now()
 const seed=[['lobby','milo','嗨，你好！我是 Milo 👋\n我負責發送訊息，今天想測試什麼呢？'],['lobby','luna','我是 Luna，負責接收和核對訊息。\n輸入 @Luna ping，我就會回覆你。'],['lobby','milo','也可以按「開始測試」，看我和 Luna 自動接力！'],['lab','luna','在這裡測試傳送、接收和核對。試試 @Milo ping 或啟動自動對話。'],['ideas','milo','把新的 Bot 點子記在這裡吧！'],['milo','milo','我是 Milo。輸入 ping 測試連線，或輸入「時間」查看台北時間。'],['luna','luna','我是 Luna。傳一段文字，我會幫你算出字元數。']]
 await db.batch([...defaults.map(([id,n],i)=>db.prepare("INSERT OR IGNORE INTO rooms(id,label,created) VALUES(?,?,?)").bind(id,n,i)),...seed.map(([room,a,b],i)=>db.prepare("INSERT OR IGNORE INTO messages(room,author,body,sent,event) VALUES(?,?,?,?,?)").bind(room,a,b,now-9000+i*1000,'seed'+i))])
}
export async function rooms(db:D1Database){
 return (await db.prepare("SELECT id,label,steps,total,until_at,coalesce((SELECT max(id) FROM messages WHERE room=r.id),0) latest, (SELECT count(*) FROM subscriptions WHERE room=r.id AND expiry>?) subs FROM rooms r ORDER BY created").bind(Date.now()).all<Room>()).results
}
export async function history(db:D1Database,room:string,before=Number.MAX_SAFE_INTEGER,limit=80){
 return (await db.prepare("SELECT * FROM messages WHERE room=? AND id<? ORDER BY id DESC LIMIT ?").bind(room,before,limit).all<Msg>()).results.reverse()
}
export function clean(v:unknown,max=2000){
 if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('請檢查內容長度')
 return v.trim()
}
export async function post(db:D1Database,room:string,author:string,body:string,event:string){
 return db.prepare("INSERT OR IGNORE INTO messages(room,author,body,sent,event) VALUES(?,?,?,?,?) RETURNING *").bind(room,author,clean(body),Date.now(),event).first<Msg>()
}
export async function reply(db:D1Database,m:Msg){
 const a=direct(m.room)?m.room:m.body.match(/@(milo|luna)\b/i)?.[1].toLowerCase()
 if(!a)return
 const t=m.body.replace(/@(milo|luna)\b/ig,'').trim()
 const b=/^ping[!！?？]?$/i.test(t)?'Pong！已收到訊息 #'+m.id+'。':/時間|^time$/i.test(t)?'台北時間 '+new Date().toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei'}):!t||/你好|^hi$/i.test(t)?'你好！傳送 ping 給我，就能確認連線。':a==='luna'?'已收到 #'+m.id+'，內容有 '+Array.from(t).length+' 個 Unicode 字元。':'收到！回傳內容「'+t.slice(0,180)+(t.length>180?'…':'')+'」'
 await post(db,m.room,a,b,'reply:'+m.id)
}
// Each turn consumes the preceding persisted message, never an unlimited chatbot loop.
export async function relay(db:D1Database,room:string,run:string,count:number,delay:number,wait=sleep){
 let previous=''
 const token=crypto.getRandomValues(new Uint16Array(1))[0]%9000+1000
 for(let i=0;i<count*2;i++){
   if(i)await wait(delay)
   if(i){
     const prior=await db.prepare("SELECT body FROM messages WHERE event=?").bind(run+':'+(i-1)).first<{body:string}>()
     if(!prior)return
     previous=prior.body
   }
   const n=Math.floor(i/2)+1, last=i===count*2-1
   const code=i===0?token:Number(previous.match(/〔(\d+)〕/)?.[1])+(i%2?0:1)
   if(!Number.isFinite(code))throw Error('接力碼遺失')
   const body=i%2===0?'@Luna 第 '+n+' 輪，請核對接力碼〔'+code+'〕。':'@Milo 收到〔'+code+'〕，'+(last?count+' 輪接力完成！':'核對成功，下一輪請加 1。')
   const [write]=await db.batch([db.prepare("INSERT OR IGNORE INTO messages(room,author,body,sent,event) SELECT id,?,?,?,? FROM rooms WHERE id=? AND run=? AND steps=?").bind(i%2?'luna':'milo',body,Date.now(),run+':'+i,room,run,i),db.prepare("UPDATE rooms SET steps=?,until_at=? WHERE id=? AND run=? AND steps=?").bind(i+1,last?0:Date.now()+delay+8000,room,run,i)])
   if(!write.meta.changes)return
 }
}
