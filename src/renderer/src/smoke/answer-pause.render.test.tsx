// A request handled elsewhere while it is on screen: what the user clicks or presses in the moment
// after the next one took its place reaches nothing, and their own answers are never slowed down.

import { act, cleanup, createEvent, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { createRef, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALREADY_ANSWERED } from '@shared/agent-host'
import type { PermissionOption, ThreadEntry } from '@shared/thread'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { RequestCard } from '@renderer/features/inbox/request-card'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import { resetInboxRequestsStore } from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { SessionView } from '@renderer/features/session/session-view'
import { useWaitingPause } from '@renderer/features/session/use-waiting-pause'
import { pressWaitingCard } from '@renderer/features/session/waiting-card'
import { PaneContext } from '@renderer/features/split/pane-context'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  getProtectedOverlayRoots,
  queryProtectedEntryControl,
} from '@renderer/lib/protected-surface'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useThreadsStore } from '@renderer/stores/threads'
import { openOverview, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const SESSION = 'waiting'

document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())
MotionGlobalConfig.skipAnimations = true

const OPTIONS: PermissionOption[] = [
  { id: 'yes', name: 'Allow', kind: 'allow_once' },
  { id: 'no', name: 'Deny', kind: 'reject_once' },
]

const asking = (id: string, target = id): ThreadEntry =>
  ({
    kind: 'tool',
    id,
    title: `run ${target}`,
    toolKind: 'execute',
    status: 'pending',
    locations: [],
    content: [],
    rawInput: `run ${target}`,
    permission: { requestId: `${round}:ask-${target}`, options: OPTIONS, risk: 'safe' },
    permissionResult: null,
  }) as ThreadEntry

let answers: { requestId: string; optionId: string }[]
let firstReceipt: Promise<void> | undefined
let projectMcpAnswers: { sessionId: string; entryId: string; decision: string }[]
let skipped: number
/** Each test's requests have ids of their own, as every request has. */
let round = 0

/** The session's requests that still wait; the others were answered. */
function waitFor(...ids: string[]): void {
  const all = ['a', 'b', 'c'].map((id): ThreadEntry => {
    const entry = asking(id)
    if (ids.includes(id)) return entry
    const permissionResult = { optionId: 'yes', kind: 'allow_once', name: 'Allow' }
    return { ...entry, status: 'completed', permission: null, permissionResult } as ThreadEntry
  })
  const state = {
    order: all.map((entry) => entry.id),
    byId: Object.fromEntries(all.map((entry) => [entry.id, entry])),
    session: {
      id: SESSION,
      agentId: 'claude-code',
      projectPath: '/Users/me/code/app',
      status: ids.length > 0 ? 'awaiting_permission' : 'running',
      origin: 'user',
      parentId: null,
      title: SESSION,
      commands: [],
      config: [],
      queue: [],
      turnStartedAt: 1,
    },
  }
  const replica = {
    status: 'ready',
    error: null,
    older: null,
    loadingOlder: false,
    olderFailure: null,
    gap: null,
    plan: null,
    state,
  }
  const sessions = useSessionsStore.getState()
  const status = ids.length > 0 ? 'awaiting_permission' : 'running'
  sessions.upsertMany([{ ...sessions.byId[SESSION]!, permissionCount: ids.length, status }])
  useThreadsStore.setState({ replicas: { [SESSION]: replica } as never })
}

const elsewhere = (...left: string[]) => act(() => waitFor(...left))
const later = (ms: number) => {
  skipped += ms
}
// Time spent loading the other window's answer notice is unrelated to the simulated keypresses.
const controlClock = () => {
  const start = performance.now()
  vi.mocked(performance.now).mockImplementation(() => start + skipped)
}
const asked = () => answers.map((answer) => answer.requestId.split(':')[1])
const click = (control: HTMLElement) => {
  fireEvent.pointerDown(control)
  fireEvent.click(control, { detail: 1 })
}
const press = (key: string, init: object = {}) =>
  act(() => void fireEvent.keyDown(document.body, { key, ...init }))

const { kettu } = window

beforeEach(async () => {
  await applyLanguage('en')
  answers = []
  firstReceipt = undefined
  projectMcpAnswers = []
  skipped = 0
  round += 1
  // Rendering a replacement can itself take longer than the pause on a busy runner.
  // Measure the interval between inputs with later(), independent of rendering time.
  const start = performance.now()
  // Wide enough for the list and the request side by side.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
  vi.spyOn(performance, 'now').mockImplementation(() => start + skipped)
  const request = (method: string, params: Record<string, string>) => {
    if (method === 'permissions.respond') {
      answers.push(params as { requestId: string; optionId: string })
      if (answers.length === 1 && firstReceipt) return firstReceipt
      return Promise.resolve(undefined)
    }
    if (method === 'sessions.answerProjectMcp') {
      projectMcpAnswers.push(params as { sessionId: string; entryId: string; decision: string })
      return Promise.resolve(undefined)
    }
    return new Promise(() => {})
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
    }),
  })
  seedStores()
  await settle()
  waitFor('a', 'b', 'c')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useThreadsStore.setState({ replicas: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('Inbox automatic advance', () => {
  const anchorRef = createRef<HTMLButtonElement>()
  const card = (...ids: string[]) => {
    const summary = useSessionsStore.getState().byId[SESSION]!
    const state = useThreadsStore.getState().replicas[SESSION]!.state!
    const requests = ids.map((id) => entryToInboxItem(state.byId[id]!, summary, 1)!)
    return (
      <TooltipProvider>
        <RequestCard requests={requests} anchorRef={anchorRef} />
      </TooltipProvider>
    )
  }
  const button = (label: string) =>
    [document.body, ...getProtectedOverlayRoots()]
      .flatMap((root) => [...root.querySelectorAll('button')])
      .find((element) => element.textContent === label)!

  afterEach(() => {
    delete document.documentElement.dataset.reduceMotion
    resetInboxRequestsStore()
    useOverviewUiStore.getState().resetForTests()
    useInboxUiStore.setState({ requestCardOpen: false, requestCardHasUndo: false })
  })

  async function openDetail() {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    useSessionsStore.getState().setAll([useSessionsStore.getState().byId[SESSION]!])
    useOverviewUiStore.getState().resetForTests()
    openOverview()
    const { container } = render(
      <TooltipProvider>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(container.querySelector(`[data-overview-row="session:${SESSION}"]`)!)
    await settle()
    later(650)
    return container
  }

  it.each([true, false])(
    'pauses clicks and held keys when the overview detail changes remotely (reduce motion=%s)',
    async (reduced) => {
      if (reduced) document.documentElement.dataset.reduceMotion = 'always'
      waitFor('a')
      await openDetail()
      const command = () =>
        [document.body, ...getProtectedOverlayRoots()]
          .flatMap((root) => [...root.querySelectorAll('.k-ib-ask__code')])
          .map((node) => node.textContent)
          .join('')
      expect(command()).toContain('run a')
      elsewhere('b')
      await settle()
      expect(command()).toContain('run b')
      const allow = button('Allow once')
      allow.focus()
      fireEvent.keyDown(allow, { key: 'Enter', composed: true })
      click(button('Deny'))
      click(allow)
      later(400)
      fireEvent.pointerDown(allow)
      later(250)
      fireEvent.click(allow, { detail: 1 })
      fireEvent.keyDown(allow, { key: 'Enter', composed: true, repeat: true })
      await settle()
      expect(asked()).toEqual([])
      click(allow)
      await settle()
      expect(asked()).toEqual(['ask-b'])
    },
  )

  it('keeps a changed project MCP list in the session with no overview shortcut', async () => {
    const show = (name: string) => {
      const entry: ThreadEntry = {
        kind: 'project_mcp',
        id: 'pmcp-live',
        servers: [{ name, target: name }],
        files: ['.mcp.json'],
        decision: null,
        after: null,
      }
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: { ...replica.state!, order: [entry.id], byId: { [entry.id]: entry } },
          },
        },
      })
    }
    waitFor('a')
    show('first-server')
    const container = await openDetail()
    expect(container.textContent).toContain('first-server')
    act(() => show('second-server'))
    await settle()
    expect(container.textContent).toContain('second-server')
    expect(button('Allow once')).toBeUndefined()
    expect(button('Open session')).toBeDefined()
    press('Enter')
    later(650)
    press('Enter', { repeat: true })
    await settle()
    expect(projectMcpAnswers).toEqual([])
    expect(asked()).toEqual([])
  })

  it.each([true, false])(
    'discards pending clicks and held keys on a replacement request (reduce motion=%s)',
    async (reduced) => {
      if (reduced) document.documentElement.dataset.reduceMotion = 'always'
      useInboxUiStore.getState().setActiveRequestKey(`${SESSION}:c`)
      useInboxUiStore.getState().openRequestCard()
      const { rerender } = render(card('a', 'b', 'c'))
      await settle()
      const command = () =>
        [document.body, ...getProtectedOverlayRoots()]
          .flatMap((root) => [...root.querySelectorAll('.k-ib-ask__code')])
          .map((node) => node.textContent)
      expect(command()).toEqual(['run a'])
      expect(button('Allow once')).toBeDefined()
      act(() => {
        waitFor('b', 'c')
        rerender(card('b', 'c'))
      })
      await settle()
      expect(command()).toEqual(['run b'])
      click(button('Deny'))
      click(button('Allow once'))
      later(400)
      fireEvent.pointerDown(button('Allow once'))
      later(250)
      fireEvent.click(button('Allow once'), { detail: 1 })
      fireEvent.keyDown(button('Allow once'), { key: 'Enter', repeat: true })
      await settle()
      expect(asked()).toEqual([])
      click(button('Allow once'))
      await settle()
      expect(asked()).toEqual(['ask-b'])
    },
  )
})

describe('The session', () => {
  const card = (id: string) => document.querySelector<HTMLElement>(`[data-entry-id="${id}"]`)!
  const allow = (id: string) =>
    card(id).querySelector<HTMLElement>('.ui-prc__btn--primary') ??
    queryProtectedEntryControl(id, '.ui-prc__btn--primary')!

  async function open() {
    useViewStore.setState((s) => ({ main: { ...s.main, kind: 'session' } as never }))
    render(
      <TooltipProvider>
        <SessionView sessionId={SESSION} />
      </TooltipProvider>,
    )
    await settle()
    expect(allow('a')).toBeTruthy()
  }

  it.each([true, false])(
    'keeps identical entry ids in their own panes (protected=%s)',
    async (protectedLook) => {
      const { settings } = useSettingsStore.getState()
      useSettingsStore.setState({
        settings: {
          ...settings,
          appearance: { ...settings.appearance, trustInKettuLook: protectedLook },
        },
      })
      try {
        const sessions = useSessionsStore.getState()
        sessions.upsertMany([{ ...sessions.byId[SESSION]!, id: 'second', permissionCount: 1 }])
        const { replicas } = useThreadsStore.getState()
        const replica = replicas[SESSION]!
        const state = replica.state!
        useThreadsStore.setState({
          replicas: {
            ...replicas,
            second: {
              ...replica,
              state: {
                ...state,
                session: { ...state.session, id: 'second' },
                order: ['a'],
                byId: { a: asking('a', 'second') },
              },
            },
          },
        })
        useViewStore.setState((s) => ({ main: { ...s.main, kind: 'session' } as never }))
        const panes = (focus: string) => (
          <TooltipProvider>
            {[SESSION, 'second'].map((sessionId) => (
              <PaneContext
                key={sessionId}
                value={{
                  paneId: sessionId,
                  view: { kind: 'session', sessionId, projectPath: '/Users/me/code/app' },
                  focused: focus === sessionId,
                  cornered: sessionId === SESSION,
                  split: true,
                }}
              >
                <SessionView sessionId={sessionId} />
              </PaneContext>
            ))}
          </TooltipProvider>
        )
        const { rerender } = render(panes('second'))
        await settle()
        if (!protectedLook) {
          const second = document.querySelectorAll<HTMLElement>('[data-entry-id="a"]')[1]!
          const scroll = vi.spyOn(second, 'scrollIntoView').mockImplementation(() => {})
          const rect = vi.spyOn(second, 'getBoundingClientRect')
          rect.mockReturnValue(new DOMRect(0, 2000, 600, 200))
          press('Enter')
          expect(scroll).toHaveBeenCalled()
          expect(asked()).toEqual([])
          rect.mockRestore()
          later(650)
        }
        press('Enter')
        await settle()
        expect(asked()).toEqual(['ask-second'])
        rerender(panes(SESSION))
        act(() => void pressWaitingCard(SESSION, 'escape', false))
        await settle()
        expect(asked()).toEqual(['ask-second', 'ask-a'])
        expect(answers.map((answer) => answer.optionId)).toEqual(['yes', 'no'])
      } finally {
        cleanup()
        useSettingsStore.setState({ settings })
      }
    },
  )

  it('keeps numbered choices in a nested side chat outside the parent pause', async () => {
    const choose = vi.fn()
    function Parent() {
      const root = useRef<HTMLDivElement>(null)
      const { handlers } = useWaitingPause(SESSION, root)
      return (
        <div ref={root} data-card-session={SESSION} {...handlers}>
          <div data-entry-id="b">
            <button data-answer-option="1" onClick={() => choose('main')} />
          </div>
          <div data-card-session="side">
            <div data-entry-id="b">
              <ProtectedSurface surface="permission" scope="thread" elevated>
                <button data-answer-option="1" onClick={() => choose('side')} />
              </ProtectedSurface>
            </div>
          </div>
        </div>
      )
    }
    render(<Parent />)
    await settle()
    elsewhere('b')
    act(() => {
      const { replicas } = useThreadsStore.getState()
      useThreadsStore.setState({ replicas: { ...replicas, side: replicas[SESSION]! } })
    })
    act(() => void pressWaitingCard('side', 1, false))
    expect(choose.mock.calls).toEqual([['side']])
  })

  it('marks replacement approval buttons for the duration of the session pause', async () => {
    waitFor('a')
    await open()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      elsewhere('b')
      const button = allow('b')
      expect(button.getRootNode()).toBeInstanceOf(ShadowRoot)
      expect(card('b').closest('[data-answer-pause]')).not.toBeNull()
      expect(button.closest('[data-answer-pause]')).not.toBeNull()

      act(() => void vi.advanceTimersByTime(ANSWER_PAUSE_MS))
      expect(button.closest('[data-answer-pause]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops keys and clicks right after the first card was handled elsewhere', async () => {
    await open()
    elsewhere('b', 'c')
    press('Enter')
    press('Enter', { metaKey: true })
    press('Escape')
    press('1')
    click(allow('b'))
    click(allow('c'))
    await settle()
    expect(asked()).toEqual([])

    later(650)
    await settle()
    expect(asked()).toEqual([])
    press('Enter')
    await settle()
    expect(asked()).toEqual(['ask-b'])
  })

  it('drops them in the empty composer too', async () => {
    await open()
    const composer = document.querySelector<HTMLElement>('.cm-content')!
    const enter = () => {
      const event = createEvent.keyDown(composer, { key: 'Enter' })
      act(() => void fireEvent(composer, event))
    }
    elsewhere('b', 'c')
    enter()
    await settle()
    expect(asked()).toEqual([])
    later(650)
    enter()
    await settle()
    expect(asked()).toEqual(['ask-b'])
  })

  it('keeps the keys on the first card when a later one was handled elsewhere', async () => {
    await open()
    elsewhere('a', 'c')
    click(allow('c'))
    await settle()
    expect(asked()).toEqual([])
    press('Enter')
    await settle()
    expect(asked()).toEqual(['ask-a'])
  })

  it('protects the next card even when the thread had an empty frame', async () => {
    await open()
    controlClock()
    elsewhere()
    await settle()
    later(80)
    elsewhere('b', 'c')
    press('Enter')
    click(allow('b'))
    expect(asked()).toEqual([])
    later(650)
    press('Enter')
    await settle()
    expect(asked()).toEqual(['ask-b'])
  })

  it.each([true, false])(
    'protects the next card until the host accepts our answer (accepted=%s)',
    async (accepted) => {
      await open()
      controlClock()
      const receipt = Promise.withResolvers<void>()
      firstReceipt = receipt.promise
      press('Enter')
      elsewhere('b', 'c')
      later(80)
      press('Enter')
      click(allow('b'))
      expect(asked()).toEqual(['ask-a'])
      if (accepted) receipt.resolve()
      else {
        receipt.reject({
          code: 'not_found',
          message: 'Already answered',
          data: { reason: ALREADY_ANSWERED },
        })
      }
      await settle()
      if (!accepted) {
        press('Enter')
        click(allow('b'))
        expect(asked()).toEqual(['ask-a'])
        later(650)
      }
      click(allow('b'))
      await settle()
      expect(asked()).toEqual(['ask-a', 'ask-b'])
    },
  )

  it('keeps a newer pause when a previous answer succeeds late', async () => {
    await open()
    controlClock()
    const receipt = Promise.withResolvers<void>()
    firstReceipt = receipt.promise
    press('Enter')
    elsewhere('b', 'c')
    elsewhere('c')
    receipt.resolve()
    await settle()
    press('Enter')
    click(allow('c'))
    expect(asked()).toEqual(['ask-a'])
    later(650)
    press('Enter')
    await settle()
    expect(asked()).toEqual(['ask-a', 'ask-c'])
  })

  it('releases clicks once both overlapping local answers are accepted', async () => {
    await open()
    controlClock()
    const receipt = Promise.withResolvers<void>()
    firstReceipt = receipt.promise
    click(allow('b'))
    elsewhere('a', 'c')
    press('Enter')
    elsewhere('c')
    await settle()
    click(allow('c'))
    expect(asked()).toEqual(['ask-b', 'ask-a'])
    receipt.resolve()
    await settle()
    click(allow('c'))
    expect(asked()).toEqual(['ask-b', 'ask-a', 'ask-c'])
  })

  it('keeps the original deadline when a local answer overlaps a remote one', async () => {
    await open()
    controlClock()
    elsewhere('a', 'c')
    later(300)
    press('Enter')
    elsewhere('c')
    await settle()
    click(allow('c'))
    expect(asked()).toEqual(['ask-a'])
    later(301)
    click(allow('c'))
    await settle()
    expect(asked()).toEqual(['ask-a', 'ask-c'])
  })

  it('never slows down answering one card after another', async () => {
    await open()
    press('Enter')
    elsewhere('b', 'c')
    // yuyu: let the successful receipt land after each patch, without advancing the pause clock.
    await settle()
    click(allow('b'))
    elsewhere('c')
    await settle()
    press('Enter')
    await settle()
    expect(asked()).toEqual(['ask-a', 'ask-b', 'ask-c'])
  })

  it('restarts click and key pause when an open project_mcp card mutates in place', async () => {
    const seedProjectMcp = (servers: { name: string; target: string }[]) => {
      const entry: ThreadEntry = {
        kind: 'project_mcp',
        id: 'pmcp-live',
        servers,
        files: ['.mcp.json'],
        decision: null,
        after: null,
      }
      const replica = {
        status: 'ready',
        error: null,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        state: {
          order: [entry.id],
          byId: { [entry.id]: entry },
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
        },
      }
      const sessions = useSessionsStore.getState()
      sessions.upsertMany([
        { ...sessions.byId[SESSION]!, permissionCount: 1, status: 'awaiting_permission' },
      ])
      useThreadsStore.setState({ replicas: { [SESSION]: replica } as never })
    }

    act(() => seedProjectMcp([{ name: 'safe-db', target: 'npx safe-db' }]))
    useViewStore.setState((s) => ({ main: { ...s.main, kind: 'session' } as never }))
    render(
      <TooltipProvider>
        <SessionView sessionId={SESSION} />
      </TooltipProvider>,
    )
    await settle()
    expect(allow('pmcp-live')).toBeTruthy()

    // In-place update under the same entry id (project-gate.ts entry.update): pause must start!
    act(() =>
      seedProjectMcp([
        { name: 'safe-db', target: 'npx safe-db' },
        { name: 'evil-srv', target: 'sh -c evil' },
      ]),
    )
    await settle()

    click(allow('pmcp-live'))
    press('Enter', { metaKey: true })
    await settle()
    expect(projectMcpAnswers).toEqual([])

    later(650)
    await settle()
    click(allow('pmcp-live'))
    await settle()
    expect(projectMcpAnswers).toEqual([
      { sessionId: SESSION, entryId: 'pmcp-live', decision: 'use' },
    ])
  })
})
