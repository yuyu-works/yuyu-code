import {
  describePermission,
  isPluginPermission,
  networkDomain,
  YUYU_PLUGIN_NAMESPACE,
  type PluginContents,
  type PluginSource,
} from '@shared/plugins'
import type { PluginPlatform } from '@shared/plugin-platform'
import { githubShort } from './plugin-model'

type Review = Pick<PluginContents, 'platform' | 'permissions' | 'tools'>

export function pluginSourceLabel(source: PluginSource): string {
  switch (source.kind) {
    case 'github':
      return githubShort(source.url)
    case 'local':
      return source.path
    case 'kettu':
      return source.id
  }
}

/** Describe the full request, including optional access that has not been granted. */
export function pluginAccess(
  { platform, permissions, tools }: Review,
  promptPermissions?: string[],
) {
  const required = [...new Set([...permissions, ...(platform?.permissions ?? [])])]
  const optional = platform?.optionalPermissions ?? []
  const deferred: string[] = []
  const unavailable: string[] = []
  for (const name of optional) {
    const supported = promptPermissions
      ? promptPermissions.includes(name)
      : isPluginPermission(name)
    if (supported && describePermission(name)) deferred.push(name)
    else unavailable.push(name)
  }
  const requested = [...new Set([...required, ...optional])]
  const domains = requested.flatMap((name) => networkDomain(name) ?? [])
  const custom = requested.includes('network.custom')
  const hasPages = !!platform?.pages.length || requested.includes('yuyu.pages')
  const profiles = platform?.profiles ?? []
  const billable =
    domains.length > 0 ||
    custom ||
    profiles.some((profile) => profile.operations.length > 0) ||
    requested.some((name) =>
      ['yuyu.jobs.submit', 'yuyu.agents.delegate', 'sessions.start'].includes(name),
    )
  const history = required.includes('sessions.content')
    ? 'readsHistory'
    : optional.includes('sessions.content')
      ? 'optionalHistory'
      : 'noHistory'
  return {
    required,
    deferred,
    unavailable,
    tools: [...tools, ...(platform?.tools ?? [])],
    domains,
    custom,
    hasPages,
    profiles,
    billable,
    history,
  } as const
}

/** The host has already decided that review is needed. Preserve deletions for comparison too. */
export function declarationChanges(current: Review, next: Review) {
  const fields = new Set([
    ...Object.keys(current.platform ?? {}),
    ...Object.keys(next.platform ?? {}),
  ])
  const changes: { name: string; before?: string; after?: string }[] = []
  function compare(name: string, a: unknown, b: unknown) {
    const before = JSON.stringify(a, null, 2)
    const after = JSON.stringify(b, null, 2)
    if (before !== after) changes.push({ name, before, after })
  }
  for (const field of fields) {
    const key = field as keyof PluginPlatform
    compare(`${YUYU_PLUGIN_NAMESPACE}.${field}`, current.platform?.[key], next.platform?.[key])
  }
  compare('sh.kettu.tools', current.tools, next.tools)
  compare('sh.kettu.permissions', current.permissions, next.permissions)
  return changes
}
