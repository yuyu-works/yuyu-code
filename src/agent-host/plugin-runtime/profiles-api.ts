import { PluginCallError } from '@shared/plugin-host'
import { PLATFORM_LIMITS, type PluginPlatform } from '@shared/plugin-platform'
import type { ProfileRequest, ProfileRow } from '@shared/plugin-profiles'
import { PLUGIN_SECRET_BYTES } from '@shared/plugins'
import { isRecord } from '../plugins/platform-fields'
import { SecretAnswer, type PluginApiCall } from './call'

export interface PluginProfileDeps {
  available?(): boolean
  platform(pluginId: string): PluginPlatform | undefined
  request(pluginId: string, query: ProfileRequest): Promise<unknown>
}

export function supportsProfiles(deps?: PluginProfileDeps): deps is PluginProfileDeps {
  return !!deps && (deps.available?.() ?? true)
}

function invalid(): never {
  throw new PluginCallError('invalid_params', 'Invalid profile arguments')
}

function denied(): never {
  throw new PluginCallError('permission_denied', 'The plugin did not declare this access')
}

function unavailable(): never {
  throw new PluginCallError('unavailable', 'Protected plugin settings are unavailable')
}

function parse(
  type: ProfileRequest['type'],
  args: unknown[],
  platform: PluginPlatform,
): ProfileRequest {
  const [input] = args
  if (args.length !== 1 || !isRecord(input)) invalid()
  const keys = Object.keys(input)
  if (type === 'secret') {
    const { key } = input
    if (keys.length !== 1 || typeof key !== 'string') invalid()
    if (!platform.settings.some((setting) => setting.key === key && setting.access === 'read'))
      denied()
    return { type, key }
  }
  const { template, action, id } = input
  if (type === 'list' && !keys.length) {
    if (!platform.profiles.length) denied()
    return { type }
  }
  if (typeof template !== 'string') invalid()
  if (!platform.profiles.some((profile) => profile.id === template)) denied()
  if (type === 'list') {
    if (keys.length !== 1) invalid()
    return { type, template }
  }
  if (action === 'add') {
    if (keys.length !== 2) invalid()
    return { type, action, template }
  }
  if (keys.length !== 3 || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) invalid()
  if (
    action !== 'edit' &&
    action !== 'copy' &&
    action !== 'delete' &&
    action !== 'disable' &&
    action !== 'setDefault'
  )
    invalid()
  return { type, action, template, id }
}

/** Never forward a host object wholesale, even when it has every public field. */
function publicRow(value: unknown): ProfileRow {
  if (!isRecord(value)) unavailable()
  const { id, label, kind, model, enabled, isDefault, revision, secretState } = value
  if (
    typeof id !== 'string' ||
    typeof label !== 'string' ||
    kind !== 'endpoint' ||
    typeof model !== 'string' ||
    typeof enabled !== 'boolean' ||
    typeof isDefault !== 'boolean' ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    (secretState !== 'missing' &&
      secretState !== 'set' &&
      secretState !== 'locked' &&
      secretState !== 'reenter')
  )
    unavailable()
  return { id, label, kind, model, enabled, isDefault, revision, secretState }
}

function reply(query: ProfileRequest, value: unknown): unknown {
  if (query.type === 'secret') {
    if (value !== null && typeof value !== 'string') unavailable()
    if (value !== null && Buffer.byteLength(value) > PLUGIN_SECRET_BYTES)
      throw new PluginCallError('too_large', 'The secret exceeds the size limit')
    return new SecretAnswer(query.key, value, [value])
  }
  if (query.type === 'manage') {
    if (isRecord(value) && value.busy === true)
      throw new PluginCallError('busy', 'The profile editor is already open')
    if (!isRecord(value) || typeof value.pending !== 'string') unavailable()
    return { pending: value.pending }
  }
  if (!Array.isArray(value)) unavailable()
  if (value.length > PLATFORM_LIMITS.profileInstances)
    throw new PluginCallError('too_large', 'Too many profiles')
  return value.map(publicRow)
}

export function profileCalls(deps?: PluginProfileDeps): Record<string, PluginApiCall> {
  const call = (type: ProfileRequest['type']): PluginApiCall => ({
    permission: type === 'secret' ? null : 'yuyu.profiles.use',
    requiresActiveScript: true,
    async run({ pluginId }, args) {
      if (!supportsProfiles(deps)) unavailable()
      const platform = deps.platform(pluginId)
      if (!platform || platform.platform !== 2) denied()
      const query = parse(type, args, platform)
      let value: unknown
      try {
        value = await deps.request(pluginId, query)
      } catch (error) {
        // The plugin host records error messages. Keep host failures out of both ports.
        if (error instanceof PluginCallError)
          throw new PluginCallError(error.code, 'The host refused the profile request')
        unavailable()
      }
      return reply(query, value)
    },
  })
  return {
    'yuyu.profiles.list': call('list'),
    'yuyu.profiles.manage': call('manage'),
    'yuyu.settings.secret': call('secret'),
  }
}
