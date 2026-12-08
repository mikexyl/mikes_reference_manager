import { useCallback, useEffect, useState } from 'react'
import {
  CITATION_STYLES,
  PROVIDER_LABELS,
  type ConnectorStatus,
  type ImportProgress,
  type ProviderType,
  type RcloneInfo,
  type RemoteCheck,
  type RemoteInfo,
  type Settings,
  type ZoteroDetect,
  type ZoteroImportResult
} from '@shared/types'
import { errorText, Icon, Modal, useToast } from '../ui'

type Tab = 'cloud' | 'import' | 'browser' | 'general'

const TYPE_LABELS: Record<string, string> = { drive: 'Google Drive', onedrive: 'OneDrive', dropbox: 'Dropbox' }

export function SettingsDialog({ initialTab, onClose }: { initialTab: Tab; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [settings, setSettings] = useState<Settings>()
  useEffect(() => {
    void window.api.getSettings().then(setSettings)
  }, [])
  return (
    <Modal title="Settings" onClose={onClose} wide>
      <div className="settings">
        <div className="settings-tabs">
          {(
            [
              ['cloud', 'Cloud storage'],
              ['import', 'Import from Zotero'],
              ['browser', 'Browser'],
              ['general', 'General']
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={`settings-tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
        <div className="settings-body">
          {settings && tab === 'cloud' && <CloudTab settings={settings} setSettings={setSettings} />}
          {tab === 'import' && <ImportTab />}
          {tab === 'browser' && <BrowserTab />}
          {settings && tab === 'general' && <GeneralTab settings={settings} setSettings={setSettings} />}
        </div>
      </div>
    </Modal>
  )
}

function CloudTab({ settings, setSettings }: { settings: Settings; setSettings: (s: Settings) => void }) {
  const toast = useToast()
  const [rclone, setRclone] = useState<RcloneInfo>()
  const [remotes, setRemotes] = useState<RemoteInfo[]>([])
  const [checks, setChecks] = useState<Record<string, RemoteCheck | 'checking'>>({})
  const [authLines, setAuthLines] = useState<string[]>([])
  const [authBusy, setAuthBusy] = useState<string>()
  const [newType, setNewType] = useState<ProviderType>('drive')
  const [newName, setNewName] = useState('gdrive')
  const [remoteName, setRemoteName] = useState(settings.remoteName)
  const [remotePath, setRemotePath] = useState(settings.remotePath)
  const [copyOld, setCopyOld] = useState(true)
  const [applying, setApplying] = useState(false)

  const refresh = useCallback(async () => {
    const info = await window.api.rcloneInfo()
    setRclone(info)
    if (!info.found) return
    const list = await window.api.listRemotes().catch(() => [])
    setRemotes(list)
    for (const r of list) {
      setChecks((c) => ({ ...c, [r.name]: 'checking' }))
      void window.api.checkRemote(r.name, '').then((res) => setChecks((c) => ({ ...c, [r.name]: res })))
    }
  }, [])

  useEffect(() => {
    void refresh()
    return window.api.onAuthLine((l) => setAuthLines((x) => [...x.slice(-30), l]))
  }, [refresh])

  const auth = async (label: string, fn: () => Promise<void>) => {
    setAuthBusy(label)
    setAuthLines([])
    try {
      await fn()
      toast(`${label}: done`, 'success')
      await refresh()
    } catch (e) {
      const msg = errorText(e)
      if (!/abort/i.test(msg)) toast(msg, 'error')
    } finally {
      setAuthBusy(undefined)
    }
  }

  const clash = remotes.find((r) => r.name === newName.trim())
  const sameType = clash?.type === newType
  const authUrl = authLines.map((l) => l.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/auth\S*/)?.[0]).find(Boolean)
  const currentRoot = settings.remoteName ? `${settings.remoteName}:${settings.remotePath}` : settings.remotePath
  const changed = remoteName !== settings.remoteName || remotePath !== settings.remotePath

  const apply = async () => {
    setApplying(true)
    try {
      if (remoteName) {
        const check = await window.api.checkRemote(remoteName, remotePath)
        if (!check.ok) {
          toast(
            check.needsReconnect
              ? `Sign-in to "${remoteName}" has expired. Reconnect it first.`
              : (check.message ?? 'Cannot reach that folder'),
            'error'
          )
          return
        }
      }
      await window.api.setLocation(remoteName, remotePath, copyOld && !!currentRoot)
      setSettings(await window.api.getSettings())
      toast('Library location saved. Syncing…', 'success')
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="cloud-tab">
      <section>
        <h3>rclone</h3>
        {!rclone && <p className="muted">Checking…</p>}
        {rclone?.found && (
          <p className="ok-line">
            <Icon name="check" /> rclone {rclone.version} <span className="muted">({rclone.path})</span>
          </p>
        )}
        {rclone && !rclone.found && (
          <div className="warn-box">
            <p>
              <b>rclone was not found.</b> This app uses rclone to talk to Google Drive, OneDrive and Dropbox. Install it from{' '}
              <a href="#" onClick={(e) => (e.preventDefault(), void window.api.openExternal('https://rclone.org/downloads/'))}>
                rclone.org/downloads
              </a>{' '}
              or set its path under General.
            </p>
            <p className="muted small">{rclone.error}</p>
          </div>
        )}
      </section>

      {rclone?.found && (
        <>
          <section>
            <h3>Accounts</h3>
            {remotes.length === 0 && <p className="muted">No accounts connected yet.</p>}
            <div className="remote-list">
              {remotes.map((r) => {
                const c = checks[r.name]
                return (
                  <div className="remote-row" key={r.name}>
                    <div className="remote-name">
                      <b>{r.name}</b> <span className="muted">{TYPE_LABELS[r.type] ?? r.type}</span>
                    </div>
                    <div className="remote-state">
                      {c === 'checking' && <span className="muted">Checking…</span>}
                      {c && c !== 'checking' && c.ok && (
                        <span className="ok-line">
                          <Icon name="check" size={13} /> Connected
                        </span>
                      )}
                      {c && c !== 'checking' && !c.ok && (
                        <span className="err-line" title={c.message}>
                          <Icon name="warning" size={13} /> {c.needsReconnect ? 'Sign-in expired' : 'Not reachable'}
                        </span>
                      )}
                    </div>
                    <div className="remote-actions">
                      {['drive', 'onedrive', 'dropbox', 'box', 'pcloud'].includes(r.type) && (
                        <button
                          className="btn small"
                          disabled={!!authBusy}
                          onClick={() => void auth(`Reconnect ${r.name}`, () => window.api.reconnectRemote(r.name))}
                        >
                          Reconnect
                        </button>
                      )}
                      <button className="btn small" onClick={() => setRemoteName(r.name)} disabled={remoteName === r.name}>
                        {remoteName === r.name ? 'Selected' : 'Use for library'}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="connect-row">
              <select
                value={newType}
                onChange={(e) => {
                  const t = e.target.value as ProviderType
                  setNewType(t)
                  setNewName({ drive: 'gdrive', onedrive: 'onedrive', dropbox: 'dropbox' }[t])
                }}
              >
                {(Object.keys(PROVIDER_LABELS) as ProviderType[]).map((t) => (
                  <option key={t} value={t}>
                    {PROVIDER_LABELS[t]}
                  </option>
                ))}
              </select>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name" />
              <button
                className="btn primary"
                disabled={!!authBusy || !newName.trim() || (!!clash && !sameType)}
                onClick={() =>
                  void (sameType
                    ? auth(`Reconnect ${clash.name}`, () => window.api.reconnectRemote(clash.name))
                    : auth(`Connect ${PROVIDER_LABELS[newType]}`, () => window.api.connectRemote(newType, newName.trim())))
                }
              >
                {sameType ? 'Reconnect' : 'Connect account'}
              </button>
            </div>
            {clash && (
              <p className="muted small">
                {sameType
                  ? `You already have an account called "${clash.name}"; this signs in to it again. To add a second ${PROVIDER_LABELS[newType]} account, choose another name.`
                  : `"${clash.name}" is already the name of another account. Choose another name.`}
              </p>
            )}

            {authBusy && (
              <div className="auth-box">
                <p>
                  <span className="spinner" /> <b>{authBusy}</b>: a browser window has opened. Sign in there and allow access, then come
                  back here.
                </p>
                {authUrl && (
                  <p className="small">
                    Browser didn't open?{' '}
                    <a href="#" onClick={(e) => (e.preventDefault(), void window.api.openExternal(authUrl))}>
                      Open the sign-in page
                    </a>
                  </p>
                )}
                <button className="btn small" onClick={() => void window.api.cancelAuth()}>
                  Cancel
                </button>
              </div>
            )}
          </section>

          <section>
            <h3>Library location</h3>
            <p className="muted small">
              The library (one small file per item) and your PDFs are stored in this folder. Point other computers at the same folder to
              share the library.
            </p>
            <div className="location-row">
              <select value={remoteName} onChange={(e) => setRemoteName(e.target.value)}>
                <option value="">Local folder (advanced)</option>
                {remotes.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name} ({TYPE_LABELS[r.type] ?? r.type})
                  </option>
                ))}
              </select>
              <span className="colon">{remoteName ? ':' : ''}</span>
              <input
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                placeholder={remoteName ? 'Folder in the account' : 'Absolute path, e.g. /home/me/Dropbox/Library'}
              />
            </div>
            <p className="small">
              Current: {currentRoot ? <code>{currentRoot}</code> : <span className="muted">not set (library only on this computer)</span>}
            </p>
            {changed && currentRoot && (
              <label className="check">
                <input type="checkbox" checked={copyOld} onChange={(e) => setCopyOld(e.target.checked)} /> Copy files from the current
                location
              </label>
            )}
            <button
              className="btn primary"
              disabled={!changed || applying || (!remoteName && !/^(\/|[A-Za-z]:[\\/])/.test(remotePath.trim()))}
              onClick={() => void apply()}
            >
              {applying ? 'Saving…' : 'Use this location'}
            </button>
          </section>
        </>
      )}
    </div>
  )
}

function ImportTab() {
  const toast = useToast()
  const [detect, setDetect] = useState<ZoteroDetect>()
  const [dir, setDir] = useState<string>()
  const [opts, setOpts] = useState({ includeFiles: true, includeAnnotations: true, includeNotes: true, includeSnapshots: false })
  const [progress, setProgress] = useState<ImportProgress>()
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ZoteroImportResult>()

  useEffect(() => {
    void window.api.detectZotero(dir).then(setDetect)
  }, [dir])
  useEffect(() => window.api.onImportProgress(setProgress), [])

  const run = async () => {
    if (!detect?.dataDir) return
    setRunning(true)
    setResult(undefined)
    try {
      setResult(await window.api.importZotero({ dataDir: detect.dataDir, ...opts }))
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="import-tab">
      <p className="muted small">
        Reads a copy of your Zotero database; Zotero itself is not changed and can stay open. Items imported before are skipped, so running
        it again only adds new ones.
      </p>
      {!detect && <p className="muted">Looking for Zotero…</p>}
      {detect?.found && (
        <p className="ok-line">
          <Icon name="check" /> Found <code>{detect.dataDir}</code>: {detect.items} items, {detect.pdfs} PDFs, {detect.collections}{' '}
          collections
        </p>
      )}
      {detect && !detect.found && (
        <p className="err-line">
          <Icon name="warning" /> {detect.error ?? 'No Zotero library found.'}
        </p>
      )}
      <button className="btn small" onClick={async () => setDir(await window.api.pickFolder())}>
        Choose Zotero data folder…
      </button>

      <div className="import-opts">
        <label className="check">
          <input type="checkbox" checked={opts.includeFiles} onChange={(e) => setOpts({ ...opts, includeFiles: e.target.checked })} /> PDFs
          and other files
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={opts.includeAnnotations}
            onChange={(e) => setOpts({ ...opts, includeAnnotations: e.target.checked })}
          />{' '}
          PDF highlights and annotations
        </label>
        <label className="check">
          <input type="checkbox" checked={opts.includeNotes} onChange={(e) => setOpts({ ...opts, includeNotes: e.target.checked })} /> Notes
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={opts.includeSnapshots}
            onChange={(e) => setOpts({ ...opts, includeSnapshots: e.target.checked })}
          />{' '}
          Web page snapshots
        </label>
      </div>

      <button className="btn primary" disabled={!detect?.found || running} onClick={() => void run()}>
        {running ? 'Importing…' : 'Import'}
      </button>
      {running && progress && (
        <div className="import-progress">
          {progress.label}
          {progress.total > 0 && ` (${progress.done} / ${progress.total})`}
          {progress.total > 0 && (
            <div className="progress wide">
              <span style={{ width: `${(100 * progress.done) / progress.total}%` }} />
            </div>
          )}
        </div>
      )}
      {result && (
        <div className="import-result">
          <p>
            <b>Imported {result.items} items</b>, {result.collections} collections, {result.files} files and {result.annotations}{' '}
            annotations.
            {result.skippedExisting > 0 && ` ${result.skippedExisting} were already imported.`}
          </p>
          {result.missingFiles > 0 && (
            <p className="muted small">
              {result.missingFiles} attachment files were not on disk (not downloaded in Zotero) and were skipped.
            </p>
          )}
          {result.warnings.map((w, i) => (
            <p key={i} className="muted small">
              {w}
            </p>
          ))}
          {result.files > 0 && (
            <p className="small">Files are being uploaded to your cloud folder in the background; the status bar shows progress.</p>
          )}
        </div>
      )}
    </div>
  )
}

function BrowserTab() {
  const toast = useToast()
  const [status, setStatus] = useState<ConnectorStatus>()
  const [folder, setFolder] = useState<string>()
  useEffect(() => {
    void window.api.connectorStatus().then(setStatus)
    return window.api.onConnectorStatus(setStatus)
  }, [])
  const run = async (fn: () => Promise<ConnectorStatus>) => {
    try {
      setStatus(await fn())
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }
  const getFolder = async () => {
    try {
      setFolder(await window.api.showExtensionFolder())
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }

  return (
    <div className="browser-tab">
      <p className="muted small">
        Save papers from publisher pages, arXiv and PDFs open in Chrome, Edge or Brave with one click. The browser extension sends them to
        this app, so the app has to be running.
      </p>
      <section>
        <h3>Connection</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={status?.enabled ?? false}
            disabled={!status}
            onChange={(e) => void run(() => window.api.setConnectorEnabled(e.target.checked))}
          />{' '}
          Let the browser extension save to this library
        </label>
        {status?.enabled && status.listening && (
          <p className="ok-line">
            <Icon name="check" /> Ready for the extension <span className="muted">(127.0.0.1:{status.port})</span>
          </p>
        )}
        {status?.enabled && !status.listening && status.error && (
          <p className="err-line">
            <Icon name="warning" /> {status.error}
          </p>
        )}
        {status?.enabled &&
          (status.paired ? (
            <div className="paired-row">
              <span>A browser is connected.</span>
              <button className="btn small" onClick={() => void run(() => window.api.disconnectBrowsers())}>
                Disconnect browsers
              </button>
            </div>
          ) : (
            <p className="muted small">
              No browser is connected yet. Click the extension's button on any page and choose Connect; this app then asks you to allow it.
            </p>
          ))}
      </section>
      <section>
        <h3>Install the extension</h3>
        <ol className="steps">
          <li>
            <button className="btn small" onClick={() => void getFolder()}>
              <Icon name="folder" size={14} /> Get the extension folder
            </button>
            {folder && (
              <div className="folder-path">
                <code>{folder}</code>
                <button
                  className="btn small"
                  onClick={() => void navigator.clipboard.writeText(folder).then(() => toast('Folder path copied', 'success'))}
                >
                  Copy
                </button>
              </div>
            )}
          </li>
          <li>
            In Chrome, open <code>chrome://extensions</code> and turn on <b>Developer mode</b> (top right).
          </li>
          <li>
            Click <b>Load unpacked</b> and choose that folder.
          </li>
          <li>
            Pin <b>Reference Manager Connector</b> from the puzzle-piece menu, open a paper and click its button.
          </li>
        </ol>
        <p className="muted small">
          Edge (<code>edge://extensions</code>) and Brave (<code>brave://extensions</code>) work the same way. When this app is updated,
          click the reload button on the extension there.
        </p>
      </section>
    </div>
  )
}

function GeneralTab({ settings, setSettings }: { settings: Settings; setSettings: (s: Settings) => void }) {
  const update = async (patch: Partial<Settings>) => setSettings(await window.api.updateSettings(patch))
  return (
    <div className="general-tab">
      <div className="field">
        <label>Computer name</label>
        <input defaultValue={settings.deviceName} onBlur={(e) => void update({ deviceName: e.target.value })} />
      </div>
      <div className="field">
        <label>Sync every</label>
        <select value={settings.autoSyncMinutes} onChange={(e) => void update({ autoSyncMinutes: Number(e.target.value) })}>
          <option value={1}>1 minute</option>
          <option value={5}>5 minutes</option>
          <option value={15}>15 minutes</option>
          <option value={60}>hour</option>
          <option value={0}>only after changes and on demand</option>
        </select>
      </div>
      <div className="field">
        <label>rclone program</label>
        <input
          defaultValue={settings.rclonePath}
          placeholder="Bundled copy, then rclone on PATH"
          onBlur={(e) => void update({ rclonePath: e.target.value.trim() })}
        />
      </div>
      <div className="field">
        <label>rclone config file</label>
        <input
          defaultValue={settings.rcloneConfig}
          placeholder="rclone's default (~/.config/rclone/rclone.conf)"
          onBlur={(e) => void update({ rcloneConfig: e.target.value.trim() })}
        />
      </div>
      <p className="muted small">Changes are saved when you leave a field.</p>

      <h3>Citations</h3>
      <div className="field">
        <label>Reference style</label>
        <select value={settings.citationStyle} onChange={(e) => void update({ citationStyle: e.target.value })}>
          {CITATION_STYLES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <label className="check">
        <input type="checkbox" checked={settings.citeFromCrossref} onChange={(e) => void update({ citeFromCrossref: e.target.checked })} />{' '}
        Cite from Crossref
      </label>
      <p className="muted small">
        Copy BibTeX, Copy reference and Export BibTeX take each paper's details from Crossref, the publisher's own record, rather than from
        your library, and find papers without a DOI there by their exact title. Your citation keys are always kept. Turn this off to export
        BibTeX exactly as your library has it, without going online. Copy reference always uses Crossref's formatter, so it needs a DOI.
      </p>
    </div>
  )
}
