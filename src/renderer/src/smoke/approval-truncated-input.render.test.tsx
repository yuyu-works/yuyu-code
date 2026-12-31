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

vi.mock('@renderer/features/session/entries/use-diff-stats', () => ({
  useDiffStats: () => {},
  cachedStats: () => null,
}))

const SESSION = 'truncated-input'

const OPTIONS: PermissionOption[] = [
  { id: 'once', name: 'Allow once', kind: 'allow_once' },
  { id: KETTU_ALLOW_SESSION_OPTION_ID, name: 'Always allow in this session', kind: 'allow_always' },
  { id: 'always', name: 'Always allow', kind: 'allow_always' },
  { id: 'deny', name: 'Deny', kind: 'reject_once' },
]

const { kettu } = window
let fullEntry: ToolEntry | undefined
let calls: { method: string; params: unknown }[]

beforeEach(async () => {
  await applyLanguage('en')
  calls = []
  fullEntry = undefined
  const request = (method: string, params: unknown) => {
    calls.push({ method, params })
    return Promise.resolve(method === 'sessions.entry' ? fullEntry : undefined)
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
  async function expectOnceOnly(
    input: Pick<ToolEntry, 'title' | 'toolKind' | 'rawInput' | 'commandInput'>,
  ) {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-cut',
      ...input,
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-cut',
        options: OPTIONS,
        risk: 'safe',
        ...(input.commandInput ? { clippedDetails: [] } : {}),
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
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(queryProtectedEntryControl('tool-cut', '[data-truncated-input]')).not.toBeNull()
    expect(queryProtectedEntryControl('tool-cut', '[data-truncated-input]')?.textContent).toBe(
      'The arguments are too long. The end is not shown.',
    )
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
  }

  it('shows a warning, hides always-allow options, and still allows once', async () => {
    await expectOnceOnly({
      title: 'mcp__files__write',
      toolKind: 'other',
      rawInput: `${'x'.repeat(64 * 1024)}\n\u2026`,
    })
  })

  it('warns and allows only once for a short command with clipped arguments', async () => {
    const { commandInputOf } = await vi.importActual<{
      commandInputOf(raw: unknown, cwd: string): string | null
    }>('../../../agent-host/session-updates')
    const input = { command: 'pwd', env: { DATA: 'x'.repeat(70000) } }
    await expectOnceOnly({
      title: input.command,
      toolKind: 'execute',
      rawInput: input.command,
      commandInput: commandInputOf(input, '/Users/me/code/app'),
    })
  })

  it.each<ToolEntry['content'][number]>([
    { type: 'diff', path: 'demo.txt', oldText: null, newText: 'first line\n\u2026' },
    { type: 'markdown', markdown: '```sh\necho demo\n\u2026' },
    { type: 'ref', ref: { kind: 'link', name: 'Demo', uri: 'https://example.org/\n\u2026' } },
  ])('waits for complete $type details before allowing a command', async (content) => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'details',
      title: 'echo',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [content],
      rawInput: 'echo hello',
      permission: { requestId: 'details', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    const text = (length: number) => 'x'.repeat(length) + '\n\u2026'
    const details = (length: number): ToolEntry => ({
      ...entry,
      content: [
        content.type === 'diff'
          ? { ...content, newText: text(length) }
          : content.type === 'markdown'
            ? { ...content, markdown: text(length) }
            : { type: 'ref', ref: { kind: 'link', name: 'Demo', uri: text(length) } },
      ],
    })
    const card = (tool: ToolEntry) => (
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={tool}
          projectPath="/demo"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>
    )
    const view = render(card(entry))
    await settle()
    const control = (selector: string) => queryProtectedEntryControl(entry.id, selector)
    const disabled = () => (control('.ui-prc__btn--primary') as HTMLButtonElement).disabled
    expect(disabled()).toBe(false)
    const atLimit = details(65536)
    view.rerender(card(atLimit))
    await settle()
    expect(control('[data-truncated-input]')).not.toBeNull()
    expect(control('.ks-permission__always')).toBeNull()
    expect(control('.ks-permission__other')).toBeNull()
    expect((control('.ui-prc__btn--primary') as HTMLButtonElement).disabled).toBe(true)
    expect(calls).toEqual([])
    fullEntry = {
      ...entry,
      permission: { ...entry.permission!, requestId: 'different' },
      content: [],
    }
    fireEvent.click(control('[data-load-approval]')!)
    await settle()
    expect((control('.ui-prc__btn--primary') as HTMLButtonElement).disabled).toBe(true)
    fullEntry = atLimit
    fireEvent.click(control('[data-load-approval]')!)
    await settle()
    expect(disabled()).toBe(true)
    fullEntry = details(65540)
    fireEvent.click(control('[data-load-approval]')!)
    await settle()
    expect(calls.every((call) => call.method === 'sessions.entry')).toBe(true)
    expect(control('[data-truncated-input]')).toBeNull()
    expect((control('.ui-prc__btn--primary') as HTMLButtonElement).disabled).toBe(false)
    view.rerender(card({ ...atLimit, permission: { ...entry.permission!, requestId: 'next' } }))
    await settle()
    expect((control('.ui-prc__btn--primary') as HTMLButtonElement).disabled).toBe(true)
    view.rerender(
      card({ ...entry, permission: { ...entry.permission!, clippedDetails: ['content'] } }),
    )
    await settle()
    expect(disabled()).toBe(true)
    fullEntry = entry
    fireEvent.click(control('[data-load-approval]')!)
    await settle()
    expect(disabled()).toBe(false)
    view.rerender(card({ ...atLimit, permission: { ...entry.permission!, clippedDetails: [] } }))
    await settle()
    expect(control('[data-truncated-input]')).toBeNull()
    expect(control('.ks-permission__always')).not.toBeNull()
    expect((control('.ui-prc__btn--primary') as HTMLButtonElement).disabled).toBe(false)
  })

  it.each([false, true])(
    'keeps options for a short input with a clipped reason: %s',
    async (clipped) => {
      const entry: ToolEntry = {
        kind: 'tool',
        id: 'tool-short',
        description: clipped ? 'A reason\n\u2026' : 'A reason',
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

      expect(Boolean(queryProtectedEntryControl('tool-short', '[data-truncated-input]'))).toBe(
        clipped,
      )
      expect(queryProtectedEntryControl('tool-short', '.ks-permission__always')).not.toBeNull()
    },
  )
})
