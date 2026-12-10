// End-to-end test of the browser extension: the built app (npm run build first)
// plus a real Chrome with the extension loaded, saving real pages.
//
//   node tests/e2e/extension.mjs
//   CHROME=/path/to/chrome node tests/e2e/extension.mjs
//
// Chrome no longer accepts --load-extension, so the extension is loaded through
// the DevTools protocol (Extensions.loadUnpacked), which needs a pipe connection;
// a tiny client for that is below. Needs network access. The app under test listens on
// RM_CONNECTOR_PORT (23129 by default, so a copy of Mike's Shelf you are running is left
// alone) and the test's copy of the extension is pointed there. The pairing dialog is
// answered automatically. Screenshots go to test-results/.
import { _electron as electron } from 'playwright-core'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const shots = join(root, 'test-results')
mkdirSync(shots, { recursive: true })
const base = mkdtempSync(join(process.env.RM_TEST_TMP || tmpdir(), 'rm-ext-e2e-'))
const step = (s) => console.log(`- ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function until(what, fn, timeout = 60000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`)
}

// ---------- the app ----------

const port = process.env.RM_CONNECTOR_PORT || '23129'
const app = await electron.launch({
  executablePath: process.env.RM_APP_EXECUTABLE || join(root, 'node_modules/.bin/electron'),
  args: process.env.RM_APP_EXECUTABLE ? [] : [join(root, 'out/main/index.js')],
  env: { ...process.env, RM_CONNECTOR_PORT: port, RM_DATA_DIR: join(base, 'app'), ELECTRON_ENABLE_LOGGING: '0' }
})
const win = await app.firstWindow()
await win.waitForSelector('.app')
const api = (fn, ...args) => win.evaluate(([fn, args]) => window.api[fn](...args), [fn, args])
// Answer the "Let your browser save papers?" dialog, and don't open a file manager.
await app.evaluate(({ dialog, shell }) => {
  globalThis.__asked = []
  dialog.showMessageBox = async (...args) => {
    globalThis.__asked.push(args.at(-1).message)
    return { response: 0, checkboxChecked: false }
  }
  shell.openPath = async () => ''
})
const status = await api('connectorStatus')
assert.ok(status.listening, `connector not listening: ${status.error}`)
const appExtension = await api('showExtensionFolder')
// The test's own copy of the extension, talking to the app under test.
const extensionDir = join(base, 'extension')
cpSync(appExtension, extensionDir, { recursive: true })
const bg = join(extensionDir, 'background.js')
writeFileSync(bg, readFileSync(bg, 'utf8').replace('http://127.0.0.1:23120/', `http://127.0.0.1:${status.port}/`))
step(`app is listening on 127.0.0.1:${status.port}; extension copied to ${appExtension}`)

// ---------- Chrome, driven over a DevTools pipe ----------

const chromeExe = process.env.CHROME || '/usr/bin/google-chrome'
const chrome = spawn(
  chromeExe,
  [
    '--headless=new',
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    `--user-data-dir=${join(base, 'chrome')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    'about:blank'
  ],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
)
const pending = new Map()
let nextId = 0
let buffer = ''
chrome.stdio[4].setEncoding('utf8')
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk
  for (let i; (i = buffer.indexOf('\0')) >= 0;) {
    const msg = JSON.parse(buffer.slice(0, i))
    buffer = buffer.slice(i + 1)
    const p = msg.id && pending.get(msg.id)
    if (!p) continue
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`))
    else p.resolve(msg.result)
  }
})
const cdp = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject, method })
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0')
  })

async function attach(targetId) {
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true })
  const evaluate = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  return { sessionId, evaluate }
}

async function openTab(url) {
  const { targetId } = await cdp('Target.createTarget', { url })
  const tab = await attach(targetId)
  // The new tab starts on about:blank, which is "complete" before the real page has even begun.
  await until(`${url} to load`, () => tab.evaluate('location.href !== "about:blank" && document.readyState === "complete"'))
  return { targetId, ...tab }
}

const { id: extId } = await cdp('Extensions.loadUnpacked', { path: extensionDir })
step(`extension loaded in ${(await cdp('Browser.getVersion')).product} as ${extId}`)
const worker = await until('the extension service worker', async () => {
  const { targetInfos } = await cdp('Target.getTargets')
  return targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extId}/`))
})
const sw = await attach(worker.targetId)
const tabIdOf = async (prefix) => {
  const id = await sw.evaluate(`chrome.tabs.query({}).then((ts) => ts.find((t) => t.url?.startsWith(${JSON.stringify(prefix)}))?.id)`)
  assert.ok(id, `no tab at ${prefix}`)
  return id
}

/** Opens the popup for a tab (as a tab of its own) and returns helpers to read it. */
async function popupFor(tabId) {
  const p = await openTab(`chrome-extension://${extId}/popup.html?tabId=${tabId}`)
  const visibleView = () => p.evaluate(`[...document.querySelectorAll('[data-view]')].find((s) => !s.hidden)?.dataset.view`)
  const text = (sel) => p.evaluate(`document.querySelector(${JSON.stringify(sel)}).textContent.trim()`)
  const shot = async (name) => {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 340, height: 260, deviceScaleFactor: 2, mobile: false }, p.sessionId)
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' }, p.sessionId)
    writeFileSync(join(shots, name), Buffer.from(data, 'base64'))
  }
  return { ...p, visibleView, text, shot, close: () => cdp('Target.closeTarget', { targetId: p.targetId }) }
}

async function savedState(popup, wantPdf) {
  return until(
    'the save to finish',
    async () => {
      if ((await popup.visibleView()) !== 'save') return false
      const failed = await popup.evaluate(`!document.querySelector('[data-failed]').hidden`)
      if (failed) throw new Error(`save failed: ${await popup.text('[data-error]')}`)
      const pdf = await popup.text('[data-pdf]')
      if (wantPdf && !/attached|not attached|No PDF/.test(pdf)) return false
      if (await popup.evaluate(`document.querySelector('[data-saved]').hidden`)) return false
      return {
        status: await popup.text('[data-status]'),
        title: await popup.text('[data-title]'),
        byline: await popup.text('[data-byline]'),
        pdf
      }
    },
    120000
  )
}

try {
  // 1. arXiv abstract page: first click connects the browser, then saves with the PDF.
  await openTab('https://arxiv.org/abs/1706.03762')
  let popup = await popupFor(await tabIdOf('https://arxiv.org/abs/'))
  await until('the Connect button', async () => (await popup.visibleView()) === 'connect')
  await popup.shot('ext-01-connect.png')
  await popup.evaluate(`document.querySelector('[data-action="connect"]').click()`)
  let s = await savedState(popup, true)
  assert.match(s.title, /Attention Is All You Need/)
  assert.equal(s.pdf, '✓ PDF attached')
  assert.deepEqual(await app.evaluate(() => globalThis.__asked), ['Let your browser save papers to this library?'])
  assert.ok((await api('connectorStatus')).paired)
  await popup.shot('ext-02-saved-arxiv.png')
  step(`arXiv page: connected after one dialog, then "${s.status}": ${s.title} (${s.byline}), ${s.pdf}`)
  let snap = await api('getSnapshot')
  const attention = snap.items.find((i) => i.data.arxiv === '1706.03762')
  assert.equal(attention?.attachments.length, 1)
  assert.equal(attention.attachments[0].contentType, 'application/pdf')
  await popup.close()

  // 2. Saving the same page again finds the existing item.
  popup = await popupFor(await tabIdOf('https://arxiv.org/abs/'))
  s = await savedState(popup, true)
  assert.match(s.status, /Already in your library/)
  assert.equal((await api('getSnapshot')).items.length, 1)
  step(`same page again: "${s.status}"`)
  await popup.close()

  // 3. A journal page (PLOS) into a collection chosen in the popup, then moved out again.
  const coll = await api('createCollection', 'Meta-research')
  await sw.evaluate(`chrome.storage.local.set({ lastCollection: ${JSON.stringify(coll.id)} })`)
  await openTab('https://journals.plos.org/plosmedicine/article?id=10.1371/journal.pmed.0020124')
  popup = await popupFor(await tabIdOf('https://journals.plos.org/'))
  s = await savedState(popup, true)
  assert.equal(s.status, 'Saved to Meta-research')
  assert.match(s.title, /Why Most Published Research Findings Are False/i)
  await popup.shot('ext-03-saved-plos.png')
  snap = await api('getSnapshot')
  let plos = snap.items.find((i) => i.data.DOI?.toLowerCase() === '10.1371/journal.pmed.0020124')
  assert.ok(plos, 'PLOS item missing')
  assert.deepEqual(plos.collections, [coll.id])
  step(`PLOS page: "${s.status}": ${s.title} (${s.byline}), ${s.pdf}`)
  await popup.evaluate(`(() => { const s = document.querySelector('#collection'); s.value = ''; s.dispatchEvent(new Event('change')) })()`)
  await until('the item to leave the collection', async () => {
    const it = (await api('getSnapshot')).items.find((i) => i.id === plos.id)
    return it.collections.length === 0
  })
  step('changing "Save to" afterwards moved it back to My Library')
  await popup.close()

  // 4. An ordinary web page.
  await openTab('https://example.com/')
  popup = await popupFor(await tabIdOf('https://example.com/'))
  s = await savedState(popup, true)
  const page = (await api('getSnapshot')).items.find((i) => i.data.URL?.startsWith('https://example.com'))
  assert.equal(page?.data.type, 'webpage')
  step(`plain web page: "${s.status}": ${s.title} (${s.byline}), ${s.pdf}`)
  await popup.close()

  // 5. A PDF open in a tab. ResNet is on arXiv, but it was published at CVPR: that is the venue shown.
  await openTab('https://arxiv.org/pdf/1512.03385')
  popup = await popupFor(await tabIdOf('https://arxiv.org/pdf/1512.03385'))
  s = await savedState(popup, true)
  assert.match(s.title, /Deep Residual Learning/i)
  const resnet = (await api('getSnapshot')).items.find((i) => i.data.arxiv === '1512.03385')
  assert.equal(resnet?.attachments.length, 1)
  assert.match(resnet.data['container-title'] ?? '', /Computer Vision and Pattern Recognition/)
  step(`arXiv PDF tab: "${s.status}": ${s.title} (${s.byline}) in ${resnet.data['container-title']}, ${s.pdf}`)
  await popup.close()

  // 6. IEEE Xplore, which has no citation tags: a paper page, a PDF view (stamp.jsp) and a PDF
  //    (getPDF.jsp). The venue comes from Crossref; the PDF from IEEE where this network has
  //    access to it, otherwise the free copy from arXiv.
  const ieee = [
    {
      what: 'IEEE paper page',
      url: 'https://ieeexplore.ieee.org/document/9196885',
      doi: '10.1109/icra40945.2020.9196885',
      title: /^Kimera: an Open-Source Library/,
      type: 'Conference paper',
      venue: '2020 IEEE International Conference on Robotics and Automation (ICRA)'
    },
    {
      what: 'IEEE PDF view',
      url: 'https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=9440682',
      doi: '10.1109/tro.2021.3075644',
      title: /^ORB-SLAM3/,
      type: 'Journal article',
      venue: 'IEEE Transactions on Robotics'
    },
    {
      what: 'IEEE PDF tab',
      url: 'https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=9561090',
      doi: '10.1109/icra48506.2021.9561090',
      title: /^Kimera-Multi/,
      type: 'Conference paper',
      venue: '2021 IEEE International Conference on Robotics and Automation (ICRA)'
    }
  ]
  for (const [i, c] of ieee.entries()) {
    const tab = await openTab(c.url)
    // IEEE Xplore turns away headless browsers (a blank page, then "Unable to Load Page").
    // Then these cases can only be checked by hand, in a browser with the extension installed.
    const served = await until(
      'an IEEE page',
      () => tab.evaluate('/IEEE Xplore/.test(document.title) && !/Unable to Load Page/i.test(document.title)'),
      15000
    ).catch(() => false)
    if (i === 0 && !served) {
      step('IEEE Xplore refused the headless browser: IEEE cases skipped (check them by hand)')
      await cdp('Target.closeTarget', { targetId: tab.targetId })
      break
    }
    popup = await popupFor(await tabIdOf(c.url.slice(0, 40)))
    s = await savedState(popup, true)
    assert.match(s.title, c.title)
    assert.match(s.byline, new RegExp(c.type))
    assert.match(s.pdf, /PDF attached/)
    if (i === 0) await popup.shot('ext-06-saved-ieee.png')
    const it = (await api('getSnapshot')).items.find((x) => x.data.DOI?.toLowerCase() === c.doi)
    assert.ok(it, `${c.doi} missing`)
    assert.equal(it.data['container-title'], c.venue)
    assert.equal(it.attachments.filter((a) => a.contentType === 'application/pdf').length, 1)
    step(`${c.what}: "${s.status}": ${s.title} (${s.byline}) in ${it.data['container-title']}, ${s.pdf}`)
    await popup.close()
  }

  // 7. With the connection switched off in the app, the popup says the app isn't running.
  await api('setConnectorEnabled', false)
  popup = await popupFor(await tabIdOf('https://example.com/'))
  await until('the offline view', async () => (await popup.visibleView()) === 'offline')
  await popup.shot('ext-04-offline.png')
  step("connection off in the app: popup says Mike's Shelf is not running")
  await api('setConnectorEnabled', true)
  await popup.evaluate(`document.querySelector('[data-view="offline"] [data-action="retry"]').click()`)
  s = await savedState(popup, true)
  step(`switched back on, Try again: "${s.status}"`)
  await popup.close()

  // 8. Disconnecting in the app means the extension has to connect again.
  await api('disconnectBrowsers')
  popup = await popupFor(await tabIdOf('https://example.com/'))
  await until('the Connect button again', async () => (await popup.visibleView()) === 'connect')
  step('after Disconnect browsers, the popup asks to connect again')

  await win.click('button[title^="Settings"]')
  await win.click('.settings-tab:has-text("Browser")')
  await win.waitForSelector('.browser-tab')
  await win.click('.browser-tab button:has-text("Get the extension folder")')
  await win.waitForSelector('.folder-path code')
  await win.screenshot({ path: join(shots, 'ext-05-settings.png') })
  step('Settings → Browser shows the connection and the extension folder')
  console.log(`\nAll extension checks passed. Data in ${base}`)
} finally {
  chrome.kill()
  await app.close()
}
