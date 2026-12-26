import {execFile} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {forget,load,lock,save} from './store.mjs'
import {post,Site,siteOrigin,tokenRequest,withTokens} from './site.mjs'

const random=()=>randomBytes(32).toString('base64url')
const revoke=async credentials=>{
  try{await post(credentials.site+'/oauth/revoke',new URLSearchParams({client_id:credentials.client,token:credentials.refresh}))}
  catch{return false}
  return true
}
function exclusive(){
  const release=lock()
  if(!release)throw new Error('席位正在使用中，請先關閉 Claude Code 的席位視窗再試。')
  return release
}

export async function login(address){
  const site=siteOrigin(address),release=exclusive(),state=random(),verifier=random()
  const server=createServer()
  let timer
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
    const redirect=`http://127.0.0.1:${server.address().port}/callback`
    const registered=await post(site+'/oauth/register',JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'none'}),
      {'content-type':'application/json'})
    if(registered.status!==201)throw new Error('Tusita 不接受這次登入，請確認網址與版本。')
    const client=registered.data.client_id
    const url=site+'/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',
      scope:'chat.read chat.reply',resource:site+'/mcp',state,code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')})
    const answer=new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(new Error('等候登入超過 5 分鐘，請重新執行。')),300000)
      server.on('request',(request,response)=>{
        const target=URL.parse(request.url,redirect),query=target?.searchParams
        // Requests without this login's state cannot use up or cancel the attempt.
        if(request.method!=='GET'||target?.pathname!=='/callback'||query.get('state')!==state||query.get('iss')!==site){
          response.writeHead(404).end();return
        }
        response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer'})
          .end('<!doctype html><meta charset="utf-8"><title>Tusita</title><p>已收到回應，請回到終端機查看結果。')
        if(query.get('code'))resolve(query.get('code'))
        else reject(new Error('你拒絕了這次授權，沒有變更任何設定。'))
      })
    })
    console.log(`
接下來在瀏覽器完成登入。授權頁只會從這裡開啟，聊天室不會跳出。
1. 用 Tusita 的管理者密碼登入。已登入會略過這一步。
2. 在「選擇席位」選要給 Claude Code 的那一席，不要選 ChatGPT 正在用的。
   清單裡沒有的話，先到聊天室的「連線設定」啟用該席，再重新整理授權頁。
3. 按「確認授權」，然後回到這個視窗。

瀏覽器沒有自動開啟時，請複製這個網址：
${url}
`)
    if(process.platform==='darwin'&&!process.env.TUSITA_NO_BROWSER)execFile('open',[url],()=>{})
    const code=await answer
    const base={site,client}
    const issued=await tokenRequest(base,{grant_type:'authorization_code',code,redirect_uri:redirect,code_verifier:verifier})
    if(issued.status!==200)throw new Error('授權碼已失效，請重新執行。')
    const previous=load(),credentials=withTokens(base,issued.data)
    save(credentials)
    const profile=await new Site(credentials).read('get_profile')
    console.log(`登入完成，這台電腦的 Claude Code 使用席位「${profile.name}」（${profile.id}）。`)
    if(previous&&!await revoke(previous))console.log('舊的授權未能撤銷，可在 Tusita 的連線設定撤銷。')
  }finally{
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
    release()
  }
}

export async function logout(){
  const release=exclusive()
  try{
    const credentials=load()
    if(!credentials){console.log('這台電腦沒有登入席位。');return}
    const done=await revoke(credentials)
    forget()
    console.log(done?'已登出並撤銷授權。':'已刪除本機授權，但連不上 Tusita。請到連線設定撤銷該席授權。')
  }finally{release()}
}
