import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { DirectStatus } from '@shared/host-control'
import {
  browserPairingLink,
  HOSTED_WEB_URL,
  PAIRING_VERSION,
  pairingLink,
  type PairingPayload,
} from '@shared/remote/pairing'
import type { DirectAddress } from '@shared/remote/protocol'
import { applyLanguage } from '@renderer/lib/i18n'
import { qrPath } from '@renderer/features/settings/qr-path'
import { CodeBody } from '@renderer/features/settings/remote-pairing'
import { useRemoteStore } from '@renderer/stores/remote'
import { useSettingsStore } from '@renderer/stores/settings'
import { seedStores } from './fixtures'

afterEach(() => {
  cleanup()
  useRemoteStore.setState({ status: null })
})

const LAN_ADDRESS: DirectAddress = { host: '192.168.1.8', port: 47821 }

function makePayload(addresses: PairingPayload['addresses']): PairingPayload {
  return {
    version: PAIRING_VERSION,
    hostKey: Uint8Array.from({ length: 32 }, (_, index) => index + 1),
    secret: Uint8Array.from({ length: 32 }, (_, index) => 255 - index),
    addresses,
    relay: { id: 'aeiscmkbkfqxdamrugy4dupb6e', urls: ['https://relay.example.com'] },
  }
}

function mustBrowserLink(address: DirectAddress, payload: PairingPayload): string {
  const link = browserPairingLink(address, payload)
  if (!link) throw new Error(`Expected browser link for ${address.host}:${address.port}`)
  return link
}

function makeWaiting(link: string) {
  return {
    kind: 'pairing' as const,
    pairing: {
      state: 'waiting' as const,
      link,
      expiresAt: Date.now() + 60_000,
    },
  }
}

function setDirectWeb(web: boolean): void {
  useSettingsStore.setState((state) => ({
    settings: {
      ...state.settings,
      remote: {
        ...state.settings.remote,
        direct: {
          ...state.settings.remote.direct,
          web,
        },
      },
    },
  }))
}

function setDirectStatus(direct: DirectStatus): void {
  useRemoteStore.setState({
    status: {
      state: 'on',
      hostName: 'This Mac',
      systemName: 'This Mac',
      devices: [],
      online: [],
      plainTextKey: false,
      direct,
    },
  })
}

describe.each(['en', 'zh-CN'] as const)('LAN web browser pairing in Add device (%s)', (locale) => {
  it('shows Browser with the LAN link and QR when LAN HTTP web client is on, and hides it when off', () => {
    applyLanguage(locale)
    seedStores()
    const payload = makePayload([LAN_ADDRESS])
    const appLink = pairingLink(payload)
    const expectedBrowserLink = mustBrowserLink(LAN_ADDRESS, payload)
    const waiting = makeWaiting(appLink)

    setDirectWeb(false)
    setDirectStatus({ state: 'listening', port: LAN_ADDRESS.port, addresses: [LAN_ADDRESS] })
    const offView = render(<CodeBody shown={waiting} link={appLink} />)
    expect(
      within(offView.container).queryByRole('radio', { name: /^(Browser|浏览器)$/ }),
    ).toBeNull()
    expect(offView.container.textContent).toContain(appLink)
    expect(offView.container.textContent).not.toContain(HOSTED_WEB_URL)
    offView.unmount()

    setDirectWeb(true)
    const onView = render(<CodeBody shown={waiting} link={appLink} />)
    const browserOption = within(onView.container).getByRole('radio', {
      name: /^(Browser|浏览器)$/,
    })
    fireEvent.click(browserOption)

    const qr = onView.container.querySelector('svg[role="img"] path')
    expect(qr?.getAttribute('d')).toBe(qrPath(expectedBrowserLink).path)
    expect(onView.container.textContent).toContain(expectedBrowserLink)
    expect(onView.container.textContent).not.toContain(HOSTED_WEB_URL)
  })

  it('hides Browser when LAN HTTP web client is on but no usable browser address exists', () => {
    applyLanguage(locale)
    seedStores()
    setDirectWeb(true)
    setDirectStatus({ state: 'listening', port: LAN_ADDRESS.port, addresses: [] })

    const loadingView = render(<CodeBody shown={{ kind: 'loading' }} link={null} />)
    expect(
      within(loadingView.container).queryByRole('radio', { name: /^(Browser|浏览器)$/ }),
    ).toBeNull()
    loadingView.unmount()

    const emptyLink = pairingLink(makePayload([]))
    const emptyView = render(<CodeBody shown={makeWaiting(emptyLink)} link={emptyLink} />)
    expect(
      within(emptyView.container).queryByRole('radio', { name: /^(Browser|浏览器)$/ }),
    ).toBeNull()
  })

  it('removes Browser and falls back to the app link when LAN HTTP web client turns off while open', () => {
    applyLanguage(locale)
    seedStores()
    const payload = makePayload([LAN_ADDRESS])
    const appLink = pairingLink(payload)
    const expectedBrowserLink = mustBrowserLink(LAN_ADDRESS, payload)
    setDirectWeb(true)
    setDirectStatus({ state: 'listening', port: LAN_ADDRESS.port, addresses: [LAN_ADDRESS] })

    const view = render(<CodeBody shown={makeWaiting(appLink)} link={appLink} />)
    const browserOption = within(view.container).getByRole('radio', {
      name: /^(Browser|浏览器)$/,
    })
    fireEvent.click(browserOption)
    expect(view.container.textContent).toContain(expectedBrowserLink)

    act(() => {
      setDirectWeb(false)
    })

    expect(within(view.container).queryByRole('radio', { name: /^(Browser|浏览器)$/ })).toBeNull()
    expect(view.container.textContent).toContain(appLink)
    const qr = view.container.querySelector('svg[role="img"] path')
    expect(qr?.getAttribute('d')).toBe(qrPath(appLink).path)

    act(() => {
      setDirectWeb(true)
    })

    const appOption = within(view.container).getByRole('radio', { name: /^(App|应用)$/ })
    expect(appOption.getAttribute('aria-checked')).toBe('true')
    expect(view.container.textContent).toContain(appLink)
  })

  it('removes Browser and falls back to the app link when direct listener stops while open', () => {
    applyLanguage(locale)
    seedStores()
    const payload = makePayload([LAN_ADDRESS])
    const appLink = pairingLink(payload)
    const expectedBrowserLink = mustBrowserLink(LAN_ADDRESS, payload)
    setDirectWeb(true)
    setDirectStatus({ state: 'listening', port: LAN_ADDRESS.port, addresses: [LAN_ADDRESS] })

    const view = render(<CodeBody shown={makeWaiting(appLink)} link={appLink} />)
    fireEvent.click(within(view.container).getByRole('radio', { name: /^(Browser|浏览器)$/ }))
    expect(view.container.textContent).toContain(expectedBrowserLink)

    act(() => {
      setDirectStatus({ state: 'off' })
    })

    expect(within(view.container).queryByRole('radio', { name: /^(Browser|浏览器)$/ })).toBeNull()
    expect(view.container.textContent).toContain(appLink)
    const qr = view.container.querySelector('svg[role="img"] path')
    expect(qr?.getAttribute('d')).toBe(qrPath(appLink).path)
  })
})
