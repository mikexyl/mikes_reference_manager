// The popup: connects to the app if needed, starts saving the current tab as
// soon as it opens, and shows how the save (done by the service worker) goes.

const $ = (sel) => document.querySelector(sel)
const select = /** @type {HTMLSelectElement} */ ($('#collection'))
let tabId
let moving = false

async function ask(message) {
  const r = await chrome.runtime.sendMessage(message)
  if (!r?.ok) {
    const e = new Error(r?.error ?? 'Something went wrong.')
    e.kind = r?.kind
    throw e
  }
  return r.result
}

function show(view) {
  for (const s of document.querySelectorAll('[data-view]')) s.hidden = s.dataset.view !== view
  $('[data-footer]').hidden = view !== 'save'
}

function fillCollections(list, selected) {
  select.replaceChildren(new Option('My Library', ''))
  for (const c of list) select.add(new Option(`${' '.repeat(c.depth)}${c.name}`, c.id))
  select.value = selected
}

function render(state) {
  if (!state) return
  if (state.phase === 'error' && (state.errorKind === 'offline' || state.errorKind === 'unpaired')) {
    show(state.errorKind === 'offline' ? 'offline' : 'connect')
    return
  }
  $('[data-saving]').hidden = state.phase !== 'saving'
  $('[data-saved]').hidden = state.phase !== 'saved'
  $('[data-failed]').hidden = state.phase !== 'error'
  if (state.phase === 'saving') $('[data-saving-text]').textContent = state.pdf === 'downloading' ? 'Downloading the PDF…' : 'Saving…'
  if (state.phase === 'error') $('[data-error]').textContent = state.error ?? ''
  if (state.phase !== 'saved') return

  const name = select.selectedOptions[0]?.text.trim() || 'My Library'
  $('[data-status]').textContent = state.created
    ? `Saved to ${name}`
    : `Already in your library${state.addedToCollection ? `, added to ${name}` : ''}`
  $('[data-title]').textContent = state.item.title
  $('[data-byline]').textContent = [state.item.creators, state.item.year, state.item.type].filter(Boolean).join(' · ')
  const pdf = $('[data-pdf]')
  pdf.classList.toggle('ok', state.pdf === 'attached')
  pdf.textContent =
    {
      attached: state.pdfFrom ? `✓ PDF attached (free copy from ${state.pdfFrom})` : '✓ PDF attached',
      downloading: 'Downloading the PDF…',
      none: 'No PDF found on this page.',
      failed: `PDF not attached: ${state.pdfError ?? 'download failed.'}`
    }[state.pdf] ?? ''

  // The menu was changed while the save was still running.
  if (select.value !== (state.collectionId ?? '')) void move()
}

async function move() {
  if (moving) return
  moving = true
  let state
  try {
    state = await ask({ type: 'move', tabId, collectionId: select.value })
  } catch (e) {
    $('[data-pdf]').textContent = `Could not move it: ${e.message}`
  } finally {
    moving = false
  }
  render(state)
}

async function start() {
  show('loading')
  const status = await ask({ type: 'status' }).catch(() => ({ state: 'offline' }))
  if (status.state === 'offline') return show('offline')
  if (status.state === 'unpaired') return show('connect')
  fillCollections(status.collections, status.lastCollection)
  show('save')
  render({ phase: 'saving' })
  await ask({ type: 'save', tabId, collectionId: select.value }).catch((e) => render({ phase: 'error', error: e.message }))
}

chrome.storage.session.onChanged.addListener((changes) => {
  const change = changes[`save:${tabId}`]
  if (change?.newValue) render(change.newValue)
})

select.addEventListener('change', () => {
  void chrome.storage.local.set({ lastCollection: select.value })
  void move()
})

for (const b of document.querySelectorAll('[data-action="retry"]')) b.addEventListener('click', () => void start())

$('[data-action="connect"]').addEventListener('click', async (e) => {
  const button = /** @type {HTMLButtonElement} */ (e.currentTarget)
  button.disabled = true
  $('[data-waiting]').hidden = false
  $('[data-connect-error]').hidden = true
  try {
    await ask({ type: 'pair' })
    await start()
  } catch (err) {
    if (err.kind === 'offline') return show('offline')
    $('[data-connect-error]').textContent = err.message
    $('[data-connect-error]').hidden = false
  } finally {
    button.disabled = false
    $('[data-waiting]').hidden = true
  }
})

// ?tabId= lets the popup be opened in a tab of its own (for testing).
tabId = Number(new URLSearchParams(location.search).get('tabId')) || (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id
void start()
