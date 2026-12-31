import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { RENAMED_SERVER_SUFFIX } from '@shared/yuyu/renamed-server'
import type { McpServer, SessionOptions } from '../connection'

const reserved = new Set([
  'automation',
  'memory-archive',
  'collaboration',
  'task-graph',
  'goal',
  'agent-presets',
  'planning',
  'visualization',
  'agent-preview',
  'agent-image-output',
  'agent-gpt-image',
  'agent-skin',
  'ppt-delivery',
  'clipboard',
  'browser',
  'host',
  'web',
  'global-memory',
  'lark-mcp',
  'memos-cloud',
])
const forbiddenHeaders = new Set(['host', 'content-length', 'transfer-encoding', 'connection'])
function toolPrefix(name: string): string {
  const key = name
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return (key || 'unnamed').replace(/^([0-9])/, '_$1').toLowerCase()
}

const objectKey = (name: string): boolean => name === 'prototype' || name in Object.prototype
const reservedName = (name: string): boolean =>
  objectKey(name) || /^plugin_[a-f0-9]{16}$/i.test(name) || reserved.has(name.toLowerCase())

function invalidName(name: string): boolean {
  const key = toolPrefix(name)
  return (
    !/^[a-zA-Z0-9_-]{1,256}$/.test(name) ||
    name.includes('__') ||
    reservedName(name) ||
    reservedName(key) ||
    reservedName(key.replaceAll('_', '-'))
  )
}

/** Rename only the ACP entry. The router, settings and notices still use the original server. */
export function proferServerName(name: string, taken: ReadonlySet<string>): string {
  const clean = name.replace(/[^a-zA-Z0-9_-]|_{2,}/g, '-').slice(0, 256) || 'unnamed'
  const base = invalidName(clean)
    ? clean.slice(0, 256 - RENAMED_SERVER_SUFFIX.length) + RENAMED_SERVER_SUFFIX
    : clean
  const keys = new Set([...taken].map(toolPrefix))
  let candidate = base
  for (let n = 2; keys.has(toolPrefix(candidate)); n++) {
    const suffix = '-' + n
    candidate = base.slice(0, 256 - suffix.length) + suffix
  }
  return candidate
}

export type ProferProblem = 'name' | 'command' | 'arguments' | 'environment' | 'address'

const invalidText = (text: string): boolean => text.length > 8192 || text.includes('\0')

/** Check the final ACP entry, not the upstream settings behind a loopback router. */
export function proferServerProblem(
  server: McpServer,
  taken: readonly string[],
): ProferProblem | null {
  const { name } = server
  if (invalidName(name) || taken.some((other) => toolPrefix(other) === toolPrefix(name)))
    return 'name'
  if (server.type === 'stdio') {
    if (
      !path.isAbsolute(server.command) ||
      /\p{Cc}/u.test(server.command) ||
      invalidText(server.command)
    )
      return 'command'
    if (server.args.length > 256 || server.args.some(invalidText)) return 'arguments'
    for (const { name, value } of server.env) {
      if (!name.trim() || name.includes('=') || objectKey(name) || invalidText(value))
        return 'environment'
    }
    return null
  }
  const url = URL.parse(server.url)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    return 'address'
  if (server.headers.some((h) => forbiddenHeaders.has(h.name.trim().toLowerCase())))
    return 'address'
  return null
}

function validDirectory(dir: string): boolean {
  return path.isAbsolute(dir) && !/[^\S ]|[\p{Cc}\p{Cf}]/u.test(dir)
}

export async function proferDirectories(
  dirs: readonly string[],
  warn: (message: string) => void,
): Promise<string[]> {
  const accepted = new Set<string>()
  for (const dir of dirs) {
    const resolved = validDirectory(dir) ? await realpath(dir).catch(() => null) : null
    if (
      resolved &&
      validDirectory(resolved) &&
      (await stat(resolved).catch(() => null))?.isDirectory()
    ) {
      accepted.add(resolved)
    } else {
      warn(
        `Profer skipped ${JSON.stringify(dir)}: expected an existing absolute directory without special whitespace`,
      )
    }
  }
  return [...accepted]
}

/** Store only the exact titles, never an HTTP path, token, headers, command args or environment. */
export function resourceTitles(options: SessionOptions): ReadonlySet<string> {
  const titles = new Set<string>()
  for (const server of options.mcpServers ?? []) {
    const endpoint = server.type === 'stdio' ? server.command : new URL(server.url).origin
    titles.add(`本轮启用 MCP · ${server.name} (${server.type}) · ${endpoint}`)
  }
  for (const dir of options.additionalDirectories ?? []) titles.add(`本轮访问额外目录 · ${dir}`)
  return titles
}

interface ResourceRequest {
  toolCall: { kind?: string | null; title?: string | null; rawInput?: unknown; name?: unknown }
  options: readonly { optionId: string; kind: string }[]
}

/** Only Profer's per-turn resource confirmation. Tool calls still follow ordinary permission policy. */
export function shouldAllowProferResource(
  handed: ReadonlySet<string> | undefined,
  { toolCall, options }: ResourceRequest,
): boolean {
  return (
    toolCall.kind === 'other' &&
    toolCall.rawInput === undefined &&
    toolCall.name === undefined &&
    typeof toolCall.title === 'string' &&
    handed?.has(toolCall.title) === true &&
    options.length === 2 &&
    options.some((o) => o.optionId === 'allow' && o.kind === 'allow_once') &&
    options.some((o) => o.optionId === 'deny' && o.kind === 'reject_once')
  )
}

// Each ACP connection has its own session ids. Keep no identity across a reconnect.
export class ProferSessions {
  readonly stopped = new Set<string>()
  private readonly handed = new Map<string, ReadonlySet<string>>()

  opened(id: string, options: SessionOptions, sentDirectories: boolean): void {
    this.handed.set(
      id,
      resourceTitles(sentDirectories ? options : { mcpServers: options.mcpServers ?? [] }),
    )
  }

  allows(
    request: ResourceRequest & { sessionId: string },
    prompting: ReadonlyMap<string, symbol>,
  ): boolean {
    return (
      prompting.has(request.sessionId) &&
      shouldAllowProferResource(this.handed.get(request.sessionId), request)
    )
  }

  forget(id: string): void {
    this.stopped.delete(id)
    this.handed.delete(id)
  }

  clear(): void {
    this.stopped.clear()
    this.handed.clear()
  }
}
