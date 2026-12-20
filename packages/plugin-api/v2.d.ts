// Trial Yuyu Code manifest declarations. Scripts still use the API 1 globals from index.d.ts.

import type {
  KettuPluginExtension,
  PluginLocaleTexts,
  PluginManifest,
  PluginManifestToolArgument,
  PluginPermission,
} from './index'

/** Permissions the installer can describe. Each requires separate runtime support. */
export type PlatformPermission =
  | 'yuyu.pages'
  | 'yuyu.files.pick'
  | 'yuyu.library'
  | 'yuyu.profiles.use'
  | 'yuyu.jobs.submit'
  | 'yuyu.media.export'
  | 'yuyu.sessions.attach'

export interface InjectedSecret {
  key: string
  type: 'secret'
  title: PluginLocaleTexts
  required?: boolean
  access: 'inject'
  sync: false
}

export type PlatformSecret =
  InjectedSecret | (Omit<InjectedSecret, 'access' | 'sync'> & { access?: 'read'; sync?: boolean })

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
        firstOf: { field: string; as: 'base64' | 'dataUrl' | 'url' | 'auto' }[]
      }
}

export type PlatformProfile = {
  id: string
  kind: 'endpoint'
  auth: 'bearer' | 'x-goog-api-key'
  downloadDomains?: string[]
  operations: PlatformOperation[]
} & ({ secret: InjectedSecret; secretKey?: never } | { secretKey: string; secret?: never })

export interface PlatformTool {
  name: string
  description: string
  intent?: string
  page?: string
  input: Record<
    string,
    PluginManifestToolArgument | { type: 'media[]'; maxItems: number } | { type: 'jobRef' }
  >
}

export interface YuyuPluginExtensionV2 {
  app: string
  platform: 2
  requires: string[]
  optional?: string[]
  permissions?: PlatformPermission[]
  /** An optional permission can be unavailable or denied. It is never granted at install. */
  optionalPermissions?: (PlatformPermission | PluginPermission | (string & {}))[]
  pages?: { id: string; title: PluginLocaleTexts; icon?: string }[]
  sidebar?: { id: string; page: string; title?: PluginLocaleTexts; icon?: string }[]
  settings?: PlatformSecret[]
  profiles?: PlatformProfile[]
  tools?: PlatformTool[]
}

export interface PluginManifestV2 extends PluginManifest {
  extensions: {
    'sh.kettu'?: KettuPluginExtension & { api?: 1; native?: never }
    'com.anzhiyu.yuyucode': YuyuPluginExtensionV2
    [namespace: string]: unknown
  }
}
