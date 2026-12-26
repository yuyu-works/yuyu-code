// @ts-check
// Fetches the pinned 0.2.2 yuyu-relay node release for old-node compatibility tests, verifies its
// SHA-256 checksum before unpacking, and writes the extracted binary and its checksum stamp into
// out/old-relay/0.2.2/ (or --out <dir>). Never executes the downloaded program.
//
// Usage: node tools/install/old-relay.mjs [--platform linux|darwin] [--arch x64|amd64|arm64] [--out <dir>] [--print-path]

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const VERSION = '0.2.2'
const RELEASE = `https://github.com/yuyu-works/yuyu-code/releases/download/v${VERSION}`
const MAX_RETRIES = 3
const DOWNLOAD_TIMEOUT_MS = 120_000

/** @type {Record<string, { asset: string, sha256: string }>} */
const ARCHIVES = {
  'linux-x64': {
    asset: `yuyu-relay-${VERSION}-linux-amd64.tar.gz`,
    sha256: 'f2d625fcc8619bc8b229840d4772a769b3ec429079f72e1e25a66d13729c3261',
  },
  'darwin-arm64': {
    asset: `yuyu-relay-${VERSION}-darwin-arm64.tar.gz`,
    sha256: 'e9ecff55d9ec7bf9043f63b03b55b13c818ceb648a44fc8c53f7b966d207ab73',
  },
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** @param {Buffer} bytes */
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * Downloads `url` (retrying transient transport or HTTP failures up to MAX_RETRIES times) and
 * rejects immediately if the downloaded archive's SHA-256 does not match `expected`.
 * @param {string} url
 * @param {string} expected
 */
async function downloadVerified(url, expected) {
  /** @type {unknown} */
  let lastError
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      const actual = sha256(bytes)
      if (actual !== expected) {
        const mismatch = new Error(`${url}: SHA-256 ${actual}, expected ${expected}`)
        mismatch.name = 'ChecksumMismatchError'
        throw mismatch
      }
      return bytes
    } catch (error) {
      if (error instanceof Error && error.name === 'ChecksumMismatchError') throw error
      lastError = error
      if (attempt <= MAX_RETRIES) {
        const delayMs = 1000 * 2 ** (attempt - 1)
        console.error(
          `Download attempt ${attempt} failed (${error instanceof Error ? error.message : String(error)}); retrying in ${delayMs}ms...`,
        )
        await sleep(delayMs)
      }
    }
  }
  throw lastError
}

/**
 * Recursively locates a regular file named `targetName` inside `dir`, refusing symlinks.
 * @param {string} dir
 * @param {string} targetName
 * @returns {Promise<string | null>}
 */
async function findBinary(dir, targetName) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      const found = await findBinary(full, targetName)
      if (found) return found
    } else if (info.isFile() && entry.name === targetName) {
      return full
    }
  }
  return null
}

/**
 * @param {string} command
 * @param {string[]} args
 */
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${result.status}`)
}

const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    arch: { type: 'string' },
    out: { type: 'string' },
    'print-path': { type: 'boolean', default: false },
  },
})

const platform = values.platform ?? process.platform
const rawArch = values.arch ?? process.arch
const arch = rawArch === 'amd64' ? 'x64' : rawArch
const key = `${platform}-${arch}`
const archiveSpec = ARCHIVES[key]
if (!archiveSpec) {
  throw new Error(
    `yuyu-relay ${VERSION} has no pinned archive for ${key} (supported: ${Object.keys(ARCHIVES).join(', ')})`,
  )
}

const outDir = values.out ? resolve(values.out) : join(root, 'out', 'old-relay', VERSION)
const target = join(outDir, 'yuyu-relay')
const shaFile = `${target}.sha256`
const stampFile = join(outDir, 'version')
const stampPrefix = `${VERSION} ${key} ${archiveSpec.sha256} `

/** Checks whether the cached binary already matches the recorded version and SHA-256. */
async function isCached() {
  try {
    const stamp = (await readFile(stampFile, 'utf8')).trim()
    if (!stamp.startsWith(stampPrefix)) return false
    const expectedBinSha = stamp.slice(stampPrefix.length).trim()
    const recordedSha = (await readFile(shaFile, 'utf8')).trim().split(/\s+/)[0] ?? ''
    if (!expectedBinSha || recordedSha !== expectedBinSha) return false
    const info = await lstat(target)
    if (!info.isFile() || info.isSymbolicLink()) return false
    return sha256(await readFile(target)) === expectedBinSha
  } catch {
    return false
  }
}

if (await isCached()) {
  if (values['print-path']) console.log(target)
  else console.log(`yuyu-relay ${VERSION} for ${key} is already in ${outDir}`)
} else {
  const work = await mkdtemp(join(tmpdir(), 'yuyu-old-relay-'))
  try {
    const archiveBytes = await downloadVerified(
      `${RELEASE}/${archiveSpec.asset}`,
      archiveSpec.sha256,
    )
    const archivePath = join(work, archiveSpec.asset)
    await writeFile(archivePath, archiveBytes)
    const unpacked = join(work, 'unpacked')
    await mkdir(unpacked)
    run('tar', ['-xzf', archivePath, '-C', unpacked])
    const extracted = await findBinary(unpacked, 'yuyu-relay')
    if (!extracted) throw new Error(`${archiveSpec.asset} holds no yuyu-relay binary`)
    const binSha = sha256(await readFile(extracted))
    await mkdir(outDir, { recursive: true })
    await copyFile(extracted, target)
    await chmod(target, 0o755)
    await writeFile(shaFile, `${binSha}\n`)
    await writeFile(stampFile, `${stampPrefix}${binSha}\n`)
    if (values['print-path']) console.log(target)
    else console.log(`Fetched yuyu-relay ${VERSION} for ${key} into ${outDir}`)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}
