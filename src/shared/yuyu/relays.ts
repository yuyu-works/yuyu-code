// Which relays a main relay of the project's vouches for. Kettu's rule (`trustedRelay` in
// src/shared/remote/relay.ts) takes every host under the main relay's parent domain; ours share
// theirs, anzhiyu.com, with other sites, which must not get the account's token.

import { SHARED_DOMAIN } from './brand'

/**
 * For a main relay on SHARED_DOMAIN, whether it vouches for `host`: the hosts under its name, as
 * `hk.yuyu-code-relay.anzhiyu.com`, and those named after it beside it, as
 * `yuyu-code-relay-hk.anzhiyu.com`. Null for a main relay elsewhere, which Kettu's rule takes.
 * Both are hostnames as a URL gives them, lowercased.
 */
export function sharedDomainVouches(host: string, main: string): boolean | null {
  const [name = '', ...rest] = main.split('.')
  const parent = rest.join('.')
  if (parent.replace(/\.$/, '') !== SHARED_DOMAIN) return null
  if (host.endsWith(`.${main}`)) return true
  const [first = '', ...others] = host.split('.')
  return (
    first.length > name.length + 1 && first.startsWith(`${name}-`) && others.join('.') === parent
  )
}

/**
 * What a relay calls itself in its answer to `GET /v1`: the project's relays say yuyu, and Kettu's
 * own relay program, which people may run for themselves, says kettu. Clients take either.
 */
export const RELAY_NAMES = ['yuyu', 'kettu'] as const

export type RelayName = (typeof RELAY_NAMES)[number]

export const isRelayName = (value: unknown): value is RelayName =>
  (RELAY_NAMES as readonly unknown[]).includes(value)
