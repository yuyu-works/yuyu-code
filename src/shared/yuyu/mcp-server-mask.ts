// An MCP server as a log or a problem report holds it: the host of its address or its command, and
// the names of its headers and variables, without the values its user typed. Takes a server as it
// was sent, too, which nothing has checked yet.

import { LEFT_OUT } from '../left-out-values'
import { argValues, urlHost, withoutKeysIn, withUrlHosts } from './mcp-keys'

const SET = '<set>'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const each = (list: unknown, mask: (item: unknown) => unknown): unknown =>
  Array.isArray(list) ? list.map(mask) : SET

function maskedValue(item: unknown): unknown {
  if (!isObject(item)) return SET
  const masked = { ...item }
  for (const key of ['value', 'default']) if (key in item) masked[key] = SET
  return masked
}

const maskedText = (text: string): string => withoutKeysIn(withUrlHosts(text))

/** The arguments with a header's or a variable's value masked as if it were one of the server. */
const maskedArgs = (command: string, args: readonly string[]): string[] =>
  argValues(args, command).map(({ kind, lead, value, isKey }) =>
    isKey || kind === 'header' || kind === 'variable' ? lead + LEFT_OUT : lead + maskedText(value),
  )

function maskedSpec(spec: unknown): unknown {
  if (!isObject(spec)) return SET
  const masked = { ...spec }
  const { url, command, args } = spec
  if ('url' in spec) {
    masked['url'] = typeof url === 'string' && URL.parse(url)?.host ? urlHost(url) : SET
  }
  if ('command' in spec) masked['command'] = typeof command === 'string' ? maskedText(command) : SET
  if ('args' in spec) {
    masked['args'] = Array.isArray(args) ? maskedArgs(String(command), args.map(String)) : SET
  }
  for (const key of ['headers', 'env']) if (key in spec) masked[key] = each(spec[key], maskedValue)
  return masked
}

function maskedServer(server: unknown): unknown {
  if (!isObject(server)) return SET
  const masked = { ...server }
  if ('spec' in server) masked['spec'] = maskedSpec(server['spec'])
  if (isObject(server['keyTargets'])) masked['keyTargets'] = Object.keys(server['keyTargets'])
  return masked
}

/** The Marketplace's settings, or a change of them, with each MCP server masked. */
export function withMaskedMcpServers(marketplace: unknown): unknown {
  if (!isObject(marketplace)) return marketplace
  const masked = { ...marketplace }
  if ('mcp' in marketplace) masked['mcp'] = each(marketplace['mcp'], maskedServer)
  if ('mcpProjects' in marketplace) masked['mcpProjects'] = SET
  if ('mcpExpectedRevision' in marketplace) masked['mcpExpectedRevision'] = SET
  const edit = marketplace['mcpEdit']
  if (isObject(edit) && 'put' in edit) {
    masked['mcpEdit'] = { ...edit, put: each(edit['put'], maskedServer) }
  }
  return masked
}
