import DOMPurify from 'dompurify'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ITEM_TYPE_LABELS, type Creator, type Item, type ItemData, type ItemType } from '@shared/types'
import { formatCreatorForEdit, formatDate, parseCreator, parseDate } from '@shared/util'
import type { LibraryState } from '../useLibrary'
import { errorText, formatBytes, Icon, useToast } from '../ui'
import type { View } from './Sidebar'

interface Props {
  items: Item[]
  lib: LibraryState
  view: View
  onOpen: (item: Item, attId?: string) => void
}

type FieldKey = keyof ItemData

const FIELD_LABELS: Partial<Record<FieldKey, string>> = {
  'container-title': 'Publication',
  'event-title': 'Conference',
  'container-title-short': 'Journal abbr.',
  'collection-title': 'Series',
  publisher: 'Publisher',
  'publisher-place': 'Place',
  volume: 'Volume',
  issue: 'Issue',
  page: 'Pages',
  number: 'Number',
  edition: 'Edition',
  'number-of-pages': '# of pages',
  DOI: 'DOI',
  arxiv: 'arXiv',
  URL: 'URL',
  ISBN: 'ISBN',
  ISSN: 'ISSN',
  language: 'Language',
  'citation-key': 'Citation key',
  note: 'Extra'
}

/** Fields offered for each type (others still show when they have a value). */
const TYPE_FIELDS: Record<string, FieldKey[]> = {
  'article-journal': ['container-title', 'volume', 'issue', 'page', 'DOI', 'ISSN', 'URL'],
  'paper-conference': ['container-title', 'event-title', 'publisher', 'page', 'DOI', 'URL'],
  article: ['publisher', 'number', 'arxiv', 'DOI', 'URL'],
  book: ['publisher', 'publisher-place', 'edition', 'number-of-pages', 'ISBN', 'URL'],
  chapter: ['container-title', 'publisher', 'publisher-place', 'page', 'ISBN', 'DOI'],
  thesis: ['publisher', 'publisher-place', 'URL'],
  report: ['publisher', 'number', 'publisher-place', 'URL'],
  webpage: ['container-title', 'URL'],
  software: ['publisher', 'URL', 'DOI'],
  dataset: ['publisher', 'DOI', 'URL']
}
const ALWAYS: FieldKey[] = ['citation-key', 'note']

export function ItemDetail({ items, lib, view, onOpen }: Props) {
  if (items.length === 0) return <aside className="detail detail-empty">Select an item to see its details.</aside>
  if (items.length > 1) return <MultiDetail items={items} lib={lib} view={view} />
  return <SingleDetail key={items[0].id} item={items[0]} lib={lib} onOpen={onOpen} />
}

function MultiDetail({ items, lib, view }: { items: Item[]; lib: LibraryState; view: View }) {
  const toast = useToast()
  const [tag, setTag] = useState('')
  const ids = items.map((i) => i.id)
  const addTag = async () => {
    const t = tag.trim()
    if (!t) return
    for (const it of items) if (!it.tags.includes(t)) await window.api.updateItem(it.id, { tags: [...it.tags, t] })
    toast(`Tagged ${items.length} items with "${t}"`, 'success')
    setTag('')
  }
  return (
    <aside className="detail">
      <h2 className="multi-title">{items.length} items selected</h2>
      <div className="detail-section">
        <label className="section-label">Add a tag to all</label>
        <div className="row-input">
          <input
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void addTag()}
            placeholder="Tag name"
          />
          <button className="btn" onClick={() => void addTag()}>
            Add
          </button>
        </div>
      </div>
      <div className="detail-section">
        <label className="section-label">Add all to collection</label>
        <select
          value=""
          onChange={async (e) => {
            if (!e.target.value) return
            await window.api.addToCollection(ids, e.target.value)
            toast(`Added to "${lib.collections.get(e.target.value)?.name}"`, 'success')
          }}
        >
          <option value="">Choose…</option>
          {[...lib.collections.values()]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
      </div>
      <div className="detail-section">
        {view.kind === 'trash' ? (
          <button className="btn" onClick={() => void window.api.setTrashed(ids, false)}>
            Restore all
          </button>
        ) : (
          <button className="btn danger" onClick={() => void window.api.setTrashed(ids, true)}>
            <Icon name="trash" /> Move to Trash
          </button>
        )}
      </div>
    </aside>
  )
}

/** Text input that saves on blur or Enter, and resets when the stored value changes. */
function EditField({
  value,
  onSave,
  multiline,
  placeholder,
  className
}: {
  value: string
  onSave: (v: string) => void
  multiline?: boolean
  placeholder?: string
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = () => {
    if (draft !== value) onSave(draft)
  }
  if (multiline) {
    return (
      <textarea
        className={className}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        rows={Math.min(14, Math.max(2, Math.ceil(draft.length / 48)))}
      />
    )
  }
  return (
    <input
      className={className}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setDraft(value)
      }}
    />
  )
}

function SingleDetail({ item, lib, onOpen }: { item: Item; lib: LibraryState; onOpen: (item: Item, attId?: string) => void }) {
  const toast = useToast()
  const d = item.data
  const [refreshing, setRefreshing] = useState(false)
  const [cached, setCached] = useState<Set<string>>(new Set())
  const [showAllFields, setShowAllFields] = useState(false)

  useEffect(() => {
    void window.api.cachedKeys(item.attachments.map((a) => a.key)).then((k) => setCached(new Set(k)))
  }, [item.attachments])

  const save = (patch: Partial<Item>) => window.api.updateItem(item.id, patch).catch((e) => toast(errorText(e), 'error'))
  const setField = (key: FieldKey, value: string) => {
    const data = { ...d } as Record<string, unknown>
    if (value.trim()) data[key] = value.trim()
    else delete data[key]
    void save({ data: data as unknown as ItemData })
  }

  const fields = useMemo(() => {
    const base = TYPE_FIELDS[d.type] ?? ['container-title', 'publisher', 'DOI', 'URL']
    const present = (Object.keys(FIELD_LABELS) as FieldKey[]).filter((k) => d[k])
    const all = showAllFields ? (Object.keys(FIELD_LABELS) as FieldKey[]) : [...base, ...present, ...ALWAYS]
    return [...new Set(all)]
  }, [d, showAllFields])

  const creatorRows: { role: 'author' | 'editor' | 'contributor'; c: Creator }[] = [
    ...(d.author ?? []).map((c) => ({ role: 'author' as const, c })),
    ...(d.editor ?? []).map((c) => ({ role: 'editor' as const, c })),
    ...(d.contributor ?? []).map((c) => ({ role: 'contributor' as const, c }))
  ]
  const saveCreators = (rows: { role: 'author' | 'editor' | 'contributor'; c: Creator }[]) => {
    const data: ItemData = { ...d }
    delete data.author
    delete data.editor
    delete data.contributor
    for (const r of rows) (data[r.role] ??= []).push(r.c)
    void save({ data })
  }

  const refresh = async () => {
    setRefreshing(true)
    try {
      await window.api.refreshMetadata(item.id)
      toast('Metadata updated', 'success')
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setRefreshing(false)
    }
  }

  const link = (key: FieldKey): string | undefined => {
    const v = d[key]
    if (typeof v !== 'string' || !v) return undefined
    if (key === 'DOI') return `https://doi.org/${v}`
    if (key === 'URL') return v
    if (key === 'arxiv') return `https://arxiv.org/abs/${v}`
    return undefined
  }

  return (
    <aside className="detail">
      <div className="detail-head">
        <select className="type-select" value={d.type} onChange={(e) => void save({ data: { ...d, type: e.target.value as ItemType } })}>
          {Object.entries(ITEM_TYPE_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <button className="btn small" onClick={() => void refresh()} disabled={refreshing} title="Look up the DOI, arXiv ID or title again">
          <Icon name="refresh" size={14} /> {refreshing ? 'Updating…' : 'Update metadata'}
        </button>
      </div>
      <EditField className="title-edit" multiline value={d.title ?? ''} placeholder="Title" onSave={(v) => setField('title', v)} />

      <div className="detail-section">
        <div className="section-label">Creators</div>
        {creatorRows.map((r, i) => (
          <div className="creator-row" key={i}>
            <select
              value={r.role}
              onChange={(e) => saveCreators(creatorRows.map((x, j) => (j === i ? { ...x, role: e.target.value as typeof r.role } : x)))}
            >
              <option value="author">Author</option>
              <option value="editor">Editor</option>
              <option value="contributor">Contributor</option>
            </select>
            <EditField
              value={formatCreatorForEdit(r.c)}
              placeholder="Family, Given"
              onSave={(v) => {
                const c = parseCreator(v)
                saveCreators(c ? creatorRows.map((x, j) => (j === i ? { ...x, c } : x)) : creatorRows.filter((_, j) => j !== i))
              }}
            />
            <button className="icon-btn small" title="Remove" onClick={() => saveCreators(creatorRows.filter((_, j) => j !== i))}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
        <AddCreator onAdd={(c) => saveCreators([...creatorRows, { role: 'author', c }])} />
      </div>

      <div className="detail-section fields">
        <div className="field">
          <label>Date</label>
          <EditField
            value={d.issued?.raw ?? formatDate(d.issued)}
            placeholder="YYYY-MM-DD"
            onSave={(v) => {
              const data = { ...d }
              const parsed = parseDate(v)
              if (parsed) data.issued = parsed
              else delete data.issued
              void save({ data })
            }}
          />
        </div>
        {fields.map((k) => (
          <div className="field" key={k}>
            <label>
              {link(k) ? (
                <a href={link(k)} onClick={(e) => (e.preventDefault(), void window.api.openExternal(link(k)!))} title="Open link">
                  {FIELD_LABELS[k]} <Icon name="external" size={11} />
                </a>
              ) : (
                FIELD_LABELS[k]
              )}
            </label>
            <EditField value={String(d[k] ?? '')} multiline={k === 'note'} onSave={(v) => setField(k, v)} />
          </div>
        ))}
        <button className="link-btn" onClick={() => setShowAllFields(!showAllFields)}>
          {showAllFields ? 'Fewer fields' : 'More fields'}
        </button>
      </div>

      <div className="detail-section">
        <div className="section-label">Abstract</div>
        <EditField
          multiline
          className="abstract"
          value={d.abstract ?? ''}
          placeholder="No abstract"
          onSave={(v) => setField('abstract', v)}
        />
      </div>

      <div className="detail-section">
        <div className="section-label">Tags</div>
        <TagEditor tags={item.tags} allItems={lib.items} onChange={(tags) => void save({ tags })} />
      </div>

      <div className="detail-section">
        <div className="section-label">Collections</div>
        <div className="chips">
          {item.collections
            .map((id) => lib.collections.get(id))
            .filter(Boolean)
            .map((c) => (
              <span className="chip" key={c!.id}>
                <Icon name="folder" size={12} /> {c!.name}
                <button
                  className="chip-x"
                  title="Remove from collection"
                  onClick={() => void window.api.removeFromCollection([item.id], c!.id)}
                >
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
          {item.collections.filter((id) => lib.collections.has(id)).length === 0 && <span className="muted">None</span>}
        </div>
      </div>

      <div className="detail-section">
        <div className="section-label">
          Attachments
          <button
            className="link-btn"
            onClick={async () => {
              const paths = await window.api.pickFiles()
              if (paths.length) await window.api.attachFiles(item.id, paths).catch((e) => toast(errorText(e), 'error'))
            }}
          >
            Attach file…
          </button>
        </div>
        {item.attachments.length === 0 && <div className="muted">No files. Drop a PDF on the item to attach it.</div>}
        {item.attachments.map((a) => (
          <div className="attachment" key={a.id}>
            <Icon name={a.contentType === 'application/pdf' ? 'pdf' : 'file'} />
            <button className="att-title link-btn" onClick={() => onOpen(item, a.id)} title="Open">
              {a.title}
            </button>
            <span
              className="att-meta"
              title={cached.has(a.key) ? 'Stored on this computer and in the cloud' : 'In the cloud; downloaded when opened'}
            >
              {formatBytes(a.size)} {!cached.has(a.key) && <Icon name="cloud" size={12} />}
              {a.annotations.length > 0 && <span className="ann-count">{a.annotations.length} ann.</span>}
            </span>
            <button
              className="icon-btn small"
              title="Open with the system's default app"
              onClick={() => window.api.openAttachmentExternally(item.id, a.id).catch((e) => toast(errorText(e), 'error'))}
            >
              <Icon name="external" size={13} />
            </button>
            <button
              className="icon-btn small"
              title="Remove attachment"
              onClick={() => {
                if (confirm(`Remove "${a.title}" and delete its file from the cloud?`)) void window.api.removeAttachment(item.id, a.id)
              }}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
      </div>

      <Notes item={item} />

      <div className="detail-foot">
        Added {new Date(item.dateAdded).toLocaleString()} · Modified {new Date(item.dateModified).toLocaleString()}
      </div>
    </aside>
  )
}

function AddCreator({ onAdd }: { onAdd: (c: Creator) => void }) {
  const [v, setV] = useState('')
  const add = () => {
    const c = parseCreator(v)
    if (c) onAdd(c)
    setV('')
  }
  return (
    <div className="creator-row add">
      <input
        value={v}
        placeholder="Add author: Family, Given"
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && add()}
        onBlur={() => v && add()}
      />
    </div>
  )
}

function TagEditor({ tags, allItems, onChange }: { tags: string[]; allItems: Map<string, Item>; onChange: (t: string[]) => void }) {
  const [v, setV] = useState('')
  const suggestions = useMemo(() => {
    if (!v.trim()) return []
    const q = v.toLowerCase()
    const all = new Set<string>()
    for (const i of allItems.values()) for (const t of i.tags) if (t.toLowerCase().includes(q) && !tags.includes(t)) all.add(t)
    return [...all].sort().slice(0, 8)
  }, [v, allItems, tags])
  const add = (t: string) => {
    const s = t.trim()
    if (s && !tags.includes(s)) onChange([...tags, s])
    setV('')
  }
  return (
    <div>
      <div className="chips">
        {tags.map((t) => (
          <span className="chip tag" key={t}>
            {t}
            <button className="chip-x" onClick={() => onChange(tags.filter((x) => x !== t))} title="Remove tag">
              <Icon name="x" size={10} />
            </button>
          </span>
        ))}
      </div>
      <div className="tag-input">
        <input value={v} placeholder="Add tag" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add(v)} />
        {suggestions.length > 0 && (
          <div className="suggestions">
            {suggestions.map((s) => (
              <div key={s} onMouseDown={(e) => (e.preventDefault(), add(s))}>
                {s}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })
}

function Notes({ item }: { item: Item }) {
  const [editing, setEditing] = useState<string>()
  const toast = useToast()
  return (
    <div className="detail-section">
      <div className="section-label">
        Notes
        <button className="link-btn" onClick={() => setEditing('new')}>
          Add note
        </button>
      </div>
      {editing === 'new' && (
        <NoteEditor
          html=""
          onDone={async (html) => {
            setEditing(undefined)
            if (html.replace(/<[^>]+>/g, '').trim()) await window.api.saveNote(item.id, { html }).catch((e) => toast(errorText(e), 'error'))
          }}
        />
      )}
      {item.notes.length === 0 && editing !== 'new' && <div className="muted">No notes</div>}
      {item.notes.map((n) =>
        editing === n.id ? (
          <NoteEditor
            key={n.id}
            html={n.html}
            onDone={async (html) => {
              setEditing(undefined)
              if (html !== n.html) await window.api.saveNote(item.id, { id: n.id, html }).catch((e) => toast(errorText(e), 'error'))
            }}
          />
        ) : (
          <div className="note" key={n.id}>
            <div className="note-body" onDoubleClick={() => setEditing(n.id)} dangerouslySetInnerHTML={{ __html: sanitize(n.html) }} />
            <div className="note-actions">
              <button className="link-btn" onClick={() => setEditing(n.id)}>
                Edit
              </button>
              <button
                className="link-btn danger"
                onClick={() => {
                  if (confirm('Delete this note?')) void window.api.deleteNote(item.id, n.id)
                }}
              >
                Delete
              </button>
            </div>
          </div>
        )
      )}
    </div>
  )
}

function NoteEditor({ html, onDone }: { html: string; onDone: (html: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) {
      ref.current.innerHTML = sanitize(html)
      ref.current.focus()
    }
  }, [html])
  const done = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const finish = (el = ref.current) => {
    if (done.current) return
    done.current = true
    onDoneRef.current(sanitize(el?.innerHTML ?? ''))
  }
  // Selecting another item removes the editor without a blur, so save when it goes away too.
  // (Under StrictMode's trial unmount the element is still in the page; skip that one.)
  useEffect(() => {
    const el = ref.current
    return () => {
      if (el && !el.isConnected) finish(el)
    }
  }, [])
  return (
    <div className="note editing">
      <div className="note-toolbar">
        <button onMouseDown={(e) => (e.preventDefault(), document.execCommand('bold'))}>
          <b>B</b>
        </button>
        <button onMouseDown={(e) => (e.preventDefault(), document.execCommand('italic'))}>
          <i>I</i>
        </button>
        <button onMouseDown={(e) => (e.preventDefault(), document.execCommand('insertUnorderedList'))}>• List</button>
        <span className="spacer" />
        <button className="btn small primary" onMouseDown={(e) => (e.preventDefault(), finish())}>
          Done
        </button>
      </div>
      <div ref={ref} className="note-body" contentEditable suppressContentEditableWarning onBlur={() => finish()} />
    </div>
  )
}
