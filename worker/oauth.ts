import {publish} from './attachments.ts'
import {idleRoom,expireTurns} from './turns.ts'
import {admin,denied,digest,randomToken,replyJson,reserve,same,sessionKey} from './admin.ts'
import {InputError,readBody,readObject} from './input.ts'
import {seats} from './seats.ts'

const callbacks=['https://chatgpt.com/connector_platform_oauth_redirect','https://claude.ai/api/mcp/auth_callback']
const scopes=['chat.read','chat.reply','offline_access']
const methods=['none','client_secret_basic','client_secret_post']
const grants=['authorization_code','refresh_token']
type Client={id:string;redirect:string;method:string;secret_hash:string|null}
const invalid=(error='invalid_request',status=400)=>replyJson({error},status)
function allowed(env:Cloudflare.Env,uri:string){
  if(callbacks.includes(uri))return true
  // Match the original string, before URL parsing can normalize hosts or paths.
  const port=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/callback$/.exec(uri)?.[1]
  if(port)return Number(port)>=1024&&Number(port)<=65535
  if(!env.TUSITA_CALLBACKS?.split(',').map(x=>x.trim()).includes(uri))return false
  try{
    const u=new URL(uri)
    return u.protocol==='https:'&&!u.username&&!u.password&&!uri.includes('#')&&u.href===uri
  }catch{return false}
}
async function client(env:Cloudflare.Env,id:string|null){
  if(!id)return
  const row=await env.DB.prepare('SELECT * FROM oauth_clients WHERE id=?').bind(id).first<Client>()
  if(row&&allowed(env,row.redirect))return row
}

async function register(request:Request,env:Cloudflare.Env){
  const data=await readObject(request)
  const {redirect_uris:uris,token_endpoint_auth_method:method='none',grant_types:types=grants,response_types:responses=['code']}=data
  if(!Array.isArray(uris)||uris.length!==1||typeof uris[0]!=='string'||!allowed(env,uris[0]))return invalid('invalid_redirect_uri')
  if(typeof method!=='string'||!methods.includes(method)||!Array.isArray(types)||!types.includes('authorization_code')||
    !types.every(v=>grants.includes(v))||!Array.isArray(responses)||responses.length!==1||responses[0]!=='code')return invalid('invalid_client_metadata')
  const id=randomToken(), secret=method==='none'?null:randomToken(), now=Date.now()
  // Remove invalid grants before checking capacity. Keep used refresh tokens while
  // their family lives, so a replay can still revoke its descendants.
  const db=env.DB
  const [,,,result]=await db.batch([
    db.prepare(`DELETE FROM oauth_codes WHERE expires<=? OR NOT EXISTS(
      SELECT 1 FROM seats WHERE id=oauth_codes.seat AND enabled=1 AND generation=oauth_codes.generation)`).bind(now),
    db.prepare(`DELETE FROM oauth_tokens WHERE expires<=? OR revoked=1 OR NOT EXISTS(
      SELECT 1 FROM seats WHERE id=oauth_tokens.seat AND enabled=1 AND generation=oauth_tokens.generation)`).bind(now),
    db.prepare(`DELETE FROM oauth_clients WHERE created<=?
      AND NOT EXISTS(SELECT 1 FROM oauth_codes WHERE client=oauth_clients.id)
      AND NOT EXISTS(SELECT 1 FROM oauth_tokens WHERE client=oauth_clients.id)`).bind(now-3600_000),
    db.prepare(`
    INSERT INTO oauth_clients(id,redirect,method,secret_hash,created)
    SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM oauth_clients)<500
  `).bind(id,uris[0],method,secret&&await digest(secret),now)
  ])
  if(!result.meta.changes)return invalid('temporarily_unavailable',429)
  return replyJson({client_id:id,client_id_issued_at:Math.floor(now/1000),redirect_uris:uris,token_endpoint_auth_method:method,
    grant_types:types,response_types:responses,...(secret?{client_secret:secret,client_secret_expires_at:0}:{})},201)
}

function escape(value:string){
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}
function page(title:string,content:string,callback=''){
  const style='body{margin:0;padding:16px;background:#f6f7fb;color:#1e2236;font:16px/1.6 system-ui}main{max-width:26rem;margin:5vh auto;padding:24px;background:white;border-radius:22px}label,input,button,select{display:block;width:100%;box-sizing:border-box;font:inherit}button,input,select{border:1px solid #717895;background:white;color:inherit;min-height:44px;padding:8px 12px;border-radius:12px;margin:6px 0 16px}button{cursor:pointer;font-weight:bold}button:first-of-type{background:#ffda50;border:0}h1{font-size:1.35rem}p{overflow-wrap:anywhere}'
  return new Response('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' · Tusita</title><style>'+style+'</style><main><b>Tusita</b><h1>'+title+'</h1>'+content+'</main></html>',{
    headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' "+callback}}
  )
}
async function form(request:Request){
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/x-www-form-urlencoded')throw new InputError('invalid_request')
  return new URLSearchParams(await readBody(request))
}
async function loginPage(request:Request,env:Cloudflare.Env,authorization?:URLSearchParams){
  // Pass only query data. The return path is fixed and consent validates the request again.
  const resume=authorization?.toString()??new URL(request.url).searchParams.get('oauth')
  const action=resume?'/admin?oauth='+encodeURIComponent(resume):'/admin'
  const registered=!!await env.DB.prepare('SELECT 1 FROM administrator').first()
  const title=registered?'管理者登入':'初次設定'
  function showForm(error=''){
    return page(title,(error?'<p role="alert">'+escape(error)+'</p>':'')+
      (resume?'<p>登入後會回到這次授權請求，再選擇要連線的席位。</p>':'')+
      '<form method="post" action="'+escape(action)+'">'+(registered?'':'<label>一次性設定碼<input name="setupCode" type="password" required autocomplete="off"></label>')+
      '<label>管理者密碼'+(registered?'':'（至少 12 字）')+'<input name="password" type="password" required minlength="12" maxlength="256" autocomplete="'+(registered?'current':'new')+'-password"></label><button>'+title+'</button></form>')
  }
  if(request.method==='GET'){
    if(await sessionKey(request,env.DB))return page('已登入','<a href="/">回到聊天</a><form method="post"><button name="logout" value="yes">登出</button></form>')
    return showForm()
  }
  const data=await form(request)
  const mode=data.has('logout')?'logout':data.has('setupCode')?'setup':'login'
  const headers=new Headers(request.headers)
  headers.delete('content-length')
  headers.set('content-type','application/json')
  const result=await admin(new Request(request.url,{method:'POST',headers,body:JSON.stringify(Object.fromEntries(data))}),env,'/api/admin/'+mode)
  if(!result.ok)return showForm(result.status===429?'嘗試次數過多，請稍後再試。':
    registered?'無法登入，請檢查密碼。':'設定失敗，請確認一次性設定碼及密碼長度（12 至 256 字）。')
  const location=resume&&mode!=='logout'?'/oauth/authorize?'+new URLSearchParams(resume):mode==='login'?'/':'/admin'
  const redirect=new Headers({'Cache-Control':'no-store',Location:location})
  const set=result.headers.get('set-cookie')
  if(set)redirect.set('set-cookie',set)
  return new Response(null,{status:303,headers:redirect})
}

async function consent(request:Request,env:Cloudflare.Env,q:URLSearchParams,origin:string){
  const c=await client(env,q.get('client_id'))
  const scope=q.get('scope')??'chat.read', state=q.get('state')
  const challenge=q.get('code_challenge')
  if(!c||c.redirect!==q.get('redirect_uri')||q.get('resource')!==origin+'/mcp'||q.get('response_type')!=='code'||
    !state||state.length>2048||q.get('code_challenge_method')!=='S256'||!challenge||!/^[-_a-zA-Z0-9]{43}$/.test(challenge))return invalid()
  if(!scope.split(' ').includes('chat.read')||!scope.split(' ').every(s=>scopes.includes(s)))return invalid('invalid_scope')
  const session=await sessionKey(request,env.DB)
  if(request.method==='GET'){
    if(!session)return loginPage(request,env,q)
    // A local program is a second client, so the first seat is usually taken. Make the user choose.
    const local=c.redirect.startsWith('http://127.0.0.1:')
    const enabled=(await seats(env.DB,local)).filter(s=>s.enabled)
    const choices=(local&&enabled.length?'<option value="" selected disabled>請選擇席位</option>':'')+enabled.map(s=>
      '<option value="'+s.id+'">'+escape(s.name)+(s.subscribed?'（已訂閱）':s.watching?'（監看中）':s.authorized?'（已授權）':'')+'</option>').join('')
    const fields=['client_id','redirect_uri','resource','scope','code_challenge_method','code_challenge','response_type','state']
      .map(key=>'<input type="hidden" name="'+key+'" value="'+escape(q.get(key)??scope)+'">').join('')
    return page('授權 AI 席位','<p>授權給'+(local?'這台電腦上的程式（127.0.0.1）':' '+escape(new URL(c.redirect).hostname))+'，可讀取所有聊天室'+
      (scope.includes('chat.reply')?'並以此席位發言':'')+'。</p>'+
      '<p>授權後，這個用戶端可持續存取。撤銷授權、停用席位或連續 30 天未更新權杖後，必須重新授權。'+
      '</p><form method="post" action="/oauth/authorize">'+fields+(choices?'<label>選擇席位<select name="seat" required>'+choices+
      '</select></label>'+(local?'<p>請選要給這個程式的席位。標示「已訂閱」的席位通常是 ChatGPT 在用。</p>':'')+'<button name="allow" value="yes">確認授權</button>':'<p>請先啟用席位。</p>')+'<button name="allow" value="no" formnovalidate>拒絕授權</button></form>',new URL(c.redirect).origin)
  }
  if(!session)return denied()
  const url=new URL(c.redirect)
  url.searchParams.set('iss',origin)
  url.searchParams.set('state',state)
  if(q.get('allow')==='yes'){
    const code=randomToken(), now=Date.now()
    const saved=await env.DB.prepare(`
      INSERT INTO oauth_codes(hash,seat,generation,client,challenge,scope,resource,expires)
      SELECT ?,id,generation,?,?,?,?,? FROM seats WHERE id=? AND enabled=1
      AND EXISTS(SELECT 1 FROM admin_sessions WHERE hash=? AND expires>?)
    `).bind(await digest(code),c.id,challenge,scope,origin+'/mcp',now+120_000,q.get('seat'),session,now).run()
    if(!saved.meta.changes)return invalid('access_denied',403)
    url.searchParams.set('code',code)
  }else url.searchParams.set('error','access_denied')
  return new Response(null,{status:303,headers:{Location:url.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}})
}

async function authenticate(request:Request,env:Cloudflare.Env,q:URLSearchParams){
  const auth=request.headers.get('authorization')
  let id=q.get('client_id'), secret=q.get('client_secret')
  if(auth){
    if(secret!==null||!/^Basic [A-Za-z0-9+/=]+$/i.test(auth))return
    const [key,value,extra]=atob(auth.slice(6)).split(':')
    if(extra!==undefined||!value||id&&id!==key)return
    id=key
    secret=value
  }
  const c=await client(env,id)
  if(!c)return
  if(c.method==='none')return !auth&&secret===null?c:undefined
  if(c.method!==(auth?'client_secret_basic':'client_secret_post')||!secret||!c.secret_hash)return
  if(same(c.secret_hash,await digest(secret)))return c
}

async function exchange(db:D1Database,c:Client,q:URLSearchParams,resource:string){
  const grant=q.get('grant_type')
  if(!grant||!grants.includes(grant))return invalid('unsupported_grant_type')
  const refresh=grant==='refresh_token'
  const raw=q.get(refresh?'refresh_token':'code')
  if(!raw||q.get('resource')!==resource)return invalid('invalid_grant')
  const hash=await digest(raw), now=Date.now(), claim=randomToken()
  const table=refresh?'oauth_tokens':'oauth_codes'
  const batch:D1PreparedStatement[]=[]
  const enabled='EXISTS(SELECT 1 FROM seats s WHERE s.id=seat AND s.generation='+table+'.generation AND s.enabled=1)'
  if(refresh){
    // A second use invalidates all descendants, even if the first rotation just committed.
    batch.push(db.prepare(`
      UPDATE oauth_tokens SET revoked=1 WHERE family IN (
        SELECT family FROM oauth_tokens WHERE hash=? AND client=? AND resource=?
        AND kind='refresh' AND claim IS NOT NULL
      )`).bind(hash,c.id,resource))
    batch.push(db.prepare(`
      UPDATE oauth_tokens SET claim=? WHERE hash=? AND client=? AND resource=? AND kind='refresh'
      AND claim IS NULL AND revoked=0 AND expires>? AND (? IS NULL OR scope=?) AND ${enabled}
    `).bind(claim,hash,c.id,resource,now,q.get('scope'),q.get('scope')))
    batch.push(db.prepare(`
      UPDATE oauth_tokens SET revoked=1 WHERE kind='access' AND family IN
        (SELECT family FROM oauth_tokens WHERE hash=? AND claim=?)
    `).bind(hash,claim))
  }else{
    const proof=q.get('code_verifier')
    if(!proof||!/^[-._~a-zA-Z0-9]{43,128}$/.test(proof)||q.get('redirect_uri')!==c.redirect)return invalid('invalid_grant')
    const challenge=await digest(proof)
    // A valid repeat of the same code invalidates the family minted by its first use.
    batch.push(db.prepare(`
      UPDATE oauth_tokens SET revoked=1 WHERE family=? AND client=? AND EXISTS(
        SELECT 1 FROM oauth_codes WHERE hash=? AND client=? AND resource=? AND challenge=? AND claim IS NOT NULL
      )
    `).bind(hash,c.id,hash,c.id,resource,challenge))
    batch.push(db.prepare(`
      UPDATE oauth_codes SET claim=? WHERE hash=? AND client=? AND resource=?
      AND claim IS NULL AND expires>? AND challenge=? AND ${enabled}
    `).bind(claim,hash,c.id,resource,now,challenge))
  }
  // Both inserts depend on this batch's unique claim, never on a prior read.
  const access=randomToken(), next=randomToken(), family=hash
  for(const [kind,value,expires] of [['access',access,now+3600_000],['refresh',next,now+30*86400_000]] as const){
    batch.push(db.prepare(`
      INSERT INTO oauth_tokens(hash,kind,family,seat,generation,client,scope,resource,expires)
      SELECT ?,?,${refresh?'family':'?'},seat,generation,client,scope,resource,?
      FROM ${table} WHERE hash=? AND claim=?
    `).bind(await digest(value),kind,...(refresh?[]:[family]),expires,hash,claim))
  }
  batch.push(db.prepare('SELECT scope FROM '+table+' WHERE hash=? AND claim=?').bind(hash,claim))
  const result=await db.batch<{scope:string}>(batch)
  const scope=result.at(-1)?.results[0]?.scope
  if(!scope)return invalid('invalid_grant')
  return replyJson({access_token:access,token_type:'Bearer',expires_in:3600,scope,refresh_token:next})
}

export async function oauth(request:Request,env:Cloudflare.Env):Promise<Response>{
  const {origin,pathname:path,searchParams}=new URL(request.url)
  const resource=origin+'/mcp',db=env.DB
  const post=request.method==='POST'
  const source=request.headers.get('origin')
  if(source!==null&&source!==origin)return denied(403)
  if(request.method!=='GET'&&!post)return invalid('invalid_request',405)
  if(!post&&path==='/.well-known/oauth-authorization-server'){
    return replyJson({issuer:origin,authorization_endpoint:origin+'/oauth/authorize',registration_endpoint:origin+'/oauth/register',
      token_endpoint:origin+'/oauth/token',revocation_endpoint:origin+'/oauth/revoke',response_types_supported:['code'],
      token_endpoint_auth_methods_supported:methods,grant_types_supported:grants,scopes_supported:scopes,
      code_challenge_methods_supported:['S256'],authorization_response_iss_parameter_supported:true})
  }
  if(!post&&['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'].includes(path)){
    return replyJson({resource,resource_name:'Tusita',authorization_servers:[origin],bearer_methods_supported:['header'],scopes_supported:scopes.slice(0,2)})
  }
  if(post&&['/oauth/authorize','/admin'].includes(path)&&source!==origin)return denied(403)
  try{
    if(path==='/admin')return await loginPage(request,env)
    if(!['/oauth/register','/oauth/authorize','/oauth/token','/oauth/revoke'].includes(path))return invalid('invalid_request',404)
    if(!post&&path!=='/oauth/authorize')return invalid('invalid_request',405)
    if(!await reserve(db,request,path,path==='/oauth/register'?12:60))return invalid('slow_down',429)
    if(path==='/oauth/register')return await register(request,env)
    const params=post?await form(request):searchParams
    if(new Set(params.keys()).size!==params.size)return invalid()
    if(path==='/oauth/authorize')return await consent(request,env,params,origin)
    const c=await authenticate(request,env,params)
    if(!c)return invalid('invalid_client',401)
    if(path==='/oauth/revoke'){
      const token=params.get('token')
      if(!token)return invalid()
      await db.prepare(`
        UPDATE oauth_tokens SET revoked=1 WHERE family IN (
          SELECT family FROM oauth_tokens WHERE hash=? AND client=? AND resource=?
        )`).bind(await digest(token),c.id,resource).run()
      return new Response(null,{status:200,headers:{'Cache-Control':'no-store'}})
    }
    return await exchange(db,c,params,resource)
  }catch(error){
    if(error instanceof InputError||error instanceof DOMException)return invalid()
    return invalid('server_error',503)
  }
}

const activeGrant=`
  FROM oauth_tokens t JOIN seats s ON s.id=t.seat AND s.generation=t.generation
  JOIN oauth_clients c ON c.id=t.client
  WHERE t.hash=? AND t.resource=? AND t.kind='access' AND t.expires>?
    AND t.revoked=0 AND t.claim IS NULL AND s.enabled=1
    AND instr(' '||t.scope||' ',' chat.read ')>0
`
export async function bearer(request:Request,env:Cloudflare.Env){
  const raw=/^Bearer ([-_A-Za-z0-9]{43})$/i.exec(request.headers.get('authorization')??'')?.[1]
  if(!raw)return
  const hash=await digest(raw), resource=new URL(request.url).origin+'/mcp'
  const read=()=>env.DB.prepare('SELECT s.id,s.name,s.avatar,t.scope,t.family,c.redirect '+activeGrant)
    .bind(hash,resource,Date.now()).first<{id:string;name:string;avatar:string;scope:string;family:string;redirect:string}>()
  const grant=await read()
  if(!grant||!allowed(env,grant.redirect))return
  const {id,name,avatar,scope}=grant
  return {
    fileOwner:id+':'+grant.family,family:grant.family,profile:{id,name,avatar,enabled:true},write:scope.split(' ').includes('chat.reply'),
    valid:async()=>!!await read(),
    readGuard:()=>({sql:`EXISTS(SELECT 1 ${activeGrant} AND s.id=?)`,args:[hash,resource,Date.now(),id]}),
    writeGuard:()=>({
      sql:`EXISTS(SELECT 1 ${activeGrant} AND s.id=? AND instr(' '||t.scope||' ',' chat.reply ')>0)`,
      args:[hash,resource,Date.now(),id]
    }),
    // Check revocation, generation and write scope in the very statement that writes the message.
    async insert(db:D1Database,room:string,author:string,body:string,event:string,ids:string[]=[]){
      await expireTurns(db)
      const saved=await publish(db,room,author,body,event,ids,{owner:id+':'+grant.family,guard:{
        sql:`EXISTS(SELECT 1 ${activeGrant} AND s.id=? AND instr(' '||t.scope||' ',' chat.reply ')>0) AND ${idleRoom}`,
        args:[hash,resource,Date.now(),author,room]
      }})
      if(!saved&&!await read())throw new InputError('授權已失效',401)
      if(!saved){
        const prior=await db.prepare('SELECT 1 FROM messages WHERE event=? AND NOT EXISTS(SELECT 1 FROM turn_receipts WHERE event=?)')
          .bind(event,event).first()
        if(!prior&&ids.length&&await db.prepare('SELECT 1 WHERE '+idleRoom).bind(room).first())
          throw new InputError('附件不存在、已發布或無權使用',409)
        if(!prior)throw new InputError('對話進行中請使用工作編號和所回覆的訊息編號，不要改用一般發言重送',409)
      }
      return saved
    }
  }
}
