// Starts agent runtime readiness alongside worktree creation without masking worktree errors.

import type { AgentId, ConfigOption, SessionProviderView } from '@shared/thread'
import type { AgentRuntime } from '../agent-manager/deps'
import { preValidateStartValues } from '../agent-options'
import { timeCreateStep } from './create-timing'
import type { SessionManagerDeps } from './deps'

export type PrefetchedRuntime = Promise<
  { ok: true; runtime: AgentRuntime } | { ok: false; error: unknown }
>

export async function prefetchWorktreeRuntime(
  deps: Pick<SessionManagerDeps, 'agents' | 'agentProviders' | 'options'>,
  params: { agentId: AgentId; bot?: unknown; startedBy?: unknown; remoteStartedBy?: unknown },
  projectPath: string,
  resolved: { provider: SessionProviderView | null; options: Record<string, string | boolean> },
  hasPrompt: boolean,
  isDegradedAgy: (config: readonly ConfigOption[]) => boolean,
): Promise<{ externalConfigChanged: boolean; runtime?: PrefetchedRuntime }> {
  const { agentId } = params
  const externalConfigChanged =
    (await deps.agents.syncExternalConfig?.(agentId, projectPath)) === true
  const nonInteractive =
    params.bot !== undefined ||
    params.startedBy !== undefined ||
    params.remoteStartedBy !== undefined
  const cached =
    nonInteractive && hasPrompt && !resolved.provider ? (deps.options?.get(agentId) ?? null) : null
  if (
    cached &&
    !isDegradedAgy(cached.config) &&
    preValidateStartValues(agentId, deps.agents.name(agentId), resolved.options, cached) !== null
  ) {
    return { externalConfigChanged }
  }
  const prep = deps.agentProviders
  const start = (): Promise<AgentRuntime> => {
    try {
      return timeCreateStep('ensureReady', () => deps.agents.ensureReady(agentId))
    } catch (error) {
      return Promise.reject(error)
    }
  }
  const ready =
    prep?.ensureAddedAgentConfig || prep?.ensureOpenCodeProviderCached
      ? (async () => {
          await prep.ensureAddedAgentConfig?.(agentId)
          await prep.ensureOpenCodeProviderCached?.(agentId, resolved.provider)
          return start()
        })()
      : start()
  return {
    externalConfigChanged,
    runtime: ready.then(
      (runtime) => ({ ok: true as const, runtime }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  }
}

export async function resolveRuntime(
  deps: Pick<SessionManagerDeps, 'agents' | 'agentProviders'>,
  agentId: AgentId,
  provider: SessionProviderView | null | undefined,
  prefetched: PrefetchedRuntime | undefined,
  checkCancelled: () => void,
): Promise<AgentRuntime> {
  if (prefetched) {
    const settled = await prefetched
    checkCancelled()
    if (!settled.ok) throw settled.error
    if (!settled.runtime.connection.isClosed) return settled.runtime
  }
  await deps.agentProviders?.ensureAddedAgentConfig?.(agentId)
  await deps.agentProviders?.ensureOpenCodeProviderCached?.(agentId, provider)
  checkCancelled()
  return timeCreateStep('ensureReady', () => deps.agents.ensureReady(agentId))
}
