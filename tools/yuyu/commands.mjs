// @ts-check
// What the scripts that sign and draft a release share: output that leaves out names, commands,
// what is undone however a script ends, and GitHub through gh. It uses nothing but Node.js, so the
// scripts that hold the update key or may write to GitHub can load it without node_modules.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { constants, mkdtempSync, rmSync } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

export const REPO = 'yuyu-works/yuyu-code'

/** @param {string} file */
export const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))
/** @param {string} file */
export const exists = async (file) => (await lstat(file).catch(() => null)) !== null
/** A copy that takes no space on the disk where it can. @param {string} from @param {string} to */
export const clone = (from, to) => copyFile(from, to, constants.COPYFILE_FICLONE)

// ---- What it prints ----

/** Names redact cannot know by their form, such as the certificate's. @type {Set<string>} */
const privateNames = new Set()
/** @param {string} name */
export const hideName = (name) => privateNames.add(name)

/**
 * `text` without what Apple's tools say about a person: certificate names, team ids, addresses and
 * the home folder's name. The certificate's types and labels stay, so an error still reads.
 * @param {string} text
 */
export function redact(text) {
  let out = text
  for (const name of privateNames) out = out.replaceAll(name, '[redacted]')
  return out
    .replace(/\b(Authority|origin)=.*/g, '$1=[redacted]')
    .replace(
      /\b((?:Developer ID|Apple|Mac|3rd Party Mac|iPhone)(?: \w+)* ?(?:Application|Installer|Development|Distribution|Developer)): [^"'\r\n]+/g,
      '$1: [redacted]',
    )
    .replace(
      /(\bteam[ _-]?(?:id(?:entifier)?)?["']?\s*[:=]?\s*["'(]?)\b[A-Z0-9]{10}\b/gi,
      '$1[redacted]',
    )
    .replace(/[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}/gi, '[redacted]')
    .replace(/\/Users\/[^/\s"':]+/g, '~')
}

/**
 * Sends all this process prints to `stream` through redact, a line at a time: its own text, its
 * children's and what electron-builder's code and the notarizing one print or throw.
 * @param {NodeJS.WriteStream} stream
 */
function redactStream(stream) {
  const write = stream.write.bind(stream)
  let rest = ''
  stream.write = (/** @type {string | Uint8Array} */ chunk) => {
    const text = rest + (typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    const end = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
    rest = text.slice(end)
    return end === 0 || write(redact(text.slice(0, end)))
  }
  process.on('exit', () => rest && write(redact(rest)))
}

// ---- Commands, and what is undone however the script ends ----

const stop = new AbortController()
const execute = promisify(execFile)

/**
 * @param {string} command
 * @param {string[]} args
 */
export function run(command, args) {
  return execute(command, args, { maxBuffer: 64 * 1024 * 1024, signal: stop.signal })
}

/**
 * Runs a long command, its output shown as it comes or written to `file`.
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, file?: string }} [options]
 */
export async function runLong(command, args, { env = process.env, file } = {}) {
  const output = file ? await open(file, 'wx') : null
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ['ignore', output ? output.fd : 'pipe', 'pipe'],
        env,
        signal: stop.signal,
      })
      child.stdout?.setEncoding('utf8').on('data', (text) => process.stdout.write(text))
      child.stderr?.setEncoding('utf8').on('data', (text) => process.stderr.write(text))
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0
          ? resolve(undefined)
          : reject(new Error(`${path.basename(command)} exited with ${code}`)),
      )
    })
  } finally {
    await output?.close()
  }
}

/** Folders to remove and dmgs to eject, the last one first. @type {(() => void)[]} */
const undos = []

function undoLast() {
  const undo = undos.pop()
  try {
    undo?.()
  } catch (error) {
    console.error(`Could not clean up: ${error instanceof Error ? error.message : error}`)
  }
}

/** @param {string} prefix @returns {string} a new folder that only this user can open */
export function temporaryFolder(prefix) {
  const folder = mkdtempSync(prefix)
  undos.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/**
 * Mounts a dmg read-only for `use`, and always ejects it. Mounting and ejecting block, so a signal
 * finds the dmg either mounted and listed in `undos` or not mounted.
 * @template T
 * @param {string} dmg
 * @param {string} mount a new folder
 * @param {(mount: string) => Promise<T>} use
 */
export async function withDmg(dmg, mount, use) {
  await mkdir(mount)
  const flags = ['-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount]
  execFileSync('hdiutil', ['attach', dmg, ...flags], { stdio: 'pipe' })
  undos.push(() => {
    for (let attempt = 1; ; attempt++) {
      try {
        execFileSync('hdiutil', ['detach', '-force', mount], { stdio: 'pipe' })
        return
      } catch (error) {
        if (attempt === 3) throw error
        execFileSync('sleep', ['1'])
      }
    }
  })
  try {
    return await use(mount)
  } finally {
    undoLast()
  }
}

// ---- GitHub ----

/**
 * GitHub's API, through gh's own sign-in: the answer as JSON, or its bytes in `file`.
 * @param {string} route
 * @param {string} [file]
 * @returns {Promise<any>}
 */
export async function github(route, file) {
  if (file) return runLong('gh', ['api', route], { file })
  return JSON.parse((await run('gh', ['api', route])).stdout)
}

/**
 * GitHub's answer to a change.
 * @param {string} method
 * @param {string} route
 * @param {object | null} body
 */
export async function send(method, route, body) {
  const args = ['api', '--method', method, route]
  if (body) {
    const file = path.join(temporaryFolder(path.join(os.tmpdir(), 'yuyu-release-')), 'body.json')
    await writeFile(file, JSON.stringify(body))
    args.push('--input', file)
  }
  const { stdout } = await run('gh', args)
  return stdout.trim() ? JSON.parse(stdout) : null
}

/** @param {string} tag @param {string[]} files */
export const upload = (tag, files) =>
  runLong('gh', ['release', 'upload', tag, '--repo', REPO, '--clobber', ...files])

// ---- Running a script ----

/**
 * Runs a script that holds the certificate: what it prints leaves out names, and what it mounted
 * or left is undone however it ends.
 * @param {(setExitCode: (code: number) => void) => Promise<void>} script
 */
export function runSigning(script) {
  redactStream(process.stdout)
  redactStream(process.stderr)
  const finish = (/** @type {number} */ code) => {
    stop.abort()
    while (undos.length > 0) undoLast()
    process.exit(code)
  }
  let failureCode = 1
  const fail = (/** @type {unknown} */ error) => {
    console.error(error instanceof Error ? error.message : error)
    finish(failureCode)
  }
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    process.on(signal, () => finish(128 + os.constants.signals[signal]))
  }
  process.on('uncaughtException', fail)
  script((code) => {
    failureCode = code
  }).then(() => finish(0), fail)
}
