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
const options={config:'dist/server/wrangler.json',database:'DB',files:['drizzle/0000_rooms.sql','drizzle/0001_seats.sql','drizzle/0002_dialogue.sql','drizzle/0003_turn_events.sql','drizzle/0004_attachments.sql'],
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
   assert.match(await page.locator('main').innerText(),/至少 12 字/)
   await screenshot('setup-360x780',360,780)
   await page.locator('input[name="setupCode"]').fill('wrong-test-code')
   await page.locator('input[name="password"]').fill(password)
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'初次設定'}).click()])
   assert.match(await page.getByRole('alert').innerText(),/一次性設定碼/)
   assert.equal(await page.locator('input[name="password"]').inputValue(),'')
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
   await page.setViewportSize({width:1440,height:900})
   await page.goto(base+'/')
   page.setDefaultTimeout(6000)
   await page.locator('.desktop-nav .connect').click()
   const dialog=page.getByRole('dialog',{name:'連線設定'})
   await dialog.waitFor()
   assert.equal(await dialog.locator('.seat-summary').count(),4)
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:async text=>{window.copied=text}}}))
   await dialog.getByRole('button',{name:'複製 MCP 網址'}).click()
   assert.equal(await page.evaluate(()=>window.copied),resource)
   await dialog.getByRole('button',{name:'複製訂閱指令'}).click()
   assert.match(await page.evaluate(()=>window.copied),/turn\.ready.*check_inbox.*send_message/)

   await dialog.locator('.seat-summary').nth(1).click()
   await dialog.getByRole('textbox',{name:'席位名稱'}).fill('小 雪')
   await dialog.getByRole('button',{name:'琥珀色'}).click()
   await dialog.getByRole('button',{name:'啟用',exact:true}).click()
   await dialog.getByText('小 雪',{exact:true}).waitFor()
   await dialog.locator('.seat-summary').nth(1).click()
   await dialog.getByRole('button',{name:'撤銷授權'}).click()
   await dialog.getByRole('button',{name:'確認撤銷'}).click()
   await dialog.getByText('已撤銷此席授權').waitFor()
   await dialog.getByRole('button',{name:'關閉',exact:true}).click()
   await dialog.waitFor({state:'hidden'})
   await screenshot('notice-360x780',360,780)
   const notice=await page.locator('.write-area>.toast').boundingBox()
   const compose=await page.locator('.compose').boundingBox()
   assert.ok(notice&&notice.y+notice.height<=compose.y)
   await page.locator('.toast').waitFor({state:'hidden'})
   assert.match(await page.locator('.subtitle').innerText(),/Dot 1 未訂閱.*小 雪 未訂閱/)
   assert.equal(await page.locator('.participants .seat').count(),2)
   assert.equal(await page.locator('.participants .seat.amber').count(),1)
   await page.locator('.room-members').click()
   const members=page.locator('.members')
   await members.waitFor()
   assert.equal(await members.locator('.seat').count(),2)
   assert.equal(await members.locator('.seat.amber').count(),1)
   assert.match(await members.innerText(),/小 雪[\s\S]*未訂閱/)
   await screenshot('members-360x780',360,780)
   await page.keyboard.press('Escape')
   await members.waitFor({state:'hidden'})
   const input=page.getByRole('textbox',{name:'撰寫訊息'})
   await input.fill('@小 雪')
   assert.equal(await input.getAttribute('aria-activedescendant'),'mention-dot2')
   await input.press('Enter')
   assert.equal(await input.inputValue(),'@小 雪 ')
   await input.fill('請 @Dot1 和 @小 雪 討論週末讀書會的主題。')
   await page.getByRole('switch',{name:'自動對話'}).click()
   const limit=page.getByLabel('自動對話上限')
   assert.deepEqual(await limit.locator('option').allTextContents(),['3 則','6 則','10 則','20 則'])
   await limit.selectOption('10')
   await page.getByText(/未訂閱，不會自動叫醒/).waitFor()
   const views=[[1440,900],[360,780]]
   const capture=async kind=>{
    for(const [width,height] of views)for(const colorScheme of ['light','dark']){
     await page.emulateMedia({colorScheme})
     await screenshot(kind+'-'+width+'x'+height+'-'+colorScheme,width,height)
    }
   }
   await input.blur()
   await capture('composer')
   await page.locator('.turn-connect').click()
   await dialog.waitFor()
   await capture('seats')
   await dialog.getByRole('button',{name:'關閉',exact:true}).click()
   await dialog.waitFor({state:'hidden'})
   await page.getByRole('button',{name:'傳送',exact:true}).click()
   await page.getByText('第 1 / 10 則').waitFor()
   assert.deepEqual(await page.locator('.mine .bubble .tag').allTextContents(),['@Dot1','@小 雪'])
   await capture('active')
   const send=page.getByRole('button',{name:'傳送',exact:true})
   const draft='請@小雪接著說。'
   await input.fill(draft)
   await page.getByText(/請先停止目前對話/).waitFor()
   assert.ok(await send.isDisabled())
   await input.press('Control+Enter')
   assert.equal(await input.inputValue(),draft)
   await screenshot('conflict-360x780',360,780)
   await input.fill('先記一下：`@Dot1` 和「@小 雪」都是範例。\n> @Dot1')
   assert.ok(await send.isEnabled())
   await send.click()
   await page.locator('.bubble').filter({hasText:'先記一下'}).waitFor()
   assert.equal(await page.locator('.mine .bubble .tag').count(),2)
   assert.ok(await page.getByText('第 1 / 10 則').isVisible())
   await page.setViewportSize({width:780,height:360})
   await input.focus()
   // Drive Chrome's composition buffer. A raw Enter outside an OS IME inserts a newline.
   const composing='中文輸入測試'
   await cdp.send('Input.imeSetComposition',{text:composing,selectionStart:composing.length,selectionEnd:composing.length})
   await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229,bubbles:true})
   await cdp.send('Input.insertText',{text:composing})
   assert.equal(await input.inputValue(),composing)
   assert.equal(await page.locator('.mine .bubble').count(),2)
   await screenshot('landscape-780x360',780,360)
   await input.fill(draft)
   await page.getByRole('button',{name:'停止對話'}).click()
   assert.equal(await input.inputValue(),draft)
   await page.getByText(/請先停止目前對話/).waitFor({state:'hidden'})
   assert.ok(await send.isEnabled())
   await input.fill('')
   await page.getByText(/使用者已停止對話/).waitFor()
   await screenshot('stopped-360x780',360,780)

   await page.setViewportSize({width:1440,height:900})
   const panel=page.locator('.desktop-panel')
   await panel.getByRole('button',{name:'1 輪',exact:true}).click()
   await panel.getByRole('button',{name:'開始測試',exact:true}).click()
   const relay=page.locator('.bubble:has(code)')
   await relay.nth(1).waitFor()
   assert.deepEqual(await relay.locator('strong.tag.luna, strong.tag.milo').allTextContents(),['@Luna','@Milo'])
   const codes=await relay.locator('code').allTextContents()
   assert.match(codes[0],/^\d+$/)
   assert.deepEqual(codes,[codes[0],codes[0]])

   await page.goto(base+'/admin')
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'登出'}).click()])
   assert.equal(page.url(),base+'/admin')
   assert.equal(await page.title(),'管理者登入 · Tusita')
   await screenshot('logout-360x780',360,780)
   assert.deepEqual(blocked,[])
  }finally{await browser.close()}
 })
})
