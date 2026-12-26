// The model provider a session runs on: which one goes along to another agent, and the thread's
// line where it changes.

import type { RetrySwitchAgentParams } from '@shared/agent-host'
import {
  decodeProviderModelChoice,
  resolveProviderRoute,
  routedModel,
  routeUpstreamProtocol,
} from '@shared/agent-providers'
import type { ProviderProtocol } from '@shared/providers'
import {
  harnessOf,
  type AgentId,
  type Patch,
  type SessionProviderView,
  type ThreadState,
} from '@shared/thread'
import { defaultProviderModel } from '@shared/yuyu/model-order'
import { t } from '../i18n'
import type { AgentProviderManager } from '../providers/manager'
import type { SessionRecord } from '../storage'
import { agentEntryBefore } from '../artifacts/entries'

type Providers = Partial<
  Pick<AgentProviderManager, 'getConfig' | 'library' | 'resolveBoundProviderForModelSync'>
>

export type SwitchTarget = 'agentId' | 'options' | 'provider'

export interface SwitchProvider {
  provider: SessionProviderView | null | undefined
  explicitModel?: string
}

/** Resolve the user's choice before filling in a provider from the current session. */
export function switchProvider(
  providers: Providers | undefined,
  record: Pick<SessionRecord, 'agentId' | 'provider'>,
  to: Pick<RetrySwitchAgentParams, SwitchTarget>,
  modelIds: ReadonlySet<string>,
  inherit = true,
): SwitchProvider {
  const { agentId, options = {}, provider } = to
  const current = record.provider
  // The composer also sends the current provider and model when only the agent changed.
  const carried =
    provider && provider.providerId === current?.providerId && provider.model === current.model
  const named = carried ? undefined : provider?.model.trim() || undefined
  for (const id of modelIds) {
    const raw = options[id]
    if (typeof raw !== 'string') continue
    const model = (decodeProviderModelChoice(raw)?.modelId ?? raw).trim()
    if (model) return { provider, explicitModel: named ?? model }
  }
  if (!inherit || provider !== undefined || !current || agentId === record.agentId) {
    return { provider, explicitModel: named }
  }
  if (Object.keys(options).some((id) => modelIds.has(id))) return { provider }
  const { providerId, model } = current
  const usable = providers?.resolveBoundProviderForModelSync?.(agentId, model, providerId)
  return { provider: usable?.providerId === providerId ? usable : undefined }
}

export function providerName(
  providers: Providers | undefined,
  provider: SessionProviderView | null,
): string | null {
  if (!provider) return null
  const { providerId } = provider
  return providers?.library?.getProviderSync?.(providerId)?.name ?? providerId
}

/**
 * The line for a change to `provider`, called `name`; null is the agent's own sign-in, and `name`
 * the agent's. Changes without a message between them share one line, which names the last.
 */
export function providerLine(
  thread: ThreadState,
  id: string,
  provider: SessionProviderView | null,
  name: string,
): Patch {
  const title = provider
    ? t('notice.providerChanged.provider', { provider: name })
    : t('notice.providerChanged.own', { agent: name })
  const runsOn = { providerId: provider?.providerId ?? null }
  const lastId = thread.order.at(-1)
  const last = lastId === undefined ? undefined : thread.byId[lastId]
  if (last?.kind === 'notice' && last.runsOn) {
    return { op: 'entry.update', id: last.id, changes: { title, runsOn } }
  }
  const after = agentEntryBefore(thread)
  return {
    op: 'entry.add',
    entry: { kind: 'notice', id, severity: 'info', title, runsOn, after },
  }
}

/** Resolves the current upstream protocol of a target provider from live settings. */
function targetProtocolOf(
  providers: Providers | undefined,
  agentId: AgentId,
  view: SessionProviderView,
): ProviderProtocol | null {
  const libraryProvider = providers?.library?.getProviderSync?.(view.providerId)
  if (!libraryProvider) return null
  const binding = providers
    ?.getConfig?.(agentId)
    ?.bindings.find((b) => b.providerId === view.providerId)
  const model =
    view.model?.trim() ||
    binding?.mainModel?.trim() ||
    defaultProviderModel(harnessOf(agentId), libraryProvider.models)
  return routeUpstreamProtocol(
    resolveProviderRoute(
      harnessOf(agentId),
      libraryProvider,
      binding,
      routedModel(libraryProvider, model),
    ),
  )
}

/** Whether an earlier native session ran under the same provider and upstream protocol as target. */
export function sameEarlierProvider(
  providers: Providers | undefined,
  agentId: AgentId,
  recorded: SessionProviderView | null,
  target: SessionProviderView | null,
): boolean {
  if (recorded === null && target === null) return true
  if (recorded === null || target === null) return false
  if (recorded.providerId !== target.providerId) return false
  const recordedProtocol = recorded.protocol ?? null
  if (recordedProtocol === null) return false
  const targetProtocol = targetProtocolOf(providers, agentId, target)
  if (targetProtocol === null) return false
  return recordedProtocol === targetProtocol
}
