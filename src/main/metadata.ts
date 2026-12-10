import { XMLParser } from 'fast-xml-parser'
import type { Creator, ItemData, ItemType } from '@shared/types'
import { parseDate } from '@shared/util'

// Metadata lookup from public, key-free services:
//   DOI   -> doi.org content negotiation (Crossref, DataCite, mEDRA...) as CSL-JSON
//   arXiv -> export.arxiv.org Atom API
//   ISBN  -> Open Library
//   title -> Crossref bibliographic search, then DOI lookup
//   arXiv <-> published version -> the DOI arXiv lists, OpenAlex (which links a paper's
//            copies), then a title-and-author search of Crossref or arXiv
// No personal data is sent; only the identifier or title being looked up.

export const USER_AGENT = 'MikesShelf (desktop reference manager; +https://github.com/mikexyl/mikes_reference_manager)'

export type Identifier =
  { kind: 'doi'; value: string } | { kind: 'arxiv'; value: string } | { kind: 'isbn'; value: string } | { kind: 'title'; value: string }

export interface LookupResult {
  data: ItemData
  /** Direct link to a freely available PDF (arXiv). */
  pdfUrl?: string
  /** arXiv only: the DOI of the journal or conference version, as the authors gave it to arXiv. */
  publishedDoi?: string
}

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>]+)/i
const ARXIV_OLD_RE = /\b(?:arxiv[:\s/]*(?:abs\/|pdf\/)?)([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?\b/i

export function cleanDoi(doi: string): string {
  return doi.replace(/[.,;:)\]}>]+$/, '').replace(/\/(full|abstract|pdf)$/i, '')
}

/** Recognises a DOI, arXiv id, ISBN or URL; anything else is treated as a title. */
export function parseIdentifier(input: string): Identifier | undefined {
  const s = input.trim()
  if (!s) return undefined
  const arxivUrl = s.match(/arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:v\d+)?(?:\.pdf)?(?:[?#].*)?$/i)
  if (arxivUrl) return { kind: 'arxiv', value: arxivUrl[1] }
  const arxivDoi = s.match(/10\.48550\/arxiv\.(\S+?)(v\d+)?$/i)
  if (arxivDoi) return { kind: 'arxiv', value: arxivDoi[1] }
  const doi = s.match(DOI_RE)
  if (doi) return { kind: 'doi', value: cleanDoi(doi[1]) }
  if (/^(arxiv:\s*)?\d{4}\.\d{4,5}(v\d+)?$/i.test(s)) return { kind: 'arxiv', value: s.replace(/^arxiv:\s*/i, '').replace(/v\d+$/, '') }
  const old = s.match(/^(?:arxiv:\s*)?([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/i)
  if (old) return { kind: 'arxiv', value: old[1] }
  const digits = s.replace(/^isbn[:\s]*/i, '').replace(/[-\s]/g, '')
  if (/^(\d{9}[\dX]|\d{13})$/i.test(digits) && isValidIsbn(digits)) return { kind: 'isbn', value: digits.toUpperCase() }
  return { kind: 'title', value: s }
}

export function isValidIsbn(isbn: string): boolean {
  if (isbn.length === 10) {
    let sum = 0
    for (let i = 0; i < 10; i++) sum += (isbn[i] === 'X' ? 10 : Number(isbn[i])) * (10 - i)
    return sum % 11 === 0
  }
  let sum = 0
  for (let i = 0; i < 13; i++) sum += Number(isbn[i]) * (i % 2 ? 3 : 1)
  return sum % 10 === 0
}

/** Finds a DOI or arXiv id inside free text (e.g. a PDF's first page). */
export function findIdentifiersInText(text: string): { doi?: string; arxiv?: string } {
  const out: { doi?: string; arxiv?: string } = {}
  const doi = text.match(DOI_RE)
  if (doi && !/^10\.48550\//i.test(doi[1])) out.doi = cleanDoi(doi[1])
  const ax = text.match(/arxiv[:\s]*(\d{4}\.\d{4,5})(v\d+)?/i) ?? text.match(ARXIV_OLD_RE)
  if (ax) out.arxiv = ax[1]
  else if (doi && /^10\.48550\/arxiv\./i.test(doi[1])) out.arxiv = doi[1].replace(/^10\.48550\/arxiv\./i, '').replace(/v\d+$/, '')
  return out
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 20000): Promise<Response> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), ms)
  try {
    return await fetch(url, { ...init, signal: ctl.signal, headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) } })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error(`Timed out contacting ${new URL(url).host}`)
    throw new Error(`Could not reach ${new URL(url).host}: ${(e as Error).message}`)
  } finally {
    clearTimeout(t)
  }
}

export const CROSSREF_TYPES: Record<string, ItemType> = {
  'journal-article': 'article-journal',
  'proceedings-article': 'paper-conference',
  'book-chapter': 'chapter',
  'book-section': 'chapter',
  'book-part': 'chapter',
  book: 'book',
  monograph: 'book',
  'edited-book': 'book',
  'reference-book': 'book',
  'posted-content': 'article',
  report: 'report',
  dissertation: 'thesis',
  dataset: 'dataset',
  standard: 'standard',
  'reference-entry': 'entry-encyclopedia'
}

const CSL_TYPES = new Set<string>([
  'article-journal',
  'paper-conference',
  'article',
  'book',
  'chapter',
  'thesis',
  'report',
  'webpage',
  'software',
  'dataset',
  'patent',
  'manuscript',
  'speech',
  'article-magazine',
  'article-newspaper',
  'entry-encyclopedia',
  'post-weblog',
  'standard',
  'document'
])

function first(v: unknown): string | undefined {
  if (Array.isArray(v)) return v.length ? String(v[0]) : undefined
  if (v == null || v === '') return undefined
  return String(v)
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Strips JATS/HTML tags from Crossref abstracts. */
export function cleanAbstract(s?: string): string | undefined {
  if (!s) return undefined
  const t = decodeEntities(
    s
      .replace(/<jats:title>[^<]*<\/jats:title>/gi, '')
      .replace(/<\/(jats:)?p>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return t || undefined
}

function cslPeople(list: unknown): Creator[] | undefined {
  if (!Array.isArray(list) || !list.length) return undefined
  return list
    .map((p: Record<string, unknown>) => {
      if (p.literal || p.name) return { literal: String(p.literal ?? p.name) }
      const c: Creator = {}
      if (p.family) c.family = String(p.family)
      if (p.given) c.given = String(p.given)
      return c
    })
    .filter((c) => c.family || c.given || c.literal)
}

/** Normalises CSL-JSON from Crossref/DataCite into our ItemData. */
export function normalizeCsl(csl: Record<string, unknown>): ItemData {
  const rawType = String(csl.type ?? '')
  const type: ItemType = ((CSL_TYPES.has(rawType) ? rawType : CROSSREF_TYPES[rawType]) as ItemType) ?? 'article-journal'
  const dateSrc = (csl.issued ?? csl['published-print'] ?? csl['published-online'] ?? csl.published) as
    { 'date-parts'?: number[][] } | undefined
  const parts = dateSrc?.['date-parts']?.[0]?.filter((n) => typeof n === 'number' && !Number.isNaN(n))
  const event = csl.event as string | { name?: string } | undefined
  const data: ItemData = {
    type: type || 'article-journal',
    title: first(csl.title) && decodeEntities(first(csl.title)!.replace(/\s+/g, ' ').trim()),
    author: cslPeople(csl.author),
    editor: cslPeople(csl.editor),
    'container-title': first(csl['container-title']) && decodeEntities(first(csl['container-title'])!),
    'container-title-short': first(csl['container-title-short']),
    'collection-title': first(csl['collection-title']),
    'event-title': first(csl['event-title']) ?? (typeof event === 'string' ? event : event?.name),
    publisher: first(csl.publisher),
    'publisher-place': first(csl['publisher-place']) ?? first(csl['publisher-location']),
    issued: parts?.length ? { 'date-parts': [parts] } : undefined,
    volume: first(csl.volume),
    issue: first(csl.issue),
    page: first(csl.page),
    number: first(csl.number),
    edition: first(csl.edition),
    DOI: first(csl.DOI),
    URL: first(csl.URL),
    ISBN: first(csl.ISBN),
    ISSN: first(csl.ISSN),
    abstract: cleanAbstract(first(csl.abstract)),
    language: first(csl.language)
  }
  if (data['event-title'] && data['event-title'] === data['container-title'] && type !== 'paper-conference') {
    delete data['event-title']
  }
  return prune(data)
}

export function prune<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) {
    const v = o[k]
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete o[k]
  }
  return o
}

export async function lookupDoi(doi: string): Promise<LookupResult> {
  const res = await fetchWithTimeout(`https://doi.org/${encodeURIComponent(doi).replace(/%2F/g, '/')}`, {
    headers: { Accept: 'application/vnd.citationstyles.csl+json' }
  })
  if (res.status === 404) throw new Error(`DOI not found: ${doi}`)
  if (!res.ok) throw new Error(`DOI lookup failed (${res.status})`)
  const csl = (await res.json()) as Record<string, unknown>
  const data = normalizeCsl(csl)
  data.DOI = data.DOI ?? doi
  return { data }
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: false })

/** fast-xml-parser's output is untyped. */
type XmlNode = any

function arxivEntries(body: string): XmlNode[] {
  const feed = xml.parse(body)?.feed
  const entries = Array.isArray(feed?.entry) ? feed.entry : feed?.entry ? [feed.entry] : []
  return entries.filter((e: { id?: unknown; title?: unknown }) => e?.title && !String(e.id ?? '').includes('api/errors'))
}

export function parseArxivAtom(body: string, id: string): LookupResult {
  const entry = arxivEntries(body)[0]
  if (!entry) throw new Error(`arXiv paper not found: ${id}`)
  return arxivEntry(entry)
}

/** All papers in an arXiv search result. */
export function parseArxivFeed(body: string): LookupResult[] {
  return arxivEntries(body).map(arxivEntry)
}

function arxivEntry(entry: XmlNode): LookupResult {
  const text = (v: unknown) =>
    String((v && typeof v === 'object' ? (v as Record<string, unknown>)['#text'] : v) ?? '')
      .replace(/\s+/g, ' ')
      .trim()
  const authors = (Array.isArray(entry.author) ? entry.author : [entry.author]).filter(Boolean)
  const links = (Array.isArray(entry.link) ? entry.link : [entry.link]).filter(Boolean)
  const pdf = links.find((l: Record<string, string>) => l['@title'] === 'pdf' || l['@type'] === 'application/pdf')
  const absId = text(entry.id).replace(/^https?:\/\/arxiv\.org\/abs\//, '')
  const bareId = absId.replace(/v\d+$/, '')
  const published = text(entry.published)
  const data: ItemData = prune({
    type: 'article' as ItemType,
    title: text(entry.title),
    author: authors.map((a: { name: unknown }) => {
      const name = text(a.name)
      const parts = name.split(' ')
      return parts.length > 1 ? { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') } : { literal: name }
    }),
    abstract: text(entry.summary),
    issued: parseDate(published.slice(0, 10)),
    publisher: 'arXiv',
    number: `arXiv:${bareId}`,
    URL: `https://arxiv.org/abs/${bareId}`,
    DOI: `10.48550/arXiv.${bareId}`,
    arxiv: bareId,
    note: entry['arxiv:journal_ref'] ? `Published in: ${text(entry['arxiv:journal_ref'])}` : undefined
  })
  if (data.issued) delete data.issued.raw
  const publishedDoi = parseIdentifier(text(entry['arxiv:doi']))
  return {
    data,
    pdfUrl: pdf?.['@href'] ? String(pdf['@href']).replace(/^http:/, 'https:') : `https://arxiv.org/pdf/${absId}`,
    publishedDoi: publishedDoi?.kind === 'doi' ? publishedDoi.value : undefined
  }
}

export async function lookupArxiv(id: string): Promise<LookupResult> {
  const res = await fetchWithTimeout(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`)
  if (!res.ok) throw new Error(`arXiv lookup failed (${res.status})`)
  return parseArxivAtom(await res.text(), id)
}

export async function lookupIsbn(isbn: string): Promise<LookupResult> {
  const res = await fetchWithTimeout(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`)
  if (!res.ok) throw new Error(`ISBN lookup failed (${res.status})`)
  const body = (await res.json()) as Record<string, Record<string, unknown>>
  const b = body[`ISBN:${isbn}`]
  if (!b) throw new Error(`ISBN not found: ${isbn}`)
  const names = (v: unknown) => (Array.isArray(v) ? v.map((x: { name: string }) => x.name) : [])
  const data: ItemData = prune({
    type: 'book' as ItemType,
    title: [b.title, b.subtitle].filter(Boolean).join(': '),
    author: names(b.authors).map((n) => {
      const parts = n.split(' ')
      return parts.length > 1 ? { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') } : { literal: n }
    }),
    publisher: names(b.publishers)[0],
    'publisher-place': names(b.publish_places)[0],
    issued: typeof b.publish_date === 'string' ? parseDate(b.publish_date) : undefined,
    'number-of-pages': b.number_of_pages ? String(b.number_of_pages) : undefined,
    ISBN: isbn,
    URL: typeof b.url === 'string' ? b.url : undefined
  })
  return { data }
}

function titleWords(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2)
}

/** Share of the query's words found in the candidate title (0..1). */
export function titleSimilarity(query: string, candidate: string): number {
  const q = titleWords(query)
  if (!q.length) return 0
  const c = new Set(titleWords(candidate))
  const hits = q.filter((w) => c.has(w)).length
  const lenPenalty = Math.min(1, q.length / Math.max(1, c.size))
  return (hits / q.length) * (0.7 + 0.3 * lenPenalty)
}

export async function searchByTitle(title: string): Promise<LookupResult> {
  const url = `https://api.crossref.org/works?rows=5&select=DOI,title,score&query.bibliographic=${encodeURIComponent(title)}`
  const res = await fetchWithTimeout(url)
  if (!res.ok) throw new Error(`Crossref search failed (${res.status})`)
  const body = (await res.json()) as { message?: { items?: { DOI: string; title?: string[] }[] } }
  const best = (body.message?.items ?? [])
    .map((it) => ({ it, sim: titleSimilarity(title, it.title?.[0] ?? '') }))
    .sort((a, b) => b.sim - a.sim)[0]
  if (!best || best.sim < 0.75) throw new Error('No confident match found for that title.')
  return lookupDoi(best.it.DOI)
}

// ---------- preprints and their published versions ----------

/** What OpenAlex knows about a work: its main DOI and where copies of it are. */
export interface OpenAlexWork {
  doi?: string
  locations?: { landing_page_url?: string | null; pdf_url?: string | null }[]
}

export function isArxivDoi(doi: string): boolean {
  return /^10\.48550\/arxiv\./i.test(doi.trim())
}

/** OpenAlex merges a preprint and its journal or conference version into one work. */
export async function lookupOpenAlex(doi: string): Promise<OpenAlexWork | undefined> {
  const res = await fetchWithTimeout(
    `https://api.openalex.org/works/doi:${encodeURIComponent(doi).replace(/%2F/g, '/')}?select=doi,locations`,
    {},
    10000
  )
  if (res.status === 404) return undefined
  if (!res.ok) throw new Error(`OpenAlex lookup failed (${res.status})`)
  return (await res.json()) as OpenAlexWork
}

/** The work's DOI, unless that is only the arXiv one (nothing published, or no DOI for it). */
export function publishedDoiOf(work: OpenAlexWork | undefined): string | undefined {
  const id = work?.doi ? parseIdentifier(work.doi) : undefined
  return id?.kind === 'doi' && !isArxivDoi(id.value) ? id.value : undefined
}

/** The arXiv ID among the work's copies. */
export function arxivIdOf(work: OpenAlexWork | undefined): string | undefined {
  for (const l of work?.locations ?? []) {
    for (const u of [l.landing_page_url, l.pdf_url]) {
      if (!u || !/^https?:\/\/(www\.|export\.)?arxiv\.org\//i.test(u)) continue
      const id = parseIdentifier(u)
      if (id?.kind === 'arxiv') return id.value
    }
  }
  return undefined
}

/** Two records are of the same paper: titles may differ a little between preprint and published version. */
export function sameWork(a: ItemData, b: ItemData): boolean {
  if (!a.title || !b.title) return false
  return titleSimilarity(a.title, b.title) >= 0.7 && titleSimilarity(b.title, a.title) >= 0.7
}

function plainName(s?: string): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .trim()
}

/** The first authors' family names agree ("Rodriguez" and "Gómez Rodríguez" do). */
export function sameFirstAuthor(a?: string, b?: string): boolean {
  const x = plainName(a)
  const y = plainName(b)
  return !!x && !!y && (x === y || x.endsWith(` ${y}`) || y.endsWith(` ${x}`))
}

const PUBLISHED_TYPES = new Set(['journal-article', 'proceedings-article', 'book-chapter'])

export interface CrossrefHit {
  DOI: string
  type?: string
  title?: string[]
  author?: { family?: string }[]
  issued?: { 'date-parts'?: (number | null)[][] }
}

/**
 * The journal or conference version of a preprint among Crossref search results: same title
 * (nearly), same first author, published around the same time. Reposts are not it.
 */
export function pickPublishedVersion(hits: CrossrefHit[], preprint: ItemData): string | undefined {
  const year = preprint.issued?.['date-parts']?.[0]?.[0]
  for (const h of hits) {
    const title = h.title?.[0]
    if (!PUBLISHED_TYPES.has(h.type ?? '') || !title || !preprint.title) continue
    if (titleSimilarity(preprint.title, title) < 0.85 || titleSimilarity(title, preprint.title) < 0.85) continue
    if (!sameFirstAuthor(preprint.author?.[0]?.family, h.author?.[0]?.family)) continue
    const y = h.issued?.['date-parts']?.[0]?.[0]
    if (year && y && (y < year - 1 || y > year + 6)) continue
    return h.DOI
  }
  return undefined
}

async function searchCrossrefFor(preprint: ItemData): Promise<string | undefined> {
  const family = preprint.author?.[0]?.family
  if (!preprint.title || !family) return undefined
  const url =
    'https://api.crossref.org/works?rows=5&select=DOI,title,author,issued,type' +
    `&query.bibliographic=${encodeURIComponent(preprint.title)}&query.author=${encodeURIComponent(family)}`
  const res = await fetchWithTimeout(url, {}, 10000)
  if (!res.ok) throw new Error(`Crossref search failed (${res.status})`)
  const body = (await res.json()) as { message?: { items?: CrossrefHit[] } }
  return pickPublishedVersion(body.message?.items ?? [], preprint)
}

/** An arXiv search for a paper: words of its title and its first author's family name. */
export function arxivSearchQuery(paper: ItemData): string | undefined {
  const family = plainName(paper.author?.[0]?.family).split(' ').pop()
  const words = [...new Set((paper.title ?? '').split(/[^A-Za-z]+/).filter((w) => w.length >= 4))].slice(0, 6)
  if (!family || words.length < 2) return undefined
  return [`au:${family}`, ...words.map((w) => `ti:${w}`)].join(' AND ')
}

async function searchArxivFor(published: ItemData): Promise<string | undefined> {
  const query = arxivSearchQuery(published)
  if (!query) return undefined
  const res = await fetchWithTimeout(`https://export.arxiv.org/api/query?max_results=5&search_query=${encodeURIComponent(query)}`)
  if (!res.ok) throw new Error(`arXiv search failed (${res.status})`)
  const match = parseArxivFeed(await res.text()).find(
    (r) => sameWork(r.data, published) && sameFirstAuthor(r.data.author?.[0]?.family, published.author?.[0]?.family)
  )
  return match?.data.arxiv
}

/** The published version's details, keeping the arXiv ID (and arXiv's abstract when the publisher gives none). */
export function withPreprint(published: ItemData, preprint: ItemData): ItemData {
  return prune({ ...published, arxiv: preprint.arxiv, abstract: published.abstract ?? preprint.abstract })
}

async function findPublishedVersion(preprint: LookupResult): Promise<LookupResult | undefined> {
  const candidates: (() => Promise<string | undefined>)[] = [
    async () => preprint.publishedDoi,
    async () => publishedDoiOf(await lookupOpenAlex(`10.48550/arXiv.${preprint.data.arxiv}`)),
    () => searchCrossrefFor(preprint.data)
  ]
  const tried = new Set<string>()
  for (const next of candidates) {
    try {
      const doi = await next()
      if (!doi || isArxivDoi(doi) || tried.has(doi.toLowerCase())) continue
      tried.add(doi.toLowerCase())
      const published = await lookupDoi(doi)
      if (sameWork(published.data, preprint.data)) return published
    } catch {
      /* try the next source */
    }
  }
  return undefined
}

/**
 * An arXiv paper, described as published (journal or conference, pages, DOI)
 * when it has been, so the venue shows; the PDF stays arXiv's free copy.
 */
export async function lookupArxivPaper(id: string): Promise<LookupResult> {
  const preprint = await lookupArxiv(id)
  const published = await findPublishedVersion(preprint)
  return published ? { data: withPreprint(published.data, preprint.data), pdfUrl: preprint.pdfUrl } : preprint
}

/** The arXiv ID of a published paper's free copy, checked against the paper's title. */
export async function findArxivCopy(published: ItemData): Promise<string | undefined> {
  if (!published.DOI || isArxivDoi(published.DOI)) return undefined
  const linked = arxivIdOf(await lookupOpenAlex(cleanDoi(published.DOI)).catch(() => undefined))
  if (linked && sameWork((await lookupArxiv(linked)).data, published)) return linked
  return searchArxivFor(published)
}

export async function lookup(id: Identifier): Promise<LookupResult> {
  switch (id.kind) {
    case 'doi':
      return lookupDoi(id.value)
    case 'arxiv':
      return lookupArxivPaper(id.value)
    case 'isbn':
      return lookupIsbn(id.value)
    case 'title':
      return searchByTitle(id.value)
  }
}

/** Downloads a PDF from a URL, checking that it really is a PDF. */
export async function downloadPdf(url: string): Promise<Uint8Array> {
  const res = await fetchWithTimeout(url, { redirect: 'follow' }, 120000)
  if (!res.ok) throw new Error(`Download failed (${res.status})`)
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.length < 5 || String.fromCharCode(...buf.slice(0, 5)) !== '%PDF-') throw new Error('The download is not a PDF.')
  return buf
}
