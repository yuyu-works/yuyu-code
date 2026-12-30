import { describe, expect, it } from 'vitest'
import type { WorkflowPermissionMode } from '@shared/permission-modes'
import type { PortDevice } from '@shared/remote/device'
import type { PermissionScope, Routine, RoutineChanges } from '@shared/routines'
import type { JsonFile, RoutinesFile } from '../storage'
import type { ThreadStore } from '../threads/store'
import type { RoutineSessions } from './hooks'
import { RoutinesManager } from './manager'
import { phoneRoutineChanges } from './phone-level'

const NOW = Date.UTC(2026, 11, 1, 9)
const ID = 'r-0123456789ab'

function makeRoutine(overrides?: Partial<Routine>): Routine {
  return {
    id: ID,
    name: 'Daily check',
    prompt: 'Check status',
    agentId: 'claude-code',
    projectPath: '/p',
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'commands', web: false },
    timeLimitMinutes: 60,
    keptRunSessions: 100,
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    checkedThrough: NOW,
    ...overrides,
  }
}

function makeManager(initial: Routine) {
  const saved: RoutinesFile[] = []
  let projectGate: Promise<void> | null = null
  const file = {
    status: 'ok',
    backupPath: null,
    load: async () => ({ version: 1, routines: [structuredClone(initial)] }),
    save: (data: RoutinesFile) => saved.push(structuredClone(data)),
    flush: async () => {},
    flushWritten: async () => true,
  } as unknown as JsonFile<RoutinesFile>
  const threads = {
    routine: async () => [],
  } as unknown as ThreadStore
  const sessions = {
    addNotice: () => {},
    createRun: async () => {
      throw new Error('unused')
    },
    cancel: async () => {},
    delete: async () => {},
    stop: async () => {},
    mustStay: async () => false,
    keep: async () => {},
    flush: async () => true,
    has: () => false,
    mayBeDamaged: () => false,
    runHold: () => null,
    settledRunHold: async () => null,
    isUnreadable: () => false,
    inFront: () => false,
    summary: () => null,
  } as unknown as RoutineSessions
  const manager = new RoutinesManager({
    userDataPath: '/data',
    file,
    threads,
    sessions,
    agents: {
      limits: () => [],
      modelOption: () => undefined,
      readLimits: async () => {},
      name: () => 'Claude Code',
    },
    log: () => {},
    events: {
      changed: () => {},
      removed: () => {},
      run: () => {},
      working: () => {},
      attention: () => {},
      paused: () => {},
    },
    resolveProject: async (folder) => {
      if (projectGate) await projectGate
      return folder
    },
    clock: {
      now: () => NOW + 1_000,
      setTimeout: () => 1,
      clearTimeout: () => {},
    },
  })
  return {
    manager,
    saved,
    holdProject(): () => void {
      let release!: () => void
      projectGate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        projectGate = null
        release()
      }
    },
  }
}

describe('phoneRoutineChanges', () => {
  const presets: readonly WorkflowPermissionMode[] = ['full-access', 'auto', 'accept-edits', 'ask']
  const levels: readonly PermissionScope['level'][] = ['read', 'edit', 'commands']
  const expectedClear: Record<WorkflowPermissionMode, Record<PermissionScope['level'], boolean>> = {
    'full-access': { read: true, edit: true, commands: true },
    auto: { read: true, edit: true, commands: false },
    'accept-edits': { read: true, edit: false, commands: false },
    ask: { read: false, edit: false, commands: false },
  }
  const devices: readonly {
    label: string
    device: Pick<PortDevice, 'kind'> | null | undefined
    isPhone: boolean
  }[] = [
    { label: 'ios', device: { kind: 'ios' }, isPhone: true },
    { label: 'android', device: { kind: 'android' }, isPhone: true },
    { label: 'harmonyos', device: { kind: 'harmonyos' }, isPhone: true },
    { label: 'missing-kind', device: {}, isPhone: true },
    { label: 'desktop', device: { kind: 'desktop' }, isPhone: false },
    { label: 'web', device: { kind: 'web' }, isPhone: false },
    { label: 'daemon', device: { kind: 'daemon' }, isPhone: false },
    { label: 'local-null', device: null, isPhone: false },
    { label: 'local-undefined', device: undefined, isPhone: false },
  ]

  it('clears the preset across the 4x3xdevice matrix only when a phone narrows', () => {
    for (const preset of presets) {
      for (const chosen of levels) {
        // Pick a stored scope.level different from `chosen` so the level-change check passes.
        const currentLevel: PermissionScope['level'] = chosen === 'commands' ? 'read' : 'commands'
        const routine = makeRoutine({
          scope: { level: currentLevel, web: false },
          permissionMode: preset,
        })
        const changes: RoutineChanges = { scope: { level: chosen, web: false } }
        for (const { label, device, isPhone } of devices) {
          const out = phoneRoutineChanges(routine, changes, device)
          const shouldClear = isPhone && expectedClear[preset][chosen]
          if (shouldClear) {
            expect(out, `${preset} -> ${chosen} (${label})`).toEqual({
              ...changes,
              permissionMode: null,
            })
          } else {
            expect(out, `${preset} -> ${chosen} (${label})`).toBe(changes)
            expect('permissionMode' in out, `${preset} -> ${chosen} (${label})`).toBe(false)
          }
        }
      }
    }
  })

  it('never clears on web toggles, explicit permissionMode, Bot routines, or unknown presets', () => {
    const phone: Pick<PortDevice, 'kind'> = { kind: 'ios' }
    const fullRoutine = makeRoutine({
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    })

    // Same scope.level (web-only toggle) must keep the preset.
    const webOnly: RoutineChanges = { scope: { level: 'commands', web: true } }
    expect(phoneRoutineChanges(fullRoutine, webOnly, phone)).toBe(webOnly)

    // Explicit permissionMode key (even another tier or null) must not be overridden.
    const explicitMode: RoutineChanges = {
      scope: { level: 'read', web: false },
      permissionMode: 'auto',
    }
    expect(phoneRoutineChanges(fullRoutine, explicitMode, phone)).toBe(explicitMode)
    const explicitNull: RoutineChanges = {
      scope: { level: 'commands', web: false },
      permissionMode: null,
    }
    expect(phoneRoutineChanges(fullRoutine, explicitNull, phone)).toBe(explicitNull)

    // Bot routines never use standalone preset clearing.
    const botRoutine = makeRoutine({
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    })
    const narrow: RoutineChanges = { scope: { level: 'read', web: false } }
    expect(phoneRoutineChanges(botRoutine, narrow, phone)).toBe(narrow)

    // Unknown/future presets fail closed (treated as strictest by grantLevelOfWorkflowPermission).
    const unknownPreset = makeRoutine({
      scope: { level: 'commands', web: false },
      permissionMode: 'future-tier' as WorkflowPermissionMode,
    })
    expect(phoneRoutineChanges(unknownPreset, narrow, phone)).toBe(narrow)

    // Routines without a preset are untouched.
    const noPreset = makeRoutine({ scope: { level: 'commands', web: false } })
    expect(phoneRoutineChanges(noPreset, narrow, phone)).toBe(narrow)
  })
})

describe('RoutinesManager.update phone fallback', () => {
  it('clears full-access when a phone narrows scope to read without permissionMode', async () => {
    const { manager, saved } = makeManager(
      makeRoutine({ scope: { level: 'commands', web: false }, permissionMode: 'full-access' }),
    )
    const updated = await manager.update(
      ID,
      { scope: { level: 'read', web: false } },
      undefined,
      undefined,
      undefined,
      { kind: 'ios' },
    )
    expect(updated.scope).toEqual({ level: 'read', web: false })
    expect(updated.permissionMode).toBeUndefined()
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBeUndefined()
  })

  it('keeps full-access on phone web toggles and desktop/local scope-only changes', async () => {
    const phoneCase = makeManager(
      makeRoutine({ scope: { level: 'commands', web: false }, permissionMode: 'full-access' }),
    )
    const afterWeb = await phoneCase.manager.update(
      ID,
      { scope: { level: 'commands', web: true } },
      undefined,
      undefined,
      undefined,
      { kind: 'android' },
    )
    expect(afterWeb.scope).toEqual({ level: 'commands', web: true })
    expect(afterWeb.permissionMode).toBe('full-access')
    expect(phoneCase.saved.at(-1)?.routines[0]?.permissionMode).toBe('full-access')

    for (const device of [{ kind: 'desktop' }, { kind: 'web' }, null] as const) {
      const nonPhoneCase = makeManager(
        makeRoutine({ scope: { level: 'commands', web: false }, permissionMode: 'full-access' }),
      )
      const afterScope = await nonPhoneCase.manager.update(
        ID,
        { scope: { level: 'read', web: false } },
        undefined,
        undefined,
        undefined,
        device,
      )
      expect(afterScope.scope).toEqual({ level: 'read', web: false })
      expect(afterScope.permissionMode).toBe('full-access')
      expect(nonPhoneCase.saved.at(-1)?.routines[0]?.permissionMode).toBe('full-access')
    }
  })

  it('does not apply the phone fallback on agent-initiated updates', async () => {
    const { manager, saved } = makeManager(
      makeRoutine({ scope: { level: 'commands', web: false }, permissionMode: 'full-access' }),
    )
    const updated = await manager.update(
      ID,
      { scope: { level: 'read', web: false } },
      null,
      undefined,
      undefined,
      { kind: 'ios' },
    )
    expect(updated.permissionMode).toBe('full-access')
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBe('full-access')
  })

  it('clears full-access at the same scope level when a phone sends permissionMode: null', async () => {
    const { manager, saved } = makeManager(
      makeRoutine({ scope: { level: 'commands', web: false }, permissionMode: 'full-access' }),
    )
    const updated = await manager.update(
      ID,
      { scope: { level: 'commands', web: false }, permissionMode: null },
      undefined,
      undefined,
      undefined,
      { kind: 'harmonyos' },
    )
    expect(updated.scope).toEqual({ level: 'commands', web: false })
    expect(updated.permissionMode).toBeUndefined()
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBeUndefined()
  })

  it('evaluates the phone fallback against the re-read routine after awaiting resolveProject', async () => {
    const { manager, saved, holdProject } = makeManager(
      makeRoutine({ scope: { level: 'commands', web: false }, permissionMode: 'full-access' }),
    )
    const release = holdProject()
    const pending = manager.update(
      ID,
      { projectPath: '/p2', scope: { level: 'edit', web: false } },
      undefined,
      undefined,
      undefined,
      { kind: 'ios' },
    )
    // While the phone update waits on resolveProject, desktop narrows the preset to `ask`.
    await manager.update(ID, { permissionMode: 'ask' })
    release()
    const updated = await pending
    // Re-read sees `ask`, which is narrower than `edit`, so the phone fallback must keep `ask`.
    expect(updated.permissionMode).toBe('ask')
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBe('ask')
  })

  it('keeps full-access untouched when an old phone sends full scope without changing level', async () => {
    const initial = makeRoutine({
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    })
    const { manager, saved } = makeManager(initial)

    // Prompt edit carrying the full unchanged scope must leave full-access intact.
    const afterPrompt = await manager.update(
      ID,
      { prompt: 'Updated prompt', scope: { level: 'commands', web: false } },
      undefined,
      undefined,
      undefined,
      { kind: 'ios' },
    )
    expect(afterPrompt.prompt).toBe('Updated prompt')
    expect(afterPrompt.permissionMode).toBe('full-access')
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBe('full-access')

    // Schedule and time-limit edits carrying the full unchanged scope must leave full-access intact.
    const nextTrigger: Routine['trigger'] = {
      kind: 'schedule',
      schedule: { kind: 'weekly', days: [2, 4], time: '10:30' },
    }
    const afterSchedule = await manager.update(
      ID,
      {
        trigger: nextTrigger,
        timeLimitMinutes: 30,
        scope: { level: 'commands', web: false },
      },
      undefined,
      undefined,
      undefined,
      { kind: 'android' },
    )
    expect(afterSchedule.trigger).toEqual(nextTrigger)
    expect(afterSchedule.timeLimitMinutes).toBe(30)
    expect(afterSchedule.permissionMode).toBe('full-access')
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBe('full-access')

    // Web-only toggle carrying the full unchanged scope level must leave full-access intact.
    const afterWeb = await manager.update(
      ID,
      { scope: { level: 'commands', web: true } },
      undefined,
      undefined,
      undefined,
      { kind: 'harmonyos' },
    )
    expect(afterWeb.scope).toEqual({ level: 'commands', web: true })
    expect(afterWeb.permissionMode).toBe('full-access')
    expect(saved.at(-1)?.routines[0]?.permissionMode).toBe('full-access')
  })
})
