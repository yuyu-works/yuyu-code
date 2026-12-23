// Authoritative host-side permission gate for isolated team task runs.
//
// Enforces:
// - Per-run cryptographic nonce validation (timing-safe).
// - Effective permission ceiling (approval NEVER widens beyond intersected team/role/user ceiling).
// - Hard denial of forbidden Phase 1 capabilities, `.git/` writes, workspace escapes, symlinks
//   escaping the isolated workspace, `git push`, and unclassifiable commands/paths.
// - Per-call interactive one-time confirmation (`allow_once` / `reject_once` only, NEVER
//   `allow_always` or sticky session grants) for every shell command and protected write.
// - Automatic fail-closed timeout and instant rejection of all pending confirmations on
//   emergency stop or revocation.

import { randomUUID, timingSafeEqual } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type {
  TeamEffectivePermissions,
  TeamRunHold,
  TeamToolConfirmationDecision,
  TeamToolConfirmationRequest,
} from '@shared/team-isolation'
import type { ToolKind } from '@shared/thread'
import {
  evaluateAgyCommand,
  isSensitiveReadPath,
  isSensitiveWritePath,
} from '../acp/agy-auto-policy'
import { realpathWithMissingTail } from '../canonical-path'
import { parsePermissionGatePayload, type PiPermissionGatePayload } from '../pi/permissions'
import { SANDBOX_HOME_DIR, SANDBOX_SKILLS_DIR, SANDBOX_WORKSPACE_DIR } from './env-sanitizer'

export const DEFAULT_TEAM_CONFIRMATION_TIMEOUT_MS = 5 * 60_000

const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls'])
const EDIT_TOOLS = new Set(['write', 'edit', 'delete', 'move'])
const EXEC_TOOLS = new Set(['bash', 'sh', 'shell', 'powershell'])

const FORBIDDEN_TOOL_EXACT = new Set([
  'codemode',
  'remember',
  'list_memories',
  'read_memory',
  'update_memory',
  'forget_memory',
  'invoke_subagent',
  'define_subagent',
  'manage_subagents',
  'send_message',
  'swarm',
  'schedule',
  'run_workflow',
  'create_artifact',
  'update_artifact',
  'delete_artifact',
])

const FORBIDDEN_TOOL_PREFIXES: readonly string[] = [
  'mcp__',
  'computer_',
  'ssh_',
  'memory_',
  'terminal_',
  'browser_',
  'device_',
  'sessions_',
  'delegate',
  'routine',
  'workflow',
]

// Early UX/audit rejection for `git push`. The hard boundary is the kernel's `--net` isolation: the
// checkout names the project's repository as `origin`, but nothing in it can reach the network.
const GIT_PUSH_RE =
  /(?:^|[\s;|&`(])git(?:\s+(?:-[A-Za-z](?:\s+\S+)?|--[a-z-]+(?:=\S+)?))*\s+push(?:\s|$|[;|&)])/i

export type TeamGateDecision =
  | { action: 'allow_auto'; toolKind: ToolKind; targetPaths: string[] }
  | { action: 'deny'; toolKind: ToolKind; code: string; reason: string }
  | { action: 'confirm'; request: TeamToolConfirmationRequest }

export interface ParsedShellCommand {
  executable: string
  args: string[]
  raw: string
}

/**
 * Extracts the executable name and arguments from a shell command string for confirmation UI.
 * Returns null when the command is empty or syntactically unterminated (fail closed).
 */
export function parseShellCommandForConfirmation(raw: string): ParsedShellCommand | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let escaped = false
  let hasToken = false

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (escaped) {
      current += ch
      hasToken = true
      escaped = false
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < trimmed.length) {
        escaped = true
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '\\') {
      escaped = true
      hasToken = true
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote !== null || escaped) return null
  if (hasToken) tokens.push(current)
  if (tokens.length === 0 || !tokens[0]) return null
  return {
    executable: tokens[0],
    args: tokens.slice(1),
    raw: trimmed,
  }
}

function constantTimeNonceEquals(expected: string, actual: string): boolean {
  if (!expected || !actual) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function isForbiddenToolName(toolName: string): boolean {
  const lower = toolName.trim().toLowerCase()
  if (!lower) return true
  if (FORBIDDEN_TOOL_EXACT.has(lower)) return true
  return FORBIDDEN_TOOL_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

function isInsidePosixRoot(target: string, root: string): boolean {
  const normRoot = root.endsWith('/') && root !== '/' ? root.slice(0, -1) : root
  return target === normRoot || target.startsWith(`${normRoot}/`)
}

function hasGitSegment(posixPath: string): boolean {
  return posixPath === '/.git' || posixPath.endsWith('/.git') || posixPath.includes('/.git/')
}

function extractRawToolPaths(
  toolName: string,
  input: Record<string, unknown>,
  defaultCwd: string,
): string[] | null {
  const paths: string[] = []
  const take = (key: string): boolean => {
    if (!(key in input) || input[key] === undefined) return true
    if (typeof input[key] !== 'string' || input[key].trim() === '' || input[key].includes('\0')) {
      return false
    }
    if (!paths.includes(input[key])) paths.push(input[key])
    return true
  }
  const pathKeys = [
    'path',
    'file_path',
    'target',
    'destination',
    'dest',
    'source',
    'from',
    'src',
    'old_path',
    'new_path',
  ]
  for (const key of pathKeys) {
    if (!take(key)) return null
  }
  if (paths.length === 0) {
    if (toolName === 'grep' || toolName === 'find' || toolName === 'ls') {
      return [defaultCwd]
    }
    return null
  }
  return paths
}

function resolveSandboxPathLexical(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    return path.posix.resolve(SANDBOX_HOME_DIR, trimmed.slice(2))
  }
  return path.posix.resolve(SANDBOX_WORKSPACE_DIR, trimmed)
}

/**
 * Verifies a sandbox path stays inside `/workspace` (or `/team-skills` when `allowSkillsRoot` is
 * true) AND resolves any on-disk symlinks against the real host workspace/skills roots so a
 * symlink cannot escape the workspace.
 */
async function resolveAndVerifyHostPath(input: {
  rawPath: string
  hostWorkspacePath: string
  hostSkillsPath?: string | null
  allowSkillsRoot: boolean
}): Promise<
  | { ok: true; sandboxPath: string; hostCanonicalPath: string }
  | { ok: false; code: string; reason: string }
> {
  const lexical = resolveSandboxPathLexical(input.rawPath)
  if (!lexical) {
    return {
      ok: false,
      code: 'unclassifiable_target',
      reason: 'Path argument is empty or malformed.',
    }
  }

  const inWorkspace = isInsidePosixRoot(lexical, SANDBOX_WORKSPACE_DIR)
  const inSkills = input.allowSkillsRoot && isInsidePosixRoot(lexical, SANDBOX_SKILLS_DIR)
  if (!inWorkspace && !inSkills) {
    return {
      ok: false,
      code: 'outside_workspace',
      reason: `Path "${input.rawPath}" lies outside the isolated team workspace.`,
    }
  }

  const sandboxRoot = inWorkspace ? SANDBOX_WORKSPACE_DIR : SANDBOX_SKILLS_DIR
  const hostRoot = inWorkspace ? input.hostWorkspacePath : input.hostSkillsPath
  if (!hostRoot) {
    return {
      ok: false,
      code: 'outside_workspace',
      reason: `No isolated root is mounted for "${input.rawPath}".`,
    }
  }

  const rel = path.posix.relative(sandboxRoot, lexical)
  if (rel.startsWith('..') || path.posix.isAbsolute(rel)) {
    return {
      ok: false,
      code: 'outside_workspace',
      reason: `Path "${input.rawPath}" escapes the isolated root.`,
    }
  }

  const hostCandidate = rel === '' ? hostRoot : path.join(hostRoot, ...rel.split('/'))
  const [canonicalRoot, canonicalTarget] = await Promise.all([
    realpath(hostRoot).catch(() => null),
    realpathWithMissingTail(hostCandidate, 'linux'),
  ])
  if (!canonicalRoot || !canonicalTarget) {
    return {
      ok: false,
      code: 'unclassifiable_target',
      reason: `Could not canonicalize path "${input.rawPath}" safely.`,
    }
  }

  const hostRel = path.relative(canonicalRoot, canonicalTarget)
  if (hostRel.startsWith('..') || path.isAbsolute(hostRel)) {
    return {
      ok: false,
      code: 'symlink_escape',
      reason: `Symlink at "${input.rawPath}" resolves outside the isolated team root.`,
    }
  }

  const canonicalSandbox =
    hostRel === '' ? sandboxRoot : path.posix.join(sandboxRoot, ...hostRel.split(path.sep))
  return {
    ok: true,
    sandboxPath: canonicalSandbox,
    hostCanonicalPath: canonicalTarget,
  }
}

export interface TeamPermissionGateOptions {
  runId: string
  permissionNonce: string
  permissions: TeamEffectivePermissions
  hostWorkspacePath: string
  hostSkillsPath?: string | null
  /** Require one-time confirmation for every write/edit too (default true). */
  confirmWrites?: boolean
  confirmationTimeoutMs?: number
  now?: () => number
  onConfirmationRequested?: (request: TeamToolConfirmationRequest) => void
  onConfirmationSettled?: (
    requestId: string,
    outcome: 'allowed' | 'rejected' | 'timeout' | 'cancelled',
  ) => void
  onAudit?: (event: {
    action:
      | 'tool_allowed_auto'
      | 'tool_denied_policy'
      | 'tool_confirmation_requested'
      | 'tool_confirmation_allowed'
      | 'tool_confirmation_rejected'
      | 'tool_confirmation_timeout'
    toolName?: string
    toolKind?: ToolKind
    requestId?: string
    code?: string
  }) => void
}

interface PendingConfirmationEntry {
  request: TeamToolConfirmationRequest
  resolve: (allowed: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Stateful per-run permission gate that evaluates every tool call from an isolated team adapter
 * and holds interactive one-time confirmations until answered, timed out, stopped, or revoked.
 */
export class TeamPermissionGate {
  private readonly pending = new Map<string, PendingConfirmationEntry>()
  private closedReason: string | null = null
  private hold: TeamRunHold = 'none'
  private held: Array<() => void> = []
  private readonly confirmWrites: boolean
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(private readonly options: TeamPermissionGateOptions) {
    this.confirmWrites = options.confirmWrites ?? true
    this.timeoutMs = options.confirmationTimeoutMs ?? DEFAULT_TEAM_CONFIRMATION_TIMEOUT_MS
    this.now = options.now ?? Date.now
  }

  get isClosed(): boolean {
    return this.closedReason !== null
  }

  pendingRequests(): TeamToolConfirmationRequest[] {
    return [...this.pending.values()].map((entry) => entry.request)
  }

  /** Makes new tools wait, or lets those that wait go on. Nothing can be allowed on any hold. */
  setHold(hold: TeamRunHold): void {
    this.hold = hold
    if (hold !== 'all') this.release()
  }

  private release(): void {
    const held = this.held
    this.held = []
    for (const goOn of held) goOn()
  }

  /** Decides on a tool once nothing holds the run, by what is on the disk then. */
  private async evaluateUnheld(rawPayload: string | undefined): Promise<TeamGateDecision> {
    for (;;) {
      while (this.hold === 'all' && this.closedReason === null) {
        await new Promise<void>((resolve) => this.held.push(resolve))
      }
      const decision = await this.evaluateRawPayload(rawPayload)
      if (this.hold !== 'all' || this.closedReason !== null || decision.action === 'deny') {
        return this.closedReason === null ? decision : this.evaluateRawPayload(rawPayload)
      }
    }
  }

  /** Pure/canonicalized decision for a raw `__kettu_permission__` JSON payload. */
  async evaluateRawPayload(rawPayload: string | undefined): Promise<TeamGateDecision> {
    if (this.closedReason !== null) {
      return {
        action: 'deny',
        toolKind: 'other',
        code: 'run_not_active',
        reason: this.closedReason,
      }
    }
    const payload = parsePermissionGatePayload(rawPayload)
    if (!payload) {
      return {
        action: 'deny',
        toolKind: 'other',
        code: 'malformed_gate_payload',
        reason: 'Malformed permission gate payload; failing closed.',
      }
    }
    return this.evaluatePayload(payload)
  }

  async evaluatePayload(payload: PiPermissionGatePayload): Promise<TeamGateDecision> {
    if (this.closedReason !== null) {
      return {
        action: 'deny',
        toolKind: 'other',
        code: 'run_not_active',
        reason: this.closedReason,
      }
    }
    if (!constantTimeNonceEquals(this.options.permissionNonce, payload.nonce)) {
      return {
        action: 'deny',
        toolKind: 'other',
        code: 'invalid_nonce',
        reason: 'Permission gate nonce verification failed.',
      }
    }
    if (this.options.permissions.effectiveLevel === 'none') {
      return {
        action: 'deny',
        toolKind: 'other',
        code: 'policy_denied',
        reason: this.options.permissions.deniedReason ?? 'Effective team permission is none.',
      }
    }

    const toolName = payload.toolName.trim()
    if (isForbiddenToolName(toolName)) {
      return {
        action: 'deny',
        toolKind: 'other',
        code: 'forbidden_capability',
        reason: `Tool "${toolName}" is prohibited in Phase 1 team isolated execution.`,
      }
    }

    // 1. Read & search tools.
    if (READ_TOOLS.has(toolName)) {
      const toolKind: ToolKind = toolName === 'read' ? 'read' : 'search'
      const rawPaths = extractRawToolPaths(toolName, payload.input, SANDBOX_WORKSPACE_DIR)
      if (!rawPaths) {
        return {
          action: 'deny',
          toolKind,
          code: 'unclassifiable_target',
          reason: `Tool "${toolName}" supplied no valid target path.`,
        }
      }
      const verifiedPaths: string[] = []
      let sensitiveTarget: string | null = null
      for (const rawPath of rawPaths) {
        const resolved = await resolveAndVerifyHostPath({
          rawPath,
          hostWorkspacePath: this.options.hostWorkspacePath,
          hostSkillsPath: this.options.hostSkillsPath,
          allowSkillsRoot: true,
        })
        if (!resolved.ok) {
          return {
            action: 'deny',
            toolKind,
            code: resolved.code,
            reason: resolved.reason,
          }
        }
        verifiedPaths.push(resolved.sandboxPath)
        if (
          isSensitiveReadPath(
            resolved.sandboxPath,
            SANDBOX_WORKSPACE_DIR,
            'linux',
            SANDBOX_HOME_DIR,
          )
        ) {
          sensitiveTarget = resolved.sandboxPath
        }
      }
      if (sensitiveTarget !== null) {
        return {
          action: 'confirm',
          request: this.buildConfirmationRequest({
            payload,
            toolKind,
            targetPaths: verifiedPaths,
            changeScope: 'read_only',
            risk: 'risky',
            reason: `Sensitive file read requires explicit one-time confirmation: ${sensitiveTarget}`,
          }),
        }
      }
      return { action: 'allow_auto', toolKind, targetPaths: verifiedPaths }
    }

    // 2. File edit / write / delete / move tools.
    if (EDIT_TOOLS.has(toolName)) {
      const toolKind: ToolKind =
        toolName === 'delete' ? 'delete' : toolName === 'move' ? 'move' : 'edit'
      // Approval NEVER widens past the effective permission ceiling.
      if (this.options.permissions.effectiveLevel === 'read') {
        return {
          action: 'deny',
          toolKind,
          code: 'exceeds_effective_level',
          reason:
            'Write/edit tool exceeds the effective read-only permission ceiling and cannot be approved.',
        }
      }
      const rawPaths = extractRawToolPaths(toolName, payload.input, SANDBOX_WORKSPACE_DIR)
      if (!rawPaths) {
        return {
          action: 'deny',
          toolKind,
          code: 'unclassifiable_target',
          reason: `Tool "${toolName}" supplied no valid target path.`,
        }
      }
      const verifiedPaths: string[] = []
      let sensitiveReason: string | null = null
      for (const rawPath of rawPaths) {
        const resolved = await resolveAndVerifyHostPath({
          rawPath,
          hostWorkspacePath: this.options.hostWorkspacePath,
          hostSkillsPath: this.options.hostSkillsPath,
          allowSkillsRoot: false,
        })
        if (!resolved.ok) {
          return {
            action: 'deny',
            toolKind,
            code: resolved.code,
            reason: resolved.reason,
          }
        }
        if (hasGitSegment(resolved.sandboxPath)) {
          return {
            action: 'deny',
            toolKind,
            code: 'git_metadata_protected',
            reason: 'Direct writes to .git metadata are prohibited in team isolated execution.',
          }
        }
        const sensitiveWrite = isSensitiveWritePath(
          resolved.sandboxPath,
          SANDBOX_WORKSPACE_DIR,
          'linux',
          SANDBOX_HOME_DIR,
        )
        if (sensitiveWrite.sensitive) {
          sensitiveReason = `Sensitive file modification requires confirmation: ${sensitiveWrite.label}`
        }
        verifiedPaths.push(resolved.sandboxPath)
      }

      if (this.confirmWrites || sensitiveReason !== null || toolKind === 'delete') {
        return {
          action: 'confirm',
          request: this.buildConfirmationRequest({
            payload,
            toolKind,
            targetPaths: verifiedPaths,
            changeScope: 'isolated_worktree',
            risk: toolKind === 'delete' ? 'destructive' : sensitiveReason ? 'risky' : 'safe',
            reason:
              sensitiveReason ??
              `Isolated worktree ${toolName} requires one-time confirmation on ${verifiedPaths.join(', ')}.`,
          }),
        }
      }
      return { action: 'allow_auto', toolKind, targetPaths: verifiedPaths }
    }

    // 3. Shell execution tools: ALWAYS require per-call confirmation and NEVER widen past ceiling.
    if (EXEC_TOOLS.has(toolName)) {
      if (this.options.permissions.effectiveLevel !== 'commands') {
        return {
          action: 'deny',
          toolKind: 'execute',
          code: 'exceeds_effective_level',
          reason: `Shell command execution exceeds the effective "${this.options.permissions.effectiveLevel}" permission ceiling and cannot be approved.`,
        }
      }
      const rawCommand = typeof payload.input.command === 'string' ? payload.input.command : ''
      const parsed = parseShellCommandForConfirmation(rawCommand)
      if (!parsed) {
        return {
          action: 'deny',
          toolKind: 'execute',
          code: 'unclassifiable_command',
          reason: 'Shell command is empty or could not be parsed reliably; refusing to execute.',
        }
      }
      // Early UX denial for git push; the authoritative anti-push boundary is the isolated `--net`
      // namespace, since the checkout does have an `origin`.
      if (GIT_PUSH_RE.test(parsed.raw)) {
        return {
          action: 'deny',
          toolKind: 'execute',
          code: 'forbidden_capability',
          reason:
            'Automatic git push is prohibited in Phase 1; push manually from your own Git client.',
        }
      }
      const verdict = evaluateAgyCommand(parsed.raw, {
        cwd: SANDBOX_WORKSPACE_DIR,
        autoMode: false,
        allowed: undefined,
        platform: 'linux',
        shell: 'posix',
        homeDir: SANDBOX_HOME_DIR,
      })
      return {
        action: 'confirm',
        request: this.buildConfirmationRequest({
          payload,
          toolKind: 'execute',
          command: rawCommand,
          executable: parsed.executable,
          args: parsed.args,
          targetPaths: [],
          changeScope:
            this.options.permissions.workspaceAccess === 'isolated_worktree_rw'
              ? 'isolated_worktree'
              : 'read_only',
          risk: verdict.safe ? 'safe' : verdict.risk,
          reason:
            verdict.reason ??
            'Every shell command in a team isolated run requires explicit one-time confirmation.',
        }),
      }
    }

    // 4. Any unknown or unclassifiable tool fails closed.
    return {
      action: 'deny',
      toolKind: 'other',
      code: 'unclassifiable_tool',
      reason: `Unknown tool "${toolName}" cannot be safely evaluated and is blocked.`,
    }
  }

  /**
   * Evaluates a raw permission gate payload and, when confirmation is needed, pauses until the
   * local user submits `allow_once` or `reject_once` (or timeout / stop / revocation fires).
   */
  async handleGateConfirm(rawPayload: string | undefined): Promise<boolean> {
    const decision = await this.evaluateUnheld(rawPayload)
    if (decision.action === 'allow_auto') {
      this.options.onAudit?.({
        action: 'tool_allowed_auto',
        toolKind: decision.toolKind,
      })
      return true
    }
    if (decision.action === 'deny') {
      this.options.onAudit?.({
        action: 'tool_denied_policy',
        toolKind: decision.toolKind,
        code: decision.code,
      })
      return false
    }

    const { request } = decision
    this.options.onAudit?.({
      action: 'tool_confirmation_requested',
      toolName: request.toolName,
      toolKind: request.toolKind,
      requestId: request.requestId,
    })

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(
        () => {
          const entry = this.pending.get(request.requestId)
          if (!entry) return
          this.pending.delete(request.requestId)
          this.options.onAudit?.({
            action: 'tool_confirmation_timeout',
            toolName: request.toolName,
            toolKind: request.toolKind,
            requestId: request.requestId,
          })
          this.options.onConfirmationSettled?.(request.requestId, 'timeout')
          entry.resolve(false)
        },
        Math.max(10, this.timeoutMs),
      )

      this.pending.set(request.requestId, { request, resolve, timer })
      this.options.onConfirmationRequested?.(request)
    })
  }

  /**
   * Submits a one-time user decision (`allow_once` or `reject_once`) for a pending request.
   * Returns false if the run is closed or held, or the request no longer exists.
   */
  answer(requestId: string, decision: TeamToolConfirmationDecision): boolean {
    if (this.closedReason !== null) return false
    if (this.hold !== 'none' && decision === 'allow_once') return false
    const entry = this.pending.get(requestId)
    if (!entry) return false
    this.pending.delete(requestId)
    clearTimeout(entry.timer)
    const allowed = decision === 'allow_once'
    this.options.onAudit?.({
      action: allowed ? 'tool_confirmation_allowed' : 'tool_confirmation_rejected',
      toolName: entry.request.toolName,
      toolKind: entry.request.toolKind,
      requestId,
    })
    this.options.onConfirmationSettled?.(requestId, allowed ? 'allowed' : 'rejected')
    entry.resolve(allowed)
    return true
  }

  /** Immediately rejects all pending and future tool calls (used on stop or revocation). */
  close(reason: string): number {
    if (this.closedReason === null) this.closedReason = reason
    const count = this.pending.size
    for (const [requestId, entry] of this.pending) {
      clearTimeout(entry.timer)
      this.options.onConfirmationSettled?.(requestId, 'cancelled')
      entry.resolve(false)
    }
    this.pending.clear()
    this.release()
    return count
  }

  private buildConfirmationRequest(input: {
    payload: PiPermissionGatePayload
    toolKind: ToolKind
    command?: string
    executable?: string
    args?: string[]
    targetPaths: string[]
    changeScope: TeamToolConfirmationRequest['changeScope']
    risk: TeamToolConfirmationRequest['risk']
    reason: string
  }): TeamToolConfirmationRequest {
    const createdAt = this.now()
    return {
      requestId: randomUUID(),
      runId: this.options.runId,
      toolCallId: input.payload.toolCallId,
      toolName: input.payload.toolName,
      toolKind: input.toolKind,
      ...(input.command !== undefined ? { command: input.command } : {}),
      ...(input.executable !== undefined ? { executable: input.executable } : {}),
      ...(input.args !== undefined ? { args: input.args } : {}),
      cwd: SANDBOX_WORKSPACE_DIR,
      networkCapability: this.options.permissions.networkAccess,
      changeScope: input.changeScope,
      targetPaths: input.targetPaths,
      risk: input.risk,
      reason: input.reason,
      createdAt,
      expiresAt: createdAt + this.timeoutMs,
      options: [
        { id: 'allow_once', kind: 'allow_once', label: 'Allow once' },
        { id: 'reject_once', kind: 'reject_once', label: 'Reject' },
      ],
    }
  }
}
