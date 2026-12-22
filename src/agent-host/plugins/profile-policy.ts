import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { PlatformProfile, PlatformSecret, PluginPlatform } from '@shared/plugin-platform'
import type { ProfileBindings } from '@shared/plugin-profiles'
import type { PluginSetting } from '@shared/plugins'

type Policy = Pick<PluginPlatform, 'settings' | 'profiles'>

// Required controls validation. It does not change who can use an existing key.
function fieldPolicy({ key, type, access, sync }: PlatformSecret) {
  return { key, type, access, sync }
}

function templatePolicy(template: PlatformProfile, settings: Record<string, string>) {
  return {
    ...template,
    secret: template.secret ? fieldPolicy(template.secret) : settings[template.secretKey!],
    operations: Object.fromEntries(template.operations.map((op) => [op.id, op])),
    downloadDomains: new Set(template.downloadDomains),
  }
}

// Reuse only a continuous authorization. A rollback must not recover an old
// binding, even if no one opened the profile store between package changes.
export function profileBindings(
  next: Policy,
  current?: ProfileBindings,
  before?: Policy,
): ProfileBindings {
  const settings = Object.fromEntries(
    next.settings.map((item) => {
      const old = before?.settings.find((field) => field.key === item.key)
      const keep = current && old && isDeepStrictEqual(fieldPolicy(old), fieldPolicy(item))
      return [item.key, keep ? current.settings[item.key] : randomUUID()]
    }),
  )
  const templates = Object.fromEntries(
    next.profiles.map((item) => {
      const old = before?.profiles.find((template) => template.id === item.id)
      const keep =
        current &&
        old &&
        isDeepStrictEqual(templatePolicy(old, current.settings), templatePolicy(item, settings))
      return [item.id, keep ? current.templates[item.id] : randomUUID()]
    }),
  )
  return { settings, templates }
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
