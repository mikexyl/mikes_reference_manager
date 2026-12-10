import type { Creator, ItemData, ItemType } from '@shared/types'
import { parseCreator, parseDate } from '@shared/util'
import { cleanAbstract, cleanDoi, parseIdentifier, type Identifier } from './metadata'

// Reads what the browser extension captured from a page (its <meta> tags,
// JSON-LD blocks and URL) and works out what the page is about.
//
// Publisher pages almost all carry Highwire Press tags (citation_title,
// citation_doi, citation_pdf_url...), because Google Scholar asks for them.
// Dublin Core, PRISM, OpenGraph and JSON-LD fill in for the rest. IEEE Xplore
// has none of these: the extension sends the record its pages embed instead.
// Everything in a capture comes from a web page, so it is treated as untrusted text.

/** What the extension reads from the open tab. */
export interface PageCapture {
  url: string
  title?: string
  contentType?: string
  /** [name or property, content] of each <meta> tag. */
  meta: [string, string][]
  /** Text of each <script type="application/ld+json">. */
  jsonLd: string[]
  /** href of <link rel="canonical">. */
  canonical?: string
  /** IEEE Xplore: the paper's record (xplGlobal.document.metadata), for its paper page, PDF view or PDF. */
  ieee?: Record<string, unknown>
}

export interface PageInfo {
  /** Identifiers to look up online, best first. */
  identifiers: Identifier[]
  /** What the page itself says: used when lookups fail, and to fill gaps in what they return. */
  data: ItemData
  /** The page describes a paper, book or report (rather than being an ordinary web page). */
  scholarly: boolean
  /** Link to the full-text PDF, if the page gives one. */
  pdfUrl?: string
  /** The tab shows a PDF file itself. */
  isPdf: boolean
}

const MAX_META = 1500
const MAX_LD = 20
const MAX_TEXT = 20000
const MAX_RECORD = 500_000

function str(v: unknown, max = MAX_TEXT): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s ? s.slice(0, max) : undefined
}

function httpUrl(v: unknown, base?: string): string | undefined {
  const s = str(v, 4000)
  if (!s) return undefined
  try {
    const u = new URL(s, base)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined
  } catch {
    return undefined
  }
}

/** Checks the shape of a capture sent by the extension and trims oversized parts. */
export function readCapture(raw: unknown): PageCapture {
  const r = (raw ?? {}) as Record<string, unknown>
  const url = httpUrl(r.url)
  if (!url) throw new Error('The page address is missing or is not a web address.')
  const meta: [string, string][] = []
  if (Array.isArray(r.meta)) {
    for (const m of r.meta.slice(0, MAX_META)) {
      if (!Array.isArray(m)) continue
      const name = str(m[0], 200)
      const content = str(m[1])
      if (name && content) meta.push([name.toLowerCase(), content])
    }
  }
  const jsonLd = Array.isArray(r.jsonLd)
    ? r.jsonLd
        .slice(0, MAX_LD)
        .map((s) => str(s, 200000))
        .filter((s): s is string => !!s)
    : []
  const ieee =
    /(^|\.)ieeexplore\.ieee\.org$/i.test(new URL(url).hostname) &&
    r.ieee &&
    typeof r.ieee === 'object' &&
    !Array.isArray(r.ieee) &&
    JSON.stringify(r.ieee).length <= MAX_RECORD
      ? (r.ieee as Record<string, unknown>)
      : undefined
  return {
    url,
    title: str(r.title, 1000),
    contentType: str(r.contentType, 200)?.toLowerCase(),
    meta,
    jsonLd,
    canonical: httpUrl(r.canonical, url),
    ieee
  }
}

/** An identifier in the page's own address: an arXiv link, or a DOI in the path (/doi/10.1145/...). */
export function identifierFromUrl(url: string): Identifier | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  // Query strings carry tracking tokens that would be read as part of a DOI.
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* keep it encoded */
  }
  const bare = `${u.host}${path}`
  const id = parseIdentifier(bare.replace(/\.pdf$/i, '').replace(/\/(fulltext\.html|epdf|full|abstract|pdf)$/i, ''))
  return id && (id.kind === 'doi' || id.kind === 'arxiv') ? id : undefined
}

// ---------- JSON-LD ----------

interface LdWork {
  type: string
  title?: string
  authors: Creator[]
  date?: string
  publisher?: string
  container?: string
  description?: string
  doi?: string
}

const LD_TYPES = new Set([
  'scholarlyarticle',
  'medicalscholarlyarticle',
  'article',
  'newsarticle',
  'reportagenewsarticle',
  'blogposting',
  'techarticle',
  'report',
  'thesis',
  'book',
  'chapter'
])

function ldText(v: unknown): string | undefined {
  if (typeof v === 'string') return str(v, 2000)
  if (Array.isArray(v)) return ldText(v[0])
  if (v && typeof v === 'object') return ldText((v as Record<string, unknown>).name)
  return undefined
}

function ldDoi(node: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [node.doi, node.sameAs, node['@id'], node.identifier]
  const flat = candidates.flatMap((c) => (Array.isArray(c) ? c : [c]))
  for (const c of flat) {
    const v = typeof c === 'string' ? c : c && typeof c === 'object' ? (c as Record<string, unknown>).value : undefined
    if (typeof v !== 'string') continue
    const id = parseIdentifier(v)
    if (id?.kind === 'doi') return id.value
  }
  return undefined
}

/** The main creative work described by the page's JSON-LD, if any. */
export function readJsonLd(blocks: string[]): LdWork | undefined {
  const nodes: Record<string, unknown>[] = []
  const collect = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(collect)
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      nodes.push(o)
      if (o['@graph']) collect(o['@graph'])
    }
  }
  for (const b of blocks) {
    try {
      collect(JSON.parse(b))
    } catch {
      /* broken JSON-LD is common; skip it */
    }
  }
  for (const n of nodes) {
    const types = (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]).map((t) => String(t ?? '').toLowerCase())
    const type = types.find((t) => LD_TYPES.has(t))
    if (!type) continue
    const people = (Array.isArray(n.author) ? n.author : n.author ? [n.author] : []) as unknown[]
    const authors = people
      .map((p) => ldText(p))
      .filter((s): s is string => !!s && !/^https?:/i.test(s))
      .map((s) => parseCreator(s))
      .filter((c): c is Creator => !!c)
    return {
      type,
      title: ldText(n.headline) ?? ldText(n.name),
      authors,
      date: ldText(n.datePublished) ?? ldText(n.dateCreated),
      publisher: ldText(n.publisher),
      container: ldText(n.isPartOf),
      description: ldText(n.description),
      doi: ldDoi(n)
    }
  }
  return undefined
}

// ---------- the page ----------

function pages(first?: string, last?: string): string | undefined {
  if (!first) return undefined
  return last && last !== first ? `${first}-${last}` : first
}

function date(s?: string) {
  if (!s) return undefined
  const d = parseDate(s)
  if (!d?.['date-parts']?.[0]?.length) return undefined
  delete d.raw
  return d
}

function people(names: string[]): Creator[] | undefined {
  const list = names
    .flatMap((n) => (n.includes(';') ? n.split(';') : [n]))
    .filter((n) => !/^https?:/i.test(n.trim()))
    .map((n) => parseCreator(n))
    .filter((c): c is Creator => !!c)
  return list.length ? list : undefined
}

function prune(d: ItemData): ItemData {
  for (const k of Object.keys(d) as (keyof ItemData)[]) {
    const v = d[k]
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete d[k]
  }
  return d
}

// ---------- IEEE Xplore ----------

function plain(v: unknown, max = MAX_TEXT): string | undefined {
  const s = typeof v === 'number' ? String(v) : str(v, max)
  return s && cleanAbstract(s)?.replace(/\s+/g, ' ')
}

function ieeeType(rec: Record<string, unknown>): ItemType {
  const is = (k: string) => rec[k] === true
  const kind = String(rec.contentType ?? '').toLowerCase()
  if (is('isConference') || kind === 'conferences') return 'paper-conference'
  if (is('isStandard') || kind === 'standards') return 'standard'
  if (is('isChapter')) return 'chapter'
  if (is('isBook') || is('isBookWithoutChapters') || kind === 'books') return 'book'
  if (kind === 'magazines') return 'article-magazine'
  if (is('isJournal') || is('isEarlyAccess') || kind === 'periodicals' || kind === 'journals' || kind === 'early access articles') {
    return 'article-journal'
  }
  return 'document'
}

/** The first value of a list of {format, value} such as IEEE's ISBNs and ISSNs. */
function firstValue(v: unknown): string | undefined {
  return Array.isArray(v) ? v.map((x) => plain((x as Record<string, unknown>)?.value, 40)).find(Boolean) : undefined
}

/** Reads the record IEEE Xplore embeds in its pages (the one Zotero's IEEE translator uses too). */
export function readIeee(rec: Record<string, unknown>, capture: PageCapture): PageInfo | undefined {
  const title = plain(rec.formulaStrippedArticleTitle) ?? plain(rec.title)
  if (!title) return undefined
  const isPdf = capture.contentType === 'application/pdf'
  const number = plain(rec.articleNumber, 20)
  const doiId = parseIdentifier(plain(rec.doi, 300) ?? '')
  const doi = doiId?.kind === 'doi' ? doiId.value : undefined
  const type = ieeeType(rec)
  const authors = (Array.isArray(rec.authors) ? rec.authors : [])
    .map((a: Record<string, unknown>) => {
      const family = plain(a?.lastName, 200)
      const given = plain(a?.firstName, 200)
      return family ? { family, ...(given ? { given } : {}) } : parseCreator(plain(a?.name, 300) ?? '')
    })
    .filter((c): c is Creator => !!c)
  const year = plain(rec.publicationYear, 10)
  let issued = date(plain(rec.publicationDate, 100))
  if (year && /^\d{4}$/.test(year) && issued?.['date-parts']?.[0]?.[0] !== Number(year)) issued = { 'date-parts': [[Number(year)]] }
  const venue = type === 'book' || type === 'standard' ? undefined : (plain(rec.displayPublicationTitle) ?? plain(rec.publicationTitle))
  const data: ItemData = {
    type,
    title,
    author: authors.length ? authors : undefined,
    'container-title': venue,
    issued,
    volume: plain(rec.volume, 50),
    issue: plain(rec.issue, 50),
    page: pages(plain(rec.startPage, 20), plain(rec.endPage, 20)),
    publisher: plain(rec.publisher, 200),
    ISBN: firstValue(rec.isbn),
    ISSN: firstValue(rec.issn),
    DOI: doi && cleanDoi(doi),
    abstract: cleanAbstract(str(rec.abstract)),
    URL: number && /^\d+$/.test(number) ? `https://ieeexplore.ieee.org/document/${number}` : capture.url
  }
  return {
    identifiers: doi ? [{ kind: 'doi', value: cleanDoi(doi) }] : [],
    data: prune(data),
    scholarly: true,
    pdfUrl: isPdf ? capture.url : httpUrl(rec.pdfUrl, 'https://ieeexplore.ieee.org/'),
    isPdf
  }
}

export function readPage(capture: PageCapture): PageInfo {
  if (capture.ieee) {
    const info = readIeee(capture.ieee, capture)
    if (info) return info
  }
  const byName = new Map<string, string[]>()
  for (const [k, v] of capture.meta) byName.set(k, [...(byName.get(k) ?? []), v])
  const all = (...names: string[]) => names.flatMap((n) => byName.get(n) ?? [])
  const one = (...names: string[]) => all(...names)[0]
  const ld = readJsonLd(capture.jsonLd)
  const isPdf = capture.contentType === 'application/pdf'

  // Identifiers, most trustworthy first.
  const identifiers: Identifier[] = []
  const add = (id: Identifier | undefined, kinds: Identifier['kind'][]) => {
    if (!id || !kinds.includes(id.kind)) return
    if (!identifiers.some((x) => x.kind === id.kind && x.value.toLowerCase() === id.value.toLowerCase())) identifiers.push(id)
  }
  for (const v of all('citation_doi', 'prism.doi', 'bepress_citation_doi', 'dc.identifier', 'dcterms.identifier', 'dc.identifier.doi')) {
    add(parseIdentifier(v), ['doi', 'arxiv'])
  }
  if (ld?.doi) add({ kind: 'doi', value: ld.doi }, ['doi'])
  for (const v of all('citation_arxiv_id')) add(parseIdentifier(`arXiv:${v.replace(/^arxiv:\s*/i, '')}`), ['arxiv'])
  add(identifierFromUrl(capture.url), ['doi', 'arxiv'])
  if (capture.canonical) add(identifierFromUrl(capture.canonical), ['doi', 'arxiv'])
  for (const v of all('citation_isbn', 'book:isbn')) add(parseIdentifier(v), ['isbn'])

  const doi = identifiers.find((i) => i.kind === 'doi')?.value
  const arxiv = identifiers.find((i) => i.kind === 'arxiv')?.value
  const isbn = identifiers.find((i) => i.kind === 'isbn')?.value

  const journal = one('citation_journal_title', 'prism.publicationname')
  const conference = one('citation_conference_title', 'citation_conference')
  const book = one('citation_book_title', 'citation_inbook_title')
  const thesisBy = one('citation_dissertation_institution')
  const reportBy = one('citation_technical_report_institution')
  const citationTitle = one('citation_title')
  const scholarly =
    identifiers.length > 0 || !!citationTitle || !!journal || ld?.type === 'scholarlyarticle' || ld?.type === 'medicalscholarlyarticle'

  const url = capture.canonical ?? httpUrl(one('og:url'), capture.url) ?? capture.url
  const pdfUrl = isPdf ? capture.url : httpUrl(one('citation_pdf_url', 'bepress_citation_pdf_url'), capture.url)

  let data: ItemData
  if (scholarly) {
    let type: ItemType = 'document'
    if (conference) type = 'paper-conference'
    else if (journal) type = 'article-journal'
    else if (book) type = 'chapter'
    else if (thesisBy) type = 'thesis'
    else if (reportBy) type = 'report'
    else if (isbn) type = 'book'
    else if (arxiv) type = 'article'
    else if (ld?.type === 'scholarlyarticle') type = 'article-journal'
    data = {
      type,
      title: citationTitle ?? one('dc.title', 'dcterms.title') ?? ld?.title ?? capture.title,
      author:
        people(all('citation_author')) ?? people(all('dc.creator', 'dcterms.creator')) ?? (ld?.authors.length ? ld.authors : undefined),
      'container-title': conference ?? journal ?? book ?? ld?.container,
      issued: date(
        one(
          'citation_publication_date',
          'citation_date',
          'citation_cover_date',
          'citation_online_date',
          'prism.publicationdate',
          'dc.date',
          'dcterms.issued',
          'dcterms.date',
          'citation_year'
        ) ?? ld?.date
      ),
      volume: one('citation_volume', 'prism.volume'),
      issue: one('citation_issue', 'prism.number'),
      page: pages(one('citation_firstpage', 'prism.startingpage'), one('citation_lastpage', 'prism.endingpage')),
      publisher: thesisBy ?? reportBy ?? one('citation_publisher', 'dc.publisher', 'dcterms.publisher') ?? ld?.publisher,
      number: one('citation_technical_report_number'),
      ISSN: one('citation_issn', 'prism.issn', 'prism.eissn'),
      ISBN: isbn,
      DOI: doi && cleanDoi(doi),
      arxiv,
      abstract: cleanAbstract(one('citation_abstract', 'dcterms.abstract', 'dc.description', 'description') ?? ld?.description),
      language: one('citation_language', 'dc.language'),
      URL: httpUrl(one('citation_abstract_html_url', 'citation_fulltext_html_url'), capture.url) ?? url
    }
  } else {
    let type: ItemType = 'webpage'
    if (ld?.type === 'blogposting') type = 'post-weblog'
    else if (ld?.type === 'newsarticle' || ld?.type === 'reportagenewsarticle') type = 'article-newspaper'
    const today = new Date()
    data = {
      type,
      title: ld?.title ?? one('og:title', 'twitter:title') ?? capture.title ?? url,
      author: (ld?.authors.length ? ld.authors : undefined) ?? people(all('author', 'article:author', 'parsely-author')),
      'container-title': one('og:site_name', 'application-name') ?? ld?.publisher,
      issued: date(ld?.date ?? one('article:published_time', 'date', 'pubdate', 'parsely-pub-date')),
      abstract: cleanAbstract(one('description', 'og:description', 'twitter:description') ?? ld?.description),
      URL: url,
      accessed: { 'date-parts': [[today.getFullYear(), today.getMonth() + 1, today.getDate()]] }
    }
  }
  if (data.title) data.title = data.title.replace(/\s+/g, ' ').trim()
  return { identifiers, data: prune(data), scholarly, pdfUrl, isPdf }
}

/** Fields found online win; the page fills in what they lack (often the abstract or URL). */
export function mergePageData(found: ItemData, page: ItemData): ItemData {
  const out: Record<string, unknown> = { ...found }
  for (const [k, v] of Object.entries(page)) if (out[k] === undefined && v !== undefined) out[k] = v
  return out as unknown as ItemData
}
