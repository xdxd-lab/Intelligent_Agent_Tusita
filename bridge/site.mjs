import {setTimeout as wait} from 'node:timers/promises'
import {save} from './store.mjs'

export const relogin='席位授權已失效，請關閉這個視窗，再從啟動檔重新登入。'
export class LoginNeeded extends Error{constructor(){super(relogin)}}
export class Rejected extends Error{}
export class Unavailable extends Error{constructor(){super('暫時連不上 Tusita')}}

export function siteOrigin(value){
  const url=new URL(value)
  if(url.username||url.password||!(url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1'))
    throw new Error('請提供 HTTPS 的 Tusita 網址')
  return url.origin
}

export async function post(url,body,headers={}){
  let response,data
  try{
    response=await fetch(url,{method:'POST',body,headers,redirect:'error',signal:AbortSignal.timeout(20000)})
    if(response.status===429||response.status>=500)throw new Unavailable()
    const text=await response.text()
    data=text?JSON.parse(text):{}
  }catch{throw new Unavailable()}
  return {status:response.status,data}
}

export const tokenRequest=(credentials,fields)=>post(credentials.site+'/oauth/token',new URLSearchParams({
  client_id:credentials.client,resource:credentials.site+'/mcp',...fields}))

export function withTokens(credentials,data){
  if(typeof data.access_token!=='string'||typeof data.refresh_token!=='string')throw new Unavailable()
  return {...credentials,access:data.access_token,refresh:data.refresh_token,expires:Date.now()+(Number(data.expires_in)||3600)*1000}
}

// An exit between rotation and saving would leave a used refresh token, and reusing it revokes the seat.
export function saveBeforeExit(source){
  const signals=['SIGTERM','SIGINT','SIGHUP']
  const stop=async()=>{
    await Promise.race([source.saved(),wait(5000)])
    process.exit()
  }
  for(const signal of signals)process.on(signal,stop)
  return {stop,done(){for(const signal of signals)process.off(signal,stop)}}
}

export class Site{
  #refreshing
  constructor(credentials){this.credentials=credentials}

  // Polling and tool calls share one rotation. A second use would revoke the seat.
  #refresh(){
    return this.#refreshing??=this.#rotate().finally(()=>{this.#refreshing=undefined})
  }
  // Settles once no rotation is waiting to be saved.
  async saved(){await this.#refreshing?.catch(()=>{})}
  async #rotate(){
    const {status,data}=await tokenRequest(this.credentials,{grant_type:'refresh_token',refresh_token:this.credentials.refresh})
    if(status!==200){
      if(['invalid_grant','invalid_client'].includes(data.error))throw new LoginNeeded()
      throw new Unavailable()
    }
    const next=withTokens(this.credentials,data)
    this.credentials=next
    save(next)
  }

  async call(name,args={}){
    if(this.credentials.expires<Date.now()+60000)await this.#refresh()
    for(let retried=false;;retried=true){
      const {access,site}=this.credentials
      const {status,data}=await post(site+'/mcp',JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}),
        {'content-type':'application/json',authorization:'Bearer '+access})
      if(status===401&&!retried){
        if(access===this.credentials.access)await this.#refresh()
        continue
      }
      if(status===401||status===403)throw new LoginNeeded()
      if(status!==200||!data.result)throw new Unavailable()
      if(data.result.isError)throw new Rejected(data.result.content?.[0]?.text??'Tusita 拒絕這次操作')
      return data.result.content
    }
  }
  async read(name,args){return JSON.parse((await this.call(name,args))[0].text)}
}
