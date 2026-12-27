// What keeps a provider from working, in two words, and what to do about it. The provider list, the
// agents' pages and the model menu say it alike.

import { needsHeldKey, type ModelProvider } from '@shared/providers'
import { providerErrorKindOf } from './helpers'

export type ProviderFix =
  'changeKey' | 'confirmKey' | 'setKey' | 'editEndpoints' | 'topUp' | 'retry'

export type ProviderProblemKind =
  | 'keyHeld'
  | 'headersHeld'
  | 'keyUnconfirmed'
  | 'keyInvalid'
  | 'regionBlocked'
  | 'outOfBalance'
  | 'rateLimited'
  | 'notRunning'
  | 'unreachable'
  | 'failed'

export interface ProviderProblem {
  kind: ProviderProblemKind
  fix: ProviderFix
}

export function providerProblemLabelKey(kind: ProviderProblemKind) {
  switch (kind) {
    case 'keyHeld':
      return 'providers.list.statusKeyHeld' as const
    case 'headersHeld':
      return 'providers.list.statusHeadersHeld' as const
    case 'keyUnconfirmed':
      return 'providers.problem.keyUnconfirmed' as const
    case 'keyInvalid':
      return 'providers.problem.keyInvalid' as const
    case 'regionBlocked':
      return 'providers.problem.regionBlocked' as const
    case 'outOfBalance':
      return 'providers.problem.outOfBalance' as const
    case 'rateLimited':
      return 'providers.problem.rateLimited' as const
    case 'notRunning':
      return 'providers.problem.notRunning' as const
    case 'unreachable':
      return 'providers.problem.unreachable' as const
    case 'failed':
      return 'providers.problem.failed' as const
  }
}

export function providerFixLabelKey(fix: ProviderFix) {
  switch (fix) {
    case 'setKey':
      return 'providers.detail.connection.setKey' as const
    case 'editEndpoints':
      return 'providers.detail.connection.editEndpoints' as const
    case 'changeKey':
      return 'providers.fix.changeKey' as const
    case 'confirmKey':
      return 'providers.fix.confirmKey' as const
    case 'topUp':
      return 'providers.fix.topUp' as const
    case 'retry':
      return 'providers.fix.retry' as const
  }
}

export function providerProblemOf(
  provider: Pick<ModelProvider, 'status' | 'isLocal' | 'authKind' | 'key'>,
): ProviderProblem | null {
  if (needsHeldKey(provider)) return { kind: 'keyHeld', fix: 'setKey' }
  if (provider.key.headersHeld) return { kind: 'headersHeld', fix: 'editEndpoints' }
  if (provider.key.unconfirmed) return { kind: 'keyUnconfirmed', fix: 'confirmKey' }
  const error = providerErrorKindOf(provider)
  switch (error) {
    case null:
      return null
    case 'auth_invalid':
    case 'auth_forbidden':
      return { kind: 'keyInvalid', fix: 'changeKey' }
    case 'region_blocked':
      return { kind: 'regionBlocked', fix: 'retry' }
    case 'insufficient_balance':
      return { kind: 'outOfBalance', fix: 'topUp' }
    case 'rate_limited':
      return { kind: 'rateLimited', fix: 'retry' }
    case 'not_running':
      return { kind: 'notRunning', fix: 'retry' }
    case 'timeout':
      return { kind: 'unreachable', fix: 'retry' }
    default:
      return provider.status.state === 'unreachable'
        ? { kind: 'unreachable', fix: 'retry' }
        : { kind: 'failed', fix: 'retry' }
  }
}
