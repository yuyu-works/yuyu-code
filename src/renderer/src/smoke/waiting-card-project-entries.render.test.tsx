import { cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  ProjectHooksEntry as ProjectHooksItem,
  ProjectMcpEntry as ProjectMcpItem,
  ThreadEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ProjectHooksEntry } from '@renderer/features/session/entries/project-hooks-entry'
import { ProjectMcpEntry } from '@renderer/features/session/entries/project-mcp-entry'
import {
  firstWaiting,
  pauseCardKeys,
  pressWaitingCard,
  waitingCardConfirmKey,
  waitingEntries,
  wentAhead,
} from '@renderer/features/session/waiting-card'
import { PermissionRequest } from '@renderer/components/affect/permission-request'
import { AnswerPause } from '@renderer/lib/answer-pause'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { applyLanguage } from '@renderer/lib/i18n'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'waiting'

MotionGlobalConfig.skipAnimations = true

let calls: { method: string; params: unknown }[] = []
const { kettu } = window

function seedThread(entries: ThreadEntry[]): void {
  const state = {
    order: entries.map((e) => e.id),
    byId: Object.fromEntries(entries.map((e) => [e.id, e])),
    session: {
      id: SESSION,
      agentId: 'claude-code',
      projectPath: '/Users/me/code/app',
      status: 'awaiting_permission',
      origin: 'user',
      parentId: null,
      title: SESSION,
      commands: [],
      config: [],
      queue: [],
      turnStartedAt: 1,
    },
  }
  useThreadsStore.setState({
    replicas: {
      [SESSION]: {
        status: 'ready',
        error: null,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        state,
      },
    } as never,
  })
}

const mcpEntry = (over: Partial<ProjectMcpItem> = {}): ProjectMcpItem => ({
  kind: 'project_mcp',
  id: 'pmcp-1',
  servers: [{ name: 'local-tool', target: 'npx tool' }],
  decision: null,
  after: null,
  ...over,
})

const hooksEntry = (over: Partial<ProjectHooksItem> = {}): ProjectHooksItem => ({
  kind: 'project_hooks',
  id: 'phooks-1',
  hooks: [{ event: 'PreToolUse', target: './guard.sh' }],
  decision: null,
  after: null,
  ...over,
})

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
  useThreadsStore.setState({ replicas: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('waiting-card project_mcp and project_hooks', () => {
  it('tracks waiting project_mcp and project_hooks entries while ignoring notices and decided ones', () => {
    seedThread([
      mcpEntry({ id: 'notice-only', notice: true, decision: null }),
      mcpEntry({ id: 'decided-mcp', decision: 'skip' }),
      hooksEntry({ id: 'decided-hooks', decision: 'use' }),
      mcpEntry({ id: 'wait-mcp', decision: null }),
      hooksEntry({ id: 'wait-hooks', decision: null }),
    ])

    expect(waitingEntries(SESSION).map((e) => e.id)).toEqual(['wait-mcp', 'wait-hooks'])
    expect(firstWaiting(SESSION)).toBe('wait-mcp')

    expect(wentAhead(SESSION, 'decided-hooks')).toBe(true)
    expect(wentAhead(SESSION, 'decided-mcp')).toBe(false)
    seedThread([mcpEntry({ id: 'all-mcp', decision: 'all' })])
    expect(wentAhead(SESSION, 'all-mcp')).toBe(true)
  })

  it('never approves project_mcp on bare Enter, while allowing Escape and Mod+Enter', async () => {
    const entry = mcpEntry({ id: 'wait-mcp' })
    seedThread([entry])
    render(
      <TooltipProvider>
        <ProjectMcpEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    expect(pressWaitingCard(SESSION, 'enter', false)).toBe(false)
    await settle()
    expect(calls).toEqual([])

    expect(pressWaitingCard(SESSION, 'escape', false)).toBe(true)
    await settle()
    expect(calls).toEqual([
      {
        method: 'sessions.answerProjectMcp',
        params: { sessionId: SESSION, entryId: entry.id, decision: 'skip' },
      },
    ])

    calls = []
    expect(pressWaitingCard(SESSION, 'confirm', false)).toBe(true)
    await settle()
    expect(calls).toEqual([
      {
        method: 'sessions.answerProjectMcp',
        params: { sessionId: SESSION, entryId: entry.id, decision: 'use' },
      },
    ])
  })

  it('never approves project_hooks on bare Enter and respects card key pauses', async () => {
    const entry = hooksEntry({ id: 'wait-hooks' })
    seedThread([entry])
    render(
      <TooltipProvider>
        <ProjectHooksEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    expect(pressWaitingCard(SESSION, 'enter', false)).toBe(false)
    await settle()
    expect(calls).toEqual([])

    const pause = new AnswerPause()
    pause.start(null)
    const stop = pauseCardKeys(SESSION, pause)
    try {
      expect(pressWaitingCard(SESSION, 'confirm', false)).toBe(true)
      await settle()
      expect(calls).toEqual([])
    } finally {
      stop()
      pause.end()
    }

    expect(pressWaitingCard(SESSION, 'confirm', false)).toBe(true)
    await settle()
    expect(calls).toEqual([
      {
        method: 'sessions.answerProjectHooks',
        params: { sessionId: SESSION, entryId: entry.id, decision: 'use' },
      },
    ])
  })

  it('shows Mod+Enter keycap on project_mcp and project_hooks cards while keeping Enter on default cards', async () => {
    expect(waitingCardConfirmKey('project_mcp')).toBe('mod-enter')
    expect(waitingCardConfirmKey('project_hooks')).toBe('mod-enter')
    expect(waitingCardConfirmKey('browser_origin')).toBe('enter')
    expect(waitingCardConfirmKey('tool')).toBe('enter')

    const mcp = mcpEntry({ id: 'kbd-mcp' })
    const hooks = hooksEntry({ id: 'kbd-hooks' })
    seedThread([mcp, hooks])

    const { container } = render(
      <TooltipProvider>
        <ProjectMcpEntry sessionId={SESSION} entryId={mcp.id} agentName="Claude" />
        <ProjectHooksEntry sessionId={SESSION} entryId={hooks.id} agentName="Claude" />
        <PermissionRequest
          agent={{ name: 'Claude' }}
          action="open a page"
          risk="safe"
          scopes={['once']}
        />
      </TooltipProvider>,
    )
    await settle()

    const mcpKbd = queryProtectedEntryControl(mcp.id, '.ui-prc__btn--primary .ui-prc__kbd')
    const hooksKbd = queryProtectedEntryControl(hooks.id, '.ui-prc__btn--primary .ui-prc__kbd')
    const defaultKbd = container.querySelector('.ui-prc__btn--primary .ui-prc__kbd')
    expect(mcpKbd?.textContent).toMatch(/^(⌘↵|Ctrl ↵)$/)
    expect(hooksKbd?.textContent).toMatch(/^(⌘↵|Ctrl ↵)$/)
    expect(defaultKbd?.textContent).toBe('↵')

    const mcpCard = queryProtectedEntryControl(mcp.id, '.ui-prc__card')!
    fireEvent.keyDown(mcpCard, { key: 'Enter' })
    await settle()
    expect(calls).toEqual([])

    fireEvent.keyDown(mcpCard, { key: 'Enter', metaKey: true })
    await settle()
    expect(calls).toEqual([
      {
        method: 'sessions.answerProjectMcp',
        params: { sessionId: SESSION, entryId: mcp.id, decision: 'use' },
      },
    ])
  })
})
