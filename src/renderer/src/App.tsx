import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AddResult, Item } from '@shared/types'
import { searchText } from '@shared/util'
import { ItemDetail } from './components/ItemDetail'
import { ItemTable, type SortKey } from './components/ItemTable'
import { Reader } from './components/Reader'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar, type View } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { collectionSubtree, useLibrary, useSyncStatus } from './useLibrary'
import { ContextMenuProvider, errorText, Icon, ToastProvider, useToast } from './ui'
import { copyCitations } from './citations'
import { shortcut } from './keys'

export interface ReaderTab {
  key: string
  itemId: string
  attId: string
  title: string
}

export default function App() {
  return (
    <ToastProvider>
      <ContextMenuProvider>
        <Shell />
      </ContextMenuProvider>
    </ToastProvider>
  )
}

function Shell() {
  const lib = useLibrary()
  const status = useSyncStatus()
  const toast = useToast()
  const [view, setView] = useState<View>({ kind: 'all' })
  const [tagFilter, setTagFilter] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'added', dir: -1 })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const [tabs, setTabs] = useState<ReaderTab[]>([])
  const [activeTab, setActiveTab] = useState<string>('library')
  const [showSettings, setShowSettings] = useState<false | 'cloud' | 'import' | 'general'>(false)
  const [identifier, setIdentifier] = useState('')
  const [adding, setAdding] = useState(false)
  const [dragging, setDragging] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const searchIndex = useMemo(() => {
    const m = new Map<string, string>()
    for (const it of lib.items.values()) m.set(it.id, searchText(it))
    return m
  }, [lib.items])

  // Items in the current view before tag and text filters (used for the tag list).
  const viewItems = useMemo(() => {
    const all = [...lib.items.values()]
    switch (view.kind) {
      case 'all':
        return all.filter((i) => !i.trashed)
      case 'unfiled':
        return all.filter((i) => !i.trashed && i.collections.every((c) => !lib.collections.has(c)))
      case 'trash':
        return all.filter((i) => i.trashed)
      case 'collection': {
        const ids = collectionSubtree(lib.collections, view.id)
        return all.filter((i) => !i.trashed && i.collections.some((c) => ids.has(c)))
      }
    }
  }, [lib.items, lib.collections, view])

  const visibleItems = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    return viewItems.filter((i) => tagFilter.every((t) => i.tags.includes(t)) && terms.every((t) => searchIndex.get(i.id)?.includes(t)))
  }, [viewItems, tagFilter, query, searchIndex])

  // Drop selections that are no longer visible.
  useEffect(() => {
    setSelected((s) => {
      const visible = new Set(visibleItems.map((i) => i.id))
      const next = new Set([...s].filter((id) => visible.has(id)))
      return next.size === s.size ? s : next
    })
  }, [visibleItems])

  const collectionForAdd = view.kind === 'collection' ? view.id : undefined

  const reportAdds = useCallback(
    (results: AddResult[]) => {
      const added = results.filter((r) => r.item).map((r) => r.item!)
      const existing = results.filter((r) => r.existing).map((r) => r.existing!)
      results.filter((r) => r.error).forEach((r) => toast(r.error!, 'error'))
      if (added.length) toast(added.length === 1 ? `Added "${added[0].data.title ?? 'item'}"` : `Added ${added.length} items`, 'success')
      if (existing.length)
        toast(
          existing.length === 1 ? `Already in your library: "${existing[0].data.title}"` : `${existing.length} were already in your library`
        )
      const focus = [...added, ...existing]
      if (focus.length) {
        if (view.kind === 'trash') setView({ kind: 'all' })
        setSelected(new Set(focus.map((i) => i.id)))
      }
    },
    [toast, view.kind]
  )

  const addIdentifier = async () => {
    const v = identifier.trim()
    if (!v) return
    setAdding(true)
    try {
      const r = await window.api.addIdentifier(v, collectionForAdd)
      reportAdds([r])
      if (!r.error) setIdentifier('')
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setAdding(false)
    }
  }

  const addFiles = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return
      setAdding(true)
      toast(`Reading ${paths.length} file${paths.length === 1 ? '' : 's'}…`)
      try {
        reportAdds(await window.api.addFiles(paths, collectionForAdd))
      } catch (e) {
        toast(errorText(e), 'error')
      } finally {
        setAdding(false)
      }
    },
    [collectionForAdd, reportAdds, toast]
  )

  const openReader = useCallback(
    (item: Item, attId?: string) => {
      const att = attId ? item.attachments.find((a) => a.id === attId) : item.attachments.find((a) => a.contentType === 'application/pdf')
      if (!att) {
        toast('This item has no PDF.', 'info')
        return
      }
      if (att.contentType !== 'application/pdf') {
        window.api.openAttachmentExternally(item.id, att.id).catch((e) => toast(errorText(e), 'error'))
        return
      }
      const key = `${item.id}:${att.id}`
      setTabs((t) =>
        t.some((x) => x.key === key) ? t : [...t, { key, itemId: item.id, attId: att.id, title: item.data.title || att.title }]
      )
      setActiveTab(key)
    },
    [toast]
  )

  const closeTab = (key: string) => {
    setTabs((t) => t.filter((x) => x.key !== key))
    setActiveTab((a) => (a === key ? 'library' : a))
  }

  // Close tabs of items that disappeared (deleted elsewhere).
  useEffect(() => {
    if (!lib.loaded) return
    setTabs((t) => {
      const next = t.filter((x) => lib.items.get(x.itemId)?.attachments.some((a) => a.id === x.attId))
      return next.length === t.length ? t : next
    })
  }, [lib.items, lib.loaded])
  useEffect(() => {
    if (activeTab !== 'library' && !tabs.some((t) => t.key === activeTab)) setActiveTab('library')
  }, [tabs, activeTab])

  // Global shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'f' && activeTab === 'library') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      } else if (mod && e.key.toLowerCase() === 'w' && activeTab !== 'library') {
        e.preventDefault()
        closeTab(activeTab)
      } else if (mod && e.key === ',') {
        e.preventDefault()
        setShowSettings('general')
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'c' && activeTab === 'library') {
        // Like Zotero's Quick Copy: the selected items' BibTeX, unless a text field has focus.
        if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
        e.preventDefault()
        void copyCitations([...selectedRef.current], 'bibtex', toast)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeTab])
  useEffect(() => window.api.onOpenSettings(() => setShowSettings('general')), [])

  // Dropping files anywhere adds them (dropping on an item row attaches instead; see ItemTable).
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setDragging(true)
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      depth = 0
      setDragging(false)
      if (!hasFiles(e)) return
      e.preventDefault()
      if ((e as DragEvent & { handledByRow?: boolean }).handledByRow) return
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.api.pathForFile(f)).filter(Boolean)
      void addFiles(paths)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [addFiles])

  const selectedItems = useMemo(() => [...selected].map((id) => lib.items.get(id)).filter((i): i is Item => !!i), [selected, lib.items])

  const firstRun = lib.loaded && lib.items.size === 0 && lib.collections.size === 0

  return (
    <div className="app">
      <header className="toolbar">
        <div className="tabs">
          <button className={`tab ${activeTab === 'library' ? 'active' : ''}`} onClick={() => setActiveTab('library')}>
            <Icon name="library" /> Library
          </button>
          {tabs.map((t) => (
            <div
              key={t.key}
              className={`tab reader-tab ${activeTab === t.key ? 'active' : ''}`}
              onClick={() => setActiveTab(t.key)}
              onAuxClick={(e) => e.button === 1 && closeTab(t.key)}
              title={t.title}
            >
              <Icon name="pdf" />
              <span className="tab-title">{t.title}</span>
              <button
                className="tab-close"
                onClick={(e) => {
                  e.stopPropagation()
                  closeTab(t.key)
                }}
                title={`Close (${shortcut('W')})`}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
        </div>
        <div className="toolbar-right">
          <button className="icon-btn" title={`Settings (${shortcut(',')})`} onClick={() => setShowSettings('general')}>
            <Icon name="settings" />
          </button>
        </div>
      </header>

      <div className="workspace" style={{ display: activeTab === 'library' ? 'flex' : 'none' }}>
        <Sidebar
          lib={lib}
          view={view}
          setView={(v) => {
            setView(v)
            setTagFilter([])
          }}
          viewItems={viewItems}
          tagFilter={tagFilter}
          setTagFilter={setTagFilter}
        />
        <section className="center">
          <div className="center-bar">
            <div className="add-box">
              <Icon name="plus" />
              <input
                placeholder="Add by DOI, arXiv ID, ISBN, URL or title…"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void addIdentifier()}
                disabled={adding}
              />
              {adding && <span className="spinner" />}
            </div>
            <button className="btn" onClick={async () => void addFiles(await window.api.pickFiles())} disabled={adding}>
              <Icon name="file" /> Add files
            </button>
            <div className="search-box">
              <Icon name="search" />
              <input ref={searchRef} placeholder={`Search (${shortcut('F')})`} value={query} onChange={(e) => setQuery(e.target.value)} />
              {query && (
                <button className="icon-btn small" onClick={() => setQuery('')}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          </div>
          {firstRun ? (
            <Welcome onSettings={setShowSettings} />
          ) : (
            <ItemTable
              items={visibleItems}
              lib={lib}
              view={view}
              sort={sort}
              setSort={setSort}
              selected={selected}
              setSelected={setSelected}
              onOpen={openReader}
              onFilesDropped={async (itemId, paths) => {
                try {
                  await window.api.attachFiles(itemId, paths)
                  toast(`Attached ${paths.length} file${paths.length === 1 ? '' : 's'}`, 'success')
                } catch (e) {
                  toast(errorText(e), 'error')
                }
              }}
            />
          )}
        </section>
        <ItemDetail items={selectedItems} lib={lib} view={view} onOpen={openReader} />
      </div>

      {tabs.map((t) => (
        <div key={t.key} className="reader-host" style={{ display: activeTab === t.key ? 'flex' : 'none' }}>
          <Reader tab={t} item={lib.items.get(t.itemId)} active={activeTab === t.key} />
        </div>
      ))}

      <StatusBar status={status} count={visibleItems.length} total={lib.items.size} onOpenSettings={() => setShowSettings('cloud')} />

      {dragging && (
        <div className="drop-overlay">
          <div>Drop files to add them{view.kind === 'collection' ? ' to this collection' : ''}, or onto an item to attach</div>
        </div>
      )}
      {showSettings && <SettingsDialog initialTab={showSettings} onClose={() => setShowSettings(false)} />}
    </div>
  )
}

function Welcome({ onSettings }: { onSettings: (tab: 'cloud' | 'import') => void }) {
  return (
    <div className="welcome">
      <h1>Your library is empty</h1>
      <p>Add papers by pasting a DOI, arXiv ID or title above, or drop PDFs anywhere in this window.</p>
      <div className="welcome-actions">
        <button className="btn primary" onClick={() => onSettings('cloud')}>
          <Icon name="cloud" /> Choose a cloud folder
        </button>
        <button className="btn" onClick={() => onSettings('import')}>
          <Icon name="inbox" /> Import from Zotero
        </button>
      </div>
      <p className="muted">
        Your library and PDFs are stored in your own Google Drive, OneDrive or Dropbox through rclone, so every computer you use sees the
        same library.
      </p>
    </div>
  )
}
