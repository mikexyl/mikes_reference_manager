import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryRecord, SyncStatus } from '@shared/types'
import { nowIso } from '@shared/util'
import { joinRemote, Rclone, RcloneError } from './rclone'
import type { LibraryState, LibraryStore } from './store'

/**
 * Two-way sync between the local library and a folder reachable through rclone:
 *
 *   <root>/meta/<id>.json   one file per record (items, collections, tombstones)
 *   <root>/files/<key>      attachment files
 *
 * Every device only uploads records it changed and downloads records whose
 * file changed in the cloud; a record conflict is settled by last-writer-wins.
 * No server, no locking: any folder rclone can reach works.
 */
const BATCH_BYTES = 500 * 1024 * 1024
const BATCH_FILES = 200

export class SyncEngine extends EventEmitter {
  private running?: Promise<void>
  private rerun = false
  private soonTimer?: NodeJS.Timeout
  private intervalTimer?: NodeJS.Timeout
  private current: SyncStatus

  constructor(
    private readonly store: LibraryStore,
    private readonly state: LibraryState,
    private readonly rclone: Rclone,
    private readonly getRoot: () => string,
    private readonly describeRemote: () => string = () => 'the cloud'
  ) {
    super()
    this.current = { state: getRoot() ? 'idle' : 'disabled', pendingFiles: 0, pendingRecords: 0, lastSync: state.data.lastSync }
    this.refreshCounts()
    store.on('local', () => this.syncSoon())
  }

  get status(): SyncStatus {
    return this.current
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    this.current = { ...this.current, ...patch }
    this.emit('status', this.current)
  }

  refreshCounts(): void {
    this.setStatus({ pendingFiles: this.state.data.pendingUploads.length, pendingRecords: this.store.outboxCount() })
  }

  /** Starts periodic sync; 0 minutes disables the timer (manual and on-change sync still run). */
  startAuto(minutes: number): void {
    clearInterval(this.intervalTimer)
    if (minutes > 0) this.intervalTimer = setInterval(() => void this.sync(), minutes * 60_000)
  }

  stop(): void {
    clearInterval(this.intervalTimer)
    clearTimeout(this.soonTimer)
  }

  syncSoon(delayMs = 4000): void {
    this.refreshCounts()
    if (!this.getRoot()) return
    clearTimeout(this.soonTimer)
    this.soonTimer = setTimeout(() => void this.sync(), delayMs)
  }

  /** Runs a sync; if one is already running, another pass follows it. */
  sync(): Promise<void> {
    if (this.running) {
      this.rerun = true
      return this.running
    }
    this.running = (async () => {
      try {
        do {
          this.rerun = false
          await this.syncOnce()
        } while (this.rerun)
      } finally {
        this.running = undefined
      }
    })()
    return this.running
  }

  private async syncOnce(): Promise<void> {
    const root = this.getRoot()
    if (!root) {
      this.setStatus({ state: 'disabled', message: 'No cloud folder set', progress: undefined })
      return
    }
    if (this.state.data.remoteRoot !== root) this.prepareForNewRoot(root)
    this.setStatus({ state: 'syncing', message: 'Syncing…', progress: undefined })
    try {
      this.recoverSending()
      // Records first: they are small, so other computers see changes right
      // away; large files follow in batches so a long upload never holds up edits.
      await this.pushRecords(root)
      await this.pullRecords(root)
      await this.deleteFiles(root)
      if (await this.uploadFileBatch(root)) this.rerun = true
      this.state.data.lastSync = nowIso()
      this.state.flush()
      this.setStatus({ state: 'idle', message: undefined, progress: undefined, lastSync: this.state.data.lastSync })
    } catch (e) {
      const err = e as Error
      if (err instanceof RcloneError && err.needsReconnect) {
        this.setStatus({
          state: 'reconnect',
          message: `Sign-in to ${this.describeRemote()} expired. Reconnect it in Settings → Cloud.`,
          progress: undefined
        })
      } else {
        this.setStatus({ state: 'error', message: err.message, progress: undefined })
      }
    } finally {
      this.refreshCounts()
    }
  }

  /** A new cloud folder: forget what we knew about the old one and upload everything. */
  private prepareForNewRoot(root: string): void {
    this.state.data.mirrorIndex = {}
    for (const name of readdirSync(this.store.paths.mirror)) rmSync(join(this.store.paths.mirror, name), { force: true })
    this.store.queueAll()
    const keys = new Set<string>()
    for (const item of this.store.items()) for (const a of item.attachments) keys.add(a.key)
    this.state.data.pendingUploads = [...keys].filter((k) => existsSync(join(this.store.paths.files, k)))
    this.state.data.pendingDeletes = []
    this.state.data.remoteRoot = root
    this.state.flush()
  }

  /** Puts records left in sending/ by an interrupted sync back into the outbox. */
  private recoverSending(): void {
    const { sending, outbox } = this.store.paths
    for (const name of readdirSync(sending)) {
      if (existsSync(join(outbox, name))) rmSync(join(sending, name), { force: true })
      else renameSync(join(sending, name), join(outbox, name))
    }
  }

  /** Uploads up to ~500 MB of pending files; returns true if more are left. */
  private async uploadFileBatch(root: string): Promise<boolean> {
    const { files, tmp } = this.store.paths
    const keys = this.state.data.pendingUploads.filter((k) => existsSync(join(files, k)))
    if (keys.length !== this.state.data.pendingUploads.length) {
      this.state.data.pendingUploads = keys
      this.state.save()
    }
    if (!keys.length) return false
    const batch: string[] = []
    let total = 0
    for (const k of keys) {
      const size = statSync(join(files, k)).size
      if (batch.length && (total + size > BATCH_BYTES || batch.length >= BATCH_FILES)) break
      batch.push(k)
      total += size
    }
    const label = `Uploading files (${keys.length} left)`
    this.setStatus({ progress: { label, done: 0, total } })
    const list = join(tmp, 'upload-list.txt')
    writeFileSync(list, batch.join('\n') + '\n')
    await this.rclone.copy(files, joinRemote(root, 'files'), {
      filesFrom: list,
      transfers: 4,
      onBytes: (done) => this.setStatus({ progress: { label, done: Math.min(done, total), total } })
    })
    const sent = new Set(batch)
    this.state.data.pendingUploads = this.state.data.pendingUploads.filter((k) => !sent.has(k))
    this.state.save()
    this.setStatus({ progress: undefined, pendingFiles: this.state.data.pendingUploads.length })
    return this.state.data.pendingUploads.length > 0
  }

  private async deleteFiles(root: string): Promise<void> {
    for (const key of [...this.state.data.pendingDeletes]) {
      await this.rclone.deletefile(joinRemote(root, 'files', key))
      this.state.data.pendingDeletes = this.state.data.pendingDeletes.filter((k) => k !== key)
      this.state.save()
    }
  }

  private async pushRecords(root: string): Promise<void> {
    const { outbox, sending, mirror } = this.store.paths
    const names = readdirSync(outbox).filter((n) => n.endsWith('.json'))
    if (!names.length) return
    for (const n of names) renameSync(join(outbox, n), join(sending, n))
    const label = `Uploading ${names.length} change${names.length === 1 ? '' : 's'}`
    const total = names.length
    this.setStatus({ progress: { label, done: 0, total } })
    try {
      // Records are tiny, so the time goes on per-file round trips: run many at once.
      await this.rclone.copy(sending, joinRemote(root, 'meta'), {
        transfers: 16,
        onFiles: (done) => this.setStatus({ progress: { label, done: Math.min(done, total), total } })
      })
    } catch (e) {
      this.recoverSending()
      throw e
    }
    // rclone keeps the modification time, so these mirror files now match the
    // cloud and the next pull will not download them again.
    for (const n of names) {
      const dst = join(mirror, n)
      renameSync(join(sending, n), dst)
      const st = statSync(dst)
      this.state.data.mirrorIndex[n] = `${st.size}:${Math.floor(st.mtimeMs)}`
    }
    this.state.save()
  }

  private async pullRecords(root: string): Promise<void> {
    const { mirror } = this.store.paths
    const firstPull = Object.keys(this.state.data.mirrorIndex).length === 0
    this.setStatus({ progress: { label: firstPull ? 'Downloading library' : 'Checking for changes', done: 0, total: 0 } })
    await this.rclone.copy(joinRemote(root, 'meta'), mirror, { transfers: 16 })
    const index = this.state.data.mirrorIndex
    const changed: string[] = []
    for (const name of readdirSync(mirror)) {
      if (!name.endsWith('.json')) continue
      const st = statSync(join(mirror, name))
      const sig = `${st.size}:${Math.floor(st.mtimeMs)}`
      if (index[name] !== sig) {
        changed.push(name)
        index[name] = sig
      }
    }
    let applied = 0
    for (const name of changed) {
      let rec: LibraryRecord
      try {
        rec = JSON.parse(readFileSync(join(mirror, name), 'utf8'))
      } catch {
        continue // partially written by another device; picked up next time
      }
      if (rec?.id && this.store.applyRemote(rec) === 'applied') applied++
    }
    this.state.save()
    if (applied) this.emit('pulled', applied)
  }

  /** Makes sure an attachment file is in the local cache, downloading it if needed. */
  async ensureFile(key: string): Promise<string> {
    const local = join(this.store.paths.files, key)
    if (existsSync(local)) return local
    const root = this.getRoot()
    if (!root) throw new Error('This file is not on this computer and no cloud folder is set.')
    const tmp = join(this.store.paths.tmp, key)
    try {
      await this.rclone.copyto(joinRemote(root, 'files', key), tmp)
    } catch (e) {
      if (e instanceof RcloneError && e.notFound) {
        throw new Error('The file is not in the cloud yet. The computer that added it may not have synced.')
      }
      throw e
    }
    renameSync(tmp, local)
    return local
  }
}
