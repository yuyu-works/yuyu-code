// The calls of the plugin API that upstream Kettu does not have. Their names start with `yuyu.`,
// so one Kettu adds later cannot take them.

import { PLUGIN_EVENT_PERMISSIONS } from '@shared/plugin-events'
import { PLUGIN_JOB_EVENTS } from '@shared/plugin-jobs'
import { PLUGIN_PAGE_EVENTS } from '@shared/plugin-pages'
import { PLUGIN_PLATFORMS, pluginCapabilities, PLATFORM_LIMITS } from '@shared/plugin-platform'
import { appRelease, PLUGIN_API_VERSIONS } from '@shared/plugins'
import { KETTU_VERSION } from '@shared/yuyu/kettu-version'
import type { PluginApiCall } from './call'

/** The events delivered to the plugins that are loaded, each as its call's value changes. */
export const PLUGIN_EVENTS = ['app.locale', 'app.colorMode', 'settings.changed'] as const

/** Every event a script may listen to. */
export const ALL_PLUGIN_EVENTS: readonly string[] = [
  ...new Set([
    ...PLUGIN_EVENTS,
    ...Object.keys(PLUGIN_EVENT_PERMISSIONS),
    ...PLUGIN_PAGE_EVENTS,
    ...PLUGIN_JOB_EVENTS,
  ]),
].sort()

export interface PluginInfoDeps {
  appVersion(): string
  /** The API version the plugin's manifest names; null when the plugin is not installed. */
  api(pluginId: string): number | null
}

/** `calls` are the names of every other call; an option added to one later is `call.name#option`. */
export function yuyuCalls(
  calls: readonly string[],
  deps?: PluginInfoDeps,
  profiles?: () => boolean,
): Record<string, PluginApiCall> {
  const name = 'yuyu.api.info'
  return {
    [name]: {
      permission: null,
      run: ({ pluginId, permissions }) => ({
        app: 'yuyu-code',
        appVersion: appRelease(deps?.appVersion() ?? ''),
        kettuVersion: KETTU_VERSION,
        api: deps?.api(pluginId) ?? PLUGIN_API_VERSIONS.at(-1),
        apiVersions: [...PLUGIN_API_VERSIONS],
        platforms: [...PLUGIN_PLATFORMS],
        capabilities: pluginCapabilities(profiles?.() ?? false),
        limits: { ...PLATFORM_LIMITS },
        calls: [...calls, name].sort(),
        events: [...ALL_PLUGIN_EVENTS],
        granted: [...permissions],
      }),
    },
  }
}
