import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { hostSettings } from '../../main/settings-schema'
import { AgentManager } from '../agents'
import { DEVECO } from '../agents/deveco'
import { Diagnostics } from '../diagnostics'
import { EnvironmentService } from '../shell-env'
import { tempFolder } from '../testing/temp'

const script = path.resolve('src/agent-host/integration/fixtures/deveco.mjs')
const quota = { hourly: { enabled: true, total: 4, used: 1 } }
const afterSignIn = { force: true, afterSignIn: true }

async function setup(
  options: { provider?: boolean; limitsMs?: number; limitsReadMs?: number } = {},
) {
  const root = await tempFolder('kettu-deveco-limits-')
  const platform = process.platform
  const nodeRuntime = { command: process.execPath, env: {} }
  const settings = hostSettings(DEFAULT_SETTINGS, 'en')
  settings.agents.deveco = { enabled: true, name: 'Private display name' }
  const env = {
    FAKE_DEVECO_DIR: root,
    FAKE_DEVECO_BODY: '{}',
    FAKE_DEVECO_STATUS: '200',
    FAKE_DEVECO_MODE: '',
  }
  if (DEVECO.launch.kind !== 'binary') throw new Error('Expected a DevEco binary')
  const display = { command: process.execPath, args: [script, ...DEVECO.launch.args], env }
  const diagnostics = new Diagnostics()
  const agents = new AgentManager({
    catalog: [DEVECO],
    platform,
    nodeRuntime,
    appVersion: '1.0.0-test',
    env: new EnvironmentService({
      platform,
      nodeRuntime,
      baseEnv: { PATH: '', HOME: root, USERPROFILE: root },
      resolve: async ({ baseEnv }) => ({
        env: baseEnv,
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
    }),
    settings: () => settings,
    homeDir: root,
    adaptersDir: path.join(root, 'adapters'),
    reportsDir: path.join(root, 'reports'),
    diagnostics,
    launcher: {
      launch: () => {
        throw new Error('Reading a quota must not open an ACP session')
      },
    },
    detect: async () => ({
      state: 'available',
      spec: { ...display, display, shell: false },
      adapter: null,
      cli: { path: process.execPath, version: '0.3.1', variable: null, problem: null },
    }),
    hasUsableBoundProvider: () => options.provider === true,
    timings: { limitsMs: options.limitsMs ?? 60_000, limitsReadMs: options.limitsReadMs ?? 90_000 },
    status: () => {},
    processes: () => {},
    authCommands: () => {},
  })
  agents.hooks = {
    liveSessions: () => 0,
    agentExited: () => {},
    signedIn: () => {},
    accountChanged: () => {},
    optionsKnown: () => true,
    optionsSeen: () => {},
    configChanged: () => {},
  }
  onTestFinished(() => agents.stopAll())
  await agents.detectAll()
  return {
    agents,
    diagnostics,
    async hang() {
      env.FAKE_DEVECO_MODE = 'hang'
      const read = agents.refreshLimits('deveco').catch(() => {})
      await vi.waitFor(() => expect(existsSync(path.join(root, 'requests'))).toBe(true))
      const start = await readFile(path.join(root, 'starts'), 'utf8')
      const { pid, cwd } = JSON.parse(start) as { pid: number; cwd: string }
      env.FAKE_DEVECO_MODE = ''
      // A second process started before cleanup would inherit the signed-out reply.
      Object.defineProperty(env, 'FAKE_DEVECO_BODY', {
        get: () => (existsSync(cwd) ? '{}' : JSON.stringify(quota)),
      })
      return {
        read,
        expectStopped() {
          expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
          expect(existsSync(cwd)).toBe(false)
        },
      }
    },
    reply(body: unknown, status = 200, mode = '') {
      env.FAKE_DEVECO_MODE = mode
      env.FAKE_DEVECO_BODY = JSON.stringify(body)
      env.FAKE_DEVECO_STATUS = String(status)
    },
    async starts() {
      return (await readFile(path.join(root, 'starts'), 'utf8')).trim().split('\n').length
    },
  }
}

describe('DevEco Code sign-in from quota reads', () => {
  for (const before of ['required', 'signed-in', 'unknown'] as const) {
    it.each([true, false])(`updates ${before} when authenticated is %s`, async (authenticated) => {
      const { agents, reply } = await setup()
      if (before === 'required') agents.authRequired('deveco')
      if (before === 'signed-in') {
        reply(quota)
        await agents.refreshLimits('deveco')
      }
      expect(agents.status('deveco').signIn).toBe(before)

      reply(authenticated ? quota : {})
      expect(await agents.refreshAccount('deveco', afterSignIn)).toEqual({
        signInCheck: authenticated ? 'signed-in' : 'signed-out',
      })

      const status = agents.status('deveco')
      expect(status.limitsReason).toBeUndefined()
      expect(status.limitsError).toBeUndefined()
      if (authenticated) {
        expect(status.signIn).toBe('signed-in')
        expect(status.account).toMatchObject({ kind: 'external', label: /huawei/i, email: null })
        expect(status.limits).toMatchObject([{ window: 'five_hour', usedPercent: 25 }])
      } else {
        expect(status.signIn).toBe(before === 'required' ? 'required' : 'unknown')
        expect(status.account).toBeNull()
        expect(status.limits).toEqual([])
        expect(status.balances).toBeUndefined()
      }
    })
  }

  it.each([
    { reason: 'HTTP 500', status: 500, body: {} },
    { reason: 'unavailable credits', status: 200, body: { credits: { status: 'unavailable' } } },
    { reason: 'HTTP 404', status: 404, body: {} },
  ])('leaves terminal sign-in unverified after $reason', async ({ body, status }) => {
    const { agents, reply, starts } = await setup()
    agents.authRequired('deveco')
    expect(agents.status('deveco').signIn).toBe('required')
    reply(body, status)

    const check = await agents.refreshAccount('deveco', afterSignIn)
    expect(await starts()).toBe(1)
    expect(check).toEqual({ signInCheck: 'unverified' })
    expect(agents.status('deveco').signIn).toBe('unknown')
  })

  it('clears required after sign-in when quotas are already known to be unsupported', async () => {
    const { agents, reply, starts } = await setup()
    reply({}, 404)
    await agents.refreshAccount('deveco')
    expect(agents.cachedUsageLimits('deveco')[0]?.limitsUnsupported).toBe(true)
    agents.authRequired('deveco')
    expect(agents.status('deveco').signIn).toBe('required')

    const check = await agents.refreshAccount('deveco', afterSignIn)
    expect(check).toEqual({ signInCheck: 'unverified' })
    expect(agents.status('deveco').signIn).toBe('unknown')
    expect(await starts()).toBe(1)
  })

  it.each([
    { reason: 'HTTP 500', status: 500, body: {} },
    { reason: 'unavailable credits', body: { credits: { status: 'unavailable' } } },
    { reason: 'timeout', body: {}, mode: 'hang' },
    { reason: 'unrecognized reply', body: { error: 'offline' } },
  ])(
    'keeps the signed-in snapshot but cannot confirm a new login after $reason',
    async (failure) => {
      const { agents, reply } = await setup(failure.mode ? { limitsReadMs: 3000 } : {})
      reply(quota)
      await agents.refreshLimits('deveco')
      const before = agents.status('deveco')
      expect(before.signIn).toBe('signed-in')
      expect(before.limits).toHaveLength(1)

      reply(failure.body, failure.status, failure.mode)
      const check = await agents.refreshAccount('deveco', afterSignIn)
      const status = agents.status('deveco')
      expect(status.signIn).toBe('signed-in')
      expect(status.account).toEqual(before.account)
      expect(status.limits).toEqual(before.limits)
      expect(status.limitsError).toBeTruthy()
      expect(check).toEqual({ signInCheck: 'unverified' })
    },
  )

  it('does not require a HUAWEI ID to use a configured model provider', async () => {
    const { agents, reply } = await setup({ provider: true })
    agents.signedIn('deveco')
    reply({ credits: { status: 'unauthenticated' } })
    await agents.refreshLimits('deveco')
    const status = agents.status('deveco')
    expect(status.hasUsableProvider).toBe(true)
    expect(status.signIn).toBe('unknown')
    expect(status.limitsError).toBeUndefined()
  })

  it('shares a read and its cooldown but reads again after terminal sign-in', async () => {
    const { agents, reply, starts } = await setup()
    await Promise.all([agents.refreshLimits('deveco'), agents.refreshLimits('deveco')])
    await agents.refreshLimits('deveco')
    expect(await starts()).toBe(1)
    reply({ credits: { status: 'ok', balance: 0 } })
    await agents.refreshAccount('deveco', afterSignIn)
    expect(await starts()).toBe(2)
    expect(agents.status('deveco')).toMatchObject({
      signIn: 'signed-in',
      balances: [{ amount: 0, currency: 'credits' }],
    })
    reply({})
    await agents.refreshLimits('deveco', { force: true })
    expect(agents.status('deveco').balances).toBeUndefined()
  })

  it('stops a pending quota server before returning from shutdown', async () => {
    const { agents, hang } = await setup()
    const pending = await hang()
    await agents.stopAll()
    pending.expectStopped()
    await pending.read
  })

  it('retires the pre-login read before starting the post-login read', async () => {
    const { agents, hang, starts } = await setup()
    const pending = await hang()
    await agents.refreshAccount('deveco', afterSignIn)
    pending.expectStopped()
    await pending.read
    expect(await starts()).toBe(2)
    const status = agents.status('deveco')
    expect(status.signIn).toBe('signed-in')
    expect(status.limits).toMatchObject([{ window: 'five_hour', usedPercent: 25 }])
    expect(status.limitsError).toBeUndefined()
  })

  it('keeps a readable quota through an outage and drops it when disabled', async () => {
    const { agents, reply, diagnostics } = await setup()
    reply(quota)
    await agents.refreshLimits('deveco')
    const before = agents.status('deveco').limits
    expect(before).toHaveLength(1)
    reply({ credits: { status: 'unavailable', message: 'private-message' } })
    await agents.refreshAccount('deveco', { force: true })
    const failed = agents.status('deveco')
    expect(failed.signIn).toBe('signed-in')
    expect(failed.limits).toEqual(before)
    expect(failed.limitsError).toBeTruthy()
    expect(failed.limitsError).not.toContain('private-message')
    const log = diagnostics.logEntries().filter((entry) => entry.message.includes('limits read'))
    expect(JSON.stringify(log)).not.toContain('private-message')
    expect(JSON.stringify(log)).not.toContain('Private display name')

    const disabled = { enabled: false }
    reply({ hourly: disabled, weekly: disabled, monthly: disabled })
    await agents.refreshLimits('deveco', { force: true })
    const status = agents.status('deveco')
    expect(status.signIn).toBe('signed-in')
    expect(status.limits).toEqual([])
    expect(status.limitsError).toBeUndefined()
  })

  it('stops automatic reads after a 404 even without a cooldown', async () => {
    const { agents, reply, starts } = await setup({ limitsMs: 0 })
    reply({}, 404)
    await agents.refreshAccount('deveco')
    expect(agents.cachedUsageLimits('deveco')[0]?.limitsUnsupported).toBe(true)
    await agents.refreshLimits('deveco')
    await agents.refreshAccount('deveco')
    await agents.refreshLimits('deveco', { force: true })
    expect(await agents.refreshAccount('deveco', afterSignIn)).toEqual({
      signInCheck: 'unverified',
    })
    expect(await starts()).toBe(1)
  })
})
