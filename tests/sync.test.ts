import { mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Rclone, resolveRcloneBinary, parseAuthorizeOutput, joinRemote } from '../src/main/rclone'
import { LibraryPaths, LibraryState, LibraryStore } from '../src/main/store'
import { SyncEngine } from '../src/main/sync'
import type { Item } from '../src/shared/types'

/** One simulated computer: its own data dir, syncing to a shared folder via rclone. */
function device(name: string, root: string) {
  const dir = mkdtempSync(join(tmpdir(), `rm-${name}-`))
  const paths = new LibraryPaths(dir)
  const store = new LibraryStore(paths, () => name)
  const state = new LibraryState(paths.state)
  const rclone = new Rclone(() => resolveRcloneBinary('', undefined))
  const sync = new SyncEngine(store, state, rclone, () => root)
  sync.stop()
  return { name, dir, paths, store, state, sync }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('sync through a shared folder', () => {
  it('propagates items, files, edits, conflicts and deletions between two devices', async () => {
    const cloud = mkdtempSync(join(tmpdir(), 'rm-cloud-'))
    const a = device('aaa', cloud)
    const b = device('bbb', cloud)

    // Device A adds an item with a PDF attachment.
    const item = a.store.newItem({ data: { type: 'article-journal', title: 'Paper one' } })
    item.attachments.push({
      id: 'att1',
      title: 'paper.pdf',
      key: 'paper_att1.pdf',
      contentType: 'application/pdf',
      size: 4,
      added: item.dateAdded,
      annotations: []
    })
    writeFileSync(join(a.paths.files, 'paper_att1.pdf'), '%PDF')
    a.state.addPendingUpload('paper_att1.pdf')
    const col = a.store.newCollection('Reading')
    a.store.putMany([item, col])
    await a.sync.sync()
    expect(a.sync.status.state).toBe('idle')
    expect(existsSync(join(cloud, 'files', 'paper_att1.pdf'))).toBe(true)
    expect(readdirSync(join(cloud, 'meta')).sort()).toEqual([`${col.id}.json`, `${item.id}.json`].sort())
    expect(a.store.outboxCount()).toBe(0)

    // Device B pulls it, and downloads the file on demand.
    await b.sync.sync()
    expect(b.store.getItem(item.id)?.data.title).toBe('Paper one')
    expect(b.store.collections().map((c) => c.name)).toEqual(['Reading'])
    const local = await b.sync.ensureFile('paper_att1.pdf')
    expect(readFileSync(local, 'utf8')).toBe('%PDF')

    // Both edit the same item while offline; the later edit wins everywhere.
    a.store.put({ ...a.store.getItem(item.id)!, tags: ['from-a'] })
    await sleep(5)
    b.store.put({ ...b.store.getItem(item.id)!, tags: ['from-b'] })
    await a.sync.sync()
    await b.sync.sync()
    await a.sync.sync()
    expect(a.store.getItem(item.id)?.tags).toEqual(['from-b'])
    expect(b.store.getItem(item.id)?.tags).toEqual(['from-b'])

    // B deletes the item permanently; A sees the tombstone.
    b.store.put({ ...b.store.getItem(item.id)!, deleted: true } as Item)
    await b.sync.sync()
    await a.sync.sync()
    expect(a.store.getItem(item.id)).toBeUndefined()
    expect(a.store.items()).toHaveLength(0)

    // A second sync with no changes downloads nothing new.
    let pulled = 0
    a.sync.on('pulled', (n: number) => (pulled += n))
    await a.sync.sync()
    expect(pulled).toBe(0)
  })

  it('re-uploads everything after switching to a new cloud folder', async () => {
    const cloud1 = mkdtempSync(join(tmpdir(), 'rm-cloud1-'))
    let root = cloud1
    const dir = mkdtempSync(join(tmpdir(), 'rm-switch-'))
    const paths = new LibraryPaths(dir)
    const store = new LibraryStore(paths, () => 'dev')
    const state = new LibraryState(paths.state)
    const sync = new SyncEngine(store, state, new Rclone(() => 'rclone'), () => root)
    sync.stop()
    const it1 = store.put(store.newItem({ data: { type: 'book', title: 'B' } }))
    await sync.sync()
    expect(existsSync(join(cloud1, 'meta', `${it1.id}.json`))).toBe(true)

    const cloud2 = mkdtempSync(join(tmpdir(), 'rm-cloud2-'))
    root = cloud2
    await sync.sync()
    expect(existsSync(join(cloud2, 'meta', `${it1.id}.json`))).toBe(true)
  })

  it('reports a missing folder as an error, not a crash', async () => {
    const d = device('ccc', '/nonexistent-remote-xyz:folder')
    d.store.put(d.store.newItem({ data: { type: 'book', title: 'x' } }))
    await d.sync.sync()
    expect(d.sync.status.state).toBe('error')
    expect(d.store.outboxCount()).toBe(1)
  })
})

describe('rclone helpers', () => {
  it('joins remote paths', () => {
    expect(joinRemote('gd:', 'meta')).toBe('gd:meta')
    expect(joinRemote('gd:Lib', 'files', 'a.pdf')).toBe('gd:Lib/files/a.pdf')
    expect(joinRemote('/tmp/x/', 'meta')).toBe('/tmp/x/meta')
  })

  it('parses both old and new authorize output', () => {
    const tok = '{"access_token":"x","token_type":"Bearer","refresh_token":"y","expiry":"2030-01-01T00:00:00Z"}'
    expect(parseAuthorizeOutput(`Paste the following into your remote machine --->\n${tok}\n<---End paste\n`)).toBe(tok)
    const blob = Buffer.from(JSON.stringify({ token: tok })).toString('base64')
    expect(parseAuthorizeOutput(`Paste the following into your remote machine --->\n${blob}\n<---End paste`)).toBe(tok)
  })
})
