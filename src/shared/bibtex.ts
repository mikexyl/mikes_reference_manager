// BibTeX that works in a paper as it is: one entry type per kind of work that
// standard styles understand, LaTeX escapes instead of raw Unicode (classic
// BibTeX garbles accented initials), acronyms protected from case changes, page
// ranges with "--", month macros, and none of the noise fields.
import type { Creator, ItemData } from './types'

// ---------- citation keys ----------

// Better BibTeX's default key, [auth:lower][shorttitle3_3][year], so new keys
// look like the ones people already cite, e.g. camposFastRobustInitialization2019.
const SKIP_WORDS = new Set(
  (
    'a ab aboard about above across after against al along amid among an and anti around as at before behind below beneath ' +
    'beside besides between beyond but by d da das de del dell dello dei degli della delle dem den der des despite die do ' +
    'down du during ein eine einem einen einer eines el en et except for from gli i il in inside into is l la las le les ' +
    'like lo los near nor of off on onto or over past per plus round save since so some sur than the through to toward ' +
    'towards un una unas under underneath une unlike uno unos until up upon versus via von while with within without yet zu zum'
  ).split(' ')
)

const TRANSLITERATE: Record<string, string> = {
  ł: 'l',
  Ł: 'L',
  ß: 'ss',
  ø: 'o',
  Ø: 'O',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  đ: 'd',
  Đ: 'D',
  þ: 'th',
  Þ: 'Th',
  ı: 'i'
}

/** Plain ASCII letters: accents dropped, ß -> ss and so on. */
export function asciiFold(s: string): string {
  return [...s]
    .map((c) => TRANSLITERATE[c] ?? c)
    .join('')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
}

function year(d: ItemData): number | undefined {
  return d.issued?.['date-parts']?.[0]?.[0] || undefined
}

/** The key Better BibTeX would give this item by default. */
export function makeCitationKey(d: ItemData): string {
  const first = (d.author ?? d.editor ?? [])[0]
  const auth = asciiFold(first?.family ?? first?.literal ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
  const words: string[] = []
  for (const raw of asciiFold(stripTags(d.title ?? '')).split(/[^A-Za-z0-9_-]+/)) {
    const w = raw.replace(/-/g, '')
    if (w.length < 2 || SKIP_WORDS.has(w.toLowerCase())) continue
    words.push(w[0].toUpperCase() + w.slice(1))
    if (words.length === 3) break
  }
  return `${auth}${words.join('')}${year(d) ?? ''}` || 'item'
}

/** `base`, or base + a, b, c... if another item already uses it. */
export function uniqueKey(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let i = 0; ; i++) {
    let suffix = ''
    for (let n = i; n >= 0; n = Math.floor(n / 26) - 1) suffix = String.fromCharCode(97 + (n % 26)) + suffix
    if (!taken.has(base + suffix)) return base + suffix
  }
}

// ---------- LaTeX text ----------

const CHARS: Record<string, string> = {
  '–': '--',
  '—': '---',
  '‐': '-',
  '‑': '-',
  '−': '-',
  '‘': '`',
  '’': "'",
  '‚': ',',
  '“': '``',
  '”': "''",
  '„': ',,',
  '«': '\\guillemotleft{}',
  '»': '\\guillemotright{}',
  '…': '\\ldots{}',
  ' ': '~',
  ' ': '\\,',
  ' ': '\\,',
  '​': '',
  '°': '\\textdegree{}',
  '©': '\\textcopyright{}',
  '®': '\\textregistered{}',
  '™': '\\texttrademark{}',
  '€': '\\texteuro{}',
  '£': '\\pounds{}',
  '§': '\\S{}',
  '¶': '\\P{}',
  '†': '\\dag{}',
  '‡': '\\ddag{}',
  '•': '\\textbullet{}',
  '·': '\\textperiodcentered{}',
  '²': '\\textsuperscript{2}',
  '³': '\\textsuperscript{3}',
  '¹': '\\textsuperscript{1}',
  ß: '{\\ss}',
  ø: '{\\o}',
  Ø: '{\\O}',
  æ: '{\\ae}',
  Æ: '{\\AE}',
  œ: '{\\oe}',
  Œ: '{\\OE}',
  å: '{\\aa}',
  Å: '{\\AA}',
  ł: '{\\l}',
  Ł: '{\\L}',
  ı: '{\\i}',
  đ: '{\\dj}',
  Đ: '{\\DJ}',
  þ: '{\\th}',
  Þ: '{\\TH}',
  ð: '{\\dh}',
  Ð: '{\\DH}',
  ﬀ: 'ff',
  ﬁ: 'fi',
  ﬂ: 'fl',
  ﬃ: 'ffi',
  ﬄ: 'ffl',
  ﬅ: 'st',
  ﬆ: 'st',
  '¿': '?`',
  '¡': '!`',
  '×': '$\\times$',
  '±': '$\\pm$',
  '÷': '$\\div$',
  '≤': '$\\leq$',
  '≥': '$\\geq$',
  '≠': '$\\neq$',
  '≈': '$\\approx$',
  '∞': '$\\infty$',
  '→': '$\\rightarrow$',
  '←': '$\\leftarrow$',
  '↔': '$\\leftrightarrow$',
  '∈': '$\\in$',
  '∑': '$\\sum$',
  '√': '$\\surd$',
  '∂': '$\\partial$',
  '∇': '$\\nabla$',
  µ: '$\\mu$',
  ς: '$\\varsigma$'
}
const GREEK =
  'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'.split(
    ' '
  )
for (let i = 0; i < GREEK.length; i++) {
  const name = GREEK[i]
  if (name === 'omicron' || name === 'sigmaf') continue
  CHARS[String.fromCharCode(0x3b1 + i)] = `$\\${name === 'epsilon' ? 'varepsilon' : name}$`
  const upper = name[0].toUpperCase() + name.slice(1)
  // Only these capitals differ from Latin letters.
  if (['Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega'].includes(upper)) {
    CHARS[String.fromCharCode(0x391 + i)] = `$\\${upper}$`
  }
}

const ACCENTS: Record<string, string> = {
  '̀': '`',
  '́': "'",
  '̂': '^',
  '̃': '~',
  '̄': '=',
  '̆': 'u',
  '̇': '.',
  '̈': '"',
  '̊': 'r',
  '̋': 'H',
  '̌': 'v',
  '̧': 'c',
  '̨': 'k',
  '̣': 'd'
}

/** One character (possibly with combining accents) as LaTeX. */
function latexChar(ch: string): string {
  if (CHARS[ch]) return CHARS[ch]
  if (ch.charCodeAt(0) < 128) return ch
  const nfd = ch.normalize('NFD')
  const base = nfd[0]
  const marks = [...nfd.slice(1)]
  if (base.charCodeAt(0) < 128 && marks.length && marks.every((m) => ACCENTS[m])) {
    // {\'e}: braced so BibTeX treats it as one letter when abbreviating first names. Plain
    // "i" rather than "\i": LaTeX drops the dot itself, and biber cannot compose \'\i.
    let out = base
    for (const m of marks) {
      const a = ACCENTS[m]
      out = /[a-zA-Z]/.test(a) ? `\\${a}{${out}}` : `\\${a}${out}`
    }
    return `{${out}}`
  }
  return ch // other scripts stay as they are
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, '')
}

// Private-use characters stand in for markup while the text around it is escaped.
const MATH = ''
const TAG = ''
const TAGS: Record<string, string> = {
  i: '\\textit{',
  em: '\\textit{',
  b: '\\textbf{',
  strong: '\\textbf{',
  sub: '\\textsubscript{',
  sup: '\\textsuperscript{',
  scp: '\\textsc{'
}

interface Marked {
  text: string
  math: string[]
  tags: string[]
}

/** Pulls out $math$ and HTML tags (as LaTeX commands) so only the plain text is escaped. */
function markUp(input: string): Marked {
  const math: string[] = []
  const tags: string[] = []
  let text = decodeEntities(input).replace(/\s+/g, ' ').trim()
  // $...$ is already LaTeX (arXiv titles use it); keep it, as long as the dollars pair up.
  if ((text.match(/(?<!\\)\$/g) ?? []).length % 2 === 0) {
    text = text.replace(/(?<!\\)\$[^$]+\$/g, (m) => {
      math.push(m)
      return MATH
    })
  }
  const stack: string[] = []
  text = text.replace(/<\s*(\/)?\s*([a-z][\w:-]*)[^>]*>/gi, (_m, close: string | undefined, name: string) => {
    const cmd = TAGS[name.toLowerCase()]
    if (!cmd) return ''
    if (close) {
      if (stack.pop() === undefined) return ''
      tags.push('}')
    } else {
      stack.push(name)
      tags.push(cmd)
    }
    return TAG
  })
  while (stack.pop() !== undefined) {
    tags.push('}')
    text += TAG
  }
  return { text, math, tags }
}

/** Escapes plain text for LaTeX; text that already contains LaTeX commands keeps them. */
function escapeText(s: string): string {
  const hasLatex = /\\[a-zA-Z'"`^~=.]/.test(s)
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (hasLatex) {
      out += /[&%#]/.test(c) && s[i - 1] !== '\\' ? `\\${c}` : latexChar(c)
      continue
    }
    if (c === '\\') out += '\\textbackslash{}'
    else if (c === '{' || c === '}' || c === '&' || c === '%' || c === '#' || c === '_' || c === '$') out += `\\${c}`
    else if (c === '~') out += '\\textasciitilde{}'
    else if (c === '^') out += '\\textasciicircum{}'
    else if (c === '<') out += '\\textless{}'
    else if (c === '>') out += '\\textgreater{}'
    else out += latexChar(c)
  }
  return out
}

function restore(s: string, m: Marked, counters: { math: number; tag: number }): string {
  return s.replace(new RegExp(`[${MATH}${TAG}]`, 'g'), (c) => (c === MATH ? m.math[counters.math++] : m.tags[counters.tag++]))
}

/** Text as LaTeX, for fields other than titles. */
export function latex(s: string): string {
  const m = markUp(s)
  return restore(escapeText(m.text), m, { math: 0, tag: 0 })
}

/** Does this word need braces to keep its capitals when a style sentence-cases the title? */
function needsProtection(core: string, startsPhrase: boolean): boolean {
  if (core.includes(MATH)) return true // BibTeX lowercases inside $...$ too
  const parts = core
    .split(/[-‐‑–—/]+/)
    .map((p) => p.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean)
  if (!parts.length) return false
  // Each part of a compound on its own, so "Visual-Inertial" stays free but "ORB-SLAM3" is kept.
  if (parts.some((p) => /\p{Lu}/u.test(p.slice(1)))) return true // SLAM, LiDAR, iSAM2, 3D
  if (parts.length > 1 && parts.some((p) => p.length === 1 && /\p{Lu}/u.test(p))) return true // X-ray, C-blox
  // A lone capital (Part I, Type B), but not "A" opening the title or a subtitle: styles keep that one anyway.
  return !startsPhrase && parts.length === 1 && parts[0].length === 1 && /\p{Lu}/u.test(parts[0])
}

/**
 * A title as LaTeX with acronyms and other capitalised words braced, e.g.
 * "ORB-SLAM3: An Accurate..." -> "{ORB-SLAM3}: An Accurate...".
 */
export function latexTitle(s: string): string {
  const m = markUp(s)
  const counters = { math: 0, tag: 0 }
  const words = m.text.split(' ')
  return words
    .map((word, i) => {
      // The core runs from the first to the last letter, digit or formula; punctuation and tags stay outside the braces.
      const match = word.match(new RegExp(`^([^\\p{L}\\p{N}${MATH}]*)(.*?)([^\\p{L}\\p{N}${MATH}]*)$`, 'u'))!
      const [, pre, core, post] = match
      const out = (part: string) => restore(escapeText(part), m, counters)
      if (!core || !needsProtection(core, i === 0 || /[:.?!]$/.test(words[i - 1]))) return out(word)
      const before = out(pre)
      const inner = out(core)
      return `${before}{${inner}}${out(post)}`
    })
    .join(' ')
}

// ---------- entries ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * Publishers sometimes put a middle initial in front of the family name
 * ("M. Montiel, Jose M."); move it back to the given names.
 */
export function fixCreator(c: Creator): Creator {
  // Old deposits shout: "LOHMILLER, WINFRIED" -> "Lohmiller, Winfried".
  const shouting = (s?: string) => !!s && /\p{Lu}{2}/u.test(s) && s === s.toUpperCase()
  const title = (s: string) => s.toLowerCase().replace(/(^|[\s\-'’.])(\p{Ll})/gu, (_, sep: string, l: string) => sep + l.toUpperCase())
  if (shouting(c.family)) c = { ...c, family: title(c.family!) }
  if (shouting(c.given)) c = { ...c, given: title(c.given!) }
  const m = c.family?.match(/^((?:\p{Lu}\.\s*)+)(\p{Lu}\p{Ll}.*)$/u)
  if (!m) return c
  return { ...c, family: m[2].trim(), given: [c.given, m[1].trim()].filter(Boolean).join(' ') }
}

/** The arXiv number of a paper, wherever the library keeps it (Zotero files some as journal articles or web pages). */
export function arxivId(d: ItemData): string | undefined {
  if (d.arxiv?.trim()) return d.arxiv.trim()
  const from = (s: string | undefined, re: RegExp) => s?.match(re)?.[1]?.replace(/v\d+$/, '')
  const NUM = '(\\d{4}\\.\\d{4,5}(?:v\\d+)?|[a-z-]+(?:\\.[A-Z]{2})?\\/\\d{7})'
  return (
    from(d.DOI, /^10\.48550\/arxiv\.(.+)$/i) ??
    from(d['container-title'], new RegExp(`^arxiv:?\\s*${NUM}`, 'i')) ??
    from(d.number, new RegExp(`^arxiv:?\\s*${NUM}`, 'i')) ??
    from(d.URL, new RegExp(`arxiv\\.org\\/(?:abs|pdf)\\/${NUM}`, 'i'))
  )
}

function names(list: Creator[] | undefined): string | undefined {
  const people = (list ?? []).map(fixCreator).filter((c) => c.family || c.given || c.literal)
  if (!people.length) return undefined
  return people
    .map((c) => {
      if (c.literal || !c.family) return `{${latex(c.literal ?? c.given ?? '')}}`
      return c.given ? `${latex(c.family)}, ${latex(c.given)}` : latex(c.family)
    })
    .join(' and ')
}

function pages(p: string | undefined): string | undefined {
  if (!p) return undefined
  return latex(p.replace(/\s*[-‐‑–—]+\s*/g, '--'))
}

const PROCEEDINGS_RE = /\b(proceedings|proc\.|conference|workshop|symposium|congress|colloquium|lecture notes)\b/i
const EVENT_RE = /\b[A-Z]{2,}[A-Za-z]*\s*['’]?\d{2,4}\b/ // ECCV 2014, ICRA'21

function entryType(d: ItemData): string {
  switch (d.type) {
    case 'article-journal':
    case 'article-magazine':
    case 'article-newspaper':
      return 'article'
    case 'paper-conference':
      return 'inproceedings'
    case 'chapter':
    case 'entry-encyclopedia':
      // Springer publishes conference papers (ECCV, LNCS...) as book chapters.
      const where = `${d['container-title'] ?? ''} ${d['collection-title'] ?? ''} ${d['event-title'] ?? ''}`
      return PROCEEDINGS_RE.test(where) || EVENT_RE.test(where) ? 'inproceedings' : 'incollection'
    case 'book':
      return 'book'
    case 'thesis':
      return 'phdthesis'
    case 'report':
    case 'standard':
      return 'techreport'
    case 'manuscript':
      return 'unpublished'
    default:
      return 'misc'
  }
}

function isoDate(v: ItemData['accessed']): string | undefined {
  const p = v?.['date-parts']?.[0]
  if (!p?.[0]) return undefined
  return [p[0], p[1], p[2]]
    .filter((n) => n)
    .map((n, i) => (i ? String(n).padStart(2, '0') : String(n)))
    .join('-')
}

/** One BibTeX entry for an item. `key` is the citation key to use. */
export function toBibtex(d: ItemData, key: string): string {
  const f: [string, string | undefined][] = []
  const add = (name: string, value: string | undefined) => f.push([name, value])
  const raw = (v: string | undefined) => v?.trim() || undefined
  const text = (v: string | undefined) => (raw(v) ? latex(v!.trim()) : undefined)
  const container = raw(d['container-title'])
  const arxiv = arxivId(d)
  const publishedDoi = raw(d.DOI) && !/^10\.48550\//i.test(d.DOI!)
  // A preprint: typed as one, or an arXiv paper Zotero filed as a journal article or web page.
  const preprint =
    d.type === 'article' ||
    (!!arxiv && !publishedDoi && (/^arxiv/i.test(container ?? '') || (!container && d.type !== 'paper-conference') || d.type === 'webpage'))
  const type = preprint ? 'misc' : entryType(d)

  add('author', names(d.author))
  if (!d.author?.length || ['book', 'incollection', 'inproceedings'].includes(type)) add('editor', names(d.editor))
  add('title', d.title ? latexTitle(d.title) : undefined)
  if (type === 'article') add('journal', text(container))
  if (type === 'inproceedings' || type === 'incollection') add('booktitle', text(container ?? d['event-title']))
  if (type === 'inproceedings' || type === 'incollection' || type === 'book') add('series', text(d['collection-title']))
  // Styles add the word "edition" themselves: "Second edition" -> "Second".
  if (type === 'book' || type === 'incollection') add('edition', text(d.edition?.replace(/\s*(edition|ed\.?)\s*$/i, '')))
  if (!preprint) {
    add('volume', text(d.volume))
    if (type === 'techreport' || type === 'misc') add('number', text(d.number))
    else add('number', text(d.issue))
  }
  add('pages', pages(d.page))
  if (type === 'phdthesis') add('school', text(d.publisher))
  else if (type === 'techreport') add('institution', text(d.publisher))
  else if (type !== 'article' && !preprint) add('publisher', text(d.publisher))
  if (type !== 'article' && !preprint) add('address', text(d['publisher-place']))
  if (preprint) {
    // Preprints: say where, in a field every style prints.
    if (arxiv) add('howpublished', `arXiv preprint arXiv:${latex(arxiv)}`)
    else if (raw(d.publisher)) add('howpublished', `${latex(d.publisher!.trim())} preprint`)
  } else if (type === 'misc' && container) add('howpublished', latex(container))
  if (type === 'unpublished') add('note', 'Unpublished manuscript')
  const y = year(d)
  add('year', y ? String(y) : undefined)
  const month = d.issued?.['date-parts']?.[0]?.[1]
  if (month && month >= 1 && month <= 12) f.push(['month', `\u0000${MONTHS[month - 1]}`])
  if (type === 'book' || type === 'incollection') add('isbn', raw(d.ISBN)?.split(/[\s,;]+/)[0])
  // The DOI says it all; an arXiv preprint's DOI only repeats the arXiv number.
  if (publishedDoi) add('doi', raw(d.DOI))
  else if (!arxiv) add('url', raw(d.URL))
  if (!preprint && (d.type === 'webpage' || d.type === 'post-weblog' || d.type === 'software' || d.type === 'dataset')) {
    const accessed = isoDate(d.accessed)
    if (accessed) add('note', `Accessed: ${accessed}`)
  }

  const fields = f.filter((x): x is [string, string] => !!x[1])
  const width = Math.max(...fields.map(([n]) => n.length))
  const body = fields.map(([n, v]) => `  ${n.padEnd(width)} = ${v.startsWith('\u0000') ? v.slice(1) : `{${v}}`},`).join('\n')
  return `@${type}{${key},\n${body}\n}\n`
}
