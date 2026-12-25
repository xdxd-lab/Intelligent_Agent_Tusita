import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {withLocalWorker} from './local-worker.mjs'

const options={
  config:'dist/server/wrangler.json',database:'DB',files:['drizzle/0000_rooms.sql'],
  ready:async base=>(await fetch(base+'/api/ping',{redirect:'error',signal:AbortSignal.timeout(2000)})).ok
}

async function views(page,stage){
  const folder=process.env.TUSITA_SCREENSHOTS
  for(const [width,height] of [[1440,900],[360,780]]){
    await page.setViewportSize({width,height})
    for(const colorScheme of ['light','dark']){
      await page.emulateMedia({colorScheme})
      await page.waitForFunction(theme=>getComputedStyle(document.documentElement).colorScheme.includes(theme),colorScheme)
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      assert.ok(await page.evaluate(()=>[document.documentElement,document.querySelector('.thread')].every(el=>el.scrollWidth<=el.clientWidth)))
      if(stage!=='restored'){
        const box=await page.locator('.reply-retry').boundingBox()
        const area=await page.locator('.thread').boundingBox()
        assert.ok(box.height>=44 && box.y>=area.y-1 && box.y+box.height<=area.y+area.height+1,stage)
      }
      if(folder)await page.screenshot({path:join(folder,width+'-'+colorScheme+'-'+stage+'.png'),animations:'disabled'})
    }
  }
  await page.setViewportSize({width:1440,height:900})
}

export async function checkReplyUI({db,request,outbound}){
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
  await withLocalWorker(options,async base=>{
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true})
    try{
      const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-TW',reducedMotion:'reduce'})
      const sends=[]
      let hold,offline=false,loseSend=false
      // Wrangler serves the real production UI. Use the HTTP fallback to exercise the
      // instrumented Worker with an isolated D1 trigger and no real webhook traffic.
      await context.addInitScript(()=>{window.WebSocket=undefined})
      await context.route('**/*',async route=>{
        const req=route.request()
        const url=new URL(req.url())
        if(url.origin!==base)return route.abort()
        if(!url.pathname.startsWith('/api/'))return route.continue()
        if(offline)return route.abort()
        if(url.pathname==='/api/send'){
          sends.push(req.postDataJSON())
          if(loseSend)return route.abort()
          if(hold)await hold.promise
        }
        const result=await request(url.pathname+url.search,req.method(),req.postData()??undefined)
        await route.fulfill({status:result.status,contentType:'application/json',body:await result.text()})
      })
      const fail=()=>db.prepare(`CREATE TRIGGER skip_reply BEFORE INSERT ON messages
        WHEN NEW.event LIKE 'reply:%' BEGIN SELECT RAISE(IGNORE); END`).run()
      await fail()
      const page=await context.newPage()
      const send=async text=>{
        await page.locator('#message-field').fill(text)
        await page.getByRole('button',{name:'傳送',exact:true}).click()
      }
      const button=page.locator('.reply-retry')
      const ready=tab=>tab.locator('.reply-retry:enabled').waitFor({timeout:12000})
      await page.goto(base)
      await send('@Luna @Dot 請幫我核對這則訊息')
      const original=page.locator('.mine').filter({hasText:'請幫我核對這則訊息'})
      await original.waitFor()
      const id=await original.getAttribute('data-msg')
      assert.equal(await button.count(),0)
      await ready(page)
      assert.equal(await button.innerText(),'回覆失敗，重試')
      assert.ok((await button.getAttribute('aria-label')).includes('#'+id))
      assert.equal(outbound.length,1)
      await views(page,'failed')
      await page.reload()
      await ready(page)
      await page.locator('.desktop-nav .nav-bot').first().click()
      await page.locator('.dm-status').waitFor()
      assert.equal(await button.count(),0)
      await page.locator('.desktop-nav .nav-room').filter({hasText:'交流大廳'}).click()
      await ready(page)
      offline=true
      await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
      await page.locator('.reply-retry:disabled').waitFor()
      offline=false
      await page.evaluate(()=>window.dispatchEvent(new Event('online')))
      await ready(page)
      hold=Promise.withResolvers()
      await original.focus()
      await page.keyboard.press('ArrowLeft')
      assert.ok(await button.evaluate(el=>el===document.activeElement))
      await button.evaluate(el=>{el.click();el.click()})
      assert.ok(await original.evaluate(el=>el===document.activeElement))
      await page.locator('.reply-retry:disabled').waitFor()
      assert.match(await button.innerText(),/重試中/)
      await views(page,'pending')
      hold.resolve()
      await ready(page)
      assert.equal(sends.length,2)
      assert.equal(outbound.length,1)
      const other=await context.newPage()
      await other.goto(base)
      await ready(other)
      await db.prepare('DROP TRIGGER skip_reply').run()
      hold=Promise.withResolvers()
      await Promise.all([button.click(),other.locator('.reply-retry').click()])
      await Promise.all([page,other].map(tab=>tab.locator('.reply-retry:disabled').waitFor()))
      hold.resolve()
      for(const tab of [page,other]){
        await tab.getByText('已收到 #'+id+'，內容有',{exact:false}).waitFor({timeout:10000})
        assert.equal(await tab.locator('.reply-retry').count(),0)
      }
      assert.equal(sends.length,4)
      for(const attempt of sends)assert.deepEqual(attempt,sends[0])
      assert.equal((await db.prepare("SELECT count(*) AS n FROM messages WHERE event IN (?,?)")
        .bind('user:'+sends[0].key,'reply:'+id).first()).n,2)
      assert.equal(outbound.length,1)
      await views(page,'restored')
      await fail()
      await send('@Milo '+('這是一則用來確認手機換行與閱讀位置的長訊息。'.repeat(36)))
      await ready(page)
      await views(page,'long')
      await ready(other)
      await page.getByRole('button',{name:'搜尋訊息'}).click()
      await page.getByLabel('搜尋已載入的訊息').fill('請幫我核對')
      await original.locator('mark').waitFor()
      await page.getByRole('button',{name:'關閉搜尋'}).click()
      const quote=original.getByRole('button',{name:'引用訊息'})
      await original.locator('.message').hover()
      await quote.click({timeout:4000})
      await page.locator('.draft-quote').waitFor()
      await page.locator('#message-field').fill('尚未送出的草稿')
      await page.locator('.thread').evaluate(el=>{el.scrollTop=0})
      await page.locator('.jump').waitFor()
      const top=async()=>(await original.boundingBox()).y
      const before=await top()
      await db.prepare('DROP TRIGGER skip_reply').run()
      await other.locator('.reply-retry').click()
      await button.waitFor({state:'detached',timeout:10000})
      await page.locator('.jump').filter({hasText:'1 則新訊息'}).waitFor()
      assert.ok(Math.abs(await top()-before)<2)
      assert.equal(await page.locator('#message-field').inputValue(),'尚未送出的草稿')
      assert.ok(await page.locator('.draft-quote').isVisible())
      await page.getByRole('button',{name:'取消引用'}).click()

      // A failed original POST still belongs to the composer, not to a stored row.
      loseSend=true
      await send('這次保留草稿')
      await page.getByText('尚未確認送達，草稿已保留。').waitFor()
      assert.equal(await button.count(),0)
      loseSend=false
      await page.locator('.write-error button').click()
      await page.locator('.mine').filter({hasText:'這次保留草稿'}).waitFor()
      assert.deepEqual(sends.at(-1),sends.at(-2))
      assert.equal(outbound.length,1)
    }finally{await browser.close()}
  })
}
