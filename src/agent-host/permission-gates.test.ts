import { describe, expect, it } from 'vitest'
import { gateFor, gatePasses, heldSinceCall, type GateAction } from './permission-gates'

/** What waits for the user's answer in every mode, Full access included. */
const ALWAYS_ASKS: GateAction[] = [
  'marketplace.unlist',
  'marketplace.publish',
  'marketplace.publish.public',
  'marketplace.delete',
  'repo.config',
  'workflow.approve',
  'device.erase',
  'ssh.exec.risky',
]

const PASSES_IN_FULL_ACCESS: GateAction[] = [
  'settings.change',
  'extension.install',
  'mcp.add',
  'mcp.switch',
  'project.register',
  'memory.global',
  'browser.upload',
  'device.physical',
  'ssh.access',
  'ssh.access.production',
  'ssh.exec',
]

/** What it passes only when the user themselves asks for it in the running turn (#1087). */
const PASSES_FOR_THE_USER: GateAction[] = ['routine.change', 'bot.change']

describe('gateFor', () => {
  it.each(ALWAYS_ASKS)('stops %s for a card in Full access too', (action) => {
    expect(gateFor('full', action)).toBe('ask')
    expect(gatePasses('full', action)).toBe(false)
    expect(gateFor('ask', action)).toBe('ask')
  })

  it.each(PASSES_IN_FULL_ACCESS)('passes %s in Full access alone', (action) => {
    expect(gateFor('full', action)).toBe('allow')
    expect(gatePasses('full', action)).toBe(true)
    // Below Full access, Auto included, the gate's own rule decides.
    expect(gateFor('ask', action)).toBe('default')
    expect(gatePasses('ask', action)).toBe(false)
  })

  it.each(PASSES_FOR_THE_USER)('passes %s in Full access only for the user', (action) => {
    expect(gateFor('full', action, true)).toBe('allow')
    expect(gateFor('full', action, false)).toBe('default')
    expect(gateFor('ask', action, true)).toBe('default')
    // A caller that does not say has not looked.
    expect(gatePasses('full', action)).toBe(false)
  })
})

it('holds since a call came in only what held then and still does', () => {
  for (const [atCall, later] of [
    [true, true],
    [true, false],
    [false, true],
  ]) {
    let now = atCall!
    const held = heldSinceCall(() => now)
    now = later!
    expect(held()).toBe(atCall && later)
  }
})
