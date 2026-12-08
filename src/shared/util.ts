import type { Creator, DateValue, Item, ItemData, LibraryRecord } from './types'

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/** Random 12-character id; collisions are negligible for a personal library. */
export function newId(): string {
  const bytes = new Uint8Array(12)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length]
  return out
}

export function nowIso(): string {
  return new Date().toISOString()
}

/** True when `a` should replace `b` (last writer wins, device id breaks ties). */
export function isNewer(a: LibraryRecord, b: LibraryRecord): boolean {
  if (a.dateModified !== b.dateModified) return a.dateModified > b.dateModified
  return a.modifiedBy > b.modifiedBy
}

export function creatorName(c: Creator): string {
  if (c.literal) return c.literal
  return [c.given, c.family].filter(Boolean).join(' ')
}

export function creatorFamily(c: Creator): string {
  return c.literal ?? c.family ?? c.given ?? ''
}

/** "Smith", "Smith and Jones", "Smith et al." */
export function creatorsShort(data: ItemData): string {
  const list = data.author?.length ? data.author : (data.editor ?? [])
  if (!list.length) return ''
  if (list.length === 1) return creatorFamily(list[0])
  if (list.length === 2) return `${creatorFamily(list[0])} and ${creatorFamily(list[1])}`
  return `${creatorFamily(list[0])} et al.`
}

export function itemYear(data: ItemData): number | undefined {
  const y = data.issued?.['date-parts']?.[0]?.[0]
  return typeof y === 'number' && y > 0 ? y : undefined
}

export function formatDate(d?: DateValue): string {
  if (!d) return ''
  const parts = d['date-parts']?.[0] ?? []
  if (!parts.length) return d.raw ?? ''
  return parts.map((p, i) => (i === 0 ? String(p) : String(p).padStart(2, '0'))).join('-')
}

/** Parse "2021", "2021-03", "2021-03-04", "3/2021" or "March 2021" into CSL date parts. */
export function parseDate(input: string): DateValue | undefined {
  const s = input.trim()
  if (!s) return undefined
  let m = s.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?/)
  if (m) {
    const parts = [Number(m[1])]
    if (m[2] && Number(m[2]) > 0) parts.push(Number(m[2]))
    if (m[3] && Number(m[3]) > 0 && parts.length === 2) parts.push(Number(m[3]))
    return { 'date-parts': [parts], raw: s }
  }
  m = s.match(/^(\d{1,2})[/.](\d{4})$/)
  if (m) return { 'date-parts': [[Number(m[2]), Number(m[1])]], raw: s }
  m = s.match(/(\d{4})/)
  if (m) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    const mi = months.findIndex((mo) => s.toLowerCase().includes(mo))
    const parts = [Number(m[1])]
    if (mi >= 0) parts.push(mi + 1)
    return { 'date-parts': [parts], raw: s }
  }
  return { 'date-parts': [], raw: s }
}

/** Parse one "Family, Given" or "Given Family" string. */
export function parseCreator(s: string): Creator | undefined {
  const t = s.trim()
  if (!t) return undefined
  if (t.includes(',')) {
    const [family, ...rest] = t.split(',')
    return { family: family.trim(), given: rest.join(',').trim() || undefined }
  }
  const words = t.split(/\s+/)
  if (words.length === 1) return { family: t }
  return { family: words[words.length - 1], given: words.slice(0, -1).join(' ') }
}

export function formatCreatorForEdit(c: Creator): string {
  if (c.literal) return c.literal
  if (c.given) return `${c.family ?? ''}, ${c.given}`
  return c.family ?? ''
}

/** File-system and URL safe slug from the item's first author, year and title. */
export function fileSlug(data: ItemData): string {
  const ascii = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  const first = data.author?.[0] ?? data.editor?.[0]
  const who = first ? ascii(creatorFamily(first)) : ''
  const year = itemYear(data) ?? ''
  const words = ascii(data.title ?? '')
    .split('-')
    .filter(Boolean)
    .slice(0, 6)
    .join('-')
  const slug = [who + year, words].filter(Boolean).join('-')
  return (slug || 'file').slice(0, 70)
}

export function extensionFor(contentType: string, fallbackName = ''): string {
  if (contentType === 'application/pdf') return 'pdf'
  const m = fallbackName.match(/\.([A-Za-z0-9]{1,8})$/)
  if (m) return m[1].toLowerCase()
  if (contentType === 'text/html') return 'html'
  if (contentType === 'application/epub+zip') return 'epub'
  return 'bin'
}

export function attachmentKey(data: ItemData, attachmentId: string, ext: string): string {
  return `${fileSlug(data)}_${attachmentId}.${ext}`
}

/** Text used by the library search box. */
export function searchText(item: Item): string {
  const d = item.data
  const people = [...(d.author ?? []), ...(d.editor ?? [])].map(creatorName).join(' ')
  return [
    d.title,
    people,
    d['container-title'],
    d['event-title'],
    d.publisher,
    itemYear(d),
    d.DOI,
    d.arxiv,
    d['citation-key'],
    d.abstract,
    item.tags.join(' '),
    item.notes.map((n) => n.html.replace(/<[^>]+>/g, ' ')).join(' ')
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

export function normalizeDoi(doi: string): string {
  return doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .toLowerCase()
}
