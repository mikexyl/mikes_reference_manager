import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Annotation, AnnotationType, Creator, ItemData, ItemType, ZoteroDetect } from '@shared/types'
import { newId, parseDate } from '@shared/util'

// Reads a Zotero library from a *copy* of zotero.sqlite (never the live file),
// so Zotero can stay open and is never modified.

export interface ZoteroAttachment {
  key: string
  title: string
  contentType: string
  /** Absolute path to the file on disk, if it exists. */
  sourcePath?: string
  missing: boolean
  annotations: Annotation[]
}

export interface ZoteroNote {
  html: string
  created: string
  modified: string
}

export interface ZoteroItem {
  key: string
  dateAdded: string
  dateModified: string
  data: ItemData
  tags: string[]
  collectionKeys: string[]
  attachments: ZoteroAttachment[]
  notes: ZoteroNote[]
  trashed: boolean
}

export interface ZoteroCollection {
  key: string
  name: string
  parentKey?: string
}

export interface ZoteroLibrary {
  items: ZoteroItem[]
  collections: ZoteroCollection[]
  warnings: string[]
}

export interface ZoteroReadOptions {
  includeSnapshots: boolean
  includeAnnotations: boolean
  includeNotes: boolean
}

const TYPE_MAP: Record<string, ItemType> = {
  journalArticle: 'article-journal',
  conferencePaper: 'paper-conference',
  preprint: 'article',
  book: 'book',
  bookSection: 'chapter',
  thesis: 'thesis',
  report: 'report',
  webpage: 'webpage',
  computerProgram: 'software',
  dataset: 'dataset',
  patent: 'patent',
  manuscript: 'manuscript',
  presentation: 'speech',
  magazineArticle: 'article-magazine',
  newspaperArticle: 'article-newspaper',
  encyclopediaArticle: 'entry-encyclopedia',
  dictionaryEntry: 'entry-encyclopedia',
  blogPost: 'post-weblog',
  standard: 'standard',
  document: 'document'
}

const FIELD_MAP: Record<string, keyof ItemData> = {
  title: 'title',
  publicationTitle: 'container-title',
  proceedingsTitle: 'container-title',
  bookTitle: 'container-title',
  websiteTitle: 'container-title',
  encyclopediaTitle: 'container-title',
  dictionaryTitle: 'container-title',
  blogTitle: 'container-title',
  conferenceName: 'event-title',
  journalAbbreviation: 'container-title-short',
  series: 'collection-title',
  publisher: 'publisher',
  university: 'publisher',
  institution: 'publisher',
  repository: 'publisher',
  company: 'publisher',
  label: 'publisher',
  place: 'publisher-place',
  volume: 'volume',
  issue: 'issue',
  pages: 'page',
  numPages: 'number-of-pages',
  edition: 'edition',
  reportNumber: 'number',
  archiveID: 'number',
  number: 'number',
  patentNumber: 'number',
  DOI: 'DOI',
  url: 'URL',
  ISBN: 'ISBN',
  ISSN: 'ISSN',
  abstractNote: 'abstract',
  language: 'language',
  extra: 'note',
  citationKey: 'citation-key'
}

const CREATOR_MAP: Record<string, 'author' | 'editor' | 'contributor'> = {
  author: 'author',
  programmer: 'author',
  inventor: 'author',
  presenter: 'author',
  artist: 'author',
  director: 'author',
  editor: 'editor',
  seriesEditor: 'editor',
  bookAuthor: 'contributor',
  contributor: 'contributor',
  translator: 'contributor',
  reviewedAuthor: 'contributor'
}

const ANNOTATION_TYPES: Record<number, AnnotationType | undefined> = {
  1: 'highlight',
  2: 'note',
  4: 'ink',
  5: 'underline',
  6: 'note'
}

/** Zotero stores "YYYY-MM-DD HH:MM:SS" in UTC. */
function zDate(s: string | null | undefined): string {
  if (!s) return new Date().toISOString()
  const d = new Date(s.replace(' ', 'T') + 'Z')
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString()
}

/** Zotero's date field: "2021-03-00 March 2021" (sortable part, then the original text). */
export function zoteroDateField(v: string) {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(.*))?$/)
  if (!m) return parseDate(v)
  const parts = [Number(m[1])]
  if (Number(m[2]) > 0) parts.push(Number(m[2]))
  if (Number(m[3]) > 0 && parts.length === 2) parts.push(Number(m[3]))
  if (parts[0] === 0) return parseDate(m[4] ?? '')
  return { 'date-parts': [parts], raw: m[4] || undefined }
}

function profileDirs(): string[] {
  const h = homedir()
  const bases =
    process.platform === 'darwin'
      ? [join(h, 'Library/Application Support/Zotero/Profiles')]
      : process.platform === 'win32'
        ? [join(process.env.APPDATA ?? join(h, 'AppData/Roaming'), 'Zotero/Zotero/Profiles')]
        : [join(h, '.zotero/zotero')]
  const out: string[] = []
  for (const b of bases) {
    if (!existsSync(b)) continue
    for (const d of readdirSync(b)) if (existsSync(join(b, d, 'prefs.js'))) out.push(join(b, d))
  }
  return out
}

function readPref(name: string): string | undefined {
  for (const dir of profileDirs()) {
    const txt = readFileSync(join(dir, 'prefs.js'), 'utf8')
    const m = txt.match(new RegExp(`user_pref\\("${name.replace(/\./g, '\\.')}",\\s*"((?:[^"\\\\]|\\\\.)*)"\\)`))
    if (m) return JSON.parse(`"${m[1]}"`)
  }
  return undefined
}

export function findZoteroDataDir(): string | undefined {
  const custom = readPref('extensions.zotero.dataDir')
  const candidates = [custom, join(homedir(), 'Zotero')].filter((d): d is string => !!d)
  return candidates.find((d) => existsSync(join(d, 'zotero.sqlite')))
}

function openCopy(dataDir: string) {
  const src = join(dataDir, 'zotero.sqlite')
  if (!existsSync(src)) throw new Error(`No zotero.sqlite in ${dataDir}`)
  const dir = mkdtempSync(join(tmpdir(), 'rm-zotero-'))
  const dst = join(dir, 'zotero.sqlite')
  copyFileSync(src, dst)
  for (const ext of ['-wal', '-journal']) if (existsSync(src + ext)) copyFileSync(src + ext, dst + ext)
  const db = new DatabaseSync(dst, { readOnly: true })
  return {
    db,
    close: () => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

type Row = Record<string, unknown>

export function detectZotero(dataDir?: string): ZoteroDetect {
  const dir = dataDir || findZoteroDataDir()
  if (!dir) return { found: false }
  try {
    const { db, close } = openCopy(dir)
    try {
      const lib = db.prepare("select libraryID from libraries where type='user'").get() as Row
      const n = (sql: string) => Number((db.prepare(sql).get(lib.libraryID as number) as Row).n)
      return {
        found: true,
        dataDir: dir,
        items: n(
          "select count(*) n from items i join itemTypesCombined t using(itemTypeID) where i.libraryID=? and t.typeName not in ('attachment','note','annotation')"
        ),
        pdfs: n(
          "select count(*) n from itemAttachments a join items i using(itemID) where i.libraryID=? and a.contentType='application/pdf' and a.linkMode in (0,1,2)"
        ),
        collections: n('select count(*) n from collections where libraryID=?')
      }
    } finally {
      close()
    }
  } catch (e) {
    return { found: false, dataDir: dir, error: (e as Error).message }
  }
}

function arxivFrom(data: ItemData): string | undefined {
  const sources = [data.number, data.URL, data.DOI, data.note].filter(Boolean).join(' ')
  const m =
    sources.match(/arxiv[:.\s/]*(?:abs\/|pdf\/)?(\d{4}\.\d{4,5})/i) ??
    sources.match(/arxiv[:.\s/]*(?:abs\/)?([a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i)
  return m?.[1]
}

export function readZoteroLibrary(dataDir: string, opts: ZoteroReadOptions): ZoteroLibrary {
  const { db, close } = openCopy(dataDir)
  const warnings: string[] = []
  try {
    const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params) as Row[]
    const libId = Number((db.prepare("select libraryID from libraries where type='user'").get() as Row).libraryID)
    const baseDir = readPref('extensions.zotero.baseAttachmentPath')

    const itemRows = all(
      'select i.itemID, i.key, i.dateAdded, i.dateModified, t.typeName from items i join itemTypesCombined t using(itemTypeID) where i.libraryID=?',
      libId
    )
    const byId = new Map<number, Row>(itemRows.map((r) => [Number(r.itemID), r]))

    const fields = new Map<number, Record<string, string>>()
    for (const r of all(
      'select d.itemID, f.fieldName, v.value from itemData d join fieldsCombined f using(fieldID) join itemDataValues v using(valueID) join items i using(itemID) where i.libraryID=?',
      libId
    )) {
      const id = Number(r.itemID)
      if (!fields.has(id)) fields.set(id, {})
      fields.get(id)![String(r.fieldName)] = String(r.value)
    }

    const creators = new Map<number, { role: string; c: Creator }[]>()
    for (const r of all(
      'select ic.itemID, c.firstName, c.lastName, c.fieldMode, ct.creatorType from itemCreators ic join creators c using(creatorID) join creatorTypes ct using(creatorTypeID) join items i using(itemID) where i.libraryID=? order by ic.itemID, ic.orderIndex',
      libId
    )) {
      const id = Number(r.itemID)
      const c: Creator =
        Number(r.fieldMode) === 1
          ? { literal: String(r.lastName ?? '') }
          : { family: String(r.lastName ?? '') || undefined, given: String(r.firstName ?? '') || undefined }
      if (!creators.has(id)) creators.set(id, [])
      creators.get(id)!.push({ role: String(r.creatorType), c })
    }

    const tags = new Map<number, string[]>()
    for (const r of all('select it.itemID, t.name from itemTags it join tags t using(tagID)')) {
      const id = Number(r.itemID)
      if (!tags.has(id)) tags.set(id, [])
      tags.get(id)!.push(String(r.name))
    }

    const collRows = all('select collectionID, collectionName, parentCollectionID, key from collections where libraryID=?', libId)
    const collKey = new Map<number, string>(collRows.map((r) => [Number(r.collectionID), String(r.key)]))
    const collections: ZoteroCollection[] = collRows.map((r) => ({
      key: String(r.key),
      name: String(r.collectionName),
      parentKey: r.parentCollectionID != null ? collKey.get(Number(r.parentCollectionID)) : undefined
    }))
    const itemCollections = new Map<number, string[]>()
    for (const r of all('select collectionID, itemID from collectionItems')) {
      const k = collKey.get(Number(r.collectionID))
      if (!k) continue
      const id = Number(r.itemID)
      if (!itemCollections.has(id)) itemCollections.set(id, [])
      itemCollections.get(id)!.push(k)
    }

    const trashed = new Set(all('select itemID from deletedItems').map((r) => Number(r.itemID)))

    const annotations = new Map<number, Annotation[]>()
    if (opts.includeAnnotations) {
      let skipped = 0
      for (const r of all(
        'select a.parentItemID, a.type, a.text, a.comment, a.color, a.position, i.dateAdded, i.dateModified from itemAnnotations a join items i using(itemID) where i.libraryID=?',
        libId
      )) {
        const type = ANNOTATION_TYPES[Number(r.type)]
        let pos: { pageIndex?: number; rects?: number[][]; paths?: number[][]; width?: number }
        try {
          pos = JSON.parse(String(r.position))
        } catch {
          pos = {}
        }
        if (!type || typeof pos.pageIndex !== 'number') {
          skipped++
          continue
        }
        const a: Annotation = {
          id: newId(),
          type,
          page: pos.pageIndex,
          color: String(r.color ?? '#ffd400'),
          created: zDate(r.dateAdded as string),
          modified: zDate(r.dateModified as string)
        }
        if (pos.rects) a.rects = pos.rects
        if (pos.paths) a.paths = pos.paths
        if (pos.width) a.width = pos.width
        if (r.text) a.text = String(r.text)
        if (Number(r.type) === 6) a.comment = String(r.text ?? r.comment ?? '')
        else if (r.comment) a.comment = String(r.comment)
        const pid = Number(r.parentItemID)
        if (!annotations.has(pid)) annotations.set(pid, [])
        annotations.get(pid)!.push(a)
      }
      if (skipped) warnings.push(`${skipped} annotation(s) of unsupported kinds (images, EPUB/snapshot annotations) were skipped.`)
    }

    const attachmentsByParent = new Map<number, ZoteroAttachment[]>()
    const standaloneAttachments: { id: number; att: ZoteroAttachment }[] = []
    let skippedSnapshots = 0
    for (const r of all(
      'select a.itemID, a.parentItemID, a.linkMode, a.contentType, a.path from itemAttachments a join items i using(itemID) where i.libraryID=?',
      libId
    )) {
      const id = Number(r.itemID)
      const linkMode = Number(r.linkMode)
      const contentType = String(r.contentType ?? '')
      if (linkMode === 3) continue // a web link, no file
      if (contentType === 'text/html' && !opts.includeSnapshots) {
        skippedSnapshots++
        continue
      }
      const row = byId.get(id)
      if (!row) continue
      const path = String(r.path ?? '')
      let sourcePath: string | undefined
      if (path.startsWith('storage:')) sourcePath = join(dataDir, 'storage', String(row.key), path.slice('storage:'.length))
      else if (path.startsWith('attachments:') && baseDir) sourcePath = join(baseDir, path.slice('attachments:'.length))
      else if (path && isAbsolute(path)) sourcePath = path
      const exists = !!sourcePath && existsSync(sourcePath)
      const title = fields.get(id)?.title || (sourcePath ? sourcePath.split(/[\\/]/).pop()! : 'Attachment')
      const att: ZoteroAttachment = {
        key: String(row.key),
        title,
        contentType: contentType || 'application/octet-stream',
        sourcePath: exists ? sourcePath : undefined,
        missing: !exists,
        annotations: annotations.get(id) ?? []
      }
      if (r.parentItemID != null) {
        const pid = Number(r.parentItemID)
        if (!attachmentsByParent.has(pid)) attachmentsByParent.set(pid, [])
        attachmentsByParent.get(pid)!.push(att)
      } else {
        standaloneAttachments.push({ id, att })
      }
    }
    if (skippedSnapshots) warnings.push(`${skippedSnapshots} web page snapshot(s) were not imported.`)

    const notesByParent = new Map<number, ZoteroNote[]>()
    let standaloneNotes = 0
    if (opts.includeNotes) {
      for (const r of all(
        'select n.itemID, n.parentItemID, n.note from itemNotes n join items i using(itemID) where i.libraryID=?',
        libId
      )) {
        const row = byId.get(Number(r.itemID))
        if (!row) continue
        if (r.parentItemID == null) {
          standaloneNotes++
          continue
        }
        const pid = Number(r.parentItemID)
        if (!notesByParent.has(pid)) notesByParent.set(pid, [])
        notesByParent
          .get(pid)!
          .push({ html: String(r.note ?? ''), created: zDate(row.dateAdded as string), modified: zDate(row.dateModified as string) })
      }
      if (standaloneNotes) warnings.push(`${standaloneNotes} standalone note(s) (not attached to an item) were not imported.`)
    }

    const items: ZoteroItem[] = []
    for (const r of itemRows) {
      const id = Number(r.itemID)
      const typeName = String(r.typeName)
      if (typeName === 'attachment' || typeName === 'note' || typeName === 'annotation') continue
      const f = fields.get(id) ?? {}
      const data: ItemData = { type: TYPE_MAP[typeName] ?? 'document' }
      for (const [zf, value] of Object.entries(f)) {
        if (zf === 'date') {
          const d = zoteroDateField(value)
          if (d) data.issued = d
          continue
        }
        if (zf === 'accessDate') {
          const d = parseDate(value.slice(0, 10))
          if (d) data.accessed = { 'date-parts': d['date-parts'] }
          continue
        }
        const key = FIELD_MAP[zf]
        if (key && !(data as unknown as Record<string, unknown>)[key]) (data as unknown as Record<string, unknown>)[key] = value
      }
      for (const { role, c } of creators.get(id) ?? []) {
        const k = CREATOR_MAP[role] ?? 'contributor'
        ;(data[k] ??= []).push(c)
      }
      const ax = arxivFrom(data)
      if (ax) data.arxiv = ax
      items.push({
        key: String(r.key),
        dateAdded: zDate(r.dateAdded as string),
        dateModified: zDate(r.dateModified as string),
        data,
        tags: tags.get(id) ?? [],
        collectionKeys: itemCollections.get(id) ?? [],
        attachments: attachmentsByParent.get(id) ?? [],
        notes: notesByParent.get(id) ?? [],
        trashed: trashed.has(id)
      })
    }
    for (const { id, att } of standaloneAttachments) {
      const row = byId.get(id)!
      items.push({
        key: att.key,
        dateAdded: zDate(row.dateAdded as string),
        dateModified: zDate(row.dateModified as string),
        data: { type: 'document', title: att.title.replace(/\.(pdf|zip|html?)$/i, '') },
        tags: tags.get(id) ?? [],
        collectionKeys: itemCollections.get(id) ?? [],
        attachments: [att],
        notes: [],
        trashed: trashed.has(id)
      })
    }
    return { items, collections, warnings }
  } finally {
    close()
  }
}
