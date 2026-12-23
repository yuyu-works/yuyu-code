// The script API of `yuyu.files@1` and `yuyu.media@1`: images the user chooses for a plugin's page.

import { PluginCallError } from '@shared/plugin-host'
import { MEDIA_LIMITS, type MediaRef } from '@shared/plugin-media'
import { isRecord } from '../plugins/platform-fields'
import type { PluginApiCall, PluginCallContext } from './call'
import type { PluginFilePicks } from './file-picks'
import type { MediaScope, PluginMedia } from './media'

export interface PluginImagesDeps {
  /** Whether this host has windows of its own to choose images in. */
  available(): boolean
  picks: Pick<PluginFilePicks, 'pick'>
  media: Pick<PluginMedia, 'describe' | 'release'>
}

/**
 * Whose images a call may name: those of the page whose action it is made in, else any its plugin
 * holds. The host takes both from what it knows of the caller, and nothing a script passes.
 */
function scope({ pluginId, invocation }: PluginCallContext): MediaScope {
  return invocation?.kind === 'pageAction' && invocation.pageInstance
    ? { pluginId, portId: invocation.portId, instance: invocation.pageInstance }
    : { pluginId }
}

function refsOf(args: unknown[]): string[] {
  const [input] = args
  const refs = isRecord(input) && Object.keys(input).length === 1 ? input.refs : undefined
  if (
    !Array.isArray(refs) ||
    !refs.length ||
    refs.length > MEDIA_LIMITS.items ||
    !refs.every((ref): ref is string => typeof ref === 'string' && ref.length <= 100)
  )
    throw new PluginCallError(
      'invalid_params',
      `refs must list 1 to ${MEDIA_LIMITS.items} references`,
    )
  return refs
}

export function imageCalls(deps?: PluginImagesDeps): Record<string, PluginApiCall> {
  const requireAvailable = () => {
    if (!deps?.available())
      throw new PluginCallError('unavailable', 'Images cannot be chosen on this host')
    return deps
  }
  return {
    'yuyu.files.pick': {
      permission: 'yuyu.files.pick',
      requiresActiveScript: true,
      requiresPageAction: true,
      run: (context, [input]) => requireAvailable().picks.pick(context, input),
    },
    // The images decide: each is there only while the plugin holds `yuyu.files.pick`.
    'yuyu.media.describe': {
      permission: null,
      requiresActiveScript: true,
      run: (context, args): { items: MediaRef[] } => ({
        items: requireAvailable().media.describe(scope(context), refsOf(args)),
      }),
    },
    'yuyu.media.release': {
      permission: null,
      requiresActiveScript: true,
      run: (context, args): { released: number } => ({
        released: requireAvailable().media.release(scope(context), refsOf(args)),
      }),
    },
  }
}
