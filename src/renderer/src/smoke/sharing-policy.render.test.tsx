import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { YuyuApi } from '@shared/ipc'
import type { HostInfo } from '@shared/remote/host-admin'
import type { SharingStatus } from '@shared/sharing'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useArtifactShares } from '@renderer/features/artifacts/artifact-host'
import { ShareButton } from '@renderer/features/artifacts/share-popover'
import * as host from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import * as scopes from '@renderer/stores/host-scope'
import { useInstancesStore } from '@renderer/stores/instances'
import { createSharing } from '@renderer/stores/sharing'
import { seedStores } from './fixtures'

const initial = useInstancesStore.getState()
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
