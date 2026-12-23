import { describe, expect, it } from 'vitest'
import { gateFor, gatePasses, type GateAction } from './permission-gates'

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
  'routine.change',
  'bot.change',
  'project.register',
  'memory.global',
  'browser.upload',
  'device.physical',
  'ssh.access',
  'ssh.access.production',
  'ssh.exec',
]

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
})
