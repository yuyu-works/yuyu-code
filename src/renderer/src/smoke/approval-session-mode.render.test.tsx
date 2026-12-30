import { cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import { sessionKey } from '@shared/session-keys'
import type {
  AgentId,
  BotWorkRequestEntry as BotWorkRequestEntryModel,
  ConfigOption,
  PermissionOption,
  ToolEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotWorkRequestEntry } from '@renderer/features/session/entries/bot-work-request-entry'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'session-mode-label'

const OPTIONS: PermissionOption[] = [
  { id: 'once', name: 'Allow once', kind: 'allow_once' },
  {
    id: KETTU_ALLOW_SESSION_OPTION_ID,
    name: 'Always allow in this session',
    kind: 'allow_always',
    description: 'Switch this session to Full access',
  },
  { id: 'deny', name: 'Deny', kind: 'reject_once' },
]

function seedSession(
  agentId: AgentId,
  config: ConfigOption[],
  origin: 'user' | 'task' | 'bot_main' = 'user',
  entry?: BotWorkRequestEntryModel,
): void {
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
        state: {
          order: entry ? [entry.id] : [],
          byId: entry ? { [entry.id]: entry } : {},
          session: {
            id: SESSION,
            agentId,
            projectPath: '/Users/me/code/app',
            status: 'awaiting_permission',
            origin,
            parentId: null,
            title: SESSION,
            commands: [],
            config,
            queue: [],
            turnStartedAt: 1,
          },
        },
      },
    },
  } as never)
}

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

describe('Session always-allow button names the target mode', () => {
  it('names Full access directly on the button and switches immediately on click', async () => {
    seedSession('claude-code', [
      {
        id: 'mode',
        name: 'Permission mode',
        category: 'mode',
        type: 'select',
        value: 'default',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'acceptEdits', name: 'Accept edits' },
          { value: 'bypassPermissions', name: 'Full access' },
        ],
      },
    ])
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-claude',
      title: 'ls',
      toolKind: 'read',
      status: 'pending',
      locations: [],
      content: [],
      permission: { requestId: 'req-claude', options: OPTIONS, risk: 'safe' },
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
          agentIdOverride="claude-code"
        />
      </TooltipProvider>,
    )
    await settle()

    const sessionBtn = queryProtectedEntryControl('tool-claude', '.ks-permission__always')!
    expect(sessionBtn.textContent).toContain('Full access')
    expect(sessionBtn.getAttribute('data-danger')).toBe('true')

    // Click sends directly without a secondary modal.
    fireEvent.click(sessionBtn)
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: {
        sessionId: SESSION,
        requestId: 'req-claude',
        optionId: KETTU_ALLOW_SESSION_OPTION_ID,
      },
    })
  })

  it('names Auto mode without danger tone when Antigravity resolves to managed Auto', async () => {
    seedSession('antigravity', [
      {
        id: 'mode',
        name: 'Permission mode',
        category: 'mode',
        type: 'select',
        value: 'default',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'auto', name: 'Auto' },
          { value: 'full-access', name: 'Full access' },
        ],
      },
    ])
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-agy',
      title: 'read_file',
      toolKind: 'read',
      status: 'pending',
      locations: [],
      content: [],
      permission: { requestId: 'req-agy', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Antigravity"
          media={[]}
          agentIdOverride="antigravity"
        />
      </TooltipProvider>,
    )
    await settle()

    const sessionBtn = queryProtectedEntryControl('tool-agy', '.ks-permission__always')!
    expect(sessionBtn.textContent).toContain('Auto')
    expect(sessionBtn.getAttribute('data-danger')).toBeNull()
  })

  it('keeps the plain session-allow label for gate-only Pi task sessions', async () => {
    seedSession('pi', [], 'task')
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-pi',
      title: 'read',
      toolKind: 'read',
      status: 'pending',
      locations: [],
      content: [],
      permission: { requestId: 'req-pi', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Pi"
          media={[]}
          agentIdOverride="pi"
        />
      </TooltipProvider>,
    )
    await settle()

    const sessionBtn = queryProtectedEntryControl('tool-pi', '.ks-permission__always')!
    expect(sessionBtn.textContent).toContain('Always allow in this session')
    expect(sessionBtn.getAttribute('data-danger')).toBeNull()
  })

  it.each(['snapshot', 'summary', 'worktree'])(
    'shows the remote work computer and project from the %s and answers via the Bot chat',
    async (source) => {
      const entry: BotWorkRequestEntryModel = {
        kind: 'bot_work_request',
        id: 'remote-work',
        workSessionId: 'waiting',
        workSessionTitle: 'Test build',
        workHostId: 'studio',
        workHostName: 'Studio',
        workAgentId: 'claude-code',
        ...(source !== 'summary' ? { workProjectPath: '/server/app' } : {}),
        toolTitle: 'pnpm test',
        toolKind: 'execute',
        rawInput: 'pnpm test',
        locations: [],
        permission: { requestId: 'remote-ask', options: OPTIONS, risk: 'safe' },
        permissionResult: null,
        after: null,
      }
      seedSession('codex', [], 'bot_main', entry)
      if (source !== 'snapshot') {
        const sessions = useSessionsStore.getState()
        const id = sessionKey('studio', entry.workSessionId)
        sessions.upsert({
          ...sessions.byId.waiting!,
          id,
          projectPath: '/server/app',
          ...(source === 'worktree'
            ? {
                worktree: {
                  path: '/task',
                  cwd: '/task/sub',
                  branch: 'review',
                  base: 'main',
                  baseOid: 'a',
                  state: 'ready' as const,
                },
              }
            : {}),
        })
        onTestFinished(() => sessions.remove(id))
      }
      const { container } = render(
        <TooltipProvider>
          <BotWorkRequestEntry sessionId={SESSION} entryId={entry.id} />
        </TooltipProvider>,
      )
      await settle()
      expect(container.textContent).toContain('Studio')
      expect(container.textContent).toContain(source === 'worktree' ? '/task/sub' : '/server/app')
      expect(container.textContent).not.toContain('/Users/me/code/app')
      expect(queryProtectedEntryControl(entry.id, '.ks-permission__always')).not.toBeNull()
      fireEvent.click(queryProtectedEntryControl(entry.id, '.ui-prc__btn--primary')!)
      await settle()
      expect(calls).toContainEqual({
        method: 'permissions.respond',
        params: { sessionId: SESSION, requestId: 'remote-ask', optionId: 'once' },
      })
    },
  )

  it('uses work session config or host description on BotWorkRequestEntry session-allow button', async () => {
    const workEntry: BotWorkRequestEntryModel = {
      kind: 'bot_work_request',
      id: 'bwr-mode',
      workSessionId: 'work-sess-1',
      workSessionTitle: 'Fix build',
      workAgentId: 'claude-code',
      workHostId: null,
      workHostName: null,
      toolTitle: 'ls',
      toolKind: 'read',
      locations: [],
      content: [],
      permission: { requestId: 'req-bwr-mode', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
      after: null,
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
          state: {
            order: [workEntry.id],
            byId: { [workEntry.id]: workEntry },
            session: {
              id: SESSION,
              agentId: 'codex',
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
          },
        },
      },
    } as never)

    render(
      <TooltipProvider>
        <BotWorkRequestEntry sessionId={SESSION} entryId={workEntry.id} />
      </TooltipProvider>,
    )
    await settle()

    const fallbackBtn = queryProtectedEntryControl('bwr-mode', '.ks-permission__always')!
    expect(fallbackBtn.textContent).toContain('Full access')
    expect(fallbackBtn.getAttribute('data-danger')).toBe('true')

    cleanup()

    const agyWorkEntry: BotWorkRequestEntryModel = {
      ...workEntry,
      id: 'bwr-agy',
      workSessionId: 'work-sess-agy',
      workAgentId: 'antigravity',
      permission: { requestId: 'req-bwr-agy', options: OPTIONS, risk: 'safe' },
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
          state: {
            order: [agyWorkEntry.id],
            byId: { [agyWorkEntry.id]: agyWorkEntry },
            session: {
              id: SESSION,
              agentId: 'claude-code',
              projectPath: '/Users/me/code/app',
              status: 'awaiting_permission',
              origin: 'user',
              parentId: null,
              title: SESSION,
              commands: [],
              config: [
                {
                  id: 'mode',
                  name: 'Permission mode',
                  category: 'mode',
                  type: 'select',
                  value: 'default',
                  choices: [
                    { value: 'default', name: 'Ask' },
                    { value: 'bypassPermissions', name: 'Full access' },
                  ],
                },
              ],
              queue: [],
              turnStartedAt: 1,
            },
          },
        },
        'work-sess-agy': {
          status: 'ready',
          error: null,
          older: null,
          loadingOlder: false,
          olderFailure: null,
          gap: null,
          plan: null,
          state: {
            order: [],
            byId: {},
            session: {
              id: 'work-sess-agy',
              agentId: 'antigravity',
              projectPath: '/Users/me/code/app',
              status: 'awaiting_permission',
              origin: 'user',
              parentId: null,
              title: 'Fix build',
              commands: [],
              config: [
                {
                  id: 'mode',
                  name: 'Permission mode',
                  category: 'mode',
                  type: 'select',
                  value: 'default',
                  choices: [
                    { value: 'default', name: 'Ask' },
                    { value: 'auto', name: 'Auto' },
                    { value: 'full-access', name: 'Full access' },
                  ],
                },
              ],
              queue: [],
              turnStartedAt: 1,
            },
          },
        },
      },
    } as never)

    render(
      <TooltipProvider>
        <BotWorkRequestEntry sessionId={SESSION} entryId={agyWorkEntry.id} />
      </TooltipProvider>,
    )
    await settle()

    const workBtn = queryProtectedEntryControl('bwr-agy', '.ks-permission__always')!
    expect(workBtn.textContent).toContain('Auto')
    expect(workBtn.getAttribute('data-danger')).toBeNull()
  })
})
