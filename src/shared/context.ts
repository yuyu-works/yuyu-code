/** What fills a session's context, as the agent's own report breaks it down. */
export interface ContextBreakdown {
  model: string | null
  used: number
  size: number
  /** Auto-compact threshold in tokens when configured strictly below `size`. */
  autoCompactWindow?: number
  /** In the report's order, free space and the autocompact buffer included. */
  categories: { name: string; tokens: number; share: number | null }[]
  lists: ContextList[]
  observedAt: number
}

export interface ContextList {
  name: string
  items: { name: string; detail: string | null; tokens: string }[]
}

export interface ContextDefinitionEstimate {
  name: string
  tokens: number | null
}

export interface ContextEstimates {
  skills: ContextDefinitionEstimate[] | null
  mcpServers: ContextDefinitionEstimate[] | null
  /**
   * yuyu: Whether the agent sends an MCP tool's definition only once the model asks for it, rather
   * than every one with each request. Absent when it cannot tell, and from an older host.
   */
  toolsOnDemand?: boolean
}

/**
 * The last successful snapshot and the state of its refresh, shared with every viewer. It is sent
 * when it changes: its breakdown's `observedAt` is that of the read that first found it, and the
 * reads a running turn is followed with do not set `loading`.
 */
export interface ContextReport {
  key: string
  breakdown: ContextBreakdown | null
  loading: boolean
  error: string | null
}

export const CONTEXT_REFRESH_MS = 2_000
