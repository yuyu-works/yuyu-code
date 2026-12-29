import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout } from 'node:timers'

const { env } = process
const dir = env.FAKE_DEVECO_DIR
const mode = env.FAKE_DEVECO_MODE
const args = process.argv.slice(2)
const port = Number(args[args.indexOf('--port') + 1])
const user = env.DEVECO_SERVER_USERNAME
const password = env.DEVECO_SERVER_PASSWORD
const fingerprint = (value) =>
  createHash('sha256')
    .update(value ?? '')
    .digest('hex')
if (mode === 'launcher') {
  spawn(process.execPath, process.argv.slice(1), {
    env: { ...env, FAKE_DEVECO_MODE: 'child' },
    stdio: 'inherit',
  })
} else {
  serve()
}

function serve() {
  const start = {
    pid: process.pid,
    args,
    cwd: process.cwd(),
    empty: readdirSync('.').length === 0,
    isolated:
      env.DEVECO_DISABLE_PROJECT_CONFIG === '1' &&
      env.DEVECO_PURE === '1' &&
      env.DEVECO_DISABLE_AUTOUPDATE === '1',
    userHash: fingerprint(user),
    passwordHash: fingerprint(password),
  }
  appendFileSync(join(dir, 'starts'), JSON.stringify(start) + '\n')
  if (!user || !password || user === 'inherited' || password === 'inherited') process.exit(1)
  if (args[0] !== 'serve' || !port) process.exit(1)

  // Even a broken reader must not leave the fixture running indefinitely.
  setTimeout(() => process.exit(1), 20_000)
  if (mode === 'exit') process.exit(1)
  if (mode === 'detached') {
    // Keep the stdout pipe open beyond the lifetime of the entire server group.
    const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], {
      cwd: dir,
      env: {},
      detached: true,
      stdio: ['ignore', 'inherit', 'ignore'],
    })
    helper.unref()
    appendFileSync(join(dir, 'helper.pid'), String(helper.pid))
  }
  if (mode === 'child') process.on('SIGTERM', () => {})
  if (mode !== 'silent') {
    const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
    createServer((request, response) => {
      appendFileSync(join(dir, 'requests'), request.url + '\n')
      if (request.method !== 'GET' || request.headers.authorization !== auth) {
        response.writeHead(403).end()
        return
      }
      if (mode === 'hang') return
      if (mode === 'disconnect') process.exit(1)
      if (mode === 'redirect' && request.url === '/stats/quota') {
        response.writeHead(302, { location: '/other' }).end()
        return
      }
      const body = env.FAKE_DEVECO_BODY ?? '{"hourly":{"enabled":true,"used":1,"total":4}}'
      response.writeHead(Number(env.FAKE_DEVECO_STATUS ?? 200))
      response.end(mode === 'oversize' ? body.padEnd(65_537) : body)
    }).listen(port, '127.0.0.1', () => {
      process.stdout.write('deveco server listening on http://127.0.0.1:' + port + '\n')
    })
  }
}
