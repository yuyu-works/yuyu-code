// Throwaway experiment: does the last onboarding step ever get its agents on Windows?
//
//   node tools/yuyu/onboarding-agents-check.mjs --app <Yuyu Code.exe> --scenario <name> --out <dir>
//
// Only for a CI runner: it changes the machine's PATH and starts the installed app.

import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
  options: {
    app: { type: 'string' },
    scenario: { type: 'string' },
    out: { type: 'string' },
    seconds: { type: 'string', default: '150' },
  },
})
const out = path.resolve(args.out)
mkdirSync(out, { recursive: true })
const say = (...line) => console.log(new Date().toISOString().slice(11, 19), ...line)

// --- The machine ---

const tools = mkdtempSync(path.join(os.tmpdir(), 'tools-'))
const node = process.execPath
// A CLI that answers as OpenCode does, so that there is an agent to find.
writeFileSync(path.join(tools, 'opencode.cmd'), '@echo opencode 2.0.40\r\n')
const front = [tools]

const SCENARIOS = {
  plain() {},
  // As version managers and npm's `node` package put it on PATH.
  'node-cmd'() {
    writeFileSync(path.join(tools, 'node.cmd'), `@"${node}" %*\r\n`)
  },
  // A node.exe Windows refuses to start.
  'node-broken'() {
    writeFileSync(path.join(tools, 'node.exe'), 'not a program')
  },
  // A CLI that leaves a helper running, which holds the CLI's output open.
  helper() {
    const script = path.join(tools, 'helper.js')
    writeFileSync(script, 'setTimeout(() => {}, 15 * 60_000)\n')
    writeFileSync(
      path.join(tools, 'opencode.cmd'),
      `@start "" /b "${node}" "${script}"\r\n@echo opencode 2.0.40\r\n`,
    )
  },
  // A CLI that never answers.
  hang() {
    const script = path.join(tools, 'hang.js')
    writeFileSync(script, 'setInterval(() => {}, 1000)\n')
    writeFileSync(path.join(tools, 'opencode.cmd'), `@"${node}" "${script}"\r\n`)
  },
  // A network folder that is gone, as a share of the office is at home.
  'dead-share'() {
    front.unshift('\\\\192.0.2.1\\tools')
  },
  'dead-shares'() {
    front.unshift('\\\\192.0.2.1\\tools', '\\\\192.0.2.2\\tools', '\\\\192.0.2.3\\tools')
  },
}
SCENARIOS[args.scenario]()

const powershell = (command) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
  }).trim()
const machinePath = powershell("[Environment]::GetEnvironmentVariable('Path', 'Machine')")
const next = [...front, machinePath].join(';')
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "[Environment]::SetEnvironmentVariable('Path', $env:NEXT_PATH, 'Machine')",
  ],
  { env: { ...process.env, NEXT_PATH: next }, stdio: 'inherit' },
)
say('PATH starts with', front.join(' ; '))

// --- The app ---

const data = mkdtempSync(path.join(os.tmpdir(), 'yuyu-data-'))
const child = spawn(
  path.resolve(args.app),
  [
    `--user-data-dir=${data}`,
    '--remote-debugging-port=0',
    '--host-resolver-rules=MAP yuyu-code-download.anzhiyu.com ~NOTFOUND',
  ],
  {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, Path: [...front, process.env.Path ?? process.env.PATH].join(';') },
  },
)
child.unref()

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

async function page(ms = 180_000) {
  let last = 'it opened no DevTools port'
  for (const end = Date.now() + ms; Date.now() < end; await delay(1000)) {
    try {
      const file = path.join(data, 'DevToolsActivePort')
      if (!existsSync(file)) continue
      const [port] = readFileSync(file, 'utf8').split('\n')
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      for (const found of list.filter((p) => p.type === 'page')) {
        const drawn = `!!document.querySelector('.kob')`
        if (await evaluate(found.webSocketDebuggerUrl, drawn, 5000).catch(() => false)) {
          return found.webSocketDebuggerUrl
        }
      }
      last = 'no window shows the onboarding'
    } catch (error) {
      last = `${error}`
    }
  }
  throw new Error(`the app did not start: ${last}`)
}

async function screenshot(url, name) {
  const { data: png } = await cdp(url, 'Page.captureScreenshot', { format: 'png' }, 20_000)
  writeFileSync(path.join(out, name), Buffer.from(png, 'base64'))
}

// What the last step shows.
const STEP = `(() => {
  const title = document.querySelector('.kob-title')?.textContent ?? null
  const foot = [...document.querySelectorAll('.kob-foot button')]
  return {
    title,
    looking: !!document.querySelector('.kob-fine[role=status], [role=status] .kob-fine'),
    says: [...document.querySelectorAll('[role=status] .kob-fine')].map((p) => p.textContent),
    notice: document.querySelector('.kob-notice')?.textContent ?? null,
    agents: [...document.querySelectorAll('.kob-agent b')].map((b) => b.textContent),
    buttons: foot.map((b) => b.textContent.trim() + (b.disabled ? ' (disabled)' : '')),
  }
})()`

const started = Date.now()
const url = await page()
const report = { scenario: args.scenario, windowAfterSeconds: (Date.now() - started) / 1000 }
say('the window shows the onboarding')
// Welcome, then the choice: the second way, which needs no account.
await evaluate(url, `document.querySelector('.kob-cta button').click()`)
await delay(1500)
await evaluate(url, `document.querySelectorAll('.kob-opts [role=radio]')[1].click()`)
await delay(500)
await evaluate(url, `[...document.querySelectorAll('.kob-card__foot button')].at(-1).click()`)
await delay(1500)

const seen = []
let last = ''
const from = Date.now()
const end = from + Number(args.seconds) * 1000
while (Date.now() < end) {
  const step = await evaluate(url, STEP)
  const line = JSON.stringify(step)
  if (line !== last) {
    last = line
    const at = Math.round((Date.now() - from) / 1000)
    seen.push({ atSeconds: at, ...step })
    say(`after ${at} s:`, line)
    await screenshot(url, `step-${String(at).padStart(3, '0')}s.png`)
  }
  if (!step.looking && (step.agents.length > 0 || step.notice)) break
  await delay(1000)
}
await screenshot(url, 'end.png')
report.steps = seen
report.waitedSeconds = Math.round((Date.now() - from) / 1000)
report.stuck = seen.at(-1)?.looking === true
const ask = `Promise.race([
  window.kettu.agents.request('agents.list', undefined).then(
    (list) => 'answered: ' + list.length + ' agents, ready: ' +
      list.filter((s) => s.state === 'available' && s.registered !== false).map((s) => s.name),
    (error) => 'failed: ' + (error?.message ?? error),
  ),
  new Promise((done) => setTimeout(() => done('no answer in 20 s'), 20_000)),
])`
report.list = await evaluate(url, ask).catch((error) => `${error}`)
const env = `window.kettu.agents.request('agents.environment', undefined).then(
  (info) => JSON.stringify(info), (error) => 'failed: ' + (error?.message ?? error))`
report.environment = await evaluate(url, env).catch((error) => `${error}`)
say('agents.list', report.list)

const logs = path.join(data, 'logs')
if (existsSync(logs)) cpSync(logs, path.join(out, 'logs'), { recursive: true })
for (const name of ['main.log', 'agent-host.log']) {
  const file = path.join(logs, name)
  if (!existsSync(file)) continue
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => /unhandled|reject|detect|spawn|could not|failed/i.test(line))
  report[name] = lines.slice(0, 30)
}
writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' })
process.exit(0)
