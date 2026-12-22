// Plugin runtime API bindings for `yuyu.jobs.*` (`yuyu.jobs@1`).

import { PluginCallError } from '@shared/plugin-host'
import type {
  PluginJobCancelResult,
  PluginJobListResult,
  PluginJobSnapshot,
  PluginJobSubmitResult,
} from '@shared/plugin-jobs'
import type { PluginApiCall, PluginCallContext } from './call'

export interface PluginJobsApiDeps {
  available(): boolean
  submit(context: PluginCallContext, rawInput: unknown): Promise<PluginJobSubmitResult>
  get(pluginId: string, rawInput: unknown): PluginJobSnapshot
  list(pluginId: string, rawInput: unknown): PluginJobListResult
  cancel(pluginId: string, rawInput: unknown): Promise<PluginJobCancelResult>
  retryDownload(pluginId: string, rawInput: unknown): Promise<PluginJobSubmitResult>
}

function unavailable(): never {
  throw new PluginCallError('unavailable', 'Managed plugin jobs are unavailable in this host')
}

export function jobCalls(deps?: PluginJobsApiDeps): Record<string, PluginApiCall> {
  const requireAvailable = () => {
    if (!deps || !deps.available()) unavailable()
    return deps
  }
  return {
    'yuyu.jobs.submit': {
      permission: 'yuyu.jobs.submit',
      requiresActiveScript: true,
      run: (context, [input]) => requireAvailable().submit(context, input),
    },
    'yuyu.jobs.get': {
      permission: 'yuyu.jobs.submit',
      requiresActiveScript: true,
      run: ({ pluginId }, [input]) => requireAvailable().get(pluginId, input),
    },
    'yuyu.jobs.list': {
      permission: 'yuyu.jobs.submit',
      requiresActiveScript: true,
      run: ({ pluginId }, [input]) => requireAvailable().list(pluginId, input),
    },
    'yuyu.jobs.cancel': {
      permission: 'yuyu.jobs.submit',
      requiresActiveScript: true,
      run: ({ pluginId }, [input]) => requireAvailable().cancel(pluginId, input),
    },
    'yuyu.jobs.retryDownload': {
      permission: 'yuyu.jobs.submit',
      requiresActiveScript: true,
      run: ({ pluginId }, [input]) => requireAvailable().retryDownload(pluginId, input),
    },
  }
}
