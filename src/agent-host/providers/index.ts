// Host-side model provider library interface and exports.

import type {
  ModelPrice,
  ModelProvider,
  ProviderBalance,
  ProviderCreateInput,
  ProviderEndpoints,
  ProviderPreset,
  ProviderPresetsState,
  ProviderProtocol,
  ProviderRefreshBalancesInput,
  ProviderRefreshModelsInput,
  ProviderRefreshModelsResult,
  ProviderSyncApplyInput,
  ProviderSyncModelsResult,
  ProviderTestInput,
  ProviderTestResult,
  ProviderUpdatePatch,
} from '@shared/providers'

export { ProviderLibrary, type ProviderLibraryDeps } from './library'
export {
  PROVIDERS_MANIFEST_KEYS,
  PROVIDERS_MANIFEST_URL,
  fetchProviderManifest,
  loadBundledProviderManifest,
  mergePresetIntoProvider,
  parseProviderManifest,
  verifyProviderManifest,
  type ProviderManifestResult,
  type SignedProviderManifest,
} from './manifest'
export { detectProviderBalance, readProviderBalance, hasBalanceReader } from './balance'
export {
  testProviderConnection,
  fetchProviderModels,
  modelsEndpointUrl,
  buildProviderAuthHeaders,
} from './probe'

export interface ProviderLibraryService {
  readonly listComplete: boolean
  /** Internal views include credentials in headers. Never return them over RPC. */
  listForHost(): ModelProvider[]
  getForHost(providerId: string): ModelProvider | null
  list(): ModelProvider[]
  get(providerId: string): ModelProvider | null
  presets(options?: { refresh?: boolean }): Promise<ProviderPresetsState>
  create(input: ProviderCreateInput): Promise<ModelProvider>
  update(providerId: string, patch: ProviderUpdatePatch): Promise<ModelProvider>
  setKey(providerId: string, apiKey: string): Promise<ModelProvider>
  /** Uses the saved key with `endpoints`, the addresses the user was shown. */
  confirmKey(providerId: string, endpoints: ProviderEndpoints): Promise<ModelProvider>
  clearKey(providerId: string): Promise<ModelProvider>
  remove(providerId: string): Promise<void>
  test(input: ProviderTestInput): Promise<ProviderTestResult>
  refreshBalance(providerId: string): Promise<ProviderBalance | null>
  /** Reads the balances due by the host's own limit, for all or the given providers. */
  refreshBalances(input?: ProviderRefreshBalancesInput): Promise<void>
  syncModels(providerId: string): Promise<ProviderSyncModelsResult>
  applyModelSync(input: ProviderSyncApplyInput): Promise<ModelProvider>
  refreshModels(input?: ProviderRefreshModelsInput): Promise<ProviderRefreshModelsResult>
  /** Tests a provider again when its last test ran out of time on a protocol, once a run. */
  retestTimedOut(providerId: string): Promise<void>
  findPreset(presetId: string): ProviderPreset | null
  /** Internal host-only secret lookup; never exposed over RPC. */
  getSecretKey(providerId: string): string | null
  /** A print of what requests reach the provider with now, for memory only; null without it. */
  accessOf(providerId: string, protocol: ProviderProtocol): string | null
  /** Internal price lookup for usage cost calculation. */
  getModelPrice(providerId: string, modelId: string): ModelPrice | null
  onChange(listener: () => void): () => void
}
