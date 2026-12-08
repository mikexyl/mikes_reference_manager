import { mkdtempSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectionTree, ConnectorServer } from '../src/main/connector'
import { Library } from '../src/main/library'
import { LibraryPaths, LibraryState, LibraryStore } from '../src/main/store'
import type { SyncEngine } from '../src/main/sync'

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const servers: ConnectorServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()))
})

async function setup(approve = true) {
  const paths = new LibraryPaths(mkdtempSync(join(tmpdir(), 'rm-connector-')))
  const store = new LibraryStore(paths, () => 'dev')
  const library = new Library(store, new LibraryState(paths.state), {} as SyncEngine)
  let token = ''
  const asked: string[] = []
  const server = new ConnectorServer({
    port: 0,
    version: 'test',
    library,
    getToken: () => token,
    setToken: (t) => (token = t),
    approvePairing: async (origin) => {
      asked.push(origin)
      return approve
    }
  })
  servers.push(server)
  await server.start()
  const port = server.status.port

  /** Raw HTTP, so tests can set Host and Origin the way a browser would. */
  const call = (
    method: string,
    path: string,
    opts: { body?: unknown; bytes?: Uint8Array; headers?: Record<string, string | null> } = {}
  ): Promise<{ status: number; body: Record<string, any> }> =>
    new Promise((resolve, reject) => {
      // A header set to null is left out.
      const all: Record<string, string | null> = {
        Host: `127.0.0.1:${port}`,
        Origin: EXT,
        Authorization: token ? `Bearer ${token}` : null,
        ...opts.headers
      }
      const headers = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) as Record<string, string>
      const payload = opts.bytes ?? (opts.body !== undefined ? Buffer.from(JSON.stringify(opts.body)) : undefined)
      if (payload) headers['Content-Length'] = String(payload.length)
      const req = request({ host: '127.0.0.1', port, method, path: `/connector${path}`, headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }))
      })
      req.on('error', reject)
      req.end(payload)
    })

  return { server, store, library, call, asked, token: () => token }
}

const blog = (url = 'https://blog.example/post') => ({
  url,
  title: 'A post',
  contentType: 'text/html',
  meta: [['og:title', 'A post about mapping']],
  jsonLd: []
})
const FAKE_PDF = new Uint8Array(Buffer.from('%PDF-1.4\n% not a real document\n'))

describe('connector server', () => {
  it('answers ping, and refuses web pages and other hosts', async () => {
    const { call } = await setup()
    expect((await call('GET', '/ping')).body).toMatchObject({ app: 'Reference Manager', paired: false })
    expect((await call('GET', '/ping', { headers: { Origin: 'https://evil.example' } })).status).toBe(403)
    expect((await call('GET', '/ping', { headers: { Origin: 'null' } })).status).toBe(403)
    expect((await call('GET', '/ping', { headers: { Host: 'evil.example:80' } })).status).toBe(403)
    expect((await call('GET', '/collections')).status).toBe(401)
    expect((await call('POST', '/save', { body: { page: blog() } })).status).toBe(401)
  })

  it('pairs only an extension the user allows', async () => {
    const denied = await setup(false)
    expect((await denied.call('POST', '/pair')).status).toBe(403)
    expect(denied.asked).toEqual([EXT])
    expect(denied.token()).toBe('')

    const { call, token, asked } = await setup()
    // A request without an Origin (so not from a browser extension) is not even asked about.
    expect((await call('POST', '/pair', { headers: { Origin: null } })).status).toBe(403)
    expect(asked).toEqual([])
    const res = await call('POST', '/pair')
    expect(res.status).toBe(200)
    expect(res.body.token).toBe(token())
    expect(token()).toMatch(/^[0-9a-f]{64}$/)
    expect(asked).toEqual([EXT])
    expect((await call('GET', '/ping')).body.paired).toBe(true)
    expect((await call('GET', '/collections', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401)
  })

  it('saves pages, attaches PDFs and moves items between collections', async () => {
    const { call, library, store } = await setup()
    await call('POST', '/pair')
    const slam = library.createCollection('SLAM')
    const sub = library.createCollection('Visual', slam.id)
    expect((await call('GET', '/collections')).body.collections).toEqual([
      { id: slam.id, name: 'SLAM', depth: 0 },
      { id: sub.id, name: 'Visual', depth: 1 }
    ])

    // A page without identifiers needs no lookups online.
    const first = await call('POST', '/save', { body: { page: blog(), collectionId: slam.id } })
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ created: true, addedToCollection: true, item: { title: 'A post about mapping', type: 'Web page' } })
    const id = first.body.item.id
    expect(store.getItem(id)?.collections).toEqual([slam.id])

    // The same page again is recognised, and put in the newly chosen collection.
    const again = await call('POST', '/save', { body: { page: blog(), collectionId: sub.id } })
    expect(again.body).toMatchObject({ created: false, addedToCollection: true, item: { id } })
    expect(store.items()).toHaveLength(1)

    const moved = await call('POST', '/move', { body: { itemId: id, add: '', remove: sub.id } })
    expect(moved.body.added).toBe(false)
    expect(store.getItem(id)?.collections).toEqual([slam.id])

    // A paper page hands back its PDF link for the extension to download.
    const paper = await call('POST', '/save', {
      body: {
        page: {
          url: 'https://journal.example/article/7',
          meta: [
            ['citation_title', 'A paper without a DOI'],
            ['citation_journal_title', 'Journal of Examples'],
            ['citation_pdf_url', '/article/7.pdf']
          ]
        }
      }
    })
    expect(paper.body).toMatchObject({
      created: true,
      pdfUrl: 'https://journal.example/article/7.pdf',
      item: { type: 'Journal article', hasPdf: false }
    })
    const pid = paper.body.item.id

    const notPdf = await call('POST', `/attach?itemId=${pid}&url=x`, { bytes: new Uint8Array(Buffer.from('<html>')) })
    expect(notPdf.status).toBe(500)
    expect(notPdf.body.error).toMatch(/not a PDF/)
    const url = encodeURIComponent('https://journal.example/article/7.pdf')
    expect((await call('POST', `/attach?itemId=${pid}&url=${url}`, { bytes: FAKE_PDF })).body.item.hasPdf).toBe(true)
    await call('POST', `/attach?itemId=${pid}&url=${url}`, { bytes: FAKE_PDF })
    expect(store.getItem(pid)?.attachments.map((a) => a.title)).toEqual(['7.pdf'])

    // Saving it again: it has its PDF now, so no download is asked for.
    const repeat = await call('POST', '/save', {
      body: {
        page: {
          url: 'https://journal.example/article/7',
          meta: [
            ['citation_title', 'A paper without a DOI'],
            ['citation_pdf_url', '/article/7.pdf']
          ]
        }
      }
    })
    expect(repeat.body).toMatchObject({ created: false, item: { id: pid, hasPdf: true } })
    expect(repeat.body.pdfUrl).toBeUndefined()
  })

  it('saves a PDF tab from its bytes', async () => {
    const { call, store } = await setup()
    await call('POST', '/pair')
    const url = encodeURIComponent('https://example.org/files/tech-report.pdf')
    const res = await call('POST', `/savePdf?url=${url}`, { bytes: FAKE_PDF })
    expect(res.body).toMatchObject({ created: true, item: { title: 'tech-report', hasPdf: true } })
    expect(store.getItem(res.body.item.id)?.data.URL).toBe('https://example.org/files/tech-report.pdf')
    // The same file from the same address is not added twice.
    const again = await call('POST', `/savePdf?url=${url}`, { bytes: FAKE_PDF })
    expect(again.body).toMatchObject({ created: false, item: { id: res.body.item.id } })
    expect(store.getItem(res.body.item.id)?.attachments).toHaveLength(1)
  })

  it('rejects bad requests and forgets browsers on disconnect', async () => {
    const { call, server } = await setup()
    await call('POST', '/pair')
    expect((await call('POST', '/save', { bytes: new Uint8Array(Buffer.from('{oops')) })).status).toBe(400)
    expect((await call('POST', '/save', { body: { page: { url: 'file:///etc/passwd' } } })).body.error).toMatch(/web address/)
    expect((await call('GET', '/nothing')).status).toBe(404)
    server.disconnect()
    expect(server.status.paired).toBe(false)
    expect((await call('GET', '/collections')).status).toBe(401)
  })

  it('reports a port that is taken', async () => {
    const { server } = await setup()
    const second = new ConnectorServer({
      port: server.status.port,
      version: 'test',
      library: {} as Library,
      getToken: () => '',
      setToken: () => {},
      approvePairing: async () => false
    })
    servers.push(second)
    await second.start()
    expect(second.status).toMatchObject({ enabled: true, listening: false })
    expect(second.status.error).toMatch(/already in use/)
  })
})

describe('collection tree', () => {
  it('orders collections like the sidebar and survives broken parents', () => {
    const c = (id: string, name: string, parentId?: string) =>
      ({ kind: 'collection', id, name, parentId, dateAdded: '', dateModified: '', modifiedBy: '' }) as const
    expect(
      collectionTree([c('b', 'beta'), c('a', 'Alpha'), c('a2', 'Child 10', 'a'), c('a1', 'Child 9', 'a'), c('o', 'Orphan', 'gone')])
    ).toEqual([
      { id: 'a', name: 'Alpha', depth: 0 },
      { id: 'a1', name: 'Child 9', depth: 1 },
      { id: 'a2', name: 'Child 10', depth: 1 },
      { id: 'b', name: 'beta', depth: 0 },
      { id: 'o', name: 'Orphan', depth: 0 }
    ])
  })
})
