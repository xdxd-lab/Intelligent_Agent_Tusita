import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {mkdir,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {test} from 'node:test'
import {withLocalWorker} from './local-worker.mjs'

const callback='https://client.invalid/callback'
const setupCode=randomUUID(), password=randomUUID()+randomUUID(), state=randomUUID(), verifier=randomUUID()+randomUUID()
const challenge=createHash('sha256').update(verifier).digest('base64url')
const options={config:'dist/server/wrangler.json',database:'DB',files:['drizzle/0000_rooms.sql','drizzle/0001_seats.sql','drizzle/0002_dialogue.sql','drizzle/0003_turn_events.sql','drizzle/0004_attachments.sql','drizzle/0005_attachment_deletion.sql','drizzle/0006_image_previews.sql','drizzle/0007_inbox_watches.sql','drizzle/0008_continuous_dialogue.sql'],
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
   let rejectUpload=false,rejectSend=false
   const blocked=[],callbacks=[],authorizeOrigins=[]
   // Intercept each browser request, including the second hop of the 303.
   const cdp=await context.newCDPSession(page)
   await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]})
   cdp.on('Fetch.requestPaused',async({requestId,request})=>{
    const url=new URL(request.url)
    if(url.origin===base){
     if((rejectUpload&&url.pathname==='/api/attachments')||(rejectSend&&url.pathname==='/api/send')){
      const error=rejectUpload?'全站附件容量不足，總上限為 128 MiB':'暫時無法使用'
      const responseCode=rejectUpload?413:503
      rejectUpload=rejectSend=false
      return cdp.send('Fetch.fulfillRequest',{requestId,responseCode,responseHeaders:[{name:'Content-Type',value:'application/json'}],
        body:Buffer.from(JSON.stringify({error})).toString('base64')})
     }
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
   const resource=base+'/mcp',scope='chat.read chat.reply'
   const query=new URLSearchParams({client_id:client,redirect_uri:callback,resource,scope,code_challenge_method:'S256',code_challenge:challenge,response_type:'code',state})
   await page.setViewportSize({width:360,height:780})
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'登出'}).click()])
   await page.goto(base+'/oauth/authorize?'+query)
   assert.equal(await page.title(),'管理者登入 · Tusita')
   await screenshot('resume-login',360,780)
   const passwordField=page.locator('input[name="password"]')
   for(const attempt of ['incorrect-password',password]){
    await passwordField.fill(attempt)
    await Promise.all([page.waitForNavigation(),passwordField.press('Enter')])
    if(attempt!==password)await page.getByRole('alert').waitFor()
   }
   assert.equal(page.url(),base+'/oauth/authorize?'+query)
   assert.equal(callbacks.length,0)
   assert.equal(await page.title(),'授權 AI 席位 · Tusita')
   const disclosure=page.getByText(/持續存取.*撤銷.*停用.*30 天未更新/)
   await disclosure.waitFor()
   assert.ok((await disclosure.boundingBox()).y<(await page.getByRole('button',{name:'確認授權'}).boundingBox()).y)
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

   // A local program must pick a seat. The form still allows refusing without one.
   const loopback='http://127.0.0.1:49152/callback'
   const localClient=await (await fetch(base+'/oauth/register',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({redirect_uris:[loopback],token_endpoint_auth_method:'none'})})).json()
   const localQuery=new URLSearchParams({...Object.fromEntries(query),client_id:localClient.client_id,redirect_uri:loopback})
   for(const [width,height] of [[360,780],[780,360],[1440,900]]){
    await page.setViewportSize({width,height})
    await page.goto(base+'/oauth/authorize?'+localQuery)
    await screenshot('consent-local-'+width+'x'+height,width,height)
   }
   const choice=page.getByLabel('選擇席位')
   assert.equal(await choice.inputValue(),'')
   await page.getByRole('button',{name:'確認授權'}).click()
   assert.equal(await choice.evaluate(el=>el.validity.valueMissing),true)
   assert.equal(page.url(),base+'/oauth/authorize?'+localQuery)
   assert.equal(authorizeOrigins.length,0)
   const refusal=page.waitForRequest(request=>request.url().startsWith(loopback))
   await page.getByRole('button',{name:'拒絕授權'}).click()
   assert.equal(new URL((await refusal).url()).searchParams.get('error'),'access_denied')
   assert.equal(blocked.pop(),loopback)
   authorizeOrigins.length=0

   // Only the local consent form is submitted. Its registered .invalid callback is fulfilled above.
   await page.setViewportSize({width:360,height:780})
   await page.goto(base+'/oauth/authorize?'+query)
   assert.equal(await page.getByLabel('選擇席位').inputValue(),'dot1')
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
   assert.equal(token.scope,scope)
   assert.ok(token.access_token&&token.refresh_token)
   await page.setViewportSize({width:1440,height:900})
   await page.goto(base+'/')
   page.setDefaultTimeout(6000)
   await page.locator('.desktop-nav .connect').click()
   const dialog=page.getByRole('dialog',{name:'連線設定'})
   await dialog.waitFor()
   assert.equal(await dialog.locator('.seat-summary').count(),4)
   const progress=dialog.locator('.seat-progress').first()
   assert.deepEqual(await progress.locator('span').allTextContents(),['已授權','未訂閱'])
   const guide=dialog.locator('.setup-guide summary')
   await guide.press('Enter')
   await dialog.getByText(/允許低風險/).waitFor()
   for(const [width,height] of [[360,780],[780,360],[1440,900]])for(const colorScheme of ['light','dark']){
    await page.emulateMedia({colorScheme})
    await page.setViewportSize({width,height})
    await guide.scrollIntoViewIfNeeded()
    await screenshot('guide-'+width+'x'+height+'-'+colorScheme,width,height)
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await dialog.getByRole('button',{name:'複製訂閱指令'}).scrollIntoViewIfNeeded()
    await screenshot('progress-'+width+'x'+height+'-'+colorScheme,width,height)
   }
   await guide.press('Space')
   assert.equal(await dialog.locator('.setup-guide').evaluate(el=>el.open),false)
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
   assert.equal(await page.getByRole('button',{name:'開啟自動對話'}).count(),0)
   // Simulate one webhook subscriber and one polling seat without external callbacks.
   const preview=await context.newPage()
   await preview.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin!==base)return route.abort()
    if(url.pathname!=='/api/state')return route.continue()
    const response=await route.fetch({maxRedirects:0})
    const json=await response.json()
    for(const seat of json.seats??[]){
     seat.subscribed=seat.id==='dot1'
     seat.watching=seat.id==='dot2'
    }
    await route.fulfill({response,json})
   })
   await preview.goto(base+'/')
   await preview.getByText(/Dot 1 已訂閱.*小 雪 監看中/).first().waitFor()
   const field=preview.getByRole('textbox',{name:'撰寫訊息'})
   const suggest=preview.getByRole('button',{name:'開啟自動對話'})
   await field.fill('@Dot1 @Dot 1 @dot3 '+String.fromCharCode(96)+'@小雪'+String.fromCharCode(96))
   assert.equal(await suggest.count(),0)
   await field.fill('@小雪 @Dot1 請討論')
   await suggest.waitFor()
   assert.match(await preview.locator('.turn-status').innerText(),/只會由 小 雪 回覆一次/)
   assert.ok(await preview.getByRole('button',{name:'傳送',exact:true}).isEnabled())
   for(const [width,height] of [[360,780],[780,360],[1440,900]])for(const colorScheme of ['light','dark']){
    await preview.setViewportSize({width,height})
    await preview.emulateMedia({colorScheme})
    await suggest.scrollIntoViewIfNeeded()
    assert.ok(await preview.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(folder)await preview.screenshot({path:join(folder,'suggest-'+width+'x'+height+'-'+colorScheme+'.png'),animations:'disabled'})
   }
   await suggest.press('Enter')
   assert.equal(await preview.getByLabel('自動對話上限').inputValue(),'3')
   assert.equal(await field.inputValue(),'@小雪 @Dot1 請討論')
   await preview.close()
   await page.getByRole('switch',{name:'自動對話'}).click()
   const limit=page.getByLabel('自動對話上限')
   assert.deepEqual(await limit.locator('option').allTextContents(),['3 則','6 則','10 則','20 則','持續'])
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
   // Continuous: explain the limits first, then show the stop time and always keep the stop button in view.
   const everyView=async(kind,part)=>{
    for(const [width,height] of [[360,780],[360,420],[780,360],[1440,900]])for(const colorScheme of ['light','dark']){
     await page.emulateMedia({colorScheme})
     await screenshot(kind+'-'+width+'x'+height+'-'+colorScheme,width,height)
     const box=await part.boundingBox()
     assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width&&box.y+box.height<=height,kind+' '+width+'x'+height)
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
   }
   await input.fill('@Dot1 和 @小 雪 請持續討論讀書會。')
   await page.getByRole('switch',{name:'自動對話'}).click()
   assert.equal(await page.locator('.turn-note').count(),0)
   await limit.selectOption({label:'持續'})
   assert.match(await page.locator('.turn-note').innerText(),/按停止.*100 則.*60 分鐘.*持續使用各 AI 帳號的用量/)
   await everyView('continuous-ready',send)
   await send.click()
   await page.getByText(/^第 1 則 · 最晚 \d\d:\d\d 停$/).waitFor()
   const stop=page.getByRole('button',{name:'停止對話'})
   await everyView('continuous-active',stop)
   await page.setViewportSize({width:360,height:780})
   assert.ok(await page.locator('.turn-live span').last().evaluate(el=>el.scrollWidth<=el.clientWidth),'seat name is not cut off')
   await stop.click()
   await page.getByText(/使用者已停止對話 · 共 0 則/).waitFor()
   assert.equal(await page.getByRole('switch',{name:'自動對話'}).getAttribute('aria-checked'),'false')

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
   await input.fill('讀書會資料')
   const picker=page.locator('.compose input[type=file]')
   rejectUpload=true
   await picker.setInputFiles({name:'筆記.md',mimeType:'text/plain',buffer:Buffer.from('本機附件測試')})
   await page.locator('.file-chip.failed').getByText(/全站附件容量不足/).waitFor()
   assert.equal(await input.inputValue(),'讀書會資料')
   assert.ok(await send.isDisabled())
   await screenshot('files-full-360x780',360,780)
   await page.getByRole('button',{name:'重試上傳 筆記.md'}).click()
   await page.locator('.file-chip').getByText(/已上傳/).waitFor()
   await input.evaluate(async el=>{
     const transfer=new DataTransfer()
     const image=await (await fetch('/cast/mint-head-256.webp')).blob()
     transfer.items.add(new File([image],'封面.webp',{type:'image/webp'}))
     el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
     const drop=new DataTransfer()
     drop.items.add(new File(['test'],'移除.txt',{type:'text/plain'}))
     el.dispatchEvent(new DragEvent('drop',{dataTransfer:drop,bubbles:true,cancelable:true}))
   })
   await page.locator('.file-chip').getByText(/已上傳/).nth(2).waitFor()
   const removed=page.waitForResponse(r=>r.request().method()==='DELETE'&&r.url().includes('/api/attachments/'))
   await page.getByRole('button',{name:'移除 移除.txt'}).press('Enter')
   assert.equal((await removed).status(),204)
   assert.equal(await page.locator('.file-chip').count(),2)
   await capture('files-draft')
   assert.ok(await page.locator('.file-tray').evaluate(el=>el.scrollWidth<=el.clientWidth))
   await input.focus()
   await screenshot('files-landscape',780,360)
   rejectSend=true
   await send.click()
   await page.locator('.write-error').getByText(/草稿已保留/).waitFor()
   assert.equal(await input.inputValue(),'讀書會資料')
   assert.equal(await page.locator('.file-chip').count(),2)
   await page.locator('.write-error button').click()
   await page.locator('.file-card').nth(1).waitFor()
   assert.equal(await page.locator('.file-chip').count(),0)
   await page.locator('.file-thumb img').evaluate(img=>img.decode())
   await capture('files-message')
   await page.getByRole('button',{name:'放大 封面.webp'}).press('Enter')
   await page.getByRole('dialog',{name:'圖片預覽'}).waitFor()
   await screenshot('files-preview-360x780',360,780)
   await page.keyboard.press('Escape')
   await page.getByRole('dialog',{name:'圖片預覽'}).waitFor({state:'hidden'})
   await picker.setInputFiles({name:'附件限定.txt',mimeType:'text/plain',buffer:Buffer.from('沒有文字')})
   await page.locator('.file-chip').getByText(/已上傳/).waitFor()
   await send.click()
   await page.getByRole('link',{name:/下載 附件限定/}).waitFor()
   // Exercise the browser-generated preview path using only local fixture bytes.
   const imageData=await page.evaluate(async()=>{
    const make=async(width,height,alpha=false,quality)=>{
     const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height
     const ctx=canvas.getContext('2d'),pixels=ctx.createImageData(width,height);let seed=0x12345678
     for(let i=0;i<pixels.data.length;i+=4){seed=(Math.imul(seed,1664525)+1013904223)>>>0
      pixels.data[i]=seed>>>24;pixels.data[i+1]=(seed>>>16)&255;pixels.data[i+2]=(seed>>>8)&255
      pixels.data[i+3]=alpha&&((i/4)%width<width/2)?0:255}
     ctx.putImageData(pixels,0,0)
     const blob=await new Promise(resolve=>canvas.toBlob(resolve,quality===undefined?'image/png':'image/jpeg',quality))
     if(!blob)throw Error('fixture encoding failed')
     const bytes=new Uint8Array(await blob.arrayBuffer())
     if(bytes.length<=512*1024||bytes.length>4*1024*1024)throw Error(`fixture size ${width}x${height}: ${bytes.length}`)
     let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768))
     return {width,height,data:btoa(binary)}
    }
    return {exif:await make(1500,1000,false,.92),transparent:await make(1050,650,true),
     long:await make(160,5000),large:await make(1100,900)}
   })
   const fixtures={}
   for(const [key,item] of Object.entries(imageData))fixtures[key]={width:item.width,height:item.height,buffer:Buffer.from(item.data,'base64')}
   const exif=Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000','hex')
   fixtures.exif.buffer=Buffer.concat([fixtures.exif.buffer.subarray(0,2),Buffer.from([0xff,0xe1,0x00,0x22]),exif,fixtures.exif.buffer.subarray(2)])
   const imageFiles=[
    {name:'直式方向.jpg',mimeType:'image/jpeg',buffer:fixtures.exif.buffer},
    {name:'透明白底.png',mimeType:'image/png',buffer:fixtures.transparent.buffer},
    {name:'極長截圖.png',mimeType:'image/png',buffer:fixtures.long.buffer},
    {name:'大型截圖.png',mimeType:'image/png',buffer:fixtures.large.buffer}
   ]
   for(const f of imageFiles)assert.ok(f.buffer.length>512*1024&&f.buffer.length<=4*1024*1024,f.name+' byte bounds')
   await input.fill('四張大圖縮圖驗收')
   await picker.setInputFiles(imageFiles)
   await page.waitForFunction(()=>document.querySelectorAll('.file-chip small').length===4&&
    [...document.querySelectorAll('.file-chip small')].every(el=>el.textContent.includes('已上傳')),undefined,{timeout:60000})
   assert.equal(await page.getByText(/AI 用縮小版/).count(),4)
   await capture('large-images-draft')
   await send.click()
   const imageRow=page.locator('article').filter({hasText:'四張大圖縮圖驗收'})
   await imageRow.locator('.file-card').nth(3).waitFor({timeout:60000})
   const imageLinks=imageRow.locator('.file-card>a'),imageInfo=[]
   assert.equal(await imageLinks.count(),4)
   for(let i=0;i<imageFiles.length;i++){
    const href=await imageLinks.nth(i).getAttribute('href')
    const downloaded=Buffer.from(await (await page.request.get(new URL(href,base).href)).body())
    assert.deepEqual(downloaded,imageFiles[i].buffer,imageFiles[i].name+' original bytes')
    const fixture=fixtures[Object.keys(fixtures)[i]]
    imageInfo.push({id:href.split('/').at(-1),name:imageFiles[i].name,size:imageFiles[i].buffer.length,width:fixture.width,height:fixture.height})
   }
   await capture('large-images-message')
   const mcpCall=async(name,args)=>{
    const response=await fetch(base+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+token.access_token,
     'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{name,arguments:args}})})
    assert.equal(response.status,200);return response.json()
   }
   for(const file of imageInfo){
    const parts=(await mcpCall('read_attachment',{id:file.id})).result?.content??[]
    const preview=parts.find(part=>part.type==='image'&&part.mimeType==='image/jpeg')
    assert.ok(preview,file.name+' MCP JPEG')
    const decoded=await page.evaluate(async data=>{
     const image=new Image();image.src='data:image/jpeg;base64,'+data;await image.decode()
     const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight
     const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0)
     return {width:image.naturalWidth,height:image.naturalHeight,bytes:atob(data).length,
      pixel:[...ctx.getImageData(100,100,1,1).data]}
    },preview.data)
    assert.ok(decoded.bytes>0&&decoded.bytes<=512*1024,file.name+' preview <=512 KiB')
    assert.ok(Math.max(decoded.width,decoded.height)<=1568,file.name+' preview long edge <=1568')
    const orientedWidth=file.name==='直式方向.jpg'?file.height:file.width
    const orientedHeight=file.name==='直式方向.jpg'?file.width:file.height
    assert.ok(Math.abs(decoded.width/decoded.height-orientedWidth/orientedHeight)<0.005,file.name+' preview aspect ratio')
    if(file.name==='直式方向.jpg')assert.ok(decoded.height>decoded.width,'EXIF orientation 6 must produce portrait preview')
    if(file.name==='透明白底.png')assert.ok(decoded.pixel.slice(0,3).every(channel=>channel>235),'transparent pixels must render on white')
    const text=parts.filter(part=>part.type==='text').map(part=>part.text).join('\\n')
    assert.match(text,/縮小版/)
    assert.ok(text.includes(String(file.width))&&text.includes(String(file.height)),file.name+' original dimensions')
    assert.ok(text.includes(String(file.size)),file.name+' original byte size')
   }
   // Oversized PDF and text show the hint while remaining sendable.
   await input.fill('超限檔案仍可送出')
   await picker.setInputFiles([
    {name:'大型文件.pdf',mimeType:'application/pdf',buffer:Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.alloc(600*1024,0x20)])},
    {name:'大型文字.txt',mimeType:'text/plain',buffer:Buffer.alloc(600*1024,0x61)}
   ])
   await page.getByText('AI 讀不到這個檔案，仍可下載').nth(1).waitFor({timeout:60000})
   assert.equal(await page.getByText('AI 讀不到這個檔案，仍可下載').count(),2)
   assert.ok(await send.isEnabled())
   await capture('oversize-hints')
   for(const colorScheme of ['light','dark']){
    await page.setViewportSize({width:780,height:360});await page.emulateMedia({colorScheme})
    await page.getByText('AI 讀不到這個檔案，仍可下載').first().scrollIntoViewIfNeeded()
    await screenshot('oversize-hints-780x360-'+colorScheme,780,360)
   }
   await send.click()
   await page.locator('article').filter({hasText:'超限檔案仍可送出'}).locator('.file-card').nth(1).waitFor()
   await capture('oversize-nonimage-message')
   // Force Canvas preview encoding to fail; the original attachment must still send.
   await input.fill('縮圖失敗仍可送出')
   await page.evaluate(()=>{window.__tusitaOriginalToBlob=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(callback){callback(null)}})
   await picker.setInputFiles({name:'預覽失敗.png',mimeType:'image/png',buffer:fixtures.large.buffer})
   await page.getByText('AI 讀不到這個檔案，仍可下載').waitFor({timeout:60000})
   assert.ok(await send.isEnabled())
   await capture('preview-failure-hint')
   for(const colorScheme of ['light','dark']){
    await page.setViewportSize({width:780,height:360});await page.emulateMedia({colorScheme})
    await page.getByText('AI 讀不到這個檔案，仍可下載').scrollIntoViewIfNeeded()
    await screenshot('preview-failure-hint-780x360-'+colorScheme,780,360)
   }
   await send.click()
   await page.locator('article').filter({hasText:'縮圖失敗仍可送出'}).locator('.file-card').waitFor()
   await page.evaluate(()=>{HTMLCanvasElement.prototype.toBlob=window.__tusitaOriginalToBlob;delete window.__tusitaOriginalToBlob})
   await page.setViewportSize({width:1440,height:900})
   await page.getByRole('button',{name:'匯出對話'}).click()
   await page.getByText(/JSON 只含附件資訊/).waitFor()
   const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'下載 JSON'}).click()])
   const exported=JSON.parse(await readFile(await download.path(),'utf8'))
   const files=exported.messages.find(m=>m.body==='讀書會資料').attachments
   assert.deepEqual(files.map(f=>f.name),['筆記.md','封面.webp'])
   for(const file of files)assert.deepEqual(Object.keys(file).sort(),['id','mime','name','size'])
   const observer=await context.newPage()
   await observer.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
   await observer.goto(base+'/')
   await observer.getByRole('button',{name:'放大 封面.webp'}).click()
   await observer.getByRole('dialog',{name:'圖片預覽'}).waitFor()
   await page.bringToFront()
   await page.setViewportSize({width:360,height:780})
   const row=page.locator('article').filter({hasText:'讀書會資料'})
   await row.locator('.touch-options').click()
   const info=page.getByRole('dialog',{name:'訊息詳情'})
   const discard=info.getByRole('button',{name:'刪除附件 封面.webp'})
   await discard.click()
   await info.getByRole('button',{name:'取消',exact:true}).click()
   await discard.press('Enter')
   const confirm=info.getByRole('button',{name:'確認刪除'})
   await confirm.scrollIntoViewIfNeeded()
   await capture('delete-confirm')
   await page.setViewportSize({width:780,height:360})
   await confirm.evaluate(el=>el.closest('.file-delete').scrollIntoView({block:'center'}))
   await confirm.click({trial:true})
   await screenshot('delete-confirm-landscape',780,360)
   await page.setViewportSize({width:360,height:780})
   await confirm.click()
   await info.getByText('附件已刪除').waitFor()
   await page.keyboard.press('Escape')
   await row.getByText('附件已刪除').waitFor()
   await row.getByRole('link',{name:/下載 筆記/}).waitFor()
   for(const [width,height] of views)for(const colorScheme of ['light','dark']){
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme})
    await row.locator('.file-deleted').evaluate(el=>el.scrollIntoView({block:'center'}))
    await screenshot('deleted-'+width+'x'+height+'-'+colorScheme,width,height)
   }
   await observer.bringToFront()
   await observer.getByText('附件已刪除').waitFor({timeout:8000})
   assert.equal(await observer.getByRole('dialog',{name:'圖片預覽'}).count(),0)
   assert.equal(await observer.getByRole('link',{name:/下載 封面/}).count(),0)
   await observer.close()
   await page.setViewportSize({width:360,height:780})


   await page.goto(base+'/admin')
   await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'登出'}).click()])
   assert.equal(page.url(),base+'/admin')
   assert.equal(await page.title(),'管理者登入 · Tusita')
   await screenshot('logout-360x780',360,780)
   assert.deepEqual(blocked,[])
  }finally{await browser.close()}
 })
})
