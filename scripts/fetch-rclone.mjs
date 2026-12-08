// Downloads the official rclone binary into resources/rclone/<os>-<arch>/ so
// packaged builds carry their own copy and a new machine needs nothing else.
// The zip is checked against rclone's published SHA256SUMS before use.
//
//   node scripts/fetch-rclone.mjs [platform] [arch]     (defaults: this machine)
//   platform: linux | darwin | win32     arch: x64 | arm64
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const platform = process.argv[2] ?? process.platform
const arch = process.argv[3] ?? process.arch
const rcloneOs = { linux: 'linux', darwin: 'osx', win32: 'windows' }[platform]
const rcloneArch = { x64: 'amd64', arm64: 'arm64', ia32: '386' }[arch]
// Folder names match electron-builder's ${os}-${arch} macros (see electron-builder.yml).
const builderOs = { linux: 'linux', darwin: 'mac', win32: 'win' }[platform]
if (!rcloneOs || !rcloneArch) throw new Error(`Unsupported target ${platform}-${arch}`)

const dest = resolve(import.meta.dirname, '..', 'resources/rclone', `${builderOs}-${arch}`)
const exe = platform === 'win32' ? 'rclone.exe' : 'rclone'
if (existsSync(join(dest, exe)) && !process.env.FORCE) {
  console.log(`rclone already present in ${dest} (set FORCE=1 to refresh)`)
  process.exit(0)
}

const get = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res
}

const version = (await (await get('https://downloads.rclone.org/version.txt')).text()).trim().replace(/^rclone\s+/, '')
const name = `rclone-${version}-${rcloneOs}-${rcloneArch}`
const sums = await (await get(`https://downloads.rclone.org/${version}/SHA256SUMS`)).text()
const expected = sums.match(new RegExp(`^([0-9a-f]{64})\\s+${name}\\.zip$`, 'm'))?.[1]
if (!expected) throw new Error(`No checksum for ${name}.zip`)

console.log(`Downloading ${name}.zip`)
const zip = Buffer.from(await (await get(`https://downloads.rclone.org/${version}/${name}.zip`)).arrayBuffer())
const actual = createHash('sha256').update(zip).digest('hex')
if (actual !== expected) throw new Error(`Checksum mismatch for ${name}.zip`)

const work = mkdtempSync(join(tmpdir(), 'rclone-'))
const zipPath = join(work, `${name}.zip`)
writeFileSync(zipPath, zip)
if (process.platform === 'win32') {
  execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Path '${zipPath}' -DestinationPath '${work}'`])
} else {
  execFileSync('unzip', ['-q', zipPath, '-d', work])
}
const inner = join(
  work,
  readdirSync(work).find((d) => d.startsWith('rclone-') && !d.endsWith('.zip')),
  exe
)
mkdirSync(dest, { recursive: true })
renameSync(inner, join(dest, exe))
if (platform !== 'win32') chmodSync(join(dest, exe), 0o755)
rmSync(work, { recursive: true, force: true })
console.log(`rclone ${version} -> ${join(dest, exe)}`)
