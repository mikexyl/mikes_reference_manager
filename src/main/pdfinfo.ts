import { findIdentifiersInText } from './metadata'

export interface PdfInfo {
  pages: number
  doi?: string
  arxiv?: string
  /** Best guess at the title: the PDF's own Title field if it looks real, else the largest text on page 1. */
  title?: string
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjsPromise: Promise<PdfJs> | undefined

function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs')
  return pdfjsPromise
}

type TextItem = import('pdfjs-dist/types/src/display/api').TextItem

function plausibleTitle(t: unknown): t is string {
  if (typeof t !== 'string') return false
  const s = t.trim()
  if (s.length < 12 || s.length > 300) return false
  if (/^(untitled|microsoft word|title|paper|document|main|manuscript)\b/i.test(s)) return false
  if (/\.(pdf|docx?|tex|dvi)$/i.test(s) || /^[\w-]+$/.test(s)) return false
  return /\s/.test(s)
}

/** Text with the largest font on the first page, joined across lines. */
function largestText(items: TextItem[]): string | undefined {
  const sized = items.filter((i) => i.str.trim() && i.height > 0)
  if (!sized.length) return undefined
  const max = Math.max(...sized.map((i) => i.height))
  const title = sized
    .filter((i) => i.height >= max * 0.92)
    .map((i) => i.str.trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return title.length >= 8 && title.length <= 300 ? title : undefined
}

export async function readPdfInfo(data: Uint8Array): Promise<PdfInfo> {
  const pdfjs = await loadPdfJs()
  const task = pdfjs.getDocument({ data: data.slice(), disableFontFace: true, verbosity: 0 })
  const doc = await task.promise
  try {
    const info: PdfInfo = { pages: doc.numPages }
    const meta = await doc.getMetadata().catch(() => undefined)
    const docInfo = (meta?.info ?? {}) as Record<string, unknown>
    const xmp = meta?.metadata
    const xmpDoi = xmp?.get('prism:doi') ?? xmp?.get('dc:identifier')
    let text = [docInfo.Subject, docInfo.Keywords, typeof xmpDoi === 'string' ? xmpDoi : ''].filter(Boolean).join(' ')
    let firstPageItems: TextItem[] = []
    for (let p = 1; p <= Math.min(2, doc.numPages); p++) {
      const page = await doc.getPage(p)
      const tc = await page.getTextContent()
      const items = tc.items.filter((i): i is TextItem => 'str' in i)
      if (p === 1) firstPageItems = items
      text += '\n' + items.map((i) => i.str).join(' ')
    }
    Object.assign(info, findIdentifiersInText(text))
    const xmpTitle = xmp?.get('dc:title')
    info.title = [docInfo.Title, xmpTitle].find(plausibleTitle) ?? largestText(firstPageItems)
    return info
  } finally {
    await task.destroy()
  }
}
