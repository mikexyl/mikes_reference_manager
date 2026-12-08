import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Settings } from '@shared/types'
import { newId } from '@shared/util'
import { writeFileAtomic } from './store'

const DEFAULTS: Omit<Settings, 'deviceId' | 'deviceName'> = {
  remoteName: '',
  remotePath: 'ReferenceManager',
  rclonePath: '',
  rcloneConfig: '',
  autoSyncMinutes: 5,
  connectorEnabled: true,
  connectorToken: '',
  citationStyle: 'ieee',
  citeFromCrossref: true
}

export class SettingsStore {
  private value: Settings
  private readonly file: string

  constructor(dir: string) {
    this.file = join(dir, 'settings.json')
    let loaded: Partial<Settings> = {}
    try {
      loaded = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      /* first run */
    }
    this.value = { ...DEFAULTS, deviceId: newId(), deviceName: hostname(), ...loaded }
    this.save()
  }

  get(): Settings {
    return { ...this.value }
  }

  update(patch: Partial<Settings>): Settings {
    const { deviceId: _ignored, ...rest } = patch
    this.value = { ...this.value, ...rest }
    this.save()
    return this.get()
  }

  private save(): void {
    writeFileAtomic(this.file, JSON.stringify(this.value, null, 2))
  }
}

/** The rclone path of the library root, e.g. "googledrive:ReferenceManager". Empty = not set. */
export function libraryRoot(s: Pick<Settings, 'remoteName' | 'remotePath'>): string {
  const path = s.remotePath.trim().replace(/^\/+|\/+$/g, '')
  if (s.remoteName) return `${s.remoteName}:${path}`
  // Without a remote, only an absolute local folder counts (e.g. a folder an
  // existing Dropbox/Drive client syncs). A bare name would resolve against
  // whatever directory the app was started from.
  const local = s.remotePath.trim()
  return local && isAbsolute(local) ? local : ''
}
