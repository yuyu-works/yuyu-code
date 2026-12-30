import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/sdk/shared/stdio.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import { spawnAgent } from '../agent-process'
import { AgentTrees } from '../agent-trees'
import { processControl } from '../process-tree'
import { agentProcessesFile } from '../storage'
import { CommandTransport, missingCommandOf, startCommand } from './command'

const platform = process.platform as Platform

// Answers initialize, starts a long-lived child of its own and writes the child's pid; with
// `stubborn` it ignores EOF and SIGTERM-free shutdown requests, as a hung server would.
const SERVER = `
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const child = spawn('sleep', ['300'], { stdio: 'ignore' })
fs.writeFileSync(process.argv[2], String(child.pid))
const stubborn = process.argv[3] === 'stubborn'
process.stdin.on('data', (chunk) => {
  for (const line of chunk.toString().split('\\n').filter(Boolean)) {
    const message = JSON.parse(line)
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }) + '\\n')
  }
})
process.stdin.on('end', () => { if (!stubborn) process.exit(0) })
`

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid: number, ms = 10_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (!alive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !alive(pid)
}

let dir: string
let trees: AgentTrees
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-command-'))
  await writeFile(path.join(dir, 'server.cjs'), SERVER)
  trees = new AgentTrees({
    file: agentProcessesFile(dir, () => {}),
    control: processControl(platform),
    graceMs: 300,
    log: () => {},
  })
})
afterEach(async () => {
  await trees.close()
  await rm(dir, { recursive: true, force: true })
})

describe.skipIf(platform === 'win32')('a command server stopped by the router', () => {
  const timings = { eofMs: 300, termMs: 500 }

  async function started(stubborn: boolean) {
    const pidFile = path.join(dir, 'child.pid')
    // Through a shell, as a wrapper script starts a server: what stops must be the whole tree.
    const script = `exec_node() { "${process.execPath}" "$@"; }; exec_node server.cjs ${pidFile}${stubborn ? ' stubborn' : ''}`
    const transport = await startCommand(
      'wrapped',
      { command: 'sh', args: ['-c', script], env: { PATH: process.env.PATH ?? '' } },
      dir,
      { platform, trees, timings },
      () => {},
    )
    const answered = new Promise((resolve) => (transport.onmessage = resolve))
    await transport.start()
    await transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    await answered
    const child = Number(await readFile(pidFile, 'utf8'))
    expect(alive(child)).toBe(true)
    return { transport, child }
  }

  it('leaves nothing the wrapper started running once a server that exits on EOF stops', async () => {
    const { transport, child } = await started(false)
    await transport.close()
    expect(await gone(child)).toBe(true)
  })

  it('ends the whole tree of a server that does not exit on EOF', async () => {
    const { transport, child } = await started(true)
    await transport.close()
    expect(await gone(child)).toBe(true)
  })
})

const ECHO_SERVER = `
process.stdin.on('data', (chunk) => {
  for (const line of chunk.toString().split('\\n').filter(Boolean)) {
    const message = JSON.parse(line)
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }) + '\\n')
  }
})
process.stdin.on('end', () => process.exit(0))
`

describe('stdout ReadBuffer overflow isolation', () => {
  const timings = { eofMs: 300, termMs: 500 }

  it('reports an error and closes only the overflowing connection without crashing', async () => {
    const echoFile = path.join(dir, 'echo.cjs')
    await writeFile(echoFile, ECHO_SERVER)

    // Spawn real child processes, then deliver the oversized stdout payload in two chunks directly
    // to the noisy transport's stdout stream. Piping 11 MiB across a 64 KiB OS pipe forces ~200+
    // quadratic Buffer.concat copies inside ReadBuffer.append(), which approaches the 5 s timeout
    // under CI load without exercising any extra transport code.
    const noisyWords = { command: process.execPath, args: [echoFile], env: {} }
    const noisySpawned = spawnAgent(
      { ...noisyWords, shell: false, display: noisyWords },
      { platform, env: {}, cwd: dir, onStderr: () => {}, timings },
    )
    expect(noisySpawned.pid).not.toBeNull()
    const noisy = new CommandTransport('noisy', noisySpawned, { platform, trees, timings })
    const healthy = await startCommand(
      'healthy',
      { command: process.execPath, args: [echoFile], env: {} },
      dir,
      { platform, trees, timings },
      () => {},
    )

    const noisyErrors: Error[] = []
    const noisyMessages: unknown[] = []
    const healthyErrors: Error[] = []
    const noisyClosed = new Promise<void>((resolve) => {
      noisy.onclose = resolve
    })
    noisy.onerror = (error) => noisyErrors.push(error)
    noisy.onmessage = (message) => noisyMessages.push(message)
    healthy.onerror = (error) => healthyErrors.push(error)

    try {
      await noisy.start()
      await healthy.start()

      const noisyReady = new Promise<unknown>((resolve) => {
        noisy.onmessage = resolve
      })
      await noisy.send({ jsonrpc: '2.0', id: 1, method: 'initialize' })
      expect(await noisyReady).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } })

      noisy.onmessage = (message) => noisyMessages.push(message)
      noisySpawned.child.stdout!.emit('data', Buffer.alloc(STDIO_DEFAULT_MAX_BUFFER_SIZE, 0x61))
      noisySpawned.child.stdout!.emit(
        'data',
        Buffer.from(`a\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} })}\n`),
      )
      await noisyClosed

      expect(noisyErrors).toHaveLength(1)
      expect(noisyErrors[0]!.message).toMatch(/exceeded maximum size/i)
      expect(noisyMessages).toEqual([])
      expect(await gone(noisySpawned.pid!)).toBe(true)

      const reply = new Promise<unknown>((resolve) => {
        healthy.onmessage = resolve
      })
      await healthy.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
      expect(await reply).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } })
      expect(healthyErrors).toEqual([])
    } finally {
      await Promise.all([noisy.close(), healthy.close()])
    }
  })
})

describe('startCommand abort before spawn', () => {
  it('rejects without spawning when the signal is already aborted or quitting is true', async () => {
    const marker = path.join(dir, 'should-not-exist.txt')
    const script = path.join(dir, 'touch.cjs')
    await writeFile(
      script,
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'spawned')`,
    )

    const aborted = new AbortController()
    aborted.abort()
    await expect(
      startCommand(
        'aborted',
        { command: process.execPath, args: [script], env: {} },
        dir,
        { platform, trees },
        () => {},
        aborted.signal,
      ),
    ).rejects.toThrow('The server stopped')

    await expect(
      startCommand(
        'quitting',
        { command: process.execPath, args: [script], env: {} },
        dir,
        { platform, trees, quitting: () => true },
        () => {},
      ),
    ).rejects.toThrow('The server stopped')

    await expect(readFile(marker, 'utf8')).rejects.toThrow()
  })
})

describe('startCommand missing command metadata', () => {
  it('attaches missingCommand when the command is not found', async () => {
    const missing = path.join(dir, 'definitely-not-installed-mcp-bin')
    let caught: unknown
    try {
      await startCommand(
        'missing',
        { command: missing, args: [], env: { PATH: '' } },
        dir,
        { platform, trees },
        () => {},
      )
    } catch (error) {
      caught = error
    }
    expect((caught as NodeJS.ErrnoException)?.code).toBe('ENOENT')
    expect(missingCommandOf(caught)).toBe(missing)
  })

  it('omits missingCommand when the command exists but cwd does not', async () => {
    const missingCwd = path.join(dir, 'no-such-cwd')
    let caught: unknown
    try {
      await startCommand(
        'missing-cwd',
        { command: process.execPath, args: ['-e', ''], env: { PATH: process.env.PATH ?? '' } },
        missingCwd,
        { platform, trees },
        () => {},
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect(missingCommandOf(caught)).toBeUndefined()
    expect((caught as NodeJS.ErrnoException)?.code).toBeUndefined()
  })
})
