import { cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  BrowserOriginEntry as BrowserOriginItem,
  ProjectHooksEntry as ProjectHooksItem,
  ProjectMcpEntry as ProjectMcpItem,
  ThreadEntry,
} from '@shared/thread'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BrowserOriginEntry } from '@renderer/features/session/entries/browser-origin-entry'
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
import {
  findHiddenProtectedEntry,
  queryProtectedEntryControl,
  registerProtectedSurface,
} from '@renderer/lib/protected-surface'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'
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

describe('split-pane waiting-card shortcuts stay scoped to the focused session', () => {
  const LEFT = 'split-left'
  const RIGHT = 'split-right'
  const SHARED_ID = 'e:1'

  function seedSplitSessions(leftEntries: ThreadEntry[], rightEntries: ThreadEntry[]): void {
    const makeReplica = (sessionId: string, entries: ThreadEntry[]) => ({
      status: 'ready',
      error: null,
      older: null,
      loadingOlder: false,
      olderFailure: null,
      gap: null,
      plan: null,
      state: {
        order: entries.map((e) => e.id),
        byId: Object.fromEntries(entries.map((e) => [e.id, e])),
        session: {
          id: sessionId,
          agentId: 'claude-code',
          projectPath: '/Users/me/code/app',
          status: 'awaiting_permission',
          origin: 'user',
          parentId: null,
          title: sessionId,
          commands: [],
          config: [],
          queue: [],
          turnStartedAt: 1,
        },
      },
    })
    useThreadsStore.setState({
      replicas: {
        [LEFT]: makeReplica(LEFT, leftEntries),
        [RIGHT]: makeReplica(RIGHT, rightEntries),
      },
    } as never)
  }

  const originEntry = (requestId: number, origin: string): BrowserOriginItem => ({
    kind: 'browser_origin',
    id: SHARED_ID,
    requestId,
    origin,
    decision: null,
    after: null,
  })

  const initialTrustInKettuLook = useSettingsStore.getState().settings.appearance.trustInKettuLook

  afterEach(() => {
    setTrustIsolation(initialTrustInKettuLook)
  })

  function setTrustIsolation(isolated: boolean): void {
    const { settings } = useSettingsStore.getState()
    useSettingsStore.setState({
      settings: {
        ...settings,
        appearance: { ...settings.appearance, trustInKettuLook: isolated },
      },
    })
  }

  for (const mode of [
    { label: 'ordinary light-DOM buttons', isolated: false },
    { label: 'protected shadow surfaces', isolated: true },
  ]) {
    it(`targets right pane only for all card keys (${mode.label})`, async () => {
      setTrustIsolation(mode.isolated)
      const leftOrigin = originEntry(1, 'https://left.example')
      const rightOrigin = originEntry(2, 'https://right.example')
      seedSplitSessions([leftOrigin], [rightOrigin])

      const view = render(
        <TooltipProvider>
          <div data-thread-body={LEFT}>
            <BrowserOriginEntry sessionId={LEFT} entryId={SHARED_ID} agentName="Claude" />
          </div>
          <div data-thread-body={RIGHT}>
            <BrowserOriginEntry sessionId={RIGHT} entryId={SHARED_ID} agentName="Claude" />
          </div>
        </TooltipProvider>,
      )
      await settle()

      // Both panes have entry e:1 mounted; shortcuts for RIGHT must only answer RIGHT.
      expect(pressWaitingCard(RIGHT, 'enter', false)).toBe(true)
      await settle()
      expect(calls).toEqual([
        {
          method: 'browser.answerOrigin',
          params: { sessionId: RIGHT, entryId: SHARED_ID, decision: 'session' },
        },
      ])

      calls = []
      expect(pressWaitingCard(RIGHT, 'confirm', false)).toBe(true)
      await settle()
      expect(calls).toEqual([
        {
          method: 'browser.answerOrigin',
          params: { sessionId: RIGHT, entryId: SHARED_ID, decision: 'session' },
        },
      ])

      calls = []
      expect(pressWaitingCard(RIGHT, 'escape', false)).toBe(true)
      await settle()
      expect(calls).toEqual([
        {
          method: 'browser.answerOrigin',
          params: { sessionId: RIGHT, entryId: SHARED_ID, decision: 'deny' },
        },
      ])

      // When RIGHT's card is unmounted, shortcuts for RIGHT must return false and never click LEFT.
      calls = []
      view.rerender(
        <TooltipProvider>
          <div data-thread-body={LEFT}>
            <BrowserOriginEntry sessionId={LEFT} entryId={SHARED_ID} agentName="Claude" />
          </div>
          <div data-thread-body={RIGHT} />
        </TooltipProvider>,
      )
      await settle()

      expect(pressWaitingCard(RIGHT, 'enter', false)).toBe(false)
      expect(pressWaitingCard(RIGHT, 'confirm', false)).toBe(false)
      expect(pressWaitingCard(RIGHT, 'escape', false)).toBe(false)
      await settle()
      expect(calls).toEqual([])

      // Number keys across both panes (present vs unmounted right card).
      view.unmount()
      const picked: string[] = []
      const numView = render(
        <TooltipProvider>
          <div data-thread-body={LEFT}>
            <div data-entry-id={SHARED_ID}>
              <ProtectedSurface surface="permission" scope="thread" elevated>
                <button type="button" data-answer-option="1" onClick={() => picked.push(LEFT)}>
                  Left 1
                </button>
              </ProtectedSurface>
            </div>
          </div>
          <div data-thread-body={RIGHT}>
            <div data-entry-id={SHARED_ID}>
              <ProtectedSurface surface="permission" scope="thread" elevated>
                <button type="button" data-answer-option="1" onClick={() => picked.push(RIGHT)}>
                  Right 1
                </button>
              </ProtectedSurface>
            </div>
          </div>
        </TooltipProvider>,
      )
      await settle()

      expect(pressWaitingCard(RIGHT, 1, false)).toBe(true)
      expect(picked).toEqual([RIGHT])

      picked.length = 0
      numView.rerender(
        <TooltipProvider>
          <div data-thread-body={LEFT}>
            <div data-entry-id={SHARED_ID}>
              <ProtectedSurface surface="permission" scope="thread" elevated>
                <button type="button" data-answer-option="1" onClick={() => picked.push(LEFT)}>
                  Left 1
                </button>
              </ProtectedSurface>
            </div>
          </div>
          <div data-thread-body={RIGHT} />
        </TooltipProvider>,
      )
      await settle()

      expect(pressWaitingCard(RIGHT, 1, false)).toBe(false)
      expect(picked).toEqual([])
    })
  }

  it('scopes shadow-only protected surfaces without placeholders and ignores unidentifiable ones', () => {
    const leftOrigin = originEntry(1, 'https://left.example')
    const rightOrigin = originEntry(2, 'https://right.example')
    seedSplitSessions([leftOrigin], [rightOrigin])

    const clicked: string[] = []
    const mountShadowOnly = (
      label: string,
      opts: { sessionAttr?: string; registeredSessionId?: string; hidden?: boolean },
    ) => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const shadowRoot = host.attachShadow({ mode: 'open' })
      const rootEl = document.createElement('div')
      const card = document.createElement('div')
      card.setAttribute('data-entry-id', SHARED_ID)
      if (opts.sessionAttr) card.setAttribute('data-entry-session', opts.sessionAttr)
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ui-prc__btn--primary'
      btn.addEventListener('click', () => clicked.push(label))
      card.appendChild(btn)
      rootEl.appendChild(card)
      shadowRoot.appendChild(rootEl)
      const unregister = registerProtectedSurface({
        shadowRoot,
        rootElement: rootEl,
        placeholder: null,
        kind: 'permission',
        mode: 'overlay',
        sessionId: opts.registeredSessionId,
        isHidden: opts.hidden ? () => true : undefined,
      })
      return () => {
        unregister()
        host.remove()
      }
    }

    const cleanups = [
      mountShadowOnly('unknown', {}),
      mountShadowOnly('left-hidden', { registeredSessionId: LEFT, hidden: true }),
    ]
    try {
      // Neither an unidentifiable shadow-only surface nor LEFT's surface may match RIGHT.
      expect(findHiddenProtectedEntry(SHARED_ID, RIGHT)).toBeNull()
      expect(findHiddenProtectedEntry(SHARED_ID, LEFT)).not.toBeNull()
      expect(pressWaitingCard(RIGHT, 'enter', false)).toBe(false)
      expect(clicked).toEqual([])

      // A shadow-only surface tagged via data-entry-session matches RIGHT without touching others.
      cleanups.push(mountShadowOnly('right-attr', { sessionAttr: RIGHT }))
      expect(pressWaitingCard(RIGHT, 'enter', false)).toBe(true)
      expect(clicked).toEqual(['right-attr'])
    } finally {
      for (const stop of cleanups) stop()
    }
  })
})
