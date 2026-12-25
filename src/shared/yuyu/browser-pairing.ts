// Rules for when Add device offers browser pairing and which link it displays.

import type { DirectStatus } from '../host-control'
import { HOSTED_WEB_URL } from '../remote/pairing'
import { HOSTED_WEB_APP } from './features'

export type PairingTarget = 'app' | 'browser'

export interface BrowserPairingOption {
  address: string
  link: string
  relay?: true
}

export interface BrowserPairingInput {
  isWeb: boolean
  hostedWebApp?: boolean
  appLink: string | null
  browsers: readonly BrowserPairingOption[]
  selectedTarget: PairingTarget
  chosenAddress: string | null
}

export interface BrowserPairingResolution {
  showBrowserPairing: boolean
  target: PairingTarget
  browsers: readonly BrowserPairingOption[]
  browser: BrowserPairingOption | null
  browserUnavailable: boolean
  link: string | null
}

const HOSTED_WEB_ORIGIN = URL.parse(HOSTED_WEB_URL)?.origin ?? null

export function isHostedWebPairingLink(link: string): boolean {
  if (!HOSTED_WEB_ORIGIN) return false
  return URL.parse(link)?.origin === HOSTED_WEB_ORIGIN
}

/**
 * Whether the host's cleartext LAN HTTP web client can actually be reached: enabled in settings
 * and not reported as off or failed by the remote host.
 */
export function isDirectWebAvailable(
  directWeb: boolean,
  directStatus?: DirectStatus | null,
): boolean {
  if (!directWeb) return false
  return directStatus == null || directStatus.state === 'listening'
}

/**
 * Decides whether Add device shows the Browser target, which target stays active, and which
 * pairing link and QR payload are displayed. Desktop shows Browser pairing whenever the hosted
 * web app is live or at least one reachable browser link (such as the LAN HTTP web client or a
 * self-hosted relay serving web) exists, and drops back to App when those links disappear.
 */
export function resolveBrowserPairing({
  isWeb,
  hostedWebApp = HOSTED_WEB_APP,
  appLink,
  browsers: candidates,
  selectedTarget,
  chosenAddress,
}: BrowserPairingInput): BrowserPairingResolution {
  const allowed = hostedWebApp
    ? candidates
    : candidates.filter((entry) => !isHostedWebPairingLink(entry.link))
  const showBrowserPairing = isWeb || hostedWebApp || allowed.length > 0
  const browsers = showBrowserPairing ? allowed : []
  const target: PairingTarget = showBrowserPairing ? selectedTarget : 'app'
  const browser = browsers.find((entry) => entry.address === chosenAddress) ?? browsers[0] ?? null
  const browserUnavailable = target === 'browser' && appLink !== null && browsers.length === 0
  const link = target === 'browser' ? (browser?.link ?? null) : appLink
  return { showBrowserPairing, target, browsers, browser, browserUnavailable, link }
}
