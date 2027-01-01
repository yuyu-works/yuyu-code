import { expect, it, vi } from 'vitest'
import { writeLog } from '@shared/log/process-log'
import { CODEX } from '../agents/codex'
import { Diagnostics } from '../diagnostics'
import { readCodexResets } from '../vendor-usage/codex'
import { UsageReadError } from '../vendor-usage/stored-sign-in'
import { UsageLimits, type UsageLimitsHost } from './limits'
import { Harness, Slot } from './slot'

vi.mock('@shared/log/process-log', async (original) => ({
  ...(await original<typeof import('@shared/log/process-log')>()),
  writeLog: vi.fn(),
}))
vi.mock('../vendor-usage/codex', async (original) => ({
  ...(await original<typeof import('../vendor-usage/codex')>()),
  readCodexResets: vi.fn(),
}))

it('keeps profile names and raw Codex read errors out of logs and diagnostics', async () => {
  const diagnostics = new Diagnostics()
  const slot = new Slot('codex', new Harness(CODEX), null)
  slot.customName = 'profile@example.invalid'
  slot.signIn = 'signed-in'
  slot.account = { kind: 'account', email: 'account@example.invalid', label: 'Plus' }
  slot.h.binaryVersion = '0.170.0'
  slot.runtime = {
    connection: {
      readAuthStatus: async () => {
        throw new Error('auth@example.invalid')
      },
      readLimits: async () => [],
    },
  } as unknown as Slot['runtime']
  const limits = new UsageLimits({
    deps: { diagnostics, env: { agentEnv: () => ({}) } },
    slots: new Map([[slot.id, slot]]),
    slot: () => slot,
    has: () => true,
    isDisabled: () => false,
    isOfficialDisabled: () => false,
    driver: () => ({ reads: { limits: true } }),
    detectAll: async () => {},
    afterOpenings: async () => {},
    stopped: () => false,
    ensureReady: async () => slot.runtime,
    timings: { limitsReadMs: 10000 },
    syncCodexLocalAccount: async () => ({
      auth: null,
      gateway: null,
      changed: false,
      runtimeStale: false,
      runtimeRestarted: false,
    }),
    syncCodexExhaustionReset: () => {},
    limitsRead: () => {},
    emit: () => {},
    configFolder: () => '/synthetic',
    network: () => ({ fetchFor: () => undefined }),
  } as unknown as UsageLimitsHost)
  vi.mocked(readCodexResets)
    .mockRejectedValueOnce(new Error('automatic@example.invalid'))
    .mockRejectedValueOnce(new UsageReadError('reset@example.invalid', 401))
  await limits.refreshLimits(slot.id)
  expect(slot.resetsError).toBeNull()
  slot.resetsReadAt = 0
  await limits.refreshLimits(slot.id, { force: true })

  expect(slot.resetsError).toBe('sign-in-expired')
  const warnings = [
    'Codex reset credits read failed',
    'Codex auth/status read failed',
    'Codex reset credits sign-in expired',
  ]
  expect
    .soft(vi.mocked(writeLog).mock.calls)
    .toEqual(warnings.map((message) => ['warn', 'host', message, undefined]))
  expect(diagnostics.logEntries().map((entry) => entry.message)).toEqual(warnings)
})
