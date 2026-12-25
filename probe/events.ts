// Only a trusted adapter may implement post: dial exactly ip, use the URL
// hostname for TLS, never use a proxy, re-resolve or follow redirects.
export type EventEnv = {
  PROBE_DB:D1Database
  CALLBACK_HOSTS?:string
  EVENT_KEY?:string
  TRANSPORT?:{
    resolve(host:string):Promise<string[]>
    post(request:Request, ip:string):Promise<Response>
  }
  now?:()=>number
  sleep?:(ms:number)=>Promise<void>
}
export type Row = {id:string; actor:string; generation:string; expires:number; sealed:string}
type Destination = {url:string; secret:string; verified:number; old?:string; rotateUntil?:number}
const name = 'probe.test'
export const dialogueEvent = 'dialogue.message'
const encode = (s:string) => new TextEncoder().encode(s)
const base64 = (bytes:Uint8Array) => btoa(String.fromCharCode(...bytes))
const decode = (s:string) => Uint8Array.from(atob(s), c=>c.charCodeAt(0))
export const now = (env:EventEnv) => env.now?.() ?? Date.now()
const random = () => crypto.randomUUID()
const digest = async (s:string) => new Uint8Array(await crypto.subtle.digest('SHA-256',encode(s)))
const schema = (properties:object) => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false})

export function catalog(actor:string) {
  const inbox = {type:'string',const:actor}
  return {events:[{name,description:'本人收件匣的單次測試碼',delivery:['webhook'],
    inputSchema:schema({inbox}),payloadSchema:schema({inbox,code:{type:'string',pattern:'^TEST-[0-9A-F]{8}$'}})},
    {name:dialogueEvent,description:'有新對話訊息，請以 read_dialogue 讀取本人收件匣。',delivery:['webhook'],
      inputSchema:schema({inbox}),payloadSchema:schema({message_id:{type:'string',format:'uuid'}})}]}
}

async function key(env:EventEnv) {
  const raw = decode(env.EVENT_KEY ?? '')
  if (raw.length !== 32) throw Error('Missing event key')
  return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
}
// Bind ciphertext to this subscription revision so it cannot be swapped across rows.
function aad(row:Omit<Row,'sealed'>) {
  return encode(JSON.stringify([row.id,row.actor,row.generation,row.expires]))
}
async function seal(k:CryptoKey,row:Omit<Row,'sealed'>,value:Destination) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(row)},k,encode(JSON.stringify(value)))
  return base64(iv)+'.'+base64(new Uint8Array(bytes))
}
async function open(k:CryptoKey,row:Row):Promise<Destination> {
  const [iv,data] = row.sealed.split('.')
  const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv),additionalData:aad(row)},k,decode(data))
  return JSON.parse(new TextDecoder().decode(bytes))
}

// Conservative IPv4-only probe. Reject mixed answers and special-use ranges.
function publicIP(ip:string) {
  const parts = ip.split('.').map(Number)
  if (parts.length!==4 || parts.join('.')!==ip || parts.some(x=>!Number.isInteger(x)||x<0||x>255)) return false
  const [a,b,c] = parts
  return a>0 && a<224 && a!==10 && a!==127 &&
    !(a===100 && b>=64 && b<=127) && !(a===169 && b===254) &&
    !(a===172 && b>=16 && b<=31) && !(a===192 && [0,88,168].includes(b)) &&
    !(a===198 && (b===18 || b===19 || (b===51 && c===100))) &&
    !(a===203 && b===0 && c===113)
}
function allowed(env:EventEnv,url:string) {
  const u = new URL(url)
  const host = u.hostname
  if (!env.CALLBACK_HOSTS?.split(',').map(h=>h.trim()).includes(host)) {
    console.warn(host)
    return false
  }
  return u.protocol==='https:' && !u.port && !u.username && !u.password && !url.includes('#') &&
    /^[a-z0-9.-]+\.[a-z]+$/.test(host) && !host.endsWith('.localhost') && !host.endsWith('.local')
}
async function mac(secret:string,input:string) {
  const k = await crypto.subtle.importKey('raw',decode(secret.slice(6)),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  return 'v1,'+base64(new Uint8Array(await crypto.subtle.sign('HMAC',k,encode(input))))
}
async function post(env:EventEnv,d:Destination,id:string,eventId:string,body:string,active:()=>Promise<boolean>) {
  if (!env.TRANSPORT || !allowed(env,d.url)) return null
  const ips = await env.TRANSPORT.resolve(new URL(d.url).hostname)
  if (!ips.length || !ips.every(publicIP)) return null
  const stamp = String(Math.floor(now(env)/1000))
  const input = eventId+'.'+stamp+'.'+body
  let signature = await mac(d.secret,input)
  if (d.old && now(env)<(d.rotateUntil??0)) signature+=' '+await mac(d.old,input)
  const req = new Request(d.url,{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(10000),
    headers:{'content-type':'application/json','webhook-id':eventId,'webhook-timestamp':stamp,
      'webhook-signature':signature,'X-MCP-Subscription-Id':id}})
  // DNS and signing can outlive the subscription. Recheck before handing off to transport.
  if (!await active()) return null
  return env.TRANSPORT.post(req,ips[0])
}
export async function postDialogue(env:EventEnv,row:Row,eventId:string,body:string,active:()=>Promise<boolean>) {
  const destination = await open(await key(env),row)
  return post(env,destination,row.id,eventId,body,active)
}

async function verify(env:EventEnv,d:Destination,id:string) {
  const challenge = random()
  const deadline = now(env)+10000
  const response = await post(env,d,id,random(),JSON.stringify({type:'verification',challenge}),async()=>now(env)<deadline)
  if (!response?.ok || response.redirected) return false
  const echo = (await response.json() as {challenge?:unknown}).challenge
  if (typeof echo!=='string' || echo.length!==challenge.length || now(env)>=deadline) return false
  let diff = 0
  for (let i=0;i<challenge.length;i++) diff |= challenge.charCodeAt(i)^echo.charCodeAt(i)
  return diff===0
}

type Params = {name:string; arguments:{inbox:string}; delivery:{url:string;mode:string;secret:string}; ttlMs?:number|null; cursor?:unknown}
export async function subscription(env:EventEnv,actor:string,p:Params,cancel:boolean) {
  const invalid = {error:{code:-32602,message:'Invalid subscription'}}
  const rejected = {error:{code:-32015,message:'CallbackEndpointError',data:{reason:'challenge_failed'}}}
  if ((p?.name!==name && p?.name!==dialogueEvent) || p.arguments?.inbox!==actor || Object.keys(p.arguments).length!==1 ||
      p.delivery?.mode!=='webhook' || typeof p.delivery.url!=='string' || p.cursor!=null) return invalid
  const table = p.name===dialogueEvent ? 'dialogue_subscriptions' : 'probe_subscriptions'
  const {url,secret} = p.delivery
  const id = 'sub_'+Array.from(await digest(JSON.stringify([actor,p.name,url,{inbox:actor}])),x=>x.toString(16).padStart(2,'0')).join('')
  const db = env.PROBE_DB
  if (cancel) {
    await db.prepare(`DELETE FROM ${table} WHERE actor=? AND id=?`).bind(actor,id).run()
    return {result:{}}
  }
  const ttl = p.ttlMs ?? 3600000
  if (!Number.isSafeInteger(ttl) || ttl<=0 || typeof secret!=='string' || !secret.startsWith('whsec_')) return invalid
  try {
    const bytes = decode(secret.slice(6))
    if (bytes.length<24 || bytes.length>64 || base64(bytes)!==secret.slice(6)) return invalid
    if (!allowed(env,url) || !env.TRANSPORT) return rejected
  } catch { return invalid }
  const k = await key(env)
  // The first database operation establishes ordering with unsubscribe.
  // Never insert after a read: a concurrent cancellation must win the CAS.
  const reservation = random()
  const reserved = await db.prepare(
    `INSERT OR IGNORE INTO ${table}(id,actor,generation,expires,sealed) VALUES(?,?,?,0,'')`
  ).bind(id,actor,reservation).run()
  const prior = await db.prepare(`SELECT * FROM ${table} WHERE id=? AND actor=?`).bind(id,actor).first<Row>()
  if (!prior || (reserved.meta.changes && prior.generation!==reservation))
    return {error:{code:-32000,message:'Subscription changed, retry'}}
  const expected = prior.generation
  const previous = prior.expires>now(env) ? await open(k,prior) : null
  try {
    let d:Destination = {url,secret,verified:0}
    if (previous && previous.secret===secret && previous.verified+60000>now(env)) d=previous
    else {
      try { if (!await verify(env,d,id)) return rejected } catch { return rejected }
      d.verified=now(env)
      if (previous && previous.secret!==secret) {
        d.old=previous.secret
        d.rotateUntil=now(env)+30000
      }
    }
    const expires = now(env)+Math.min(ttl,3600000)
    const generation = random()
    const sealed = await seal(k,{id,actor,generation,expires},d)
    const saved = await db.prepare(`UPDATE ${table} SET generation=?,expires=?,sealed=? WHERE id=? AND generation=?`)
      .bind(generation,expires,sealed,id,expected).run()
    if (!saved.meta.changes) return {error:{code:-32000,message:'Subscription changed, retry'}}
    return {result:{id,refreshBefore:new Date(expires).toISOString(),cursor:null,truncated:false}}
  } finally {
    if (reserved.meta.changes) await db.prepare(`DELETE FROM ${table} WHERE id=? AND generation=? AND expires=0`)
      .bind(id,expected).run()
  }
}

// Only the local harness originates probe.test. write_probe records receipts without triggering events.
export async function deliverProbe(env:EventEnv,actor:string,code:string) {
  if (!['A','B'].includes(actor) || !/^TEST-[0-9A-F]{8}$/.test(code)) throw Error('Invalid probe')
  const db = env.PROBE_DB
  const rows = await db.prepare('SELECT * FROM probe_subscriptions WHERE actor=? AND expires>?').bind(actor,now(env)).all<Row>()
  // Receivers deduplicate by eventId. Only the delivery timestamp and signature are refreshed.
  const eventId = random()
  const body = JSON.stringify({eventId,name,timestamp:new Date(now(env)).toISOString(),data:{inbox:actor,code}})
  for (const row of rows.results) {
    const d = await open(await key(env),row)
    const active = async () => {
      const current = await db.prepare('SELECT generation FROM probe_subscriptions WHERE id=? AND actor=?')
        .bind(row.id,actor).first<{generation:string}>()
      return current?.generation===row.generation && now(env)<row.expires
    }
    for (const delay of [0,1000,2000]) {
      if (delay) await (env.sleep?.(delay) ?? new Promise(resolve=>setTimeout(resolve,delay)))
      if (!await active()) break
      try {
        const response = await post(env,d,row.id,eventId,body,active)
        if (!response || response.redirected || (response.status<500 && ![408,429].includes(response.status))) break
      } catch { /* transient transport failure */ }
    }
  }
}
