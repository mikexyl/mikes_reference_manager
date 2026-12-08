import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { EVENT_CHANNELS, type Api } from '@shared/api'
import type { LibraryRecord } from '@shared/types'
import { connectAccount, reconnectAccount } from './accounts'
import { Library } from './library'
import { joinRemote, Rclone, resolveRcloneBinary } from './rclone'
import { libraryRoot, SettingsStore } from './settings'
import { LibraryPaths, LibraryState, LibraryStore } from './store'
import { SyncEngine } from './sync'
import { detectZotero, findZoteroDataDir } from './zotero'

// RM_DATA_DIR lets you run separate libraries side by side (and is used by the tests).
const dataDir = process.env.RM_DATA_DIR || app.getPath('userData')
if (process.env.RM_DATA_DIR) app.setPath('userData', dataDir)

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

  let win: BrowserWindow | null = null
  const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload)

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

  type Handlers = Omit<Api, 'onDelta' | 'onSyncStatus' | 'onAuthLine' | 'onImportProgress' | 'pathForFile'>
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
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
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
      title: 'Reference Manager',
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
    sync.stop()
    rclone.killAll()
    state.flush()
  })

  sync.startAuto(settings.get().autoSyncMinutes)
  if (libraryRoot(settings.get())) setTimeout(() => void sync.sync(), 1500)
}
