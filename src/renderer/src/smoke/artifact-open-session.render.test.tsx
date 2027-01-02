import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactSummary } from '@shared/artifacts'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ArtifactViewer from '@renderer/features/artifacts/artifact-viewer'
import type { EditorState } from '@renderer/features/artifacts/editor'
import { useEntries, type Entry, type MenuTarget } from '@renderer/features/artifacts/menu-entries'
import type { ShownVersion } from '@renderer/features/artifacts/use-artifact'
import { useViewerTools } from '@renderer/features/artifacts/viewer-tools'
import { applyLanguage } from '@renderer/lib/i18n'
import { useArtifactsStore } from '@renderer/stores/artifacts'
import { closeBotArtifactPreview, useBotPanelStore } from '@renderer/stores/bot-panel'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openArtifact, useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

const ART_ID = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D9'
const BOT_ID = 'release-bot'
const BOT_SESSION = 'bot-main'
const ORDINARY_SESSION = 'running'

const SHOWN: ShownVersion = {
  version: 1,
  title: 'Release report',
  files: 1,
  canvas: null,
  doc: null,
  paths: new Set(['index.html']),
  sums: null,
  loadFrom: new Map(),
}

const EDITING: EditorState = {
  mode: null,
  picked: null,
  pickedGroup: null,
  pin: null,
  hoverPin: null,
  typing: false,
}

async function viewsDuring(go: () => void): Promise<unknown[]> {
  const views: unknown[] = []
  const stop = useViewStore.subscribe((state, before) => {
    if (state.main !== before.main) views.push(state.main)
  })
  act(go)
  await settle()
  stop()
  return views
}

describe('Opening a session from an artifact routes Bot chats directly to the Bot workbench', () => {
  const originalAgents = window.kettu.agents
  const originalArtifacts = window.kettu.artifacts
  let guard: ReturnType<typeof mountGuard>

  beforeEach(async () => {
    applyLanguage('en')
    seedStores()
    await settle()
    closeBotArtifactPreview()
    const botSummary = useSessionsStore.getState().byId[BOT_SESSION]!
    const artifact: ArtifactSummary = {
      id: ART_ID,
      title: 'Release report',
      kind: 'web',
      project: botSummary.projectPath,
      scratch: false,
      sessionId: BOT_SESSION,
      version: 1,
      files: 1,
      editing: [BOT_SESSION],
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      deletedAt: null,
      type: null,
    } as unknown as ArtifactSummary
    useArtifactsStore.setState({ list: [artifact], deleted: [] })
    const agentsProxy = new Proxy(originalAgents, {
      get(target, key) {
        if (key === 'request') {
          return (method: string, params: unknown) => {
            if (method === 'artifacts.read') {
              return Promise.resolve({
                id: ART_ID,
                title: 'Release report',
                version: 1,
                html: '<html><body><p>Report</p></body></html>',
                files: [{ path: 'index.html', bytes: 38 }],
                canvas: null,
                doc: null,
                type: null,
              })
            }
            if (method === 'artifacts.versions') {
              return Promise.resolve([
                { version: 1, createdAt: 1_700_000_000_000, sessionId: BOT_SESSION, summary: null },
              ])
            }
            if (method === 'artifacts.comments' || method === 'artifacts.comments.list') {
              return Promise.resolve([])
            }
            if (method === 'sessions.queue') return Promise.resolve({ ok: true })
            return target.request(method as never, params as never)
          }
        }
        return Reflect.get(target, key)
      },
    })
    const artifactsProxy = new Proxy(originalArtifacts, {
      get(target, key) {
        if (key === 'open') return () => Promise.resolve({ url: 'http://127.0.0.1:4321/' })
        if (key === 'close') return () => Promise.resolve()
        if (key === 'onStopped') return () => () => {}
        if (key === 'pageImage') return () => Promise.resolve(null)
        return Reflect.get(target, key)
      },
    })
    Object.defineProperty(window.kettu, 'agents', { value: agentsProxy, configurable: true })
    Object.defineProperty(window.kettu, 'artifacts', { value: artifactsProxy, configurable: true })
    openArtifact(ART_ID)
    guard = mountGuard()
  })

  afterEach(() => {
    Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
    Object.defineProperty(window.kettu, 'artifacts', {
      value: originalArtifacts,
      configurable: true,
    })
    closeBotArtifactPreview()
    vi.restoreAllMocks()
    cleanup()
    guard.restore()
  })

  it('menu-entries.ts opens Bot workbench directly with artifact drawer, and keeps ordinary sessions opening side tab', async () => {
    let entries: Entry[] = []
    function Harness({ target }: { target: MenuTarget }) {
      entries = useEntries(target, {
        inSession: false,
        historyOpen: false,
        onVersionHistory: () => {},
      })
      return null
    }

    const botSummary = useSessionsStore.getState().byId[BOT_SESSION]!
    const botTarget: MenuTarget = {
      id: ART_ID,
      title: 'Release report',
      kind: 'web',
      project: botSummary.projectPath,
      scratch: false,
      sessionId: BOT_SESSION,
      version: 1,
      versions: 1,
      files: 1,
      latest: true,
      deletedAt: null,
    }
    render(
      <TooltipProvider>
        <Harness target={botTarget} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const botEntry = entries.find((entry) => entry.key === 'session')
    expect(botEntry?.run).toBeDefined()
    const botViews = await viewsDuring(() => botEntry!.run!())
    expect(botViews).toEqual([{ kind: 'bot', botId: BOT_ID }])
    expect(useBotPanelStore.getState().artifactPreview).toMatchObject({
      botId: BOT_ID,
      artifactId: ART_ID,
      sessionId: BOT_SESSION,
    })

    cleanup()
    closeBotArtifactPreview()
    openArtifact(ART_ID)

    const ordinary = useSessionsStore.getState().byId[ORDINARY_SESSION]!
    const ordinaryTarget: MenuTarget = {
      ...botTarget,
      project: ordinary.projectPath,
      sessionId: ORDINARY_SESSION,
    }
    render(
      <TooltipProvider>
        <Harness target={ordinaryTarget} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const sessionEntry = entries.find((entry) => entry.key === 'session')
    const sessionViews = await viewsDuring(() => sessionEntry!.run!())
    expect(sessionViews).toEqual([{ kind: 'session', sessionId: ORDINARY_SESSION }])
    expect(useViewStore.getState().sidePane[ORDINARY_SESSION]).toBe('artifact')
    expect(useViewStore.getState().sideDoc[ORDINARY_SESSION]).toBe(`artifact:${ART_ID}`)
    expect(useBotPanelStore.getState().artifactPreview).toBeNull()
    guard.expectNoCrash('menu-entries')
  })

  it('artifact-viewer.tsx FollowNotice Open session opens Bot workbench directly with artifact drawer', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
    const { container } = render(
      <TooltipProvider>
        <ArtifactViewer where="main" id={ART_ID} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('artifact-viewer mount')

    const face = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>(`button[data-p="${BOT_SESSION}"]`)
      expect(button).not.toBeNull()
      return button!
    })
    fireEvent.click(face)
    await settle()

    const openBtn = await waitFor(() => screen.getByRole('button', { name: 'Open session' }))
    const views = await viewsDuring(() => fireEvent.click(openBtn))
    expect(views).toEqual([{ kind: 'bot', botId: BOT_ID }])
    expect(useBotPanelStore.getState().artifactPreview).toMatchObject({
      botId: BOT_ID,
      artifactId: ART_ID,
      sessionId: BOT_SESSION,
    })
    guard.expectNoCrash('artifact-viewer')
  })

  it('viewer-tools.tsx Open session button opens Bot workbench directly with artifact drawer', async () => {
    const botSummary = useSessionsStore.getState().byId[BOT_SESSION]!
    function ToolsHarness() {
      const area = useRef<HTMLDivElement>(null)
      const tools = useViewerTools({
        id: ART_ID,
        title: 'Release report',
        summary: {
          id: ART_ID,
          title: 'Release report',
          project: botSummary.projectPath,
          version: 1,
          sessionId: BOT_SESSION,
        } as ArtifactSummary,
        shown: SHOWN,
        head: 1,
        latest: true,
        editable: 'yes',
        mode: 'view',
        right: null,
        picked: null,
        editor: null,
        editing: EDITING,
        threads: [],
        commentsError: null,
        versions: [
          {
            version: 1,
            at: 1_700_000_000_000,
            sessionId: BOT_SESSION,
            summary: null,
          } as unknown as never,
        ],
        versionsError: null,
        walk: null,
        onStep: () => {},
        presence: null,
        doc: null,
        page: null,
        beside: null,
        content: { reveal: () => null },
        area,
        root: area,
      })
      return (
        <div ref={area}>
          <button type="button" onClick={() => tools.askWhole()}>
            Ask whole
          </button>
          {tools.overlay}
        </div>
      )
    }

    const { container } = render(
      <TooltipProvider>
        <ToolsHarness />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Ask whole' }))
    await settle()

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    fireEvent.change(textarea, { target: { value: 'Check section 2' } })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })

    const openBtn = await waitFor(() => screen.getByRole('button', { name: 'Open session' }))
    const views = await viewsDuring(() => fireEvent.click(openBtn))
    expect(views).toEqual([{ kind: 'bot', botId: BOT_ID }])
    expect(useBotPanelStore.getState().artifactPreview).toMatchObject({
      botId: BOT_ID,
      artifactId: ART_ID,
      sessionId: BOT_SESSION,
    })
    guard.expectNoCrash('viewer-tools')
  })
})
