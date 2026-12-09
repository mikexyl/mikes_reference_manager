import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, shell } from 'electron'
import { cpSync, existsSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EVENT_CHANNELS, type Api } from '@shared/api'
import type { CitationExportResult, Item, LibraryRecord } from '@shared/types'
import { connectAccount, reconnectAccount } from './accounts'
import { Citations } from './citations'
import { CONNECTOR_PORT, ConnectorServer } from './connector'
import { Library } from './library'
import { joinRemote, Rclone, resolveRcloneBinary } from './rclone'
import { libraryRoot, SettingsStore } from './settings'
import { LibraryPaths, LibraryState, LibraryStore } from './store'
import { SyncEngine } from './sync'
import { detectZotero, findZoteroDataDir } from './zotero'

// RM_DATA_DIR lets you run separate libraries side by side (and is used by the tests).
// A computer set up before the app was renamed from "Reference Manager" keeps its data
// folder: it may hold changes not yet uploaded, and Chrome loads the extension from it.
const legacyDataDir = join(app.getPath('appData'), 'Reference Manager')
const dataDir =
  process.env.RM_DATA_DIR ||
  (!existsSync(join(app.getPath('userData'), 'settings.json')) && existsSync(join(legacyDataDir, 'settings.json'))
    ? legacyDataDir
    : app.getPath('userData'))
if (dataDir !== app.getPath('userData')) {
  const unused = app.getPath('userData')
  app.setPath('userData', dataDir)
  // Electron creates the default folder at start-up; take it away again (only if empty).
  if (dataDir === legacyDataDir) {
    try {
      rmdirSync(unused)
    } catch {
      /* not there, or not empty */
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void main()
}

async function main(): Promise<void> {
  await app.whenReady()

  const settings = new SettingsStore(dataDir)
  // Packaged builds carry rclone in resources/; in development, `npm run fetch-rclone` puts it in resources/rclone/<os>-<arch>.
  const osName = ({ darwin: 'mac', win32: 'win' } as Record<string, string>)[process.platform] ?? process.platform
  const bundledRclone = app.isPackaged
    ? join(process.resourcesPath, 'rclone')
    : join(app.getAppPath(), 'resources/rclone', `${osName}-${process.arch}`)
  const rclone = new Rclone(
    () => resolveRcloneBinary(settings.get().rclonePath, existsSync(bundledRclone) ? bundledRclone : undefined),
    () => settings.get().rcloneConfig
  )
  const paths = new LibraryPaths(join(dataDir, 'library'))
  const store = new LibraryStore(paths, () => settings.get().deviceId)
  const state = new LibraryState(paths.state)
  const sync = new SyncEngine(
    store,
    state,
    rclone,
    () => libraryRoot(settings.get()),
    () => settings.get().remoteName || 'the cloud folder'
  )
  const library = new Library(store, state, sync)
  const citations = new Citations(join(dataDir, 'cache', 'citations.json'))
  citations.onProgress = (done, total) => send(EVENT_CHANNELS.citationProgress, { done, total })
  const bibtexFor = (ids: string[]) =>
    citations.bibtex(
      ids.map((id) => store.getItem(id)).filter((i): i is Item => !!i),
      {
        useCrossref: settings.get().citeFromCrossref,
        takenKeys: new Set(store.items().flatMap((i) => (i.data['citation-key'] ? [i.data['citation-key']] : []))),
        // Keys are kept once given, so a paper that cites one never breaks.
        saveKey: (item, key) => {
          const current = store.getItem(item.id)
          if (current) library.updateItem(item.id, { data: { ...current.data, 'citation-key': key } })
        }
      }
    )
  const bibtexResult = ({ text: _t, ...r }: Awaited<ReturnType<typeof bibtexFor>>, path?: string): CitationExportResult => ({
    ...r,
    skipped: [],
    path
  })

  let win: BrowserWindow | null = null
  const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload)

  // The browser extension saves papers through a small server on 127.0.0.1.
  // RM_CONNECTOR_PORT moves it, e.g. for a second library or the tests.
  const connector = new ConnectorServer({
    port: Number(process.env.RM_CONNECTOR_PORT) || CONNECTOR_PORT,
    version: app.getVersion(),
    library,
    getToken: () => settings.get().connectorToken,
    setToken: (connectorToken) => void settings.update({ connectorToken }),
    approvePairing: async (origin) => {
      if (win?.isMinimized()) win.restore()
      win?.show()
      win?.focus()
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        buttons: ['Allow', "Don't allow"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        title: 'Connect browser extension',
        message: 'Let your browser save papers to this library?',
        detail: `The Mike's Shelf browser extension (${origin}) is asking to connect. Allow it only if you just clicked Connect in the extension.`
      }
      const r = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
      return r.response === 0
    }
  })
  connector.on('status', (s) => send(EVENT_CHANNELS.connectorStatus, s))

  // Chrome loads an unpacked extension from a folder and keeps reading it there, so
  // it gets a copy in the data folder: the AppImage's own files move on every start.
  // Unpackaged, the main process runs from out/main/, two levels below the repository.
  const bundledExtension = app.isPackaged ? join(process.resourcesPath, 'browser-extension') : join(__dirname, '../../extension')
  const extensionCopy = join(dataDir, 'browser-extension')
  const copyExtension = () => {
    rmSync(extensionCopy, { recursive: true, force: true })
    cpSync(bundledExtension, extensionCopy, { recursive: true })
  }
  const manifestVersion = (dir: string) => {
    try {
      return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version as string
    } catch {
      return undefined
    }
  }
  // Keep a copy made earlier up to date, so the browser picks up a new version when it reloads it.
  if (existsSync(extensionCopy) && existsSync(bundledExtension) && manifestVersion(extensionCopy) !== manifestVersion(bundledExtension)) {
    try {
      copyExtension()
    } catch {
      /* not worth failing start-up over */
    }
  }

  // Batch record changes into one message per tick.
  let pending = new Map<string, LibraryRecord>()
  let flushTimer: NodeJS.Timeout | undefined
  store.on('changed', (records: LibraryRecord[]) => {
    for (const r of records) pending.set(r.id, r)
    flushTimer ??= setTimeout(() => {
      flushTimer = undefined
      const batch = [...pending.values()]
      pending = new Map()
      send(EVENT_CHANNELS.delta, { records: batch })
    }, 30)
  })
  sync.on('status', (s) => send(EVENT_CHANNELS.syncStatus, s))

  let authAbort: AbortController | undefined
  const authLine = (line: string) => {
    if (line.trim()) send(EVENT_CHANNELS.authLine, line)
  }

  type Handlers = Omit<
    Api,
    | 'onDelta'
    | 'onSyncStatus'
    | 'onAuthLine'
    | 'onImportProgress'
    | 'onConnectorStatus'
    | 'onOpenSettings'
    | 'onCitationProgress'
    | 'pathForFile'
  >
  const handlers: Handlers = {
    getSnapshot: async () => store.snapshot(),
    addIdentifier: (input, collectionId) => library.addByIdentifier(input, collectionId),
    addFiles: (filePaths, collectionId) => library.addFiles(filePaths, collectionId),
    pickFiles: async () => {
      const r = await dialog.showOpenDialog(win!, {
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Papers', extensions: ['pdf', 'epub', 'djvu', 'html', 'txt', 'md', 'docx'] },
          { name: 'All files', extensions: ['*'] }
        ]
      })
      return r.canceled ? [] : r.filePaths
    },
    copyCitations: async (ids, format) => {
      if (format === 'reference') {
        const items = ids.map((id) => store.getItem(id)).filter((i): i is Item => !!i)
        const r = await citations.references(items, settings.get().citationStyle)
        // Rich text keeps the style's italics when pasted into Word; plain text for everything else.
        if (r.count) await clipboard.write([new ClipboardItem({ 'text/plain': r.text, 'text/html': r.html })])
        return { count: r.count, fromCrossref: r.count, foundByTitle: 0, skipped: r.skipped, offline: [], keysAdded: 0, duplicateKeys: [] }
      }
      const r = await bibtexFor(ids)
      await clipboard.writeText(r.text)
      return bibtexResult(r)
    },
    exportBibtex: async (ids, fileName) => {
      const safe = fileName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'references'
      const pick = await dialog.showSaveDialog(win!, {
        defaultPath: join(app.getPath('documents'), `${safe}.bib`),
        filters: [{ name: 'BibTeX', extensions: ['bib'] }]
      })
      if (pick.canceled || !pick.filePath)
        return { count: 0, fromCrossref: 0, foundByTitle: 0, skipped: [], offline: [], keysAdded: 0, duplicateKeys: [] }
      const r = await bibtexFor(ids)
      writeFileSync(pick.filePath, r.text)
      return bibtexResult(r, pick.filePath)
    },
    updateItem: async (id, patch) => library.updateItem(id, patch),
    refreshMetadata: (id) => library.refreshMetadata(id),
    setTrashed: async (ids, trashed) => library.setTrashed(ids, trashed),
    deletePermanently: async (ids) => library.deletePermanently(ids),
    emptyTrash: async () => library.emptyTrash(),
    attachFiles: async (itemId, filePaths) => {
      for (const p of filePaths) library.attachFile(itemId, p)
    },
    removeAttachment: async (itemId, attId) => void library.removeAttachment(itemId, attId),
    openAttachmentExternally: async (itemId, attId) => {
      const err = await shell.openPath(await library.attachmentPath(itemId, attId))
      if (err) throw new Error(err)
    },
    cachedKeys: async (keys) => keys.filter((k) => library.isCached(k)),
    readPdf: (itemId, attId) => library.readPdf(itemId, attId),
    saveAnnotations: async (itemId, attId, annotations) => void library.saveAnnotations(itemId, attId, annotations),
    saveNote: async (itemId, note) => void library.saveNote(itemId, note),
    deleteNote: async (itemId, noteId) => void library.deleteNote(itemId, noteId),
    createCollection: async (name, parentId) => library.createCollection(name, parentId),
    renameCollection: async (id, name) => void library.renameCollection(id, name),
    moveCollection: async (id, parentId) => void library.moveCollection(id, parentId),
    deleteCollection: async (id) => library.deleteCollection(id),
    addToCollection: async (itemIds, collectionId) => library.addToCollection(itemIds, collectionId),
    removeFromCollection: async (itemIds, collectionId) => library.removeFromCollection(itemIds, collectionId),
    getSettings: async () => settings.get(),
    updateSettings: async (patch) => {
      const s = settings.update(patch)
      sync.startAuto(s.autoSyncMinutes)
      return s
    },
    setLocation: async (remoteName, remotePath, copyFromOld) => {
      const oldRoot = libraryRoot(settings.get())
      const newRoot = libraryRoot({ remoteName, remotePath })
      if (oldRoot && newRoot && oldRoot !== newRoot && copyFromOld) {
        // Bring the files across first; the records are re-uploaded by the next sync.
        await rclone.copy(joinRemote(oldRoot, 'files'), joinRemote(newRoot, 'files'), { transfers: 4 })
      }
      settings.update({ remoteName, remotePath })
      await sync.sync()
    },
    rcloneInfo: () => rclone.info(),
    listRemotes: () => rclone.listRemotes(),
    checkRemote: (remoteName, remotePath) => rclone.check(libraryRoot({ remoteName, remotePath }) || '.'),
    connectRemote: async (type, name) => {
      authAbort = new AbortController()
      await connectAccount(rclone, type, name, authLine, authAbort.signal)
    },
    reconnectRemote: async (name) => {
      authAbort = new AbortController()
      await reconnectAccount(rclone, name, authLine, authAbort.signal)
      if (sync.status.state === 'reconnect') void sync.sync()
    },
    cancelAuth: async () => authAbort?.abort(),
    syncNow: () => sync.sync(),
    getSyncStatus: async () => sync.status,
    detectZotero: async (dir) => detectZotero(dir || findZoteroDataDir()),
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
      return r.canceled ? undefined : r.filePaths[0]
    },
    importZotero: (opts) => library.importZotero(opts, (p) => send(EVENT_CHANNELS.importProgress, p)),
    connectorStatus: async () => connector.status,
    setConnectorEnabled: async (enabled) => {
      settings.update({ connectorEnabled: enabled })
      await (enabled ? connector.start() : connector.stop())
      return connector.status
    },
    disconnectBrowsers: async () => {
      connector.disconnect()
      return connector.status
    },
    showExtensionFolder: async () => {
      if (!existsSync(bundledExtension)) throw new Error(`The extension is missing from this copy of the app (${bundledExtension}).`)
      copyExtension()
      void shell.openPath(extensionCopy)
      return extensionCopy
    },
    openExternal: async (url) => {
      if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
    }
  }

  for (const [name, fn] of Object.entries(handlers)) {
    ipcMain.handle(`api:${name}`, async (_e, ...args: unknown[]) => {
      try {
        return await (fn as (...a: unknown[]) => unknown)(...args)
      } catch (e) {
        // Send a clean message; Electron would otherwise prefix it with the channel name.
        throw new Error((e as Error).message)
      }
    })
  }

  const isMac = process.platform === 'darwin'
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      // macOS keeps Settings… in the app menu; elsewhere the gear button and Ctrl+, open it.
      ...(isMac
        ? [
            {
              label: app.name,
              submenu: [
                { role: 'about' as const },
                { type: 'separator' as const },
                {
                  label: 'Settings…',
                  accelerator: 'Cmd+,',
                  click: () => send(EVENT_CHANNELS.openSettings, null)
                },
                { type: 'separator' as const },
                { role: 'services' as const },
                { type: 'separator' as const },
                { role: 'hide' as const },
                { role: 'hideOthers' as const },
                { role: 'unhide' as const },
                { type: 'separator' as const },
                { role: 'quit' as const }
              ]
            }
          ]
        : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' }
    ])
  )

  function createWindow(): void {
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 900,
      minHeight: 560,
      show: false,
      title: "Mike's Shelf",
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    win.once('ready-to-show', () => win?.show())
    win.on('closed', () => (win = null))
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (e, url) => {
      if (url !== win?.webContents.getURL()) e.preventDefault()
    })
    if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
    else void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  createWindow()
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
  app.on('before-quit', () => {
    void connector.stop()
    sync.stop()
    rclone.killAll()
    state.flush()
  })

  if (settings.get().connectorEnabled) void connector.start()
  sync.startAuto(settings.get().autoSyncMinutes)
  if (libraryRoot(settings.get())) setTimeout(() => void sync.sync(), 1500)
}
