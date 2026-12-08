// Regenerates the screenshots and animated demo in docs/media/ from a demo
// library of well-known open-access papers (needs network, ffmpeg for the GIF,
// and a build: `npm run build` first).
//
//   node scripts/demo-media.mjs
//
// The "cloud account" in the screenshots is an rclone alias to a local folder.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const media = join(root, 'docs/media')
mkdirSync(media, { recursive: true })
const base = mkdtempSync(join(process.env.RM_TEST_TMP || tmpdir(), 'rm-demo-'))
const cloud = join(base, 'cloud')
mkdirSync(cloud)
const rcloneConf = join(base, 'rclone.conf')
writeFileSync(rcloneConf, `[demo]\ntype = alias\nremote = ${cloud}\n`)
const exe = process.env.RM_APP_EXECUTABLE
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const VIEW = { width: 1440, height: 900 }

async function launch(extra = {}) {
  const app = await electron.launch({
    executablePath: exe || join(root, 'node_modules/.bin/electron'),
    args: exe ? [] : [join(root, 'out/main/index.js')],
    env: { ...process.env, RM_DATA_DIR: join(base, 'data') },
    ...extra
  })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error('page error:', e.message))
  await page.waitForSelector('.app')
  await page.setViewportSize(VIEW)
  return { app, page }
}
const api = (page, fn, ...args) => page.evaluate(([fn, args]) => window.api[fn](...args), [fn, args])

/** Screen box of the first text-layer line (in the open reader) that contains `text`. */
async function lineBox(page, text) {
  const box = await page.evaluate((text) => {
    const host = [...document.querySelectorAll('.reader-host')].find((h) => h.offsetParent)
    const span = [...host.querySelectorAll('.textLayer span')].find((s) => !s.querySelector('span') && s.textContent.includes(text))
    if (!span) return null
    const r = span.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }, text)
  if (!box) throw new Error(`no text line containing "${text}"`)
  return box
}

/** Drag-selects from the start of one text line to the end of another, then picks a colour. */
async function highlight(page, fromText, toText, colorIndex) {
  const a = await lineBox(page, fromText)
  const b = await lineBox(page, toText)
  await page.mouse.move(a.x + 1, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width - 1, b.y + b.height / 2, { steps: 12 })
  await page.mouse.up()
  await page.waitForSelector('.sel-popup')
  await sleep(250)
  await page.click(`.sel-popup .swatch >> nth=${colorIndex}`)
  await sleep(300)
}

// ---------- 1. build the demo library ----------
let { app, page } = await launch()
await api(page, 'updateSettings', { rcloneConfig: rcloneConf })
await api(page, 'setLocation', 'demo', 'ReferenceManager', false)

const papers = [
  ['1512.03385', 'resnet'],
  ['1412.6980', 'adam'],
  ['1505.04597', 'unet'],
  ['10.1038/nature14539', 'nature'],
  ['1502.00956', 'orbslam'],
  ['1607.02565', 'dso'],
  ['2007.11898', 'orbslam3'],
  ['2003.08934', 'nerf'],
  ['2308.04079', 'gs'],
  ['1810.04805', 'bert'],
  ['2010.11929', 'vit'],
  ['1706.03762', 'attention']
]
const ids = {}
for (const [identifier, name] of papers) {
  const r = await api(page, 'addIdentifier', identifier)
  if (!r.item) throw new Error(`${identifier}: ${r.error ?? 'already present'}`)
  ids[name] = r.item.id
  console.log('added', r.item.data.title)
  await sleep(3000) // arXiv asks for a pause between requests
}
const coll = async (name, parent) => (await api(page, 'createCollection', name, parent)).id
const dl = await coll('Deep learning')
const tr = await coll('Transformers', dl)
const slam = await coll('SLAM')
const nr = await coll('Neural rendering')
await api(page, 'addToCollection', [ids.resnet, ids.adam, ids.unet, ids.nature], dl)
await api(page, 'addToCollection', [ids.attention, ids.bert, ids.vit], tr)
await api(page, 'addToCollection', [ids.orbslam, ids.dso, ids.orbslam3], slam)
await api(page, 'addToCollection', [ids.nerf, ids.gs], nr)
const tag = async (id, tags) => api(page, 'updateItem', id, { tags })
await tag(ids.attention, ['classic', 'to-read'])
await tag(ids.resnet, ['classic'])
await tag(ids.adam, ['classic', 'optimization'])
await tag(ids.nature, ['survey'])
await tag(ids.gs, ['to-read'])
await tag(ids.orbslam3, ['visual-inertial'])
await api(page, 'saveNote', ids.attention, {
  html: '<p><b>Key idea:</b> drop recurrence entirely and build the encoder and decoder from self-attention.</p><p>Read §3.2 (scaled dot-product attention) and §3.5 (positional encoding) first.</p>'
})
await api(page, 'syncNow')

// ---------- 2. screenshots ----------
await page.click('.coll-row:has-text("Deep learning") .twisty')
await page.click('.tr:has-text("Attention Is All You Need")')
await sleep(800)
await page.screenshot({ path: join(media, 'library.png') })

await page.dblclick('.tr:has-text("Attention Is All You Need")')
await page.waitForSelector('.reader-host:visible .textLayer span', { timeout: 60000 })
await sleep(1200)
await page.evaluate(() => document.querySelector('.reader-host:not([style*="none"]) .pdf-container').scrollBy(0, 330))
await sleep(600)
await highlight(page, 'The dominant sequence transduction', 'The dominant sequence transduction', 0)
await highlight(page, 'mechanism. We propose a new simple', 'entirely.', 3)
await page.fill('.ann-card.selected .ann-comment', 'The core contribution: attention only, no RNNs or convolutions.')
await page.click('.ann-head')
await highlight(page, 'our model establishes a new single-model', 'training for 3.5 days on eight GPUs', 2)
await page.click('button[title^="Note tool"]')
const pageBox = await page.locator('.reader-host:visible .page[data-page-number="1"]').boundingBox()
const absTitle = await lineBox(page, 'Abstract')
await page.mouse.click(pageBox.x + pageBox.width - 120, absTitle.y + 4)
await page.fill('.ann-card.selected .ann-comment', 'Compare with the BERT paper, which keeps only the encoder.')
await page.click('.ann-head')
await page.click('.ann-card >> nth=1') // scrolls the page to that highlight
await sleep(800)
await page.evaluate(() => document.querySelector('.reader-host:not([style*="none"]) .pdf-container').scrollBy(0, 26))
await sleep(1000)
await page.screenshot({ path: join(media, 'reader.png') })
await page.keyboard.press('Control+w')

await page.click('button[title^="Settings"]')
await page.click('.settings-tab:has-text("Cloud storage")')
await page.waitForSelector('.remote-row .ok-line', { timeout: 30000 })
await sleep(400)
await page.screenshot({ path: join(media, 'settings-cloud.png') })
await page.keyboard.press('Escape')

await page.emulateMedia({ colorScheme: 'dark' })
await page.click('.coll-row:has-text("SLAM")')
await page.click('.tr:has-text("ORB-SLAM3")')
await sleep(800)
await page.screenshot({ path: join(media, 'library-dark.png') })
await page.emulateMedia({ colorScheme: 'light' })
await app.close()

// ---------- 3. animated demo: add a paper, open it, highlight ----------
/** Records the window through Chromium's screencast (frames arrive only when the screen changes). */
async function startRecording(page, dir) {
  mkdirSync(dir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const frames = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    frames.push({ file, t: metadata.timestamp })
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: VIEW.width, maxHeight: VIEW.height })
  return async () => {
    await cdp.send('Page.stopScreencast')
    // ffmpeg concat list: each frame stays up until the next one arrived.
    const lines = []
    frames.forEach((f, i) => lines.push(`file '${f.file}'`, `duration ${(frames[i + 1] ? frames[i + 1].t - f.t : 2).toFixed(3)}`))
    lines.push(`file '${frames.at(-1).file}'`)
    const list = join(dir, 'frames.txt')
    writeFileSync(list, lines.join('\n') + '\n')
    return list
  }
}

if (process.env.SKIP_GIF !== '1') {
  ;({ app, page } = await launch())
  await sleep(800)
  const stop = await startRecording(page, join(base, 'frames'))
  await sleep(1000)
  await page.click('.add-box input')
  await page.type('.add-box input', '1406.2661', { delay: 140 })
  await sleep(500)
  await page.press('.add-box input', 'Enter')
  await page.waitForFunction(() => document.querySelector('.add-box input').value === '', null, { timeout: 120000 })
  await sleep(700)
  await page.click('.tr:has-text("Generative Adversarial")')
  await sleep(1800)
  await page.dblclick('.tr:has-text("Generative Adversarial")')
  await page.waitForSelector('.reader-host:visible .textLayer span', { timeout: 60000 })
  await sleep(1500)
  await page.evaluate(() => document.querySelector('.reader-host:not([style*="none"]) .pdf-container').scrollBy({ top: 300, behavior: 'smooth' }))
  await sleep(1000)
  await highlight(page, 'We propose a new framework', 'We propose a new framework', 0)
  await sleep(2200)
  const list = await stop()
  await app.close()
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
    '-vf', 'fps=10,scale=1080:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    '-loop', '0', join(media, 'demo.gif')
  ])
}
console.log(`Media written to ${media}; demo data in ${base}`)
