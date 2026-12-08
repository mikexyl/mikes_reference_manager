import { useMemo, useState } from 'react'
import type { Item } from '@shared/types'
import { type CollectionNode, type LibraryState, useCollectionTree, collectionSubtree } from '../useLibrary'
import { exportBibtex } from '../citations'
import { errorText, Icon, useContextMenu, useToast } from '../ui'

export type View = { kind: 'all' } | { kind: 'unfiled' } | { kind: 'trash' } | { kind: 'collection'; id: string }

export const ITEM_DRAG_TYPE = 'application/x-refman-items'
const COLLECTION_DRAG_TYPE = 'application/x-refman-collection'

interface Props {
  lib: LibraryState
  view: View
  setView: (v: View) => void
  viewItems: Item[]
  tagFilter: string[]
  setTagFilter: (t: string[]) => void
}

export function Sidebar({ lib, view, setView, viewItems, tagFilter, setTagFilter }: Props) {
  const tree = useCollectionTree(lib.collections)
  const toast = useToast()
  const menu = useContextMenu()
  const [editing, setEditing] = useState<string>()
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [tagQuery, setTagQuery] = useState('')
  const [dropTarget, setDropTarget] = useState<string>()

  const counts = useMemo(() => {
    let all = 0
    let trash = 0
    for (const i of lib.items.values()) i.trashed ? trash++ : all++
    return { all, trash }
  }, [lib.items])

  const tags = useMemo(() => {
    const m = new Map<string, number>()
    for (const i of viewItems) for (const t of i.tags) m.set(t, (m.get(t) ?? 0) + 1)
    const q = tagQuery.toLowerCase()
    return [...m.entries()]
      .filter(([t]) => !q || t.toLowerCase().includes(q) || tagFilter.includes(t))
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }))
  }, [viewItems, tagQuery, tagFilter])

  const newCollection = async (parentId?: string) => {
    try {
      const c = await window.api.createCollection('New collection', parentId)
      if (parentId) setExpanded((s) => new Set(s).add(parentId))
      setEditing(c.id)
      setView({ kind: 'collection', id: c.id })
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }

  /** Exports the library, or a collection with its subcollections, to a .bib file. */
  const exportItems = (collectionId?: string) => {
    const ids = collectionId ? collectionSubtree(lib.collections, collectionId) : undefined
    const items = [...lib.items.values()].filter((i) => !i.trashed && (!ids || i.collections.some((c) => ids.has(c))))
    const name = collectionId ? (lib.collections.get(collectionId)?.name ?? 'references') : 'library'
    void exportBibtex(
      items.map((i) => i.id),
      name,
      toast
    )
  }

  const isActive = (v: View) => v.kind === view.kind && (v.kind !== 'collection' || (view.kind === 'collection' && view.id === v.id))

  const onDropItems = async (e: React.DragEvent, collectionId: string) => {
    setDropTarget(undefined)
    const items = e.dataTransfer.getData(ITEM_DRAG_TYPE)
    const coll = e.dataTransfer.getData(COLLECTION_DRAG_TYPE)
    e.preventDefault()
    try {
      if (items) {
        const ids: string[] = JSON.parse(items)
        await window.api.addToCollection(ids, collectionId)
        toast(`Added ${ids.length} item${ids.length === 1 ? '' : 's'} to "${lib.collections.get(collectionId)?.name}"`, 'success')
      } else if (coll && coll !== collectionId) {
        if (collectionSubtree(lib.collections, coll).has(collectionId)) return
        await window.api.moveCollection(coll, collectionId)
        setExpanded((s) => new Set(s).add(collectionId))
      }
    } catch (err) {
      toast(errorText(err), 'error')
    }
  }

  return (
    <nav className="sidebar">
      <div className="side-top">
        <div className="side-section">
          <SideRow
            icon="library"
            label="My Library"
            count={counts.all}
            active={isActive({ kind: 'all' })}
            onClick={() => setView({ kind: 'all' })}
            onContextMenu={(e) => {
              e.preventDefault()
              menu(e, [{ label: 'Export library to BibTeX…', onClick: () => exportItems() }])
            }}
          />
          <SideRow icon="inbox" label="Unfiled" active={isActive({ kind: 'unfiled' })} onClick={() => setView({ kind: 'unfiled' })} />
        </div>

        <div className="side-heading">
          <span>Collections</span>
          <button className="icon-btn small" title="New collection" onClick={() => void newCollection()}>
            <Icon name="plus" size={14} />
          </button>
        </div>
        <div
          className={`side-section collections ${dropTarget === '__root' ? 'drop-root' : ''}`}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(COLLECTION_DRAG_TYPE)) {
              e.preventDefault()
              setDropTarget('__root')
            }
          }}
          onDragLeave={() => setDropTarget(undefined)}
          onDrop={async (e) => {
            const coll = e.dataTransfer.getData(COLLECTION_DRAG_TYPE)
            setDropTarget(undefined)
            if (coll && e.target === e.currentTarget) await window.api.moveCollection(coll, undefined)
          }}
        >
          {tree.length === 0 && <div className="side-empty">No collections yet</div>}
          {tree.map((n) => (
            <CollectionRow
              key={n.collection.id}
              node={n}
              depth={0}
              isActive={(id) => isActive({ kind: 'collection', id })}
              onSelect={(id) => setView({ kind: 'collection', id })}
              expanded={expanded}
              toggle={(id) =>
                setExpanded((s) => {
                  const next = new Set(s)
                  next.has(id) ? next.delete(id) : next.add(id)
                  return next
                })
              }
              editing={editing}
              setEditing={setEditing}
              onNewSub={(id) => void newCollection(id)}
              onExport={exportItems}
              onDelete={async (id) => {
                const name = lib.collections.get(id)?.name
                if (!confirm(`Delete collection "${name}" and its subcollections? Items stay in your library.`)) return
                if (view.kind === 'collection' && collectionSubtree(lib.collections, id).has(view.id)) setView({ kind: 'all' })
                await window.api.deleteCollection(id)
              }}
              dropTarget={dropTarget}
              setDropTarget={setDropTarget}
              onDrop={onDropItems}
            />
          ))}
        </div>

        <div className="side-section">
          <SideRow
            icon="trash"
            label="Trash"
            count={counts.trash || undefined}
            active={isActive({ kind: 'trash' })}
            onClick={() => setView({ kind: 'trash' })}
          />
        </div>
      </div>

      <div className="side-tags">
        <div className="side-heading">
          <span>Tags</span>
          {tagFilter.length > 0 && (
            <button className="link-btn" onClick={() => setTagFilter([])}>
              Clear
            </button>
          )}
        </div>
        <div className="tag-filter">
          <input placeholder="Filter tags" value={tagQuery} onChange={(e) => setTagQuery(e.target.value)} />
        </div>
        <div className="tag-cloud">
          {tags.length === 0 && <div className="side-empty">No tags here</div>}
          {tags.slice(0, 300).map(([t, n]) => (
            <button
              key={t}
              className={`tag-chip ${tagFilter.includes(t) ? 'on' : ''}`}
              onClick={() => setTagFilter(tagFilter.includes(t) ? tagFilter.filter((x) => x !== t) : [...tagFilter, t])}
              title={`${n} item${n === 1 ? '' : 's'}`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
    </nav>
  )
}

function SideRow({
  icon,
  label,
  count,
  active,
  onClick,
  onContextMenu
}: {
  icon: string
  label: string
  count?: number
  active: boolean
  onClick: () => void
  onContextMenu?: (e: React.MouseEvent) => void
}) {
  return (
    <div className={`side-row ${active ? 'active' : ''}`} onClick={onClick} onContextMenu={onContextMenu}>
      <Icon name={icon} />
      <span className="side-label">{label}</span>
      {count !== undefined && <span className="side-count">{count}</span>}
    </div>
  )
}

interface RowProps {
  node: CollectionNode
  depth: number
  isActive: (id: string) => boolean
  onSelect: (id: string) => void
  expanded: Set<string>
  toggle: (id: string) => void
  editing?: string
  setEditing: (id?: string) => void
  onNewSub: (id: string) => void
  onExport: (id: string) => void
  onDelete: (id: string) => void
  dropTarget?: string
  setDropTarget: (id?: string) => void
  onDrop: (e: React.DragEvent, id: string) => void
}

function CollectionRow(props: RowProps) {
  const {
    node,
    depth,
    isActive,
    onSelect,
    expanded,
    toggle,
    editing,
    setEditing,
    onNewSub,
    onExport,
    onDelete,
    dropTarget,
    setDropTarget,
    onDrop
  } = props
  const c = node.collection
  const menu = useContextMenu()
  const open = expanded.has(c.id)
  return (
    <>
      <div
        className={`side-row coll-row ${isActive(c.id) ? 'active' : ''} ${dropTarget === c.id ? 'drop' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => onSelect(c.id)}
        onDoubleClick={() => setEditing(c.id)}
        draggable={editing !== c.id}
        onDragStart={(e) => e.dataTransfer.setData(COLLECTION_DRAG_TYPE, c.id)}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(ITEM_DRAG_TYPE) || e.dataTransfer.types.includes(COLLECTION_DRAG_TYPE)) {
            e.preventDefault()
            e.stopPropagation()
            setDropTarget(c.id)
          }
        }}
        onDragLeave={() => setDropTarget(undefined)}
        onDrop={(e) => {
          e.stopPropagation()
          onDrop(e, c.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          menu(e, [
            { label: 'New subcollection', onClick: () => onNewSub(c.id) },
            { label: 'Rename', onClick: () => setEditing(c.id) },
            { label: 'Export to BibTeX…', onClick: () => onExport(c.id) },
            { separator: true, label: '' },
            { label: 'Delete collection', danger: true, onClick: () => onDelete(c.id) }
          ])
        }}
      >
        <span
          className={`twisty ${node.children.length ? '' : 'empty'} ${open ? 'open' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            toggle(c.id)
          }}
        >
          {node.children.length > 0 && <Icon name="chevron" size={12} />}
        </span>
        <Icon name="folder" />
        {editing === c.id ? (
          <input
            className="inline-edit"
            autoFocus
            defaultValue={c.name}
            onFocus={(e) => e.target.select()}
            onClick={(e) => e.stopPropagation()}
            onBlur={async (e) => {
              setEditing(undefined)
              if (e.target.value.trim() && e.target.value !== c.name) await window.api.renameCollection(c.id, e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              if (e.key === 'Escape') setEditing(undefined)
            }}
          />
        ) : (
          <span className="side-label">{c.name}</span>
        )}
      </div>
      {open && node.children.map((ch) => <CollectionRow key={ch.collection.id} {...props} node={ch} depth={depth + 1} />)}
    </>
  )
}
