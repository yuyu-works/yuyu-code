import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { tempFolder } from '../testing/temp'
import { readDevEcoQuota } from '../vendor-usage/deveco'

const script = path.resolve('src/agent-host/integration/fixtures/deveco.mjs')

interface Start {
  pid: number
  args: string[]
  cwd: string
  empty: boolean
  isolated: boolean
  userHash: string
  passwordHash: string
}

async function starts(dir: string): Promise<Start[]> {
  const data = await readFile(path.join(dir, 'starts'), 'utf8')
  const lines = data.trim().split('\n')
  return lines.map((line) => JSON.parse(line) as Start)
}

function read(
  dir: string,
  env: NodeJS.ProcessEnv = {},
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
  return readDevEcoQuota(
    process.execPath,
    [script],
    {
      FAKE_DEVECO_DIR: dir,
      DEVECO_SERVER_USERNAME: 'inherited',
      DEVECO_SERVER_PASSWORD: 'inherited',
      ...env,
    },
    options,
  )
}

function expectStopped({ cwd, pid }: Start): void {
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
  expect(existsSync(cwd)).toBe(false)
}

describe('DevEco Code quota server', () => {
  it('uses a fresh empty folder and fresh Basic credentials for each read', async () => {
    const dir = await tempFolder('deveco-')
    for (let i = 0; i < 2; i++) {
      await expect(read(dir)).resolves.toMatchObject({ limits: [{ usedPercent: 25 }] })
    }

    const launches = await starts(dir)
    expect(launches).toHaveLength(2)
    for (const start of launches) {
      expect(start.args).toEqual([
        'serve',
        '--hostname',
        '127.0.0.1',
        '--port',
        expect.stringMatching(/^[1-9]\d*$/),
        '--mdns',
        'false',
      ])
      expect(start.empty).toBe(true)
      expect(start.isolated).toBe(true)
      expectStopped(start)
    }
    const [first, second] = launches
    expect(first.cwd).not.toBe(second.cwd)
    expect(first.userHash).not.toBe(second.userHash)
    expect(first.passwordHash).not.toBe(second.passwordHash)
    expect(await readFile(path.join(dir, 'requests'), 'utf8')).toBe('/stats/quota\n/stats/quota\n')
  })

  it.each([401, 500])('stops after HTTP %i without quoting the response', async (status) => {
    const dir = await tempFolder('deveco-')
    const result = read(dir, {
      FAKE_DEVECO_STATUS: String(status),
      FAKE_DEVECO_BODY: 'private response text',
    })
    await expect(result).rejects.toThrow(String(status))
    await expect(result).rejects.not.toThrow('private response text')
    expectStopped((await starts(dir))[0])
  })

  it('treats a missing endpoint as unsupported', async () => {
    const dir = await tempFolder('deveco-')
    await expect(read(dir, { FAKE_DEVECO_STATUS: '404' })).resolves.toBe('unsupported')
    expectStopped((await starts(dir))[0])
  })

  it.each(['[]', '', 'private response text'])('rejects invalid data (%s)', async (body) => {
    const dir = await tempFolder('deveco-')
    const result = read(dir, { FAKE_DEVECO_BODY: body })
    await expect(result).rejects.toThrow()
    await expect(result).rejects.not.toThrow('private response text')
    expectStopped((await starts(dir))[0])
  })

  it.each(['redirect', 'oversize', 'disconnect'])('refuses a %s after one GET', async (mode) => {
    const dir = await tempFolder('deveco-')
    await expect(read(dir, { FAKE_DEVECO_MODE: mode })).rejects.toThrow()
    expect(await readFile(path.join(dir, 'requests'), 'utf8')).toBe('/stats/quota\n')
    expectStopped((await starts(dir))[0])
  })

  it.each(['silent', 'exit'])('cleans up a server that never starts (%s)', async (mode) => {
    const dir = await tempFolder('deveco-')
    await expect(read(dir, { FAKE_DEVECO_MODE: mode }, { timeoutMs: 2000 })).rejects.toThrow()
    expectStopped((await starts(dir))[0])
  })

  it('stops the server even if its launcher exits first', async () => {
    const dir = await tempFolder('deveco-')
    await read(dir, { FAKE_DEVECO_MODE: 'launcher' })
    const [child] = await starts(dir)
    try {
      await vi.waitFor(() => expectStopped(child))
    } catch (error) {
      process.kill(child.pid, 'SIGKILL')
      throw error
    }
  })

  it.skipIf(process.platform === 'win32')(
    'finishes while a detached helper still holds stdout open',
    async () => {
      const dir = await tempFolder('deveco-')
      const pidFile = path.join(dir, 'helper.pid')
      try {
        const result = await Promise.race([
          read(dir, { FAKE_DEVECO_MODE: 'detached' }),
          once(AbortSignal.timeout(6000), 'abort'),
        ])
        expect(result).toMatchObject({ limits: [{ usedPercent: 25 }] })
        expectStopped((await starts(dir))[0])
      } finally {
        const pid = Number(await readFile(pidFile, 'utf8'))
        expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)
        process.kill(pid, 'SIGKILL')
        await vi.waitFor(() => {
          expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
        })
      }
    },
  )

  it('stops the server when shutdown interrupts a pending request', async () => {
    const dir = await tempFolder('deveco-')
    const shutdown = new AbortController()
    const result = read(dir, { FAKE_DEVECO_MODE: 'hang' }, { signal: shutdown.signal })
    try {
      await vi.waitFor(() => expect(existsSync(path.join(dir, 'requests'))).toBe(true))
    } finally {
      shutdown.abort()
      await expect(result).rejects.toThrow()
    }
    expectStopped((await starts(dir))[0])
  })
})
