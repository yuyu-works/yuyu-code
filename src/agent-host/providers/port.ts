// 连接智能体侧服务商管理层与 Host 静态模型服务商库（ProviderLibraryService）的内部端口。
// 纯静态直连架构：不签发网关令牌、不管理网关密钥。

import type {
  ModelProvider,
  ProviderAuthKind,
  ProviderCreateInput,
  ProviderEndpoints,
  ProviderModel,
  ProviderPreset,
} from '@shared/providers'
import type { ProviderLibraryService } from './index'
import { withoutSensitiveHeaders } from './library'

export interface ImportProviderPayload {
  name: string
  presetId?: string | null
  endpoints: ProviderEndpoints
  key?: string | null
  /** 由配置文件精确推断出的鉴权方式；缺省时由服务商库按是否含密钥自动决定，严禁对有密钥的本机反代强制设为 none。 */
  authKind?: ProviderAuthKind
  headers?: Record<string, string>
  models?: readonly {
    id: string
    name?: string
    contextWindow?: number | null
    reasoning?: boolean
  }[]
}

export type ProviderPresetHint = Pick<ProviderPreset, 'id' | 'name' | 'endpoints' | 'routes'>

export interface ProviderLibraryPort {
  /** Host-only views include credentials in custom headers. */
  listProviders(): Promise<ModelProvider[]>
  getProvider(providerId: string): Promise<ModelProvider | null>
  /** Optional synchronous provider lookup for hot paths such as initial session provider routing. */
  getProviderSync?(providerId: string): ModelProvider | null
  /** 获取预设列表，用于配置发现阶段的地址自动识别。 */
  listPresets(): Promise<readonly ProviderPresetHint[]>
  /** 读取服务商解密后的真实 API Key（仅限 Host 内部进程与终端直写使用，永不经 IPC 下发前端）。 */
  readProviderKey(providerId: string): Promise<string | null>
  /** 将发现或迁移得到的服务商写入模型服务商库并返回新视图。 */
  importProvider(input: ImportProviderPayload): Promise<ModelProvider>
  /** Tests a provider again when its last test ran out of time on a protocol, once a run. */
  retestTimedOut?(providerId: string): Promise<void>
  /** The preset a provider was added from, for its console links. */
  presetOf?(provider: ModelProvider): ProviderPreset | null
  /** 订阅底层服务商库变更，便于 OpenCode 等进程级配置镜像保持同步。 */
  onProvidersChanged?(listener: () => void): () => void
}

function toCreateInput(input: ImportProviderPayload): ProviderCreateInput {
  const models: ProviderModel[] | undefined = input.models?.map((m) => ({
    id: m.id,
    ...(m.name ? { name: m.name } : {}),
    contextWindow: m.contextWindow ?? null,
    ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
    price: null,
    enabled: true,
    source: 'custom',
  }))
  return {
    name: input.name,
    ...(input.presetId ? { presetId: input.presetId } : {}),
    endpoints: input.endpoints,
    ...(input.key ? { apiKey: input.key } : {}),
    ...(input.authKind ? { authKind: input.authKind } : {}),
    ...(input.headers && Object.keys(input.headers).length > 0 ? { headers: input.headers } : {}),
    ...(models && models.length > 0 ? { models } : {}),
  }
}

/** Leaves out headers that hold a key while they were entered for another address. */
function usableView(provider: ModelProvider): ModelProvider {
  return provider.key.unconfirmed
    ? { ...provider, headers: withoutSensitiveHeaders(provider.headers) }
    : provider
}

/** 将智能体侧服务商管理器连接到 Host 的 ProviderLibraryService。 */
export function createHostProviderLibraryPort(
  library: ProviderLibraryService,
  onChange?: (listener: () => void) => () => void,
): ProviderLibraryPort {
  return {
    async listProviders() {
<<<<<<< HEAD
      return library.listForHost()
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      return library.list()
=======
      return library.list().map(usableView)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    },
    async getProvider(providerId) {
<<<<<<< HEAD
      return library.getForHost(providerId)
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      return library.get(providerId)
=======
      const provider = library.get(providerId)
      return provider && usableView(provider)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    },
    getProviderSync(providerId) {
<<<<<<< HEAD
      return library.getForHost(providerId)
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      return library.get(providerId)
=======
      const provider = library.get(providerId)
      return provider && usableView(provider)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    },
    async listPresets() {
      const state = await library.presets()
      return state.presets
    },
    async readProviderKey(providerId) {
      return library.getSecretKey(providerId)
    },
    async retestTimedOut(providerId) {
      await library.retestTimedOut(providerId)
    },
    presetOf(provider) {
      return provider.presetId ? library.findPreset(provider.presetId) : null
    },
    async importProvider(input) {
      return library.create(toCreateInput(input))
    },
    ...(onChange ? { onProvidersChanged: onChange } : {}),
  }
}
