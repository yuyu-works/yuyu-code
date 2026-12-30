// Asking about the artifact beside a session: it goes to the composer that shows for that session,
// and to a box over the artifact when none does, so a press is never lost.
import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CommentAnchor, CommentThread } from '@shared/artifact-comments'
import type { ArtifactSummary } from '@shared/artifacts'
import type { AgentId } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import type { ArtifactEditor, EditorState } from '@renderer/features/artifacts/editor'
import type { ShownVersion } from '@renderer/features/artifacts/use-artifact'
import { useViewerTools } from '@renderer/features/artifacts/viewer-tools'
import { Composer } from '@renderer/features/session/composer/composer'
import { forgetHostSessions, learnArtifactHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import type { ViewerMode } from '@renderer/stores/artifact-viewer'
import { setPaneSelection } from '@renderer/stores/artifacts'
import { useConnectionStore } from '@renderer/stores/connection'
import { useHostsStore } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

// happy-dom tells of a selection change at once, in the middle of the editor's own update.
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())
MotionGlobalConfig.skipAnimations = true

const SESSION = 'finished'
const HOST = '0123456789abcdef0123456789abcdef'
const PROJECT = '/code/harbor'
const WORKTREE = '/code/.worktrees/harbor-1'
const TITLE = 'Harbor plan'

const SHOWN: ShownVersion = {
  version: 1,
  title: TITLE,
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

function Viewer({
  id,
  mode,
  panel,
  folder,
}: {
  id: string
  mode: ViewerMode
  panel: string
  folder: string
}) {
  const area = useRef<HTMLDivElement>(null)
  const tools = useViewerTools({
    id,
    title: TITLE,
    summary: {
      id,
      title: TITLE,
      project: folder,
      version: 1,
      sessionId: SESSION,
    } as ArtifactSummary,
    shown: SHOWN,
    head: 1,
    latest: true,
    editable: 'yes',
    mode,
    right: null,
    picked: null,
    editor: null,
    editing: EDITING,
    threads: [],
    commentsError: null,
    versions: [],
    versionsError: null,
    walk: null,
    onStep: () => {},
    presence: null,
    doc: null,
    page: null,
    beside: { panel, projectPath: folder },
    content: { reveal: () => null },
    area,
    root: area,
  })
  return (
    <div ref={area}>
      <button type="button" onClick={() => tools.askWhole()}>
        Ask about it
      </button>
      {tools.overlay}
    </div>
  )
}

interface Scene {
  id?: string
  mode?: ViewerMode
  panel?: string
  project?: string
  folder?: string
  /** How the session's composer is: in sight, under the maximized panel, or not there. */
  composer?: 'shown' | 'covered' | 'none'
}

async function ask({
  id = 'art-1',
  mode = 'view',
  panel = SESSION,
  project = PROJECT,
  folder = project,
  composer = 'shown',
}: Scene): Promise<void> {
  useThreadsStore.setState({
    replicas: {
      [SESSION]: {
        state: {
          order: [],
          byId: {},
          session: {
            id: SESSION,
            agentId: 'codex' as AgentId,
            projectPath: project,
            status: 'ready',
            origin: 'user',
            parentId: null,
            title: SESSION,
            commands: [],
            config: [],
            queue: [],
          },
        },
      },
    } as never,
  })
  useViewStore.setState({
    sidePane: { [panel]: 'artifact' },
    sideDoc: { [panel]: `artifact:${id}` },
  } as never)
  render(
    <TooltipProvider>
      {composer !== 'none' && (
        <div inert={composer === 'covered'}>
          <Composer
            sessionId={SESSION}
            agentName="Codex"
            trayAgentId={'codex' as AgentId}
            trayHostId={null}
          />
        </div>
      )}
      <Viewer id={id} mode={mode} panel={panel} folder={folder} />
    </TooltipProvider>,
  )
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Ask about it' }))
  await settle()
}

const inComposer = () => screen.queryByRole('button', { name: `Remove ${TITLE}` }) !== null
const askBox = () => screen.queryByRole('dialog', { name: 'Ask an agent' })

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  setPaneSelection(null)
})

describe('Ask about an artifact beside a session', () => {
  for (const mode of ['view', 'comment'] as const) {
    it(`goes to the composer in ${mode}`, async () => {
      await ask({ mode })
      expect(inComposer()).toBe(true)
      expect(askBox()).toBeNull()
    })

    it(`goes to the composer of a session in a worktree in ${mode}`, async () => {
      await ask({ mode, folder: WORKTREE })
      expect(inComposer()).toBe(true)
    })

    it(`goes to the composer for another computer's in ${mode}`, async () => {
      await ask({ mode, project: onHost(HOST, PROJECT), folder: onHost(HOST, WORKTREE) })
      expect(inComposer()).toBe(true)
    })

    for (const composer of ['covered', 'none'] as const) {
      it(`opens the ask box when the composer is ${composer} in ${mode}`, async () => {
        await ask({ mode, composer })
        expect(askBox()?.textContent).toContain(TITLE)
      })
    }

    it(`opens the ask box in Overview's drawer in ${mode}`, async () => {
      await ask({ mode, panel: `overview:${SESSION}`, composer: 'none' })
      expect(askBox()?.textContent).toContain(TITLE)
    })
  }
})

describe('older-host comment spot and area fallback', () => {
  const OLD_HOST_ID = 'b'.repeat(32)
  const CANVAS_SHOWN: ShownVersion = {
    version: 1,
    title: TITLE,
    files: 1,
    canvas: {
      pages: [
        {
          id: 'frame-1',
          number: 1,
          name: 'Landing',
          file: 'frame-1.html',
          group: 0,
          index: 1,
          x: 0,
          y: 0,
          width: 800,
          height: 600,
        },
      ],
      titles: [],
      width: 800,
      height: 600,
    },
    doc: null,
    paths: new Set(['frame-1.html']),
    sums: null,
    loadFrom: new Map(),
  }

  function makeStubEditor(state: EditorState): ArtifactEditor {
    return {
      subscribe: () => () => {},
      setPins: () => {},
      trackAnchor: () => {},
      onPinRepin: () => () => {},
      getAnchor: () => null,
      subscribeAnchor: () => () => {},
      recomputeAnchor: () => {},
      clearPick: () => {},
      clearPin: () => {},
      scrollToAnchor: () => {},
      get: () => state,
    } as unknown as ArtifactEditor
  }

  function CommentToolsHarness({
    id,
    shown,
    editing,
    editor,
    areaDraft,
    slideAreaDraft,
    docQuoteDraft,
  }: {
    id: string
    shown: ShownVersion
    editing: EditorState
    editor: ArtifactEditor | null
    areaDraft?: CommentAnchor
    slideAreaDraft?: CommentAnchor
    docQuoteDraft?: CommentAnchor
  }) {
    const area = useRef<HTMLDivElement>(null)
    const [inlineAnchor, setInlineAnchor] = useState<CommentAnchor | null>(null)
    const tools = useViewerTools({
      id,
      title: TITLE,
      summary: {
        id,
        title: TITLE,
        project: PROJECT,
        version: 1,
        sessionId: SESSION,
      } as ArtifactSummary,
      shown,
      head: 1,
      latest: true,
      editable: 'yes',
      mode: 'comment',
      right: 'comments',
      picked: null,
      editor,
      editing,
      threads: [],
      commentsError: null,
      versions: [],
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
      <div
        ref={area}
        data-supports-extras={String(tools.commentSurface.supportsAnchorExtras)}
        data-draft-has-spot={String(
          Boolean(
            tools.commentSurface.draftAnchor?.point || tools.commentSurface.draftAnchor?.area,
          ),
        )}
      >
        {areaDraft && (
          <button
            type="button"
            onClick={() =>
              tools.commentSurface.openDraft(areaDraft, {
                left: 10,
                top: 10,
                right: 90,
                bottom: 90,
              })
            }
          >
            Trigger canvas area
          </button>
        )}
        {slideAreaDraft && (
          <button type="button" onClick={() => setInlineAnchor(slideAreaDraft)}>
            Trigger slide area
          </button>
        )}
        {docQuoteDraft && (
          <button type="button" onClick={() => setInlineAnchor(docQuoteDraft)}>
            Trigger doc quote
          </button>
        )}
        {inlineAnchor && tools.docDraft(inlineAnchor, () => setInlineAnchor(null))}
        {tools.overlay}
      </div>
    )
  }

  function installCommentRpc(sent: Array<{ host: string; anchor: CommentAnchor; body: string }>) {
    const originalAgents = window.kettu.agents
    const originalHosts = window.kettu.hosts
    const answer = (hostTag: string, method: string, params?: Record<string, unknown>) => {
      if (method === 'artifacts.comment') {
        const anchor = params!.anchor as CommentAnchor
        const body = String(params!.body ?? '')
        sent.push({ host: hostTag, anchor, body })
        const thread: CommentThread = {
          id: 'thr_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
          anchor,
          comments: [
            { n: 0, author: { person: 'owner', session: null }, createdAt: 1, sentAt: null, body },
          ],
          resolvedAt: null,
          sentAt: null,
          sentTo: null,
        }
        return Promise.resolve(thread)
      }
      return new Promise(() => {})
    }
    Object.defineProperty(window.kettu, 'agents', {
      value: new Proxy(originalAgents, {
        get(target, key) {
          if (key === 'request') {
            return (method: string, params?: Record<string, unknown>) =>
              answer('local', method, params)
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })
    Object.defineProperty(window.kettu, 'hosts', {
      value: new Proxy(originalHosts, {
        get(target, key) {
          if (key === 'request') {
            return (hostId: string, method: string, params?: Record<string, unknown>) =>
              answer(hostId, method, params)
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })
    return () => {
      Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
      Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
    }
  }

  function makeRemoteEntry(options: { version: string; name?: string; online?: boolean }) {
    const name = options.name ?? 'Studio'
    return {
      id: OLD_HOST_ID,
      publicKey: 'key-old',
      name,
      platform: 'linux' as const,
      version: options.version,
      addresses: [],
      deviceName: name,
      addedAt: 1,
      lastOnlineAt: 1,
      removed: false,
      connection:
        options.online === false
          ? ({ state: 'connecting' } as const)
          : ({ state: 'online', peer: true } as const),
    }
  }

  function setRemoteHost(options: { version: string; name?: string; online?: boolean }) {
    const hostStatus = useHostsStore.getState().status ?? {
      hosts: [],
      self: { deviceId: 'self', name: 'Mac', platform: 'darwin' as const, version: '0.2.18' },
    }
    useHostsStore.setState({
      status: {
        ...hostStatus,
        hosts: [
          ...(hostStatus.hosts ?? []).filter((h) => h.id !== OLD_HOST_ID),
          makeRemoteEntry(options),
        ],
      } as never,
    })
  }

  function seedTarget(
    artId: string,
    target:
      | { kind: 'local' }
      | { kind: 'remote'; version: string; name?: string; online?: boolean },
  ) {
    seedStores()
    useConnectionStore.setState({ agentHost: 'connected' })
    if (target.kind === 'local') {
      learnArtifactHost(artId, null)
      return
    }
    learnArtifactHost(artId, OLD_HOST_ID)
    setRemoteHost(target)
  }

  async function submitComment(body: string) {
    const dialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
    const input = dialog.querySelector('textarea')!
    fireEvent.change(input, { target: { value: body } })
    const keepBtn = [...dialog.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes(i18n.t('artifacts:comments.keep')),
    )!
    fireEvent.click(keepBtn)
    await settle()
    return dialog
  }

  afterEach(() => {
    forgetHostSessions(OLD_HOST_ID)
  })

  for (const scenario of [
    { label: '0.2.17 host', target: { kind: 'remote' as const, version: '0.2.17' }, old: true },
    { label: 'unknown-version host', target: { kind: 'remote' as const, version: '' }, old: false },
    { label: 'dev 0.0.0 host', target: { kind: 'remote' as const, version: '0.0.0' }, old: false },
    { label: '0.2.18 host', target: { kind: 'remote' as const, version: '0.2.18' }, old: false },
    { label: 'local desktop', target: { kind: 'local' as const }, old: false },
  ]) {
    it(`handles canvas area drag on ${scenario.label}`, async () => {
      const sent: Array<{ host: string; anchor: CommentAnchor; body: string }> = []
      const restore = installCommentRpc(sent)
      try {
        const artId = `art_area_${scenario.label.replace(/\W+/g, '_')}`
        seedTarget(artId, scenario.target)
        const areaDraft: CommentAnchor = {
          version: 1,
          path: 'frame-1.html',
          page: { number: 1, name: 'Landing' },
          offset: null,
          tag: null,
          text: '',
          missing: false,
          area: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
        }
        const { container } = render(
          <TooltipProvider>
            <CommentToolsHarness
              id={artId}
              shown={CANVAS_SHOWN}
              editing={EDITING}
              editor={null}
              areaDraft={areaDraft}
            />
          </TooltipProvider>,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Trigger canvas area' }))
        await settle()
        expect(container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe(
          scenario.old ? 'false' : 'true',
        )
        const dialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
        const label = dialog.querySelector('.k-vt-draft__on')?.textContent ?? ''
        const note = i18n.t('artifacts:comments.olderHostSpot', { host: 'Studio' })
        if (scenario.old) {
          expect(label).toBe('Landing')
          expect(label).not.toContain(i18n.t('artifacts:anchor.area'))
          expect(dialog.textContent).toContain(note)
        } else {
          expect(label).toContain(i18n.t('artifacts:anchor.area'))
          expect(dialog.textContent).not.toContain(note)
        }
        await submitComment('Tighten spacing')
        expect(sent).toHaveLength(1)
        if (scenario.old) {
          expect(sent[0]!.anchor.area).toBeUndefined()
          expect(sent[0]!.anchor.point).toBeUndefined()
        } else {
          expect(sent[0]!.anchor.area).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
        }
      } finally {
        restore()
      }
    })

    it(`handles canvas blank-spot point click on ${scenario.label}`, async () => {
      const sent: Array<{ host: string; anchor: CommentAnchor; body: string }> = []
      const restore = installCommentRpc(sent)
      try {
        const artId = `art_point_${scenario.label.replace(/\W+/g, '_')}`
        seedTarget(artId, scenario.target)
        const editing: EditorState = {
          ...EDITING,
          mode: 'comment',
          picked: {
            page: 0,
            selection: {
              path: 'frame-1.html',
              src: null,
              tag: 'body',
              text: '',
              textOnly: false,
              style: {
                color: null,
                background: null,
                fontSize: null,
                fontWeight: null,
                textAlign: null,
                padding: null,
                radius: null,
              },
              point: { x: 0.42, y: 0.65 },
            },
            point: { x: 120, y: 140 },
            box: null,
          },
        }
        const { container } = render(
          <TooltipProvider>
            <CommentToolsHarness
              id={artId}
              shown={CANVAS_SHOWN}
              editing={editing}
              editor={makeStubEditor(editing)}
            />
          </TooltipProvider>,
        )
        await settle()
        expect(container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe(
          scenario.old ? 'false' : 'true',
        )
        const dialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
        const label = dialog.querySelector('.k-vt-draft__on')?.textContent ?? ''
        const note = i18n.t('artifacts:comments.olderHostSpot', { host: 'Studio' })
        expect(label).toBe('Landing')
        if (scenario.old) {
          expect(dialog.textContent).toContain(note)
        } else {
          expect(dialog.textContent).not.toContain(note)
        }
        await submitComment('Add headline here')
        expect(sent).toHaveLength(1)
        if (scenario.old) {
          expect(sent[0]!.anchor.point).toBeUndefined()
          expect(sent[0]!.anchor.area).toBeUndefined()
        } else {
          expect(sent[0]!.anchor.point).toEqual({ x: 0.42, y: 0.65 })
        }
      } finally {
        restore()
      }
    })

    it(`handles slide area drag on ${scenario.label}`, async () => {
      const sent: Array<{ host: string; anchor: CommentAnchor; body: string }> = []
      const restore = installCommentRpc(sent)
      try {
        const artId = `art_slide_${scenario.label.replace(/\W+/g, '_')}`
        seedTarget(artId, scenario.target)
        const slideAreaDraft: CommentAnchor = {
          version: 1,
          path: 'index.html',
          page: { number: 2, name: 'Pricing' },
          offset: null,
          tag: null,
          text: '',
          missing: false,
          area: { x: 0.25, y: 0.3, w: 0.4, h: 0.25 },
        }
        render(
          <TooltipProvider>
            <CommentToolsHarness
              id={artId}
              shown={SHOWN}
              editing={EDITING}
              editor={null}
              slideAreaDraft={slideAreaDraft}
            />
          </TooltipProvider>,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Trigger slide area' }))
        await settle()
        const dialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
        const label = dialog.querySelector('.k-vt-draft__on')?.textContent ?? ''
        const note = i18n.t('artifacts:comments.olderHostSpot', { host: 'Studio' })
        if (scenario.old) {
          expect(label).toBe('Pricing')
          expect(label).not.toContain(i18n.t('artifacts:anchor.area'))
          expect(dialog.textContent).toContain(note)
        } else {
          expect(label).toContain(i18n.t('artifacts:anchor.area'))
          expect(dialog.textContent).not.toContain(note)
        }
        await submitComment('Simplify chart')
        expect(sent).toHaveLength(1)
        if (scenario.old) {
          expect(sent[0]!.anchor.area).toBeUndefined()
          expect(sent[0]!.anchor.point).toBeUndefined()
        } else {
          expect(sent[0]!.anchor.area).toEqual({ x: 0.25, y: 0.3, w: 0.4, h: 0.25 })
        }
      } finally {
        restore()
      }
    })
  }

  it('drops document quote silently on 0.2.17 without whole-page warning and keeps whole-page label on single web page', async () => {
    const sent: Array<{ host: string; anchor: CommentAnchor; body: string }> = []
    const restore = installCommentRpc(sent)
    try {
      const artId = 'art_quote_0217'
      seedTarget(artId, { kind: 'remote', version: '0.2.17' })
      const docQuoteDraft: CommentAnchor = {
        version: 1,
        path: 'doc.md',
        page: null,
        offset: 42,
        tag: 'p',
        text: 'Full paragraph opening words',
        quote: 'quoted phrase',
        missing: false,
      }
      const webAreaDraft: CommentAnchor = {
        version: 1,
        path: 'index.html',
        page: null,
        offset: null,
        tag: null,
        text: '',
        missing: false,
        area: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
      }
      render(
        <TooltipProvider>
          <CommentToolsHarness
            id={artId}
            shown={SHOWN}
            editing={EDITING}
            editor={null}
            areaDraft={webAreaDraft}
            docQuoteDraft={docQuoteDraft}
          />
        </TooltipProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Trigger doc quote' }))
      await settle()
      const quoteDialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
      expect(quoteDialog.querySelector('.k-vt-draft__on')?.textContent).toBe(
        'Full paragraph opening words',
      )
      expect(quoteDialog.textContent).not.toContain(
        i18n.t('artifacts:comments.olderHostSpot', { host: 'Studio' }),
      )
      await submitComment('Clarify paragraph')
      expect(sent).toHaveLength(1)
      expect(sent[0]!.anchor.quote).toBeUndefined()
      expect(sent[0]!.anchor.offset).toBe(42)

      // Single web page area drag falls back to "The page" with the localized older-host note.
      await applyLanguage('zh-CN')
      fireEvent.click(screen.getByRole('button', { name: 'Trigger canvas area' }))
      await settle()
      const webDialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
      expect(webDialog.querySelector('.k-vt-draft__on')?.textContent).toBe(
        i18n.t('artifacts:anchor.page'),
      )
      expect(webDialog.textContent).toContain(
        'Studio 的版本较旧，批注会落在整页上。更新那台电脑后才能记住位置。',
      )

      // Unnamed older host uses the generic wording without a host name.
      act(() => setRemoteHost({ version: '0.2.17', name: '' }))
      await applyLanguage('en')
      await settle()
      expect(webDialog.textContent).toContain(i18n.t('artifacts:comments.olderHostSpotGeneric'))
    } finally {
      restore()
    }
  })

  it('keeps spot anchors at startup when status is null and kept has 0.2.18, and degrades when kept has 0.2.17', async () => {
    const sent: Array<{ host: string; anchor: CommentAnchor; body: string }> = []
    const restore = installCommentRpc(sent)
    try {
      const artId = 'art_startup_kept'
      seedStores()
      learnArtifactHost(artId, OLD_HOST_ID)
      useHostsStore.setState({
        status: null,
        kept: [
          {
            id: OLD_HOST_ID,
            name: 'Studio',
            platform: 'linux',
            version: '0.2.18',
            connection: { state: 'connecting' },
            lastOnlineAt: 1,
          },
        ],
      })
      const areaDraft: CommentAnchor = {
        version: 1,
        path: 'frame-1.html',
        page: { number: 1, name: 'Landing' },
        offset: null,
        tag: null,
        text: '',
        missing: false,
        area: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
      }
      const { container } = render(
        <TooltipProvider>
          <CommentToolsHarness
            id={artId}
            shown={CANVAS_SHOWN}
            editing={EDITING}
            editor={null}
            areaDraft={areaDraft}
          />
        </TooltipProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Trigger canvas area' }))
      await settle()
      const dialog = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
      const note = i18n.t('artifacts:comments.olderHostSpot', { host: 'Studio' })
      expect(container.firstElementChild?.getAttribute('data-supports-extras')).toBe('true')
      expect(container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe('true')
      expect(dialog.querySelector('.k-vt-draft__on')?.textContent).toContain(
        i18n.t('artifacts:anchor.area'),
      )
      expect(dialog.textContent).not.toContain(note)

      // Known older host in `kept` while `status` is still null degrades on the first frame.
      act(() => {
        useHostsStore.setState({
          status: null,
          kept: [
            {
              id: OLD_HOST_ID,
              name: 'Studio',
              platform: 'linux',
              version: '0.2.17',
              connection: { state: 'connecting' },
              lastOnlineAt: 1,
            },
          ],
        })
      })
      await settle()
      expect(container.firstElementChild?.getAttribute('data-supports-extras')).toBe('false')
      expect(container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe('false')
      expect(dialog.querySelector('.k-vt-draft__on')?.textContent).toBe('Landing')
      expect(dialog.textContent).toContain(note)
    } finally {
      restore()
    }
  })

  it('reacts to host version changes mid-draft and while offline saves wait for reconnect', async () => {
    const sent: Array<{ host: string; anchor: CommentAnchor; body: string }> = []
    const restore = installCommentRpc(sent)
    const note = i18n.t('artifacts:comments.olderHostSpot', { host: 'Studio' })
    const areaDraft: CommentAnchor = {
      version: 1,
      path: 'frame-1.html',
      page: { number: 1, name: 'Landing' },
      offset: null,
      tag: null,
      text: '',
      missing: false,
      area: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    }
    const slideAreaDraft: CommentAnchor = {
      version: 1,
      path: 'index.html',
      page: { number: 2, name: 'Pricing' },
      offset: null,
      tag: null,
      text: '',
      missing: false,
      area: { x: 0.25, y: 0.3, w: 0.4, h: 0.25 },
    }
    try {
      // 1. Mid-draft upgrade/reconnect: starts 0.2.17 offline, reconnects as 0.2.18 before submit.
      const artArea = 'art_mid_draft_upgrade'
      seedTarget(artArea, { kind: 'remote', version: '0.2.17', online: false })
      const view1 = render(
        <TooltipProvider>
          <CommentToolsHarness
            id={artArea}
            shown={CANVAS_SHOWN}
            editing={EDITING}
            editor={null}
            areaDraft={areaDraft}
          />
        </TooltipProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Trigger canvas area' }))
      await settle()
      const dialog1 = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
      expect(view1.container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe('false')
      expect(dialog1.querySelector('.k-vt-draft__on')?.textContent).toBe('Landing')
      expect(dialog1.textContent).toContain(note)

      act(() => setRemoteHost({ version: '0.2.18', online: true }))
      await settle()
      expect(view1.container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe('true')
      expect(dialog1.querySelector('.k-vt-draft__on')?.textContent).toContain(
        i18n.t('artifacts:anchor.area'),
      )
      expect(dialog1.textContent).not.toContain(note)
      await submitComment('Keep area after reconnect')
      expect(sent).toHaveLength(1)
      expect(sent[0]!.anchor.area).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
      view1.unmount()

      // 2. Offline queued save on 0.2.17 for point (draftPick) and slide area (docDraft):
      //    when the host comes back as 0.2.18, saveComment sends the raw point / area.
      const artPoint = 'art_offline_point_reconnect'
      seedTarget(artPoint, { kind: 'remote', version: '0.2.17', online: false })
      const pointEditing: EditorState = {
        ...EDITING,
        mode: 'comment',
        picked: {
          page: 0,
          selection: {
            path: 'frame-1.html',
            src: null,
            tag: 'body',
            text: '',
            textOnly: false,
            style: {
              color: null,
              background: null,
              fontSize: null,
              fontWeight: null,
              textAlign: null,
              padding: null,
              radius: null,
            },
            point: { x: 0.42, y: 0.65 },
          },
          point: { x: 120, y: 140 },
          box: null,
        },
      }
      const view2 = render(
        <TooltipProvider>
          <CommentToolsHarness
            id={artPoint}
            shown={CANVAS_SHOWN}
            editing={pointEditing}
            editor={makeStubEditor(pointEditing)}
          />
        </TooltipProvider>,
      )
      await settle()
      expect(
        screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') }).textContent,
      ).toContain(note)
      await submitComment('Keep point once online')
      expect(sent).toHaveLength(1)
      act(() => setRemoteHost({ version: '0.2.18', online: true }))
      await settle()
      expect(sent).toHaveLength(2)
      expect(sent[1]!.anchor.point).toEqual({ x: 0.42, y: 0.65 })
      view2.unmount()

      const artSlide = 'art_offline_slide_reconnect'
      seedTarget(artSlide, { kind: 'remote', version: '0.2.17', online: false })
      const view3 = render(
        <TooltipProvider>
          <CommentToolsHarness
            id={artSlide}
            shown={SHOWN}
            editing={EDITING}
            editor={null}
            slideAreaDraft={slideAreaDraft}
          />
        </TooltipProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Trigger slide area' }))
      await settle()
      await submitComment('Keep slide area once online')
      expect(sent).toHaveLength(2)
      act(() => setRemoteHost({ version: '0.2.18', online: true }))
      await settle()
      expect(sent).toHaveLength(3)
      expect(sent[2]!.anchor.area).toEqual({ x: 0.25, y: 0.3, w: 0.4, h: 0.25 })
      view3.unmount()

      // 3. Reverse direction: starts unknown (status null, empty kept), connects as 0.2.17 mid-draft.
      const artDowngrade = 'art_mid_draft_older'
      seedStores()
      learnArtifactHost(artDowngrade, OLD_HOST_ID)
      useHostsStore.setState({ status: null, kept: [] })
      const view4 = render(
        <TooltipProvider>
          <CommentToolsHarness
            id={artDowngrade}
            shown={CANVAS_SHOWN}
            editing={EDITING}
            editor={null}
            areaDraft={areaDraft}
          />
        </TooltipProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Trigger canvas area' }))
      await settle()
      const dialog4 = screen.getByRole('dialog', { name: i18n.t('artifacts:comments.new') })
      expect(view4.container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe('true')
      expect(dialog4.querySelector('.k-vt-draft__on')?.textContent).toContain(
        i18n.t('artifacts:anchor.area'),
      )
      expect(dialog4.textContent).not.toContain(note)

      act(() => setRemoteHost({ version: '0.2.17', online: true }))
      await settle()
      expect(view4.container.firstElementChild?.getAttribute('data-draft-has-spot')).toBe('false')
      expect(dialog4.querySelector('.k-vt-draft__on')?.textContent).toBe('Landing')
      expect(dialog4.textContent).toContain(note)
      await submitComment('Strip area once 0.2.17 is known')
      expect(sent).toHaveLength(4)
      expect(sent[3]!.anchor.area).toBeUndefined()
      expect(sent[3]!.anchor.point).toBeUndefined()
      view4.unmount()
    } finally {
      restore()
    }
  })
})
