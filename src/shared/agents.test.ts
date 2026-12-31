import { describe, expect, it } from 'vitest'
import { sortAgentsForSettingsList } from './agent-availability'
import { addedAgentId, isAgentId, reorderAgentOrder, sortAgentIds, type AgentId } from './agents'

describe('addedAgentId', () => {
  it('distinguishes names even when no other agents remain', () => {
    const id = addedAgentId('codex', '公司', [])
    expect(id).not.toBe(addedAgentId('codex', '个人', []))
    expect(id).toMatch(/^codex~agent-[a-f0-9]{6}$/)
    expect(addedAgentId('codex', '公司', [])).toBe(id)
  })

  it('keeps a name digest alongside surviving digits', () => {
    for (const name of ['公司2', 'あ2', 'Дом2', '🚀2', '٢2']) {
      expect(addedAgentId('codex', name, [])).toMatch(/^codex~2-[a-f0-9]{6}$/)
    }
  })

  it('distinguishes emoji that decompose into ASCII punctuation', () => {
    const plain = addedAgentId('codex', '2', [])
    const double = addedAgentId('codex', '‼️2', [])
    const mixed = addedAgentId('codex', '⁉️2', [])
    expect(plain).toBe('codex~2')
    expect(double).toMatch(/^codex~2-[a-f0-9]{6}$/)
    expect(mixed).toMatch(/^codex~2-[a-f0-9]{6}$/)
    expect(new Set([plain, double, mixed]).size).toBe(3)
  })

  it('preserves familiar slugs and collision numbers', () => {
    expect(addedAgentId('codex', 'Work 42', [])).toBe('codex~work-42')
    expect(addedAgentId('codex', 'Work 42', ['codex~work-42'])).toBe('codex~work-42-2')
    expect(addedAgentId('codex', 'José', [])).toBe('codex~jose')
    expect(addedAgentId('codex', 'A'.repeat(45), [])).toBe('codex~' + 'a'.repeat(32))
  })

  it('fits the digest and a two-digit suffix into a valid agent id', () => {
    const name = 'a'.repeat(35) + '公司'
    const ids: AgentId[] = []
    for (let i = 0; i < 10; i++) ids.push(addedAgentId('codex', name, ids))
    expect(ids.every(isAgentId)).toBe(true)
    expect(ids[0]).toMatch(/-[a-f0-9]{6}$/)
    expect(ids[9]).toMatch(/-[a-f0-9]{6}-10$/)
    expect(ids[9]!.endsWith(ids[0]!.slice(-7) + '-10')).toBe(true)
  })
})

describe('sortAgentIds', () => {
  it('keeps default catalog order (default agent before added profiles) when no custom order is set', () => {
    const ids: AgentId[] = [
      'pi',
      'antigravity~work',
      'codex',
      'antigravity',
      'antigravity~personal',
      'claude-code',
    ]
    expect(sortAgentIds(ids)).toEqual([
      'claude-code',
      'codex',
      'pi',
      'antigravity',
      'antigravity~personal',
      'antigravity~work',
    ])
    expect(sortAgentIds(ids, [])).toEqual([
      'claude-code',
      'codex',
      'pi',
      'antigravity',
      'antigravity~personal',
      'antigravity~work',
    ])
  })

  it('orders preferred ids first as separate entries (including antigravity~ profiles) and appends newly discovered agents in default order', () => {
    const ids: AgentId[] = [
      'claude-code',
      'codex',
      'opencode',
      'pi',
      'antigravity',
      'antigravity~work',
      'antigravity~personal',
      'antigravity~team',
    ]
    const preferred: AgentId[] = [
      'antigravity~work',
      'codex',
      'antigravity',
      'antigravity~personal',
      'claude-code',
    ]
    expect(sortAgentIds(ids, preferred)).toEqual([
      'antigravity~work',
      'codex',
      'antigravity',
      'antigravity~personal',
      'claude-code',
      // Newly discovered/unlisted agents land at the end in catalog fallback order.
      'opencode',
      'pi',
      'antigravity~team',
    ])
  })

  it('ignores stale or duplicate ids in preferredOrder and deduplicates input ids', () => {
    const ids: AgentId[] = ['codex', 'claude-code', 'codex', 'pi']
    const preferred: AgentId[] = ['antigravity~removed', 'pi', 'codex', 'pi']
    expect(sortAgentIds(ids, preferred)).toEqual(['pi', 'codex', 'claude-code'])
  })

  it('composes with installed-first filtering so installed agents lead in custom order before uninstalled ones', () => {
    const statuses: { id: AgentId; installed: boolean }[] = [
      { id: 'claude-code', installed: true },
      { id: 'codex', installed: false },
      { id: 'antigravity', installed: true },
      { id: 'antigravity~work', installed: true },
      { id: 'pi', installed: false },
    ]
    const preferred: AgentId[] = ['codex', 'antigravity~work', 'pi', 'antigravity', 'claude-code']
    const byId = Object.fromEntries(statuses.map((s) => [s.id, s])) as Record<
      AgentId,
      (typeof statuses)[number]
    >
    const ordered = sortAgentIds(
      statuses.map((s) => s.id),
      preferred,
    ).map((id) => byId[id])
    const installedFirst = [
      ...ordered.filter((s) => s.installed),
      ...ordered.filter((s) => !s.installed),
    ]
    expect(installedFirst.map((s) => s.id)).toEqual([
      'antigravity~work',
      'antigravity',
      'claude-code',
      'codex',
      'pi',
    ])
  })
})

describe('reorderAgentOrder', () => {
  it('reorders multiple antigravity profiles and persists every visible id so newly installed agents land at the end', () => {
    const visible = [
      { id: 'claude-code' as AgentId, disabled: false },
      { id: 'codex' as AgentId, disabled: false },
      { id: 'antigravity' as AgentId, disabled: false },
      { id: 'antigravity~alpha' as AgentId, disabled: false },
      { id: 'antigravity~beta' as AgentId, disabled: false },
    ]
    const movedUp = reorderAgentOrder({ visible, from: 4, to: 1, currentOrder: [] })
    expect(movedUp).toEqual([
      'claude-code',
      'antigravity~beta',
      'codex',
      'antigravity',
      'antigravity~alpha',
    ])

    // A newly installed agent (gemini or antigravity~gamma) lands after the saved order.
    const withNew = sortAgentIds(
      [...visible.map((v) => v.id), 'gemini', 'antigravity~gamma'],
      movedUp!,
    )
    expect(withNew).toEqual([
      'claude-code',
      'antigravity~beta',
      'codex',
      'antigravity',
      'antigravity~alpha',
      'antigravity~gamma',
      'gemini',
    ])
  })

  it('preserves disabled agents slots while reordering enabled agents and clamps cross-partition moves', () => {
    const raw = [
      { id: 'claude-code' as AgentId, disabled: true },
      { id: 'codex' as AgentId, disabled: false },
      { id: 'opencode' as AgentId, disabled: false },
      { id: 'pi' as AgentId, disabled: true },
    ]
    const visible = sortAgentsForSettingsList(raw)
    expect(visible.map((a) => a.id)).toEqual(['codex', 'opencode', 'claude-code', 'pi'])

    // Moving enabled opencode (index 1) up to index 0 swaps enabled items while keeping claude-code at slot 0.
    const next = reorderAgentOrder({ visible, from: 1, to: 0, currentOrder: [] })
    expect(next).toEqual(['claude-code', 'opencode', 'codex', 'pi'])

    // Settings list renders enabled in new order with disabled still at bottom.
    const byId = Object.fromEntries(raw.map((a) => [a.id, a])) as Record<
      AgentId,
      (typeof raw)[number]
    >
    const afterSettingsSort = sortAgentsForSettingsList(
      sortAgentIds(
        raw.map((a) => a.id),
        next!,
      ).map((id) => byId[id]),
    )
    expect(afterSettingsSort.map((a) => a.id)).toEqual(['opencode', 'codex', 'claude-code', 'pi'])

    // Dragging an enabled agent past disabled rows clamps to the end of the enabled section.
    const clampedEnabled = reorderAgentOrder({ visible, from: 0, to: 3, currentOrder: [] })
    expect(clampedEnabled).toEqual(['claude-code', 'opencode', 'codex', 'pi'])

    // Dragging a disabled agent above enabled rows clamps to the first disabled slot.
    const clampedDisabled = reorderAgentOrder({ visible, from: 3, to: 0, currentOrder: [] })
    expect(clampedDisabled).toEqual(['pi', 'codex', 'opencode', 'claude-code'])

    // Reordering disabled agents among themselves works.
    const movedDisabled = reorderAgentOrder({ visible, from: 3, to: 2, currentOrder: [] })
    expect(movedDisabled).toEqual(['pi', 'codex', 'opencode', 'claude-code'])

    // Pressing Alt+Down on the last enabled row or Alt+Up on the first disabled row is a clean no-op.
    expect(reorderAgentOrder({ visible, from: 1, to: 2, currentOrder: [] })).toBeNull()
    expect(reorderAgentOrder({ visible, from: 2, to: 1, currentOrder: [] })).toBeNull()
  })

  it('returns null on out-of-bounds or no-op moves', () => {
    const visible = [
      { id: 'claude-code' as AgentId, disabled: false },
      { id: 'codex' as AgentId, disabled: false },
    ]
    expect(reorderAgentOrder({ visible, from: 0, to: 0 })).toBeNull()
    expect(reorderAgentOrder({ visible, from: -1, to: 0 })).toBeNull()
    expect(reorderAgentOrder({ visible, from: 0, to: 2 })).toBeNull()
    expect(reorderAgentOrder({ visible: [visible[0]!], from: 0, to: 0 })).toBeNull()
  })
})
