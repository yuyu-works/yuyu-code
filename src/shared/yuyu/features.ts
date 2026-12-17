import type { MarketAccount } from '../market-publish'

/** Older hosts and accounts whose capabilities could not be read never grant publishing. */
export function canPublish(account: MarketAccount | null | undefined): boolean {
  return account?.publishing === true
}

/** Show browser pairing and the hosted web client in desktop onboarding once it is live. */
export const HOSTED_WEB_APP: boolean = false

/** Workspace sync across all backends, including private relays and plugins. */
export const CLOUD_SYNC: boolean = false

/** Hosted services. Keep self-hosted alternatives available independently. */
export const CLOUD_SHARING: boolean = false
export const PRO_RELAY: boolean = false
export const BETA_VERIFICATION: boolean = false
export const ACCOUNT_POINTS: boolean = false
export const PAID_PLANS: boolean = false
export const ACCOUNT_EXPORT: boolean = false
