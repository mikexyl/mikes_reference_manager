import { copyFileSync, existsSync, linkSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  AddResult,
  Annotation,
  Attachment,
  Collection,
  ImportProgress,
  Item,
  ItemData,
  LibraryRecord,
  Note,
  PdfPayload,
  ZoteroImportOptions,
  ZoteroImportResult
} from '@shared/types'
import { attachmentKey, extensionFor, newId, normalizeDoi, nowIso } from '@shared/util'
import {
  downloadPdf,
  findArxivCopy,
  isArxivDoi,
  lookup,
  lookupArxivPaper,
  lookupDoi,
  parseIdentifier,
  sameWork,
  searchByTitle,
  type LookupResult
} from './metadata'
import { readPdfInfo } from './pdfinfo'
import { writeFileAtomic, type LibraryState, type LibraryStore } from './store'
import type { SyncEngine } from './sync'
import { identifierFromUrl, mergePageData, readPage, type PageCapture } from './webpage'
import { readZoteroLibrary } from './zotero'

/** What saving from the browser extension did. */
export interface BrowserSaveResult {
  item: Item
  created: boolean
  /** This save put the item into the requested collection (so moving it elsewhere may take it out again). */
  addedToCollection: boolean
  /** A PDF the extension should download, with the browser's sign-in, and attach. */
  pdfUrl?: string
}

function hasPdf(item: Item): boolean {
  return item.attachments.some((a) => a.contentType === 'application/pdf')
}

/** Saved from arXiv and not (yet) known as published. */
function isPreprint(d: ItemData): boolean {
  return !!d.arxiv && (!d.DOI || isArxivDoi(d.DOI))
}

/** Drops what only describes the arXiv copy, before the published version's details go in. */
function withoutPreprintFields(d: ItemData): ItemData {
  const out = { ...d }
  if (out.publisher === 'arXiv') delete out.publisher
  if (out.number?.startsWith('arXiv:')) delete out.number
  if (out.DOI && isArxivDoi(out.DOI)) delete out.DOI
  if (out.URL && /^https?:\/\/arxiv\.org\//i.test(out.URL)) delete out.URL
  return out
}

/** Name for a PDF downloaded from `url`. */
function pdfName(url: string, data?: ItemData): string {
  if (data?.arxiv) return `${data.arxiv.replace(/\//g, '_')}.pdf`
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
    if (/^[^/\\]{1,120}\.pdf$/i.test(last)) return last
  } catch {
    /* fall through */
  }
  return 'Full text.pdf'
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  epub: 'application/epub+zip',
  html: 'text/html',
  htm: 'text/html',
  txt: 'text/plain',
  md: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip'
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
}

/** High-level library operations used by the UI. */
export class Library {
  constructor(
    readonly store: LibraryStore,
    readonly state: LibraryState,
    readonly sync: SyncEngine
  ) {}

  // ---------- lookups ----------

  findDuplicate(data: ItemData): Item | undefined {
    const doi = data.DOI ? normalizeDoi(data.DOI) : undefined
    return this.store
      .items()
      .find(
        (it) => !it.trashed && ((doi && it.data.DOI && normalizeDoi(it.data.DOI) === doi) || (data.arxiv && it.data.arxiv === data.arxiv))
      )
  }

  private requireItem(id: string): Item {
    const item = this.store.getItem(id)
    if (!item) throw new Error('Item not found')
    return item
  }

  // ---------- adding ----------

  async addByIdentifier(input: string, collectionId?: string): Promise<AddResult> {
    const id = parseIdentifier(input)
    if (!id) return { error: 'Enter a DOI, arXiv ID, ISBN, URL or title.' }
    let result: LookupResult
    try {
      result = await lookup(id)
    } catch (e) {
      return { error: (e as Error).message }
    }
    const existing = this.findDuplicate(result.data)
    if (existing) return { existing }
    let item = this.store.newItem({ data: result.data, collections: collectionId ? [collectionId] : [] })
    item = this.store.put(item)
    if (result.pdfUrl) {
      try {
        const bytes = await downloadPdf(result.pdfUrl)
        item = this.attachBytes(item.id, bytes, `${result.data.arxiv ?? 'paper'}.pdf`, 'application/pdf')
      } catch {
        /* metadata is still useful without the PDF */
      }
    }
    return { item }
  }

  /** Adds files (usually PDFs) as new items, reading their metadata. */
  async addFiles(paths: string[], collectionId?: string): Promise<AddResult[]> {
    const results: AddResult[] = []
    for (const p of paths) {
      try {
        results.push(await this.addFile(p, collectionId))
      } catch (e) {
        results.push({ error: `${basename(p)}: ${(e as Error).message}` })
      }
    }
    return results
  }

  private async addFile(path: string, collectionId?: string): Promise<AddResult> {
    const bytes = new Uint8Array(readFileSync(path))
    const name = basename(path)
    const ext = (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase()
    const pdf = isPdf(bytes)
    const contentType = pdf ? 'application/pdf' : (MIME_BY_EXT[ext] ?? 'application/octet-stream')
    let data: ItemData = { type: 'document', title: name.replace(/\.[^.]+$/, '') }
    if (pdf) {
      const found = await this.metadataForPdf(bytes)
      if (found) data = found
    }
    const existing = this.findDuplicate(data)
    if (existing) {
      const hasSame = existing.attachments.some((a) => a.size === bytes.length)
      if (!hasSame) this.attachBytes(existing.id, bytes, name, contentType)
      return { existing: this.store.getItem(existing.id) }
    }
    const item = this.store.put(this.store.newItem({ data, collections: collectionId ? [collectionId] : [] }))
    return { item: this.attachBytes(item.id, bytes, name, contentType) }
  }

  /** Identifier in the PDF -> lookup; else title search; else the PDF's own title. */
  private async metadataForPdf(bytes: Uint8Array): Promise<ItemData | undefined> {
    let info
    try {
      info = await readPdfInfo(bytes)
    } catch {
      return undefined
    }
    const attempts: (() => Promise<LookupResult>)[] = []
    if (info.doi) attempts.push(() => lookupDoi(info.doi!))
    if (info.arxiv) attempts.push(() => lookupArxivPaper(info.arxiv!))
    if (info.title) attempts.push(() => searchByTitle(info.title!))
    for (const attempt of attempts) {
      try {
        return (await attempt()).data
      } catch {
        /* try the next source */
      }
    }
    return info.title ? { type: 'document', title: info.title } : undefined
  }

  // ---------- saving from the browser extension ----------

  /** Saves the paper (or ordinary web page) open in the browser. */
  async saveWebPage(capture: PageCapture, collectionId?: string): Promise<BrowserSaveResult> {
    const page = readPage(capture)
    let found: LookupResult | undefined
    for (const id of page.identifiers) {
      try {
        found = await lookup(id)
        break
      } catch {
        /* try the next identifier; the page's own details are the fallback */
      }
    }
    const data = found ? mergePageData(found.data, page.data) : page.data
    const pdfUrl = page.pdfUrl ?? found?.pdfUrl
    const target = this.validCollection(collectionId)
    let existing = this.findDuplicate(data) ?? this.findPreprintOf(data) ?? this.findByUrl(data)
    if (!existing && page.scholarly) {
      // Saved before as a plain web page (as IEEE Xplore pages were before the app could
      // read them): the item becomes the paper.
      const old = this.findWebPageAt([capture.url, capture.canonical])
      if (old) {
        const { accessed: _a, 'container-title': _c, ...keep } = old.data
        existing = this.store.put({ ...old, data: { ...keep, ...data } })
      }
    }
    if (existing) return this.reuse(this.upgradePreprint(existing, data), target, pdfUrl)
    const item = this.store.put(this.store.newItem({ data, collections: target ? [target] : [] }))
    return { item, created: true, addedToCollection: !!target, pdfUrl }
  }

  /** Saves a PDF open in the browser. Its address is checked for a DOI or arXiv ID first, then the file itself. */
  async savePdfFromBrowser(bytes: Uint8Array, url: string, collectionId?: string): Promise<BrowserSaveResult> {
    if (!isPdf(bytes)) throw new Error('The download is not a PDF.')
    let data: ItemData | undefined
    const id = identifierFromUrl(url)
    if (id) {
      try {
        data = (await lookup(id)).data
      } catch {
        /* read the file instead */
      }
    }
    data ??= (await this.metadataForPdf(bytes)) ?? { type: 'document', title: pdfName(url).replace(/\.pdf$/i, '') }
    if (!data.URL) data = { ...data, URL: url }
    const target = this.validCollection(collectionId)
    const existing = this.findDuplicate(data) ?? this.findPreprintOf(data) ?? this.findByUrl(data)
    if (existing) {
      const res = this.reuse(this.upgradePreprint(existing, data), target)
      return { ...res, item: this.attachPdfFromBrowser(existing.id, bytes, url) }
    }
    const item = this.store.put(this.store.newItem({ data, collections: target ? [target] : [] }))
    return { item: this.attachBytes(item.id, bytes, pdfName(url, data), 'application/pdf'), created: true, addedToCollection: !!target }
  }

  /** Attaches a PDF the extension downloaded, unless the item already has a file of the same size. */
  attachPdfFromBrowser(itemId: string, bytes: Uint8Array, url: string): Item {
    if (!isPdf(bytes)) throw new Error('The download is not a PDF.')
    const item = this.requireItem(itemId)
    if (item.attachments.some((a) => a.size === bytes.length)) return item
    return this.attachBytes(itemId, bytes, pdfName(url, item.data), 'application/pdf')
  }

  /**
   * When the publisher's PDF could not be downloaded (no subscription, say): finds the
   * paper's free copy on arXiv and attaches that. Undefined if there is none.
   */
  async attachFreePdf(itemId: string): Promise<Item | undefined> {
    const item = this.requireItem(itemId)
    if (hasPdf(item)) return item
    const arxiv = item.data.arxiv ?? (await findArxivCopy(item.data))
    if (!arxiv) return undefined
    const url = `https://arxiv.org/pdf/${arxiv}`
    const bytes = await downloadPdf(url)
    const now = this.requireItem(itemId)
    if (!now.data.arxiv) this.store.put({ ...now, data: { ...now.data, arxiv } })
    return this.attachPdfFromBrowser(itemId, bytes, url)
  }

  /** Moves a just-saved item to another collection (the extension's "Save to" menu). */
  moveSavedItem(itemId: string, add?: string, remove?: string): Item {
    const item = this.requireItem(itemId)
    const collections = item.collections.filter((c) => c !== remove)
    const target = this.validCollection(add)
    if (target && !collections.includes(target)) collections.push(target)
    return this.store.put({ ...item, collections })
  }

  private validCollection(id?: string): string | undefined {
    return id && this.store.getCollection(id) ? id : undefined
  }

  /** Same web page saved before (only for items without a DOI or arXiv ID, which findDuplicate covers). */
  private findByUrl(data: ItemData): Item | undefined {
    if (data.DOI || data.arxiv || !data.URL) return undefined
    const url = data.URL.replace(/#.*$/, '')
    return this.store.items().find((it) => !it.trashed && !it.data.DOI && it.data.URL?.replace(/#.*$/, '') === url)
  }

  /** A web-page item saved from one of these addresses. */
  private findWebPageAt(urls: (string | undefined)[]): Item | undefined {
    const bare = new Set(urls.filter((u): u is string => !!u).map((u) => u.replace(/#.*$/, '')))
    return this.store.items().find((it) => !it.trashed && it.data.type === 'webpage' && bare.has(it.data.URL?.replace(/#.*$/, '') ?? ''))
  }

  /** An arXiv-only item for the same paper as `data`, which is a published version (it has a real DOI). */
  private findPreprintOf(data: ItemData): Item | undefined {
    if (!data.DOI || isArxivDoi(data.DOI)) return undefined
    return this.store.items().find((it) => !it.trashed && isPreprint(it.data) && sameWork(it.data, data))
  }

  /** An item saved as an arXiv preprint takes the details of its published version, keeping the arXiv ID. */
  private upgradePreprint(existing: Item, data: ItemData): Item {
    if (!isPreprint(existing.data) || !data.DOI || isArxivDoi(data.DOI)) return existing
    return this.store.put({ ...existing, data: { ...withoutPreprintFields(existing.data), ...data, arxiv: existing.data.arxiv } })
  }

  private reuse(existing: Item, collectionId: string | undefined, pdfUrl?: string): BrowserSaveResult {
    const add = !!collectionId && !existing.collections.includes(collectionId)
    if (add) this.addToCollection([existing.id], collectionId!)
    const item = this.requireItem(existing.id)
    return { item, created: false, addedToCollection: add, pdfUrl: hasPdf(item) ? undefined : pdfUrl }
  }

  async refreshMetadata(itemId: string): Promise<Item> {
    const item = this.requireItem(itemId)
    const d = item.data
    let result: LookupResult | undefined
    if (isPreprint(d)) result = await lookupArxivPaper(d.arxiv!)
    else if (d.DOI) result = await lookupDoi(normalizeDoi(d.DOI))
    else if (d.ISBN) result = await lookup({ kind: 'isbn', value: d.ISBN.replace(/[-\s]/g, '') })
    else if (d.title) result = await searchByTitle(d.title)
    if (!result) throw new Error('This item has no DOI, arXiv ID, ISBN or title to look up.')
    // Keep fields the lookup did not return (e.g. citation key, extra notes), but not
    // arXiv's own when the paper turns out to have been published.
    const published = isPreprint(d) && !!result.data.DOI && !isArxivDoi(result.data.DOI)
    return this.store.put({ ...item, data: { ...(published ? withoutPreprintFields(d) : d), ...result.data } })
  }

  // ---------- editing ----------

  updateItem(id: string, patch: Partial<Item>): Item {
    const item = this.requireItem(id)
    const { id: _id, kind: _k, dateAdded: _a, dateModified: _m, modifiedBy: _b, ...rest } = patch
    return this.store.put({ ...item, ...rest })
  }

  setTrashed(ids: string[], trashed: boolean): void {
    const items = ids.map((id) => this.store.getItem(id)).filter((i): i is Item => !!i)
    this.store.putMany(items.map((i) => ({ ...i, trashed })))
  }

  deletePermanently(ids: string[]): void {
    const tombstones: LibraryRecord[] = []
    for (const id of ids) {
      const item = this.store.getItem(id)
      if (!item) continue
      for (const a of item.attachments) this.forgetFile(a.key)
      tombstones.push(this.tombstone(item))
    }
    this.store.putMany(tombstones)
  }

  emptyTrash(): void {
    this.deletePermanently(
      this.store
        .items()
        .filter((i) => i.trashed)
        .map((i) => i.id)
    )
  }

  private tombstone(rec: LibraryRecord): LibraryRecord {
    if (rec.kind === 'item') {
      return {
        kind: 'item',
        id: rec.id,
        dateAdded: rec.dateAdded,
        dateModified: rec.dateModified,
        modifiedBy: rec.modifiedBy,
        deleted: true,
        data: { type: rec.data.type },
        tags: [],
        collections: [],
        attachments: [],
        notes: []
      }
    }
    return {
      kind: 'collection',
      id: rec.id,
      dateAdded: rec.dateAdded,
      dateModified: rec.dateModified,
      modifiedBy: rec.modifiedBy,
      deleted: true,
      name: ''
    }
  }

  private forgetFile(key: string): void {
    rmSync(join(this.store.paths.files, key), { force: true })
    this.state.addPendingDelete(key)
  }

  // ---------- attachments ----------

  private attachBytes(itemId: string, bytes: Uint8Array, name: string, contentType: string): Item {
    const item = this.requireItem(itemId)
    const attId = newId()
    const key = attachmentKey(item.data, attId, extensionFor(contentType, name))
    writeFileAtomic(join(this.store.paths.files, key), bytes)
    this.state.addPendingUpload(key)
    const att: Attachment = { id: attId, title: name, key, contentType, size: bytes.length, added: nowIso(), annotations: [] }
    return this.store.put({ ...item, attachments: [...item.attachments, att] })
  }

  attachFile(itemId: string, path: string): Item {
    const bytes = new Uint8Array(readFileSync(path))
    const name = basename(path)
    const ext = (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase()
    const contentType = isPdf(bytes) ? 'application/pdf' : (MIME_BY_EXT[ext] ?? 'application/octet-stream')
    return this.attachBytes(itemId, bytes, name, contentType)
  }

  removeAttachment(itemId: string, attId: string): Item {
    const item = this.requireItem(itemId)
    const att = item.attachments.find((a) => a.id === attId)
    if (att) this.forgetFile(att.key)
    return this.store.put({ ...item, attachments: item.attachments.filter((a) => a.id !== attId) })
  }

  private findAttachment(itemId: string, attId: string): Attachment {
    const att = this.requireItem(itemId).attachments.find((a) => a.id === attId)
    if (!att) throw new Error('Attachment not found')
    return att
  }

  async attachmentPath(itemId: string, attId: string): Promise<string> {
    return this.sync.ensureFile(this.findAttachment(itemId, attId).key)
  }

  isCached(key: string): boolean {
    return existsSync(join(this.store.paths.files, key))
  }

  async readPdf(itemId: string, attId: string): Promise<PdfPayload> {
    const att = this.findAttachment(itemId, attId)
    const path = await this.sync.ensureFile(att.key)
    return { data: new Uint8Array(readFileSync(path)), title: att.title }
  }

  saveAnnotations(itemId: string, attId: string, annotations: Annotation[]): Item {
    const item = this.requireItem(itemId)
    return this.store.put({
      ...item,
      attachments: item.attachments.map((a) => (a.id === attId ? { ...a, annotations } : a))
    })
  }

  // ---------- notes ----------

  saveNote(itemId: string, note: { id?: string; html: string }): Item {
    const item = this.requireItem(itemId)
    const now = nowIso()
    const notes: Note[] = note.id
      ? item.notes.map((n) => (n.id === note.id ? { ...n, html: note.html, modified: now } : n))
      : [...item.notes, { id: newId(), html: note.html, created: now, modified: now }]
    return this.store.put({ ...item, notes })
  }

  deleteNote(itemId: string, noteId: string): Item {
    const item = this.requireItem(itemId)
    return this.store.put({ ...item, notes: item.notes.filter((n) => n.id !== noteId) })
  }

  // ---------- collections ----------

  createCollection(name: string, parentId?: string): Collection {
    return this.store.put(this.store.newCollection(name.trim() || 'New collection', parentId))
  }

  renameCollection(id: string, name: string): Collection {
    const c = this.store.getCollection(id)
    if (!c) throw new Error('Collection not found')
    return this.store.put({ ...c, name: name.trim() || c.name })
  }

  moveCollection(id: string, parentId: string | undefined): Collection {
    const c = this.store.getCollection(id)
    if (!c) throw new Error('Collection not found')
    // Refuse to move a collection inside its own subtree.
    for (let p = parentId; p; p = this.store.getCollection(p)?.parentId) if (p === id) return c
    return this.store.put({ ...c, parentId })
  }

  /** Deletes a collection and its subcollections; items stay in the library. */
  deleteCollection(id: string): void {
    const doomed = new Set<string>([id])
    let grew = true
    while (grew) {
      grew = false
      for (const c of this.store.collections()) {
        if (c.parentId && doomed.has(c.parentId) && !doomed.has(c.id)) {
          doomed.add(c.id)
          grew = true
        }
      }
    }
    const records: LibraryRecord[] = []
    for (const cid of doomed) {
      const c = this.store.getCollection(cid)
      if (c) records.push(this.tombstone(c))
    }
    for (const it of this.store.items()) {
      if (it.collections.some((c) => doomed.has(c))) records.push({ ...it, collections: it.collections.filter((c) => !doomed.has(c)) })
    }
    this.store.putMany(records)
  }

  addToCollection(itemIds: string[], collectionId: string): void {
    const items = itemIds.map((id) => this.store.getItem(id)).filter((i): i is Item => !!i && !i.collections.includes(collectionId))
    this.store.putMany(items.map((i) => ({ ...i, collections: [...i.collections, collectionId] })))
  }

  removeFromCollection(itemIds: string[], collectionId: string): void {
    const items = itemIds.map((id) => this.store.getItem(id)).filter((i): i is Item => !!i && i.collections.includes(collectionId))
    this.store.putMany(items.map((i) => ({ ...i, collections: i.collections.filter((c) => c !== collectionId) })))
  }

  // ---------- Zotero import ----------

  async importZotero(opts: ZoteroImportOptions, onProgress: (p: ImportProgress) => void): Promise<ZoteroImportResult> {
    onProgress({ label: 'Reading Zotero library', done: 0, total: 0 })
    const z = readZoteroLibrary(opts.dataDir, opts)
    const result: ZoteroImportResult = {
      items: 0,
      collections: 0,
      files: 0,
      annotations: 0,
      skippedExisting: 0,
      missingFiles: 0,
      warnings: z.warnings
    }

    // Collections: reuse ones imported before, create the rest, then link parents.
    const collByKey = new Map<string, Collection>()
    for (const c of this.store.collections()) if (c.zoteroKey) collByKey.set(c.zoteroKey, c)
    const newColls: Collection[] = []
    for (const zc of z.collections) {
      if (collByKey.has(zc.key)) continue
      const c = { ...this.store.newCollection(zc.name), zoteroKey: zc.key }
      collByKey.set(zc.key, c)
      newColls.push(c)
    }
    for (const c of newColls) {
      const zc = z.collections.find((x) => x.key === c.zoteroKey)
      if (zc?.parentKey) c.parentId = collByKey.get(zc.parentKey)?.id
    }
    if (newColls.length) this.store.putMany(newColls)
    result.collections = newColls.length

    const imported = new Set(
      this.store
        .items()
        .map((i) => i.zoteroKey)
        .filter(Boolean)
    )
    const todo = z.items.filter((zi) => {
      if (imported.has(zi.key)) {
        result.skippedExisting++
        return false
      }
      return true
    })
    let batch: Item[] = []
    let done = 0
    for (const zi of todo) {
      const item = this.store.newItem({
        data: zi.data,
        tags: [...new Set(zi.tags)],
        collections: zi.collectionKeys.map((k) => collByKey.get(k)?.id).filter((id): id is string => !!id),
        notes: zi.notes.map((n) => ({ id: newId(), html: n.html, created: n.created, modified: n.modified })),
        trashed: zi.trashed || undefined,
        zoteroKey: zi.key,
        dateAdded: zi.dateAdded
      })
      for (const za of zi.attachments) {
        if (za.missing || !za.sourcePath) {
          result.missingFiles++
          continue
        }
        if (!opts.includeFiles) continue
        const attId = newId()
        const key = attachmentKey(item.data, attId, extensionFor(za.contentType, za.sourcePath))
        const dst = join(this.store.paths.files, key)
        try {
          // A hard link costs no extra disk space; fall back to a copy across drives.
          linkSync(za.sourcePath, dst)
        } catch {
          copyFileSync(za.sourcePath, dst)
        }
        this.state.data.pendingUploads.push(key)
        result.files++
        result.annotations += za.annotations.length
        item.attachments.push({
          id: attId,
          title: za.title,
          key,
          contentType: za.contentType,
          size: statSync(dst).size,
          added: zi.dateAdded,
          annotations: za.annotations
        })
      }
      batch.push(item)
      done++
      if (batch.length >= 100) {
        this.store.putMany(batch)
        batch = []
        onProgress({ label: 'Importing items', done, total: todo.length })
        await new Promise((r) => setImmediate(r))
      }
    }
    if (batch.length) this.store.putMany(batch)
    this.state.flush()
    result.items = done
    onProgress({ label: 'Import finished', done, total: todo.length })
    this.sync.syncSoon(1000)
    return result
  }
}
