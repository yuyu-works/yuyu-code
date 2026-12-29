import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { McpDiscoveryRow } from '@shared/mcp-discovery'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useFoundTools } from '@renderer/features/bots/bot-tools-found'
import { useServerForm } from '@renderer/features/marketplace/market-add-server'
import { McpImportDialog } from '@renderer/features/marketplace/mcp-review'
import { nameProblem } from '@renderer/features/marketplace/model'

const row: McpDiscoveryRow = {
  id: 'one',
  name: 'yuyu',
  spec: { type: 'stdio', command: 'example', args: [], env: [] },
  sources: [{ id: 'source', path: '', name: 'yuyu', keys: [], agentId: 'codex' }],
  existing: [],
  differentKeys: [],
  isNew: true,
  nameConflict: false,
}

afterEach(() => {
  cleanup()
  LOCAL_SCOPE.useMarketplaceStore.setState({ discovery: null })
})

it('reserves app names in the server form', () => {
  for (const name of [
    'kettu',
    'yuyu',
    'yuyu-code',
    'yuyu_code',
    'kettu_notes',
    'yuyu_x',
    'kettu_',
    'kettu_kettu_a',
    'kettu_yuyu',
  ]) {
    expect(nameProblem(name, [])).toBe('reserved')
  }
  expect(nameProblem('yuyu-2', [])).toBeNull()
})

for (const language of ['en', 'zh-CN'] as const) {
  it(`reserves the app name for manual additions in ${language}`, async () => {
    await applyLanguage(language)
    const form = renderHook(() => useServerForm({ onAdded() {}, onReview() {} }))
    act(() => form.result.current.name.set('yuyu_code'))
    expect(form.result.current.name.error).toBeTruthy()
    act(() => form.result.current.name.set('yuyu-tools'))
    expect(form.result.current.name.error).toBeNull()
  })

  it.each([false, true])(
    `reviews an import in ${language} with name conflict %s`,
    async (nameConflict) => {
      await applyLanguage(language)
      const discovery = { servers: [{ ...row, nameConflict }], errors: [], notice: null }
      render(<McpImportDialog discovery={discovery} target={row.id} close={() => {}} />)
      await waitFor(() => {
        const [dialog] = queryProtectedOverlayLayers('[role="dialog"]')
        expect(dialog?.querySelector('input[aria-invalid="true"]')).toBeTruthy()
        expect(dialog?.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true)
      })
    },
  )
}

it.each([
  ['yuyu', 'yuyu-2'],
  ['kettu_notes', 'notes'],
  ['yuyu_x', 'x'],
  ['kettu_', 'server'],
  ['kettu_kettu_a', 'a'],
  ['kettu_yuyu', 'yuyu-2'],
])('suggests a free name for %s in a bot import', { timeout: 2000 }, async (name, expected) => {
  const request = vi.fn().mockResolvedValue([])
  const scope = { ...LOCAL_SCOPE, request, forBot: { id: 'bot', name: 'Bot' } }
  LOCAL_SCOPE.useMarketplaceStore.setState({
    discovery: { servers: [{ ...row, name }], errors: [], notice: null },
  })
  const found = renderHook(() => useFoundTools('codex'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <HostScopeContext.Provider value={scope}>{children}</HostScopeContext.Provider>
    ),
  })
  await found.result.current[0]!.add()
  expect(request).toHaveBeenCalledWith('market.importMcp', {
    choices: [{ id: row.id, name: expected, agents: [] }],
  })
})
