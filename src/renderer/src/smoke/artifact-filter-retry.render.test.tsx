import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ArtifactSummary } from '@shared/artifacts'
import ArtifactsPage from '@renderer/features/artifacts/artifacts-page'
import { useWindowArtifacts } from '@renderer/features/artifacts/window-artifacts'
import * as rpc from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  artifactsAccountChanged,
  artifactsChanged,
  artifactsHostClosed,
  artifactsHostOpened,
  refreshAllArtifacts,
  setArtifactsFilter,
  useArtifactsStore,
} from '@renderer/stores/artifacts'
import { useHostsStore, type OtherHost } from '@renderer/stores/hosts'
import { useViewStore } from '@renderer/stores/view'
import { seedStores } from './fixtures'

const remote: OtherHost = {
  id: 'd'.repeat(32),
  name: 'Studio',
  platform: 'darwin',
  connection: { state: 'online', peer: true },
  lastOnlineAt: 1,
}
const doc: ArtifactSummary = {
  id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D8',
  title: 'Proposal',
  project: '/work',
  scratch: false,
  sessionId: 'finished',
  version: 1,
  pages: 1,
  canvas: false,
  files: 1,
  size: 100,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  type: null,
  editing: [],
}
const removed = { ...doc, id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D9', deletedAt: 2 }

afterEach(() => {
  cleanup()
  artifactsHostClosed(remote.id)
  useHostsStore.setState({ status: null, kept: [] })
  useViewStore.setState({ hostFilter: null })
  setArtifactsFilter('')
  vi.restoreAllMocks()
})

async function load(failure: { local: boolean; remote: boolean }) {
  await applyLanguage('en')
  seedStores()
  useHostsStore.setState({ status: null, kept: [remote] })
  useViewStore.setState({ hostFilter: remote.id })
  rpc.learnArtifactHost(doc.id, remote.id)
  rpc.learnArtifactHost(removed.id, remote.id)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const request = vi.spyOn(rpc, 'hostAt').mockImplementation(async (id, method, params) => {
    if (id === null) {
      if (failure.local) throw new Error('Local read failed')
      return []
    }
    if (failure.remote) throw new Error('Studio timed out')
    if (method !== 'artifacts.list') return []
    return params && typeof params === 'object' && 'deleted' in params && params.deleted
      ? [removed]
      : [doc]
  })
  if (failure.local) artifactsAccountChanged()
  artifactsHostOpened(remote.id)
  await refreshAllArtifacts()
  return request
}

it('shows remote live and deleted artifacts when the local list failed', async () => {
  await load({ local: true, remote: false })
  const { result } = renderHook(useWindowArtifacts)
  expect(result.current).toMatchObject({ list: [doc], deleted: [removed] })
  act(() => useViewStore.setState({ hostFilter: null }))
  expect(result.current).toMatchObject({ list: null, deleted: null })
  act(() => {
    artifactsHostClosed(remote.id)
    useHostsStore.setState({ kept: [{ ...remote, connection: { state: 'offline' } }] })
    useViewStore.setState({ hostFilter: remote.id })
  })
  expect(result.current).toMatchObject({ list: [doc], deleted: [], away: true, read: true })
})

it('distinguishes a remote with no artifacts from an unread remote', async () => {
  const request = await load({ local: true, remote: false })
  const { result } = renderHook(useWindowArtifacts)
  request.mockResolvedValue([])
  await act(() => refreshAllArtifacts())
  expect(result.current).toMatchObject({ list: [], deleted: [], away: false, read: true })
})

it('shows a failed refresh with no matches and retries only the selected host', async () => {
  const failure = { local: false, remote: false }
  const request = await load(failure)
  render(<ArtifactsPage deleted={false} />)
  act(() => setArtifactsFilter('absent'))
  expect(screen.getByText('No matching artifacts')).toBeTruthy()
  expect(screen.queryByText(/Local read failed/)).toBeNull()
  failure.remote = true
  act(() => artifactsChanged(remote.id))
  await screen.findByText(/Studio timed out/)
  request.mockClear()
  failure.remote = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.queryByText(/Studio timed out/)).toBeNull())
  expect(request.mock.calls.map(([id]) => id)).toEqual([remote.id, remote.id, remote.id])
  expect(useArtifactsStore.getState().filter).toBe('absent')
  expect(screen.getByText('No matching artifacts')).toBeTruthy()
})

it('filters local IDs from remote artifacts and trash while keeping distinct IDs', async () => {
  seedStores()
  useHostsStore.setState({ status: null, kept: [remote] })
  useViewStore.setState({ hostFilter: remote.id })
  const live = { ...doc, id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2DA' }
  const trash = { ...removed, id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2DB' }
  const reply = async (hostId: string | null, method: string, params: { deleted?: boolean }) => {
    if (method !== 'artifacts.list') return []
    const item = params.deleted ? trash : live
    if (hostId === null) return [item]
    return [{ ...item, title: 'Remote Proposal' }, { ...(params.deleted ? removed : doc) }]
  }
  const original = window.kettu
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(original, {
      get(target, key) {
        if (key === 'agents') return { request: reply.bind(null, null) }
        if (key === 'hosts') return { request: reply }
        return Reflect.get(target, key)
      },
    }),
  })
  try {
    artifactsHostOpened(remote.id)
    await refreshAllArtifacts()
    expect(useArtifactsStore.getState().remoteLists.get(remote.id)).toMatchObject({
      list: [{ id: live.id, title: 'Remote Proposal' }, { id: doc.id }],
      deleted: [{ id: trash.id, title: 'Remote Proposal' }, { id: removed.id }],
    })
    expect(rpc.artifactHost(live.id)).toBeNull()
    expect(rpc.artifactHost(trash.id)).toBeNull()
    const { result } = renderHook(useWindowArtifacts)
    expect(result.current).toMatchObject({ list: [{ id: doc.id }], deleted: [{ id: removed.id }] })
  } finally {
    Object.defineProperty(window, 'kettu', { value: original, configurable: true })
  }
})
