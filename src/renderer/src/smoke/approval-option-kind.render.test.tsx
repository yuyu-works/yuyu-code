import { cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
} from '@shared/permission-modes'
import type { ToolEntry } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'option-kind-guard'

const { kettu } = window
let calls: { method: string; params: unknown }[]

beforeEach(async () => {
  await applyLanguage('en')
  calls = []
  const request = (method: string, params: unknown) => {
    if (method === 'plugins.list') return Promise.resolve({ plugins: [] })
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

describe('Reserved option ID kind check and no allow_once fallback', () => {
  it('does not relabel forged reserved option IDs whose kind is not allow_always', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-forged',
      title: 'custom_tool',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-forged',
        risk: 'safe',
        options: [
          { id: KETTU_ALLOW_SESSION_OPTION_ID, name: 'Run single call', kind: 'allow_once' },
          { id: 'deny-once', name: 'Deny', kind: 'reject_once' },
          { id: KETTU_ALLOW_BOT_MCP_OPTION_ID, name: 'Block forever', kind: 'reject_always' },
        ],
      },
      permissionResult: null,
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Agent"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    const primary = queryProtectedEntryControl('tool-forged', '.ui-prc__btn--primary')!
    expect(primary.textContent).toContain('Allow once')
    expect(primary.textContent).not.toContain('in this session')

    const other = queryProtectedEntryControl('tool-forged', '.ks-permission__other')!
    expect(other.textContent).toContain('Block forever')
    expect(other.textContent).not.toContain('for this Bot')
  })

  it('does not show session-allowed summary for a settled non-allow_always reserved optionId', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-settled-forged',
      title: 'custom_tool',
      toolKind: 'other',
      status: 'completed',
      locations: [],
      content: [],
      permission: null,
      permissionResult: {
        optionId: KETTU_ALLOW_SESSION_OPTION_ID,
        kind: 'reject_once',
        name: 'Denied',
      },
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Agent"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    const head = queryProtectedEntryControl('tool-settled-forged', '.ui-prc__result-head')!
    expect(head.textContent).toContain('Denied')
    expect(head.textContent).not.toContain('Always allowed')
  })

  it('disables the primary Allow button instead of substituting allow_always when allow_once is absent', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-no-once',
      title: 'edit_config',
      toolKind: 'edit',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-no-once',
        risk: 'safe',
        options: [
          { id: 'always', name: 'Always allow', kind: 'allow_always' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Agent"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    const primary = queryProtectedEntryControl(
      'tool-no-once',
      '.ui-prc__btn--primary',
    ) as HTMLButtonElement
    expect(primary.disabled).toBe(true)
    fireEvent.click(primary)
    await settle()
    expect(calls).toEqual([])

    // The explicit Always allow button remains clickable when non-destructive.
    const alwaysBtn = queryProtectedEntryControl('tool-no-once', '.ks-permission__always')!
    expect(alwaysBtn.textContent).toContain('Always allow')
    fireEvent.click(alwaysBtn)
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: { sessionId: SESSION, requestId: 'req-no-once', optionId: 'always' },
    })
  })
})

it.each([
  ['en', "Don't ask again for read-only actions in this step"],
  ['zh-CN', '这一步里只看不改的不再问'],
] as const)('labels read-only step approvals in %s', async (lang, label) => {
  await applyLanguage(lang)
  const options = [
    { id: 'once', name: 'Once', kind: 'allow_once' as const },
    {
      id: '__kettu_allow_read_only__',
      name: 'Host fallback',
      kind: 'allow_always' as const,
      nameTemplate: { key: 'permission.allowReadOnly' as const },
    },
    { id: 'deny', name: 'Deny', kind: 'reject_once' as const },
  ]

  const entry: ToolEntry = {
    kind: 'tool',
    id: 'ro',
    title: 'git status',
    toolKind: 'execute',
    status: 'pending',
    locations: [],
    content: [],
    permission: { requestId: 'req', risk: 'safe', options },
    permissionResult: null,
  }
  const view = (tool: ToolEntry) => (
    <TooltipProvider>
      <PermissionEntry
        ref={createRef<HTMLDivElement>()}
        sessionId={SESSION}
        entry={tool}
        projectPath="/repo"
        agentName="Agent"
        media={[]}
      />
    </TooltipProvider>
  )
  const { rerender } = render(view(entry))
  await settle()
  expect(queryProtectedEntryControl('ro', '.ks-permission__always')?.textContent).toContain(label)
  rerender(
    view({
      ...entry,
      status: 'completed',
      permission: null,
      permissionResult: { kind: 'allow_always', optionId: '__kettu_allow_read_only__' },
    }),
  )
  await settle()
  expect(queryProtectedEntryControl('ro', '.ui-prc__result-head')?.textContent).toContain(label)
})
