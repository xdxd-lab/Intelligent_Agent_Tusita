import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {test} from 'node:test'
import {withLocalWorker} from './local-worker.mjs'

const callback='https://client.invalid/callback'
const setupCode=randomUUID(), password=randomUUID()+randomUUID(), state=randomUUID(), verifier=randomUUID()+randomUUID()
const challenge=createHash('sha256').update(verifier).digest('base64url')
const options={config:'dist/server/wrangler.json',database:'DB',files:['drizzle/0000_rooms.sql','drizzle/0001_seats.sql','drizzle/0002_dialogue.sql','drizzle/0003_turn_events.sql'],
 vars:['TUSITA_ADMIN_LOGIN:1','TUSITA_SETUP_CODE:'+setupCode,'TUSITA_CALLBACKS:'+callback],
 ready:async base=>(await fetch(base+'/api/ping',{redirect:'error',signal:AbortSignal.timeout(2000)})).ok}

test('real browser setup, login, logout, OAuth consent and local callback mock',async()=>{
 const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
 const folder=process.env.TUSITA_SCREENSHOTS
 if(folder)await mkdir(folder,{recursive:true})
 await withLocalWorker(options,async base=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  try{
   const context=await browser.newContext({viewport:{width:360,height:780},locale:'zh-TW',reducedMotion:'reduce'})
   const page=await context.newPage()
   const blocked=[],callbacks=[],authorizeOrigins=[]
   // Intercept each browser request, including the second hop of the 303.
   const cdp=await context.newCDPSession(page)
   await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]})
   cdp.on('Fetch.requestPaused',async({requestId,request})=>{
    const url=new URL(request.url)
    if(url.origin===base){
     if(url.pathname==='/oauth/authorize'&&request.method==='POST'){
      authorizeOrigins.push(new Headers(request.headers).get('origin'))
     }
     return cdp.send('Fetch.continueRequest',{requestId})
    }
    if(url.origin+url.pathname===callback){
     callbacks.push(url)
     return cdp.send('Fetch.fulfillRequest',{requestId,responseCode:200,
       responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from('<link rel="icon" href="data:,"><title>Mock callback</title>').toString('base64')})
    }
    blocked.push(url.origin+url.pathname)
    return cdp.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'})
   })
   const screenshot=async(label,width,height)=>{
    await page.setViewportSize({width,height})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' horizontal overflow')
    if(folder)await page.screenshot({path:join(folder,label+'.png'),animations:'disabled'})
   }
   await page.goto(base+'/admin')
   assert.equal(await page.title(),'初次設定 · Tusita')
   await screenshot('setup-360x780',360,780)
   await page.locator('input[name="setupCode"]').fill(setupCode)
   await page.locator('input[name="password"]').fill(password)
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'初次設定'}).click()])
   assert.equal(page.url(),base+'/admin')
   assert.equal(await page.title(),'管理者登入 · Tusita')

   await page.locator('input[name="password"]').fill(password)
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'管理者登入'}).click()])
   assert.equal(page.url(),base+'/')

   // Use the authenticated chat page. The admin form itself has a restrictive CSP.
   const registration=await page.evaluate(async callback=>{
    const post=(path,data)=>fetch(path,{method:'POST',redirect:'error',
      headers:{'content-type':'application/json'},body:JSON.stringify(data)})
    const seat=await post('/api/seats',{id:'dot1',enabled:true})
    if(!seat.ok)throw Error('Unable to enable test seat')
    const r=await post('/oauth/register',{redirect_uris:[callback],token_endpoint_auth_method:'none'})
    return {status:r.status,body:await r.json()}
   },callback)
   await page.goto(base+'/admin')
   assert.equal(await page.title(),'已登入 · Tusita')
   await screenshot('session-360x780',360,780)
   assert.equal(registration.status,201)
   const client=registration.body.client_id
   const resource=base+'/mcp',scope='chat.read chat.reply offline_access'
   const query=new URLSearchParams({client_id:client,redirect_uri:callback,resource,scope,code_challenge_method:'S256',code_challenge:challenge,response_type:'code',state})
   await page.setViewportSize({width:360,height:780})
   await page.goto(base+'/oauth/authorize?'+query)
   assert.equal(await page.title(),'授權 AI 席位 · Tusita')
   await screenshot('consent-360x780',360,780)

   for(const [width,height,label] of [[780,360,'landscape-780x360'],[1440,900,'desktop-1440x900']]){
    await page.setViewportSize({width,height})
    await page.goto(base+'/admin')
    assert.equal(await page.title(),'已登入 · Tusita')
    await screenshot('session-'+label,width,height)
    await page.goto(base+'/oauth/authorize?'+query)
    assert.equal(await page.title(),'授權 AI 席位 · Tusita')
    await screenshot('consent-'+label,width,height)
   }

   // Only the local consent form is submitted. Its registered .invalid callback is fulfilled above.
   await page.setViewportSize({width:360,height:780})
   await page.goto(base+'/oauth/authorize?'+query)
   await page.getByLabel('選擇席位').selectOption('dot1')
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'確認授權'}).click()])
   assert.equal(callbacks.length,1)
   const [callbackUrl]=callbacks
   assert.equal(callbackUrl.searchParams.get('state'),state)
   assert.equal(callbackUrl.searchParams.get('iss'),base)
   assert.ok(callbackUrl.searchParams.get('code'))
   assert.deepEqual(authorizeOrigins,[base])
   const tokenResponse=await fetch(base+'/oauth/token',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'authorization_code',client_id:client,code:callbackUrl.searchParams.get('code'),redirect_uri:callback,
      code_verifier:verifier,resource})})
   assert.equal(tokenResponse.status,200)
   const token=await tokenResponse.json()
   assert.equal(token.token_type,'Bearer')
   assert.ok(token.access_token&&token.refresh_token)

   await page.goto(base+'/admin')
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'登出'}).click()])
   assert.equal(page.url(),base+'/admin')
   assert.equal(await page.title(),'管理者登入 · Tusita')
   await screenshot('logout-360x780',360,780)
   assert.deepEqual(blocked,[])
  }finally{await browser.close()}
 })
})
