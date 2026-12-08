import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Collection, Item, LibraryRecord, LibrarySnapshot } from '@shared/types'
import { isNewer, newId, nowIso } from '@shared/util'

/**
 * On-disk layout of one library (all under `dir`):
 *   records/  current state, one JSON file per record
 *   outbox/   local edits not yet uploaded
 *   sending/  edits being uploaded right now
 *   mirror/   exact copy of the cloud's meta/ folder
 *   files/    local cache of attachment files
 *   state.json  sync bookkeeping (see LibraryState)
 */
export class LibraryPaths {
  readonly records: string
  readonly outbox: string
  readonly sending: string
  readonly mirror: string
  readonly files: string
  readonly state: string
  readonly tmp: string

  constructor(readonly dir: string) {
    this.records = join(dir, 'records')
    this.outbox = join(dir, 'outbox')
    this.sending = join(dir, 'sending')
    this.mirror = join(dir, 'mirror')
    this.files = join(dir, 'files')
    this.state = join(dir, 'state.json')
    this.tmp = join(dir, 'tmp')
    for (const d of [this.records, this.outbox, this.sending, this.mirror, this.files, this.tmp]) {
      mkdirSync(d, { recursive: true })
    }
  }
}

export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

export interface StateData {
  /** mirror file name -> "size:mtimeMs" at the last pull, to spot changed files. */
  mirrorIndex: Record<string, string>
  /** Attachment file keys stored locally but not yet uploaded. */
  pendingUploads: string[]
  /** Attachment file keys to delete from the cloud. */
  pendingDeletes: string[]
  /** Cloud location this state belongs to; a change triggers a full re-upload. */
  remoteRoot: string
  lastSync?: string
}

export class LibraryState {
  data: StateData
  private timer?: NodeJS.Timeout

  constructor(private readonly path: string) {
    const loaded = readJson<Partial<StateData>>(path) ?? {}
    this.data = {
      mirrorIndex: loaded.mirrorIndex ?? {},
      pendingUploads: loaded.pendingUploads ?? [],
      pendingDeletes: loaded.pendingDeletes ?? [],
      remoteRoot: loaded.remoteRoot ?? '',
      lastSync: loaded.lastSync
    }
  }

  addPendingUpload(key: string): void {
    if (!this.data.pendingUploads.includes(key)) this.data.pendingUploads.push(key)
    this.data.pendingDeletes = this.data.pendingDeletes.filter((k) => k !== key)
    this.save()
  }

  addPendingDelete(key: string): void {
    this.data.pendingUploads = this.data.pendingUploads.filter((k) => k !== key)
    if (!this.data.pendingDeletes.includes(key)) this.data.pendingDeletes.push(key)
    this.save()
  }

  save(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 200)
  }

  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    writeFileAtomic(this.path, JSON.stringify(this.data))
  }
}

export type ApplyResult = 'applied' | 'local-newer' | 'same'

export class LibraryStore extends EventEmitter {
  private records = new Map<string, LibraryRecord>()

  constructor(
    readonly paths: LibraryPaths,
    private readonly deviceId: () => string
  ) {
    super()
    this.load()
  }

  private load(): void {
    for (const name of readdirSync(this.paths.records)) {
      if (!name.endsWith('.json')) continue
      const rec = readJson<LibraryRecord>(join(this.paths.records, name))
      if (rec?.id) this.records.set(rec.id, rec)
    }
  }

  get(id: string): LibraryRecord | undefined {
    return this.records.get(id)
  }

  getItem(id: string): Item | undefined {
    const r = this.records.get(id)
    return r && r.kind === 'item' && !r.deleted ? r : undefined
  }

  getCollection(id: string): Collection | undefined {
    const r = this.records.get(id)
    return r && r.kind === 'collection' && !r.deleted ? r : undefined
  }

  items(): Item[] {
    return [...this.records.values()].filter((r): r is Item => r.kind === 'item' && !r.deleted)
  }

  collections(): Collection[] {
    return [...this.records.values()].filter((r): r is Collection => r.kind === 'collection' && !r.deleted)
  }

  allRecords(): LibraryRecord[] {
    return [...this.records.values()]
  }

  snapshot(): LibrarySnapshot {
    return { items: this.items(), collections: this.collections() }
  }

  /** Creates a fresh item record (not yet saved). */
  newItem(partial: Partial<Item> & Pick<Item, 'data'>): Item {
    const now = nowIso()
    return {
      kind: 'item',
      id: newId(),
      dateAdded: now,
      dateModified: now,
      modifiedBy: this.deviceId(),
      tags: [],
      collections: [],
      attachments: [],
      notes: [],
      ...partial
    }
  }

  newCollection(name: string, parentId?: string): Collection {
    const now = nowIso()
    return { kind: 'collection', id: newId(), dateAdded: now, dateModified: now, modifiedBy: this.deviceId(), name, parentId }
  }

  /** Saves a local edit: stamps it, persists it and queues it for upload. */
  put<T extends LibraryRecord>(record: T): T {
    return this.putMany([record])[0]
  }

  putMany<T extends LibraryRecord>(records: T[]): T[] {
    const out: T[] = []
    let stamp = nowIso()
    for (const r of records) {
      const prev = this.records.get(r.id)
      // Keep timestamps strictly increasing per record so the edit always wins locally.
      if (prev && prev.dateModified >= stamp) stamp = new Date(Date.parse(prev.dateModified) + 1).toISOString()
      const rec = { ...r, dateModified: stamp, modifiedBy: this.deviceId() } as T
      const json = JSON.stringify(rec)
      writeFileAtomic(join(this.paths.records, `${rec.id}.json`), json)
      writeFileAtomic(join(this.paths.outbox, `${rec.id}.json`), json)
      this.records.set(rec.id, rec)
      out.push(rec)
    }
    this.emit('changed', out)
    this.emit('local')
    return out
  }

  /** Applies a record that came from the cloud; the newer version wins. */
  applyRemote(remote: LibraryRecord): ApplyResult {
    const local = this.records.get(remote.id)
    if (local && !isNewer(remote, local)) {
      if (isNewer(local, remote) && !existsSync(join(this.paths.outbox, `${local.id}.json`))) {
        // Our copy is newer but not queued (e.g. after switching cloud folder): queue it.
        writeFileAtomic(join(this.paths.outbox, `${local.id}.json`), JSON.stringify(local))
        return 'local-newer'
      }
      return isNewer(local, remote) ? 'local-newer' : 'same'
    }
    writeFileAtomic(join(this.paths.records, `${remote.id}.json`), JSON.stringify(remote))
    // A queued local edit older than this remote version would overwrite it; drop it.
    const queued = join(this.paths.outbox, `${remote.id}.json`)
    if (existsSync(queued)) {
      const q = readJson<LibraryRecord>(queued)
      if (!q || !isNewer(q, remote)) rmSync(queued, { force: true })
    }
    this.records.set(remote.id, remote)
    this.emit('changed', [remote])
    return 'applied'
  }

  /** Queues every record for upload (used after switching to a new cloud folder). */
  queueAll(): void {
    for (const rec of this.records.values()) {
      writeFileAtomic(join(this.paths.outbox, `${rec.id}.json`), JSON.stringify(rec))
    }
  }

  outboxCount(): number {
    return readdirSync(this.paths.outbox).filter((n) => n.endsWith('.json')).length
  }
}
