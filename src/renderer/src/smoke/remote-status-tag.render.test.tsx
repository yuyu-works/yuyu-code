import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { relaySummary, type RemoteStatus } from '@shared/remote/status'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { HostAway } from '@renderer/features/session/session-states'
import { AccountHostsState } from '@renderer/features/settings/host-account'
import { connectionText } from '@renderer/features/settings/host-text'
import { OwnFailureText } from '@renderer/features/settings/pair-steps'
import { relayInUse } from '@renderer/features/settings/relay-text'
import { RelayCard } from '@renderer/features/settings/remote-relay-choice'
import { RemoteStatusRow } from '@renderer/features/settings/remote-section'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { useRemoteStore } from '@renderer/stores/remote'
import { useSettingsStore } from '@renderer/stores/settings'
import { mountGuard, seedStores, settle } from './fixtures'

const ONLINE_STATUS: RemoteStatus = {
  state: 'on',
  hostName: 'walk-host',
  systemName: 'walk-host',
  devices: [],
  online: [],
  plainTextKey: false,
  direct: { state: 'off' },
}

afterEach(async () => {
  cleanup()
  await applyLanguage('en')
})

it('explains a relay refusal by company policy when connecting and pairing', async () => {
  await applyLanguage('zh-CN')
  const text = connectionText(i18n.getFixedT('zh-CN', 'settings'), {
    connection: { state: 'offline', relay: 'relay_not_allowed' },
    lastOnlineAt: null,
  })
  expect(text).toBe('公司没有允许这个中继')
  render(<OwnFailureText reason="relay_not_allowed" />)
  expect(screen.getByRole('alert').textContent).toBe(text)
  const { container } = render(
    <HostAway
      inline
      host={{
        id: 'work',
        name: 'Studio',
        platform: 'darwin',
        connection: { state: 'offline', relay: 'relay_not_allowed' },
        lastOnlineAt: null,
      }}
    />,
  )
  expect(container.textContent).toContain(text)
})

const relay = { id: 'home', url: 'https://home.example', enabled: true }
const report = {
  ...relay,
  pinned: false,
  version: null,
  rtt: null,
  web: false,
  keyEnd: null,
}
const blocked = { ...report, blockedByPolicy: true as const }

it('explains when company policy blocks every enabled relay for computer discovery', async () => {
  await applyLanguage('zh-CN')
  const { status } = useRemoteStore.getState()
  const other = { ...report, id: 'office', url: 'https://office.example' }
  const signedOut = i18n.t('settings:hosts.account.signedOut.title')
  const update = (ownRelays: (typeof report)[]) =>
    act(() => {
      useRemoteStore.setState({ status: { ...ONLINE_STATUS, relay: { state: 'off', ownRelays } } })
    })
  try {
    update([])
    const { container } = render(<AccountHostsState discovered={{ state: 'signed_out' }} />)
    expect(container.textContent).toContain(signedOut)
    update([blocked, { ...other, enabled: false }])
    expect(container.textContent).toContain('公司没有允许这个中继')
    expect(container.textContent).not.toContain(signedOut)
    expect(screen.queryByRole('button')).toBeNull()
    update([blocked, other])
    expect(container.textContent).toContain(signedOut)
  } finally {
    cleanup()
    useRemoteStore.setState({ status })
  }
})

it('omits a relay refusal by company policy from the active routes only', () => {
  const saved = { state: 'off' as const, ownRelays: [blocked] }
  expect(relaySummary(saved)).toBe('off')
  expect(relayInUse({ ...ONLINE_STATUS, relay: saved })).toBe(false)
  const other = { ...report, id: 'work', url: 'https://work.example' }
  expect(relaySummary({ ...saved, ownRelays: [blocked, other] })).toBe('connecting')
})

it('explains a relay refusal by company policy on the saved relay row', async () => {
  await applyLanguage('en')
  const { settings } = useSettingsStore.getState()
  const { status } = useRemoteStore.getState()
  const ownRelays = [{ ...relay, name: 'Home', pin: null }]
  try {
    useSettingsStore.setState({
      settings: { ...settings, remote: { ...settings.remote, ownRelays } },
    })
    useRemoteStore.setState({
      status: { ...ONLINE_STATUS, relay: { state: 'off', ownRelays: [blocked] } },
    })
    render(
      <TooltipProvider>
        <RelayCard />
      </TooltipProvider>,
    )
    const row = screen.getByTitle('Home').closest('.k-relay-chain-row')
    expect(row?.textContent).toContain('Your company has not allowed this relay')
  } finally {
    cleanup()
    useRemoteStore.setState({ status })
    useSettingsStore.setState({ settings })
  }
})

describe('RemoteStatusRow status tag', () => {
  it('renders the online status as a tinted text tag without a leading dot', async () => {
    seedStores()
    await applyLanguage('zh-CN')
    const guard = mountGuard()
    try {
      const { container } = render(<RemoteStatusRow status={ONLINE_STATUS} />, guard.rootOptions)
      await settle()
      const tag = container.querySelector('.k-status-tag[data-tone="ok"]')
      expect(tag).toBeTruthy()
      expect(container.querySelectorAll('.k-dot')).toHaveLength(0)
      expect(screen.getByText('已打开')).toBeTruthy()
      guard.expectNoCrash('remote-status-tag')
    } finally {
      guard.restore()
    }
  })
})
