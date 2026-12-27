import { cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import type { PermissionOption, ToolEntry } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'truncated-input'

const OPTIONS: PermissionOption[] = [
  { id: 'once', name: 'Allow once', kind: 'allow_once' },
  { id: KETTU_ALLOW_SESSION_OPTION_ID, name: 'Always allow in this session', kind: 'allow_always' },
  { id: 'always', name: 'Always allow', kind: 'allow_always' },
  { id: 'deny', name: 'Deny', kind: 'reject_once' },
]

const { kettu } = window
let calls: { method: string; params: unknown }[]

beforeEach(async () => {
  await applyLanguage('en')
  calls = []
  const request = (method: string, params: unknown) => {
    calls.push({ method, params })
    return Promise.resolve(undefined)
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
    }),
  })
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useThreadsStore.setState({ replicas: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('Truncated 64 KiB tool input handling', () => {
  it('shows a warning, hides always-allow options, and still allows once', async () => {
    const truncated = `${'x'.repeat(64 * 1024)}\n\u2026`
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-cut',
      title: 'mcp__files__write',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: truncated,
      permission: { requestId: 'req-cut', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(queryProtectedEntryControl('tool-cut', '[data-truncated-input]')).not.toBeNull()
    expect(queryProtectedEntryControl('tool-cut', '.ks-permission__always')).toBeNull()
    expect(queryProtectedEntryControl('tool-cut', '.ks-permission__other')).toBeNull()

    const primary = queryProtectedEntryControl('tool-cut', '.ui-prc__btn--primary')!
    expect((primary as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(primary)
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: { sessionId: SESSION, requestId: 'req-cut', optionId: 'once' },
    })
  })

  it('does not treat short inputs ending in ellipsis as host-truncated', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-short',
      title: 'echo',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: 'echo "hello"\n\u2026',
      permission: { requestId: 'req-short', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(queryProtectedEntryControl('tool-short', '[data-truncated-input]')).toBeNull()
    expect(queryProtectedEntryControl('tool-short', '.ks-permission__always')).not.toBeNull()
  })
})
