import { harnessIdOf } from './AgentProviderModels';
import { isHostVersionKnownOlderThan } from '../yuyu/StableVersion';

export { isHostVersionKnownOlderThan };

/** What the model menu shows in the model area when no selectable models are listed. */
export type ModelPickerNoModelsNotice = 'none' | 'agent_managed' | 'update_host';

/** Minimum desktop host version that lists selectable models for OpenClaw. */
export const OPENCLAW_MODELS_MIN_HOST_VERSION: string = '0.2.19';

export interface ModelPickerNoModelsInput {
  hasModels: boolean;
  loading?: boolean;
  online?: boolean;
  signedOut?: boolean;
  officialDisabled?: boolean;
  loadFailed?: boolean;
  agentId: string;
  harnessId?: string;
  hostVersion?: string;
}

/**
 * Resolves whether to display a no-models explanation and which copy to use.
 * Never shows while loading, offline, signed out, when official sources are disabled,
 * when loading the list or session failed, or when selectable models exist.
 */
export function resolveModelPickerNoModelsNotice(input: ModelPickerNoModelsInput): ModelPickerNoModelsNotice {
  if (
    input.hasModels ||
    input.loading === true ||
    input.online === false ||
    input.signedOut === true ||
    input.officialDisabled === true ||
    input.loadFailed === true
  ) {
    return 'none';
  }
  const rawHarness = input.harnessId !== undefined && input.harnessId.trim().length > 0
    ? input.harnessId.trim()
    : input.agentId;
  const resolvedHarness = harnessIdOf(rawHarness).toLowerCase();
  if (
    resolvedHarness === 'openclaw' &&
    isHostVersionKnownOlderThan(input.hostVersion, OPENCLAW_MODELS_MIN_HOST_VERSION)
  ) {
    return 'update_host';
  }
  return 'agent_managed';
}
