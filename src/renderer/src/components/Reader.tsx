import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Annotation, AnnotationType, Item } from '@shared/types'
import { newId, nowIso } from '@shared/util'
import { errorText, Icon, useToast } from '../ui'
import { shortcut } from '../keys'
import type { ReaderTab } from '../App'
import { loadPdfjs, type PdfjsBundle } from '../pdfjs'

export const COLORS = ['#ffd400', '#ff6666', '#5fb236', '#2ea8e5', '#a28ae5', '#e56eee', '#f19837', '#aaaaaa']

type Tool = 'select' | 'highlight' | 'note'

interface PageViewLike {
  div: HTMLDivElement
  id: number
  pdfPage?: { getViewport(o: { scale: number; rotation?: number }): ViewportLike; rotate: number }
  viewport: ViewportLike & { clone(o: { scale: number }): ViewportLike }
  rotation: number
}

interface ViewportLike {
  width: number
  height: number
  convertToViewportPoint(x: number, y: number): number[]
  convertToPdfPoint(x: number, y: number): number[]
}

interface SelectionPopup {
  x: number
  y: number
  perPage: Map<number, number[][]>
  text: string
}

/** Unscaled viewport of a page (CSS px at 100%), used for overlay coordinates. */
function baseViewport(pv: PageViewLike): ViewportLike {
  return pv.viewport.clone({ scale: 1 })
}

/** Merges the many small rects of a text selection into one rect per line. */
export function mergeLineRects(rects: number[][]): number[][] {
  const sorted = [...rects].sort((a, b) => b[3] - a[3] || a[0] - b[0])
  const lines: number[][] = []
  for (const r of sorted) {
    const h = r[3] - r[1]
    const line = lines.find((l) => {
      const overlap = Math.min(l[3], r[3]) - Math.max(l[1], r[1])
      const gap = Math.max(r[0] - l[2], l[0] - r[2])
      return overlap > 0.5 * Math.min(h, l[3] - l[1]) && gap < 1.5 * h
    })
    if (line) {
      line[0] = Math.min(line[0], r[0])
      line[1] = Math.min(line[1], r[1])
      line[2] = Math.max(line[2], r[2])
      line[3] = Math.max(line[3], r[3])
    } else lines.push([...r])
  }
  return lines
}

function annotationBox(a: Annotation): number[] | undefined {
  const pts: number[][] = []
  for (const r of a.rects ?? []) pts.push([r[0], r[1]], [r[2], r[3]])
  for (const p of a.paths ?? []) for (let i = 0; i + 1 < p.length; i += 2) pts.push([p[i], p[i + 1]])
  if (!pts.length) return undefined
  return [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1]))
  ]
}

export function Reader({ tab, item, active }: { tab: ReaderTab; item?: Item; active: boolean }) {
  const toast = useToast()
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<HTMLDivElement>(null)
  const pdfRef = useRef<{
    bundle: PdfjsBundle
    viewer: InstanceType<PdfjsBundle['viewer']['PDFViewer']>
    eventBus: InstanceType<PdfjsBundle['viewer']['EventBus']>
    task: { destroy(): Promise<void> }
  }>(null)
  const attachment = item?.attachments.find((a) => a.id === tab.attId)
  const [anns, setAnns] = useState<Annotation[]>(() => attachment?.annotations ?? [])
  const annsRef = useRef(anns)
  annsRef.current = anns
  const lastSaved = useRef(JSON.stringify(attachment?.annotations ?? []))
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(0)
  const [scale, setScale] = useState('page-width')
  const [tool, setTool] = useState<Tool>('select')
  const [color, setColor] = useState(COLORS[0])
  const [selected, setSelected] = useState<string>()
  const selectedRef = useRef<string | undefined>(undefined)
  selectedRef.current = selected
  const [popup, setPopup] = useState<SelectionPopup>()
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findInfo, setFindInfo] = useState('')
  const [showSidebar, setShowSidebar] = useState(true)
  const findRef = useRef<HTMLInputElement>(null)

  // Take annotation changes made on another computer (when we have no unsaved edits).
  useEffect(() => {
    const incoming = JSON.stringify(attachment?.annotations ?? [])
    if (incoming !== lastSaved.current && !saveTimer.current) {
      lastSaved.current = incoming
      setAnns(attachment?.annotations ?? [])
    }
  }, [attachment?.annotations])

  const updateAnns = useCallback(
    (fn: (a: Annotation[]) => Annotation[]) => {
      setAnns((prev) => {
        const next = fn(prev)
        clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(() => {
          saveTimer.current = undefined
          lastSaved.current = JSON.stringify(next)
          window.api.saveAnnotations(tab.itemId, tab.attId, next).catch((e) => toast(errorText(e), 'error'))
        }, 500)
        return next
      })
    },
    [tab.itemId, tab.attId, toast]
  )

  // ---------- drawing the overlay on each rendered page ----------

  const drawPage = useCallback((pv: PageViewLike) => {
    const base = baseViewport(pv)
    let layer = pv.div.querySelector<SVGSVGElement>(':scope > svg.rm-ann-layer')
    if (!layer) {
      layer = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      layer.classList.add('rm-ann-layer')
      const text = pv.div.querySelector(':scope > .textLayer')
      pv.div.insertBefore(layer, text ?? null)
    }
    layer.setAttribute('viewBox', `0 0 ${base.width} ${base.height}`)
    layer.setAttribute('preserveAspectRatio', 'none')
    const pageIndex = pv.id - 1
    const parts: string[] = []
    const pt = (x: number, y: number) => base.convertToViewportPoint(x, y)
    const rectOf = (r: number[]) => {
      const [ax, ay] = pt(r[0], r[1])
      const [bx, by] = pt(r[2], r[3])
      return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) }
    }
    for (const a of annsRef.current) {
      if (a.page !== pageIndex) continue
      const sel = a.id === selectedRef.current ? ' rm-selected' : ''
      if (a.type === 'highlight') {
        for (const r of a.rects ?? []) {
          const b = rectOf(r)
          parts.push(`<rect class="rm-hl${sel}" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${a.color}" />`)
        }
      } else if (a.type === 'underline') {
        for (const r of a.rects ?? []) {
          const b = rectOf(r)
          parts.push(`<rect class="rm-ul${sel}" x="${b.x}" y="${b.y + b.h - 1.5}" width="${b.w}" height="1.5" fill="${a.color}" />`)
        }
      } else if (a.type === 'ink') {
        for (const p of a.paths ?? []) {
          const pts: string[] = []
          for (let i = 0; i + 1 < p.length; i += 2) pts.push(pt(p[i], p[i + 1]).join(','))
          parts.push(
            `<polyline class="rm-ink${sel}" points="${pts.join(' ')}" stroke="${a.color}" stroke-width="${a.width ?? 2}" fill="none" />`
          )
        }
      } else if (a.type === 'note') {
        const r = a.rects?.[0]
        if (r) {
          const b = rectOf(r)
          const s = Math.max(14, Math.min(b.w, b.h) || 22)
          parts.push(
            `<g class="rm-note${sel}"><rect x="${b.x}" y="${b.y}" width="${s}" height="${s}" rx="2" fill="${a.color}" /><path d="M${b.x + 4} ${b.y + 6}h${s - 8}M${b.x + 4} ${b.y + 10}h${s - 8}M${b.x + 4} ${b.y + 14}h${s - 11}" stroke="rgba(0,0,0,.55)" stroke-width="1.2"/></g>`
          )
        }
      }
    }
    layer.innerHTML = parts.join('')
  }, [])

  const redrawAll = useCallback(() => {
    const v = pdfRef.current?.viewer
    if (!v) return
    for (let i = 0; i < v.pagesCount; i++) {
      const pv = v.getPageView(i) as PageViewLike | undefined
      if (pv?.div?.querySelector('.canvasWrapper') || pv?.div?.querySelector('svg.rm-ann-layer')) drawPage(pv)
    }
  }, [drawPage])

  useEffect(() => {
    redrawAll()
  }, [anns, selected, redrawAll])

  // ---------- loading the PDF ----------

  useEffect(() => {
    let disposed = false
    const container = containerRef.current!
    const viewerDiv = viewerRef.current!
    ;(async () => {
      try {
        const [bundle, payload] = await Promise.all([loadPdfjs(), window.api.readPdf(tab.itemId, tab.attId)])
        if (disposed) return
        const { pdfjsLib, viewer: V } = bundle
        const eventBus = new V.EventBus()
        const linkService = new V.PDFLinkService({ eventBus, externalLinkTarget: V.LinkTarget.BLANK })
        const findController = new V.PDFFindController({ eventBus, linkService })
        const viewer = new V.PDFViewer({ container, viewer: viewerDiv, eventBus, linkService, findController, textLayerMode: 1 })
        linkService.setViewer(viewer)
        const task = pdfjsLib.getDocument({
          data: payload.data,
          cMapUrl: bundle.assets.cMapUrl,
          cMapPacked: true,
          standardFontDataUrl: bundle.assets.standardFontDataUrl,
          wasmUrl: bundle.assets.wasmUrl
        })
        const doc = await task.promise
        if (disposed) {
          void task.destroy()
          return
        }
        pdfRef.current = { bundle, viewer, eventBus, task }
        eventBus.on('pagesinit', () => {
          viewer.currentScaleValue = 'page-width'
          setPages(doc.numPages)
          setLoading(false)
        })
        eventBus.on('pagechanging', (e: { pageNumber: number }) => setPage(e.pageNumber))
        eventBus.on('scalechanging', (e: { scale: number; presetValue?: string }) => setScale(e.presetValue ?? String(e.scale)))
        const onRendered = (e: { source: PageViewLike }) => drawPage(e.source)
        eventBus.on('pagerendered', onRendered)
        eventBus.on('textlayerrendered', onRendered)
        eventBus.on('updatefindmatchescount', (e: { matchesCount: { current: number; total: number } }) =>
          setFindInfo(e.matchesCount.total ? `${e.matchesCount.current} of ${e.matchesCount.total}` : 'No matches')
        )
        eventBus.on('updatefindcontrolstate', (e: { state: number; matchesCount?: { current: number; total: number } }) => {
          if (e.state === 1) setFindInfo('No matches')
          else if (e.matchesCount?.total) setFindInfo(`${e.matchesCount.current} of ${e.matchesCount.total}`)
        })
        viewer.setDocument(doc as never)
        linkService.setDocument(doc as never)
      } catch (e) {
        if (!disposed) {
          setError(errorText(e))
          setLoading(false)
        }
      }
    })()
    return () => {
      disposed = true
      const cur = pdfRef.current
      pdfRef.current = null
      if (cur) {
        cur.viewer.setDocument(null as never)
        void cur.task.destroy()
      }
    }
  }, [tab.itemId, tab.attId, drawPage])

  // Flush pending saves when the tab closes.
  useEffect(
    () => () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        void window.api.saveAnnotations(tab.itemId, tab.attId, annsRef.current)
      }
    },
    [tab.itemId, tab.attId]
  )

  // ---------- selection → highlight ----------

  const pageViewOf = (el: Element | null): PageViewLike | undefined => {
    const pageDiv = el?.closest<HTMLDivElement>('.page[data-page-number]')
    const v = pdfRef.current?.viewer
    if (!pageDiv || !v) return undefined
    return v.getPageView(Number(pageDiv.dataset.pageNumber) - 1) as PageViewLike
  }

  /** Client (screen) point -> PDF point on the given page. */
  const toPdf = (pv: PageViewLike, clientX: number, clientY: number): number[] => {
    const r = pv.div.getBoundingClientRect()
    const base = baseViewport(pv)
    const k = base.width / pv.div.clientWidth
    const lx = (clientX - r.left - pv.div.clientLeft) * k
    const ly = (clientY - r.top - pv.div.clientTop) * k
    return base.convertToPdfPoint(lx, ly)
  }

  const onMouseUp = (e: React.MouseEvent) => {
    if (tool === 'note') {
      const pv = pageViewOf(e.target as Element)
      if (!pv) return
      const [x, y] = toPdf(pv, e.clientX, e.clientY)
      const a: Annotation = {
        id: newId(),
        type: 'note',
        page: pv.id - 1,
        rects: [[x, y - 22, x + 22, y]],
        color,
        comment: '',
        created: nowIso(),
        modified: nowIso()
      }
      updateAnns((list) => [...list, a])
      setSelected(a.id)
      setTool('select')
      setShowSidebar(true)
      return
    }
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount || !containerRef.current?.contains(sel.anchorNode)) {
      setPopup(undefined)
      // A plain click: select the annotation under the pointer, if any.
      const pv = pageViewOf(e.target as Element)
      if (!pv) return
      const [x, y] = toPdf(pv, e.clientX, e.clientY)
      const hit = [...annsRef.current].reverse().find((a) => {
        if (a.page !== pv.id - 1) return false
        if (a.type === 'highlight' || a.type === 'underline') return a.rects?.some((r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3])
        const b = annotationBox(a)
        return !!b && x >= b[0] - 3 && x <= b[2] + 3 && y >= b[1] - 3 && y <= b[3] + 3
      })
      setSelected(hit?.id)
      if (hit) document.getElementById(`ann-${hit.id}`)?.scrollIntoView({ block: 'nearest' })
      return
    }
    const range = sel.getRangeAt(0)
    const perPage = new Map<number, number[][]>()
    const pageDivs = [...containerRef.current.querySelectorAll<HTMLDivElement>('.page[data-page-number]')]
    const heights: number[] = []
    const clientRects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5)
    for (const r of clientRects) heights.push(r.height)
    const median = heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)] ?? 0
    for (const r of clientRects) {
      if (median && r.height > median * 3) continue // whole-block rects from layout elements
      const cy = r.top + r.height / 2
      const pageDiv = pageDivs.find((d) => {
        const b = d.getBoundingClientRect()
        return cy >= b.top && cy <= b.bottom && r.left < b.right && r.right > b.left
      })
      if (!pageDiv) continue
      const pv = pdfRef.current!.viewer.getPageView(Number(pageDiv.dataset.pageNumber) - 1) as PageViewLike
      const [x1, y1] = toPdf(pv, r.left, r.bottom)
      const [x2, y2] = toPdf(pv, r.right, r.top)
      const rect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
      const list = perPage.get(pv.id - 1) ?? []
      list.push(rect)
      perPage.set(pv.id - 1, list)
    }
    if (!perPage.size) return
    const text = sel.toString().replace(/\s+/g, ' ').trim()
    if (tool === 'highlight') {
      createFromSelection('highlight', color, perPage, text)
      sel.removeAllRanges()
      return
    }
    const hostRect = containerRef.current.getBoundingClientRect()
    const last = clientRects[clientRects.length - 1]
    setPopup({
      x: Math.min(last.right - hostRect.left, hostRect.width - 260),
      y: last.bottom - hostRect.top + containerRef.current.scrollTop + 6,
      perPage,
      text
    })
  }

  const createFromSelection = (type: AnnotationType, c: string, perPage: Map<number, number[][]>, text: string) => {
    const now = nowIso()
    const created = [...perPage.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([pageIndex, rects], i) => ({
        id: newId(),
        type,
        page: pageIndex,
        rects: mergeLineRects(rects),
        text: i === 0 ? text : undefined,
        color: c,
        created: now,
        modified: now
      }))
    updateAnns((list) => [...list, ...created])
    setSelected(created[0]?.id)
    setPopup(undefined)
    window.getSelection()?.removeAllRanges()
  }

  // ---------- toolbar actions ----------

  const viewer = () => pdfRef.current?.viewer
  const setZoom = (v: string) => {
    const vw = viewer()
    if (vw) vw.currentScaleValue = v
  }
  const runFind = (findPrevious = false, again = true) => {
    pdfRef.current?.eventBus.dispatch('find', {
      source: null,
      type: again ? 'again' : '',
      query: findQuery,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious,
      matchDiacritics: false
    })
  }
  useEffect(() => {
    if (!findOpen) return
    const t = setTimeout(() => findQuery && runFind(false, false), 200)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, findOpen])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const typing = (e.target as HTMLElement).closest('input, textarea, [contenteditable]')
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFindOpen(true)
        setTimeout(() => findRef.current?.select(), 0)
      } else if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        viewer()?.increaseScale()
      } else if (mod && e.key === '-') {
        e.preventDefault()
        viewer()?.decreaseScale()
      } else if (mod && e.key === '0') {
        e.preventDefault()
        setZoom('page-width')
      } else if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && selectedRef.current) {
        e.preventDefault()
        const id = selectedRef.current
        updateAnns((list) => list.filter((a) => a.id !== id))
        setSelected(undefined)
      } else if (e.key === 'Escape') {
        setPopup(undefined)
        setSelected(undefined)
        setTool('select')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, updateAnns])

  const scrollTo = (a: Annotation) => {
    setSelected(a.id)
    const box = annotationBox(a)
    viewer()?.scrollPageIntoView({
      pageNumber: a.page + 1,
      destArray: box ? [null, { name: 'XYZ' }, box[0] - 20, box[3] + 60, null] : undefined
    } as never)
  }

  const sortedAnns = useMemo(
    () => [...anns].sort((a, b) => a.page - b.page || (annotationBox(b)?.[3] ?? 0) - (annotationBox(a)?.[3] ?? 0)),
    [anns]
  )

  const selectedAnn = anns.find((a) => a.id === selected)

  return (
    <div className="reader">
      <div className="reader-bar">
        <button className={`icon-btn ${showSidebar ? 'on' : ''}`} title="Annotations" onClick={() => setShowSidebar(!showSidebar)}>
          <Icon name="sidebar" />
        </button>
        <span className="divider" />
        <input
          className="page-input"
          value={page}
          onChange={(e) => setPage(Number(e.target.value) || 1)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && viewer()) viewer()!.currentPageNumber = Math.max(1, Math.min(pages, page))
          }}
        />
        <span className="muted">/ {pages}</span>
        <span className="divider" />
        <button className="icon-btn" title={`Zoom out (${shortcut('-')})`} onClick={() => viewer()?.decreaseScale()}>
          <Icon name="zoomOut" />
        </button>
        <select
          className="zoom-select"
          value={['auto', 'page-fit', 'page-width'].includes(scale) ? scale : 'custom'}
          onChange={(e) => setZoom(e.target.value)}
        >
          <option value="page-width">Fit width</option>
          <option value="page-fit">Fit page</option>
          <option value="auto">Auto</option>
          {!['auto', 'page-fit', 'page-width'].includes(scale) && <option value="custom">{Math.round(Number(scale) * 100)}%</option>}
          <option value="1">100%</option>
          <option value="1.5">150%</option>
          <option value="2">200%</option>
        </select>
        <button className="icon-btn" title={`Zoom in (${shortcut('+')})`} onClick={() => viewer()?.increaseScale()}>
          <Icon name="zoomIn" />
        </button>
        <span className="divider" />
        <button
          className={`icon-btn ${tool === 'highlight' ? 'on' : ''}`}
          title="Highlight tool: select text to highlight"
          onClick={() => setTool(tool === 'highlight' ? 'select' : 'highlight')}
        >
          <Icon name="highlight" />
        </button>
        <button
          className={`icon-btn ${tool === 'note' ? 'on' : ''}`}
          title="Note tool: click on the page to add a note"
          onClick={() => setTool(tool === 'note' ? 'select' : 'note')}
        >
          <Icon name="note" />
        </button>
        <div className="swatches">
          {COLORS.map((c) => (
            <button
              key={c}
              className={`swatch ${c === color ? 'on' : ''}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
              title="Annotation color"
            />
          ))}
        </div>
        <span className="spacer" />
        {findOpen ? (
          <div className="find-box">
            <Icon name="search" size={14} />
            <input
              ref={findRef}
              value={findQuery}
              placeholder="Find in document"
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runFind(e.shiftKey)
                if (e.key === 'Escape') {
                  setFindOpen(false)
                  setFindQuery('')
                  pdfRef.current?.eventBus.dispatch('findbarclose', { source: null })
                }
              }}
            />
            <span className="muted small">{findQuery ? findInfo : ''}</span>
            <button className="icon-btn small" onClick={() => runFind(true)} title="Previous (Shift+Enter)">
              ↑
            </button>
            <button className="icon-btn small" onClick={() => runFind(false)} title="Next (Enter)">
              ↓
            </button>
          </div>
        ) : (
          <button className="icon-btn" title={`Find (${shortcut('F')})`} onClick={() => setFindOpen(true)}>
            <Icon name="search" />
          </button>
        )}
      </div>
      <div className="reader-body">
        {showSidebar && (
          <aside className="ann-sidebar">
            <div className="ann-head">
              {anns.length} annotation{anns.length === 1 ? '' : 's'}
            </div>
            {sortedAnns.length === 0 && <div className="muted ann-empty">Select text to highlight it, or use the note tool.</div>}
            {sortedAnns.map((a) => (
              <div key={a.id} id={`ann-${a.id}`} className={`ann-card ${a.id === selected ? 'selected' : ''}`} onClick={() => scrollTo(a)}>
                <div className="ann-meta">
                  <span className="ann-color" style={{ background: a.color }} />
                  <span>
                    {a.type === 'highlight' ? 'Highlight' : a.type === 'underline' ? 'Underline' : a.type === 'ink' ? 'Drawing' : 'Note'} ·
                    p. {a.page + 1}
                  </span>
                  <span className="spacer" />
                  <button
                    className="icon-btn small"
                    title="Delete"
                    onClick={(e) => {
                      e.stopPropagation()
                      updateAnns((list) => list.filter((x) => x.id !== a.id))
                    }}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </div>
                {a.text && (
                  <div className="ann-text" style={{ borderColor: a.color }}>
                    {a.text}
                  </div>
                )}
                {a.id === selected ? (
                  <textarea
                    className="ann-comment"
                    autoFocus={a.type === 'note'}
                    placeholder="Add a comment"
                    defaultValue={a.comment ?? ''}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => {
                      const v = e.target.value
                      if (v !== (a.comment ?? ''))
                        updateAnns((list) => list.map((x) => (x.id === a.id ? { ...x, comment: v, modified: nowIso() } : x)))
                    }}
                  />
                ) : (
                  a.comment && <div className="ann-comment-view">{a.comment}</div>
                )}
                {a.id === selected && (
                  <div className="swatches small" onClick={(e) => e.stopPropagation()}>
                    {COLORS.map((c) => (
                      <button
                        key={c}
                        className={`swatch ${c === a.color ? 'on' : ''}`}
                        style={{ background: c }}
                        onClick={() => updateAnns((list) => list.map((x) => (x.id === a.id ? { ...x, color: c, modified: nowIso() } : x)))}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </aside>
        )}
        <div className={`pdf-host tool-${tool}`}>
          <div ref={containerRef} className="pdf-container" onMouseUp={onMouseUp}>
            <div ref={viewerRef} className="pdfViewer" />
            {popup && (
              <div
                className="sel-popup"
                style={{ left: popup.x, top: popup.y }}
                onMouseUp={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.preventDefault()}
              >
                {COLORS.slice(0, 5).map((c) => (
                  <button
                    key={c}
                    className="swatch"
                    style={{ background: c }}
                    title="Highlight"
                    onClick={() => createFromSelection('highlight', c, popup.perPage, popup.text)}
                  />
                ))}
                <button className="btn small" onClick={() => createFromSelection('underline', color, popup.perPage, popup.text)}>
                  Underline
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    void navigator.clipboard.writeText(popup.text)
                    setPopup(undefined)
                  }}
                >
                  Copy
                </button>
              </div>
            )}
          </div>
          {loading && <div className="reader-msg">Loading PDF…</div>}
          {error && <div className="reader-msg error">{error}</div>}
          {selectedAnn && !showSidebar && <div className="reader-hint">Press Delete to remove the selected annotation</div>}
        </div>
      </div>
    </div>
  )
}
