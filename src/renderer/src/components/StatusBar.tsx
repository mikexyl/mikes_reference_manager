import type { SyncStatus } from '@shared/types'
import { formatBytes, Icon } from '../ui'

function ago(iso?: string): string {
  if (!iso) return 'never'
  const s = (Date.now() - Date.parse(iso)) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString()
}

export function StatusBar({
  status,
  count,
  total,
  onOpenSettings
}: {
  status?: SyncStatus
  count: number
  total: number
  onOpenSettings: () => void
}) {
  const p = status?.progress
  const pending = (status?.pendingFiles ?? 0) + (status?.pendingRecords ?? 0)
  let text = ''
  let cls = ''
  switch (status?.state) {
    case 'disabled':
      text = 'Not syncing. Choose a cloud folder'
      cls = 'warn'
      break
    case 'syncing':
      text = p
        ? p.total
          ? `${p.label}: ${p.total > 10_000 ? `${formatBytes(p.done)} / ${formatBytes(p.total)}` : `${p.done} / ${p.total}`}`
          : p.label
        : 'Syncing…'
      break
    case 'error':
      text = `Sync failed: ${status.message ?? ''}`
      cls = 'error'
      break
    case 'reconnect':
      text = status.message ?? 'Reconnect your cloud account'
      cls = 'error'
      break
    default:
      text = `Synced ${ago(status?.lastSync)}${pending ? ` · ${pending} change${pending === 1 ? '' : 's'} to upload` : ''}`
  }
  return (
    <footer className="statusbar">
      <span>{count === total ? `${total} items` : `${count} of ${total} items`}</span>
      <span className="spacer" />
      <button
        className={`sync-status ${cls}`}
        onClick={status?.state === 'disabled' || status?.state === 'reconnect' ? onOpenSettings : () => void window.api.syncNow()}
        title={status?.message ?? 'Sync now'}
      >
        <Icon name={cls ? 'warning' : 'sync'} size={13} className={status?.state === 'syncing' ? 'spin' : ''} />
        <span>{text}</span>
        {p && p.total > 0 && (
          <span className="progress">
            <span style={{ width: `${Math.min(100, (100 * p.done) / p.total)}%` }} />
          </span>
        )}
      </button>
    </footer>
  )
}
