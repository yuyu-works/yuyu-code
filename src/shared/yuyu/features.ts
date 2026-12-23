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

/** Show browser pairing and the hosted web client in desktop onboarding once it is live. */
export const HOSTED_WEB_APP: boolean = false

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
export const ACCOUNT_POINTS: boolean = false
export const PAID_PLANS: boolean = false
export const ACCOUNT_EXPORT: boolean = false

/** Company servers, certificate verification, and team invites; kept off until backend release. */
export const TEAM_INSTANCES: boolean = false
/** Tasks in a team's projects. They need TEAM_INSTANCES too. */
export const TEAM_TASKS: boolean = false

/**
 * Personal Agent Phase 1 (`personal-agent-v1`): one switch for the local AgentHost, RemoteServer's
 * welcome features, main's HostsStatus.self and clients. Off, a host refuses its requests and names
 * no such feature, so every client, phones included, shows Bots as before.
 */
export const PERSONAL_AGENT_V1: boolean = true
