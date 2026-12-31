import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { YuyuApi } from '@shared/ipc'
import type { HostInfo } from '@shared/remote/host-admin'
import type { SharingStatus } from '@shared/sharing'
import * as features from '@shared/yuyu/features'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useArtifactShares } from '@renderer/features/artifacts/artifact-host'
import { ShareButton } from '@renderer/features/artifacts/share-popover'
import * as host from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import * as scopes from '@renderer/stores/host-scope'
import { useHostsStore } from '@renderer/stores/hosts'
import { useInstancesStore } from '@renderer/stores/instances'
import { createSharing, localSharing } from '@renderer/stores/sharing'
import { seedStores } from './fixtures'

const initial = useInstancesStore.getState()
const kettu = window.kettu
const legacy: SharingStatus = {
  kettu: { account: null, storage: null },
  cloudflare: { accountId: 'a', subdomain: 'demo', plainText: false },
  published: [],
  auto: { enabled: false, notice: false, blocked: [] },
}
const blocked = { ...legacy, publishingBlocked: true as const }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
  useInstancesStore.setState(initial)
})

it('hides both sharing entry points when either paired computer disallows publishing', async () => {
  await applyLanguage('en')
  seedStores()
  const sharing = createSharing(() => window.kettu.sharing)
  vi.spyOn(host, 'artifactHost').mockReturnValue('peer')
  vi.spyOn(scopes, 'hostScope').mockReturnValue({
    ...scopes.LOCAL_SCOPE,
    hostId: 'peer',
    sharing,
    useInfoStore: create(() => ({ info: { sharing: true } as HostInfo })),
  })
  sharing.setStatus(legacy)
  const menu = renderHook(() => useArtifactShares('report'))
  const button = render(
    <TooltipProvider>
      <ShareButton id="report" shown={1} head={1} canvas={false} latest />
    </TooltipProvider>,
  )
  const shown = (expected: boolean): void => {
    expect(menu.result.current).toBe(expected)
    expect(button.queryByRole('button') !== null).toBe(expected)
  }
  shown(true)
  act(() => sharing.setStatus(blocked))
  shown(false)
  act(() => sharing.setStatus(legacy))
  shown(true)
  act(() => {
    useInstancesStore.setState({
      snapshot: {
        activeInstanceId: 'company',
        accounts: { company: { state: 'signed-in' } },
        effectivePolicy: { allowPublicSharing: false },
      } as never,
    })
  })
  shown(false)
  act(() => useInstancesStore.setState(initial))
  shown(true)
})

it('keeps the latest host policy across late replies and still sends an unpublish', async () => {
  const pending = Promise.withResolvers<SharingStatus>()
  const publish = vi.fn()
  const update = vi.fn()
  const unpublish = vi.fn(async () => ({ status: blocked }))
  const sharing = createSharing(
    () =>
      ({
        status: () => pending.promise,
        refresh: () => pending.promise,
        publish,
        update,
        unpublish,
      }) as unknown as YuyuApi['sharing'],
  )
  sharing.setStatus(legacy)
  const refresh = sharing.refresh()
  sharing.setStatus(blocked)
  pending.resolve(legacy)
  await refresh
  expect(sharing.useSharingStore.getState().status).toEqual(blocked)
  expect(await sharing.publish('report', 1, 'cloudflare', 'public')).toMatchObject({
    failed: 'sharing_disabled',
  })
  expect(await sharing.update('report', 2)).toMatchObject({ failed: 'sharing_disabled' })
  expect(publish).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
  const stopping = sharing.unpublish('report')
  sharing.setStatus(legacy)
  await stopping
  expect(unpublish).toHaveBeenCalledWith('report')
  expect(sharing.useSharingStore.getState().status).toEqual(legacy)
  const read = sharing.loadStatus()
  sharing.setStatus(blocked)
  await read
  expect(sharing.useSharingStore.getState().status).toEqual(blocked)
})

async function paired(
  hostId: string,
  first: SharingStatus,
  mode: 'personal' | 'legacy' | 'policy' = 'policy',
) {
  vi.spyOn(features, 'TEAM_INSTANCES', 'get').mockReturnValue(mode !== 'personal')
  await applyLanguage('en')
  seedStores()
  const info = vi.fn(async () => ({ sharing: true }))
  const reply = Promise.withResolvers<SharingStatus>()
  const initialStatus = mode === 'policy' ? blocked : first
  const status = vi
    .fn<() => Promise<SharingStatus>>()
    .mockResolvedValueOnce(initialStatus)
    .mockReturnValueOnce(reply.promise)
  const publish = vi.fn(() => ({ status: legacy }))
  const unpublish = vi.fn(() => ({ status: legacy }))
  const refresh = vi.fn(async () => first)
  const request = async (id: string, method: string) => {
    if (id === hostId) {
      if (method === 'host.info') return info()
      if (method === 'sharing.status') return status()
      if (method === 'sharing.publish') return publish()
      if (method === 'sharing.unpublish') return unpublish()
      if (method === 'sharing.refresh') return refresh()
    }
    return new Promise<never>(() => {})
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, key) => (key === 'hosts' ? { request } : Reflect.get(target, key)),
    }),
  })
  vi.spyOn(host, 'artifactHost').mockReturnValue(hostId)
  const { sharing } = scopes.hostScope(hostId)
  await vi.waitFor(() => expect(sharing.useSharingStore.getState().status).toEqual(initialStatus))
  // Only a denial identifies a policy-aware peer. It can subsequently allow publishing again.
  if (first !== initialStatus) {
    scopes.hostScopeEvent(hostId, { type: 'sharing.changed', status: first })
  }
  const menu = renderHook(() => useArtifactShares('report'))
  const view = render(
    <TooltipProvider>
      <ShareButton id="report" shown={1} head={2} canvas={false} latest={false} />
    </TooltipProvider>,
  )
  const reconnect = async (reads = 2) => {
    act(() => scopes.invalidateHostSharing(hostId))
    await act(async () => scopes.hostScopeOpened(hostId))
    expect(scopes.hostScope(hostId).sharing).toBe(sharing)
    expect(status).toHaveBeenCalledTimes(reads)
  }
  return { sharing, menu, view, reconnect, info, status, reply, publish, unpublish, refresh }
}

it.each(['personal', 'legacy'] as const)(
  'keeps the paired menu and the original read count after a failed reconnect (%s)',
  async (mode) => {
    const { info, status, menu, view, reconnect, reply, refresh, publish } = await paired(
      mode,
      legacy,
      mode,
    )
    const next = Promise.withResolvers<{ sharing: boolean }>()
    info.mockReturnValueOnce(next.promise)
    await reconnect(1)
    expect(menu.result.current).toBe(true)
    await act(async () => next.resolve({ sharing: true }))
    expect(status).toHaveBeenCalledTimes(2)
    expect(menu.result.current).toBe(true)
    await act(async () => reply.reject(new Error('Offline')))
    fireEvent.click(view.getByRole('button', { name: 'Share' }))
    const send = await view.findByRole('button', { name: 'Publish' })
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.queryByRole('button', { name: 'Try again' })).toBeNull()
    fireEvent.click(send)
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    expect(status).toHaveBeenCalledTimes(2)
    expect(refresh).not.toHaveBeenCalled()
  },
)

it.each(['personal', 'legacy', 'policy', 'new session'] as const)(
  'checks only a known policy across a short drop (%s)',
  async (mode) => {
    const id = 'drop-' + mode
    const kind = mode === 'new session' ? 'policy' : mode
    const { menu, status, reply } = await paired(id, legacy, kind)
    const hosts = useHostsStore.getState().status!
    const peer = { ...hosts.hosts![0]!, id }
    const set = (connection: typeof peer.connection) =>
      act(() => useHostsStore.setState({ status: { ...hosts, hosts: [{ ...peer, connection }] } }))
    set(peer.connection)
    set({ state: 'connecting' })
    expect(menu.result.current).toBe(kind !== 'policy')
    set({ state: 'offline' })
    if (mode === 'new session') act(() => scopes.invalidateHostSharing(id))
    set(peer.connection)
    if (mode === 'new session') await act(async () => scopes.hostScopeOpened(id))
    expect(status).toHaveBeenCalledTimes(kind === 'policy' ? 2 : 1)
    expect(menu.result.current).toBe(kind !== 'policy')
    await act(async () => reply.resolve(legacy))
    expect(menu.result.current).toBe(true)
  },
)

it('waits for the new connection before offering to publish a visible artifact', async () => {
  const { menu, view, reconnect, reply, sharing, publish, refresh } = await paired('away', legacy)
  expect(menu.result.current).toBe(true)
  fireEvent.click(view.getByRole('button', { name: 'Share' }))
  expect(await view.findByRole('button', { name: 'Publish' })).toBeTruthy()
  await reconnect()
  expect.soft(menu.result.current).toBe(false)
  expect.soft(view.queryByRole('button', { name: 'Publish' })).toBeNull()
  // A save begun before the disconnect can finish while the new status is still pending.
  await act(async () => {
    await sharing.publish('report', 1, 'cloudflare', 'public')
  })
  expect.soft(publish).not.toHaveBeenCalled()
  await act(async () => reply.resolve(blocked))
  expect(menu.result.current).toBe(false)
  expect(view.queryByRole('button', { name: 'Share' })).toBeNull()
  expect(refresh).not.toHaveBeenCalled()
})

it('retries a failed read on open and by button after the host lifted its block', async () => {
  const { menu, view, reconnect, status, reply, publish } = await paired('back', blocked)
  expect(menu.result.current).toBe(false)
  await reconnect()
  await act(async () => reply.reject(new Error('Offline')))
  expect(menu.result.current).toBe(true)
  status.mockRejectedValueOnce(new Error('Still offline')).mockResolvedValueOnce(legacy)
  fireEvent.click(view.getByRole('button', { name: 'Share' }))
  const retry = await view.findByRole('button', { name: 'Try again' })
  expect(status).toHaveBeenCalledTimes(3)
  expect(view.queryByRole('button', { name: 'Publish' })).toBeNull()
  expect(publish).not.toHaveBeenCalled()
  fireEvent.click(retry)
  fireEvent.click(await view.findByRole('button', { name: 'Publish' }))
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
  expect(status).toHaveBeenCalledTimes(4)
})

it('accepts a new event and ignores replies from the earlier connection', async () => {
  const id = 'event'
  const { menu, reconnect, reply, sharing, refresh } = await paired(id, blocked)
  const old = Promise.withResolvers<SharingStatus>()
  refresh.mockReturnValueOnce(old.promise)
  const reading = sharing.refresh()
  await reconnect()
  act(() => scopes.hostScopeEvent(id, { type: 'sharing.changed', status: legacy }))
  expect(menu.result.current).toBe(true)
  await act(async () => {
    old.resolve({ ...legacy, cloudflare: null })
    await reading
    reply.reject(new Error('Late failure'))
  })
  expect(menu.result.current).toBe(true)
  expect(sharing.useSharingStore.getState().status).toEqual(legacy)
})

it('waits for a fresh status from a host that previously blocked publishing', async () => {
  const { menu, view, sharing, refresh, reconnect, reply, status, publish } = await paired(
    'older',
    legacy,
  )
  const old = Promise.withResolvers<SharingStatus>()
  refresh.mockReturnValueOnce(old.promise)
  const reading = sharing.refresh()
  await reconnect()
  await act(async () => {
    old.resolve(legacy)
    await reading
  })
  expect.soft(menu.result.current).toBe(false)
  expect.soft(view.queryByRole('button', { name: 'Share' })).toBeNull()
  await act(async () => reply.resolve(legacy))
  expect(menu.result.current).toBe(true)
  fireEvent.click(view.getByRole('button', { name: 'Share' }))
  fireEvent.click(await view.findByRole('button', { name: 'Publish' }))
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
  expect(status).toHaveBeenCalledTimes(2)
})

function publishedPage(): SharingStatus {
  return {
    ...legacy,
    published: [
      {
        id: 'report',
        url: 'https://report.demo.workers.dev/',
        target: 'cloudflare',
        version: 1,
        publishedAt: 1,
        otherAccount: false,
        accountEmail: null,
        access: 'public',
        code: null,
        codeLocked: false,
      },
    ],
  }
}

it('opens a personal paired Cloudflare page without an extra refresh', async () => {
  const { view, refresh, status } = await paired('personal-page', publishedPage(), 'personal')
  fireEvent.click(view.getByRole('button'))
  expect(await view.findByRole('button', { name: 'Stop publishing' })).toBeTruthy()
  expect(refresh).not.toHaveBeenCalled()
  expect(status).toHaveBeenCalledTimes(1)
})

it('keeps unpublish available while the new connection is checking or blocks publishing', async () => {
  const published = publishedPage()
  const { menu, view, reconnect, reply, unpublish, refresh } = await paired('online', published)
  await reconnect()
  expect(menu.result.current).toBe(true)
  fireEvent.click(view.getByRole('button'))
  const stop = () => view.findByRole('button', { name: 'Stop publishing' })
  expect(await stop()).toBeTruthy()
  expect(view.queryByRole('button', { name: /Update/ })).toBeNull()
  expect(refresh).not.toHaveBeenCalled()
  await act(async () => reply.resolve({ ...published, publishingBlocked: true }))
  fireEvent.click(await stop())
  fireEvent.click(await view.findByRole('button', { name: 'Stop' }))
  await vi.waitFor(() => expect(unpublish).toHaveBeenCalledTimes(1))
})

it('opens a local Cloudflare panel and publishes without another status request', async () => {
  await applyLanguage('en')
  seedStores()
  const status = vi.fn(async () => legacy)
  const refresh = vi.fn(async () => legacy)
  const publish = vi.fn(async () => ({ status: legacy }))
  const before = localSharing.useSharingStore.getState()
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, key) =>
        key === 'sharing' ? { status, refresh, publish } : Reflect.get(target, key),
    }),
  })
  try {
    await localSharing.loadStatus()
    const view = render(
      <TooltipProvider>
        <ShareButton id="local-report" shown={1} head={1} canvas={false} latest={false} />
      </TooltipProvider>,
    )
    fireEvent.click(view.getByRole('button', { name: 'Share' }))
    fireEvent.click(await view.findByRole('button', { name: 'Publish' }))
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    expect(status).toHaveBeenCalledTimes(1)
    expect(refresh).not.toHaveBeenCalled()
    view.unmount()
  } finally {
    localSharing.useSharingStore.setState(before)
  }
})
