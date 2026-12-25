// The address of one Marketplace listing: its page on the web and its app link (`yuyu://` or
// `kettu://`) name it with the same two forms, `@<handle>/<slug>` and, for a listing only people
// with the link can see, `s/<code>`.
// Security invariant: an app link comes from a web page, so it opens a listing's page and nothing
// else. It carries no version, source or wish to install, and any other form of it is ignored.

import { ACCOUNT_URL, URL_SCHEME } from './yuyu/brand'

/** `@<handle>/<slug>` or `s/<code>`, as `marketplaceAddress` let it through. */
export type MarketplaceAddress = string

const NAME = '[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?'
const ADDRESS = new RegExp(`^(?:@${NAME}/${NAME}|s/[0-9A-Za-z]{10,32})$`)
const APP_PREFIX = `${URL_SCHEME}://marketplace/`
const APP_PREFIXES = [`${URL_SCHEME}://marketplace/`, 'kettu://marketplace/'] as const
const WEB_PREFIX = `${ACCOUNT_URL}/marketplace/`

/** The address `value` is, compared as written: nothing is trimmed, decoded or put in lower case. */
export function marketplaceAddress(value: unknown): MarketplaceAddress | null {
  return typeof value === 'string' && ADDRESS.test(value) ? value : null
}

/** The listing an app link opens; null for a link of any other form. */
export function parseMarketplaceLink(raw: string): MarketplaceAddress | null {
  for (const prefix of APP_PREFIXES) {
    if (raw.startsWith(prefix)) return marketplaceAddress(raw.slice(prefix.length))
  }
  return null
}

/** The app link for a listing, using this product's URL scheme. */
export function marketplaceAppLink(address: MarketplaceAddress): string {
  return `${APP_PREFIX}${address}`
}

/**
 * The listing's web page as the service gave it, once it is known to be one; null without one, from
 * a service that has none, or for any other address, so nothing else is ever shown or copied.
 */
export function marketplaceShareUrl(value: unknown): string | null {
  return typeof value === 'string' &&
    value.startsWith(WEB_PREFIX) &&
    marketplaceAddress(value.slice(WEB_PREFIX.length)) !== null
    ? value
    : null
}

/** The web page of the listing an app link named, which the link was opened from. */
export function marketplaceWebPage(address: MarketplaceAddress): string {
  return `${WEB_PREFIX}${address}`
}
