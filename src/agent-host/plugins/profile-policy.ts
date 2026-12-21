import { randomUUID } from 'node:crypto'
import type { PluginPlatform } from '@shared/plugin-platform'
import type { PluginSetting } from '@shared/plugins'

type Policy = Pick<PluginPlatform, 'settings' | 'profiles'>

function policy(platform?: Policy) {
  return JSON.stringify([platform?.settings ?? [], platform?.profiles ?? []])
}

// A rollback must not resurrect a retired binding by reusing a package directory.
export function profileEpoch(
  current: string | undefined,
  before?: Policy,
  next?: Policy,
): string | undefined {
  if (!next?.settings.length && !next?.profiles.length) return undefined
  return current && policy(before) === policy(next) ? current : randomUUID()
}

export function toolSettings(settings: PluginSetting[], platform?: Policy): PluginSetting[] {
  if (!platform) return settings
  const hidden = new Set(platform.settings.map((item) => item.key))
  for (const item of platform.profiles) {
    if (item.secret) hidden.add(item.secret.key)
    if (item.secretKey) hidden.add(item.secretKey)
  }
  return settings.filter((setting) => !hidden.has(setting.key))
}
