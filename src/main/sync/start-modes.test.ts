// Where two computers changed how the same agent starts, the stricter mode is for both, also over
// one that was cleared. A computer that joins takes a stricter one, but never narrows the others
// without its user's say.

import { afterEach, describe, expect, it } from 'vitest'
import type { SettingsPatch } from '@shared/settings'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import type { SettingFields } from './settings-merge'
import { device, gatewayBackend, manager, removeDevices } from './test-devices'

afterEach(removeDevices)

type Modes = NonNullable<SettingsPatch['startModes']>
type Computer = Awaited<ReturnType<Awaited<ReturnType<typeof account>>['computer']>>

const CODEX = 'agent'
const WIDE = 'agent-full-access'
const STRICT = 'read-only'

async function account() {
  const gateway = new FakeSyncGateway()
  let key: Uint8Array | null = null
  /** A computer that has not synced yet, and starts its agents in `modes`. */
  const computer = async (id: string, modes: Modes = {}) => {
    const own = await device()
    own.settings.update({ startModes: modes })
    const start = () => manager(own, gateway, id, { enabledDomains: ['settings'] })
    let engine = start()
    if (key) await own.keys.saveKey('acc', key)
    else await engine.initializeNewKey()
    key ??= (await own.keys.loadKey('acc'))!.masterKey
    return {
      modes: () => own.settings.get().startModes,
      set: (startModes: Modes) => own.settings.update({ startModes }),
      syncResult: () => engine.sync(),
      sync: async () => {
        const { status, pushed, conflicts } = await engine.sync()
        expect(status).toBe('ok')
        return { pushed, asked: conflicts.length }
      },
      /** What it asks about, as the mode here and the one in the cloud. */
      asked: async () =>
        (await engine.listConflicts()).map(({ localValue, remoteValue }) => [
          localValue,
          remoteValue,
        ]),
      choose: async (side: 'local' | 'remote') => {
        const [conflict] = await engine.listConflicts()
        await engine.resolveConflict(conflict!.id, side)
      },
      restart: async () => {
        await engine.dispose()
        engine = start()
      },
    }
  }
  // 0.2.13 replaces the whole setting and writes no per-entry merge marker.
  const clearOnOldVersion = async () => {
    const { schemaVersion, itemId, blob, etag } = gateway.item('acc', 'agent-defaults')
    const { generation: vaultGeneration, keyId } = gateway.vault('acc')
    const domain = 'settings'
    const at = { masterKey: key!, accountId: 'acc', domain, schemaVersion, itemId } as const
    const payload = decryptSyncJson<{ fields: SettingFields }>({ ...at, ciphertext: blob })
    const lamport = Math.max(...Object.values(payload.fields).map((field) => field.lamport)) + 1
    payload.fields.startModes = { value: {}, lamport, updatedAt: Date.now(), deviceId: 'dev-old' }
    const { ciphertext } = encryptSyncJson({ ...at, vaultGeneration, payload })
    const put = await gatewayBackend(gateway, 'acc', 'dev-old').put({
      domain,
      itemId,
      schemaVersion,
      vaultGeneration,
      ciphertext,
      ifMatch: etag,
      keyId: keyId!,
    })
    expect(put.ok).toBe(true)
  }
  return { gateway, computer, clearOnOldVersion }
}

/** Two computers that have synced `modes`. */
async function pair(modes: Modes) {
  const { gateway, computer } = await account()
  const a = await computer('dev-a', modes)
  const b = await computer('dev-b')
  for (const each of [a, b, a]) await each.sync()
  expect(b.modes()).toEqual(modes)
  return { gateway, computer, a, b }
}

/** Syncs until all have what the others sent. */
async function settle(...computers: Computer[]): Promise<void> {
  for (const each of [...computers, ...computers]) await each.sync()
  for (const each of computers) expect(await each.sync()).toMatchObject({ pushed: 0 })
}

const modesOf = (computers: Computer[]) => computers.map((each) => each.modes())

describe('a start mode two computers changed', () => {
  it.each([
    ['codex', CODEX, WIDE, STRICT],
    ['codex', STRICT, 'danger-full-access-ask', 'workspace-write'],
    ['claude-code', 'default', 'bypassPermissions', 'plan'],
    ['claude-code', 'plan', 'auto', 'acceptEdits'],
  ] as const)('is the stricter one on both: %s from %s to %s and %s', async (agent, ...modes) => {
    const [before, wide, strict] = modes
    for (const isWideFirst of [true, false]) {
      const { a, b } = await pair({ [agent]: before })
      a.set({ [agent]: isWideFirst ? wide : strict })
      b.set({ [agent]: isWideFirst ? strict : wide })
      for (const each of [a, b, a]) expect(await each.sync()).toMatchObject({ asked: 0 })
      expect(modesOf([a, b])).toEqual([{ [agent]: strict }, { [agent]: strict }])
      await settle(a, b)
    }
  })

  it('is cleared on all of them once it is cleared on one', async () => {
    const { computer, a, b } = await pair({ codex: CODEX, 'claude-code': 'plan' })
    const c = await computer('dev-c')
    await settle(a, b, c)
    a.set({ codex: WIDE })
    b.set({ codex: STRICT })
    for (const each of [a, b]) await each.sync()
    b.set({ codex: null })
    for (const each of [b, a, c]) expect(await each.sync()).toMatchObject({ asked: 0 })
    await settle(a, b, c)
    expect(modesOf([a, b, c])).toEqual(Array(3).fill({ 'claude-code': 'plan' }))
  })

  it.each([
    ['codex', CODEX, STRICT],
    ['codex', WIDE, 'workspace-write'],
    ['claude-code', 'auto', 'plan'],
    // Both are the strictest there are, so the one chosen meanwhile stays.
    ['claude-code', 'default', 'plan'],
  ] as const)(
    'is the stricter one over a cleared one: %s from %s to %s',
    async (agent, ...modes) => {
      const [before, strict] = modes
      for (const isClearedFirst of [true, false]) {
        const { a, b } = await pair({ [agent]: before })
        b.set({ [agent]: null })
        a.set({ [agent]: strict })
        for (const each of isClearedFirst ? [b, a, b] : [a, b, a]) {
          expect(await each.sync()).toMatchObject({ asked: 0 })
        }
        expect(modesOf([a, b])).toEqual([{ [agent]: strict }, { [agent]: strict }])
        await settle(a, b)
      }
    },
  )

  it.each([
    ['codex', CODEX, WIDE],
    ['codex', CODEX, 'danger-full-access-ask'],
    ['claude-code', 'plan', 'auto'],
  ] as const)('is cleared over one no stricter: %s from %s to %s', async (agent, ...modes) => {
    const [before, wide] = modes
    for (const isClearedFirst of [true, false]) {
      const { a, b } = await pair({ [agent]: before })
      b.set({ [agent]: null })
      a.set({ [agent]: wide })
      for (const each of isClearedFirst ? [b, a, b] : [a, b, a]) {
        expect(await each.sync()).toMatchObject({ asked: 0 })
      }
      expect(modesOf([a, b])).toEqual([{}, {}])
      await settle(a, b)
    }
  })

  it('is the stricter one when it was narrowed here while the clear was taken', async () => {
    const { gateway, a, b } = await pair({ codex: CODEX })
    b.set({ codex: null })
    await b.sync()
    gateway.before = ({ step }) => {
      if (step !== 'get') return
      gateway.before = null
      a.set({ codex: STRICT })
    }
    expect(await a.sync()).toMatchObject({ asked: 0 })
    expect(gateway.before).toBeNull()
    await settle(a, b)
    expect(modesOf([a, b])).toEqual([{ codex: STRICT }, { codex: STRICT }])
  })

  it('is the stricter one when it changed here while the other one was taken', async () => {
    for (const [here, inCloud] of [
      [WIDE, STRICT],
      [STRICT, WIDE],
    ] as const) {
      const { gateway, a, b } = await pair({ codex: CODEX })
      b.set({ codex: inCloud })
      await b.sync()
      gateway.before = ({ step }) => {
        if (step !== 'get') return
        gateway.before = null
        a.set({ codex: here })
      }
      expect(await a.sync()).toMatchObject({ asked: 0 })
      expect(gateway.before).toBeNull()
      await settle(a, b)
      expect(modesOf([a, b])).toEqual([{ codex: STRICT }, { codex: STRICT }])
    }
  })

  /** Two modes that are as strict as each other, so B asks and each keeps its own until then. */
  async function alike(agent: 'codex' | 'claude-code', start: string, ...both: [string, string]) {
    const { gateway, a, b } = await pair({ [agent]: start })
    a.set({ [agent]: both[0] })
    b.set({ [agent]: both[1] })
    await settle(a, b)
    expect([await a.asked(), await b.asked()]).toEqual([[], [[both[1], both[0]]]])
    expect(modesOf([a, b])).toEqual([{ [agent]: both[0] }, { [agent]: both[1] }])
    return { gateway, a, b }
  }

  it('is asked about where neither is stricter, until it is cleared there', async () => {
    const { a, b } = await alike('claude-code', 'acceptEdits', 'plan', 'dontAsk')
    b.set({ 'claude-code': null })
    expect(await b.sync()).toMatchObject({ asked: 0, pushed: 1 })
    await settle(a, b)
    expect(modesOf([a, b])).toEqual([{}, {}])
  })

  it('is cleared there too while another change is taken', async () => {
    const { gateway, a, b } = await alike('claude-code', 'acceptEdits', 'plan', 'dontAsk')
    a.set({ codex: STRICT })
    await a.sync()
    gateway.before = ({ step }) => {
      if (step !== 'get') return
      gateway.before = null
      b.set({ 'claude-code': null })
    }
    await b.sync()
    expect(gateway.before).toBeNull()
    await settle(a, b)
    expect(await b.asked()).toEqual([])
    expect(modesOf([a, b])).toEqual([{ codex: STRICT }, { codex: STRICT }])
  })

  it('is what the user narrows it to where they are asked', async () => {
    const { a, b } = await alike('codex', STRICT, CODEX, 'danger-full-access-ask')
    // A wider one waits as well, since nobody has chosen it for the other computer.
    b.set({ codex: WIDE })
    await settle(a, b)
    expect(await b.asked()).toEqual([[WIDE, CODEX]])
    expect(modesOf([a, b])).toEqual([{ codex: CODEX }, { codex: WIDE }])
    b.set({ codex: 'workspace-write' })
    expect(await b.sync()).toMatchObject({ asked: 0, pushed: 1 })
    await settle(a, b)
    expect(modesOf([a, b])).toEqual(Array(2).fill({ codex: 'workspace-write' }))
  })

  it.each([
    ['narrowed', STRICT, STRICT],
    ['widened', WIDE, 'danger-full-access-ask'],
  ])('is the stricter one once the other computer has %s its own', async (_, next, expected) => {
    const { a, b } = await alike('codex', 'workspace-write', CODEX, 'danger-full-access-ask')
    a.set({ codex: next })
    await a.sync()
    expect(await b.sync()).toMatchObject({ asked: 0 })
    await settle(a, b)
    expect(modesOf([a, b])).toEqual([{ codex: expected }, { codex: expected }])
  })
})

describe('a start mode a computer joins with', () => {
  async function narrowDuringPull() {
    const { gateway, computer, a, b } = await pair({ codex: CODEX })
    a.set({ codex: null })
    await settle(a, b)
    const c = await computer('dev-c', { codex: WIDE })
    const version = gateway.item('acc', 'agent-defaults').etag
    gateway.before = ({ step }) => {
      if (step !== 'get') return
      gateway.before = null
      c.set({ codex: STRICT })
    }
    const { status, conflicts, pushed } = await c.syncResult()
    expect(gateway.before).toBeNull()
    expect(status).toBe('ok')
    expect(pushed).toBe(0)
    expect(gateway.item('acc', 'agent-defaults').etag).toBe(version)
    expect(modesOf([a, b, c])).toEqual([{}, {}, { codex: STRICT }])
    return { a, b, c, conflicts }
  }

  it.each(['local', 'remote'] as const)(
    'shows the mode narrowed during the first pull before choosing %s immediately',
    async (side) => {
      const { a, b, c, conflicts } = await narrowDuringPull()
      const shown = await c.asked()
      await c.choose(side)
      const chosen = side === 'local' ? { codex: STRICT } : {}
      expect(await c.asked()).toEqual([])
      expect(modesOf([a, b, c])).toEqual([{}, {}, chosen])
      expect(await c.sync()).toEqual({ asked: 0, pushed: side === 'local' ? 1 : 0 })
      await settle(a, b, c)
      expect(modesOf([a, b, c])).toEqual(Array(3).fill(chosen))
      expect(shown).toEqual([[STRICT, null]])
      expect(conflicts).toMatchObject([{ localValue: STRICT, remoteValue: null }])
    },
  )

  it('persists the mode narrowed during the first pull before another sync', async () => {
    const { a, b, c } = await narrowDuringPull()
    await c.restart()
    expect(await c.asked()).toEqual([[STRICT, null]])
    await settle(a, b, c)
    expect(await c.asked()).toEqual([[STRICT, null]])
    expect(modesOf([a, b, c])).toEqual([{}, {}, { codex: STRICT }])
  })

  it.each([STRICT, WIDE])('keeps %s here until chosen over a cleared cloud', async (codex) => {
    const { computer, a, b } = await pair({ codex: CODEX })
    a.set({ codex: null })
    await settle(a, b)
    expect(modesOf([a, b])).toEqual([{}, {}])

    const c = await computer('dev-c', { codex })
    expect(await c.sync()).toEqual({ asked: 1, pushed: 0 })
    expect(c.modes()).toEqual({ codex })
    await c.restart()
    await settle(a, b, c)
    expect(await c.asked()).toEqual([[codex, null]])
    expect(modesOf([a, b, c])).toEqual([{}, {}, { codex }])

    await c.choose('local')
    await settle(c, a, b)
    expect(await c.asked()).toEqual([])
    expect(modesOf([a, b, c])).toEqual(Array(3).fill({ codex }))
  })

  it('waits for a choice across repeated clears from 0.2.13', async () => {
    const { computer, clearOnOldVersion } = await account()
    const a = await computer('dev-a', { codex: CODEX })
    await a.sync()
    await clearOnOldVersion()
    const b = await computer('dev-b', { codex: STRICT })
    expect(await b.sync()).toEqual({ asked: 1, pushed: 0 })
    await b.restart()
    await clearOnOldVersion()
    await settle(a, b)
    expect(await b.asked()).toEqual([[STRICT, null]])
    expect(modesOf([a, b])).toEqual([{}, { codex: STRICT }])
  })

  it('clears the joining mode only after the user chooses the cloud', async () => {
    const { computer, a, b } = await pair({ codex: CODEX })
    a.set({ codex: null })
    await settle(a, b)
    const c = await computer('dev-c', { codex: STRICT })
    await c.sync()
    expect(c.modes()).toEqual({ codex: STRICT })
    expect(await c.asked()).toEqual([[STRICT, null]])
    await c.choose('remote')
    expect(c.modes()).toEqual({})
    await c.restart()
    await settle(a, b, c)
    expect(await c.asked()).toEqual([])
    expect(modesOf([a, b, c])).toEqual([{}, {}, {}])
  })

  it('gives way to a stricter one', async () => {
    const { computer, a, b } = await pair({ codex: STRICT, 'claude-code': 'plan' })
    const c = await computer('dev-c', { codex: WIDE, 'claude-code': 'bypassPermissions' })
    expect(await c.sync()).toMatchObject({ asked: 0 })
    await settle(a, b, c)
    expect(modesOf([a, b, c])).toEqual(Array(3).fill({ codex: STRICT, 'claude-code': 'plan' }))
  })

  /** C joins with a stricter mode than the others have. */
  async function joinedStricter() {
    const { computer, a, b } = await pair({ codex: WIDE })
    const c = await computer('dev-c', { codex: 'workspace-write' })
    expect(await c.sync()).toMatchObject({ asked: 1 })
    const others = { codex: WIDE }
    await settle(a, b, c)
    expect(await c.asked()).toEqual([['workspace-write', WIDE]])
    expect(modesOf([a, b, c])).toEqual([others, others, { codex: 'workspace-write' }])
    return { a, b, c, others }
  }

  it('does not narrow the others, whatever changes later', async () => {
    const { a, b, c, others } = await joinedStricter()
    await c.restart()
    c.set({ codex: STRICT })
    // A new version of the group, with nothing new for what waits.
    a.set({ 'claude-code': 'plan' })
    await settle(a, b, c)
    expect(await c.asked()).toEqual([[STRICT, WIDE]])
    a.set({ codex: CODEX })
    await settle(a, b, c)
    expect(await c.asked()).toEqual([[STRICT, CODEX]])
    const now = { ...others, codex: CODEX, 'claude-code': 'plan' }
    expect(modesOf([a, b, c])).toEqual([now, now, { ...now, codex: STRICT }])
  })

  it('is for all once the user chooses it there', async () => {
    const { a, b, c } = await joinedStricter()
    await c.choose('local')
    await settle(c, a, b)
    expect(await c.asked()).toEqual([])
    expect(modesOf([a, b, c])).toEqual(Array(3).fill({ codex: 'workspace-write' }))
  })

  it('is cleared with the others, whatever it joined with', async () => {
    const { a, b, c } = await joinedStricter()
    a.set({ codex: null })
    await settle(a, b, c)
    expect(await c.asked()).toEqual([])
    expect(modesOf([a, b, c])).toEqual([{}, {}, {}])
  })

  it('is cleared on all of them once it is cleared there', async () => {
    const { a, b, c } = await joinedStricter()
    c.set({ codex: null })
    expect(await c.sync()).toMatchObject({ asked: 0, pushed: 1 })
    await settle(a, b, c)
    expect(modesOf([a, b, c])).toEqual([{}, {}, {}])
  })
})
