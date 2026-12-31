const APP_PREFIX = /^(?:kettu|yuyu)_/

/** Names kept for the app when adding or renaming an MCP server. */
export function isAppMcpName(name: string): boolean {
  return name === 'kettu' || name === 'yuyu' || name === 'yuyu-code' || APP_PREFIX.test(name)
}

/** Remove repeated prefixes before trimming punctuation from a catalog name. */
export function mcpNameBase(name: string): string {
  return name.replace(/^(?:(?:kettu|yuyu)_[-_]*)+/, '') || 'server'
}

/** Number the name within the library's 48-character limit. */
export function availableMcpName(wanted: string, taken: ReadonlySet<string>): string {
  const base = mcpNameBase(wanted)
  let name = base
  for (let i = 2; isAppMcpName(name) || taken.has(name.toLowerCase()); i++) {
    const suffix = `-${i}`
    name = base.slice(0, 48 - suffix.length) + suffix
  }
  return name
}
