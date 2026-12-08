// Data model shared by the main process, the renderer and the sync engine.
//
// The library is a set of records. Each record is stored as one JSON file
// (`meta/<id>.json`) in the cloud folder, so two computers only conflict when
// they edit the same item, and then the most recent edit wins.

export type ItemType =
  | 'article-journal'
  | 'paper-conference'
  | 'article'
  | 'book'
  | 'chapter'
  | 'thesis'
  | 'report'
  | 'webpage'
  | 'software'
  | 'dataset'
  | 'patent'
  | 'manuscript'
  | 'speech'
  | 'article-magazine'
  | 'article-newspaper'
  | 'entry-encyclopedia'
  | 'post-weblog'
  | 'standard'
  | 'document'

export const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  'article-journal': 'Journal article',
  'paper-conference': 'Conference paper',
  article: 'Preprint',
  book: 'Book',
  chapter: 'Book chapter',
  thesis: 'Thesis',
  report: 'Report',
  webpage: 'Web page',
  software: 'Software',
  dataset: 'Dataset',
  patent: 'Patent',
  manuscript: 'Manuscript',
  speech: 'Presentation',
  'article-magazine': 'Magazine article',
  'article-newspaper': 'Newspaper article',
  'entry-encyclopedia': 'Encyclopedia entry',
  'post-weblog': 'Blog post',
  standard: 'Standard',
  document: 'Document'
}

/** A person: either family/given names or a single literal name (e.g. an organization). */
export interface Creator {
  family?: string
  given?: string
  literal?: string
}

export interface DateValue {
  /** CSL style: [[year, month?, day?]] */
  'date-parts': number[][]
  raw?: string
}

/** Bibliographic fields, using CSL-JSON names so citation tools can read them directly. */
export interface ItemData {
  type: ItemType
  title?: string
  author?: Creator[]
  editor?: Creator[]
  contributor?: Creator[]
  'container-title'?: string
  'container-title-short'?: string
  'collection-title'?: string
  'event-title'?: string
  publisher?: string
  'publisher-place'?: string
  issued?: DateValue
  accessed?: DateValue
  volume?: string
  issue?: string
  page?: string
  number?: string
  edition?: string
  'number-of-pages'?: string
  DOI?: string
  URL?: string
  ISBN?: string
  ISSN?: string
  abstract?: string
  language?: string
  /** Free-form extra information (Zotero's "Extra" field). */
  note?: string
  'citation-key'?: string
  /** arXiv identifier without version, e.g. 2101.00001 */
  arxiv?: string
}

export type AnnotationType = 'highlight' | 'underline' | 'note' | 'ink'

/**
 * Annotation geometry is in PDF user-space points of the page (origin at the
 * bottom-left), the same convention Zotero uses, so imported annotations land
 * in the right place.
 */
export interface Annotation {
  id: string
  type: AnnotationType
  /** 0-based page index */
  page: number
  rects?: number[][]
  paths?: number[][]
  width?: number
  text?: string
  comment?: string
  color: string
  created: string
  modified: string
}

export interface Attachment {
  id: string
  /** Name shown to the user. */
  title: string
  /** File name inside the library's `files/` folder (unique per attachment). */
  key: string
  contentType: string
  size: number
  added: string
  annotations: Annotation[]
}

export interface Note {
  id: string
  /** Sanitized HTML. */
  html: string
  created: string
  modified: string
}

interface BaseRecord {
  id: string
  dateAdded: string
  dateModified: string
  /** Device id of the last writer; breaks ties between equal timestamps. */
  modifiedBy: string
  /** Permanently deleted (tombstone kept so the deletion syncs). */
  deleted?: boolean
}

export interface Item extends BaseRecord {
  kind: 'item'
  data: ItemData
  tags: string[]
  collections: string[]
  attachments: Attachment[]
  notes: Note[]
  /** In the trash (can be restored). */
  trashed?: boolean
  /** Key of the Zotero item this was imported from, to avoid importing twice. */
  zoteroKey?: string
}

export interface Collection extends BaseRecord {
  kind: 'collection'
  name: string
  parentId?: string
  zoteroKey?: string
}

export type LibraryRecord = Item | Collection

export interface LibrarySnapshot {
  items: Item[]
  collections: Collection[]
}

/** Changed records pushed to the renderer; deleted ones have `deleted: true`. */
export interface LibraryDelta {
  records: LibraryRecord[]
}

// ---------- Settings, sync and accounts ----------

export interface Settings {
  /** rclone remote name without the colon, e.g. "googledrive". Empty = a local folder path. */
  remoteName: string
  /** Folder inside the remote that holds the library. */
  remotePath: string
  /** Explicit rclone binary; empty = bundled copy, then PATH. */
  rclonePath: string
  /** Explicit rclone config file; empty = rclone's default. */
  rcloneConfig: string
  autoSyncMinutes: number
  deviceId: string
  deviceName: string
  /** Let the browser extension save papers into this library. */
  connectorEnabled: boolean
  /** Secret a connected browser extension sends with each request. Empty = no browser connected. */
  connectorToken: string
  /** CSL style id for formatted references (see CITATION_STYLES). */
  citationStyle: string
  /** Cite items that have a DOI from Crossref's record instead of the library's copy. */
  citeFromCrossref: boolean
}

/** Styles offered for formatted references; ids are CSL style names Crossref's formatter knows. */
export const CITATION_STYLES: { id: string; label: string; numeric: boolean }[] = [
  { id: 'ieee', label: 'IEEE', numeric: true },
  { id: 'apa', label: 'APA (7th edition)', numeric: false },
  { id: 'chicago-author-date', label: 'Chicago (author-date)', numeric: false },
  { id: 'harvard-cite-them-right', label: 'Harvard', numeric: false },
  { id: 'modern-language-association', label: 'MLA', numeric: false },
  { id: 'vancouver', label: 'Vancouver', numeric: true },
  { id: 'nature', label: 'Nature', numeric: true },
  { id: 'association-for-computing-machinery', label: 'ACM', numeric: true }
]

export interface CitationExportResult {
  count: number
  /** Items cited from Crossref's (or another DOI registry's) record. */
  fromCrossref: number
  /** Of those, items without a DOI found on Crossref by their exact title. */
  foundByTitle: number
  /** Items left out (formatted references need a DOI) or cited from the library because Crossref could not be reached. */
  skipped: string[]
  offline: string[]
  keysAdded: number
  duplicateKeys: string[]
  /** Where the file was saved; undefined when the save dialog was cancelled. */
  path?: string
}

/** The local server the browser extension talks to. */
export interface ConnectorStatus {
  enabled: boolean
  listening: boolean
  /** http://127.0.0.1:<port> */
  port: number
  /** A browser extension has been allowed to save to this library. */
  paired: boolean
  error?: string
}

export type SyncState = 'disabled' | 'idle' | 'syncing' | 'error' | 'reconnect'

export interface SyncStatus {
  state: SyncState
  message?: string
  lastSync?: string
  /** Files waiting to be uploaded. */
  pendingFiles: number
  /** Records waiting to be uploaded. */
  pendingRecords: number
  progress?: { label: string; done: number; total: number }
}

export type ProviderType = 'drive' | 'onedrive' | 'dropbox'

export const PROVIDER_LABELS: Record<ProviderType, string> = {
  drive: 'Google Drive',
  onedrive: 'OneDrive',
  dropbox: 'Dropbox'
}

export interface RemoteInfo {
  name: string
  type: string
}

export interface RemoteCheck {
  ok: boolean
  needsReconnect?: boolean
  message?: string
}

export interface RcloneInfo {
  found: boolean
  path: string
  version?: string
  error?: string
}

// ---------- Adding items ----------

export interface AddResult {
  item?: Item
  /** Set when the identifier matched an item already in the library. */
  existing?: Item
  error?: string
}

export interface ZoteroDetect {
  found: boolean
  dataDir?: string
  items?: number
  pdfs?: number
  collections?: number
  error?: string
}

export interface ZoteroImportOptions {
  dataDir: string
  includeFiles: boolean
  includeSnapshots: boolean
  includeAnnotations: boolean
  includeNotes: boolean
}

export interface ZoteroImportResult {
  items: number
  collections: number
  files: number
  annotations: number
  skippedExisting: number
  missingFiles: number
  warnings: string[]
}

export interface ImportProgress {
  label: string
  done: number
  total: number
}

export interface PdfPayload {
  data: Uint8Array
  title: string
}
