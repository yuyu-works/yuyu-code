import { describe, expect, it } from 'vitest'
import { MARK_ONLY, syncedHold } from './routine-hold'
import type { Routine, RoutineHold } from './routines'

const here = (fields: Partial<Routine> = {}): Routine => ({
  id: 'r-0123456789ab',
  name: 'Check',
  prompt: 'Check the dependencies',
  agentId: 'claude-code',
  projectPath: null,
  options: [],
  trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
  scope: { level: 'commands', web: false },
  timeLimitMinutes: 60,
  keptRunSessions: 200,
  enabled: false,
  createdAt: 1,
  updatedAt: 1,
  checkedThrough: 1,
  ...fields,
})

describe('the hold of a Routine that arrives from another computer', () => {
  const WRITES: RoutineHold = { outside: false, level: 'write' }
  const STRICTEST: RoutineHold = { outside: true, level: 'read' }

  it('is as it was here when the other computer sends none', () => {
    expect(syncedHold(undefined)).toBeNull()
    expect(syncedHold(undefined, here())).toBeNull()
    expect(syncedHold(undefined, here({ hold: WRITES }))).toEqual(WRITES)
    expect(syncedHold(undefined, here({ startedOutside: true }))).toEqual(MARK_ONLY)
  })

  it("is none for the owner's own, whatever it was here", () => {
    expect(syncedHold(null)).toBeNull()
    expect(syncedHold(null, here({ hold: STRICTEST }))).toBeNull()
  })

  it.each<RoutineHold>([
    { outside: true, level: 'read' },
    { outside: false, level: 'write' },
    { outside: true, level: 'commands' },
    { outside: false, level: 'full' },
  ])('is the one sent, for one it knows: $outside $level', (sent) => {
    expect(syncedHold(sent)).toEqual(sent)
    expect(syncedHold(sent, here())).toEqual(sent)
  })

  it.each<[string, unknown]>([
    ['a text', 'read'],
    ['an empty text', ''],
    ['false', false],
    ['a number', 0],
    ['a list', []],
    ['nothing in it', {}],
    ['no level', { outside: false }],
    ['no word of where it came from', { level: 'full' }],
    ['a level of a later version', { outside: false, level: 'network' }],
  ])('is the strictest when it cannot be read, as with %s', (_, sent) => {
    expect(syncedHold(sent)).toEqual(STRICTEST)
    expect(syncedHold(sent, here())).toEqual(STRICTEST)
    expect(syncedHold(sent, here({ hold: WRITES }))).toEqual(STRICTEST)
  })

  it('never goes further than the one the Routine has here', () => {
    const held = here({ hold: WRITES })
    expect(syncedHold({ outside: false, level: 'full' }, held)).toEqual(WRITES)
    expect(syncedHold({ outside: true, level: 'commands' }, held)).toEqual({
      outside: true,
      level: 'write',
    })
    expect(syncedHold({ outside: false, level: 'full' }, here({ hold: STRICTEST }))).toEqual(
      STRICTEST,
    )
  })
})
