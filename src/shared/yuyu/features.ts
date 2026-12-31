import type { MarketAccount } from '../market-publish'
import type { YuyuSharing } from '../sharing'

/** Older hosts and accounts whose capabilities could not be read never grant publishing. */
export function canPublish(account: MarketAccount | null | undefined): boolean {
  return account?.publishing === true
}

/** Whether the host's account can publish pages to the sharing service, as the service last said. */
export function canShare(sharing: YuyuSharing | null | undefined): boolean {
  return sharing?.account != null && sharing.offered === true
}

/** Privacy screen settings, the Remote Desktop button and paired edits to both privacy fields. */
export const PRIVACY_SCREEN: boolean = true

/** Show browser pairing and the hosted web client in desktop onboarding once it is live. */
export const HOSTED_WEB_APP: boolean = false

/** Subscription dates and account actions in desktop Plan limits and agent details. */
export const SUBSCRIPTION_ACCOUNTS: boolean = true

/** Workspace sync across all backends, including private relays and plugins. */
export const CLOUD_SYNC: boolean = true

/** Hosted services. Keep self-hosted alternatives available independently. */
// The sharing service generates access codes until custom codes are supported.
export const CUSTOM_SHARE_CODES: boolean = false
export const CLOUD_SHARING: boolean = true
export const PRO_RELAY: boolean = false
/** Relay nodes other people run and share. Off hides them whole, and only official nodes are used. */
export const SPONSOR_NODES: boolean = true
export const BETA_VERIFICATION: boolean = false
export const ACCOUNT_POINTS: boolean = true
export const PAID_PLANS: boolean = false
export const ACCOUNT_EXPORT: boolean = false

/**
 * What a first publish lists an item with besides its name, one line and about: categories, tags,
 * languages, examples, screenshots, homepage and license. Our service refuses a version that names
 * any of them, and translates nothing, so they stay off until it takes them.
 */
export const LISTING_TEXT: boolean = false

/** Marketplace features whose backend endpoints are not live yet; kept hidden until server support lands. */
export const MARKETPLACE_FEATURED: boolean = false
export const MARKETPLACE_PEOPLE: boolean = false
/** Downloaded or locally authored HTML cards, separate from built-in reply formats. */
export const MARKETPLACE_CARDS: boolean = false
/** Keep template discovery, publishing and host calls off until the directory supports them. */
export const MARKETPLACE_TEMPLATES: boolean = false
/** Bots backed by an account at an external service. */
export const EXTERNAL_BOTS: boolean = false
export const MARKETPLACE_SHARE_LINK: boolean = false
export const MARKETPLACE_REPORT: boolean = false
export const MARKETPLACE_GITHUB_PUBLISH: boolean = false
export const MARKETPLACE_GITHUB_SOURCE: boolean = false
/** Plugin recall list polling; kept off until the cloud /plugin-recalls endpoint is live. */
export const PLUGIN_RECALLS: boolean = false

/**
 * Moving in from Orca, T3 Code and Paseo, which runs a helper downloaded at that time. Off until our
 * own releases carry one; importing Bots from a folder or a zip needs none and stays.
 */
export const WORKBENCH_MIGRATION: boolean = false

/** Ask the official service whether this account has a team workspace. */
export const HOSTED_TEAMS: boolean = true
/** Company servers, certificate verification and company sign-in. */
export const TEAM_INSTANCES: boolean = false
/** Tasks in a team's projects. They need TEAM_INSTANCES too. */
export const TEAM_TASKS: boolean = false

/**
 * Personal Agent Phase 1 (`personal-agent-v1`): one switch for the local AgentHost, RemoteServer's
 * welcome features, main's HostsStatus.self and clients. Off, a host refuses its requests and names
 * no such feature, so every client, phones included, shows Bots as before.
 */
export const PERSONAL_AGENT_V1: boolean = true

/** A receiving host that accepts Yuyu webhook headers and query parameters. */
export const YUYU_WEBHOOK_NAMES_FEATURE = 'yuyu-webhook-names'
