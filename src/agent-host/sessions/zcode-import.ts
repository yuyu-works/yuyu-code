// Resolves Kettu-managed Model Provider inheritance for imported ZCode sessions so imported
// sessions do not fail with `Select a model before sending a message` when ZCode is configured
// to run through a Kettu Model Provider or lacks a native sign-in/default model.

import type { AgentStatus } from '@shared/agent-host'
import { resolveProviderRoute, routedModel } from '@shared/agent-providers'
import { harnessOf, type AgentId } from '@shared/agents'
import { offeredProviderModels } from '@shared/providers'
import type { SessionProviderView } from '@shared/thread'
import { defaultProviderModel } from '@shared/yuyu/model-order'
import type { AgentProviderManager } from '../providers/manager'
import type { SessionRecord } from '../storage'

interface ZCodeImportDeps {
  agents: { status(agentId: AgentId): Pick<AgentStatus, 'isDefault' | 'signIn' | 'account'> }
  agentProviders?: Pick<
    AgentProviderManager,
    | 'getConfig'
    | 'library'
    | 'isProviderClearedSync'
    | 'pickUsableBindingSync'
    | 'resolveBoundProviderForModelSync'
    | 'canPassThroughBareModelSync'
  >
}

/**
 * Picks the Kettu Model Provider a newly imported or previously imported ZCode session should
 * inherit when no explicit provider is recorded on the session:
 * - explicit agent default provider (`defaultSelection.kind === 'provider'`),
 * - `officialDisabled` with a bound provider, or
 * - missing native ZCode sign-in with a usable bound provider.
 */
export function resolveImportedZCodeProvider(
  deps: ZCodeImportDeps,
  agentId: AgentId,
  preferredModel?: string | null,
): SessionProviderView | null {
  if (harnessOf(agentId) !== 'zcode') return null
  const agentProviders = deps.agentProviders
  if (!agentProviders) return null
  const cfg = agentProviders.getConfig(agentId)
  if (!cfg || cfg.bindings.length === 0) return null

  const def = cfg.defaultSelection
  if (def?.kind === 'official') return null
  if (!def && cfg.officialDisabled !== true) {
    const status = deps.agents.status(agentId)
    const missingNativeSignIn =
      status.signIn === 'required' ||
      status.account?.kind === 'none' ||
      (status.isDefault === false && status.signIn !== 'signed-in' && status.account === null)
    if (!missingNativeSignIn) return null
  }

  // yuyu: An old automatic binding or a stale default is not a choice to send history there.
  const library = agentProviders.library
  const picked = def ?? agentProviders.pickUsableBindingSync(agentId)
  if (!picked) return null
  const selected = cfg.bindings.filter(
    (binding) => !binding.auto && !agentProviders.isProviderClearedSync?.(binding.providerId),
  )
  const chosen = selected.find((binding) => binding.providerId === picked.providerId)
  const candidates = chosen ? [chosen] : []
  // A routable provider can have no model left. Never switch away from an explicit default.
  if (!def && library?.getProviderSync) {
    candidates.push(...selected.filter((binding) => binding !== chosen))
  }

  const bare = preferredModel?.trim() || ''
  for (const binding of candidates) {
    const { providerId } = binding
    const provider = library?.getProviderSync?.(providerId)
    if (library?.getProviderSync && !provider) continue
    const offered = provider && offeredProviderModels(provider)
    if (bare) {
      const matched = agentProviders.resolveBoundProviderForModelSync(agentId, bare, providerId)
      if (
        matched?.providerId === providerId &&
        (!offered || offered.some((m) => m.id === matched.model))
      ) {
        return matched
      }
      if (agentProviders.canPassThroughBareModelSync(agentId, providerId)) {
        return { providerId, model: bare }
      }
    }
    let model = (binding === chosen && picked.model?.trim()) || binding.mainModel?.trim() || ''
    if (provider && offered) {
      // Keep a custom model named by the user even when it has no catalog entry.
      const listed = provider.models.some((m) => m.id === model)
      if (!model || (listed && !offered.some((m) => m.id === model))) {
        model = defaultProviderModel('zcode', offered)
      }
      const route = resolveProviderRoute(agentId, provider, binding, routedModel(provider, model))
      if (route.kind === 'unavailable') continue
    }
    if (model) return { providerId, model }
  }
  return null
}

/**
 * Applies a fallback Kettu Model Provider onto an already-imported ZCode session record that
 * lacks `record.provider` and `record.explicitOfficial`. Returns true when `record` changed.
 */
export function applyImportedZCodeProviderFallback(
  deps: ZCodeImportDeps,
  record: SessionRecord,
): boolean {
  if (harnessOf(record.agentId) !== 'zcode') return false
  if (!record.imported || record.provider || record.explicitOfficial) return false
  const fallback = resolveImportedZCodeProvider(
    deps,
    record.agentId,
    zcodeAttachInitialModel(record),
  )
  if (!fallback) return false
  record.provider = fallback
  if (fallback.model) record.model = fallback.model
  return true
}

/** Returns the preferred native ZCode model recorded on `record` when not using a Kettu provider. */
export function zcodeAttachInitialModel(
  record: Pick<SessionRecord, 'agentId' | 'provider' | 'config' | 'model'>,
): string | undefined {
  if (harnessOf(record.agentId) !== 'zcode' || record.provider) return undefined
  const fromConfig = typeof record.config?.model === 'string' ? record.config.model.trim() : ''
  return fromConfig || record.model?.trim() || undefined
}
