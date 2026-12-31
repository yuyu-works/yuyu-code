import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactSummary } from '@shared/artifacts'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isLinux: false,
  isMod: () => false,
  isWeb: false,
  multiHost: true,
  platform: 'darwin',
  hasCaptionButtons: false,
  TITLE_ROW: 44,
  formatShortcut: (shortcut: string) => shortcut,
}))

const flags = vi.hoisted(() => ({ sharing: true }))
const hostAtMock = vi.hoisted(() => vi.fn())
vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  get CLOUD_SHARING() {
    return flags.sharing
  },
}))
vi.mock(import('@renderer/lib/host'), async (original) => {
  const actual = await original()
  return {
    ...actual,
    hostAt: (...args: Parameters<typeof actual.hostAt>) =>
      hostAtMock(...args) as ReturnType<typeof actual.hostAt>,
  }
})

import { createSharing } from './sharing'
import { canShow } from '@renderer/app/history'
import {
  attachArtifactToDraft,
  draftArtifactAttachments,
  setDraftArtifactAttachments,
} from '@renderer/features/session/composer/artifact-attachments'
import {
  clearArtifactViewerState,
  hasSavedArtifactScroll,
  saveArtifactScroll,
  savedArtifactScroll,
  setViewerState,
  useArtifactViewerStore,
} from './artifact-viewer'
import {
  artifactListShown,
  artifactsAccountChanged,
  artifactsErrorForWindow,
  artifactsHostClosed,
  artifactsHostOpened,
  artifactStanding,
  refreshLocalArtifacts,
  retryArtifacts,
  useArtifactsStore,
} from './artifacts'
import { closeDoc, closeHiddenArtifacts, openArtifact, openArtifactTab, useViewStore } from './view'

const ART_A = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D1'
const ART_LOCAL = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D2'
const ART_ERASED = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'

const summary = (id: string, title: string): ArtifactSummary => ({
  id,
  title,
  project: '/p',
  scratch: false,
  sessionId: 's1',
  version: 1,
  pages: 1,
  canvas: false,
  files: 1,
  size: 100,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  seen: 1,
  type: null,
  editing: [],
})

describe('renderer artifact account isolation state', () => {
  beforeEach(() => {
    useArtifactsStore.setState({
      list: [summary(ART_A, 'A Secret'), summary(ART_LOCAL, 'Local Doc')],
      deleted: [],
      hidden: new Set(),
      hostsRead: [],
      dialog: null,
      paneSelection: null,
    })
    useViewStore.setState({
      main: { kind: 'artifacts' },
      sidePane: {},
      sideLast: {},
      sideTabs: {},
      sideOrder: {},
      sideDocs: {},
      sideDoc: {},
      sideArtifactPage: {},
    })
    clearArtifactViewerState()
    setDraftArtifactAttachments('s1', [])
  })

  it('distinguishes hidden (other-account) artifacts from erased ones and updates view/history/drafts on switch', () => {
    // Under A: open A's viewer, side tab, viewer state, and attach both A and Local to a draft.
    openArtifact(ART_A)
    openArtifactTab('s1', ART_A)
    openArtifactTab('s1', ART_LOCAL)
    setViewerState(ART_A, { mode: 'edit' })
    setViewerState(ART_LOCAL, { mode: 'comment' })
    saveArtifactScroll(
      { panel: 's1', artifactId: ART_A, version: 1, page: 'document.md' },
      { x: 0, y: 1200 },
    )
    saveArtifactScroll(
      { panel: 's1', artifactId: ART_LOCAL, version: 1, page: 'index.html' },
      { x: 0, y: 640 },
    )
    saveArtifactScroll(
      { panel: 's2', artifactId: ART_LOCAL, version: 1, page: 'index.html' },
      { x: 0, y: 210 },
    )
    attachArtifactToDraft('s1', { id: ART_A, title: 'A Secret', kind: 'web' })
    attachArtifactToDraft('s1', { id: ART_LOCAL, title: 'Local Doc', kind: 'web' })

    expect(useViewStore.getState().main).toMatchObject({ kind: 'artifact', id: ART_A })
    expect(useViewStore.getState().sideDocs['s1']?.map((t) => t.id)).toEqual([ART_A, ART_LOCAL])
    expect(draftArtifactAttachments('s1').map((a) => a.id)).toEqual([ART_A, ART_LOCAL])

    // Switch to B: ART_A moves into `hidden`, ART_LOCAL stays live, ART_ERASED is neither.
    const hidden = new Set([ART_A])
    useArtifactsStore.setState({
      list: [summary(ART_LOCAL, 'Local Doc')],
      deleted: [],
      hidden,
    })
    closeHiddenArtifacts(hidden)
    clearArtifactViewerState(hidden)

    const state = useArtifactsStore.getState()
    expect(artifactStanding(state, ART_A)).toBe('hidden')
    expect(artifactStanding(state, ART_LOCAL)).toBe('live')
    expect(artifactStanding(state, ART_ERASED)).toBe('erased')

    // Viewer closed back to the artifacts list; A's side tab removed while local tab stays.
    expect(useViewStore.getState().main).toEqual({ kind: 'artifacts' })
    expect(useViewStore.getState().sideDocs['s1']?.map((t) => t.id)).toEqual([ART_LOCAL])
    expect(useArtifactViewerStore.getState().byId[ART_A]).toBeUndefined()
    expect(useArtifactViewerStore.getState().byId[ART_LOCAL]?.mode).toBe('comment')
    expect(
      hasSavedArtifactScroll({ panel: 's1', artifactId: ART_A, version: 1, page: 'document.md' }),
    ).toBe(false)
    expect(
      savedArtifactScroll({ panel: 's1', artifactId: ART_LOCAL, version: 1, page: 'index.html' }),
    ).toEqual({ x: 0, y: 640 })

    // Closing the local artifact tab in s1 clears s1's saved scroll without affecting s2.
    closeDoc('s1', `artifact:${ART_LOCAL}`)
    expect(
      savedArtifactScroll({ panel: 's1', artifactId: ART_LOCAL, version: 1, page: 'index.html' }),
    ).toBeNull()
    expect(
      savedArtifactScroll({ panel: 's2', artifactId: ART_LOCAL, version: 1, page: 'index.html' }),
    ).toEqual({ x: 0, y: 210 })

    // History cannot reopen the hidden artifact; draft hides A without erasing underlying draft data.
    expect(canShow({ kind: 'artifact', id: ART_A, back: { kind: 'artifacts' } })).toBe(false)
    expect(canShow({ kind: 'artifact', id: ART_LOCAL, back: { kind: 'artifacts' } })).toBe(true)
    expect(draftArtifactAttachments('s1').map((a) => a.id)).toEqual([ART_LOCAL])

    // Switch back to A: ART_A becomes live again and draft attachment returns intact.
    useArtifactsStore.setState({
      list: [summary(ART_A, 'A Secret'), summary(ART_LOCAL, 'Local Doc')],
      deleted: [],
      hidden: new Set(),
    })
    expect(artifactStanding(useArtifactsStore.getState(), ART_A)).toBe('live')
    expect(canShow({ kind: 'artifact', id: ART_A, back: { kind: 'artifacts' } })).toBe(true)
    expect(draftArtifactAttachments('s1').map((a) => a.id)).toEqual([ART_A, ART_LOCAL])
  })
})

it('does not send a Cloudflare publish that an older host would redirect to a hosted page', async () => {
  const api = vi.fn((): never => {
    throw new Error('unexpected request')
  })
  const sharing = createSharing(api)
  for (const enabled of [true, false]) {
    flags.sharing = enabled
    sharing.setStatus({
      kettu: { account: { email: 'demo@example.com' }, storage: null },
      cloudflare: null,
      auto: { enabled: true, notice: true, blocked: [] },
      published: [
        {
          id: ART_A,
          url: 'https://example.com/',
          version: 1,
          publishedAt: 1,
          target: 'kettu',
          otherAccount: false,
          accountEmail: null,
          access: 'public',
          code: null,
          codeLocked: false,
        },
      ],
    })
    const { status } = sharing.useSharingStore.getState()
    expect(status?.auto.notice).toBe(enabled)
    expect(status?.published).toHaveLength(enabled ? 1 : 0)
  }
  expect(await sharing.publish(ART_A, 2, 'cloudflare', 'public')).toMatchObject({
    failed: 'not_found',
  })
  expect(api).not.toHaveBeenCalled()
  flags.sharing = true
})

describe('remote host artifact list errors and targeted retry', () => {
  const REMOTE_HOST = 'd'.repeat(32)
  const ART_REMOTE = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D9'

  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }

  beforeEach(() => {
    hostAtMock.mockReset()
    artifactsHostClosed(REMOTE_HOST)
    useArtifactsStore.setState({
      list: null,
      deleted: null,
      hidden: new Set(),
      hostsRead: [],
      hostsFailed: [],
      hostErrors: {},
      error: null,
    })
  })

  it('publishes remote reads without declaring unread local artifacts erased', async () => {
    const live = summary(ART_REMOTE, 'Remote')
    const deleted = { ...summary(ART_ERASED, 'Bin'), deletedAt: 2 }
    hostAtMock.mockImplementation(
      async (hostId: string | null, method: string, params?: { deleted?: boolean }) => {
        if (hostId === null) throw new Error('Local read failed')
        if (method === 'artifacts.hidden') return [ART_A]
        return params?.deleted ? [deleted] : [live]
      },
    )
    try {
      useArtifactsStore.setState({ hidden: new Set([ART_ERASED]) })
      artifactsAccountChanged()
      artifactsHostOpened(REMOTE_HOST)
      retryArtifacts(REMOTE_HOST)
      await flushMicrotasks()
      const state = useArtifactsStore.getState()
      expect(state.hostsRead).toContain(REMOTE_HOST)
      expect(state.hidden.has(ART_A)).toBe(true)
      expect(artifactStanding(state, ART_ERASED)).toBe('hidden')
      expect(state.remoteLists.get(REMOTE_HOST)).toEqual({
        list: [live],
        deleted: [deleted],
        hidden: [ART_A],
      })
      expect(state.list).toBeNull()
      expect(state.deleted).toBeNull()
      expect(artifactStanding(state, ART_LOCAL)).toBe('live')
      expect(artifactsErrorForWindow(state, { kind: 'one', hostId: REMOTE_HOST })).toBeNull()
      expect(artifactsErrorForWindow(state, { kind: 'all' })).toBe('Local read failed')
      artifactsHostClosed(REMOTE_HOST)
      expect(useArtifactsStore.getState().awayLists[REMOTE_HOST]).toEqual([live])
      expect(useArtifactsStore.getState().hostsRead).not.toContain(REMOTE_HOST)
    } finally {
      artifactsHostClosed(REMOTE_HOST)
    }
  })

  it('records remote host error and retries that remote host instead of only local', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const localDoc = summary(ART_LOCAL, 'Local Doc')
    hostAtMock.mockImplementation(async (hostId: string | null, method: string) => {
      if (hostId === null) {
        if (method === 'artifacts.list') return [localDoc]
        if (method === 'artifacts.hidden') return []
      }
      if (hostId === REMOTE_HOST) {
        throw new Error('Remote artifacts timed out')
      }
      return []
    })

    try {
      artifactListShown(true)
      refreshLocalArtifacts()
      await flushMicrotasks()

      artifactsHostOpened(REMOTE_HOST)
      await flushMicrotasks()

      const state = useArtifactsStore.getState()
      expect(state.error).toBeNull()
      expect(state.hostsFailed).toContain(REMOTE_HOST)
      expect(state.hostErrors[REMOTE_HOST]).toBe('Remote artifacts timed out')
      expect(artifactsErrorForWindow(state, { kind: 'one', hostId: REMOTE_HOST })).toBe(
        'Remote artifacts timed out',
      )
      // All-computers view remains isolated from a single failing remote host.
      expect(artifactsErrorForWindow(state, { kind: 'all' })).toBeNull()
      expect(state.list?.map((a) => a.id)).toEqual([ART_LOCAL])

      hostAtMock.mockClear()
      retryArtifacts(REMOTE_HOST)
      await flushMicrotasks()

      const calledHosts = hostAtMock.mock.calls.map((call) => call[0])
      expect(calledHosts).toContain(REMOTE_HOST)
      expect(calledHosts).not.toContain(null)
    } finally {
      artifactListShown(false)
      artifactsHostClosed(REMOTE_HOST)
      warn.mockRestore()
    }
  })

  it('clears hostErrors and publishes remote artifacts after a successful retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const localDoc = summary(ART_LOCAL, 'Local Doc')
    const remoteDoc = summary(ART_REMOTE, 'Remote Doc')
    let remoteFails = true
    hostAtMock.mockImplementation(
      async (hostId: string | null, method: string, params?: { deleted?: boolean }) => {
        if (hostId === null) {
          if (method === 'artifacts.list') return params?.deleted ? [] : [localDoc]
          if (method === 'artifacts.hidden') return []
        }
        if (hostId === REMOTE_HOST) {
          if (remoteFails) throw new Error('Host unavailable')
          if (method === 'artifacts.list') return params?.deleted ? [] : [remoteDoc]
          if (method === 'artifacts.hidden') return []
        }
        return []
      },
    )

    try {
      artifactListShown(true)
      refreshLocalArtifacts()
      await flushMicrotasks()

      artifactsHostOpened(REMOTE_HOST)
      await flushMicrotasks()
      expect(useArtifactsStore.getState().hostErrors[REMOTE_HOST]).toBe('Host unavailable')

      remoteFails = false
      retryArtifacts(REMOTE_HOST)
      await flushMicrotasks()

      const state = useArtifactsStore.getState()
      expect(state.hostErrors[REMOTE_HOST]).toBeUndefined()
      expect(state.hostsFailed).not.toContain(REMOTE_HOST)
      expect(state.hostsRead).toContain(REMOTE_HOST)
      expect(state.list?.map((a) => a.id)).toEqual([ART_LOCAL, ART_REMOTE])
      expect(artifactsErrorForWindow(state, { kind: 'one', hostId: REMOTE_HOST })).toBeNull()
    } finally {
      artifactListShown(false)
      artifactsHostClosed(REMOTE_HOST)
      warn.mockRestore()
    }
  })
})
