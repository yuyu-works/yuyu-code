// Decision helpers for `sessions.setProvider` recovery on failed/auth_required sessions so
// switching models or providers after a failed custom-provider launch clears `live.failure`
// instead of wedging in `failed: busy` / `session held`.

import { decodeProviderModelChoice, encodeProviderModelChoice } from '@shared/agent-providers'
import { harnessOf, type AgentId } from '@shared/agents'
import type { ConfigOption, SessionProviderView, SessionStatus } from '@shared/thread'
import { managedProviderKey, stripManagedProviderPrefix } from '../providers/backup'
import type { AgentProviderManager } from '../providers/manager'
import type { SessionRecord } from '../storage'
import { modelOf } from './usage-values'

export interface RecoverWithProviderInput {
  status: SessionStatus
  prev: SessionProviderView | null
  next: SessionProviderView | null
  danglingProvider: boolean
  sameProtocol: boolean
  hasTurns: boolean
  canRecoverCodexOfficial: boolean
  isProviderHandoffWhileRunning: boolean
}

/** Older bindings can omit the wire protocol. Do not reuse a session across a known change. */
function compatibleProvider(prev: SessionProviderView, next: SessionProviderView): boolean {
  return (
    prev.providerId === next.providerId &&
    (!prev.protocol || !next.protocol || prev.protocol === next.protocol)
  )
}

/** Allow a failed launch to retry on a compatible model without bypassing provider handoff. */
export function canRecoverSessionWithProvider(input: RecoverWithProviderInput): boolean {
  const {
    status,
    prev,
    next,
    danglingProvider,
    sameProtocol,
    hasTurns,
    canRecoverCodexOfficial,
    isProviderHandoffWhileRunning,
  } = input
  if (status !== 'failed' && status !== 'auth_required') return false
  if (danglingProvider) return true
  const providerChanged = (prev?.providerId ?? null) !== (next?.providerId ?? null)
  if (hasTurns && !sameProtocol && isProviderHandoffWhileRunning) return false
  if (prev && next && !providerChanged) {
    return compatibleProvider(prev, next) && (status === 'failed' || prev.model !== next.model)
  }
  return providerChanged || canRecoverCodexOfficial
}

/**
 * Whether a same-provider `applyProviderSwitch` on a `failed` or `auth_required` session should
 * detach any stale connection, clear `live.failure`, and transition back to `closed` so the
 * session is no longer held in a failed state for subsequent sends or retries.
 */
export function shouldResetStoppedSameProviderSwitch(input: {
  status: SessionStatus
  prev: SessionProviderView | null
  provider: SessionProviderView | null
  hasConnection: boolean
  isCodexProviderFailure: boolean
}): boolean {
  if (input.status !== 'failed' && input.status !== 'auth_required') return false
  if (input.provider !== null) {
    return input.prev !== null && compatibleProvider(input.prev, input.provider)
  }
  return !input.hasConnection && input.isCodexProviderFailure
}

/**
 * Returns the canonical `kettu-provider:<id>/<bareModel>` value to expose for a session in
 * `workflowOptions`, stripping any stale `kettu_<slug>/` prefix from `record.provider.model`
 * and recovering a raw synthetic `kettu_<slug>/<model>` left in `rawConfig`/`record.model`.
 */
export function encodedWorkflowProviderChoice(
  record: Pick<SessionRecord, 'agentId' | 'provider' | 'model' | 'explicitOfficial'>,
  rawConfig: readonly ConfigOption[],
  agentProviders?: Pick<AgentProviderManager, 'resolveManagedModelKeySync'>,
): string | null {
  if (record.provider) {
    const bare = stripManagedProviderPrefix(record.provider.providerId, record.provider.model)
    return encodeProviderModelChoice(record.provider.providerId, bare)
  }
  if (record.explicitOfficial) return null
  const modelOpt = rawConfig.find(
    (option) => option.category === 'model' && option.type === 'select',
  )
  const raw = typeof modelOpt?.value === 'string' ? modelOpt.value : (record.model ?? '')
  if (!raw.trim()) return null
  const matched = agentProviders?.resolveManagedModelKeySync?.(record.agentId, raw)
  return matched ? encodeProviderModelChoice(matched.providerId, matched.model) : null
}

/**
 * Normalizes a runtime `session.config` model option value into the bare provider model ID for a
 * provider-backed session, returning `null` when empty, a placeholder sentinel (such as Claude
 * Code's `'default'`), or explicitly prefixed with another provider namespace.
 */
export function providerModelFromConfig(
  record: Pick<SessionRecord, 'agentId' | 'provider'>,
  config: readonly ConfigOption[],
): string | null {
  const provider = record.provider
  if (!provider) return null
  const raw = modelOf(config)?.trim() ?? ''
  if (!raw) return null
  const decoded = decodeProviderModelChoice(raw)
  if (decoded) {
    return decoded.providerId === provider.providerId
      ? stripManagedProviderPrefix(provider.providerId, decoded.modelId)
      : null
  }
  const harness = harnessOf(record.agentId)
  if (harness === 'claude-code' && raw === 'default') return null
  if (harness === 'opencode' || harness === 'pi' || harness === 'omp') {
    const prefix = `${managedProviderKey(provider.providerId)}/`
    if (raw.startsWith(prefix)) {
      const bare = raw.slice(prefix.length).trim()
      return bare || null
    }
    if (
      harness === 'omp' &&
      raw === stripManagedProviderPrefix(provider.providerId, provider.model)
    ) {
      return raw
    }
    if (raw.includes('/')) return null
  }
  if (harness === 'deepseek') {
    const prefix = `${managedProviderKey(provider.providerId)}/`
    if (raw.startsWith(prefix)) {
      const bare = raw.slice(prefix.length).trim()
      return bare || null
    }
  }
  return raw
}

/**
 * Extracts an encoded (`kettu-provider:*`) or synthetic (`kettu_<slug>/*`) provider target and
 * any bare model value from start options while normalizing those option values in place.
 */
export function extractStartProviderModel(
  agentId: AgentId,
  modelOptionIds: Iterable<string>,
  cleanOptions: Record<string, string | boolean>,
  agentProviders?: Pick<AgentProviderManager, 'resolveManagedModelKeySync'>,
): { decodedFromOption: SessionProviderView | null; bareModelFromOption: string | null } {
  let decodedFromOption: SessionProviderView | null = null
  let bareModelFromOption: string | null = null
  for (const modelId of modelOptionIds) {
    const raw = cleanOptions[modelId]
    if (typeof raw !== 'string') continue
    const decoded = decodeProviderModelChoice(raw)
    if (decoded) {
      const model = stripManagedProviderPrefix(decoded.providerId, decoded.modelId)
      decodedFromOption ??= { providerId: decoded.providerId, model }
      cleanOptions[modelId] = model
      continue
    }
    const managed = agentProviders?.resolveManagedModelKeySync?.(agentId, raw)
    if (managed) {
      decodedFromOption ??= managed
      cleanOptions[modelId] = managed.model
      continue
    }
    const trimmed = raw.trim()
    if (trimmed) bareModelFromOption ??= trimmed
  }
  return { decodedFromOption, bareModelFromOption }
}
