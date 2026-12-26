import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readdirSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {test} from 'node:test'
import {withLocalWorker} from './local-worker.mjs'

const setupCode=randomUUID(),password=randomUUID()+randomUUID()
const options={config:'dist/server/wrangler.json',database:'DB',
  files:readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort().map(f=>'drizzle/'+f),
  vars:['TUSITA_ADMIN_LOGIN:1','TUSITA_SETUP_CODE:'+setupCode],
  ready:async base=>(await fetch(base+'/api/ping',{redirect:'error',signal:AbortSignal.timeout(2000)})).ok}
const text='有新版本，請重新整理'

test('an open tab offers a reload after the site changes, and never reloads by itself',async()=>{
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
  const folder=process.env.TUSITA_SCREENSHOTS
  if(folder)await mkdir(folder,{recursive:true})
  await withLocalWorker(options,async base=>{
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true})
    try{
      const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-TW',reducedMotion:'reduce'})
      for(const [path,data] of [['setup',{setupCode,password}],['login',{password}]])
        assert.equal((await context.request.post(base+'/api/admin/'+path,{headers:{origin:base},data})).status(),200)
      assert.equal((await context.request.post(base+'/api/seats',{headers:{origin:base},data:{id:'dot1',enabled:true}})).status(),200)

      // Undefined leaves the real answer alone. Anything else replaces the build it reports.
      let build,pings=0,held
      await context.route('**/api/ping',async route=>{
        const response=await route.fetch(),body=await response.json()
        await route.fulfill({response,json:build===undefined?body:{...body,build}})
        pings++
      })
      await context.route('**/api/attachments?*',async route=>{
        if(route.request().url().includes('slow'))await held?.promise
        await route.continue().catch(()=>{})
      })
      const page=await context.newPage()
      const errors=[]
      page.on('pageerror',error=>errors.push(error.message))
      const notice=page.locator('.update'),field=page.locator('#message-field'),dialog=page.locator('dialog.modal-update')
      const load=async()=>{
        await page.goto(base)
        await page.locator('.nav-room').first().waitFor()
        await page.evaluate(()=>{window.stayed=true})
      }
      const stayed=()=>page.evaluate(()=>window.stayed===true)
      // Returning to the foreground sends the existing ping at once.
      const back=async value=>{
        build=value
        const seen=pings
        await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
        while(pings===seen)await page.waitForTimeout(20)
        await page.waitForTimeout(100)
      }
      const shot=async(label,width,height,colorScheme='light')=>{
        await page.setViewportSize({width,height})
        await page.emulateMedia({colorScheme})
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' overflows')
        if(folder)await page.screenshot({path:join(folder,label+'-'+width+'x'+height+'-'+colorScheme+'.png'),animations:'disabled'})
      }

      const response=await page.goto(base)
      assert.doesNotMatch(response.headers()['cache-control']??'',/s-maxage|immutable|max-age=[1-9]/,'a reload must fetch the current page')
      await load()
      assert.match((await (await fetch(base+'/api/ping')).json()).build,/^[0-9a-f]{16}$/)
      await back()
      assert.equal(await notice.count(),0,'the same build must stay quiet')
      for(const bad of [null,'',7,'dev','0'.repeat(15),'<b>0000000000000'])  {
        await back(bad)
        assert.equal(await notice.count(),0,'invalid build '+bad)
      }

      await page.evaluate(()=>{
        window.announced=[]
        const status=document.querySelector('main>div>[role=status]')
        new MutationObserver(()=>window.announced.push(status.textContent)).observe(status,{childList:true,characterData:true,subtree:true})
      })
      await back('1'.repeat(16))
      await notice.waitFor()
      await back('1'.repeat(16))
      await page.locator('.nav-room').nth(1).click()
      await page.waitForTimeout(500)
      await page.locator('.nav-room').first().click()
      assert.deepEqual(await page.evaluate(()=>window.announced),[text],'announced once')
      assert.ok(await stayed())

      for(const [width,height] of [[360,780],[780,360],[780,210],[1440,900]])for(const scheme of ['light','dark']){
        await shot('notice',width,height,scheme)
        const [bar,input]=[await notice.boundingBox(),await page.locator('.compose').boundingBox()]
        assert.ok(bar.y>=0&&bar.y+bar.height<=input.y&&input.y+input.height<=height,'composer covered at '+width+'x'+height)
        for(const button of await notice.getByRole('button').all()){
          const box=await button.boundingBox()
          assert.ok(box.height>=(width<=780?44:36),'small button '+box.height)
        }
      }

      // Going offline hides it. A reload would lose the page.
      await context.setOffline(true)
      await notice.waitFor({state:'detached'})
      await context.setOffline(false)
      await notice.waitFor({timeout:15000})

      await notice.getByRole('button',{name:'關閉更新提示'}).click()
      await back('1'.repeat(16))
      assert.equal(await notice.count(),0,'a dismissed build stays quiet')
      await back('2'.repeat(16))
      await notice.waitFor()

      // A draft, a finished file and a file in transfer are each named before anything is lost.
      held=Promise.withResolvers()
      await field.fill('還沒送出的草稿')
      const picker=page.locator('.write-area input[type=file]')
      await picker.setInputFiles({name:'done.txt',mimeType:'text/plain',buffer:Buffer.from('ok')})
      await page.getByText('已上傳').waitFor()
      await picker.setInputFiles({name:'slow.txt',mimeType:'text/plain',buffer:Buffer.from('ok')})
      await page.getByText('上傳中').waitFor()
      const refresh=notice.getByRole('button',{name:'重新整理',exact:true})
      await refresh.click()
      await dialog.waitFor()
      const lost=await dialog.innerText()
      for(const part of ['草稿或引用','交流大廳','待傳送附件 1 個','上傳中的檔案 1 個'])assert.ok(lost.includes(part),part)
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),'先不要')
      for(const [width,height] of [[360,780],[780,360],[1440,900]])for(const scheme of ['light','dark'])await shot('confirm',width,height,scheme)
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'detached'})
      await refresh.click()
      await dialog.getByRole('button',{name:'先不要'}).click()
      await dialog.waitFor({state:'detached'})
      assert.ok(await stayed())
      assert.equal(await field.inputValue(),'還沒送出的草稿')
      assert.equal(await page.locator('.file-chip').count(),2)
      await refresh.click()
      build=undefined
      await Promise.all([page.waitForEvent('load'),dialog.getByRole('button',{name:'清除並重新整理'}).click()])
      held.resolve()
      assert.equal(await stayed(),false)
      await page.locator('.nav-room').first().waitFor()

      // Nothing to lose reloads directly.
      await load()
      await back('3'.repeat(16))
      build=undefined
      await Promise.all([page.waitForEvent('load'),refresh.click()])
      assert.equal(await stayed(),false)
      await page.locator('.nav-room').first().waitFor()
      await back()
      assert.equal(await notice.count(),0)

      // A tab left in the foreground learns from the existing 30 second ping.
      await page.clock.install()
      await load()
      await page.clock.runFor(1000)
      build='4'.repeat(16)
      await page.clock.runFor(31000)
      await notice.waitFor()
      assert.ok(await stayed())
      assert.deepEqual(errors,[])
    }finally{await browser.close()}
  })
})
