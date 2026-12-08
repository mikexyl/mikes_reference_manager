import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Item } from '@shared/types'
import { creatorsShort, itemYear } from '@shared/util'
import type { LibraryState } from '../useLibrary'
import { copyCitations, exportBibtex } from '../citations'
import { shortcut } from '../keys'
import { errorText, Icon, useContextMenu, useToast, type MenuItem } from '../ui'
import { ITEM_DRAG_TYPE, type View } from './Sidebar'

export type SortKey = 'title' | 'creator' | 'year' | 'publication' | 'added'

interface Props {
  items: Item[]
  lib: LibraryState
  view: View
  sort: { key: SortKey; dir: 1 | -1 }
  setSort: (s: { key: SortKey; dir: 1 | -1 }) => void
  selected: Set<string>
  setSelected: (s: Set<string>) => void
  onOpen: (item: Item) => void
  onFilesDropped: (itemId: string, paths: string[]) => void
}

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: 'title', label: 'Title', className: 'col-title' },
  { key: 'creator', label: 'Creator', className: 'col-creator' },
  { key: 'year', label: 'Year', className: 'col-year' },
  { key: 'publication', label: 'Publication', className: 'col-pub' },
  { key: 'added', label: 'Added', className: 'col-added' }
]

function sortValue(item: Item, key: SortKey): string | number {
  const d = item.data
  switch (key) {
    case 'title':
      return (d.title ?? '').replace(/^(the|a|an)\s+/i, '').toLowerCase()
    case 'creator':
      return creatorsShort(d).toLowerCase()
    case 'year':
      return itemYear(d) ?? 0
    case 'publication':
      return (d['container-title'] ?? d['event-title'] ?? d.publisher ?? '').toLowerCase()
    case 'added':
      return item.dateAdded
  }
}

export function ItemTable({ items, lib, view, sort, setSort, selected, setSelected, onOpen, onFilesDropped }: Props) {
  const parentRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | undefined>(undefined)
  const menu = useContextMenu()
  const toast = useToast()
  const [dropRow, setDropRow] = useState<string>()

  const sorted = useMemo(() => {
    const list = [...items]
    list.sort((a, b) => {
      const va = sortValue(a, sort.key)
      const vb = sortValue(b, sort.key)
      if (va < vb) return -sort.dir
      if (va > vb) return sort.dir
      return a.id < b.id ? -1 : 1
    })
    return list
  }, [items, sort])

  const virt = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 30,
    overscan: 12
  })

  const indexOf = (id?: string) => (id ? sorted.findIndex((i) => i.id === id) : -1)

  const click = (e: React.MouseEvent, item: Item) => {
    if (e.shiftKey && anchor.current) {
      const a = indexOf(anchor.current)
      const b = indexOf(item.id)
      if (a >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelected(new Set(sorted.slice(lo, hi + 1).map((i) => i.id)))
        return
      }
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      next.has(item.id) ? next.delete(item.id) : next.add(item.id)
      setSelected(next)
    } else {
      setSelected(new Set([item.id]))
    }
    anchor.current = item.id
  }

  const selectedIds = () => [...selected]

  const trashOrDelete = async () => {
    const ids = selectedIds()
    if (!ids.length) return
    try {
      if (view.kind === 'trash') {
        if (!confirm(`Permanently delete ${ids.length} item${ids.length === 1 ? '' : 's'} and their files? This cannot be undone.`)) return
        await window.api.deletePermanently(ids)
      } else {
        await window.api.setTrashed(ids, true)
      }
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelected(new Set(sorted.map((i) => i.id)))
    } else if (e.key === 'Delete' || (e.key === 'Backspace' && mod)) {
      e.preventDefault()
      void trashOrDelete()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const cur = indexOf(anchor.current)
      const next = Math.max(0, Math.min(sorted.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))
      const item = sorted[next]
      if (!item) return
      if (e.shiftKey && anchor.current) setSelected(new Set([...selected, item.id]))
      else setSelected(new Set([item.id]))
      anchor.current = item.id
      virt.scrollToIndex(next)
    } else if (e.key === 'Enter') {
      const item = sorted[indexOf(anchor.current)]
      if (item) onOpen(item)
    }
  }

  // Keep the anchor valid when the list changes.
  useEffect(() => {
    if (anchor.current && !selected.has(anchor.current)) anchor.current = [...selected][0]
  }, [selected])

  const contextMenu = (e: React.MouseEvent, item: Item) => {
    e.preventDefault()
    let ids = selectedIds()
    if (!selected.has(item.id)) {
      ids = [item.id]
      setSelected(new Set(ids))
      anchor.current = item.id
    }
    const items: MenuItem[] = []
    const pdf = item.attachments.find((a) => a.contentType === 'application/pdf')
    if (ids.length === 1 && pdf) items.push({ label: 'Open PDF', onClick: () => onOpen(item) })
    if (view.kind === 'trash') {
      items.push({ label: 'Restore', onClick: () => void window.api.setTrashed(ids, false) })
      items.push({ separator: true, label: '' })
      items.push({ label: 'Delete permanently…', danger: true, onClick: () => void trashOrDelete() })
    } else {
      const colls = [...lib.collections.values()].sort((a, b) => a.name.localeCompare(b.name))
      items.push({
        label: 'Add to collection',
        children: colls.map((c) => ({ label: c.name, onClick: () => void window.api.addToCollection(ids, c.id) }))
      })
      if (view.kind === 'collection') {
        items.push({ label: 'Remove from this collection', onClick: () => void window.api.removeFromCollection(ids, view.id) })
      }
      if (ids.length === 1) {
        items.push({
          label: 'Update metadata online',
          onClick: async () => {
            try {
              await window.api.refreshMetadata(item.id)
              toast('Metadata updated', 'success')
            } catch (err) {
              toast(errorText(err), 'error')
            }
          }
        })
      }
      items.push({ separator: true, label: '' })
      items.push({ label: 'Copy BibTeX', hint: shortcut('Shift+C'), onClick: () => void copyCitations(ids, 'bibtex', toast) })
      items.push({ label: 'Copy reference', onClick: () => void copyCitations(ids, 'reference', toast) })
      items.push({
        label: 'Export BibTeX…',
        onClick: () => void exportBibtex(ids, ids.length === 1 ? (item.data['citation-key'] ?? 'reference') : 'references', toast)
      })
      items.push({ separator: true, label: '' })
      items.push({
        label: `Move ${ids.length > 1 ? `${ids.length} items ` : ''}to Trash`,
        danger: true,
        onClick: () => void trashOrDelete()
      })
    }
    menu(e, items)
  }

  if (!sorted.length) {
    return <div className="table-empty">{view.kind === 'trash' ? 'The trash is empty.' : 'No items match.'}</div>
  }

  return (
    <div className="table">
      <div className="thead">
        <div className="col-att" />
        {COLUMNS.map((c) => (
          <div
            key={c.key}
            className={`${c.className} th ${sort.key === c.key ? 'sorted' : ''}`}
            onClick={() =>
              setSort({ key: c.key, dir: sort.key === c.key ? (-sort.dir as 1 | -1) : c.key === 'added' || c.key === 'year' ? -1 : 1 })
            }
          >
            {c.label}
            {sort.key === c.key && <span className="sort-arrow">{sort.dir === 1 ? '▲' : '▼'}</span>}
          </div>
        ))}
      </div>
      <div className="tbody" ref={parentRef} tabIndex={0} onKeyDown={onKeyDown}>
        <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
          {virt.getVirtualItems().map((v) => {
            const item = sorted[v.index]
            const d = item.data
            const hasPdf = item.attachments.some((a) => a.contentType === 'application/pdf')
            const notes = item.notes.length
            return (
              <div
                key={item.id}
                className={`tr ${selected.has(item.id) ? 'selected' : ''} ${dropRow === item.id ? 'drop' : ''} ${v.index % 2 ? 'odd' : ''}`}
                style={{ transform: `translateY(${v.start}px)`, height: v.size }}
                onMouseDown={(e) => {
                  // Pressing on part of a multi-selection keeps it, so it can be dragged.
                  if (e.button !== 0) return
                  if (!selected.has(item.id) || e.shiftKey || e.ctrlKey || e.metaKey) click(e, item)
                  else anchor.current = item.id
                }}
                onClick={(e) => {
                  if (selected.size > 1 && selected.has(item.id) && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                    setSelected(new Set([item.id]))
                  }
                }}
                onDoubleClick={() => onOpen(item)}
                onContextMenu={(e) => contextMenu(e, item)}
                draggable
                onDragStart={(e) => {
                  const ids = selected.has(item.id) ? selectedIds() : [item.id]
                  e.dataTransfer.setData(ITEM_DRAG_TYPE, JSON.stringify(ids))
                  e.dataTransfer.effectAllowed = 'copy'
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault()
                    setDropRow(item.id)
                  }
                }}
                onDragLeave={() => setDropRow(undefined)}
                onDrop={(e) => {
                  setDropRow(undefined)
                  if (!e.dataTransfer.types.includes('Files')) return
                  e.preventDefault()
                  ;(e.nativeEvent as DragEvent & { handledByRow?: boolean }).handledByRow = true
                  const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean)
                  if (paths.length) onFilesDropped(item.id, paths)
                }}
              >
                <div className="col-att">
                  {hasPdf ? (
                    <Icon name="pdf" className="att-icon" />
                  ) : item.attachments.length ? (
                    <Icon name="file" className="att-icon dim" />
                  ) : null}
                  {notes > 0 && <span className="note-dot" title={`${notes} note${notes === 1 ? '' : 's'}`} />}
                </div>
                <div className="col-title td" title={d.title}>
                  {d.title || <span className="muted">Untitled</span>}
                </div>
                <div className="col-creator td">{creatorsShort(d)}</div>
                <div className="col-year td">{itemYear(d) ?? ''}</div>
                <div className="col-pub td" title={d['container-title'] ?? d['event-title']}>
                  {d['container-title'] ?? d['event-title'] ?? d.publisher ?? ''}
                </div>
                <div className="col-added td">{item.dateAdded.slice(0, 10)}</div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
