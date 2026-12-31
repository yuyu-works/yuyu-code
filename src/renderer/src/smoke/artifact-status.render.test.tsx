import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DIAGRAM_FILE } from '@shared/diagram/format'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ArtifactsPage from '@renderer/features/artifacts/artifacts-page'
import {
  artifactsHostClosed,
  artifactsHostOpened,
  refreshHostArtifacts,
  setArtifactsFilter,
  useArtifactsStore,
} from '@renderer/stores/artifacts'
import { useViewStore } from '@renderer/stores/view'
import ArtifactViewer from '@renderer/features/artifacts/artifact-viewer'
import { ViewerBar, type BarProps } from '@renderer/features/artifacts/viewer-bar'
import { NO_SHELL, ShellContext } from '@renderer/features/artifacts/viewer-shell-context'
import { PortRequestError } from '@shared/port-rpc'
import { errorMessage, forgetHostSessions, learnArtifactHost } from '@renderer/lib/host'
import { tooOldForTask } from '@renderer/lib/older-host'
import { hostSupportsSince } from '@renderer/lib/older-host-state'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { useConnectionStore } from '@renderer/stores/connection'
import { useHostsStore } from '@renderer/stores/hosts'
import { seedStores, settle } from './fixtures'

const id = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D6'
const bar: BarProps = {
  where: 'panel',
  kind: 'document',
  title: 'Report',
  switcher: null,
  onBack: null,
  place: null,
  version: { number: 3, at: null, of: null, unseen: null },
  historyOpen: false,
  onVersion() {},
  mode: 'edit',
  onMode() {},
  comments: { count: 0, waiting: false },
  onComments: null,
  commentsOpen: false,
  modesOff: null,
  editOff: null,
  problems: 0,
  presence: null,
  onChat: null,
  onPresent: null,
  onOpenMain: null,
  share: null,
  exporting: null,
  menu: null,
  slot: { hostId: null, facts: null, subject: () => ({ kind: 'artifact', id }) },
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('retries only the selected host without losing an empty search', async () => {
  const original = window.kettu.hosts
  let failed = false
  const request = vi.fn(async (hostId: string, method: string, params?: { deleted?: boolean }) => {
    if (hostId !== 'studio' || method !== 'artifacts.list') return []
    if (failed) throw new Error('Studio unavailable')
    return params?.deleted
      ? []
      : [
          {
            id,
            title: 'Report',
            project: '/p',
            sessionId: 'running',
            version: 1,
            pages: 1,
            files: 1,
            size: 10,
            createdAt: 1,
            updatedAt: 1,
            deletedAt: null,
            seen: 1,
            editing: [],
          },
        ]
  })
  Object.defineProperty(window.kettu, 'hosts', {
    value: new Proxy(original, {
      get: (target, key) => (key === 'request' ? request : Reflect.get(target, key)),
    }),
    configurable: true,
  })
  useViewStore.setState({ hostFilter: 'studio' })
  artifactsHostOpened('studio')
  try {
    const page = render(
      <TooltipProvider delay={0}>
        <ArtifactsPage deleted={false} />
      </TooltipProvider>,
    )
    await waitFor(() => expect(useArtifactsStore.getState().hostsRead).toContain('studio'))
    act(() => setArtifactsFilter('missing phrase'))
    failed = true
    act(() => refreshHostArtifacts('studio'))
    await page.findByText(/Studio unavailable/)
    request.mockClear()
    failed = false
    fireEvent.click(page.getByRole('button', { name: i18n.t('common:actions.retry') }))
    await waitFor(() => expect(page.queryByText(/Studio unavailable/)).toBeNull())
    expect(request.mock.calls.map(([host]) => host)).toEqual(['studio', 'studio', 'studio'])
    expect(useArtifactsStore.getState().filter).toBe('missing phrase')
  } finally {
    cleanup()
    artifactsHostClosed('studio')
    setArtifactsFilter('')
    useViewStore.setState({ hostFilter: null })
    Object.defineProperty(window.kettu, 'hosts', { value: original, configurable: true })
  }
})

it.each(['wide', 'narrow'] as const)(
  'marks saving only when the %s bar omits its words',
  (tier) => {
    const width = tier === 'wide' ? 1200 : 520
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
    const barSave = { save: { state: 'pending' as const }, onRetry() {} }
    const { container } = render(
      <TooltipProvider>
        <ShellContext.Provider value={{ ...NO_SHELL, tier, width, barSave }}>
          <ViewerBar {...bar} />
        </ShellContext.Provider>
      </TooltipProvider>,
    )
    const chip = container.querySelector('.avs-ver[data-save="pending"]')
    expect(chip?.getAttribute('aria-label')).toContain('Saving')
    expect(chip?.textContent).toContain(tier === 'wide' ? 'Saving' : 'v3')
    expect(Boolean(chip?.querySelector('.avs-ver__dot'))).toBe(tier === 'narrow')
  },
)

it('keeps the offline and reconnecting words together without a leading pulse', () => {
  const { container } = render(
    <TooltipProvider>
      <ArtifactViewer
        where="panel"
        panel="running"
        id={id}
        projectPath={null}
        maximized={false}
        proxy={{ viaHostId: 'build', hostId: 'studio' }}
      />
    </TooltipProvider>,
  )
  const notice = container.querySelector('.avs-pill__in')
  expect(notice?.textContent).toContain('Build box is offline')
  expect(notice?.textContent).toContain('Reconnecting')
  expect(notice?.querySelector('.k-vs-pulse')).toBeNull()
})

const DIAGRAM_PAYLOAD = JSON.stringify({
  title: 'Flow',
  pages: [
    {
      id: 'p1',
      name: 'Main',
      nodes: [{ id: 'n1', shape: 'step', text: 'Start' }],
      edges: [],
    },
  ],
})

it('disables diagram editing on an older computer (0.2.17) and keeps it enabled on local and 0.2.18', async () => {
  const originalAgents = window.kettu.agents
  const originalHosts = window.kettu.hosts
  const originalArtifacts = window.kettu.artifacts
  const writes: string[] = []
  const encoder = new TextEncoder()

  const answer = (method: string) => {
    if (method === 'artifacts.read') {
      return Promise.resolve({
        version: 1,
        title: 'Flow',
        html: '',
        type: { name: 'diagram' },
        files: [{ path: DIAGRAM_FILE, bytes: DIAGRAM_PAYLOAD.length }],
      })
    }
    if (method === 'artifacts.file') {
      return Promise.resolve({
        bytes: encoder.encode(DIAGRAM_PAYLOAD).buffer,
        mime: 'application/json',
      })
    }
    if (method === 'artifacts.comments' || method === 'artifacts.versions') {
      return Promise.resolve([])
    }
    if (method === 'artifacts.writeDiagram') {
      writes.push(method)
      return Promise.resolve({ version: 2, merged: false, text: DIAGRAM_PAYLOAD })
    }
    return new Promise(() => {})
  }

  const openArtifactMock = vi.fn(async () => ({ url: 'http://127.0.0.1:4321' }))
  const closeArtifactMock = vi.fn(async () => {})
  Object.defineProperty(window.kettu, 'agents', {
    value: new Proxy(originalAgents, {
      get(target, key) {
        if (key === 'request') return (method: string) => answer(method)
        return Reflect.get(target, key)
      },
    }),
    configurable: true,
  })
  Object.defineProperty(window.kettu, 'hosts', {
    value: new Proxy(originalHosts, {
      get(target, key) {
        if (key === 'request') return (_hostId: string, method: string) => answer(method)
        return Reflect.get(target, key)
      },
    }),
    configurable: true,
  })
  Object.defineProperty(window.kettu, 'artifacts', {
    value: new Proxy(originalArtifacts, {
      get(target, key) {
        if (key === 'open') return openArtifactMock
        if (key === 'close') return closeArtifactMock
        if (key === 'onStopped') return () => () => {}
        return Reflect.get(target, key)
      },
    }),
    configurable: true,
  })

  expect(
    errorMessage(
      tooOldForTask(
        new PortRequestError({ code: 'unknown_method', message: 'Unknown method "tasks.list"' }),
      ),
    ),
  ).toBe(i18n.t('tasks:hostTooOld'))

  useConnectionStore.setState({ agentHost: 'connected' })

  const setStudioVersion = (version: string) => {
    const status = useHostsStore.getState().status!
    useHostsStore.setState({
      status: {
        ...status,
        hosts: (status.hosts ?? []).map((h) =>
          h.id === 'studio' ? { ...h, version, connection: { state: 'online', peer: true } } : h,
        ),
      },
    })
  }

  const oldDiagramId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E1'
  const newDiagramId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E2'
  const localDiagramId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E3'

  try {
    // 1. Older remote host (0.2.17): Edit is disabled with an explanation; View & Comment stay on.
    setStudioVersion('0.2.17')
    learnArtifactHost(oldDiagramId, 'studio')
    const older = render(
      <TooltipProvider delay={0}>
        <ArtifactViewer
          where="panel"
          panel="running"
          id={oldDiagramId}
          projectPath={null}
          maximized={false}
        />
      </TooltipProvider>,
    )
    await waitFor(() => {
      expect(older.container.querySelector('[data-mode="edit"]')).not.toBeNull()
    })
    await settle()
    const oldEditBtn = older.container
      .querySelector('[data-mode="edit"]')!
      .closest('button, [role="radio"]') as HTMLElement
    const oldCommentBtn = older.container
      .querySelector('[data-mode="comment"]')!
      .closest('button, [role="radio"]') as HTMLElement
    const oldViewBtn = older.container
      .querySelector('[data-mode="view"]')!
      .closest('button, [role="radio"]') as HTMLElement

    expect(oldEditBtn.getAttribute('aria-disabled')).toBe('true')
    expect(oldCommentBtn.getAttribute('aria-disabled')).toBeNull()
    expect(oldViewBtn.getAttribute('aria-disabled')).toBeNull()

    fireEvent.focus(oldEditBtn)
    await settle()
    expect(document.body.textContent).toContain(
      i18n.t('common:errors.hostTooOld', { host: 'Studio' }),
    )
    fireEvent.click(oldEditBtn)
    await settle()
    expect(oldViewBtn.getAttribute('data-active')).toBe('true')
    expect(oldEditBtn.getAttribute('data-active')).toBeNull()
    expect(writes).toEqual([])
    older.unmount()

    // 2. Local desktop: Edit is enabled and switches into Edit mode.
    const local = render(
      <TooltipProvider delay={0}>
        <ArtifactViewer
          where="panel"
          panel="running"
          id={localDiagramId}
          projectPath={null}
          maximized={false}
        />
      </TooltipProvider>,
    )
    await waitFor(() => {
      expect(local.container.querySelector('[data-mode="edit"]')).not.toBeNull()
    })
    await settle()
    const localEditBtn = local.container
      .querySelector('[data-mode="edit"]')!
      .closest('button, [role="radio"]') as HTMLElement
    expect(localEditBtn.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(localEditBtn)
    await settle()
    expect(localEditBtn.getAttribute('data-active')).toBe('true')
    local.unmount()

    // 3. Newer remote host (0.2.18): Edit is enabled and switches into Edit mode.
    setStudioVersion('0.2.18')
    learnArtifactHost(newDiagramId, 'studio')
    const newer = render(
      <TooltipProvider delay={0}>
        <ArtifactViewer
          where="panel"
          panel="running"
          id={newDiagramId}
          projectPath={null}
          maximized={false}
        />
      </TooltipProvider>,
    )
    await waitFor(() => {
      expect(newer.container.querySelector('[data-mode="edit"]')).not.toBeNull()
    })
    await settle()
    const newEditBtn = newer.container
      .querySelector('[data-mode="edit"]')!
      .closest('button, [role="radio"]') as HTMLElement
    expect(newEditBtn.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(newEditBtn)
    await settle()
    expect(newEditBtn.getAttribute('data-active')).toBe('true')
    newer.unmount()

    // 4. Cold start (status: null) with kept 0.2.17 disables Edit on the first frame.
    const keptOldId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E4'
    learnArtifactHost(keptOldId, 'studio')
    useHostsStore.setState({
      status: null,
      kept: [
        {
          id: 'studio',
          name: 'Studio',
          platform: 'linux',
          version: '0.2.17',
          connection: { state: 'online', peer: true },
          lastOnlineAt: 1,
        },
      ],
    })
    expect(hostSupportsSince('studio')).toBe(false)
    useHostsStore.setState({ status: null, kept: [] })
    expect(hostSupportsSince('studio')).toBe(true)

    // 5. Missing version and dev 0.0.0 count as supported (Edit remains enabled).
    for (const version of [undefined, '0.0.0'] as const) {
      const hostStatus = useHostsStore.getState().status
      const baseHosts = hostStatus?.hosts ?? [
        {
          id: 'studio',
          publicKey: 'key-studio',
          name: 'Studio',
          platform: 'linux' as const,
          version: '',
          addresses: [],
          deviceName: 'Studio',
          addedAt: 1,
          lastOnlineAt: 1,
          removed: false,
          connection: { state: 'online' as const, peer: true },
        },
      ]
      useHostsStore.setState({
        status: {
          self: { name: 'This Mac', platform: 'darwin', version: '0.2.18', model: 'Mac' },
          hosts: baseHosts.map((h) =>
            h.id === 'studio'
              ? { ...h, version: version ?? '', connection: { state: 'online', peer: true } }
              : h,
          ),
          plainTextKey: false,
          keyFailed: false,
        },
        kept: [],
      })
      const flexId =
        version === undefined ? 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E5' : 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E6'
      learnArtifactHost(flexId, 'studio')
      const flex = render(
        <TooltipProvider delay={0}>
          <ArtifactViewer
            where="panel"
            panel="running"
            id={flexId}
            projectPath={null}
            maximized={false}
          />
        </TooltipProvider>,
      )
      await waitFor(() => {
        expect(flex.container.querySelector('[data-mode="edit"]')).not.toBeNull()
      })
      await settle()
      const flexEditBtn = flex.container
        .querySelector('[data-mode="edit"]')!
        .closest('button, [role="radio"]') as HTMLElement
      expect(flexEditBtn.getAttribute('aria-disabled')).toBeNull()
      flex.unmount()
    }
  } finally {
    forgetHostSessions('studio')
    Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
    Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
    Object.defineProperty(window.kettu, 'artifacts', {
      value: originalArtifacts,
      configurable: true,
    })
  }
})
