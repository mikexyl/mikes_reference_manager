// Service worker. It talks to the Mike's Shelf app on 127.0.0.1 and does
// the saving, so a save carries on after the popup closes. The popup follows
// along through chrome.storage.session ("save:<tabId>").
//
// The app works out what a page is about; this side only captures the page's
// <meta> tags and JSON-LD (and, on IEEE Xplore, the record its pages embed), and
// downloads PDFs with the browser's own sign-in (so papers your library or
// institution gives you access to come along).

const APP = 'http://127.0.0.1:23120/connector'

class AppError extends Error {
  /** @param {'offline' | 'unpaired' | 'failed'} kind */
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

async function call(path, { method = 'GET', json, body } = {}) {
  const { token } = await chrome.storage.local.get('token')
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(json)
  } else if (body) headers['Content-Type'] = 'application/pdf'
  let res
  try {
    res = await fetch(APP + path, { method, headers, body })
  } catch {
    throw new AppError('offline', "Mike's Shelf is not running.")
  }
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) throw new AppError('unpaired', data.error || 'This browser is not connected yet.')
  if (!res.ok) throw new AppError('failed', data.error || `Mike's Shelf answered with an error (${res.status}).`)
  return data
}

const q = (params) =>
  '?' +
  Object.entries(params)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&')

// ---------- reading the page ----------

/** Runs inside the tab. Must not use anything from this file. */
async function capturePage() {
  // IEEE Xplore has no citation_* tags. Its paper pages carry the record in a script
  // (xplGlobal.document.metadata); its PDF view (stamp.jsp) and PDFs (getPDF.jsp) carry
  // nothing, so the record is read from the paper page, which the browser can fetch
  // with the reader's own sign-in.
  async function ieeeRecord() {
    if (!/(^|\.)ieeexplore\.ieee\.org$/i.test(location.hostname)) return undefined
    const id = location.pathname.match(/\/document\/(\d+)/)?.[1] ?? new URLSearchParams(location.search).get('arnumber')
    if (!id || !/^\d+$/.test(id)) return undefined
    const read = (text) => {
      const m = text.match(/xplGlobal\.document\.metadata\s*=\s*(\{.*?\});\s*$/m)
      if (!m) return undefined
      try {
        const rec = JSON.parse(m[1])
        return String(rec?.articleNumber) === id ? rec : undefined
      } catch {
        return undefined
      }
    }
    let rec
    for (const s of document.querySelectorAll('script:not([src])')) {
      if (s.textContent.includes('xplGlobal.document.metadata')) rec ??= read(s.textContent)
    }
    if (!rec) {
      try {
        const res = await fetch(`/document/${id}/`, { credentials: 'include' })
        if (res.ok) rec = read(await res.text())
      } catch {
        /* the save goes on with what the page itself shows */
      }
    }
    if (!rec) return undefined
    // Only what describes the paper; the record also holds details of the reader's account.
    const keep = [
      'articleNumber',
      'title',
      'formulaStrippedArticleTitle',
      'authors',
      'publicationTitle',
      'displayPublicationTitle',
      'publicationDate',
      'publicationYear',
      'volume',
      'issue',
      'startPage',
      'endPage',
      'doi',
      'isbn',
      'issn',
      'publisher',
      'abstract',
      'pdfUrl',
      'contentType',
      'isConference',
      'isJournal',
      'isEarlyAccess',
      'isBook',
      'isBookWithoutChapters',
      'isChapter',
      'isStandard'
    ]
    const out = {}
    for (const k of keep) if (rec[k] !== undefined) out[k] = rec[k]
    out.authors = (Array.isArray(rec.authors) ? rec.authors : []).map((a) => ({
      firstName: a?.firstName,
      lastName: a?.lastName,
      name: a?.name
    }))
    return out
  }

  const meta = []
  for (const m of document.querySelectorAll('meta[name], meta[property]')) {
    const name = m.getAttribute('name') || m.getAttribute('property')
    const content = m.getAttribute('content')
    if (name && content) meta.push([name, content])
    if (meta.length >= 1500) break
  }
  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 20).map((s) => s.textContent || '')
  return {
    url: location.href,
    title: document.title,
    contentType: document.contentType,
    meta,
    jsonLd,
    canonical: document.querySelector('link[rel="canonical"]')?.href,
    ieee: await ieeeRecord()
  }
}

async function capture(tab) {
  if (!/^https?:/i.test(tab.url || '')) throw new AppError('failed', 'Only web pages and PDFs on the web can be saved.')
  let page
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: capturePage })
    page = res?.result
  } catch {
    /* some pages (the Chrome Web Store, for one) cannot be read; save the address and title */
  }
  page ??= { url: tab.url, title: tab.title, meta: [], jsonLd: [] }
  if (!page.contentType && /(\.pdf|\/getPDF\.jsp)$/i.test(new URL(page.url).pathname)) page.contentType = 'application/pdf'
  return page
}

// ---------- downloading PDFs ----------

function isPdf(bytes) {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
}

/** Publishers often wrap the PDF in an HTML viewer page: find the frame that holds it. */
function framedPdfUrl(html, base) {
  const candidates = []
  for (const m of html.matchAll(/<(?:iframe|embed|object)\b[^>]*?\s(?:src|data)\s*=\s*["']([^"']+)["']/gi)) candidates.push(m[1])
  const refresh = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"']+)["']/i)
  if (refresh) candidates.push(refresh[1])
  for (const c of candidates) {
    const href = c.replace(/&amp;/g, '&').trim()
    if (!/pdf/i.test(href)) continue
    try {
      const u = new URL(href, base)
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.href
    } catch {
      /* next */
    }
  }
  return undefined
}

/** Runs inside the tab: a same-site request there looks exactly like the page's own. */
async function fetchPdfInPage(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) return null
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') return null
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

async function fetchPdf(url, tabId) {
  let problem = 'The PDF could not be downloaded.'
  const found = [url]
  let next = url
  for (let hop = 0; hop < 3 && next; hop++) {
    let res
    try {
      res = await fetch(next, { credentials: 'include', redirect: 'follow' })
    } catch {
      break
    }
    if (!res.ok) {
      problem = `The PDF download failed (${res.status}).`
      break
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (isPdf(bytes)) return bytes
    problem = 'The site sent a web page instead of the PDF. You may need to sign in, or have access to this paper.'
    next = framedPdfUrl(new TextDecoder().decode(bytes.subarray(0, 1_000_000)), res.url)
    if (next) found.push(next)
  }
  // Some sites refuse requests that do not come from their own pages: ask from the tab,
  // the innermost address first (the PDF inside a viewer page).
  for (const u of found.reverse()) {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: fetchPdfInPage, args: [u] })
      if (res?.result) return Uint8Array.from(atob(res.result), (c) => c.charCodeAt(0))
    } catch {
      break /* the tab may have moved on */
    }
  }
  throw new Error(problem)
}

// ---------- saving ----------

const key = (tabId) => `save:${tabId}`
const running = new Set()

async function setState(tabId, patch, replace = false) {
  const old = replace ? {} : ((await chrome.storage.session.get(key(tabId)))[key(tabId)] ?? {})
  const state = { ...old, ...patch }
  await chrome.storage.session.set({ [key(tabId)]: state })
  return state
}

function badge(tabId, text, color) {
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {})
  chrome.action.setBadgeText({ tabId, text }).catch(() => {})
}

async function saveTab(tabId, collectionId) {
  if (running.has(tabId)) return
  running.add(tabId)
  try {
    await setState(tabId, { phase: 'saving', collectionId, at: Date.now() }, true)
    const tab = await chrome.tabs.get(tabId)
    const page = await capture(tab)
    // A PDF on its own. (A PDF that comes with its paper's record is saved like the paper's page.)
    if (page.contentType === 'application/pdf' && !page.ieee) {
      await setState(tabId, { pdf: 'downloading' })
      const bytes = await fetchPdf(page.url, tabId)
      const r = await call(`/savePdf${q({ url: page.url, collectionId })}`, { method: 'POST', body: bytes })
      await setState(tabId, { phase: 'saved', item: r.item, created: r.created, addedToCollection: r.addedToCollection, pdf: 'attached' })
      badge(tabId, '✓', '#2f9e5b')
      return
    }
    const r = await call('/save', { method: 'POST', json: { page, collectionId } })
    const wantPdf = !r.item.hasPdf && (!!r.pdfUrl || r.canFindFreePdf)
    await setState(tabId, {
      phase: 'saved',
      item: r.item,
      created: r.created,
      addedToCollection: r.addedToCollection,
      pdf: r.item.hasPdf ? 'attached' : wantPdf ? 'downloading' : 'none'
    })
    badge(tabId, '✓', '#2f9e5b')
    if (wantPdf) await attachPdf(tabId, r)
  } catch (e) {
    await setState(tabId, { phase: 'error', error: e.message, errorKind: e.kind ?? 'failed' })
    badge(tabId, '!', '#d23b3b')
  } finally {
    running.delete(tabId)
  }
}

/** The page's PDF, downloaded with the browser's sign-in; failing that, a free copy on arXiv. */
async function attachPdf(tabId, saved) {
  let problem
  if (saved.pdfUrl) {
    try {
      const bytes = await fetchPdf(saved.pdfUrl, tabId)
      const a = await call(`/attach${q({ itemId: saved.item.id, url: saved.pdfUrl })}`, { method: 'POST', body: bytes })
      await setState(tabId, { item: a.item, pdf: 'attached' })
      return
    } catch (e) {
      problem = e.message
    }
  }
  if (saved.canFindFreePdf) {
    try {
      const a = await call('/findPdf', { method: 'POST', json: { itemId: saved.item.id } })
      await setState(tabId, { item: a.item, pdf: 'attached', pdfFrom: a.source })
      return
    } catch (e) {
      problem = problem ? `${problem} ${e.message}` : e.message
    }
  }
  await setState(tabId, saved.pdfUrl ? { pdf: 'failed', pdfError: problem } : { pdf: 'none' })
}

/** The popup's "Save to" menu changed after saving: move the item. */
async function moveItem(tabId, collectionId) {
  const state = (await chrome.storage.session.get(key(tabId)))[key(tabId)]
  if (!state?.item || state.collectionId === collectionId) return state
  const r = await call('/move', {
    method: 'POST',
    json: { itemId: state.item.id, add: collectionId, remove: state.addedToCollection ? state.collectionId : undefined }
  })
  return setState(tabId, { item: r.item, collectionId, addedToCollection: r.added })
}

async function status() {
  let ping
  try {
    ping = await call('/ping')
  } catch (e) {
    return { state: 'offline', message: e.message }
  }
  if (!ping.paired) return { state: 'unpaired' }
  const { collections } = await call('/collections')
  const { lastCollection } = await chrome.storage.local.get('lastCollection')
  return { state: 'ready', collections, lastCollection: collections.some((c) => c.id === lastCollection) ? lastCollection : '' }
}

async function pair() {
  const { token } = await call('/pair', { method: 'POST' })
  await chrome.storage.local.set({ token })
  return status()
}

const handlers = {
  status: () => status(),
  pair: () => pair(),
  save: (m) => {
    void saveTab(m.tabId, m.collectionId)
    return { started: true }
  },
  move: (m) => moveItem(m.tabId, m.collectionId)
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const handler = sender.id === chrome.runtime.id && handlers[message?.type]
  if (!handler) return false
  Promise.resolve()
    .then(() => handler(message))
    .then(
      (result) => reply({ ok: true, result }),
      (e) => reply({ ok: false, error: e.message, kind: e.kind ?? 'failed' })
    )
  return true
})

chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(key(tabId)))
