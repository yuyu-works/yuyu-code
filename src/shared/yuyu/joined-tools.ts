import names from './own-tools.json'

export const KETTU_TOOLS: ReadonlySet<string> = new Set(names)

/** A single underscore joins the names. The double separator names a server explicitly. */
export function joinedToolName(name: string): string | undefined {
  if (/^mcp__\S+?__\S+$/.test(name)) return undefined
  return /^(?:mcp__?)?kettu_([\w-]+)$/.exec(name)?.[1]
}

export function hasUnlistedJoinedTool(title: string): boolean {
  if (!title.includes('kettu_')) return false
  return title.split(',').some((part) => {
    const tool = joinedToolName(part.trim())
    return tool !== undefined && !KETTU_TOOLS.has(tool)
  })
}
