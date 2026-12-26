import { YUYU_WEBHOOK_NAMES_FEATURE } from './features'

function names(brand: 'Yuyu' | 'Kettu') {
  return {
    key: `X-${brand}-Key`,
    timestamp: `X-${brand}-Timestamp`,
    signature: `X-${brand}-Signature`,
    delivery: `X-${brand}-Delivery`,
    token: `X-${brand}-Token`,
    keyParam: `${brand.toLowerCase()}_key`,
    tokenParam: `${brand.toLowerCase()}_token`,
  } as const
}

export const YUYU_WEBHOOK_NAMES = names('Yuyu')
const LEGACY_WEBHOOK_NAMES = names('Kettu')
export type WebhookNames = typeof YUYU_WEBHOOK_NAMES

/** The web client's primary computer is remote too, even though it has no host id. */
export function webhookNamesFor(
  local: boolean,
  connection?: { state: string; features?: readonly string[] },
): WebhookNames {
  return local ||
    (connection?.state === 'online' && connection.features?.includes(YUYU_WEBHOOK_NAMES_FEATURE))
    ? YUYU_WEBHOOK_NAMES
    : LEGACY_WEBHOOK_NAMES
}
