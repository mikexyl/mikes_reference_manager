import type {
  AddResult,
  Annotation,
  CitationExportResult,
  Collection,
  ConnectorStatus,
  ImportProgress,
  Item,
  LibraryDelta,
  LibrarySnapshot,
  PdfPayload,
  ProviderType,
  RcloneInfo,
  RemoteCheck,
  RemoteInfo,
  Settings,
  SyncStatus,
  ZoteroDetect,
  ZoteroImportOptions,
  ZoteroImportResult
} from './types'

/** Everything the renderer can ask the main process to do (exposed as `window.api`). */
export interface Api {
  // library
  getSnapshot(): Promise<LibrarySnapshot>
  onDelta(cb: (delta: LibraryDelta) => void): () => void
  addIdentifier(input: string, collectionId?: string): Promise<AddResult>
  addFiles(paths: string[], collectionId?: string): Promise<AddResult[]>
  pickFiles(): Promise<string[]>
  /** Copies the items' BibTeX, or formatted references in the chosen style, to the clipboard. */
  copyCitations(itemIds: string[], format: 'bibtex' | 'reference'): Promise<CitationExportResult>
  /** Asks where to save, then writes the items' BibTeX there. `fileName` is the suggested name, without .bib. */
  exportBibtex(itemIds: string[], fileName: string): Promise<CitationExportResult>
  /** Real path of a file dropped onto the window. */
  pathForFile(file: File): string
  updateItem(id: string, patch: Partial<Item>): Promise<Item>
  refreshMetadata(id: string): Promise<Item>
  setTrashed(ids: string[], trashed: boolean): Promise<void>
  deletePermanently(ids: string[]): Promise<void>
  emptyTrash(): Promise<void>

  // attachments, annotations, notes
  attachFiles(itemId: string, paths: string[]): Promise<void>
  removeAttachment(itemId: string, attId: string): Promise<void>
  openAttachmentExternally(itemId: string, attId: string): Promise<void>
  cachedKeys(keys: string[]): Promise<string[]>
  readPdf(itemId: string, attId: string): Promise<PdfPayload>
  saveAnnotations(itemId: string, attId: string, annotations: Annotation[]): Promise<void>
  saveNote(itemId: string, note: { id?: string; html: string }): Promise<void>
  deleteNote(itemId: string, noteId: string): Promise<void>

  // collections
  createCollection(name: string, parentId?: string): Promise<Collection>
  renameCollection(id: string, name: string): Promise<void>
  moveCollection(id: string, parentId?: string): Promise<void>
  deleteCollection(id: string): Promise<void>
  addToCollection(itemIds: string[], collectionId: string): Promise<void>
  removeFromCollection(itemIds: string[], collectionId: string): Promise<void>

  // settings, cloud and sync
  getSettings(): Promise<Settings>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  setLocation(remoteName: string, remotePath: string, copyFromOld: boolean): Promise<void>
  rcloneInfo(): Promise<RcloneInfo>
  listRemotes(): Promise<RemoteInfo[]>
  checkRemote(remoteName: string, remotePath: string): Promise<RemoteCheck>
  connectRemote(type: ProviderType, name: string): Promise<void>
  reconnectRemote(name: string): Promise<void>
  cancelAuth(): Promise<void>
  onAuthLine(cb: (line: string) => void): () => void
  syncNow(): Promise<void>
  getSyncStatus(): Promise<SyncStatus>
  onSyncStatus(cb: (s: SyncStatus) => void): () => void

  // Zotero import
  detectZotero(dataDir?: string): Promise<ZoteroDetect>
  pickFolder(): Promise<string | undefined>
  importZotero(opts: ZoteroImportOptions): Promise<ZoteroImportResult>
  onImportProgress(cb: (p: ImportProgress) => void): () => void

  // browser extension
  connectorStatus(): Promise<ConnectorStatus>
  setConnectorEnabled(enabled: boolean): Promise<ConnectorStatus>
  /** Forgets every connected browser; each has to be allowed again. */
  disconnectBrowsers(): Promise<ConnectorStatus>
  /** Copies the extension to a folder that stays put, opens it, and returns its path. */
  showExtensionFolder(): Promise<string>
  onConnectorStatus(cb: (s: ConnectorStatus) => void): () => void
  /** Progress while citations are prepared (records fetched from Crossref). */
  onCitationProgress(cb: (p: { done: number; total: number }) => void): () => void
  /** The app menu's Settings… item (macOS). */
  onOpenSettings(cb: () => void): () => void

  openExternal(url: string): Promise<void>
}

/** Channel names: one per Api method, `invoke`-style unless listed in EVENT_CHANNELS. */
export const EVENT_CHANNELS = {
  delta: 'event:delta',
  syncStatus: 'event:syncStatus',
  authLine: 'event:authLine',
  importProgress: 'event:importProgress',
  connectorStatus: 'event:connectorStatus',
  openSettings: 'event:openSettings',
  citationProgress: 'event:citationProgress'
} as const
