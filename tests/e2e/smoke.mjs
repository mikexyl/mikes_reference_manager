// End-to-end smoke test: drives the built app (npm run build first) through
// Playwright's Electron support. Two "computers" (separate data folders) share
// one library through a local folder standing in for the cloud.
//
//   node tests/e2e/smoke.mjs [path/to/some.pdf]
//   RM_APP_EXECUTABLE=dist/linux-unpacked/reference-manager node tests/e2e/smoke.mjs   (packaged build)
//
// Needs network access for the DOI/arXiv lookups. Screenshots go to test-results/.
import { _electron as electron } from 'playwright-core'
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const shots = join(root, 'test-results')
mkdirSync(shots, { recursive: true })
const base = mkdtempSync(join(process.env.RM_TEST_TMP || tmpdir(), 'rm-e2e-'))
const cloud = join(base, 'cloud')
mkdirSync(cloud)
const samplePdf = process.argv[2]
// RM_E2E_SLOW multiplies every wait, for slow machines (on CI, the Intel app runs under Rosetta).
const slow = Number(process.env.RM_E2E_SLOW) || 1
const T = (ms) => ms * slow

async function launch(name) {
  // RM_APP_EXECUTABLE tests a packaged build, e.g. dist/linux-unpacked/reference-manager.
  const packaged = process.env.RM_APP_EXECUTABLE
  const app = await electron.launch({
    executablePath: packaged || join(root, 'node_modules/.bin/electron'),
    args: packaged ? [] : [join(root, 'out/main/index.js')],
    env: { ...process.env, RM_DATA_DIR: join(base, name), ELECTRON_ENABLE_LOGGING: '0' },
    timeout: T(30000)
  })
  const page = await app.firstWindow({ timeout: T(30000) })
  page.setDefaultTimeout(T(30000))
  page.on('pageerror', (e) => console.error(`[${name}] page error:`, e.message))
  page.on('console', (m) => m.type() === 'error' && console.error(`[${name}] console:`, m.text()))
  await page.waitForSelector('.app')
  return { app, page }
}

const api = (page, fn, ...args) => page.evaluate(([fn, args]) => window.api[fn](...args), [fn, args])
const step = (s) => console.log(`- ${s}`)

const { app, page } = await launch('computer-a')
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
await page.screenshot({ path: join(shots, '01-empty.png') })
step('empty library shows the welcome screen')
assert.ok(await page.isVisible('.welcome'))

const rc = await api(page, 'rcloneInfo')
assert.ok(rc.found, `rclone not found: ${rc.error}`)
step(`using rclone ${rc.version} at ${rc.path}`)
await api(page, 'setLocation', '', cloud, false)
step('library location set to a local folder')

// Add by arXiv id through the toolbar box (metadata + open-access PDF).
await page.fill('.add-box input', '1706.03762')
await page.press('.add-box input', 'Enter')
await page.waitForSelector('.tr', { timeout: T(60000) })
// The row appears once the metadata is saved; the box clears when the PDF download has finished too.
await page.waitForFunction(() => document.querySelector('.add-box input').value === '', null, { timeout: T(120000) })
step('added arXiv:1706.03762 from the add box')

// Add by DOI through the API.
const byDoi = await api(page, 'addIdentifier', '10.1109/TRO.2021.3075644')
assert.ok(byDoi.item, `DOI add failed: ${byDoi.error}`)
assert.match(byDoi.item.data.title, /ORB-SLAM3/)
step(`added DOI: ${byDoi.item.data.title}`)
const dup = await api(page, 'addIdentifier', 'https://doi.org/10.1109/tro.2021.3075644')
assert.ok(dup.existing, 'duplicate DOI should be detected')
step('duplicate DOI detected')

if (samplePdf && existsSync(samplePdf)) {
  const res = await api(page, 'addFiles', [samplePdf])
  assert.ok(res[0].item || res[0].existing, `PDF add failed: ${res[0].error}`)
  step(`added PDF file, recognised as: ${(res[0].item ?? res[0].existing).data.title}`)
}

// Collections, tags.
const coll = await api(page, 'createCollection', 'SLAM')
await api(page, 'addToCollection', [byDoi.item.id], coll.id)
await api(page, 'updateItem', byDoi.item.id, { tags: ['slam', 'visual-inertial'] })
step('collection and tags set')

const snap = await api(page, 'getSnapshot')
const attention = snap.items.find((i) => i.data.arxiv === '1706.03762')
assert.ok(attention, 'arXiv item missing')
assert.equal(attention.attachments.length, 1, 'arXiv PDF should be attached')

// Citations: BibTeX from Crossref (or arXiv for the preprint), and an IEEE reference from Crossref.
const clip = () => app.evaluate(({ clipboard }) => clipboard.readText())
const bib = await api(page, 'copyCitations', [attention.id, byDoi.item.id], 'bibtex')
assert.equal(bib.count, 2)
assert.equal(bib.keysAdded, 2, 'both items should get citation keys')
const bibText = await clip()
assert.match(bibText, /@misc\{vaswaniAttentionAllYou2017,[\s\S]*arXiv preprint arXiv:1706\.03762/)
assert.match(bibText, /@article\{camposORBSLAM3AccurateOpenSource2021,[\s\S]*journal = \{IEEE Transactions on Robotics\}/)
step(`copied BibTeX for 2 items (${bib.fromCrossref} from Crossref)`)
const ref = await api(page, 'copyCitations', [byDoi.item.id], 'reference')
assert.equal(ref.count, 1, `reference failed: ${JSON.stringify(ref)}`)
assert.match(await clip(), /ORB-SLAM3[\s\S]*vol\. 37/)
step('copied an IEEE reference')

// Select the arXiv item and open its PDF.
await page.click(`.tr:has-text("Attention Is All You Need")`)
await page.waitForSelector('.detail .title-edit')
await page.screenshot({ path: join(shots, '02-library.png') })
step('item selected; details pane shown')
await page.dblclick(`.tr:has-text("Attention Is All You Need")`)
await page.waitForSelector('.reader-host:visible .textLayer span', { timeout: T(30000) })
await page.waitForTimeout(T(800))
step('PDF opened in the reader with a text layer')
// The text layer must sit exactly on the rendered page, or highlights drift from the text.
const layers = await page.evaluate(() => {
  const pg = [...document.querySelectorAll('.reader-host')].find((h) => h.offsetParent).querySelector('.page[data-page-number="1"]')
  const box = (sel) => {
    const r = pg.querySelector(sel).getBoundingClientRect()
    return [r.x, r.y, r.width, r.height].map(Math.round)
  }
  return { canvas: box('canvas'), text: box('.textLayer'), overlay: box('svg.rm-ann-layer') }
})
assert.deepEqual(layers.text, layers.canvas, 'text layer aligned with the page canvas')
assert.deepEqual(layers.overlay, layers.canvas, 'annotation overlay aligned with the page canvas')
step('text layer and annotation overlay line up with the page')

// Highlight: drag-select across a line of text, then pick a colour.
const spans = page.locator('.reader-host:visible .page[data-page-number="1"] .textLayer span')
const n = await spans.count()
let target
for (let i = 0; i < n && !target; i++) {
  const t = (await spans.nth(i).textContent()) ?? ''
  if (t.trim().length > 25) target = spans.nth(i)
}
assert.ok(target, 'no text span to select')
const box = await target.boundingBox()
await page.mouse.move(box.x + 2, box.y + box.height / 2)
await page.mouse.down()
await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
await page.mouse.up()
await page.waitForSelector('.sel-popup', { timeout: T(5000) })
await page.click('.sel-popup .swatch >> nth=0')
await page.waitForSelector('.ann-card')
await page.waitForTimeout(T(900)) // debounced save
await page.screenshot({ path: join(shots, '03-reader.png') })
const after = await api(page, 'getSnapshot')
const anns = after.items.find((i) => i.id === attention.id).attachments[0].annotations
assert.equal(anns.length, 1, 'highlight should be saved')
assert.ok(anns[0].rects.length >= 1 && anns[0].text, 'highlight has geometry and text')
step(`highlight saved: "${anns[0].text.slice(0, 50)}…"`)
await page.keyboard.press('Control+w')

await api(page, 'syncNow')
const status = await api(page, 'getSyncStatus')
assert.equal(status.state, 'idle', `sync failed: ${status.message}`)
const metaFiles = readdirSync(join(cloud, 'meta'))
const cloudFiles = readdirSync(join(cloud, 'files'))
assert.ok(metaFiles.length >= 3 && cloudFiles.length >= 1)
step(`synced: ${metaFiles.length} records and ${cloudFiles.length} files in the cloud folder`)

// Settings dialog renders.
await page.click('button[title^="Settings"]')
await page.click('.settings-tab:has-text("Cloud storage")')
await page.waitForSelector('.cloud-tab section')
await page.waitForTimeout(T(1500))
await page.screenshot({ path: join(shots, '04-settings.png') })
await page.keyboard.press('Escape')
await app.close()

// Second computer: same cloud folder, empty local library.
const b = await launch('computer-b')
await api(b.page, 'setLocation', '', cloud, false)
const snapB = await api(b.page, 'getSnapshot')
assert.equal(snapB.items.length, after.items.length, 'computer B should see every item')
assert.equal(snapB.collections.length, 1)
const attB = snapB.items.find((i) => i.data.arxiv === '1706.03762')
assert.equal(attB.attachments[0].annotations.length, 1, 'annotation synced')
const pdf = await api(b.page, 'readPdf', attB.id, attB.attachments[0].id)
assert.ok(pdf.data.length > 100000, 'PDF downloaded on demand')
step(`computer B sees ${snapB.items.length} items, the collection and the highlight, and downloads the PDF`)
await b.page.waitForTimeout(T(500))
await b.page.screenshot({ path: join(shots, '05-computer-b.png') })
await b.app.close()

console.log(`\nAll checks passed. Data in ${base}`)
