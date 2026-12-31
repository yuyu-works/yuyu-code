// Shared contracts, permission intersection, compatibility matrix, and "will load" manifest
// types for isolated team task execution. Runs in both Node.js hosts and browser/mobile clients.

import type { Platform } from './platform'
import type { ProviderAuthKind, ProviderProtocol } from './providers'
import type { HarnessId, PermissionKind, ToolKind } from './thread'

/** Current schema version for the team isolated execution manifest. */
export const TEAM_ISOLATION_MANIFEST_VERSION = 1 as const

/**
 * Team task permission tiers in Phase 1, ordered from narrowest to widest.
 * Full access (`full-access` / `bypassPermissions`) is intentionally absent from this type:
 * Phase 1 never grants full access to team executions.
 */
export const TEAM_PERMISSION_LEVELS = ['none', 'read', 'write', 'commands'] as const
export type TeamPermissionLevel = (typeof TEAM_PERMISSION_LEVELS)[number]

/** Maximum permission tier allowed by product policy in Phase 1. */
export const TEAM_PRODUCT_HARD_CEILING: TeamPermissionLevel = 'commands'

/** Project membership roles mapped to execution ceilings. */
export const TEAM_PROJECT_ROLES = [
  'owner',
  'admin',
  'lead',
  'member',
  'reviewer',
  'viewer',
  'none',
] as const
export type TeamProjectRole = (typeof TEAM_PROJECT_ROLES)[number]

/** Capabilities unconditionally forbidden for team task execution in Phase 1. */
export const TEAM_FORBIDDEN_CAPABILITIES = [
  'full_access',
  'computer_use',
  'ssh',
  'auto_install',
  'external_publish',
  'read_other_sessions',
  'create_routines',
  'delegate',
  'git_push',
  'allow_always_grants',
  'personal_memory',
  'personal_skills',
  'personal_mcp',
  'personal_sync',
  'subscription_credential_forwarding',
] as const
export type TeamForbiddenCapability = (typeof TEAM_FORBIDDEN_CAPABILITIES)[number]

/** Layer that participated in narrowing the effective permission tier. */
export type TeamPermissionSource =
  | 'product_ceiling'
  | 'team_policy'
  | 'project_role'
  | 'project_policy'
  | 'local_binding'
  | 'user_choice'
  | 'adapter_capability'

/** Supported Linux sandbox enforcement backend, or `'none'` when unavailable. */
export type TeamSandboxBackend = 'linux-unshare' | 'linux-bwrap' | 'none'

/** Credential source for the model endpoint used by a team execution. */
export type TeamModelCredentialSource =
  | 'member_local_intranet_api'
  | 'none'
  | 'official_subscription_oauth'
  | 'shared_team_key'
  | 'yuyu_server_proxy'

/** Reason code explaining why automatic isolated execution is refused (`manual_only`). */
export type TeamExecutionUnsupportedCode =
  | 'unsupported_platform'
  | 'unsupported_adapter'
  | 'subscription_not_allowed'
  | 'model_destination_not_allowed'
  | 'sandbox_unavailable'
  | 'policy_denied'

/**
 * What an administrator can run so that this computer isolates tasks after all. It gives every
 * program on the computer more rights, not only this app: say so beside the commands.
 */
export interface TeamIsolationRemedy {
  /** Since 23.10 Ubuntu lets only programs with an AppArmor profile create user namespaces. */
  kind: 'ubuntu_user_namespaces'
  affects: 'whole_computer'
  /** For a terminal, in this order. */
  commands: string[]
}

/** Result of evaluating whether a `(platform, harness, apiMode, sandbox)` tuple may auto-run. */
export interface TeamExecutionSupport {
  supported: boolean
  mode: 'isolated_auto' | 'manual_only'
  platform: Platform
  harnessId: HarnessId
  sandboxBackend: TeamSandboxBackend
  reasonCode?: TeamExecutionUnsupportedCode
  reason?: string
  /** Only with `sandbox_unavailable`, and only if what is in the way is known. */
  remedy?: TeamIsolationRemedy
}

/** Organization / team policy limits governing a team task execution. */
export interface TeamPolicyLimits {
  policyVersion: string
  /** Unix timestamp (ms) after which the cached policy expires; null means no expiry check. */
  expiresAt: number | null
  maxLevel: TeamPermissionLevel
  allowedHarnesses: readonly HarnessId[]
  /** Allowed model API origins (`scheme://host[:port]`). Empty blocks all network egress. */
  allowedApiOrigins: readonly string[]
  /**
   * Policy IP/CIDR allowlist applied to every DNS-resolved address for allowed API origins.
   * Private IPv4 and IPv6 ULA addresses are denied by default unless explicitly matched here.
   */
  allowedApiCidrs?: readonly string[]
  allowNetworkEgress: boolean
  allowWorktreeWrite: boolean
  allowShellCommands: boolean
}

/** Inputs intersected to determine a run's effective permission envelope. */
export interface TeamPermissionInputs {
  now?: number
  teamPolicy: TeamPolicyLimits | null | undefined
  projectRole: TeamProjectRole | null | undefined
  projectMaxLevel?: TeamPermissionLevel | null
  localBindingMaxLevel?: TeamPermissionLevel | null
  userChoice: TeamPermissionLevel | null | undefined
  adapterMaxLevel: TeamPermissionLevel | null | undefined
}

/** Effective permission envelope produced by intersecting all governing layers. */
export interface TeamEffectivePermissions {
  effectiveLevel: TeamPermissionLevel
  productCeiling: TeamPermissionLevel
  teamPolicyLevel: TeamPermissionLevel
  projectRole: TeamProjectRole
  projectRoleLevel: TeamPermissionLevel
  projectPolicyLevel: TeamPermissionLevel
  localBindingLevel: TeamPermissionLevel
  userChoiceLevel: TeamPermissionLevel
  adapterLevel: TeamPermissionLevel
  clampedBy: TeamPermissionSource[]
  commandsRequireConfirmation: true
  allowAlwaysDisabled: true
  workspaceAccess: 'none' | 'read_only' | 'isolated_worktree_rw'
  networkAccess: 'none' | 'allowlisted_api_only'
  allowedEgressOrigins: string[]
  forbiddenCapabilities: readonly TeamForbiddenCapability[]
  deniedReason?: string
}

/** Model destination configuration supplied locally by the member. */
export interface TeamModelDestinationInput {
  providerName: string
  protocol: ProviderProtocol
  /** Full base URL of the member's intranet/company model API endpoint. */
  baseUrl: string
  modelId: string
  authKind: ProviderAuthKind
  credentialSource: TeamModelCredentialSource
  /** Optional custom non-auth headers; never includes Yuyu server forwarding. */
  headers?: Readonly<Record<string, string>>
  /** Member's local API key for the intranet endpoint; never persisted into shared state or logs. */
  localApiKey?: string | null
  /**
   * One of this computer's own providers, instead of `localApiKey` and `headers`. The host adds
   * them itself, so that no key travels, and only while the provider still is what is named here.
   */
  localProviderId?: string
}

/** Redacted model destination summary exposed in the "Will Load" manifest (never holds secrets). */
export interface TeamModelDestinationView {
  providerName: string
  protocol: ProviderProtocol
  endpointOrigin: string
  basePath: string
  modelId: string
  authKind: ProviderAuthKind
  credentialSource: 'member_local_intranet_api' | 'none'
  routedThroughYuyuServer: false
  subscriptionOAuthUsed: false
}

/** Plain-text approved team skill input staged read-only for a team run. */
export interface TeamApprovedSkillInput {
  id: string
  name: string
  version: string
  /** Relative filename under the skill directory (e.g. `SKILL.md`). Plain text only. */
  filename: string
  content: string
  /** Lowercase hex SHA-256 of UTF-8 `content`. */
  sha256: string
}

/** Manifest entry for an approved team skill (no secret or local path). */
export interface TeamManifestSkill {
  id: string
  name: string
  version: string
  filename: string
  sha256: string
  source: 'team_approved'
  format: 'plain_text'
}

/** Plain-text approved team prompt input. */
export interface TeamApprovedPromptInput {
  id: string
  name: string
  version: string
  content: string
  sha256: string
}

/** Manifest entry for an approved team prompt. */
export interface TeamManifestPrompt {
  id: string
  name: string
  version: string
  sha256: string
  source: 'team_approved'
}

/** Repository-committed instruction file discovered from the verified baseline commit. */
export interface TeamRepoInstructionEntry {
  path: string
  sha256: string
  source: 'repository'
  grantsPermissions: false
}

/** Identifying scope of a team task attempt. */
export interface TeamTaskScope {
  instanceId: string
  instanceName: string
  teamId: string
  teamName: string
  projectId: string
  projectName: string
  taskId: string
  attempt: number
}

/** Explicitly excluded personal data categories guaranteed never to load in a team run. */
export interface TeamExcludedPersonalState {
  personalSkillsLoaded: false
  personalPromptsLoaded: false
  personalMemoryLoaded: false
  projectMemoryLoaded: false
  botMemoryLoaded: false
  globalMemoryLoaded: false
  personalMcpLoaded: false
  personalCredentialsLoaded: false
  hostHomeAccessible: false
  otherWorktreesAccessible: false
  personalSyncEnabled: false
}

/**
 * Authoritative "Will Load" manifest exposed by the agent host before and during a team run.
 * Consumed by the desktop drawer showing exactly what team assets, repository instructions,
 * model destination, and permission bounds apply, and confirming no personal assets are loaded.
 */
export interface TeamExecutionManifest {
  schemaVersion: typeof TEAM_ISOLATION_MANIFEST_VERSION
  scope: TeamTaskScope
  compatibility: TeamExecutionSupport
  repository: {
    boundRepoId: string
    expectedRemoteUrl?: string | null
    branch: string
    baseCommit: string
    worktreeMode: 'isolated_clone'
    workspaceReadOnly: boolean
    repoInstructions: TeamRepoInstructionEntry[]
  }
  skills: TeamManifestSkill[]
  prompts: TeamManifestPrompt[]
  /** Phase 1 loads zero MCP servers in team isolated runs. */
  mcpServers: readonly []
  modelDestination: TeamModelDestinationView | null
  permissions: TeamEffectivePermissions
  excludedPersonal: TeamExcludedPersonalState
  visibility: {
    fullTranscriptVisibility: 'local_only'
    publishedSummaryVisibility: 'project_members'
  }
}

/** One-time tool confirmation options (never `allow_always`). */
export interface TeamToolConfirmationOption {
  id: 'allow_once' | 'reject_once'
  kind: Extract<PermissionKind, 'allow_once' | 'reject_once'>
  label: string
}

/** Pending per-tool confirmation request presented to the local user. */
export interface TeamToolConfirmationRequest {
  requestId: string
  runId: string
  toolCallId: string
  toolName: string
  toolKind: ToolKind
  /**
   * The command as the shell gets it, to the character. `executable` and `args` are its words without
   * quotes and line breaks, so they cannot be shown in its place. An older host sends only those.
   */
  command?: string
  executable?: string
  args?: string[]
  cwd: string
  networkCapability: 'none' | 'allowlisted_api_only'
  changeScope: 'read_only' | 'isolated_worktree' | 'outside_workspace' | 'unknown'
  targetPaths: string[]
  risk: 'safe' | 'risky' | 'destructive'
  reason: string
  createdAt: number
  expiresAt: number
  options: readonly [TeamToolConfirmationOption, TeamToolConfirmationOption]
}

export type TeamToolConfirmationDecision = 'allow_once' | 'reject_once'

/**
 * What a live run has to wait with. `confirmations`: nothing can be allowed, as while the member
 * has to sign in again. `all`: no tool starts and no model request leaves either, as while nobody
 * knows whether the run may go on.
 */
export const TEAM_RUN_HOLDS = ['none', 'confirmations', 'all'] as const
export type TeamRunHold = (typeof TEAM_RUN_HOLDS)[number]

export type TeamIsolatedRunStatus =
  | 'preparing'
  | 'running'
  | 'awaiting_confirmation'
  | 'stopping'
  | 'stopped'
  | 'revoked'
  | 'completed'
  | 'failed'

export type TeamAuditAction =
  | 'run_started'
  | 'run_rejected'
  | 'tool_allowed_auto'
  | 'tool_denied_policy'
  | 'tool_confirmation_requested'
  | 'tool_confirmation_allowed'
  | 'tool_confirmation_rejected'
  | 'tool_confirmation_timeout'
  | 'emergency_stop'
  | 'revoked'
  | 'run_completed'
  | 'run_failed'

/** Local audit record for an isolated team run (contains no secrets, paths, or raw commands). */
export interface TeamAuditEvent {
  at: number
  action: TeamAuditAction
  toolName?: string
  toolKind?: ToolKind
  requestId?: string
  code?: string
}

/** Live status snapshot of a local isolated team run. */
export interface TeamIsolatedRunSnapshot {
  runId: string
  status: TeamIsolatedRunStatus
  manifest: TeamExecutionManifest
  createdAt: number
  updatedAt: number
  endedAt: number | null
  pendingConfirmations: TeamToolConfirmationRequest[]
  audit: TeamAuditEvent[]
  worktreePreserved: boolean
  /** Whether every process of the run was seen to be gone. False too while it goes on. */
  processesGone: boolean
  stopReason: string | null
  revocationReason: string | null
  error: string | null
  resultSaveFailed?: true
}

/** Local repository inspection summary for a preserved isolated team worktree. */
export interface TeamWorktreeInspection {
  runId: string
  branch: string
  baseCommit: string
  exists: boolean
  /** The paths in it of what is not committed. */
  dirtyFiles: string[]
  /** Each ignored directory counts as one entry. */
  ignoredFiles?: number
  /** Commits unique to other local branches, excluding known remote history. */
  otherCommits?: number
  stashCount?: number
  /** Binds a departure preview to this revision, index and working files. Absent if unreadable. */
  contentDigest?: string
  aheadCommits: number
  /** The last commit in it, `baseCommit` before any; null when the worktree is gone. */
  headCommit: string | null
}

/** Parameters to check whether automatic isolated execution is supported for a combination. */
export interface TeamCheckSupportParams {
  harnessId: HarnessId
  teamPolicy?: TeamPolicyLimits | null
  projectRole?: TeamProjectRole | null
  projectMaxLevel?: TeamPermissionLevel | null
  localBindingMaxLevel?: TeamPermissionLevel | null
  userChoice?: TeamPermissionLevel | null
  modelDestination?: Omit<TeamModelDestinationInput, 'localApiKey'> | null
}

/** Parameters to build the "Will Load" manifest before starting an isolated run. */
export interface TeamPreviewManifestParams {
  scope: TeamTaskScope
  harnessId: HarnessId
  sourceRepoPath: string
  boundRepoId: string
  expectedRemoteUrl?: string | null
  /**
   * What the bound repository calls the team's one, `origin` unless given. Its address without
   * credentials becomes the worktree's `origin`.
   */
  remoteName?: string
  baseCommit: string
  teamPolicy: TeamPolicyLimits | null
  projectRole: TeamProjectRole
  projectMaxLevel?: TeamPermissionLevel | null
  localBindingMaxLevel?: TeamPermissionLevel | null
  userChoice: TeamPermissionLevel
  skills?: readonly TeamApprovedSkillInput[]
  prompts?: readonly TeamApprovedPromptInput[]
  modelDestination: Omit<TeamModelDestinationInput, 'localApiKey'> | null
}

/** Parameters to start a local isolated team execution (driven by local mock or verified task). */
export interface TeamStartRunParams extends Omit<TeamPreviewManifestParams, 'modelDestination'> {
  modelDestination: TeamModelDestinationInput | null
  /** Initial prompt text for the local mock/verified task. */
  initialPrompt?: string
  /** Optional override requiring per-call confirmation for file edits as well (default true). */
  confirmWrites?: boolean
  /** Timeout (ms) before an unanswered tool confirmation auto-rejects. */
  confirmationTimeoutMs?: number
  /** The run's ID, a UUID, for a caller that has to know it before the run starts. */
  runId?: string
  /** Ends the run, keeping its worktree, once the agent is done with `initialPrompt`. */
  endWhenDone?: boolean
}

/** Target selector for revoking active isolated runs. */
export type TeamRevokeTarget =
  { runId: string } | { teamId: string; projectId?: string; taskId?: string }

const PERMISSION_RANK: Readonly<Record<TeamPermissionLevel, number>> = {
  none: 0,
  read: 1,
  write: 2,
  commands: 3,
}

const ROLE_MAX_LEVEL: Readonly<Record<TeamProjectRole, TeamPermissionLevel>> = {
  owner: 'commands',
  admin: 'commands',
  lead: 'commands',
  member: 'commands',
  reviewer: 'none',
  viewer: 'none',
  none: 'none',
}

/** Phase 1 only verifies `pi` (RPC mode with direct intranet API) on Linux. */
export const TEAM_PHASE1_SUPPORTED_HARNESSES: readonly HarnessId[] = ['pi']

const YUYU_HOSTED_DOMAIN_RE = /(?:^|\.)(?:anzhiyu\.com|yuyu\.code|yuyucode\.com)$/i

export function isTeamPermissionLevel(value: unknown): value is TeamPermissionLevel {
  return typeof value === 'string' && (TEAM_PERMISSION_LEVELS as readonly string[]).includes(value)
}

export function isTeamProjectRole(value: unknown): value is TeamProjectRole {
  return typeof value === 'string' && (TEAM_PROJECT_ROLES as readonly string[]).includes(value)
}

export function teamPermissionRank(level: TeamPermissionLevel): number {
  return PERMISSION_RANK[level]
}

export function minTeamPermissionLevel(
  first: TeamPermissionLevel,
  ...rest: readonly (TeamPermissionLevel | null | undefined)[]
): TeamPermissionLevel {
  let lowest = first
  for (const level of rest) {
    if (level !== null && level !== undefined && PERMISSION_RANK[level] < PERMISSION_RANK[lowest]) {
      lowest = level
    }
  }
  return lowest
}

/**
 * Normalizes an API endpoint URL into a canonical origin (`scheme://host[:port]`) and base path,
 * rejecting embedded credentials, non-http(s) schemes, fragments, and query strings.
 */
export function normalizeTeamApiEndpoint(
  rawUrl: string,
): { origin: string; basePath: string; hostname: string } | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.search !== '' || parsed.hash !== '') return null
  if (!parsed.hostname) return null
  const basePath = parsed.pathname.replace(/\/+$/, '') || ''
  return {
    origin: parsed.origin.toLowerCase(),
    basePath,
    hostname: parsed.hostname.toLowerCase(),
  }
}

/** The origin that an entry of `allowedModelEndpoints` names, by its host or in an address. */
export function modelOriginOf(entry: string): string | null {
  const url = /^https?:\/\//i.test(entry) ? entry : `https://${entry}`
  return normalizeTeamApiEndpoint(url)?.origin ?? null
}

/** Normalizes a list of policy-approved API origins, dropping any invalid entries. */
export function normalizeAllowedApiOrigins(origins: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of origins) {
    const parsed = normalizeTeamApiEndpoint(raw)
    if (!parsed) continue
    if (seen.has(parsed.origin)) continue
    seen.add(parsed.origin)
    out.push(parsed.origin)
  }
  return out
}

/**
 * Computes the effective permission envelope by intersecting product hard ceiling, team policy,
 * project role, project policy, local machine binding, member per-run choice, and adapter
 * capability. Fails closed to `'none'` on missing, unknown, or expired policy inputs.
 */
export function intersectTeamPermissions(inputs: TeamPermissionInputs): TeamEffectivePermissions {
  const now = inputs.now ?? Date.now()
  const productCeiling: TeamPermissionLevel = TEAM_PRODUCT_HARD_CEILING
  const role: TeamProjectRole = isTeamProjectRole(inputs.projectRole) ? inputs.projectRole : 'none'
  const projectRoleLevel = ROLE_MAX_LEVEL[role]
  const projectPolicyLevel: TeamPermissionLevel =
    inputs.projectMaxLevel === undefined || inputs.projectMaxLevel === null
      ? productCeiling
      : isTeamPermissionLevel(inputs.projectMaxLevel)
        ? inputs.projectMaxLevel
        : 'none'
  const localBindingLevel: TeamPermissionLevel =
    inputs.localBindingMaxLevel === undefined || inputs.localBindingMaxLevel === null
      ? productCeiling
      : isTeamPermissionLevel(inputs.localBindingMaxLevel)
        ? inputs.localBindingMaxLevel
        : 'none'
  const userChoiceLevel: TeamPermissionLevel = isTeamPermissionLevel(inputs.userChoice)
    ? inputs.userChoice
    : 'none'
  const adapterLevel: TeamPermissionLevel = isTeamPermissionLevel(inputs.adapterMaxLevel)
    ? inputs.adapterMaxLevel
    : 'none'

  let teamPolicyLevel: TeamPermissionLevel = 'none'
  let deniedReason: string | undefined
  let allowedEgressOrigins: string[] = []
  let allowNetworkEgress = false

  if (!inputs.teamPolicy) {
    deniedReason = 'Team policy is missing; execution fails closed.'
  } else if (!isTeamPermissionLevel(inputs.teamPolicy.maxLevel)) {
    deniedReason = 'Team policy permission level is invalid; execution fails closed.'
  } else if (
    inputs.teamPolicy.expiresAt !== null &&
    (!Number.isFinite(inputs.teamPolicy.expiresAt) || inputs.teamPolicy.expiresAt <= now)
  ) {
    deniedReason = 'Team policy has expired; refresh policy before running.'
  } else {
    teamPolicyLevel = inputs.teamPolicy.maxLevel
    if (!inputs.teamPolicy.allowShellCommands) {
      teamPolicyLevel = minTeamPermissionLevel(teamPolicyLevel, 'write')
    }
    if (!inputs.teamPolicy.allowWorktreeWrite) {
      teamPolicyLevel = minTeamPermissionLevel(teamPolicyLevel, 'read')
    }
    allowNetworkEgress = inputs.teamPolicy.allowNetworkEgress
    allowedEgressOrigins = allowNetworkEgress
      ? normalizeAllowedApiOrigins(inputs.teamPolicy.allowedApiOrigins)
      : []
  }

  const layers: readonly [TeamPermissionSource, TeamPermissionLevel][] = [
    ['product_ceiling', productCeiling],
    ['team_policy', teamPolicyLevel],
    ['project_role', projectRoleLevel],
    ['project_policy', projectPolicyLevel],
    ['local_binding', localBindingLevel],
    ['user_choice', userChoiceLevel],
    ['adapter_capability', adapterLevel],
  ]

  let effectiveLevel: TeamPermissionLevel = productCeiling
  for (const [, level] of layers) {
    effectiveLevel = minTeamPermissionLevel(effectiveLevel, level)
  }

  const clampedBy = layers
    .filter(([, level]) => PERMISSION_RANK[level] === PERMISSION_RANK[effectiveLevel])
    .map(([source]) => source)

  if (effectiveLevel === 'none' && !deniedReason) {
    if (projectRoleLevel === 'none') {
      deniedReason = `Project role "${role}" is not permitted to execute team tasks.`
    } else if (adapterLevel === 'none') {
      deniedReason = 'Adapter or sandbox cannot enforce required team isolation.'
    } else if (userChoiceLevel === 'none') {
      deniedReason = 'Member has not granted execution permission for this run.'
    } else {
      deniedReason = 'Effective intersected permission is none.'
    }
  }

  const workspaceAccess: TeamEffectivePermissions['workspaceAccess'] =
    effectiveLevel === 'none'
      ? 'none'
      : effectiveLevel === 'read'
        ? 'read_only'
        : 'isolated_worktree_rw'

  const networkAccess: TeamEffectivePermissions['networkAccess'] =
    effectiveLevel !== 'none' && allowNetworkEgress && allowedEgressOrigins.length > 0
      ? 'allowlisted_api_only'
      : 'none'

  return {
    effectiveLevel,
    productCeiling,
    teamPolicyLevel,
    projectRole: role,
    projectRoleLevel,
    projectPolicyLevel,
    localBindingLevel,
    userChoiceLevel,
    adapterLevel,
    clampedBy,
    commandsRequireConfirmation: true,
    allowAlwaysDisabled: true,
    workspaceAccess,
    networkAccess,
    allowedEgressOrigins: networkAccess === 'allowlisted_api_only' ? allowedEgressOrigins : [],
    forbiddenCapabilities: TEAM_FORBIDDEN_CAPABILITIES,
    ...(deniedReason ? { deniedReason } : {}),
  }
}

/**
 * Validates that a model destination obeys the team hard boundaries:
 * - No official CLI subscription OAuth extraction or credential forwarding.
 * - No shared team API key distribution.
 * - No routing model traffic through Yuyu servers.
 * - Endpoint origin must be explicitly allowlisted by team policy.
 */
export function validateTeamModelDestination(
  destination: Omit<TeamModelDestinationInput, 'localApiKey'> | null | undefined,
  policy: TeamPolicyLimits | null | undefined,
):
  | { ok: true; view: TeamModelDestinationView }
  | { ok: false; code: TeamExecutionUnsupportedCode; reason: string } {
  if (!destination) {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'An explicit local/intranet model API endpoint is required for team execution.',
    }
  }
  if (destination.credentialSource === 'official_subscription_oauth') {
    return {
      ok: false,
      code: 'subscription_not_allowed',
      reason:
        'Official CLI subscriptions cannot be extracted or forwarded for isolated team execution; use a direct intranet API endpoint or handle the task manually.',
    }
  }
  if (destination.credentialSource === 'shared_team_key') {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'Shared team API keys are prohibited; each member uses their own local credential.',
    }
  }
  if (destination.credentialSource === 'yuyu_server_proxy') {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'Model requests must never be routed through Yuyu servers.',
    }
  }
  const normalized = normalizeTeamApiEndpoint(destination.baseUrl)
  if (!normalized) {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'Model API endpoint URL is invalid or contains embedded credentials.',
    }
  }
  if (YUYU_HOSTED_DOMAIN_RE.test(normalized.hostname)) {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'Model requests cannot target Yuyu service hosts.',
    }
  }
  if (!policy || !policy.allowNetworkEgress) {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'Team policy disables network egress to model APIs.',
    }
  }
  const allowedOrigins = normalizeAllowedApiOrigins(policy.allowedApiOrigins)
  if (!allowedOrigins.includes(normalized.origin)) {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: `Model endpoint origin "${normalized.origin}" is not in the team policy allowlist.`,
    }
  }
  const modelId = destination.modelId.trim()
  if (!modelId || /[\r\n\0]/.test(modelId)) {
    return {
      ok: false,
      code: 'model_destination_not_allowed',
      reason: 'Model ID is missing or invalid.',
    }
  }
  return {
    ok: true,
    view: {
      providerName: destination.providerName.trim() || 'Intranet API',
      protocol: destination.protocol,
      endpointOrigin: normalized.origin,
      basePath: normalized.basePath,
      modelId,
      authKind: destination.authKind,
      credentialSource: destination.credentialSource,
      routedThroughYuyuServer: false,
      subscriptionOAuthUsed: false,
    },
  }
}

/**
 * Evaluates whether automatic isolated team execution is supported for the requested platform,
 * adapter, sandbox capability, team policy, and model destination. Unsupported combinations
 * explicitly report `manual_only` and never fall back to an ordinary session.
 */
export function evaluateTeamExecutionSupport(input: {
  platform: Platform
  harnessId: HarnessId
  sandboxBackend: TeamSandboxBackend
  sandboxReason?: string | null
  sandboxRemedy?: TeamIsolationRemedy
  teamPolicy?: TeamPolicyLimits | null
  modelDestination?: Omit<TeamModelDestinationInput, 'localApiKey'> | null
  effectivePermissions?: TeamEffectivePermissions | null
}): TeamExecutionSupport {
  const { platform, harnessId, sandboxBackend } = input
  if (platform !== 'linux') {
    return {
      supported: false,
      mode: 'manual_only',
      platform,
      harnessId,
      sandboxBackend: 'none',
      reasonCode: 'unsupported_platform',
      reason: `Automatic isolated team execution is only supported on Linux in Phase 1 (current platform: ${platform}). Handle this task manually.`,
    }
  }
  if (!TEAM_PHASE1_SUPPORTED_HARNESSES.includes(harnessId)) {
    return {
      supported: false,
      mode: 'manual_only',
      platform,
      harnessId,
      sandboxBackend,
      reasonCode: 'unsupported_adapter',
      reason: `Adapter "${harnessId}" has not passed team isolation verification. Supported Phase 1 adapter: pi (direct intranet API). Handle this task manually.`,
    }
  }
  if (input.teamPolicy && !input.teamPolicy.allowedHarnesses.includes(harnessId)) {
    return {
      supported: false,
      mode: 'manual_only',
      platform,
      harnessId,
      sandboxBackend,
      reasonCode: 'policy_denied',
      reason: `Adapter "${harnessId}" is not allowed by the current team policy.`,
    }
  }
  if (sandboxBackend === 'none') {
    return {
      supported: false,
      mode: 'manual_only',
      platform,
      harnessId,
      sandboxBackend: 'none',
      reasonCode: 'sandbox_unavailable',
      reason:
        input.sandboxReason?.trim() ||
        'Linux namespace isolation is unavailable on this host; refusing to fall back to an unisolated session.',
      ...(input.sandboxRemedy ? { remedy: input.sandboxRemedy } : {}),
    }
  }
  if (input.modelDestination !== undefined) {
    const checked = validateTeamModelDestination(input.modelDestination, input.teamPolicy)
    if (!checked.ok) {
      return {
        supported: false,
        mode: 'manual_only',
        platform,
        harnessId,
        sandboxBackend,
        reasonCode: checked.code,
        reason: checked.reason,
      }
    }
  }
  if (input.effectivePermissions && input.effectivePermissions.effectiveLevel === 'none') {
    return {
      supported: false,
      mode: 'manual_only',
      platform,
      harnessId,
      sandboxBackend,
      reasonCode: 'policy_denied',
      reason: input.effectivePermissions.deniedReason ?? 'Effective team permission is none.',
    }
  }
  return {
    supported: true,
    mode: 'isolated_auto',
    platform,
    harnessId,
    sandboxBackend,
  }
}

/** Always returns the constant excluded-personal guarantee for team execution manifests. */
export function excludedPersonalState(): TeamExcludedPersonalState {
  return {
    personalSkillsLoaded: false,
    personalPromptsLoaded: false,
    personalMemoryLoaded: false,
    projectMemoryLoaded: false,
    botMemoryLoaded: false,
    globalMemoryLoaded: false,
    personalMcpLoaded: false,
    personalCredentialsLoaded: false,
    hostHomeAccessible: false,
    otherWorktreesAccessible: false,
    personalSyncEnabled: false,
  }
}

/** Deterministic, safe branch name containing both task identifier and attempt number. */
export function teamAttemptBranchName(taskId: string, attempt: number): string {
  const slug = taskId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.{2,}/g, '-')
    .slice(0, 48)
  const safeSlug = slug || 'task'
  const safeAttempt = Number.isSafeInteger(attempt) && attempt > 0 ? attempt : 1
  return `team/${safeSlug}/attempt-${safeAttempt}`
}
