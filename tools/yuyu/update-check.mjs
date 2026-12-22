// Installs a released version of the app, gives it data, moves it to a newer version and checks
// that the newer one starts with the same sessions, projects, settings, memory, usage and costs. The
// update check workflow runs it on each platform:
//
//   node tools/yuyu/update-check.mjs --old <installer> --new <installer> --from <version>
//     --to <version> --agent <fake agent, bundled> --out <folder> [--feed <folder>] [--fault <name>]
//
// With --feed, a folder holding the newer release's update files as GitHub has them, signed, the
// old app updates itself as a user's does: a local HTTPS server answers for the download service
// and GitHub, and the app finds the update there, downloads and checks it, quits and opens again
// as the newer version. Without it, the newer installer is put over the old app: a build that is
// not signed yet has no update files the old app would take.
//
// --fault breaks the run on purpose, to show that the check fails: `lose-session` deletes a session
// after the move, `wrong-package` installs the old package again, or with --feed changes a byte of
// every package the server sends, and `lose-usage`, `change-cost` and `change-currency` do as they
// say to one usage record after the move.
//
// When everything passes, the last line names what was compared, for other tools to read:
//
//   Checked after the update: sessions, projects, settings, usage, cost
//
// Only for a throwaway machine, such as a CI runner: it installs the app where users have it, uses
// the default data folder, which an update reopens the app on, and stops every copy of the app.
// Writes summary.md, before.json and after.json into --out. No dependencies; Node.js 22.13 or newer.

import { execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Transform } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const PRODUCT = 'Yuyu Code'
const DOWNLOAD_HOST = 'yuyu-code-download.anzhiyu.com'
const USAGE_FAULTS = ['lose-usage', 'change-cost', 'change-currency']
const FAULTS = ['none', 'lose-session', 'wrong-package', ...USAGE_FAULTS]
// What the check sets on the old version and expects on the new one, by path in the settings.
const SETTINGS = {
  'general.language': 'zh-CN',
  'general.sendKey': 'mod-enter',
  'appearance.theme': 'dark',
  'terminal.fontSize': 14,
  'updates.automatic': 'notify',
  // A suggestion after a turn counts as usage too, at a moment nobody can wait for.
  'general.promptSuggestions': false,
}
// Fake agent scenarios that only answer in text, so no turn waits for a permission.
const PROMPTS = ['/tables', '/chinese', '/tables']
const MEMORY_SCOPE = { layer: 'global' }
const MEMORY_DRAFT = {
  title: 'Upgrade smoke memory',
  description: 'A memory entry used by the upgrade smoke test.',
  body: 'This memory must survive an upgrade without changing its text.',
}

/**
 * Usage of earlier days, as Yuyu Code records it: a subscription's turns have no cost and are shown
 * at list prices, a provider's own price gives the others theirs. Each is in a quarter hour of its
 * own, which the database sums by.
 */
const USAGE = [
  { agent: 'claude-code', daysAgo: 3, model: 'claude-sonnet-4-5', tokens: [1200, 340, 5600, 780] },
  { agent: 'claude-code', daysAgo: 3, model: 'claude-sonnet-4-5', tokens: [2100, 450, 7800, 0] },
  { agent: 'claude-code', daysAgo: 1, model: 'claude-sonnet-4-5', tokens: [900, 210, 3400, 120] },
  { agent: 'codex', daysAgo: 3, model: 'gpt-5', tokens: [4000, 800, 1000, 0], cost: 1.25 },
  { agent: 'codex', daysAgo: 2, model: 'deepseek-chat', tokens: [6000, 900, 2000, 0], cost: 8.4 },
  { agent: 'codex', daysAgo: 1, model: 'gpt-5', tokens: [3000, 500, 0, 0], cost: 0.75 },
  { agent: 'codex', daysAgo: 1, model: 'deepseek-chat', tokens: [5000, 700, 0, 0], cost: 3.2 },
].map((row, i) => ({
  ...row,
  key: `ob:update-check:${i}:${row.model}`,
  currency: row.model === 'deepseek-chat' ? 'CNY' : 'USD',
  at: dayStart(-row.daysAgo) + (48 + i) * 900_000,
}))
const COUNTS = ['requests', 'turns', 'input', 'output', 'reasoning', 'cacheRead', 'cacheWrite']

const { values: args } = parseArgs({
  options: {
    old: { type: 'string' },
    new: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    agent: { type: 'string' },
    out: { type: 'string' },
    feed: { type: 'string' },
    fault: { type: 'string', default: 'none' },
  },
})
for (const name of ['old', 'new', 'from', 'to', 'agent', 'out']) {
  if (!args[name]) throw new Error(`--${name} is missing; see the top of ${process.argv[1]}`)
}
if (!FAULTS.includes(args.fault)) throw new Error(`--fault is one of ${FAULTS.join(', ')}`)
const out = path.resolve(args.out)
mkdirSync(out, { recursive: true })
const feed = args.feed ? path.resolve(args.feed) : null
const from = args.from
const to = args.to

const home = os.homedir()
const platform = process.platform
const data =
  platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', PRODUCT)
    : platform === 'win32'
      ? path.join(/** @type {string} */ (process.env.APPDATA), PRODUCT)
      : path.join(home, '.config', PRODUCT)
const installed =
  platform === 'darwin'
    ? `/Applications/${PRODUCT}.app`
    : platform === 'win32'
      ? path.join(/** @type {string} */ (process.env.LOCALAPPDATA), 'Programs', PRODUCT)
      : path.join(home, 'Applications', 'Yuyu-Code-x86_64.AppImage')
const program =
  platform === 'darwin'
    ? path.join(installed, 'Contents', 'MacOS', PRODUCT)
    : platform === 'win32'
      ? path.join(installed, `${PRODUCT}.exe`)
      : installed

/** What was compared, for the line at the end. */
const checked = new Set()

const say = (...line) => console.log(new Date().toISOString().slice(11, 19), ...line)

/** @type {{ check: string, before: string, after: string, ok: boolean }[]} */
const rows = []
function expect(check, ok, before = '', after = '') {
  rows.push({ check, before: `${before}`, after: `${after}`, ok })
  say(ok ? 'PASS' : 'FAIL', check, before === '' ? '' : `${before} -> ${after}`)
  return ok
}

// --- The local update source ---------------------------------------------------------------

let serving = false
const requests = path.join(out, 'requests.log')

/** Changes one byte of a part of a file, wherever the range asked for starts. */
function flip(start, at) {
  let position = start
  return new Transform({
    transform(chunk, _encoding, done) {
      if (at >= position && at < position + chunk.length) {
        chunk = Buffer.from(chunk)
        chunk[at - position] ^= 1
      }
      position += chunk.length
      done(null, chunk)
    },
  })
}

/** Answers for the download service and GitHub's releases with the files in --feed. */
function serve(request, response) {
  const host = (request.headers.host ?? '').split(':')[0]
  const url = new URL(request.url ?? '/', 'https://localhost')
  const latest =
    /^(?:\/yuyu-works\/yuyu-code\/releases)?\/(?:latest\/download|download\/v([^/]+))\/([^/]+)$/
  const match = latest.exec(url.pathname)
  const name = match && (!match[1] || match[1] === to) ? decodeURIComponent(match[2]) : null
  const file = serving && feed && name && !name.includes('/') ? path.join(feed, name) : null
  const range = request.headers.range ?? ''
  const end = (status) =>
    appendFileSync(requests, `${host} ${request.method} ${url.pathname} ${range} ${status}\n`)
  if (!file || !existsSync(file)) {
    end(404)
    response.writeHead(404).end('not found')
    return
  }
  const size = statSync(file).size
  const spoil = args.fault === 'wrong-package' && /\.(zip|exe|AppImage|dmg)$/.test(file)
  // Every part gets a changed byte, since an update may fetch only the parts it lacks.
  const part = (start, last) => {
    const body = createReadStream(file, { start, end: last })
    return spoil ? body.pipe(flip(start, start + Math.floor((last - start) / 2))) : body
  }
  const common = { 'Accept-Ranges': 'bytes', ETag: `"${size}"` }
  const asked = /^bytes=(\d+-\d*(?:, ?\d+-\d*)*)$/.exec(range)
  const ranges = (asked ? asked[1].split(',') : [])
    .map((r) => r.trim().split('-'))
    .map(([a, b]) => [Number(a), b ? Math.min(Number(b), size - 1) : size - 1])
  if (ranges.some(([start]) => start >= size)) {
    end(416)
    response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
    return
  }
  end(ranges.length ? 206 : 200)
  if (ranges.length > 1) {
    // As nginx answers several ranges.
    const heads = ranges.map(
      ([a, b]) =>
        `\r\n--update-check\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${a}-${b}/${size}\r\n\r\n`,
    )
    const tail = '\r\n--update-check--\r\n'
    const length = ranges.reduce((n, [a, b], i) => n + heads[i].length + b - a + 1, tail.length)
    response.writeHead(206, {
      ...common,
      'Content-Type': 'multipart/byteranges; boundary=update-check',
      'Content-Length': length,
    })
    void (async () => {
      for (const [i, [a, b]] of ranges.entries()) {
        response.write(heads[i])
        for await (const chunk of part(a, b)) {
          if (!response.write(chunk)) await new Promise((r) => response.once('drain', r))
        }
      }
      response.end(tail)
    })().catch(() => response.destroy())
    return
  }
  const [start, last] = ranges[0] ?? [0, size - 1]
  response.writeHead(ranges.length ? 206 : 200, {
    ...common,
    'Content-Type': 'application/octet-stream',
    'Content-Length': last - start + 1,
    ...(ranges.length ? { 'Content-Range': `bytes ${start}-${last}/${size}` } : {}),
  })
  if (request.method === 'HEAD') response.end()
  else part(start, last).pipe(response)
}

/** Starts the server on a port of 127.0.0.1, with a certificate made for this run. */
async function startServer() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'update-check-tls-'))
  const key = path.join(folder, 'key.pem')
  const cert = path.join(folder, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=update-check',
    ].concat(['-keyout', key, '-out', cert]),
    // Git for Windows' openssl would take the subject for a path and rewrite it.
    { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' } },
  )
  const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, serve)
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('the server has no port')
  return { port: address.port, close: () => server.close() }
}

// --- Installing, starting and stopping the app ---------------------------------------------

/** Installs an installer where a user's copy would be, over whatever is there. */
function install(installer) {
  const file = path.resolve(installer)
  say('installing', path.basename(file))
  if (platform === 'darwin') {
    const mount = mkdtempSync(path.join(os.tmpdir(), 'update-check-dmg-'))
    execFileSync('hdiutil', [
      'attach',
      '-nobrowse',
      '-readonly',
      '-noautoopen',
      '-mountpoint',
      mount,
      file,
    ])
    try {
      rmSync(installed, { recursive: true, force: true })
      execFileSync('ditto', [path.join(mount, `${PRODUCT}.app`), installed])
    } finally {
      execFileSync('hdiutil', ['detach', mount, '-force'])
    }
  } else if (platform === 'win32') {
    // NSIS takes /D last and without quotes.
    execFileSync(file, ['/S', `/D=${installed}`], { stdio: 'inherit', timeout: 300_000 })
  } else {
    mkdirSync(path.dirname(installed), { recursive: true })
    rmSync(installed, { force: true })
    copyFileSync(file, installed)
    chmodSync(installed, 0o755)
  }
  if (!existsSync(program)) throw new Error(`the installer left no ${program}`)
}

/** The ids of the app's processes. */
function processes() {
  try {
    if (platform === 'win32') {
      const list = execFileSync(
        'tasklist',
        ['/FI', `IMAGENAME eq ${PRODUCT}.exe`, '/FO', 'CSV', '/NH'],
        {
          encoding: 'utf8',
        },
      )
      return [...list.matchAll(/^"[^"]+","(\d+)"/gm)].map((m) => Number(m[1]))
    }
    // Anchored, so that no command which only names the app's path, such as this one, matches.
    const pattern =
      platform === 'darwin' ? `^${installed}/Contents/` : `^(${installed}|/tmp/\\.mount_Yuyu)`
    const list = execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' })
    return list
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(Number)
      .filter((pid) => pid !== process.pid)
  } catch {
    return []
  }
}

/** Stops every copy of the app: asked first, then forced. */
async function stopAll(url) {
  if (url) await cdp(url, 'Browser.close', {}, 5000).catch(() => {})
  for (let i = 0; i < 30 && processes().length; i++) await delay(1000)
  if (!processes().length) return
  say('stopping', processes().length, 'processes of the app')
  // Each may have ended on its own meanwhile.
  const quietly = (stop) => {
    try {
      stop()
    } catch {
      // It ended already.
    }
  }
  if (platform === 'win32') {
    quietly(() =>
      execFileSync('taskkill', ['/T', '/F', '/IM', `${PRODUCT}.exe`], { stdio: 'ignore' }),
    )
  } else {
    for (const pid of processes()) quietly(() => process.kill(pid, 'SIGTERM'))
    for (let i = 0; i < 20 && processes().length; i++) await delay(1000)
    for (const pid of processes()) quietly(() => process.kill(pid, 'SIGKILL'))
  }
  for (let i = 0; i < 20 && processes().length; i++) await delay(1000)
  // A file of a stopped app may stay locked on Windows for a moment.
  await delay(3000)
}

/** Starts the installed app with its DevTools on a port of its own and the update source mapped. */
function launch(port) {
  rmSync(path.join(data, 'DevToolsActivePort'), { force: true })
  const rules = ['github.com', 'api.github.com', DOWNLOAD_HOST].map(
    (host) => `MAP ${host} 127.0.0.1:${port}`,
  )
  const options = [
    `--user-data-dir=${data}`,
    '--remote-debugging-port=0',
    `--host-resolver-rules=${rules.join(', ')}`,
    '--ignore-certificate-errors',
  ]
  const agent = path.resolve(/** @type {string} */ (args.agent))
  // On macOS through Launch Services, as from the Dock and as Squirrel.Mac starts it again.
  const child =
    platform === 'darwin'
      ? spawn(
          'open',
          ['-n', '-g', '--env', `KETTU_FAKE_AGENT=${agent}`, installed, '--args', ...options],
          {
            stdio: 'ignore',
          },
        )
      : spawn(program, options, {
          detached: true,
          stdio: 'ignore',
          env: { ...process.env, KETTU_FAKE_AGENT: agent },
        })
  child.on('error', (error) => say('could not start the app:', error.message))
  child.unref()
}

// --- DevTools -------------------------------------------------------------------------------

/** Sends one DevTools command to a page or the browser. */
function cdp(url, method, params, wait = 60_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => {
      reject(new Error(`${method} had no answer in ${wait / 1000} s`))
      socket.close()
    }, wait)
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }))
    socket.onmessage = ({ data: text }) => {
      const message = JSON.parse(`${text}`)
      if (message.id !== 1) return
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else if (message.result.exceptionDetails) {
        const details = message.result.exceptionDetails
        reject(new Error(details.exception?.description ?? details.text))
      } else resolve(message.result)
      socket.close()
    }
    socket.onerror = () => reject(new Error('the DevTools connection failed'))
    socket.onclose = () => {
      clearTimeout(timer)
      reject(new Error('the page went away'))
    }
  })
}

async function evaluate(url, expression, wait) {
  const params = { expression, awaitPromise: true, returnByValue: true }
  return (await cdp(url, 'Runtime.evaluate', params, wait)).result.value
}

/** A request to the agent host, through the window's own bridge. */
const host = (url, method, params) =>
  evaluate(url, `window.kettu.agents.request(${JSON.stringify(method)}, ${JSON.stringify(params)})`)

/** The DevTools address of the app's window once it has drawn. */
async function ready(ms = 180_000) {
  let last = 'it opened no DevTools port'
  for (const end = Date.now() + ms; Date.now() < end; await delay(1000)) {
    try {
      const file = path.join(data, 'DevToolsActivePort')
      if (!existsSync(file)) continue
      const [port, browser] = readFileSync(file, 'utf8').split('\n')
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      for (const page of list.filter((p) => p.type === 'page')) {
        const drawn = `!!(window.kettu?.agents && document.querySelector('#root')?.childElementCount)`
        if (await evaluate(page.webSocketDebuggerUrl, drawn, 5000).catch(() => false)) {
          return { page: page.webSocketDebuggerUrl, browser: `ws://127.0.0.1:${port}${browser}` }
        }
      }
      last = 'no window has drawn'
    } catch (error) {
      last = error instanceof Error ? error.message : `${error}`
    }
  }
  throw new Error(`the app did not start: ${last}`)
}

async function screenshot(url, name) {
  try {
    const { data: png } = await cdp(url, 'Page.captureScreenshot', { format: 'png' }, 20_000)
    writeFileSync(path.join(out, name), Buffer.from(png, 'base64'))
  } catch (error) {
    say('no screenshot:', error instanceof Error ? error.message : error)
  }
}

/** The whole screen, for a system dialog in front of the app. */
function screen(name) {
  try {
    if (platform === 'darwin') execFileSync('screencapture', ['-x', path.join(out, name)])
  } catch (error) {
    say('no picture of the screen:', error instanceof Error ? error.message : error)
  }
}

// --- Usage ----------------------------------------------------------------------------------

/** The local midnight some days from today. */
function dayStart(days) {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime()
}

const usageFile = path.join(data, 'state', 'usage.db')
// Fixed for the whole run, and past tomorrow in case it goes on over midnight.
const dayStarts = [-4, -3, -2, -1, 0, 1, 2].map(dayStart)
const dayName = (at) => {
  const day = new Date(at)
  const two = (n) => `${n}`.padStart(2, '0')
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`
}

/** Each agent's usage by day, as the usage page asks for it, with a cost per currency. */
async function readUsage(url) {
  const summary = await host(url, 'usage.summary', {
    dayStarts,
    from: dayStarts[0],
    to: dayStarts.at(-1),
    scope: 'kettu',
  })
  const days = summary.days.map((sum) => ({
    agent: sum.agentId,
    day: dayName(dayStarts[sum.day]),
    ...Object.fromEntries(COUNTS.map((name) => [name, sum[name]])),
    // A sum that names no currency is all in dollars.
    costs: Object.fromEntries(
      (sum.currencies ?? [{ currency: 'USD', cost: sum.cost }])
        .map(({ currency, cost }) => [currency, cost])
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
  }))
  days.sort((a, b) => (`${a.day} ${a.agent}` < `${b.day} ${b.agent}` ? -1 : 1))
  return { pricesAsOf: summary.pricesAsOf, days }
}

/** Puts USAGE into the old version's database, in the columns it has, and returns what it took. */
function seedUsage() {
  const db = new DatabaseSync(usageFile)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    const columns = (table) =>
      new Set(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((column) => column.name),
      )
    const known = { usage: columns('usage'), buckets: columns('buckets') }
    const insert = (table, values) => {
      const names = Object.keys(values).filter((name) => known[table].has(name))
      db.prepare(
        `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ).run(...names.map((name) => values[name]))
    }
    // An older database keeps dollars alone, or no cost at all.
    const taken = USAGE.filter((row) => row.currency === 'USD' || known.usage.has('currency')).map(
      (row) => ({ ...row, cost: known.usage.has('cost') ? (row.cost ?? null) : null }),
    )
    db.exec('BEGIN IMMEDIATE')
    for (const { key, agent, model, at, tokens, cost, currency } of taken) {
      const [input, output, cache_read, cache_write] = tokens
      const shared = {
        source: 'kettu',
        agent_id: agent,
        project: '',
        model,
        input,
        output,
        cache_read,
        cache_write,
        cache_write_1h: 0,
        currency,
      }
      const saved = cost === null ? null : 0
      insert('usage', { ...shared, key, at, project: null, turn: 1, cost, saved })
      insert('buckets', {
        ...shared,
        quarter: Math.floor(at / 900_000),
        reported: cost === null ? 0 : known.usage.has('saved') ? 2 : 1,
        rows: 1,
        reasoning: 0,
        turns: 1,
        cost: cost ?? 0,
        saved: 0,
      })
    }
    db.exec('COMMIT')
    return taken
  } finally {
    db.close()
  }
}

/** What the usage page has to show for the seeded rows; a list price's cost is left undefined. */
function expectedUsage(taken) {
  const days = new Map()
  for (const row of taken) {
    const day = dayName(row.at)
    const id = `${day} ${row.agent}`
    const none = Object.fromEntries(COUNTS.map((name) => [name, 0]))
    const sum = days.get(id) ?? { agent: row.agent, day, ...none, costs: {} }
    days.set(id, sum)
    const [input, output, cacheRead, cacheWrite] = row.tokens
    const add = { requests: 1, turns: 1, input, output, cacheRead, cacheWrite }
    for (const [name, count] of Object.entries(add)) sum[name] += count
    sum.costs[row.currency] =
      row.cost === null ? undefined : (sum.costs[row.currency] ?? 0) + row.cost
  }
  return [...days.values()]
}

/** What differs in the days of `before`: which agent, day and figure, from what to what. */
function usageChanges(before, after, sameCost) {
  const changes = []
  for (const old of before) {
    const found = after.find((sum) => sum.agent === old.agent && sum.day === old.day)
    const of = `Usage of ${old.agent} on ${old.day}`
    if (!found) {
      changes.push({ what: of, before: `${old.requests} requests`, after: 'gone' })
      continue
    }
    for (const name of COUNTS) {
      if (old[name] !== found[name]) {
        changes.push({ what: `${of}, ${name}`, before: old[name], after: found[name] })
      }
    }
    const currencies = [old, found].map((sum) => Object.keys(sum.costs).sort().join(' and '))
    if (currencies[0] !== currencies[1]) {
      changes.push({ what: `${of}, currency`, before: currencies[0], after: currencies[1] })
      continue
    }
    for (const [currency, cost] of Object.entries(old.costs)) {
      const now = found.costs[currency]
      if (!sameCost(old, currency, cost, now)) {
        changes.push({ what: `${of}, cost in ${currency}`, before: cost, after: now })
      }
    }
  }
  return changes
}

const equalCost = (a, b) =>
  a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9)

/** Reads the usage until `ok` takes it, since the app counts in the background; else the last. */
async function untilUsage(url, ok, ms = 30_000) {
  let usage = await readUsage(url)
  for (const end = Date.now() + ms; !ok(usage) && Date.now() < end;) {
    await delay(1000)
    usage = await readUsage(url)
  }
  return usage
}

const turnsOf = (days, agent) =>
  days.filter((sum) => sum.agent === agent).reduce((turns, sum) => turns + sum.turns, 0)

/** Breaks one record of the stopped app's database, in its row and in the sum the app reads. */
function breakUsage() {
  const db = new DatabaseSync(usageFile)
  try {
    const row = USAGE[args.fault === 'lose-usage' ? 0 : args.fault === 'change-cost' ? 3 : 4]
    const change = {
      'lose-usage': (table) => `DELETE FROM ${table}`,
      'change-cost': (table) => `UPDATE ${table} SET cost = cost + 1`,
      'change-currency': (table) => `UPDATE ${table} SET currency = 'USD'`,
    }[args.fault]
    const changed =
      Number(db.prepare(`${change('usage')} WHERE key = ?`).run(row.key).changes) +
      Number(
        db
          .prepare(`${change('buckets')} WHERE quarter = ? AND agent_id = ?`)
          .run(Math.floor(row.at / 900_000), row.agent).changes,
      )
    if (changed !== 2) throw new Error(`${args.fault} changed ${changed} rows instead of 2`)
  } finally {
    db.close()
  }
}

/** Compares the usage with the old version's, then takes another turn and compares again. */
async function checkUsage(url, before, taken, sessionId) {
  const billed = expectedUsage(taken)
  let samePrices = true
  // A list price may change with the version; a cost that was billed may not.
  const sameCost = (sum, currency, old, now) => {
    const seeded = billed.find((s) => s.agent === sum.agent && s.day === sum.day)
    if (samePrices || seeded?.costs[currency] !== undefined) return equalCost(old, now)
    return old === null || typeof now === 'number'
  }
  const changesIn = (usage, days = before.days) => {
    samePrices = usage.pricesAsOf === before.pricesAsOf
    return usageChanges(days, usage.days, sameCost)
  }
  const after = await untilUsage(url, (usage) => !changesIn(usage).length)
  const changes = changesIn(after)
  const said = (sum) => {
    const costs = Object.entries(sum.costs).map(([c, cost]) =>
      cost === null ? 'no price' : `${cost} ${c}`,
    )
    return `${sum.requests} requests, ${sum.input + sum.output + sum.reasoning + sum.cacheRead + sum.cacheWrite} tokens, ${costs.join(' and ')}`
  }
  for (const old of before.days) {
    const of = `Usage of ${old.agent} on ${old.day}`
    if (changes.some((change) => change.what.startsWith(of))) continue
    const kept = after.days.find((sum) => sum.agent === old.agent && sum.day === old.day)
    expect(of, true, said(old), said(kept))
  }
  for (const change of changes) expect(change.what, false, change.before, change.after)
  if (!samePrices) {
    say(`list prices are of ${after.pricesAsOf}, not ${before.pricesAsOf}: estimates may differ`)
  }
  checked.add('usage')
  if (taken.some((row) => row.cost !== null)) checked.add('cost')

  await takeTurn(url, sessionId, PROMPTS[0])
  const turns = turnsOf(after.days, 'fake-agent')
  const later = await untilUsage(url, ({ days }) => turnsOf(days, 'fake-agent') > turns)
  const now = turnsOf(later.days, 'fake-agent')
  expect('A new turn is recorded', now === turns + 1, `${turns} turns`, `${now} turns`)
  const others = after.days.filter((sum) => sum.agent !== 'fake-agent')
  const lost = usageChanges(others, later.days, (_sum, _currency, old, next) =>
    equalCost(old, next),
  )
  expect(
    'The new turn leaves earlier usage alone',
    lost.length === 0,
    '',
    lost.map((c) => `${c.what}: ${c.before} -> ${c.after}`).join('; ') || 'all kept',
  )
  return { after, later }
}

// --- What the check compares ----------------------------------------------------------------

const valueAt = (object, key) => key.split('.').reduce((o, k) => o?.[k], object)

/** Keep message content while dropping timestamps and other runtime-only fields. */
function messageShape(entry) {
  if (entry.kind === 'user' || entry.kind === 'session_message') {
    return { kind: entry.kind, id: entry.id, content: entry.content }
  }
  if (entry.kind === 'agent' || entry.kind === 'thought') {
    return { kind: entry.kind, id: entry.id, markdown: entry.markdown }
  }
  return null
}

/** The version, settings, projects, sessions, messages and memory the check set. */
async function snapshot(url) {
  const info = await evaluate(url, 'window.kettu.app.getInfo()')
  const all = await evaluate(url, 'window.kettu.settings.get()')
  const settings = Object.fromEntries(Object.keys(SETTINGS).map((key) => [key, valueAt(all, key)]))
  const projects = (await host(url, 'projects.list')).map((p) => p.path).sort()
  const sessions = []
  for (const session of await host(url, 'sessions.list', {})) {
    let entryCount
    let messages
    try {
      const entries = (await host(url, 'sessions.snapshot', { sessionId: session.id })).entries
      entryCount = entries.length
      messages = entries.map(messageShape).filter(Boolean)
    } catch (error) {
      entryCount = `unreadable: ${error instanceof Error ? error.message : error}`
      messages = []
    }
    sessions.push({
      id: session.id,
      title: session.title,
      project: session.projectPath,
      entryCount,
      messages,
    })
  }
  sessions.sort((a, b) => (a.id < b.id ? -1 : 1))
  const memory = (await host(url, 'memory.list', { scope: MEMORY_SCOPE }))
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      description: entry.description,
      body: entry.body,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  return { version: info.version, settings, projects, sessions, memory }
}

/** Waits until a session's status passes `ok`, and returns it. */
async function untilSession(url, id, ok, what, ms = 90_000) {
  let status = 'missing'
  for (const end = Date.now() + ms; Date.now() < end; await delay(500)) {
    const session = (await host(url, 'sessions.list', {})).find((s) => s.id === id)
    status = session?.status ?? 'missing'
    if (session && ok(session)) return session
  }
  throw new Error(`session ${id} did not ${what}: it is ${status}`)
}

/** Sends a prompt and waits for the turn to end. */
async function takeTurn(url, sessionId, prompt) {
  await host(url, 'sessions.prompt', { sessionId, content: [{ type: 'text', text: prompt }] })
  await untilSession(
    url,
    sessionId,
    (s) => s.status === 'running',
    'take the prompt',
    30_000,
  ).catch(() => {})
  await untilSession(url, sessionId, (s) => s.status === 'ready', 'finish its turn')
}

/** Sets the settings, adds projects and fills a fake-agent session with several messages. */
async function seed(url) {
  const patch = {}
  for (const [key, value] of Object.entries(SETTINGS)) {
    const [group, name] = key.split('.')
    patch[group] = { ...patch[group], [name]: value }
  }
  // The proxy off: the runner has none, and a system one must not take the update requests.
  patch.proxy = { mode: 'off' }
  await evaluate(url, `window.kettu.settings.update(${JSON.stringify(patch)}).then(() => true)`)
  const folder = path.join(home, 'update-check-projects')
  const projects = []
  for (const name of ['alpha', 'beta']) {
    const project = path.join(folder, name)
    mkdirSync(project, { recursive: true })
    writeFileSync(path.join(project, 'README.md'), `# ${name}\n`)
    projects.push((await host(url, 'projects.add', { path: project })).path)
  }
  const ids = []
  for (const [i, projectPath] of [...projects, null].entries()) {
    const session = await host(url, 'sessions.create', { agentId: 'fake-agent', projectPath })
    await host(url, 'sessions.open', { sessionId: session.id })
    await untilSession(url, session.id, (s) => s.status === 'ready', 'start')
    const prompts = i === 0 ? PROMPTS : [PROMPTS[i]]
    for (const prompt of prompts) await takeTurn(url, session.id, prompt)
    await host(url, 'sessions.rename', { sessionId: session.id, title: `Upgrade check ${i + 1}` })
    ids.push(session.id)
  }
  await host(url, 'memory.save', { scope: MEMORY_SCOPE, id: null, draft: MEMORY_DRAFT })
  return ids
}

// Where the app logs: beside the data folder when started with it, and on macOS in the system's
// folder when started without, as after an update.
const logFolders = [
  path.join(data, 'logs'),
  ...(platform === 'darwin' ? [path.join(home, 'Library', 'Logs', PRODUCT)] : []),
]

/** Returns migration failures, while ignoring successful "Migrated ..." info messages. */
function migrationErrors() {
  const errors = []
  for (const folder of logFolders) {
    if (!existsSync(folder)) continue
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.log'))) {
      const file = path.join(folder, name)
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!/migrat/i.test(line)) continue
        let message = line
        try {
          const parsed = JSON.parse(line)
          message = parsed.message ?? line
          if (
            parsed.level &&
            parsed.level !== 'error' &&
            !/fail|cannot|could not|unable|error/i.test(message)
          ) {
            continue
          }
        } catch {
          // Plain-text lines are checked by the failure words below.
        }
        if (/fail|cannot|could not|unable|error/i.test(message)) {
          errors.push(`${name}: ${message}`)
        }
      }
    }
  }
  return errors
}

/** The versions the app wrote at each start, from its logs. */
function started() {
  return logFolders.flatMap((folder) => {
    try {
      const log = readFileSync(path.join(folder, 'main.log'), 'utf8')
      return [...log.matchAll(/"message":"Yuyu Code (\d+\.\d+\.\d+[^ "]*) on /g)].map((m) => m[1])
    } catch {
      return []
    }
  })
}

/** What an update that does not finish leaves running, and the version on disk on macOS. */
function traces() {
  try {
    const list = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' })
    const ours = list
      .split('\n')
      .filter((l) => /Yuyu Code|ShipIt/.test(l) && !/ps -axo|update-check/.test(l))
    const kinds = ours.map((l) =>
      l.trim().split(/\s+/).slice(2).join(' ').replace(/ --.*/, '').slice(-60),
    )
    const disk =
      platform === 'darwin'
        ? execFileSync(
            '/usr/bin/plutil',
            ['-extract', 'CFBundleShortVersionString', 'raw', `${installed}/Contents/Info.plist`],
            {
              encoding: 'utf8',
            },
          ).trim()
        : ''
    return `${disk ? `${disk} on disk; ` : ''}${[...new Set(kinds)].join(' | ') || 'none'}`
  } catch (error) {
    return `unknown: ${error instanceof Error ? error.message : error}`
  }
}

/** The old app finds the update, downloads it, quits and opens again as `to`, by itself. */
async function update(url) {
  serving = true
  const check = `(async () => {
    await window.kettu.updates.check()
    await new Promise((r) => setTimeout(r, 1500))
    return window.kettu.updates.getStatus()
  })()`
  const found = await evaluate(url, check)
  const offered = found.state.kind === 'available' ? found.state.version : found.state.kind
  if (!expect('The old version finds the update', offered === to, from, offered)) {
    say(JSON.stringify(found).slice(0, 800))
    return false
  }
  const runs = started().length
  const begun = Date.now()
  // The page goes away when the app quits for the update, which ends this request.
  evaluate(url, 'window.kettu.updates.download().then(() => true)', 600_000).catch(() => {})
  let last = ''
  let traced = ''
  let failure = ''
  while (Date.now() - begun < 600_000 && started().length === runs) {
    const status = await evaluate(url, 'window.kettu.updates.getStatus()', 5000).catch(() => null)
    const kind = status
      ? `${status.state.kind}${status.phase ? `/${status.phase}` : ''}`
      : 'no window'
    if (kind !== last) say('update:', (last = kind))
    const seen = traces()
    if (seen !== traced) say(`processes, ${(traced = seen)}`)
    if (status?.state.kind === 'error') {
      failure = status.state.message ?? JSON.stringify(status.state)
      break
    }
    await delay(1000)
  }
  const seconds = Math.round((Date.now() - begun) / 1000)
  const now = started().slice(runs)
  if (!now.length) {
    screen('update.png')
    // Squirrel.Mac's installer keeps a log of its own.
    const shipIt = path.join(home, 'Library', 'Caches', 'com.anzhiyu.yuyucode.ShipIt')
    for (const name of existsSync(shipIt) ? readdirSync(shipIt) : []) {
      if (name.endsWith('.log'))
        console.log(`--- ${name}\n${readFileSync(path.join(shipIt, name), 'utf8')}`)
    }
  }
  const reopened = now.at(-1) ?? (failure ? `refused: ${failure}` : 'not in 10 minutes')
  expect(`It updates and opens again by itself (${seconds} s)`, reopened === to, from, reopened)
  if (now.length) await delay(10_000) // let the reopened app settle before it is stopped
  return reopened === to
}

// --- The run --------------------------------------------------------------------------------

async function main() {
  say(`${from} -> ${to} on ${platform}, ${feed ? 'by its own update' : 'by the new installer'}`)
  if (existsSync(data)) throw new Error(`${data} is there already; run this on a fresh machine`)
  const server = await startServer()
  /** @type {{ page: string, browser: string } | null} */
  let app = null
  try {
    install(/** @type {string} */ (args.old))
    launch(server.port)
    app = await ready().catch((error) => {
      screen('old-start.png')
      throw error
    })
    await readUsage(app.page) // answered once the app has made its database
    const taken = seedUsage()
    const seeded = await seed(app.page)
    const before = await snapshot(app.page)
    const expected = expectedUsage(taken)
    const unlike = (usage) =>
      usageChanges(expected, usage.days, (_sum, _currency, cost, shown) =>
        cost === undefined ? typeof shown === 'number' : equalCost(cost, shown),
      )
    // Every prompt is a turn; the first session takes them all and the other two one each.
    const turns = PROMPTS.length + 2
    const usage = await untilUsage(
      app.page,
      (u) => !unlike(u).length && turnsOf(u.days, 'fake-agent') === turns,
    )
    writeFileSync(
      path.join(out, 'before.json'),
      `${JSON.stringify({ ...before, usage }, null, 2)}\n`,
    )
    const wrong = unlike(usage).map((c) => `${c.what}: ${c.before} -> ${c.after}`)
    if (turnsOf(usage.days, 'fake-agent') !== turns) wrong.push(`not ${turns} turns of fake-agent`)
    if (wrong.length) throw new Error(`${from} does not show the usage made: ${wrong.join('; ')}`)
    expect('The old version starts', before.version === from, from, before.version)
    for (const [key, value] of Object.entries(SETTINGS)) {
      if (before.settings[key] !== value) throw new Error(`${key} did not take ${value} on ${from}`)
    }
    say(
      `made ${before.sessions.length} session(s), ${before.projects.length} project(s) and ${before.memory.length} memory entr(y/ies)`,
    )
    if (taken.length < USAGE.length)
      say(`${from} keeps no currency: usage was made in dollars only`)

    if (feed) {
      await update(app.page)
    } else {
      await stopAll(app.browser)
      install(/** @type {string} */ (args.fault === 'wrong-package' ? args.old : args.new))
    }
    await stopAll(null)
    if (USAGE_FAULTS.includes(args.fault)) breakUsage()
    launch(server.port)
    app = await ready().catch((error) => {
      screen('new-start.png')
      throw error
    })
    if (args.fault === 'lose-session')
      await host(app.page, 'sessions.delete', { sessionId: seeded[0] })
    const after = await snapshot(app.page)
    writeFileSync(path.join(out, 'after.json'), `${JSON.stringify(after, null, 2)}\n`)
    await screenshot(app.page, 'after.png')

    expect('The new version starts', after.version === to, from, after.version)
    for (const key of Object.keys(SETTINGS)) {
      expect(
        `Setting ${key}`,
        before.settings[key] === after.settings[key],
        before.settings[key],
        after.settings[key],
      )
    }
    checked.add('settings')
    expect(
      'Projects',
      before.projects.length === after.projects.length,
      before.projects.length,
      after.projects.length,
    )
    const lost = before.projects.filter((p) => !after.projects.includes(p))
    expect('Every project is kept', lost.length === 0, '', lost.join(', ') || 'all kept')
    checked.add('projects')
    expect(
      'Sessions',
      before.sessions.length === after.sessions.length,
      before.sessions.length,
      after.sessions.length,
    )
    for (const session of before.sessions) {
      const kept = after.sessions.find((s) => s.id === session.id)
      const said = (s) =>
        s
          ? `${JSON.stringify(s.title)}, ${s.entryCount} entries, ${s.messages.length} messages`
          : 'gone'
      const same =
        !!kept &&
        kept.title === session.title &&
        kept.project === session.project &&
        kept.entryCount === session.entryCount &&
        JSON.stringify(kept.messages) === JSON.stringify(session.messages)
      expect(`Session ${session.id.slice(0, 8)}`, same, said(session), said(kept))
    }
    checked.add('sessions')
    expect(
      'Memory entries',
      before.memory.length === after.memory.length,
      before.memory.length,
      after.memory.length,
    )
    const missingMemory = before.memory.filter(
      (entry) => !after.memory.some((kept) => JSON.stringify(kept) === JSON.stringify(entry)),
    )
    expect(
      'Every memory entry is kept',
      missingMemory.length === 0,
      '',
      missingMemory.map((m) => m.id).join(', ') || 'all kept',
    )
    const read = await checkUsage(app.page, usage, taken, seeded.at(-1))
    writeFileSync(
      path.join(out, 'after.json'),
      `${JSON.stringify({ ...after, usage: read.after, usageAfterTurn: read.later }, null, 2)}\n`,
    )
    const migrationFailures = migrationErrors()
    expect(
      'No migration errors in logs',
      migrationFailures.length === 0,
      '',
      migrationFailures.join(' | ').slice(0, 600) || 'none',
    )
  } catch (error) {
    expect(`The check ran to the end: ${error instanceof Error ? error.message : error}`, false)
    if (app) await screenshot(app.page, 'failed.png')
  } finally {
    await stopAll(null)
    server.close()
  }
}

function report() {
  const failed = rows.filter((row) => !row.ok)
  const how = feed ? 'its own update' : 'the new installer over it'
  const lines = [
    `### ${failed.length ? 'Failed' : 'Passed'}: ${platform}, ${from} to ${to} by ${how}`,
    '',
    ...(args.fault !== 'none' ? [`Broken on purpose: \`${args.fault}\`.`, ''] : []),
    '| Check | Before | After | |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| ${r.check.replaceAll('|', '/')} | ${r.before} | ${r.after} | ${r.ok ? 'pass' : '**FAIL**'} |`,
    ),
    '',
  ]
  writeFileSync(path.join(out, 'summary.md'), lines.join('\n'))
  if (failed.length) {
    for (const [i, folder] of logFolders.entries()) {
      for (const name of ['main.log', 'agent-host.log']) {
        const file = path.join(folder, name)
        if (!existsSync(file)) continue
        const tail = readFileSync(file, 'utf8').split('\n').slice(-120)
        console.log(`--- ${file}\n${tail.map((l) => l.slice(0, 600)).join('\n')}`)
      }
      if (!existsSync(folder)) continue
      const copy = path.join(out, i ? `logs-${i}` : 'logs')
      mkdirSync(copy, { recursive: true })
      for (const name of readdirSync(folder)) {
        if (name.endsWith('.log')) copyFileSync(path.join(folder, name), path.join(copy, name))
      }
    }
    if (existsSync(requests)) console.log(`--- requests\n${readFileSync(requests, 'utf8')}`)
  }
  console.log(lines.join('\n'))
  if (!failed.length) {
    const order = ['sessions', 'projects', 'settings', 'usage', 'cost']
    const names = order.filter((name) => checked.has(name))
    console.log(`Checked after the update: ${names.join(', ')}`)
  }
  return failed.length ? 1 : 0
}

main().then(
  () => process.exit(report()),
  (error) => {
    console.error(error)
    process.exit(1)
  },
)
