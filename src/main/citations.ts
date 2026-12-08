// Citation export. For items with a DOI the bibliographic record is fetched from
// Crossref (the publisher's own deposit) rather than taken from the library, so
// what goes into a paper matches the published version. BibTeX is then written
// by toBibtex(), and formatted references come from Crossref's citation
// formatter in the chosen CSL style.
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { asciiFold, makeCitationKey, toBibtex, uniqueKey } from '@shared/bibtex'
import { CITATION_STYLES, type Creator, type Item, type ItemData, type ItemType } from '@shared/types'
import { normalizeDoi } from '@shared/util'
import { CROSSREF_TYPES, fetchWithTimeout, prune } from './metadata'
import { writeFileAtomic } from './store'

const DAY = 24 * 3600 * 1000
const FRESH_FOR = 30 * DAY // Crossref records rarely change; refetch monthly
const MISSING_FOR = 7 * DAY // a DOI Crossref doesn't know (yet)
// Crossref's public pool allows one request at a time: 5 record lookups or 1 search per second.
const LOOKUP_GAP = 220
const SEARCH_GAP = 1050
const PARALLEL = 4 // items prepared at once; their requests still go out one by one

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

interface Cache {
  /** By lower-case DOI; null = no registry knows it. */
  records: Record<string, { fetched: number; data: ItemData | null }>
  /** By "doi|style". */
  references: Record<string, { fetched: number; html: string }>
  /** Title searches for items without a DOI, by "title|first author"; null = no exact match. */
  searches: Record<string, { fetched: number; doi: string | null }>
}

export interface BibtexResult {
  text: string
  count: number
  /** Items whose record came from Crossref/doi.org. */
  fromCrossref: number
  /** Of those, items without a DOI that were found on Crossref by their exact title. */
  foundByTitle: number
  /** Items with a DOI whose record could not be fetched; their library data was used. */
  offline: string[]
  /** Citation keys given to items that had none (already saved by the caller's callback). */
  keysAdded: number
  /** Keys used by more than one exported item. */
  duplicateKeys: string[]
}

export interface ReferenceResult {
  text: string
  html: string
  count: number
  /** Titles of items left out: no DOI, or the formatter failed. */
  skipped: string[]
}

/** True for DOIs that only name an arXiv preprint; the arXiv record in the library is the source for those. */
const isArxivDoi = (doi: string) => /^10\.48550\//i.test(doi)

const fold = (s: string | undefined) => asciiFold(s ?? '').toLowerCase()
const words = (s: string | undefined) =>
  fold(s)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
const initials = (s: string | undefined) =>
  words(s)
    .map((w) => w[0])
    .join('')
/** Title as letters and digits only, for exact matching ("Multi-Map" and "Multimap" agree). */
const titleKey = (s: string | undefined) => words(s?.replace(/<[^>]+>/g, '')).join('')

const shouting = (s: string | undefined) => !!s && /\p{Lu}{3}/u.test(s) && s === s.toUpperCase()

/** Is this the same person, written the same way or with initials? */
function samePerson(a: Creator, b: Creator): boolean {
  if (a.literal || b.literal) return !!a.literal && fold(a.literal) === fold(b.literal)
  const all = (c: Creator) =>
    words(`${c.given ?? ''} ${c.family ?? ''}`)
      .sort()
      .join(' ')
  if (all(a) === all(b)) return true // same words, perhaps split between given and family differently
  return words(a.family).join(' ') === words(b.family).join(' ') && initials(a.given) === initials(b.given)
}

/**
 * Publishers' deposits often lose accents or shorten given names (IEEE sends
 * "Tardos, Juan D." for Juan D. Tardós). Where the library names the same person,
 * keep the library's spelling.
 */
export function mergeCreators(remote: Creator[] | undefined, local: Creator[] | undefined): Creator[] | undefined {
  if (!remote?.length || !local?.length || remote.length !== local.length) return remote
  return remote.map((r, i) => {
    const l = local[i]
    if (!samePerson(r, l)) return r
    const richer = (c: Creator) => `${c.given ?? ''}${c.family ?? ''}${c.literal ?? ''}`.length
    const text = (c: Creator) => `${c.given ?? ''}${c.family ?? ''}${c.literal ?? ''}`
    // The library's copy wins when it carries accents or fuller names, or isn't in capitals.
    if (shouting(text(r)) && !shouting(text(l))) return l
    return /[^\x00-\x7f]/.test(text(l)) || richer(l) > richer(r) ? l : r
  })
}

const CITED_TYPES = [
  'journal-article',
  'proceedings-article',
  'book-chapter',
  'book',
  'monograph',
  'edited-book',
  'report',
  'dissertation',
  'standard'
]

function people(list: unknown): Creator[] | undefined {
  if (!Array.isArray(list) || !list.length) return undefined
  return list
    .map((p: Record<string, unknown>): Creator => {
      if (p.name && !p.family) return { literal: String(p.name) }
      return prune({ family: p.family ? String(p.family) : undefined, given: p.given ? String(p.given) : undefined })
    })
    .filter((c) => c.family || c.given || c.literal)
}

const SERIES_RE = /lecture notes|advances in|studies in|communications in|springer proceedings|\bseries\b|transactions on computational/i

/** A Crossref REST API work as ItemData. */
export function fromCrossrefWork(m: Record<string, unknown>): ItemData {
  const list = (k: string) => (Array.isArray(m[k]) ? (m[k] as unknown[]).map(String).filter(Boolean) : [])
  const str = (k: string) => (m[k] == null || m[k] === '' ? undefined : String(m[k]))
  const type: ItemType = CROSSREF_TYPES[String(m.type)] ?? 'article-journal'
  // Book chapters list the series and the book ("Lecture Notes in Computer Science",
  // "Computer Vision – ECCV 2014"); the book is what a citation names.
  const containers = list('container-title')
  let container = containers[0]
  let series: string | undefined
  if (containers.length > 1) {
    series = containers.find((c) => SERIES_RE.test(c)) ?? containers[0]
    container = containers.find((c) => c !== series) ?? containers[containers.length - 1]
  }
  const title = list('title')[0]
  const subtitle = list('subtitle')[0]
  const event = m.event as { name?: string; location?: string } | undefined
  // Journal articles appear online months before their issue; cite the issue's date, which matches the volume.
  const date = ((type === 'article-journal' ? m['published-print'] : undefined) ??
    m.issued ??
    m['published-print'] ??
    m['published-online']) as { 'date-parts'?: number[][] } | undefined
  const parts = date?.['date-parts']?.[0]?.filter((n) => typeof n === 'number' && !Number.isNaN(n))
  return prune({
    type,
    title: title && subtitle && !title.toLowerCase().includes(subtitle.toLowerCase()) ? `${title}: ${subtitle}` : title,
    author: people(m.author),
    editor: people(m.editor),
    'container-title': container,
    'container-title-short': list('short-container-title')[0],
    'collection-title': series,
    'event-title': event?.name,
    publisher: str('publisher'),
    // A conference paper's "address" is where the conference was.
    'publisher-place': str('publisher-location') ?? (type === 'paper-conference' ? event?.location : undefined),
    issued: parts?.length ? { 'date-parts': [parts] } : undefined,
    volume: str('volume'),
    issue: str('issue'),
    page: str('page') ?? str('article-number'),
    DOI: str('DOI'),
    URL: str('URL'),
    ISBN: list('ISBN')[0]
  }) as ItemData
}

export class Citations {
  private cache: Cache = { records: {}, references: {}, searches: {} }
  private queue: Promise<unknown> = Promise.resolve()
  private lastRequest = 0
  /** Called as items are prepared: (done, total). */
  onProgress?: (done: number, total: number) => void

  constructor(
    private readonly cacheFile: string,
    private readonly http: Fetch = fetchWithTimeout,
    private readonly gaps = { lookup: LOOKUP_GAP, search: SEARCH_GAP }
  ) {
    try {
      this.cache = { ...this.cache, ...JSON.parse(readFileSync(cacheFile, 'utf8')) }
    } catch {
      /* no cache yet */
    }
  }

  private save(): void {
    mkdirSync(dirname(this.cacheFile), { recursive: true })
    writeFileAtomic(this.cacheFile, JSON.stringify(this.cache))
  }

  /** Crossref's record for a DOI, cached. null = not a Crossref DOI; undefined = could not be fetched. */
  async record(doi: string): Promise<ItemData | null | undefined> {
    const key = normalizeDoi(doi)
    const hit = this.cache.records[key]
    if (hit && Date.now() - hit.fetched < (hit.data ? FRESH_FOR : MISSING_FOR)) return hit.data
    const path = encodeURIComponent(key).replace(/%2F/g, '/')
    try {
      let data: ItemData | null = null
      const res = await this.withRetry(() => this.send(`https://api.crossref.org/works/${path}`, undefined, this.gaps.lookup))
      if (res.ok) data = fromCrossrefWork(((await res.json()) as { message: Record<string, unknown> }).message)
      // 404: registered elsewhere (DataCite repositories, Zenodo...), whose records are
      // often thinner than the library's own; the library's data is used for those.
      else if (res.status !== 404) return hit?.data
      this.cache.records[key] = { fetched: Date.now(), data }
      return data
    } catch {
      return hit?.data // offline: an old copy is better than none
    }
  }

  /** Sends requests to Crossref one at a time, spaced to stay within its limits. */
  private send(url: string, init: RequestInit | undefined, gap: number): Promise<Response> {
    const run = this.queue.then(async () => {
      const wait = this.lastRequest + gap - Date.now()
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      try {
        return await this.http(url, init)
      } finally {
        this.lastRequest = Date.now()
      }
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  private async withRetry(call: () => Promise<Response>): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await call()
      if ((res.status !== 429 && res.status < 500) || attempt === 2) return res
      const wait = Number(res.headers.get('retry-after')) || 2 ** attempt
      await new Promise((r) => setTimeout(r, Math.min(wait, 10) * 1000))
    }
  }

  /**
   * The DOI of an item that has none, found on Crossref by an exact match of title,
   * first author and year (one year either way, for preprints published later).
   * Preprints, web pages and software are not looked up.
   */
  async findDoi(d: ItemData): Promise<string | undefined> {
    if (d.DOI || !d.title || ['article', 'webpage', 'post-weblog', 'software', 'dataset', 'patent', 'document'].includes(d.type)) return
    const author = d.author?.[0]
    const family = author?.family ?? author?.literal
    const key = `${titleKey(d.title)}|${fold(family)}`
    const hit = this.cache.searches[key]
    if (hit && Date.now() - hit.fetched < (hit.doi ? FRESH_FOR : MISSING_FOR)) return hit.doi ?? undefined
    const year = d.issued?.['date-parts']?.[0]?.[0]
    const params = new URLSearchParams({ rows: '5', select: 'DOI,title,author,issued,type', 'query.bibliographic': d.title })
    if (family) params.set('query.author', family)
    try {
      const res = await this.withRetry(() => this.send(`https://api.crossref.org/works?${params}`, undefined, this.gaps.search))
      if (!res.ok) return hit?.doi ?? undefined
      const found = ((await res.json()) as { message: { items: Record<string, unknown>[] } }).message.items ?? []
      const match = found
        .filter((w) => CITED_TYPES.includes(String(w.type)))
        .filter((w) => titleKey((w.title as string[] | undefined)?.[0]) === titleKey(d.title))
        .filter((w) => {
          const first = (w.author as { family?: string; name?: string }[] | undefined)?.[0]
          return !family || words(first?.family ?? first?.name).join(' ') === words(family).join(' ')
        })
        .filter((w) => {
          const y = (w.issued as { 'date-parts'?: number[][] } | undefined)?.['date-parts']?.[0]?.[0]
          return !year || !y || Math.abs(y - year) <= 1
        })
        .sort((a, b) => CITED_TYPES.indexOf(String(a.type)) - CITED_TYPES.indexOf(String(b.type)))[0]
      const doi = match ? String(match.DOI) : null
      this.cache.searches[key] = { fetched: Date.now(), doi }
      return doi ?? undefined
    } catch {
      return hit?.doi ?? undefined
    }
  }

  /** The data an item is cited with: Crossref's record, filled in from the library where Crossref has nothing. */
  async citationData(item: Item, useCrossref: boolean): Promise<{ data: ItemData; source: 'crossref' | 'title' | 'library' | 'offline' }> {
    const local = item.data
    if (!useCrossref) return { data: local, source: 'library' }
    let doi = local.DOI?.trim()
    const byTitle = !doi
    if (!doi) doi = await this.findDoi(local)
    if (!doi || isArxivDoi(doi)) return { data: local, source: 'library' }
    const remote = await this.record(doi)
    if (!remote) return { data: local, source: remote === null || byTitle ? 'library' : 'offline' }
    const sameDoi = local.DOI && normalizeDoi(local.DOI) === normalizeDoi(remote.DOI ?? doi)
    return {
      data: {
        ...local,
        ...remote,
        // Some deposits are in capitals; the library's copy of the same title reads better.
        title:
          shouting(remote.title) && local.title && !shouting(local.title) && titleKey(local.title) === titleKey(remote.title)
            ? local.title
            : remote.title,
        author: mergeCreators(remote.author, local.author),
        editor: mergeCreators(remote.editor, local.editor),
        DOI: sameDoi ? local.DOI : (remote.DOI ?? doi), // keep the DOI as the user wrote it (Crossref lower-cases)
        'citation-key': local['citation-key'],
        arxiv: local.arxiv
      },
      source: byTitle ? 'title' : 'crossref'
    }
  }

  private async mapItems<T>(items: Item[], fn: (item: Item) => Promise<T>): Promise<T[]> {
    const out: T[] = new Array(items.length)
    let next = 0
    let done = 0
    const worker = async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
        this.onProgress?.(++done, items.length)
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker))
    } finally {
      this.save()
    }
    return out
  }

  /**
   * BibTeX for the items, in the given order. Items without a citation key get one in
   * the Better BibTeX pattern; `saveKey` stores it so it never changes afterwards.
   */
  async bibtex(
    items: Item[],
    opts: { useCrossref: boolean; takenKeys: Set<string>; saveKey: (item: Item, key: string) => void }
  ): Promise<BibtexResult> {
    const resolved = await this.mapItems(items, (it) => this.citationData(it, opts.useCrossref))
    const taken = new Set(opts.takenKeys)
    const used = new Map<string, number>()
    let keysAdded = 0
    const entries = items.map((item, i): [string, string] => {
      const { data } = resolved[i]
      let key = item.data['citation-key']?.trim()
      if (!key) {
        key = uniqueKey(makeCitationKey(data), taken)
        taken.add(key)
        opts.saveKey(item, key)
        keysAdded++
      }
      used.set(key, (used.get(key) ?? 0) + 1)
      return [key, toBibtex(data, key)]
    })
    // Sorted by key, the way a hand-kept .bib file usually is.
    entries.sort((a, b) => a[0].localeCompare(b[0], 'en', { sensitivity: 'base' }))
    return {
      text: entries.map((e) => e[1]).join('\n'),
      count: items.length,
      fromCrossref: resolved.filter((r) => r.source === 'crossref' || r.source === 'title').length,
      foundByTitle: resolved.filter((r) => r.source === 'title').length,
      offline: items.filter((_, i) => resolved[i].source === 'offline').map((it) => it.data.title ?? it.id),
      keysAdded,
      duplicateKeys: [...used].filter(([, n]) => n > 1).map(([k]) => k)
    }
  }

  /** Formatted references from Crossref's formatter (citeproc with the official CSL styles). */
  async references(items: Item[], styleId: string): Promise<ReferenceResult> {
    const style = CITATION_STYLES.find((s) => s.id === styleId) ?? CITATION_STYLES[0]
    const formatted = await this.mapItems(items, async (item) => {
      const doi = item.data.DOI?.trim() || (await this.findDoi(item.data))
      if (!doi) return undefined
      const key = `${normalizeDoi(doi)}|${style.id}`
      const hit = this.cache.references[key]
      if (hit && Date.now() - hit.fetched < FRESH_FOR) return hit.html
      try {
        const res = await this.withRetry(() =>
          this.send(
            `https://doi.org/${encodeURIComponent(normalizeDoi(doi)).replace(/%2F/g, '/')}`,
            { headers: { Accept: `text/x-bibliography; style=${style.id}; locale=en-US` } },
            this.gaps.lookup
          )
        )
        if (!res.ok) return hit?.html
        const html = cleanReference(await res.text())
        if (!html) return hit?.html
        this.cache.references[key] = { fetched: Date.now(), html }
        return html
      } catch {
        return hit?.html
      }
    })
    let list = items.map((item, i) => ({ item, html: formatted[i] })).filter((x): x is { item: Item; html: string } => !!x.html)
    if (!style.numeric) list = list.sort((a, b) => htmlToText(a.html).localeCompare(htmlToText(b.html)))
    const label = (i: number) => (style.numeric ? (style.id === 'ieee' ? `[${i + 1}] ` : `${i + 1}. `) : '')
    const numbered = list.map((x, i) => (list.length > 1 ? label(i) : '') + x.html)
    return {
      text: numbered.map(htmlToText).join('\n'),
      html: numbered.map((h) => `<p>${h}</p>`).join('\n'),
      count: list.length,
      skipped: items.filter((_, i) => !formatted[i]).map((it) => it.data.title ?? it.id)
    }
  }
}

const KEEP_TAGS = /^(i|b|em|strong|sup|sub|span)$/i

/** One formatted reference as safe HTML: no leading "[1]", only formatting tags kept. */
export function cleanReference(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim()
  s = s.replace(/^(\[\d+\]|\d+\.)\s*/, '')
  // Keep inline formatting, escape anything else that looks like markup.
  s = s.replace(/<\/?([a-z]+)[^>]*>|<|>/gi, (m, name: string | undefined) => {
    if (name && KEEP_TAGS.test(name)) return m.startsWith('</') ? `</${name.toLowerCase()}>` : `<${name.toLowerCase()}>`
    return m === '<' ? '&lt;' : m === '>' ? '&gt;' : ''
  })
  // Plain-text answers (Crossref's) can carry a bare "&"; make it valid HTML.
  return s.replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, '&amp;')
}

export function htmlToText(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
}
