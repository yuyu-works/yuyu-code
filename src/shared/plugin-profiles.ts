import { classifyHost } from './network-host'
import type { PlatformProfile, PlatformSecret } from './plugin-platform'
import type { PluginSource } from './plugins'

export type SecretState = 'missing' | 'set' | 'reenter' | 'locked'

export interface ProfileRow {
  id: string
  label: string
  kind: 'endpoint'
  model: string
  enabled: boolean
  isDefault: boolean
  revision: number
  secretState: SecretState
}

export interface ProfileManage {
  type: 'manage'
  template: string
  id?: string
  action: 'add' | 'edit' | 'copy' | 'disable' | 'delete' | 'setDefault'
}
export type ProfileRequest =
  ProfileManage | { type: 'list'; template?: string } | { type: 'secret'; key: string }

export interface ProfilePrompt {
  requestId: string
  pluginId: string
  request: ProfileManage
}

export type ProfileChange =
  | { action: 'secret'; key: string; value: string; consent?: boolean }
  | { action: 'disable' | 'delete' | 'setDefault'; id: string }
  | {
      action: 'add' | 'edit' | 'copy'
      id?: string
      template: string
      address: string
      label: string
      model: string
      enabled: boolean
      value?: string
    }

export interface ProfileView {
  title: string
  source: PluginSource
  version: string
  locked: boolean
  templates: PlatformProfile[]
  rows: (ProfileRow & { template: string; address: string })[]
  settings: (PlatformSecret & { secretState: SecretState })[]
}

export interface ProfileBindings {
  settings: Record<string, string>
  templates: Record<string, string>
}

export interface ProfileOwner {
  pluginId: string
  title: string
  source: PluginSource
  epoch: string
  bindings: ProfileBindings
  revision: string
  templates: PlatformProfile[]
  settings: PlatformSecret[]
}

export function validProfileModel(model: string): boolean {
  return typeof model === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(model)
}

export function profileTargets(
  template: PlatformProfile,
  address: string,
  model: string,
): string[] | null {
  if (
    typeof address !== 'string' ||
    address.length > 2048 ||
    !/^https:\/\/[^/?#@\\\s%]+(?:\/[A-Za-z0-9_~.-]+)*\/?$/i.test(address) ||
    address.split('/').some((part) => part === '.' || part === '..') ||
    !validProfileModel(model)
  )
    return null
  try {
    const root = new URL(address.endsWith('/') ? address : address + '/')
    const host = classifyHost(root.hostname)
    if (
      !['public', 'hostname'].includes(host.kind) ||
      host.hasZone ||
      host.nonStandardIpv4Embedding ||
      root.username ||
      root.password
    )
      return null
    const urls: string[] = []
    for (const op of template.operations) {
      if (
        op.method !== 'POST' ||
        op.path.split('/')[0]!.includes(':') ||
        !op.path
          .split('/')
          .every((part) =>
            /^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*|\{model\})(?::[a-zA-Z0-9_-]+)?$/.test(part),
          )
      )
        return null
      const url = new URL(op.path.replaceAll('{model}', model), root)
      if (
        url.origin !== root.origin ||
        !url.pathname.startsWith(root.pathname) ||
        url.search ||
        url.hash
      )
        return null
      urls.push(url.href)
    }
    return urls.length ? urls : null
  } catch {
    return null
  }
}
