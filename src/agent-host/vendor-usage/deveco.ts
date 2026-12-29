import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { t } from '../i18n'
import { loopbackFetch } from '../network'
import { within } from '../path-completion'
import { processControl } from '../process-tree'
import { freePort, readBody, vendorSpawnSpec, type VendorUsage } from './common'
import { parseDevEcoQuota } from './deveco-quota'

interface ReadOptions {
  platform?: Platform
  signal?: AbortSignal
  timeoutMs?: number
}

// Only send credentials once our child has bound the chosen port. Never follow a URL from stdout.
function waitForServer(server: ChildProcess, url: string, signal: AbortSignal): Promise<void> {
  const marker = `deveco server listening on ${url}\n`
  return new Promise((resolve) => {
    let tail = ''
    const onData = (chunk: string): void => {
      const text = tail + chunk.replaceAll('\r', '')
      if (text.includes(marker)) finish()
      else tail = text.slice(-marker.length)
    }
    const finish = (): void => {
      signal.removeEventListener('abort', finish)
      server.stdout!.off('data', onData)
      resolve()
    }
    server.stdout!.setEncoding('utf8').on('data', onData)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

async function stopServer(
  server: ChildProcess,
  closed: Promise<boolean>,
  quitting: boolean,
): Promise<void> {
  const { pid } = server
  if (!pid) return
  if (process.platform === 'win32') {
    // Both a batch shim and a Node entry script can have a child running the actual server.
    if (server.exitCode === null && server.signalCode === null) {
      await processControl('win32')
        .taskkill([pid], { quitting })
        .catch(() => {})
      if (server.exitCode === null && server.signalCode === null) server.kill()
    }
  } else {
    // The launcher can exit first. Its child still holds stdout and shares its private group.
    const killGroup = (signal: NodeJS.Signals): void => {
      try {
        process.kill(-pid, signal)
      } catch {
        // The group has already exited.
      }
    }
    killGroup('SIGTERM')
    if (await within(closed, 750, false)) return
    killGroup('SIGKILL')
  }
  // A detached helper can hold the pipe open even after the server's group is gone.
  if (!(await within(closed, 1500, false))) server.stdout?.destroy()
}

export async function readDevEcoQuota(
  command: string,
  baseArgs: string[],
  env: NodeJS.ProcessEnv,
  options: ReadOptions = {},
): Promise<VendorUsage | null | 'unsupported'> {
  const port = await freePort(t('usageRead.deveco.noPort'))
  const url = `http://127.0.0.1:${port}`
  const { file, args, windowsVerbatimArguments } = vendorSpawnSpec(
    command,
    [...baseArgs, 'serve', '--hostname', '127.0.0.1', '--port', String(port), '--mdns', 'false'],
    options.platform,
  )
  const username = randomBytes(16).toString('hex')
  const password = randomBytes(32).toString('hex')
  const childEnv = { ...env }
  for (const key of Object.keys(childEnv)) {
    if (/^DEVECO_(SERVER_.*|DISABLE_PROJECT_CONFIG|PURE|DISABLE_AUTOUPDATE)$/i.test(key)) {
      delete childEnv[key]
    }
  }
  const timeout = AbortSignal.timeout(Math.min(12_000, options.timeoutMs ?? 12_000))
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'deveco-quota-')).catch(() => {
    throw new Error(t('usageRead.deveco.unavailable'))
  })
  try {
    if (options.signal?.aborted) throw new Error(t('usageRead.deveco.exited'))
    let server: ChildProcess
    try {
      server = spawn(file, args, {
        cwd,
        env: {
          ...childEnv,
          DEVECO_SERVER_USERNAME: username,
          DEVECO_SERVER_PASSWORD: password,
          DEVECO_DISABLE_PROJECT_CONFIG: '1',
          DEVECO_PURE: '1',
          DEVECO_DISABLE_AUTOUPDATE: '1',
        },
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: process.platform !== 'win32',
        windowsHide: true,
        windowsVerbatimArguments,
      })
    } catch {
      // A synchronous spawn error can quote environment values.
      throw new Error(t('usageRead.deveco.exited'))
    }
    const stop = new AbortController()
    server.on('error', () => stop.abort())
    server.once('exit', () => stop.abort())
    server.stdout!.on('error', () => stop.abort())
    const closed = new Promise<boolean>((resolve) => server.once('close', () => resolve(true)))
    const signal = AbortSignal.any([
      stop.signal,
      timeout,
      ...(options.signal ? [options.signal] : []),
    ])
    const checkStopped = (): void => {
      if (timeout.aborted) throw new Error(t('usageRead.deveco.timedOut'))
      if (signal.aborted) throw new Error(t('usageRead.deveco.exited'))
    }
    try {
      await waitForServer(server, url, signal)
      checkStopped()
      const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
      const response = await loopbackFetch(`${url}/stats/quota`, {
        signal,
        redirect: 'manual',
        headers: { authorization },
      }).catch(() => {
        throw new Error(t('usageRead.deveco.unavailable'))
      })
      if (response.status === 404) return 'unsupported'
      if (!response.ok) {
        throw new Error(t('usageRead.deveco.refused', { status: response.status }))
      }
      let body: unknown
      try {
        body = JSON.parse(await readBody(response))
      } catch {
        // Syntax errors may quote part of the server's reply.
        throw new Error(t('agent.unknownUsageReply'))
      }
      return parseDevEcoQuota(body)
    } catch (error) {
      checkStopped()
      throw error
    } finally {
      stop.abort()
      await stopServer(server, closed, Boolean(options.signal?.aborted))
    }
  } finally {
    await rm(cwd, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
  }
}
