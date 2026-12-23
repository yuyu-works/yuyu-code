// An MCP server as a log or a problem report holds it: the address or command and the names of its
// headers and variables, without the values its user typed. Takes a server as it was sent, too,
// which nothing has checked yet.

import { sanitizeStdioArgs, sanitizeUrlSecrets } from '../left-out-values'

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

function maskedSpec(spec: unknown): unknown {
  if (!isObject(spec)) return SET
  const masked = { ...spec }
  const { url, args } = spec
  if ('url' in spec) {
    masked['url'] = typeof url === 'string' && URL.parse(url) ? sanitizeUrlSecrets(url).url : SET
  }
  if ('args' in spec) {
    masked['args'] = Array.isArray(args) ? sanitizeStdioArgs(args.map(String)).args : SET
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
  const edit = marketplace['mcpEdit']
  if (isObject(edit) && 'put' in edit) {
    masked['mcpEdit'] = { ...edit, put: each(edit['put'], maskedServer) }
  }
  return masked
}
