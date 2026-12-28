import { isRecord } from './configured-mcp'
import type { ConfigReadResponse, JsonValue, SandboxMode, SandboxPolicy } from './protocol'
import type { ThreadWindow } from './context-windows'
import type { SkillPlan } from './skill-lists'

export function sandboxMode(policy: SandboxPolicy): SandboxMode {
  if (policy.type === 'readOnly') return 'read-only'
  if (policy.type === 'dangerFullAccess') return 'danger-full-access'
  return 'workspace-write'
}

/**
 * Extracts effective permission keys (`sandbox_mode`, `approval_policy`, `approvals_reviewer`)
 * from `config/read`, honoring `projectTrusted` so untrusted project layers can never escalate
 * the resolved mode.
 */
export function extractConfiguredPermissionConfig(
  response: ConfigReadResponse,
  projectTrusted: boolean,
): Record<string, unknown> {
  const readKey = (
    value: unknown,
    snake: string,
    camel: string,
  ): { present: boolean; value: unknown } => {
    if (!isRecord(value)) return { present: false, value: undefined }
    const raw =
      value[snake] !== undefined && value[snake] !== null
        ? value[snake]
        : value[camel] !== undefined && value[camel] !== null
          ? value[camel]
          : undefined
    return raw === undefined ? { present: false, value: undefined } : { present: true, value: raw }
  }
  const fields: ReadonlyArray<readonly [string, string]> = [
    ['sandbox_mode', 'sandboxMode'],
    ['approval_policy', 'approvalPolicy'],
    ['approvals_reviewer', 'approvalsReviewer'],
  ]
  const resolved: Record<string, unknown> = {}
  if (Array.isArray(response.layers) && response.layers.length > 0) {
    for (const [snake, camel] of fields) {
      let current: unknown = undefined
      let hasCurrent = false
      let ignoredProject = false
      for (const layer of [...response.layers].reverse()) {
        const entry = readKey(layer.config, snake, camel)
        if (!entry.present) continue
        const active = projectTrusted || layer.name?.type !== 'project'
        if (!active) {
          ignoredProject = true
          continue
        }
        current = entry.value
        hasCurrent = true
      }
      if (hasCurrent) {
        resolved[snake] = current
      } else if (!ignoredProject) {
        const fallback = readKey(response.config, snake, camel)
        if (fallback.present) resolved[snake] = fallback.value
      }
    }
    return resolved
  }
  for (const [snake, camel] of fields) {
    const entry = readKey(response.config, snake, camel)
    if (entry.present) resolved[snake] = entry.value
  }
  return resolved
}

/**
 * Per-session config Codex takes at start: the folder trusted only once the user let its own
 * `.codex` settings apply, and otherwise untrusted, which loads none of them and keeps app-server
 * from writing the folder as trusted into the user's own `config.toml`; Kettu's MCP, with the
 * folder's own servers off, since Kettu runs those the user let start; the question tool in
 * Default mode for interactive user sessions (including manually created sub-sessions; turned off
 * via `disableDefaultModeRequestUserInput` on delegated child sessions and automated runs so they
 * report blockers back to their parent instead of emitting dangling async question cards); `mcp_tool_list_changed` so
 * Codex refreshes MCP tools mid-session after `notifications/tools/list_changed`; and with Kettu's
 * memory Codex's own off, so it neither reads its memories nor makes them from it.
 */
export interface BuiltSessionConfig {
  config: Record<string, JsonValue>
  /** MCP server keys injected dynamically for this thread only (absent from `config.toml`). */
  dynamicMcpServers: ReadonlySet<string>
  /** `config/read` response reused when checking Codex's configured `service_tier`. */
  configResponse?: ConfigReadResponse | null
  window?: ThreadWindow
  skills?: SkillPlan
}
