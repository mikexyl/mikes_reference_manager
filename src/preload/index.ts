import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { EVENT_CHANNELS, type Api } from '@shared/api'

function on<T>(channel: string, cb: (v: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, v: T) => cb(v)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const invoke =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(`api:${name}`, ...args)

const INVOKE_METHODS = [
  'getSnapshot',
  'addIdentifier',
  'addFiles',
  'pickFiles',
  'copyCitations',
  'exportBibtex',
  'updateItem',
  'refreshMetadata',
  'setTrashed',
  'deletePermanently',
  'emptyTrash',
  'attachFiles',
  'removeAttachment',
  'openAttachmentExternally',
  'cachedKeys',
  'readPdf',
  'saveAnnotations',
  'saveNote',
  'deleteNote',
  'createCollection',
  'renameCollection',
  'moveCollection',
  'deleteCollection',
  'addToCollection',
  'removeFromCollection',
  'getSettings',
  'updateSettings',
  'setLocation',
  'rcloneInfo',
  'listRemotes',
  'checkRemote',
  'connectRemote',
  'reconnectRemote',
  'cancelAuth',
  'syncNow',
  'getSyncStatus',
  'detectZotero',
  'pickFolder',
  'importZotero',
  'connectorStatus',
  'setConnectorEnabled',
  'disconnectBrowsers',
  'showExtensionFolder',
  'openExternal'
] as const

const api = Object.fromEntries(INVOKE_METHODS.map((m) => [m, invoke(m)])) as unknown as Api
api.pathForFile = (file: File) => webUtils.getPathForFile(file)
api.onDelta = (cb) => on(EVENT_CHANNELS.delta, cb)
api.onSyncStatus = (cb) => on(EVENT_CHANNELS.syncStatus, cb)
api.onAuthLine = (cb) => on(EVENT_CHANNELS.authLine, cb)
api.onImportProgress = (cb) => on(EVENT_CHANNELS.importProgress, cb)
api.onConnectorStatus = (cb) => on(EVENT_CHANNELS.connectorStatus, cb)
api.onOpenSettings = (cb) => on(EVENT_CHANNELS.openSettings, cb)
api.onCitationProgress = (cb) => on(EVENT_CHANNELS.citationProgress, cb)

contextBridge.exposeInMainWorld('api', api)

export type { Api }
