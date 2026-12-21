import { describe, expect, it } from 'vitest'
import {
  BOT_ROUTINE_LEVELS,
  countRoutinesByOwnership,
  effectiveRoutineReportPolicy,
  filterRoutinesByOwnership,
  isRoutineReportPolicy,
  isRoutineRun,
  ROUTINE_SCOPE_LEVELS,
  routineLevelChange,
  selectedRoutineLevel,
  type RoutineRun,
} from './routines'

describe('Bot routine permission changes', () => {
  const scope = { level: 'commands' as const, web: true }

  it('offers Full access for Bot routines and reopens the saved choice', () => {
    expect(ROUTINE_SCOPE_LEVELS).toEqual(['read', 'edit', 'commands'])
    expect(BOT_ROUTINE_LEVELS).toEqual([...ROUTINE_SCOPE_LEVELS, 'full'])
    const choice = routineLevelChange(scope, 'full')
    expect(choice).toEqual({ scope, botFullAccess: true })
    expect(selectedRoutineLevel(choice.scope, choice.botFullAccess)).toBe('full')
  })

  it('distinguishes a stored opt-in from commands and ignores stale flags', () => {
    expect(selectedRoutineLevel(scope)).toBe('commands')
    expect(selectedRoutineLevel(scope, true)).toBe('full')
    expect(selectedRoutineLevel({ ...scope, level: 'read' }, true)).toBe('read')
  })

  it.each(ROUTINE_SCOPE_LEVELS)('clears the choice when switching directly to %s', (level) => {
    expect(routineLevelChange(scope, level)).toEqual({
      scope: { ...scope, level },
      botFullAccess: false,
    })
  })
})

function makeRun(overrides: Partial<RoutineRun> = {}): RoutineRun {
  return {
    id: 'run-1',
    routineId: 'r-0123456789ab',
    trigger: 'schedule',
    scheduledFor: 1_700_000_000_000,
    count: 1,
    status: 'skipped',
    reason: 'bot_limit',
    sessionId: null,
    startedAt: null,
    endedAt: 1_700_000_001_000,
    workingMs: 0,
    stopReason: null,
    error: { message: 'Bot reached daily limit' },
    output: null,
    usage: null,
    changedFiles: [],
    seen: false,
    ...overrides,
  }
}

describe('shared routines ownership helpers and validation', () => {
  it('filters and counts routines by standalone vs Bot ownership', () => {
    const items = [
      { id: 'r-1', botId: null },
      { id: 'r-2' },
      { id: 'r-3', botId: 'bot-a' },
      { id: 'r-4', botId: 'bot-b' },
      { id: 'r-5', botId: '' },
    ]
    expect(countRoutinesByOwnership(items)).toEqual({ all: 5, standalone: 3, bot: 2 })
    expect(filterRoutinesByOwnership(items, 'all').map((r) => r.id)).toEqual([
      'r-1',
      'r-2',
      'r-3',
      'r-4',
      'r-5',
    ])
    expect(filterRoutinesByOwnership(items, 'standalone').map((r) => r.id)).toEqual([
      'r-1',
      'r-2',
      'r-5',
    ])
    expect(filterRoutinesByOwnership(items, 'bot').map((r) => r.id)).toEqual(['r-3', 'r-4'])
  })

  it('accepts bot_limit and bot_unavailable skip reasons in isRoutineRun', () => {
    expect(isRoutineRun(makeRun({ reason: 'bot_limit' }))).toBe(true)
    expect(isRoutineRun(makeRun({ reason: 'bot_unavailable' }))).toBe(true)
    expect(isRoutineRun(makeRun({ reason: 'overlap' }))).toBe(true)
    expect(isRoutineRun(makeRun({ reason: 'plan_limit' }))).toBe(true)
    expect(isRoutineRun(makeRun({ reason: null }))).toBe(true)
    expect(isRoutineRun({ ...makeRun(), reason: 'unknown_reason' })).toBe(false)
  })

  it('validates and defaults routine reportPolicy (#7835)', () => {
    expect(isRoutineReportPolicy('always')).toBe(true)
    expect(isRoutineReportPolicy('on_error')).toBe(true)
    expect(isRoutineReportPolicy('never')).toBe(true)
    expect(isRoutineReportPolicy('silent')).toBe(false)
    expect(isRoutineReportPolicy(null)).toBe(false)
    expect(isRoutineReportPolicy(undefined)).toBe(false)
    expect(isRoutineReportPolicy(123)).toBe(false)

    expect(effectiveRoutineReportPolicy(undefined)).toBe('always')
    expect(effectiveRoutineReportPolicy('always')).toBe('always')
    expect(effectiveRoutineReportPolicy('on_error')).toBe('on_error')
    expect(effectiveRoutineReportPolicy('never')).toBe('never')
  })
})
