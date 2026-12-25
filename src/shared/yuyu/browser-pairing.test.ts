import { describe, expect, it } from 'vitest'
import {
  browserPairingLink,
  BROWSER_PAIRING_PATH,
  encodePairing,
  HOSTED_WEB_URL,
  PAIRING_VERSION,
  pairingLink,
  type PairingPayload,
} from '../remote/pairing'
import type { DirectAddress } from '../remote/protocol'
import {
  isDirectWebAvailable,
  resolveBrowserPairing,
  type BrowserPairingOption,
} from './browser-pairing'

const LAN_ADDRESS: DirectAddress = { host: '192.168.1.8', port: 47821 }
const SECOND_LAN_ADDRESS: DirectAddress = { host: 'fd3c:9a1e:5b20::8', port: 47821 }

const PAYLOAD: PairingPayload = {
  version: PAIRING_VERSION,
  hostKey: Uint8Array.from({ length: 32 }, (_, index) => index + 1),
  secret: Uint8Array.from({ length: 32 }, (_, index) => 255 - index),
  addresses: [LAN_ADDRESS, SECOND_LAN_ADDRESS],
  relay: { id: 'aeiscmkbkfqxdamrugy4dupb6e', urls: ['https://relay.example.com'] },
}

function mustBrowserLink(address: DirectAddress, payload: PairingPayload): string {
  const link = browserPairingLink(address, payload)
  if (!link) throw new Error(`Expected browser link for ${address.host}:${address.port}`)
  return link
}

const APP_LINK = pairingLink(PAYLOAD)
const LAN_OPTION: BrowserPairingOption = {
  address: '192.168.1.8:47821',
  link: mustBrowserLink(LAN_ADDRESS, PAYLOAD),
}
const SECOND_LAN_OPTION: BrowserPairingOption = {
  address: '[fd3c:9a1e:5b20::8]:47821',
  link: mustBrowserLink(SECOND_LAN_ADDRESS, PAYLOAD),
}
const OWN_RELAY_OPTION: BrowserPairingOption = {
  address: 'relay.example.com',
  link: `https://relay.example.com${BROWSER_PAIRING_PATH}#${encodePairing(PAYLOAD)}`,
  relay: true,
}
const HOSTED_OPTION: BrowserPairingOption = {
  address: new URL(HOSTED_WEB_URL).host,
  link: `${HOSTED_WEB_URL}${BROWSER_PAIRING_PATH}#${encodePairing(PAYLOAD)}`,
}

describe('isDirectWebAvailable', () => {
  it('returns false when LAN HTTP web client is off in settings', () => {
    expect(isDirectWebAvailable(false)).toBe(false)
    expect(
      isDirectWebAvailable(false, { state: 'listening', port: 47821, addresses: [LAN_ADDRESS] }),
    ).toBe(false)
  })

  it('returns true when enabled and direct listener is listening or not yet loaded', () => {
    expect(isDirectWebAvailable(true)).toBe(true)
    expect(isDirectWebAvailable(true, null)).toBe(true)
    expect(
      isDirectWebAvailable(true, { state: 'listening', port: 47821, addresses: [LAN_ADDRESS] }),
    ).toBe(true)
  })

  it('returns false when enabled in settings but direct listener is off or failed', () => {
    expect(isDirectWebAvailable(true, { state: 'off' })).toBe(false)
    expect(
      isDirectWebAvailable(true, { state: 'failed', port: 47821, reason: 'port_in_use' }),
    ).toBe(false)
  })
})

describe('resolveBrowserPairing', () => {
  it('shows Browser on desktop with LAN links when LAN web client has reachable addresses', () => {
    const result = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [LAN_OPTION, SECOND_LAN_OPTION],
      selectedTarget: 'browser',
      chosenAddress: SECOND_LAN_OPTION.address,
    })
    expect(result.showBrowserPairing).toBe(true)
    expect(result.target).toBe('browser')
    expect(result.browserUnavailable).toBe(false)
    expect(result.browser).toEqual(SECOND_LAN_OPTION)
    expect(result.link).toBe(SECOND_LAN_OPTION.link)
    expect(result.link?.startsWith('http://[fd3c:9a1e:5b20::8]:47821/pair#')).toBe(true)
  })

  it('hides Browser on desktop when no usable browser link is available', () => {
    const result = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [],
      selectedTarget: 'app',
      chosenAddress: null,
    })
    expect(result.showBrowserPairing).toBe(false)
    expect(result.target).toBe('app')
    expect(result.browsers).toEqual([])
    expect(result.browser).toBeNull()
    expect(result.browserUnavailable).toBe(false)
    expect(result.link).toBe(APP_LINK)
  })

  it('falls back to App and hides Browser when web client is turned off while Browser is selected', () => {
    const result = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [],
      selectedTarget: 'browser',
      chosenAddress: LAN_OPTION.address,
    })
    expect(result.showBrowserPairing).toBe(false)
    expect(result.target).toBe('app')
    expect(result.browser).toBeNull()
    expect(result.browserUnavailable).toBe(false)
    expect(result.link).toBe(APP_LINK)
  })

  it('never exposes the unlaunched hosted web URL when hostedWebApp is false', () => {
    const hostedOnly = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [HOSTED_OPTION],
      selectedTarget: 'browser',
      chosenAddress: HOSTED_OPTION.address,
    })
    expect(hostedOnly.showBrowserPairing).toBe(false)
    expect(hostedOnly.browsers).toEqual([])
    expect(hostedOnly.target).toBe('app')
    expect(hostedOnly.link).toBe(APP_LINK)

    const mixed = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [HOSTED_OPTION, LAN_OPTION],
      selectedTarget: 'browser',
      chosenAddress: HOSTED_OPTION.address,
    })
    expect(mixed.showBrowserPairing).toBe(true)
    expect(mixed.browsers).toEqual([LAN_OPTION])
    expect(mixed.link).toBe(LAN_OPTION.link)
    expect(mixed.link).not.toContain(HOSTED_WEB_URL)
  })

  it('shows Browser on desktop when a self-hosted relay serves the web client', () => {
    const result = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [OWN_RELAY_OPTION],
      selectedTarget: 'browser',
      chosenAddress: null,
    })
    expect(result.showBrowserPairing).toBe(true)
    expect(result.target).toBe('browser')
    expect(result.link).toBe(OWN_RELAY_OPTION.link)
  })

  it('preserves web client and hosted web app behavior including browserUnavailable', () => {
    const webUnavailable = resolveBrowserPairing({
      isWeb: true,
      hostedWebApp: false,
      appLink: APP_LINK,
      browsers: [],
      selectedTarget: 'browser',
      chosenAddress: null,
    })
    expect(webUnavailable.showBrowserPairing).toBe(true)
    expect(webUnavailable.target).toBe('browser')
    expect(webUnavailable.browserUnavailable).toBe(true)
    expect(webUnavailable.link).toBeNull()

    const hostedLive = resolveBrowserPairing({
      isWeb: false,
      hostedWebApp: true,
      appLink: APP_LINK,
      browsers: [HOSTED_OPTION],
      selectedTarget: 'browser',
      chosenAddress: null,
    })
    expect(hostedLive.showBrowserPairing).toBe(true)
    expect(hostedLive.link).toBe(HOSTED_OPTION.link)
  })
})
