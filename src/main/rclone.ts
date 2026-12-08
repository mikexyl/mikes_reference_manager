import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { RcloneInfo, RemoteCheck, RemoteInfo } from '@shared/types'

/** rclone exit codes we act on (see `rclone help`): 3 = directory not found, 4 = file not found. */
export class RcloneError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly stderr: string
  ) {
    super(message)
  }
  get notFound(): boolean {
    return this.code === 3 || this.code === 4 || /directory not found|object not found|file not found/i.test(this.stderr)
  }
  get needsReconnect(): boolean {
    return /invalid_grant|couldn't fetch token|token expired|maybe it has expired|empty token|unauthenticated|InvalidAuthenticationToken|expired_access_token/i.test(
      this.stderr
    )
  }
}

export interface RunOptions {
  onStderrLine?: (line: string) => void
  onStdoutLine?: (line: string) => void
  signal?: AbortSignal
}

export interface CopyOptions {
  filesFrom?: string
  transfers?: number
  /** Called with bytes transferred so far in this run. */
  onBytes?: (bytes: number) => void
  /** Called with the number of files finished so far in this run. */
  onFiles?: (files: number) => void
  signal?: AbortSignal
}

export function joinRemote(root: string, ...parts: string[]): string {
  let out = root
  for (const p of parts) {
    if (!p) continue
    out = out.endsWith(':') || out.endsWith('/') || out === '' ? out + p : `${out}/${p}`
  }
  return out
}

export class Rclone {
  private readonly children = new Set<ReturnType<typeof spawn>>()

  constructor(
    private readonly getBinary: () => string,
    private readonly getConfigPath: () => string = () => ''
  ) {}

  get binary(): string {
    return this.getBinary()
  }

  private baseArgs(): string[] {
    const cfg = this.getConfigPath()
    return cfg ? ['--config', cfg] : []
  }

  run(args: string[], opts: RunOptions = {}): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, [...this.baseArgs(), ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: opts.signal,
        windowsHide: true
      })
      this.children.add(child)
      child.on('exit', () => this.children.delete(child))
      let stdout = ''
      let stderr = ''
      let outBuf = ''
      let errBuf = ''
      child.stdout.on('data', (chunk: Buffer) => {
        const s = chunk.toString()
        stdout += s
        if (opts.onStdoutLine) {
          outBuf += s
          const lines = outBuf.split('\n')
          outBuf = lines.pop() ?? ''
          lines.forEach((l) => opts.onStdoutLine!(l))
        }
      })
      child.stderr.on('data', (chunk: Buffer) => {
        const s = chunk.toString()
        // Keep stderr bounded: progress logs can be long on big uploads.
        stderr = (stderr + s).slice(-200_000)
        if (opts.onStderrLine) {
          errBuf += s
          const lines = errBuf.split('\n')
          errBuf = lines.pop() ?? ''
          lines.forEach((l) => opts.onStderrLine!(l))
        }
      })
      child.on('error', (err) => {
        reject(new RcloneError(`Could not run rclone (${this.binary}): ${err.message}`, -1, String(err)))
      })
      child.on('close', (code) => {
        if (code === 0) resolve({ stdout, stderr })
        else {
          const last = stderr
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('{'))
            .pop()
          reject(new RcloneError(last || `rclone exited with code ${code}`, code ?? -1, stderr))
        }
      })
    })
  }

  /** Stops every running rclone process (on quit; an interrupted upload resumes next time). */
  killAll(): void {
    for (const c of this.children) c.kill()
    this.children.clear()
  }

  async info(): Promise<RcloneInfo> {
    const path = this.binary
    try {
      const { stdout } = await this.run(['version'])
      const version = stdout
        .split('\n')[0]
        .replace(/^rclone\s+/, '')
        .trim()
      return { found: true, path, version }
    } catch (e) {
      return { found: false, path, error: (e as Error).message }
    }
  }

  async listRemotes(): Promise<RemoteInfo[]> {
    const { stdout } = await this.run(['listremotes', '--long'])
    return stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const m = l.match(/^(.+?):\s*(\S*)$/)
        return m ? { name: m[1], type: m[2] } : { name: l.replace(/:$/, ''), type: '' }
      })
  }

  /** Lists a directory; a missing directory is an empty list. */
  async lsjson(path: string): Promise<{ Name: string; Size: number; ModTime: string; IsDir: boolean }[]> {
    try {
      const { stdout } = await this.run(['lsjson', path])
      return JSON.parse(stdout)
    } catch (e) {
      if (e instanceof RcloneError && e.notFound) return []
      throw e
    }
  }

  async check(root: string): Promise<RemoteCheck> {
    try {
      await this.run(['lsjson', '--max-depth', '1', root])
      return { ok: true }
    } catch (e) {
      if (e instanceof RcloneError) {
        if (e.notFound) return { ok: true, message: 'Folder will be created on first sync.' }
        return { ok: false, needsReconnect: e.needsReconnect, message: e.message }
      }
      return { ok: false, message: String(e) }
    }
  }

  /** Copies changed files from src dir to dst dir. A missing source dir copies nothing. */
  async copy(src: string, dst: string, opts: CopyOptions = {}): Promise<void> {
    const args = ['copy', src, dst, '--transfers', String(opts.transfers ?? 8), '--checkers', '16']
    if (opts.filesFrom) args.push('--files-from', opts.filesFrom)
    const progress = opts.onBytes || opts.onFiles
    if (progress) args.push('--use-json-log', '--stats', '1s', '--stats-log-level', 'NOTICE', '-v')
    try {
      await this.run(args, {
        signal: opts.signal,
        onStderrLine: progress
          ? (line) => {
              if (!line.startsWith('{')) return
              try {
                const j = JSON.parse(line)
                if (j.stats && typeof j.stats.bytes === 'number') opts.onBytes?.(j.stats.bytes)
                if (j.stats && typeof j.stats.transfers === 'number') opts.onFiles?.(j.stats.transfers)
              } catch {
                /* not a JSON log line */
              }
            }
          : undefined
      })
    } catch (e) {
      if (e instanceof RcloneError && e.notFound && !opts.filesFrom) return
      throw e
    }
  }

  async copyto(src: string, dst: string, signal?: AbortSignal): Promise<void> {
    await this.run(['copyto', src, dst], { signal })
  }

  async deletefile(path: string): Promise<void> {
    try {
      await this.run(['deletefile', path])
    } catch (e) {
      if (e instanceof RcloneError && e.notFound) return
      throw e
    }
  }

  /**
   * Runs the provider's OAuth flow in the user's browser and returns the token
   * JSON. Works with old rclone (prints the JSON) and new rclone (prints a
   * base64 blob that wraps it).
   */
  async authorize(type: string, onLine?: (line: string) => void, signal?: AbortSignal): Promise<string> {
    const { stdout } = await this.run(['authorize', type], { onStderrLine: onLine, onStdoutLine: onLine, signal })
    return parseAuthorizeOutput(stdout)
  }

  async createRemote(name: string, type: string, params: Record<string, string>): Promise<void> {
    const kv = Object.entries(params).flat()
    await this.run(['config', 'create', name, type, ...kv, 'config_refresh_token', 'false'])
  }

  async updateRemote(name: string, params: Record<string, string>): Promise<void> {
    const kv = Object.entries(params).flat()
    await this.run(['config', 'update', name, ...kv, 'config_refresh_token', 'false'])
  }
}

export function parseAuthorizeOutput(stdout: string): string {
  const m = stdout.match(/--->\s*([\s\S]*?)\s*<---/)
  const blob = (m ? m[1] : stdout).trim()
  if (blob.startsWith('{')) {
    JSON.parse(blob) // validate
    return blob
  }
  // Newer rclone: base64 of {"token": "<token json>"} (possibly with other keys)
  const decoded = Buffer.from(blob, 'base64').toString('utf8')
  const outer = JSON.parse(decoded)
  const token = typeof outer.token === 'string' ? outer.token : JSON.stringify(outer.token ?? outer)
  JSON.parse(token)
  return token
}

/** Resolves which rclone binary to use: explicit setting, bundled copy, then PATH. */
export function resolveRcloneBinary(explicit: string, bundledDir: string | undefined): string {
  if (explicit) return explicit
  const exe = process.platform === 'win32' ? 'rclone.exe' : 'rclone'
  if (bundledDir) {
    const p = `${bundledDir}/${exe}`
    if (existsSync(p)) return p
  }
  return exe
}
