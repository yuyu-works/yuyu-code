export const MARKET_KEY_FILE: string
export const MARKET_KEY_MODULE: string

export function parseMarketPublicKeyRaw(
  raw: unknown,
  options?: { fixtureKey?: string | null },
): string | null

export function checkMarketKey(options?: {
  root?: string
  allowLegacyUnkeyed?: boolean
}): string | null
