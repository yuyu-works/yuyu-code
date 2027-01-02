// Sign-ins whose page the agent hands to the client: Mistral Vibe's `browser-auth-delegated`
// (3.0.1) and a URL elicitation tied to the `authenticate` request, as Factory Droid's
// `device-pairing` sends (0.251.0), plus `initialize.authMethods` metadata normalization.

import type { AuthMethod } from '@agentclientprotocol/sdk/unstable'
import type { AuthMethodInfo } from '../connection'
import { isWebUrl } from '../elicitation'

/** The method id, and the client capability in `_meta` that makes an agent offer it. */
export const DELEGATED_SIGN_IN = 'browser-auth-delegated'

type AuthMethodMeta = {
  type?: unknown
  args?: unknown
  env?: unknown
  vars?: unknown
  'env-var'?: unknown
  'terminal-auth'?: { command?: unknown; args?: unknown } | null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function stringMap(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}

/** `_meta["terminal-auth"]`'s command, which runs as given rather than after the launch command. */
function namedCommand(meta: AuthMethodMeta | null | undefined): {
  command: string
  args: string[]
} | null {
  const named = meta?.['terminal-auth']
  if (typeof named !== 'object' || named === null) return null
  if (typeof named.command !== 'string' || named.command === '') return null
  return { command: named.command, args: stringList(named.args) }
}

/** Extracts env-var declarations from ACP `vars` arrays or legacy `env` string maps. */
function authEnvVars(
  method: AuthMethod,
  meta: AuthMethodMeta | null | undefined,
): { name: string; optional: boolean }[] {
  const seen = new Set<string>()
  const result: { name: string; optional: boolean }[] = []
  const rawVars = (method as { vars?: unknown }).vars ?? meta?.vars
  if (Array.isArray(rawVars)) {
    for (const item of rawVars) {
      if (typeof item !== 'object' || item === null) continue
      const { name, optional } = item as { name?: unknown; optional?: unknown }
      if (typeof name !== 'string' || name === '' || seen.has(name)) continue
      seen.add(name)
      result.push({ name, optional: optional === true })
    }
  }
  for (const [name, value] of Object.entries(
    stringMap(meta?.env ?? (method as { env?: unknown }).env),
  )) {
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    result.push({ name, optional: value === 'optional' })
  }
  return result
}

/** One of `init.authMethods`, reading the metadata forms agents publish a terminal sign-in in. */
export function authMethod(method: AuthMethod): AuthMethodInfo {
  const meta = method._meta as AuthMethodMeta | null | undefined
  const named = namedCommand(meta)
  const declaredType = (method as AuthMethod & { type?: unknown }).type
  const declared = declaredType === 'terminal'
  const envDeclared =
    declaredType === 'env_var' || meta?.type === 'env_var' || meta?.type === 'env-var'
  const terminal = declared || named !== null || meta?.type === 'terminal'
  const declaredArgs = (method as { args?: string[] }).args ?? []
  const args = named?.args ?? (declared ? declaredArgs : stringList(meta?.args))
  const env = declared
    ? { ...((method as { env?: Record<string, string> }).env ?? {}) }
    : stringMap(meta?.env)
  return {
    id: method.id,
    name: method.name,
    ...(method.description ? { description: method.description } : {}),
    type: terminal ? 'terminal' : envDeclared ? 'env' : 'agent',
    ...(named ? { command: named.command } : {}),
    args: terminal ? args : [],
    env: terminal ? env : {},
    ...(envDeclared ? { envVars: authEnvVars(method, meta) } : {}),
  }
}

/** The page and attempt `start` answers, from `_meta["browser-auth-delegated"]`; null otherwise. */
export function delegatedSignInStart(response: unknown): { url: string; attemptId: string } | null {
  if (typeof response !== 'object' || response === null) return null
  const meta = (response as { _meta?: unknown })._meta
  if (typeof meta !== 'object' || meta === null) return null
  const started = (meta as Record<string, unknown>)[DELEGATED_SIGN_IN]
  if (typeof started !== 'object' || started === null) return null
  const { signInUrl, attemptId } = started as { signInUrl?: unknown; attemptId?: unknown }
  if (typeof signInUrl !== 'string' || !isWebUrl(signInUrl)) return null
  if (typeof attemptId !== 'string' || attemptId === '') return null
  return { url: signInUrl, attemptId }
}

/**
 * A URL elicitation tied to a request rather than a session, with the request's JSON-RPC id as a
 * string and its page; null for any other elicitation, or a page that is not a web address.
 */
export function requestUrlElicitation(params: unknown): { requestId: string; url: string } | null {
  if (typeof params !== 'object' || params === null) return null
  const { mode, url, requestId, sessionId } = params as Record<string, unknown>
  if (mode !== 'url' || typeof url !== 'string' || !isWebUrl(url)) return null
  if (sessionId !== undefined && sessionId !== null) return null
  if (typeof requestId !== 'string' && typeof requestId !== 'number') return null
  return { requestId: String(requestId), url }
}
