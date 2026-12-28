import type {
  MarketAccount,
  MarketCall,
  MarketCallAnswer,
  MarketMine,
} from '@shared/market-publish'
import { canPublish } from '@shared/yuyu/features'
import { t } from '../i18n'
import { runMarketCall, type MarketCallsDeps } from '../market-api'

const PUBLISHING_CALLS = new Set<MarketCall['kind']>([
  'publisher',
  'set-publisher',
  'mine',
  'publish',
  'update',
  'text',
  'screenshot',
  'withdraw',
  'delete',
])

function refusal() {
  return {
    code: 'refused',
    status: null,
    message: t('market.failure.publishingOff'),
  } as const
}

/** Main and the daemon enforce the same grant for the window, agent tools and paired devices. */
export async function guardedMarketCall(
  call: MarketCall,
  deps: MarketCallsDeps & { account(): MarketAccount | null; revokePublishing(): void },
): Promise<MarketCallAnswer> {
  if (
    call.kind === 'people' ||
    (call.kind === 'directory' && (call.listingKind === 'card' || call.sort === 'tips')) ||
    ('manifest' in call && call.manifest.kind === 'card')
  ) {
    return { error: refusal() }
  }
  if (!PUBLISHING_CALLS.has(call.kind)) return runMarketCall(call, deps)
  const account = deps.account()
  if (!account || !canPublish(account)) {
    // The directory asks for personal listings alongside its first public page.
    if (call.kind === 'mine') {
      const mine: MarketMine = { publisher: null, listings: [], storage: { bytes: 0, limit: 0 } }
      return { result: mine }
    }
    return { error: refusal() }
  }
  const answer = await runMarketCall(call, {
    ...deps,
    // Refreshing a token and encoding a package both yield before dispatch. Check retries too.
    fetch: (url, init) => {
      const current = deps.account()
      if (current?.email !== account.email || !canPublish(current)) {
        const denied = refusal()
        return Promise.resolve(
          Response.json({ error: denied.code, message: denied.message }, { status: 403 }),
        )
      }
      return deps.fetch(url, init)
    },
  })
  if (
    'error' in answer &&
    answer.error.code === 'publishing_disabled' &&
    deps.account()?.email === account.email
  ) {
    deps.revokePublishing()
  }
  return answer
}
