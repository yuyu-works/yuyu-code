// Strict runtime input validators for `teamIsolation.*` AgentHost RPC methods.

import type { Platform } from '@shared/platform'
import { PROVIDER_PROTOCOLS, type ProviderAuthKind, type ProviderProtocol } from '@shared/providers'
import {
  isTeamPermissionLevel,
  isTeamProjectRole,
  TEAM_RUN_HOLDS,
  type TeamApprovedPromptInput,
  type TeamApprovedSkillInput,
  type TeamCheckSupportParams,
  type TeamModelCredentialSource,
  type TeamModelDestinationInput,
  type TeamPermissionLevel,
  type TeamPolicyLimits,
  type TeamPreviewManifestParams,
  type TeamProjectRole,
  type TeamRevokeTarget,
  type TeamRunHold,
  type TeamStartRunParams,
  type TeamTaskScope,
  type TeamToolConfirmationDecision,
} from '@shared/team-isolation'
import { PROVIDER_ID_RE } from '@shared/providers'
import { isHarnessId, type HarnessId } from '@shared/thread'
import { invalidParams } from '../errors'
import { isAbsolutePath } from '../paths'

const MAX_ID = 128
const MAX_NAME = 256
const MAX_URL = 2048
const MAX_PATH = 4096
const MAX_TEXT = 256 * 1024
const MAX_HEADERS = 32
const MAX_ORIGINS = 64
const MAX_HARNESSES = 32
const MAX_SKILLS = 32
const MAX_PROMPTS = 16
/** A run's ID names its folder. */
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const AUTH_KINDS = new Set<ProviderAuthKind>(['bearer', 'x-api-key', 'none'])
const CREDENTIAL_SOURCES = new Set<TeamModelCredentialSource>([
  'member_local_intranet_api',
  'none',
  'official_subscription_oauth',
  'shared_team_key',
  'yuyu_server_proxy',
])

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidParams(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function reqString(o: Record<string, unknown>, key: string, maxLen: number): string {
  const value = o[key]
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) {
    throw invalidParams(`${key} must be a non-empty string (max ${maxLen} chars)`)
  }
  if (value.includes('\0')) throw invalidParams(`${key} contains a NUL byte`)
  return value
}

function optString(o: Record<string, unknown>, key: string, maxLen: number): string | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > maxLen || value.includes('\0')) {
    throw invalidParams(`${key} must be a string (max ${maxLen} chars)`)
  }
  return value
}

function reqBool(o: Record<string, unknown>, key: string): boolean {
  if (typeof o[key] !== 'boolean') throw invalidParams(`${key} must be a boolean`)
  return o[key]
}

function reqHarness(o: Record<string, unknown>, key = 'harnessId'): HarnessId {
  const value = o[key]
  if (!isHarnessId(value)) throw invalidParams(`${key} is not a valid harness id`)
  return value
}

function optLevel(o: Record<string, unknown>, key: string): TeamPermissionLevel | null | undefined {
  const value = o[key]
  if (value === undefined || value === null) return value
  if (!isTeamPermissionLevel(value)) throw invalidParams(`${key} is not a valid team level`)
  return value
}

function reqLevel(o: Record<string, unknown>, key: string): TeamPermissionLevel {
  const value = o[key]
  if (!isTeamPermissionLevel(value)) throw invalidParams(`${key} is not a valid team level`)
  return value
}

function reqRole(o: Record<string, unknown>, key = 'projectRole'): TeamProjectRole {
  const value = o[key]
  if (!isTeamProjectRole(value)) throw invalidParams(`${key} is not a valid project role`)
  return value
}

function optRole(
  o: Record<string, unknown>,
  key = 'projectRole',
): TeamProjectRole | null | undefined {
  const value = o[key]
  if (value === undefined || value === null) return value
  if (!isTeamProjectRole(value)) throw invalidParams(`${key} is not a valid project role`)
  return value
}

function validatePolicy(raw: unknown): TeamPolicyLimits | null {
  if (raw === null) return null
  const o = asObject(raw, 'teamPolicy')
  const expiresAt = o.expiresAt
  if (
    expiresAt !== null &&
    (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt < 0)
  ) {
    throw invalidParams('teamPolicy.expiresAt must be a non-negative number or null')
  }
  if (!Array.isArray(o.allowedHarnesses) || o.allowedHarnesses.length > MAX_HARNESSES) {
    throw invalidParams('teamPolicy.allowedHarnesses must be an array')
  }
  const allowedHarnesses: HarnessId[] = []
  for (const item of o.allowedHarnesses) {
    if (!isHarnessId(item)) throw invalidParams('teamPolicy.allowedHarnesses contains invalid id')
    allowedHarnesses.push(item)
  }
  if (!Array.isArray(o.allowedApiOrigins) || o.allowedApiOrigins.length > MAX_ORIGINS) {
    throw invalidParams('teamPolicy.allowedApiOrigins must be an array')
  }
  const allowedApiOrigins: string[] = []
  for (const item of o.allowedApiOrigins) {
    if (
      typeof item !== 'string' ||
      item.length === 0 ||
      item.length > MAX_URL ||
      item.includes('\0')
    ) {
      throw invalidParams('teamPolicy.allowedApiOrigins contains invalid origin')
    }
    allowedApiOrigins.push(item)
  }
  let allowedApiCidrs: string[] | undefined
  if (o.allowedApiCidrs !== undefined) {
    if (!Array.isArray(o.allowedApiCidrs) || o.allowedApiCidrs.length > MAX_ORIGINS) {
      throw invalidParams('teamPolicy.allowedApiCidrs must be an array')
    }
    allowedApiCidrs = []
    for (const item of o.allowedApiCidrs) {
      if (
        typeof item !== 'string' ||
        item.length === 0 ||
        item.length > 64 ||
        item.includes('\0')
      ) {
        throw invalidParams('teamPolicy.allowedApiCidrs contains invalid entry')
      }
      allowedApiCidrs.push(item)
    }
  }
  return {
    policyVersion: reqString(o, 'policyVersion', MAX_ID),
    expiresAt,
    maxLevel: reqLevel(o, 'maxLevel'),
    allowedHarnesses,
    allowedApiOrigins,
    ...(allowedApiCidrs !== undefined ? { allowedApiCidrs } : {}),
    allowNetworkEgress: reqBool(o, 'allowNetworkEgress'),
    allowWorktreeWrite: reqBool(o, 'allowWorktreeWrite'),
    allowShellCommands: reqBool(o, 'allowShellCommands'),
  }
}

function validateHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined
  const o = asObject(raw, 'headers')
  const entries = Object.entries(o)
  if (entries.length > MAX_HEADERS) throw invalidParams('Too many headers')
  const out: Record<string, string> = {}
  for (const [k, v] of entries) {
    if (!k || k.length > 128 || /[\r\n\0:]/.test(k)) throw invalidParams('Invalid header name')
    if (typeof v !== 'string' || v.length > 2048 || /[\r\n\0]/.test(v)) {
      throw invalidParams('Invalid header value')
    }
    out[k] = v
  }
  return out
}

function validateModelDestination(
  raw: unknown,
  allowApiKey: boolean,
): TeamModelDestinationInput | null {
  if (raw === null) return null
  const o = asObject(raw, 'modelDestination')
  const protocol = o.protocol
  if (
    typeof protocol !== 'string' ||
    !(PROVIDER_PROTOCOLS as readonly string[]).includes(protocol)
  ) {
    throw invalidParams('modelDestination.protocol is invalid')
  }
  const authKind = o.authKind
  if (typeof authKind !== 'string' || !AUTH_KINDS.has(authKind as ProviderAuthKind)) {
    throw invalidParams('modelDestination.authKind is invalid')
  }
  const credentialSource = o.credentialSource
  if (
    typeof credentialSource !== 'string' ||
    !CREDENTIAL_SOURCES.has(credentialSource as TeamModelCredentialSource)
  ) {
    throw invalidParams('modelDestination.credentialSource is invalid')
  }
  const headers = validateHeaders(o.headers)
  let localApiKey: string | null | undefined
  if (allowApiKey && o.localApiKey !== undefined) {
    if (o.localApiKey === null) {
      localApiKey = null
    } else if (
      typeof o.localApiKey === 'string' &&
      o.localApiKey.length <= 4096 &&
      !/[\r\n\0]/.test(o.localApiKey)
    ) {
      localApiKey = o.localApiKey
    } else {
      throw invalidParams('modelDestination.localApiKey is invalid')
    }
  }
  let localProviderId: string | undefined
  if (allowApiKey && o.localProviderId !== undefined) {
    localProviderId = reqString(o, 'localProviderId', MAX_ID)
    if (!PROVIDER_ID_RE.test(localProviderId) || headers || localApiKey !== undefined) {
      throw invalidParams('modelDestination.localProviderId is invalid')
    }
  }
  return {
    providerName: reqString(o, 'providerName', MAX_NAME),
    protocol: protocol as ProviderProtocol,
    baseUrl: reqString(o, 'baseUrl', MAX_URL),
    modelId: reqString(o, 'modelId', MAX_NAME),
    authKind: authKind as ProviderAuthKind,
    credentialSource: credentialSource as TeamModelCredentialSource,
    ...(headers ? { headers } : {}),
    ...(localApiKey !== undefined ? { localApiKey } : {}),
    ...(localProviderId !== undefined ? { localProviderId } : {}),
  }
}

function validateScope(raw: unknown): TeamTaskScope {
  const o = asObject(raw, 'scope')
  const attempt = o.attempt
  if (
    typeof attempt !== 'number' ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    attempt > 10000
  ) {
    throw invalidParams('scope.attempt must be a positive integer')
  }
  return {
    instanceId: reqString(o, 'instanceId', MAX_ID),
    instanceName: reqString(o, 'instanceName', MAX_NAME),
    teamId: reqString(o, 'teamId', MAX_ID),
    teamName: reqString(o, 'teamName', MAX_NAME),
    projectId: reqString(o, 'projectId', MAX_ID),
    projectName: reqString(o, 'projectName', MAX_NAME),
    taskId: reqString(o, 'taskId', MAX_ID),
    attempt,
  }
}

function validateSkills(raw: unknown): TeamApprovedSkillInput[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > MAX_SKILLS) {
    throw invalidParams('skills must be an array')
  }
  return raw.map((item, idx) => {
    const o = asObject(item, `skills[${idx}]`)
    return {
      id: reqString(o, 'id', MAX_ID),
      name: reqString(o, 'name', MAX_NAME),
      version: reqString(o, 'version', MAX_ID),
      filename: reqString(o, 'filename', MAX_NAME),
      content: reqString(o, 'content', MAX_TEXT),
      sha256: reqString(o, 'sha256', 128),
    }
  })
}

function validatePrompts(raw: unknown): TeamApprovedPromptInput[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > MAX_PROMPTS) {
    throw invalidParams('prompts must be an array')
  }
  return raw.map((item, idx) => {
    const o = asObject(item, `prompts[${idx}]`)
    return {
      id: reqString(o, 'id', MAX_ID),
      name: reqString(o, 'name', MAX_NAME),
      version: reqString(o, 'version', MAX_ID),
      content: reqString(o, 'content', MAX_TEXT),
      sha256: reqString(o, 'sha256', 128),
    }
  })
}

export function validateTeamCheckSupport(params: unknown): TeamCheckSupportParams {
  const o = asObject(params, 'params')
  const teamPolicy = o.teamPolicy === undefined ? undefined : validatePolicy(o.teamPolicy)
  const modelDestination =
    o.modelDestination === undefined
      ? undefined
      : validateModelDestination(o.modelDestination, false)
  const projectRole = optRole(o, 'projectRole')
  const projectMaxLevel = optLevel(o, 'projectMaxLevel')
  const localBindingMaxLevel = optLevel(o, 'localBindingMaxLevel')
  const userChoice = optLevel(o, 'userChoice')
  return {
    harnessId: reqHarness(o),
    ...(teamPolicy !== undefined ? { teamPolicy } : {}),
    ...(projectRole !== undefined ? { projectRole } : {}),
    ...(projectMaxLevel !== undefined ? { projectMaxLevel } : {}),
    ...(localBindingMaxLevel !== undefined ? { localBindingMaxLevel } : {}),
    ...(userChoice !== undefined ? { userChoice } : {}),
    ...(modelDestination !== undefined ? { modelDestination } : {}),
  }
}

export function validateTeamPreviewManifest(
  params: unknown,
  platform: Platform,
): TeamPreviewManifestParams {
  const o = asObject(params, 'params')
  const sourceRepoPath = reqString(o, 'sourceRepoPath', MAX_PATH)
  if (!isAbsolutePath(sourceRepoPath, platform)) {
    throw invalidParams('sourceRepoPath must be an absolute path')
  }
  const expectedRemoteUrl =
    o.expectedRemoteUrl === null ? null : optString(o, 'expectedRemoteUrl', MAX_URL)
  const remoteName = optString(o, 'remoteName', MAX_NAME)
  const projectMaxLevel = optLevel(o, 'projectMaxLevel')
  const localBindingMaxLevel = optLevel(o, 'localBindingMaxLevel')
  const skills = validateSkills(o.skills)
  const prompts = validatePrompts(o.prompts)
  return {
    scope: validateScope(o.scope),
    harnessId: reqHarness(o),
    sourceRepoPath,
    boundRepoId: reqString(o, 'boundRepoId', MAX_ID),
    ...(expectedRemoteUrl !== undefined ? { expectedRemoteUrl } : {}),
    ...(remoteName !== undefined ? { remoteName } : {}),
    baseCommit: reqString(o, 'baseCommit', 128),
    teamPolicy: validatePolicy(o.teamPolicy),
    projectRole: reqRole(o),
    ...(projectMaxLevel !== undefined ? { projectMaxLevel } : {}),
    ...(localBindingMaxLevel !== undefined ? { localBindingMaxLevel } : {}),
    userChoice: reqLevel(o, 'userChoice'),
    ...(skills ? { skills } : {}),
    ...(prompts ? { prompts } : {}),
    modelDestination: validateModelDestination(o.modelDestination, false),
  }
}

export function validateTeamStartRun(params: unknown, platform: Platform): TeamStartRunParams {
  const o = asObject(params, 'params')
  const base = validateTeamPreviewManifest(params, platform)
  const initialPrompt = optString(o, 'initialPrompt', MAX_TEXT)
  const confirmWrites = o.confirmWrites === undefined ? undefined : reqBool(o, 'confirmWrites')
  let confirmationTimeoutMs: number | undefined
  if (o.confirmationTimeoutMs !== undefined) {
    if (
      typeof o.confirmationTimeoutMs !== 'number' ||
      !Number.isFinite(o.confirmationTimeoutMs) ||
      o.confirmationTimeoutMs < 100 ||
      o.confirmationTimeoutMs > 30 * 60_000
    ) {
      throw invalidParams('confirmationTimeoutMs must be between 100 and 1800000')
    }
    confirmationTimeoutMs = o.confirmationTimeoutMs
  }
  const runId = optString(o, 'runId', MAX_ID)
  if (runId !== undefined && !RUN_ID.test(runId)) throw invalidParams('runId must be a UUID')
  const endWhenDone = o.endWhenDone === undefined ? undefined : reqBool(o, 'endWhenDone')
  return {
    ...base,
    modelDestination: validateModelDestination(o.modelDestination, true),
    ...(initialPrompt !== undefined ? { initialPrompt } : {}),
    ...(confirmWrites !== undefined ? { confirmWrites } : {}),
    ...(confirmationTimeoutMs !== undefined ? { confirmationTimeoutMs } : {}),
    ...(runId !== undefined ? { runId } : {}),
    ...(endWhenDone !== undefined ? { endWhenDone } : {}),
  }
}

export function validateTeamHold(params: unknown): { runId: string; hold: TeamRunHold } {
  const o = asObject(params, 'params')
  const hold = TEAM_RUN_HOLDS.find((value) => value === o.hold)
  if (!hold) throw invalidParams('hold must be none, confirmations or all')
  return { runId: reqString(o, 'runId', MAX_ID), hold }
}

export function validateTeamRunId(params: unknown): { runId: string } {
  const o = asObject(params, 'params')
  return { runId: reqString(o, 'runId', MAX_ID) }
}

export function validateTeamGetRun(params: unknown) {
  const o = asObject(params, 'params')
  const run = validateTeamRunId(o)
  return o.retryResultSave === undefined
    ? run
    : { ...run, retryResultSave: reqBool(o, 'retryResultSave') }
}

export function validateTeamSendPrompt(params: unknown): { runId: string; text: string } {
  const o = asObject(params, 'params')
  return {
    runId: reqString(o, 'runId', MAX_ID),
    text: reqString(o, 'text', MAX_TEXT),
  }
}

export function validateTeamAnswerConfirmation(params: unknown): {
  runId: string
  requestId: string
  decision: TeamToolConfirmationDecision
} {
  const o = asObject(params, 'params')
  const decision = o.decision
  if (decision !== 'allow_once' && decision !== 'reject_once') {
    throw invalidParams('decision must be allow_once or reject_once')
  }
  return {
    runId: reqString(o, 'runId', MAX_ID),
    requestId: reqString(o, 'requestId', MAX_ID),
    decision,
  }
}

export function validateTeamEmergencyStop(params: unknown): { runId: string; reason?: string } {
  const o = asObject(params, 'params')
  const reason = optString(o, 'reason', MAX_NAME)
  return {
    runId: reqString(o, 'runId', MAX_ID),
    ...(reason !== undefined ? { reason } : {}),
  }
}

export function validateTeamRevoke(params: unknown): {
  target: TeamRevokeTarget
  reason?: string
} {
  const o = asObject(params, 'params')
  const t = asObject(o.target, 'target')
  const reason = optString(o, 'reason', MAX_NAME)
  let target: TeamRevokeTarget
  if (typeof t.runId === 'string') {
    target = { runId: reqString(t, 'runId', MAX_ID) }
  } else {
    const projectId = optString(t, 'projectId', MAX_ID)
    const taskId = optString(t, 'taskId', MAX_ID)
    target = {
      teamId: reqString(t, 'teamId', MAX_ID),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(taskId !== undefined ? { taskId } : {}),
    }
  }
  return {
    target,
    ...(reason !== undefined ? { reason } : {}),
  }
}

export function validateTeamCleanupWorktree(params: unknown): {
  runId: string
  confirmed: boolean
  expectedDigest?: string
} {
  const o = asObject(params, 'params')
  const expectedDigest = optString(o, 'expectedDigest', 64)
  if (expectedDigest !== undefined && !/^[0-9a-f]{64}$/.test(expectedDigest)) {
    throw invalidParams('Invalid worktree digest')
  }
  return {
    runId: reqString(o, 'runId', MAX_ID),
    confirmed: reqBool(o, 'confirmed'),
    ...(expectedDigest !== undefined ? { expectedDigest } : {}),
  }
}
