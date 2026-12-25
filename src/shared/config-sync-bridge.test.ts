import { describe, expect, it } from 'vitest'
import type { AgentId } from './agents'
import { withLocalAgentChoice } from './config-sync-bridge'

describe('the agent a synced Bot or routine runs with here', () => {
  const WORK = { id: 'claude-code~work' as AgentId }
  const HELPER: AgentId = 'plugin~p0123456789ab-helper'

  it('stays the account added here, while it exists', () => {
    expect(withLocalAgentChoice('claude-code', WORK.id, [WORK])).toBe(WORK.id)
    expect(withLocalAgentChoice('claude-code', WORK.id, [])).toBe('claude-code')
  })

  it('stays the agent a plugin adds, which settings do not list', () => {
    expect(withLocalAgentChoice('plugin', HELPER, [WORK])).toBe(HELPER)
  })

  it('is the one chosen on another computer', () => {
    expect(withLocalAgentChoice('codex', WORK.id, [WORK])).toBe('codex')
    expect(withLocalAgentChoice('codex', HELPER, [])).toBe('codex')
  })
})
