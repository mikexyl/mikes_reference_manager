import { randomBytes, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { ITEM_TYPE_LABELS, type Collection, type ConnectorStatus, type Item } from '@shared/types'
import { creatorsShort, itemYear } from '@shared/util'
import type { BrowserSaveResult, Library } from './library'
import { readCapture } from './webpage'

// A small web server on 127.0.0.1 that the browser extension sends papers to,
// in the way the Zotero Connector talks to Zotero.
//
// Any web page can send requests to 127.0.0.1 too, so:
// - requests from web pages (an http/https/null Origin) are refused, and the Host
//   must be 127.0.0.1 or localhost, which stops DNS-rebinding tricks;
// - everything except ping and pair needs the token the app hands out once you
//   allow the extension in a dialog;
// - no CORS headers are sent, so a web page cannot read any reply.

export const CONNECTOR_PORT = 23120
const API_VERSION = 1
const MAX_JSON = 5 * 1024 * 1024
const MAX_FILE = 300 * 1024 * 1024
const EXTENSION_ORIGIN = /^(chrome|moz|safari-web)-extension:\/\/[\w-]+\/?$/i

export interface ConnectorOptions {
  port: number
  version: string
  library: Library
  getToken(): string
  setToken(token: string): void
  /** Asks the user whether to let the extension at `origin` save to the library. */
  approvePairing(origin: string): Promise<boolean>
}

/** An item as the extension shows it. */
export interface ConnectorItem {
  id: string
  title: string
  creators: string
  year?: number
  type: string
  hasPdf: boolean
}

export interface ConnectorCollection {
  id: string
  name: string
  depth: number
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export function itemSummary(item: Item): ConnectorItem {
  return {
    id: item.id,
    title: item.data.title || 'Untitled',
    creators: creatorsShort(item.data),
    year: itemYear(item.data),
    type: ITEM_TYPE_LABELS[item.data.type] ?? '',
    hasPdf: item.attachments.some((a) => a.contentType === 'application/pdf')
  }
}

/** Collections in sidebar order, each with its nesting depth. */
export function collectionTree(list: Collection[]): ConnectorCollection[] {
  const ids = new Set(list.map((c) => c.id))
  const children = new Map<string | undefined, Collection[]>()
  for (const c of list) {
    const parent = c.parentId && ids.has(c.parentId) ? c.parentId : undefined
    children.set(parent, [...(children.get(parent) ?? []), c])
  }
  const out: ConnectorCollection[] = []
  const walk = (parent: string | undefined, depth: number) => {
    const kids = (children.get(parent) ?? []).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    )
    for (const c of kids) {
      out.push({ id: c.id, name: c.name, depth })
      if (depth < 30) walk(c.id, depth + 1)
    }
  }
  walk(undefined, 0)
  return out
}

function saved(r: BrowserSaveResult) {
  const d = r.item.data
  return {
    item: itemSummary(r.item),
    created: r.created,
    addedToCollection: r.addedToCollection,
    pdfUrl: r.pdfUrl,
    // Whether /findPdf could look for a free copy if the PDF on the page cannot be had.
    canFindFreePdf: !!(d.arxiv || d.DOI)
  }
}

function readBytes(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > limit) return reject(new HttpError(413, 'That is too large to save.'))
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new HttpError(413, 'That is too large to save.'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    req.on('error', reject)
  })
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = Buffer.from(await readBytes(req, MAX_JSON)).toString('utf8')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'The request is not valid JSON.')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'The request is not a JSON object.')
  return body as Record<string, unknown>
}

function optionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

function required(v: string | undefined, what: string): string {
  if (!v) throw new HttpError(400, `Missing ${what}.`)
  return v
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(JSON.stringify(body))
}

export class ConnectorServer extends EventEmitter {
  private server?: Server
  private port: number
  private error?: string
  private pairing = false
  private enabled = false

  constructor(private readonly opts: ConnectorOptions) {
    super()
    this.port = opts.port
  }

  get status(): ConnectorStatus {
    return {
      enabled: this.enabled,
      listening: !!this.server?.listening,
      port: this.port,
      paired: !!this.opts.getToken(),
      error: this.error
    }
  }

  private changed(): void {
    this.emit('status', this.status)
  }

  async start(): Promise<void> {
    this.enabled = true
    if (this.server) return
    const server = createServer((req, res) => void this.handle(req, res))
    server.on('clientError', (_e, socket) => socket.destroy())
    this.server = server
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(this.opts.port, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      server.on('error', () => {})
      this.port = (server.address() as AddressInfo).port
      this.error = undefined
    } catch (e) {
      this.server = undefined
      this.error =
        (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? `Port ${this.opts.port} is already in use, perhaps by another copy of Mike's Shelf.`
          : (e as Error).message
    }
    this.changed()
  }

  async stop(): Promise<void> {
    this.enabled = false
    this.error = undefined
    const server = this.server
    this.server = undefined
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    }
    this.changed()
  }

  /** Forgets the token, so every browser has to be allowed again. */
  disconnect(): void {
    this.opts.setToken('')
    this.changed()
  }

  private authorized(req: IncomingMessage): boolean {
    const token = this.opts.getToken()
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')
    if (!token || !m) return false
    const a = Buffer.from(m[1])
    const b = Buffer.from(token)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      send(res, 200, await this.route(req))
    } catch (e) {
      send(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message })
    }
  }

  private async route(req: IncomingMessage): Promise<unknown> {
    const host = (req.headers.host ?? '').toLowerCase()
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) throw new HttpError(403, 'Wrong host.')
    const origin = req.headers.origin
    if (origin !== undefined && !EXTENSION_ORIGIN.test(origin)) {
      throw new HttpError(403, "Only the Mike's Shelf browser extension can use this.")
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const query = (k: string) => url.searchParams.get(k) || undefined
    const route = `${req.method} ${url.pathname}`

    if (route === 'GET /connector/ping') {
      return { app: "Mike's Shelf", version: this.opts.version, api: API_VERSION, paired: this.authorized(req) }
    }
    if (route === 'POST /connector/pair') return this.pair(origin)
    if (!this.authorized(req)) throw new HttpError(401, "This browser is not connected to Mike's Shelf yet.")

    const lib = this.opts.library
    switch (route) {
      case 'GET /connector/collections':
        return { collections: collectionTree(lib.store.collections()) }
      case 'POST /connector/save': {
        const body = await readJson(req)
        return saved(await lib.saveWebPage(readCapture(body.page), optionalString(body.collectionId)))
      }
      case 'POST /connector/savePdf': {
        const bytes = await readBytes(req, MAX_FILE)
        return saved(await lib.savePdfFromBrowser(bytes, required(query('url'), 'url'), query('collectionId')))
      }
      case 'POST /connector/attach': {
        const bytes = await readBytes(req, MAX_FILE)
        return { item: itemSummary(lib.attachPdfFromBrowser(required(query('itemId'), 'itemId'), bytes, required(query('url'), 'url'))) }
      }
      case 'POST /connector/findPdf': {
        const body = await readJson(req)
        const item = await lib.attachFreePdf(required(optionalString(body.itemId), 'itemId'))
        if (!item) throw new HttpError(404, 'No free copy was found on arXiv either.')
        return { item: itemSummary(item), source: 'arXiv' }
      }
      case 'POST /connector/move': {
        const body = await readJson(req)
        const itemId = required(optionalString(body.itemId), 'itemId')
        const add = optionalString(body.add)
        const before = lib.store.getItem(itemId)
        // Whether this move put the item in `add`, so a later move knows it may take it out again.
        const added = !!add && !!before && !before.collections.includes(add) && !!lib.store.getCollection(add)
        return { item: itemSummary(lib.moveSavedItem(itemId, add, optionalString(body.remove))), added }
      }
    }
    throw new HttpError(404, 'Not found.')
  }

  private async pair(origin: string | undefined): Promise<{ token: string }> {
    if (!origin) throw new HttpError(403, 'Only the browser extension can connect.')
    if (this.pairing) throw new HttpError(409, "Mike's Shelf is already asking. Look for its window.")
    this.pairing = true
    try {
      if (!(await this.opts.approvePairing(origin))) throw new HttpError(403, "Not allowed in Mike's Shelf.")
      let token = this.opts.getToken()
      if (!token) {
        token = randomBytes(32).toString('hex')
        this.opts.setToken(token)
      }
      this.changed()
      return { token }
    } finally {
      this.pairing = false
    }
  }
}
