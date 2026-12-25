// What a plugin's script may call on the agent host, and the one check every call goes through.

import type { GitStatus } from '@shared/git'
import {
  domainCovers,
  hasPermission,
  networkDomain,
  type InstalledYuyuPlugin,
} from '@shared/plugins'
import type { PluginActivityFact } from './activity'
import { isPublicHost } from './public-address'

/**
 * The permission a call needs: null for none, `network` for any `network:<domain>` permission
 * (the call checks the domain itself), exactly the one named, or any one of a list, where the call
 * itself holds each to what it allows.
 */
export type CallPermission = string | readonly string[] | null

/**
 * Host-owned call chain context established per user page action or trusted tool invocation and
 * revoked immediately when that invocation finishes or the plugin reloads. Never supplied by script.
 */
export interface PluginInvocationContext {
  readonly id: string
  readonly kind: 'pageAction' | 'tool'
  readonly pluginId: string
  readonly generation: number
  readonly submissionKey: string
  readonly portId: string
  readonly deviceId: string | null
  readonly pageInstance?: string
  readonly pageId?: string
  readonly action?: string
  readonly sessionId?: string
  readonly turnId?: string
  readonly toolCallId?: string
}

export interface PluginCallContext {
  pluginId: string
  /** What the installed version of the plugin declares, which the user agreed to. */
  permissions: readonly string[]
  /** Present only while handling a live user page action or trusted tool call. */
  invocation?: PluginInvocationContext
  /** Whether the installed plugin declares `syncBackend`. */
  syncBackend?: boolean
  /** Keeps what the call reached, for the plugin's page. */
  record?: (fact: PluginActivityFact) => void
}

/**
 * An answer with secrets in it, which both hosts mask in their logs from before the script gets it
 * until the script is unloaded, or is given others for the same `name`.
 */
export class SecretAnswer {
  constructor(
    readonly name: string,
    readonly result: unknown,
    readonly secrets: readonly (string | null | undefined)[],
  ) {}
}

export interface PluginApiCall {
  permission: CallPermission
  /** Sensitive calls must start and finish on the same active script. */
  requiresActiveScript?: boolean
  /**
   * Only for what the user just did on the plugin's own page, while that is open. Anywhere else, such
   * as in a timer, an event or a tool, the call is refused before the user is asked for the permission
   * it needs.
   */
  requiresPageAction?: boolean
  /** `args` come from the plugin's script: validate each one. A secret goes in a `SecretAnswer`. */
  run(context: PluginCallContext, args: unknown[]): unknown
}

/** Whether a call is made where it may be, for one that needs the user's own action on an open page. */
export function madeInAction(
  call: PluginApiCall,
  invocation?: PluginInvocationContext,
  pageOpen?: (action: PluginInvocationContext) => boolean,
): boolean {
  if (!call.requiresPageAction) return true
  return invocation?.kind === 'pageAction' && pageOpen?.(invocation) === true
}

/** The permission a plugin lacks for a call, as the error names it; null when it has it. */
export function missingPermission(
  permission: CallPermission,
  granted: readonly string[],
): string | null {
  if (permission === null) return null
  if (typeof permission !== 'string') {
    return permission.some((item) => hasPermission(granted, item))
      ? null
      : permission.join('" or "')
  }
  if (permission === 'network') {
    return hasPermission(granted, 'network.custom') ||
      hasPermission(granted, 'network:*') ||
      granted.some((item) => networkDomain(item) !== null)
      ? null
      : 'network:<domain>'
  }
  return hasPermission(granted, permission) ? null : permission
}

/** Select only the declared permission that this particular call would exercise. */
export function optionalPermission(
  permission: CallPermission,
  granted: readonly string[],
  optional: readonly string[],
  name: string,
  args: unknown[],
): string | undefined {
  if (!permission || !optional.length) return
  if (typeof permission !== 'string') {
    if (permission.some((item) => hasPermission(granted, item))) return
    return permission.find((item) => optional.includes(item))
  }
  if (permission !== 'network') {
    return !hasPermission(granted, permission) && optional.includes(permission)
      ? permission
      : undefined
  }
  // A grant for one domain must not suppress the prompt for a different domain.
  const input = args[0]
  const address =
    (name === 'network.ws.open' || name === 'network.upload') &&
    input &&
    typeof input === 'object' &&
    'url' in input
      ? input.url
      : input
  if (typeof address !== 'string' || name === 'network.ws.send' || name === 'network.ws.close')
    return
  const url = URL.parse(address)
  if (!url || url.username || url.password) return
  if (hasPermission(granted, 'network:*') && isPublicHost(url.hostname)) return
  if (grantedDomains(granted).some((domain) => domainCovers(domain, url.hostname))) return
  const exact = `network:${url.hostname}`
  if (optional.includes(exact)) return exact
  return (
    optional.find((item) => {
      const domain = networkDomain(item)
      return domain !== null && domainCovers(domain, url.hostname)
    }) ??
    (optional.includes('network.custom') && !granted.includes('network.custom')
      ? 'network.custom'
      : undefined)
  )
}

/** The domains the plugin's network permissions name, as written. */
export function grantedDomains(granted: readonly string[]): string[] {
  return granted.flatMap((item) => {
    const domain = networkDomain(item)
    return domain === null ? [] : [domain]
  })
}

/** What a part of Kettu adds to a plugin's page, beside what the plugin's record says. */
export type PluginPageParts = Pick<InstalledYuyuPlugin, 'listeners' | 'background' | 'shortcuts'>

/**
 * The calls of one part of Kettu, with what it must clean up. A part lives in a module of its own
 * under `domains/`, and `host/plugin-domains.ts` lists them all.
 */
export interface PluginDomain {
  calls: Readonly<Record<string, PluginApiCall>>
  /**
   * The host has loaded what it keeps, before any script runs or session starts. `ready` is when
   * the rest of its start-up is done too, from which on plugins may work by themselves.
   */
  start?(ready: Promise<void>): Promise<void>
  /**
   * Which plugins are installed or on, or the version of one, may have changed, and the scripts
   * that may run are listed again. Never before `start` is done.
   */
  listed?(): Promise<void>
  /** The user changed a setting or secret of a plugin, or opened its listeners to the network. */
  changed?(pluginId: string, what: 'settings' | 'lan'): Promise<void>
  page?(pluginId: string): PluginPageParts
  /** The plugin's script is loaded; also called again while it stays so. */
  loaded?(pluginId: string): void
  /** The plugin's script is no longer loaded: what it opened, started or listens on ends here. */
  stopped?(pluginId: string): void
  /** The host is going away; it waits a short while for what a promise stands for. */
  dispose?(): void | Promise<void>
  /** The Git service saw a repository it watches change. */
  gitChanged?(status: GitStatus): void | Promise<void>
}
