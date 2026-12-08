import { useEffect, useMemo, useState } from 'react'
import type { Collection, Item, LibraryRecord, SyncStatus } from '@shared/types'

export interface LibraryState {
  loaded: boolean
  items: Map<string, Item>
  collections: Map<string, Collection>
}

/** Mirror of the main process's library, kept current by delta events. */
export function useLibrary(): LibraryState {
  const [state, setState] = useState<LibraryState>({ loaded: false, items: new Map(), collections: new Map() })

  useEffect(() => {
    let cancelled = false
    const queued: LibraryRecord[] = []
    let ready = false
    const apply = (records: LibraryRecord[]) =>
      setState((s) => {
        const items = new Map(s.items)
        const collections = new Map(s.collections)
        for (const r of records) {
          const target = r.kind === 'item' ? items : collections
          if (r.deleted) target.delete(r.id)
          else (target as Map<string, LibraryRecord>).set(r.id, r)
        }
        return { loaded: true, items, collections }
      })
    const off = window.api.onDelta((d) => {
      if (ready) apply(d.records)
      else queued.push(...d.records)
    })
    void window.api.getSnapshot().then((snap) => {
      if (cancelled) return
      setState({
        loaded: true,
        items: new Map(snap.items.map((i) => [i.id, i])),
        collections: new Map(snap.collections.map((c) => [c.id, c]))
      })
      ready = true
      if (queued.length) apply(queued.splice(0))
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  return state
}

export function useSyncStatus(): SyncStatus | undefined {
  const [status, setStatus] = useState<SyncStatus>()
  useEffect(() => {
    void window.api.getSyncStatus().then(setStatus)
    return window.api.onSyncStatus(setStatus)
  }, [])
  return status
}

export interface CollectionNode {
  collection: Collection
  children: CollectionNode[]
}

export function useCollectionTree(collections: Map<string, Collection>): CollectionNode[] {
  return useMemo(() => {
    const nodes = new Map<string, CollectionNode>()
    for (const c of collections.values()) nodes.set(c.id, { collection: c, children: [] })
    const roots: CollectionNode[] = []
    for (const n of nodes.values()) {
      const parent = n.collection.parentId ? nodes.get(n.collection.parentId) : undefined
      if (parent) parent.children.push(n)
      else roots.push(n)
    }
    const sort = (list: CollectionNode[]) => {
      list.sort((a, b) => a.collection.name.localeCompare(b.collection.name, undefined, { sensitivity: 'base', numeric: true }))
      list.forEach((n) => sort(n.children))
    }
    sort(roots)
    return roots
  }, [collections])
}

/** The collection and all its descendants. */
export function collectionSubtree(collections: Map<string, Collection>, id: string): Set<string> {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const c of collections.values()) {
      if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
        out.add(c.id)
        grew = true
      }
    }
  }
  return out
}
