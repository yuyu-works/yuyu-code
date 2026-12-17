// @ts-check
// Starts a packaged app once on the machine that built it, and passes when its window answers with
// the version it was released as. The release workflow runs it on Linux and Windows:
//
//   node tools/yuyu/smoke-start.mjs <AppImage | setup.exe> <version>
//
// On Windows it installs the app first, as the installer's silent mode does, into a folder of its
// own. The app gets a new data folder, and its window is asked over the DevTools protocol, on a
// port of 127.0.0.1 that Chromium picks. Linux needs a display, such as xvfb-run's. No dependencies.

import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const START_MS = 120_000
const PRODUCT = 'Yuyu Code'

/**
 * Evaluates an expression in a page, over its DevTools address.
 * @param {string} url
 * @param {string} expression
 * @returns {Promise<any>}
 */
function evaluate(url, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => socket.close(), 10_000)
    const params = { expression, awaitPromise: true, returnByValue: true }
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params }))
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(`${data}`)
      if (id !== 1) return
      if (error || result.exceptionDetails) reject(new Error(JSON.stringify(error ?? result)))
      else resolve(result.result.value)
      socket.close()
    }
    socket.onerror = () => reject(new Error('the DevTools connection failed'))
    socket.onclose = () => {
      clearTimeout(timer)
      reject(new Error('the page did not answer'))
    }
  })
}

/**
 * The version the app's window shows once it has drawn, or why there is none yet.
 * @param {string} port
 */
async function shownVersion(port) {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`)
  const pages = /** @type {Record<string, string>[]} */ (await list.json())
  const problems = []
  for (const page of pages) {
    if (page.type !== 'page') continue
    try {
      const answer = await evaluate(
        page.webSocketDebuggerUrl,
        `(async () => document.querySelector('#root')?.childElementCount
          ? (await window.kettu.app.getInfo()).version : null)()`,
      )
      if (answer) return `${answer}`
      problems.push('a page has not drawn yet')
    } catch (error) {
      problems.push(error instanceof Error ? error.message : `${error}`)
    }
  }
  throw new Error(problems.join('; ') || 'no window is open')
}

/** @param {string} installer @param {string} folder @returns {{ program: string, args: string[] }} */
function prepare(installer, folder) {
  if (installer.endsWith('.AppImage')) {
    chmodSync(installer, 0o755)
    // A runner's kernel refuses Chromium's sandbox to a program without an AppArmor profile.
    return { program: installer, args: ['--no-sandbox'] }
  }
  if (!installer.endsWith('-setup.exe')) throw new Error(`cannot start ${installer}`)
  const target = path.join(folder, 'app')
  // NSIS takes /D last and without quotes.
  execFileSync(installer, ['/S', `/D=${target}`], { stdio: 'inherit', timeout: 300_000 })
  const program = path.join(target, `${PRODUCT}.exe`)
  if (!existsSync(program)) throw new Error(`the installer left no ${program}`)
  return { program, args: [] }
}

/** @param {string} folder */
function printLogs(folder) {
  if (!existsSync(folder)) return
  for (const name of readdirSync(folder).filter((file) => file.endsWith('.log'))) {
    const lines = readFileSync(path.join(folder, name), 'utf8').split('\n').slice(-60)
    console.error(`--- ${name}\n${lines.join('\n')}`)
  }
}

async function main() {
  const [installer, version] = process.argv.slice(2)
  if (!installer || !version) {
    throw new Error('usage: node tools/yuyu/smoke-start.mjs <AppImage | setup.exe> <version>')
  }
  const folder = mkdtempSync(path.join(os.tmpdir(), 'yuyu-smoke-'))
  const data = path.join(folder, 'data')
  const { program, args } = prepare(path.resolve(installer), folder)
  const child = spawn(
    program,
    [...args, `--user-data-dir=${data}`, '--remote-debugging-port=0', '--verbose'],
    {
      // Unpacks the AppImage instead of mounting it, which needs no FUSE.
      env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' },
      stdio: 'inherit',
      // A group of its own on Linux, so its processes stop together.
      detached: process.platform !== 'win32',
    },
  )
  /** @type {string | null} */
  let ended = null
  child.on('error', (error) => (ended = error.message))
  child.on('exit', (code, signal) => (ended = `the app ended with ${code ?? signal}`))
  try {
    const deadline = Date.now() + START_MS
    for (let last = 'it opened no DevTools port'; ; await delay(1000)) {
      if (ended !== null) throw new Error(ended)
      if (Date.now() > deadline) throw new Error(`the app did not start: ${last}`)
      const file = path.join(data, 'DevToolsActivePort')
      const port = existsSync(file) ? readFileSync(file, 'utf8').split('\n')[0] : ''
      if (!port) continue
      const shown = await shownVersion(port).catch((/** @type {Error} */ error) => {
        last = error.message
        return null
      })
      if (shown === null) continue
      if (shown !== version) throw new Error(`the app says it is ${shown}, not ${version}`)
      console.log(`${path.basename(installer)} starts and says it is ${shown}`)
      return
    }
  } catch (error) {
    printLogs(path.join(data, 'logs'))
    throw error
  } finally {
    try {
      if (process.platform === 'win32')
        execFileSync('taskkill', ['/T', '/F', '/PID', `${child.pid}`])
      else process.kill(-(/** @type {number} */ (child.pid)), 'SIGKILL')
    } catch {
      // It already ended.
    }
    await delay(1000)
    // Windows may hold its files a little longer; the runner is thrown away anyway.
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
    } catch (error) {
      console.error(`Left ${folder}: ${error}`)
    }
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  },
)
