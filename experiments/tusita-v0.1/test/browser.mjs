// Optional, entirely local. CHROME_PATH may point to a system Chromium executable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { digest, secret } from '../src/store.mjs'
import { callback } from './fixture.mjs'

const browser = await chromium.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
const errors = []
async function local(demo, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'tusita-ui-'))
  const child = spawn(process.execPath, ['src/main.mjs', ...(demo ? ['--demo'] : [])], {
    env: { ...process.env, PORT: '0', TUSITA_DATA: dir, TUSITA_ORIGIN: '', TUSITA_REDIRECTS: callback },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const page = await browser.newPage({ locale: 'zh-TW', viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  page.on('pageerror', err => errors.push(err.message))
  try {
    const first = (await lines.next()).value
    const second = (await lines.next()).value
    const url = /http:\/\/127\.0\.0\.1:\d+/.exec(demo ? second : first)?.[0]
    assert.ok(url)
    await page.route('**/*', route => {
      const request = route.request().url()
      if (request.startsWith(url + '/')) return route.continue()
      if (request.startsWith(callback + '?')) return route.fulfill({ body: 'local callback' })
      return route.abort()
    })
    await fn(page, url, second.split(' ').at(-1))
  } finally {
    await page.close()
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close')
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
      await closed
      clearTimeout(timer)
    }
    rmSync(dir, { recursive: true, force: true })
  }
}

async function size(page, width, height) {
  await page.setViewportSize({ width, height })
  await page.waitForFunction(() => Math.round(visualViewport.height) ===
    parseInt(document.documentElement.style.getPropertyValue('--height')))
  assert.ok(await page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect()
    return document.documentElement.scrollWidth <= innerWidth && rect('send').right <= innerWidth &&
      rect('send').bottom <= innerHeight && rect('history').height > 30 && rect('messages').right <= innerWidth
  }), 'composer and messages must fit ' + width + 'x' + height)
}

async function mockChat(page, origin, demoLink) {
  assert.ok(demoLink.startsWith(origin + '/#demo='))
  await page.goto(demoLink)
  await page.getByText(/收到的都是「月光」/).waitFor()
  await page.getByText('已完成').waitFor()
  const text = page.locator('#text')
  for (const [w,h] of [[1440,900],[360,760],[800,360],[800,218],[320,568],[1280,800]]) await size(page,w,h)
  await page.click('#theme')
  await size(page,1280,800)
  await size(page,360,760)
  await page.click('#members')
  await page.click('#settings')
  await page.getByText('模擬連線').waitFor()
  await page.click('#close')
  await page.click('#at1')
  await text.pressSequentially('ping')
  await page.click('#send')
  await page.getByText(/Pong！/).waitFor()
  await page.click('#at2')
  await page.setInputFiles('#file', {
    name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  })
  await page.click('#send')
  await page.getByText(/1 個附件/).waitFor()
  assert.equal(await page.locator('article img').evaluate(img => img.naturalWidth), 1)
  await text.fill('中文輸入草稿')
  await text.dispatchEvent('compositionstart')
  await text.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' })
  await text.dispatchEvent('compositionend')
  await delay(200)
  assert.equal(await page.locator('article').count(), 8)
  await page.click('#menu')
  await page.click('#create')
  await page.fill('#content input', '測試主題')
  await page.click('#content button')
  await page.locator('#topicName').filter({ hasText: '測試主題' }).waitFor()
  assert.equal(await text.inputValue(), '')
  await text.fill('<img src="x" onerror="alert(1)">')
  await text.press('Enter')
  await page.locator('.bubble').filter({ hasText: '<img' }).waitFor()
  assert.equal(await page.locator('article img').count(), 0)
  await page.click('#menu')
  await page.locator('#topics button').first().click()
  assert.equal(await text.inputValue(), '中文輸入草稿')
  await page.click('#relay')
  await page.locator('.choice').nth(1).click()
  await page.click('#send')
  await page.locator('article').nth(11).waitFor()
  assert.match(await page.locator('article').last().innerText(), /Dot 2/)
  await page.click('#find')
  await page.fill('#search','Pong')
  assert.equal(await page.innerText('#matches'), '1 則')
  await page.click('#clear')
  await size(page,1380,800)
  const download = page.waitForEvent('download')
  await page.click('#download')
  const stream = await (await download).createReadStream()
  let output = ''
  stream.setEncoding('utf8')
  for await (const chunk of stream) output += chunk
  assert.ok(output.includes('Pong'))
  console.log('PASS · 8 viewport/theme cases, demo relay, attachment, IME events, drafts, plain text, search and export')
}

async function ownerChat(page, origin, pass) {
  await page.goto(origin)
  await page.fill('#password', pass)
  await page.click('#login button')
  await page.getByText('即時連線').waitFor()
  assert.equal(await page.isVisible('#at2'), false)
  await page.click('#settings')
  await page.getByText('啟用第二席').click()
  await page.locator('#at2').waitFor()
  await page.click('#close')
  await page.click('#at1')
  await page.click('#send')
  await page.click('#runs button')
  await page.getByText('已停止', { exact: true }).waitFor()

  const reg = await page.request.post(origin + '/oauth/register', {
    data: { redirect_uris: [callback], token_endpoint_auth_method: 'none' }
  })
  const { client_id } = await reg.json()
  const verifier = secret(), state = secret(), resource = origin + '/mcp'
  const params = new URLSearchParams({
    client_id, response_type: 'code', redirect_uri: callback, scope: 'chat.read chat.reply', resource, state,
    code_challenge_method: 'S256', code_challenge: digest(verifier)
  })
  await page.goto(origin + '/oauth/authorize?' + params)
  await page.selectOption('select','dot2')
  await page.click('#content .primary')
  await page.waitForURL(callback + '*')
  const redirect = new URL(page.url())
  assert.equal(redirect.searchParams.get('state'), state)
  const response = await page.request.post(origin + '/oauth/token', {
    form: { client_id, code_verifier: verifier, grant_type: 'authorization_code', resource,
      redirect_uri: callback, code: redirect.searchParams.get('code') }
  })
  const token = (await response.json()).access_token
  assert.ok(token)
  const result = await page.request.post(resource, {
    headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream' },
    data: { method: 'tools/call', params: { name: 'get_profile', arguments: {} }, id: 1, jsonrpc: '2.0' }
  })
  assert.equal((await result.json()).result.structuredContent.name, 'dot2')
  await page.goto(origin)
  await page.click('#logout')
  await page.locator('#gate').waitFor()
  console.log('PASS · login, seat selection, stop, browser consent, local callback, MCP profile and logout')
}
try {
  await local(true, mockChat)
  await local(false, ownerChat)
  assert.deepEqual(errors, [])
} finally { await browser.close() }
