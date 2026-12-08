import { PROVIDER_LABELS, type ProviderType } from '@shared/types'
import { parseAuthorizeOutput, type Rclone } from './rclone'

// Connecting cloud accounts through rclone's own OAuth flow: rclone opens the
// provider's sign-in page in the browser and hands back a token, which is then
// written into rclone's config. The token never leaves this computer.

async function remoteOAuthClient(rclone: Rclone, name: string): Promise<string[]> {
  try {
    const { stdout } = await rclone.run(['config', 'dump'])
    const cfg = JSON.parse(stdout)[name] ?? {}
    return cfg.client_id ? [cfg.client_id, cfg.client_secret ?? ''] : []
  } catch {
    return []
  }
}

async function oneDriveInfo(token: string): Promise<{ drive_id: string; drive_type: string }> {
  const access = JSON.parse(token).access_token
  const res = await fetch('https://graph.microsoft.com/v1.0/me/drive', { headers: { Authorization: `Bearer ${access}` } })
  if (!res.ok) throw new Error(`Could not read OneDrive details (${res.status})`)
  const d = (await res.json()) as { id: string; driveType: string }
  return { drive_id: d.id, drive_type: d.driveType }
}

export async function connectAccount(
  rclone: Rclone,
  type: ProviderType,
  name: string,
  onLine: (line: string) => void,
  signal?: AbortSignal
): Promise<void> {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/.test(name)) throw new Error('Use letters, digits, spaces, "-", "_" or "." in the name.')
  const existing = (await rclone.listRemotes()).find((r) => r.name === name)
  if (existing) {
    // Same name and provider: the user means that account, so sign in to it again.
    if (existing.type === type) return reconnectAccount(rclone, name, onLine, signal)
    const kind = PROVIDER_LABELS[existing.type as ProviderType] ?? existing.type
    throw new Error(`You already have an account called "${name}" (${kind}). Choose another name.`)
  }
  const token = await rclone.authorize(type, onLine, signal)
  const params: Record<string, string> = { token }
  if (type === 'drive') params.scope = 'drive'
  if (type === 'onedrive') Object.assign(params, await oneDriveInfo(token))
  await rclone.createRemote(name, type, params)
}

export async function reconnectAccount(rclone: Rclone, name: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<void> {
  const remote = (await rclone.listRemotes()).find((r) => r.name === name)
  if (!remote) throw new Error(`No rclone remote called "${name}".`)
  const client = await remoteOAuthClient(rclone, name)
  const { stdout } = await rclone.run(['authorize', remote.type, ...client], { onStderrLine: onLine, onStdoutLine: onLine, signal })
  await rclone.updateRemote(name, { token: parseAuthorizeOutput(stdout) })
}
