import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { i18n } from '@renderer/lib/i18n'
import type { HostedDiscoveredHost, HostedDiscoveredHosts } from '@renderer/web/hosted/discovery'
import { PairingPage, type HostedAccountDiscovery } from '@renderer/web/pairing-page'

afterEach(cleanup)

it('shows early pairing results and ignores late updates from a replaced list', async () => {
  const runs: {
    show?: (hosts: HostedDiscoveredHost[]) => void
    finish: (result: HostedDiscoveredHosts) => void
  }[] = []
  const discovery: HostedAccountDiscovery = {
    list: (_signal, show) => new Promise((finish) => runs.push({ show, finish })),
    pair: vi.fn(),
  }
  const host = (name: string): HostedDiscoveredHost => ({
    name,
    relayId: name,
    hostKey: new Uint8Array(32),
    key: name,
    platform: 'darwin',
    relays: ['https://relay.example.test'],
  })
  const view = render(
    <PairingPage
      initial={null}
      notice={null}
      deviceName="Browser"
      hosted={{ email: 'user@example.test', onSwitchAccount: vi.fn(), onBack: null, discovery }}
      onPair={vi.fn()}
    />,
  )
  const first = runs.at(-1)!
  act(() => first.show?.([host('Studio')]))
  expect(view.container.textContent).toContain('Studio')
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  const next = runs.at(-1)!
  expect(next).not.toBe(first)
  act(() => next.show?.([host('Laptop')]))
  await act(async () => {
    first.show?.([host('Stale')])
    first.finish({ state: 'unavailable' })
  })
  expect(view.container.textContent).toContain('Laptop')
  expect(view.container.textContent).not.toContain('Stale')
  await act(async () => next.finish({ state: 'ok', hosts: [host('Laptop'), host('Desktop')] }))
  expect(view.container.textContent).toContain('Desktop')
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  const refresh = runs.at(-1)!
  act(() => refresh.show?.([host('Laptop'), host('New')]))
  expect(view.container.textContent).toContain('New')
  expect(view.container.textContent).toContain('Desktop')
  await act(async () => refresh.finish({ state: 'ok', hosts: [host('Laptop'), host('New')] }))
  expect(view.container.textContent).not.toContain('Desktop')
})

it('retries over late routes only for the selected relay id and host key', () => {
  const selected: HostedDiscoveredHost = {
    name: 'Studio',
    relayId: 'studio',
    key: 'studio-key',
    hostKey: new Uint8Array(32),
    platform: 'darwin',
    relays: ['https://a.example.test'],
  }
  let publish!: (hosts: HostedDiscoveredHost[]) => void
  const attempts: HostedDiscoveredHost[] = []
  const discovery: HostedAccountDiscovery = {
    list: (_signal, show) => {
      publish = show!
      return new Promise(() => {})
    },
    pair: (host, progress) => {
      attempts.push(host)
      progress({ state: 'failed', reason: 'unreachable' })
      return { confirm: vi.fn(), cancel: vi.fn(), done: Promise.resolve(false) }
    },
  }
  const view = render(
    <PairingPage
      initial={null}
      notice={null}
      deviceName="Browser"
      hosted={{ email: 'user@example.test', onSwitchAccount: vi.fn(), onBack: null, discovery }}
      onPair={vi.fn()}
    />,
  )
  act(() => publish([selected]))
  fireEvent.click(within(view.getByRole('listitem')).getByRole('button'))
  const retry = () => fireEvent.click(view.getByRole('button', { name: i18n.t('web:pair.again') }))
  const updated = { ...selected, relays: [...selected.relays, 'https://b.example.test'] }
  const other = { ...updated, relayId: 'other' }
  const replaced = { ...updated, key: 'new-key', hostKey: new Uint8Array(32).fill(1) }
  act(() => publish([other, replaced]))
  retry()
  expect(attempts).toEqual([selected, selected])
  act(() => publish([other, updated]))
  retry()
  expect(attempts).toEqual([selected, selected, updated])
})
