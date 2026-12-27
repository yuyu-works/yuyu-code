// What requests reach a model provider with: the address, the way they sign in, the key and the
// user's headers. Told apart by a print that gives none of it away and that means nothing after
// this run, so it is only for memory and never for a file or the log.

import { createHmac, randomBytes } from 'node:crypto'
import type { ModelProvider, ProviderProtocol } from '@shared/providers'

/** What an agent's session was given to reach its provider with. */
export interface ProviderAccess {
  protocol: ProviderProtocol
  print: string
}

const SALT = randomBytes(32)

export function providerAccess(
  provider: Pick<ModelProvider, 'endpoints' | 'authKind' | 'headers'>,
  protocol: ProviderProtocol,
  apiKey: string | null,
): ProviderAccess {
  const { endpoints, authKind, headers } = provider
  // Only Gemini gets the key with authentication off.
  const key = authKind === 'none' && protocol !== 'gemini' ? null : apiKey
  const sent = Object.entries(headers).sort(([a], [b]) => (a < b ? -1 : 1))
  const access = JSON.stringify([endpoints[protocol] ?? null, authKind, key, sent])
  return { protocol, print: createHmac('sha256', SALT).update(access).digest('base64') }
}
