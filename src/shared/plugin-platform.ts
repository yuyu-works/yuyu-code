import type { PermissionRisk, PluginTexts, PluginToolArgument } from './plugins'

/** A declaration is not an implementation. Only advertise capabilities the host can run. */
export const PLUGIN_PLATFORMS = [1, 2] as const
export const PLUGIN_CAPABILITIES = [
  'yuyu.manifest@1',
  'yuyu.pages@1',
  'yuyu.profiles@1',
  'yuyu.jobs@1',
  'yuyu.files@1',
  'yuyu.media@1',
] as const

/** What needs the desktop app: its protected settings, or a window of this computer to choose in. */
const DESKTOP_CAPABILITIES: ReadonlySet<string> = new Set([
  'yuyu.profiles@1',
  'yuyu.jobs@1',
  'yuyu.files@1',
  'yuyu.media@1',
])

export function pluginCapabilities(desktop: boolean): string[] {
  return PLUGIN_CAPABILITIES.filter((name) => desktop || !DESKTOP_CAPABILITIES.has(name))
}

export const PLATFORM_LIMITS = {
  pages: 8,
  sidebar: 1,
  profiles: 8,
  profileInstances: 32,
  operations: 8,
  idChars: 32,
  mediaItems: 14,
  resultRules: 8,
  parameterDepth: 12,
  descriptorBytes: 64 * 1024,
} as const

export const PLATFORM_PERMISSION_RISK = {
  'yuyu.pages': 'normal',
  'yuyu.files.pick': 'caution',
  'yuyu.library': 'caution',
  'yuyu.profiles.use': 'high',
  'yuyu.jobs.submit': 'high',
  'yuyu.media.export': 'caution',
  'yuyu.sessions.attach': 'high',
} as const satisfies Record<string, PermissionRisk>

export const PLATFORM_PERMISSIONS = Object.keys(PLATFORM_PERMISSION_RISK)

/**
 * Permissions a package may name for review while no host does yet what they allow, though it has
 * their capability. A package that cannot go without one waits for a host that does.
 */
export const PLANNED_PERMISSIONS: readonly string[] = ['yuyu.library', 'yuyu.media.export']

export interface PlatformSecret {
  key: string
  type: 'secret'
  title: PluginTexts
  required: boolean
  sync: boolean
  access: 'read' | 'inject'
}

export interface PlatformOperationPoll {
  method: 'GET'
  path: string
  idField: string
  statusField?: string
  doneValues?: string[]
  failedValues?: string[]
}

export interface PlatformOperation {
  id: string
  method: 'POST'
  path: string
  body: 'json' | 'multipart'
  parameters: Record<string, unknown> | Record<string, unknown>[]
  result:
    | { kind: 'binary' }
    | {
        kind: 'json'
        each: string
        skipIf?: string
        firstOf: { field: string; as: 'base64' | 'dataUrl' | 'url' | 'auto' }[]
      }
  poll?: PlatformOperationPoll
}

export interface PlatformProfile {
  id: string
  kind: 'endpoint'
  auth: 'bearer' | 'x-goog-api-key'
  secret?: PlatformSecret
  secretKey?: string
  downloadDomains: string[]
  operations: PlatformOperation[]
}

export interface PlatformTool {
  name: string
  description: string
  intent?: string
  page?: string
  input: Record<
    string,
    PluginToolArgument | { type: 'media[]'; maxItems: number } | { type: 'jobRef' }
  >
}

/** The normalized extension persisted alongside the original sh.kettu declarations. */
export interface PluginPlatform {
  app: string
  platform: number
  requires: string[]
  optional: string[]
  permissions: string[]
  optionalPermissions: string[]
  pages: { id: string; title: PluginTexts; icon?: string }[]
  sidebar: { id: string; page: string; title?: PluginTexts; icon?: string }[]
  settings: PlatformSecret[]
  profiles: PlatformProfile[]
  tools: PlatformTool[]
}
