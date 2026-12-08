import { describe, expect, it } from 'vitest'
import { connectAccount } from '../src/main/accounts'
import type { Rclone } from '../src/main/rclone'

const TOKEN = '{"access_token":"a","token_type":"Bearer","refresh_token":"r","expiry":"2030-01-01T00:00:00Z"}'

/** Stands in for rclone: records what was asked, never opens a browser. */
function fakeRclone(remotes: { name: string; type: string }[]) {
  const calls: string[] = []
  const rclone = {
    listRemotes: async () => remotes.map((r) => ({ ...r, description: '' })),
    run: async (args: string[]) => {
      calls.push(`run ${args.join(' ')}`)
      return { stdout: args[0] === 'config' ? '{}' : `Paste the following into your remote machine --->\n${TOKEN}\n<---End paste` }
    },
    authorize: async (type: string) => {
      calls.push(`authorize ${type}`)
      return TOKEN
    },
    createRemote: async (name: string, type: string) => void calls.push(`create ${name} ${type}`),
    updateRemote: async (name: string, params: Record<string, string>) => void calls.push(`update ${name} ${Object.keys(params)}`)
  }
  return { rclone: rclone as unknown as Rclone, calls }
}

describe('connectAccount', () => {
  it('creates a new remote under a free name', async () => {
    const { rclone, calls } = fakeRclone([{ name: 'gdrive', type: 'drive' }])
    await connectAccount(rclone, 'dropbox', 'dropbox', () => {})
    expect(calls).toEqual(['authorize dropbox', 'create dropbox dropbox'])
  })

  it('signs in again when an account of the same provider already has that name', async () => {
    const { rclone, calls } = fakeRclone([{ name: 'onedrive', type: 'onedrive' }])
    await connectAccount(rclone, 'onedrive', 'onedrive', () => {})
    expect(calls).toEqual(['run config dump', 'run authorize onedrive', 'update onedrive token'])
  })

  it('refuses a name taken by an account of another provider', async () => {
    const { rclone, calls } = fakeRclone([{ name: 'cloud', type: 'drive' }])
    await expect(connectAccount(rclone, 'onedrive', 'cloud', () => {})).rejects.toThrow(
      'You already have an account called "cloud" (Google Drive). Choose another name.'
    )
    expect(calls).toEqual([])
  })
})
