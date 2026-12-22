// Platform 2 managed jobs: shared types, limits, template validation, and direct-network guards.
// Pure ES2025 with no Node.js or DOM globals so every runtime can import it safely.

import { classifyHost, isPublicIpAddress, normalizeHostName } from './network-host'
import { PluginCallError } from './plugin-host'
import type { PageJobState } from './plugin-pages'
import { PLATFORM_LIMITS, type PlatformOperation } from './plugin-platform'
import type { PluginSource } from './plugins'

export const PLUGIN_JOB_EVENT = 'yuyu.job.changed' as const

export const PLUGIN_JOB_EVENTS = [PLUGIN_JOB_EVENT] as const

export type PluginJobState = PageJobState

export const PLUGIN_JOB_FAILURE_CODES = [
  'address_restricted',
  'download_domain_blocked',
  'connection_failed',
  'timeout',
  'too_large',
  'service_error',
  'parse_failed',
  'quota_exceeded',
  'cancelled',
  'declined',
  'expired',
  'revoked',
  'unavailable',
] as const
export type PluginJobFailureCode = (typeof PLUGIN_JOB_FAILURE_CODES)[number]

export type PluginJobOutcome = 'accepted' | 'declined' | 'expired' | 'cancelled'

export const PLUGIN_JOB_LIMITS = {
  runningPerPlugin: 2,
  queuedPerPlugin: 8,
  runningPerHost: 4,
  consentPerPlugin: 1,
  consentsPerTenMinutes: 10,
  consentTimeoutMs: 90_000,
  consentArmMs: 500,
  approvedToSubmitMs: 5 * 60_000,
  networkTimeoutMs: 5 * 60_000,
  jobTimeoutMs: 15 * 60_000,
  maxRequestBytes: 96 * 1024 * 1024,
  maxResponseBytes: 96 * 1024 * 1024,
  maxOutputs: 4,
  maxOutputFileBytes: 20 * 1024 * 1024,
  maxOutputTotalBytes: 64 * 1024 * 1024,
  maxUrlChars: 4096,
  listMax: 50,
  listDefault: 20,
  tempResultMs: 15 * 60_000,
  pluginLibraryBytes: 1024 * 1024 * 1024,
  pluginLibraryItems: 2_000,
  hostLibraryBytes: 4 * 1024 * 1024 * 1024,
} as const

export interface PluginJobSubmitInput {
  profile: string
  revision: number
  operation: string
  request: Record<string, unknown>
  refs?: string[]
  collection?: string
}

export interface PluginJobSubmitResult {
  job: string
  state: PluginJobState
}

export interface PluginJobGetInput {
  job: string
}

export interface PluginJobListInput {
  cursor?: string
  limit?: number
}

export interface PluginJobCancelInput {
  job: string
}

export interface PluginJobCancelResult {
  job: string
  state: PluginJobState
  mayHaveBeenCharged?: boolean
}

export interface PluginJobRetryDownloadInput {
  job: string
  index: number
}

export interface PluginJobItem {
  index: number
  state: 'pending' | 'downloading' | 'ready' | 'failed' | 'blocked' | 'missing'
  ref?: string
  width?: number
  height?: number
  mime?: string
  bytes?: number
  errorCode?: PluginJobFailureCode
}

export interface PluginJobErrorEntry {
  index?: number
  code: PluginJobFailureCode
  retryableDownload?: boolean
}

export interface PluginJobSnapshot {
  job: string
  sequence: number
  state: PluginJobState
  progress?: number
  items: PluginJobItem[]
  errors: PluginJobErrorEntry[]
  outcome?: PluginJobOutcome
  failureCode?: PluginJobFailureCode
  sent?: boolean
  pollable?: boolean
}

export interface PluginJobListResult {
  jobs: PluginJobSnapshot[]
  next?: string
}

export interface PluginJobChangedEvent {
  job: string
  state: PluginJobState
  sequence: number
}

export interface PluginJobConsentThumbnail {
  index: number
  width: number
  height: number
  dataUrl: string
}

export interface PluginJobConsentParam {
  label: string
  value: string
}

export interface PluginJobConsentAsk {
  job: string
  token: string
  pluginId: string
  pluginTitle: string
  source: PluginSource
  hostLabel: string
  target: string
  model: string
  operation: string
  requestCount: number
  maxOutputs: number
  parameters: PluginJobConsentParam[]
  costKnown: boolean
  costText?: string
  prompt: string
  thumbnails: PluginJobConsentThumbnail[]
  createdAt: number
  expiresAt: number
  remoteMasked?: boolean
}

export interface PluginJobCardView {
  job: string
  pluginId: string
  sequence: number
  state: PluginJobState
  progress?: number
  profileId: string
  profileLabel: string
  model: string
  operation: string
  failureCode?: PluginJobFailureCode
  sent: boolean
  pollable: boolean
  items: PluginJobItem[]
  errors: PluginJobErrorEntry[]
  canCancel: boolean
  canStop: boolean
  canRetryDownload: boolean
  canCheckStatus: boolean
  canRegenerate: boolean
  createdAt: number
  updatedAt: number
}

export interface ValidatedOperationRequest {
  normalizedRequest: Record<string, unknown>
  prompt: string
  maxOutputs: number
  requestCount: number
  parameters: PluginJobConsentParam[]
}

export interface ManagedRequestBodySpec {
  body: 'json' | 'multipart'
  parameters: PlatformOperation['parameters']
  model: string
  request: Record<string, unknown>
}

// RFC 2544 benchmark / proxy fake-IP range (198.18.0.0/15) must never pass direct-public-only checks.
function isFakeIpProxyRange(canonicalIpv4: string): boolean {
  const parts = canonicalIpv4.split('.')
  if (parts.length !== 4) return false
  const a = Number(parts[0])
  const b = Number(parts[1])
  return a === 198 && (b === 18 || b === 19)
}

/** Whether a resolved IP literal is a direct public internet address (excluding proxy fake-IPs). */
export function isDirectPublicIp(ip: string): boolean {
  const classified = classifyHost(ip)
  if (!isPublicIpAddress(ip) || classified.canonicalIp === null) return false
  if (classified.family === 4 && isFakeIpProxyRange(classified.canonicalIp)) return false
  return true
}

/** Validates that a URL is direct public HTTPS with no credentials, fragment, private host, or fake-IP. */
export function isDirectPublicHttpsUrl(raw: string): URL | null {
  if (typeof raw !== 'string' || !raw || raw.length > PLUGIN_JOB_LIMITS.maxUrlChars) return null
  if (/[\0\r\n\t]/.test(raw)) return null
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return null
  const classified = classifyHost(url.hostname)
  if (classified.hasZone || classified.nonStandardIpv4Embedding) return null
  if (classified.kind === 'public') {
    if (
      classified.family === 4 &&
      classified.canonicalIp &&
      isFakeIpProxyRange(classified.canonicalIp)
    ) {
      return null
    }
    return url
  }
  if (classified.kind === 'hostname') return url
  return null
}

/** Validates a download URL against the plugin profile's exact approved downloadDomains list. */
export function isAllowedDownloadUrl(raw: string, downloadDomains: readonly string[]): URL | null {
  if (!downloadDomains.length) return null
  const url = isDirectPublicHttpsUrl(raw)
  if (!url) return null
  const host = normalizeHostName(url.hostname)
  const allowed = downloadDomains.some((domain) => domain.toLowerCase() === host)
  return allowed ? url : null
}

interface RequestBinding {
  key: string
  type?: 'string' | 'integer' | 'number' | 'boolean'
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  enum?: readonly unknown[]
  default?: unknown
  optional?: boolean
}

const REQUEST_FROM = /^request\.([A-Za-z_][A-Za-z0-9_-]{0,63})$/
const REF_INDEX_FROM = /^refs\[(\d+)\]$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const MAX_REFS = PLATFORM_LIMITS.mediaItems

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      return true
    }
  }
  return false
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidParams(message: string): never {
  throw new PluginCallError('invalid_params', message)
}

interface RefChecks {
  minItems: number
  maxItems: number
  requiredIndices: Set<number>
  /** How many references the parameters have a place for. */
  slots: number
}

function collectBindings(
  node: unknown,
  bindings: Map<string, RequestBinding>,
  refChecks: RefChecks,
  depth = 0,
): void {
  if (depth > 16 || node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const item of node) collectBindings(item, bindings, refChecks, depth + 1)
    return
  }
  if (!isPlainRecord(node)) return

  if (typeof node.from === 'string') {
    const reqMatch = REQUEST_FROM.exec(node.from)
    if (reqMatch) {
      const key = reqMatch[1]!
      if (FORBIDDEN_KEYS.has(key)) invalidParams(`Forbidden request key "${key}"`)
      const binding: RequestBinding = {
        key,
        ...(typeof node.type === 'string' &&
        (node.type === 'string' ||
          node.type === 'integer' ||
          node.type === 'number' ||
          node.type === 'boolean')
          ? { type: node.type }
          : {}),
        ...(typeof node.minLength === 'number' ? { minLength: node.minLength } : {}),
        ...(typeof node.maxLength === 'number' ? { maxLength: node.maxLength } : {}),
        ...(typeof node.minimum === 'number' ? { minimum: node.minimum } : {}),
        ...(typeof node.maximum === 'number' ? { maximum: node.maximum } : {}),
        ...(Array.isArray(node.enum) ? { enum: node.enum } : {}),
        ...(Object.hasOwn(node, 'default') ? { default: node.default } : {}),
        ...(node.optional === true || node.required === false ? { optional: true } : {}),
      }
      bindings.set(key, binding)
      return
    }
    const refMatch = REF_INDEX_FROM.exec(node.from)
    if (refMatch) {
      const idx = Number(refMatch[1])
      if (node.optional !== true && node.required !== false) refChecks.requiredIndices.add(idx)
      refChecks.slots = Math.max(refChecks.slots, idx + 1)
      return
    }
    if (node.from === 'profile.model') return
  }

  if (node.each === 'refs') {
    refChecks.slots = MAX_REFS
    if (typeof node.minItems === 'number' && Number.isInteger(node.minItems)) {
      refChecks.minItems = Math.max(refChecks.minItems, node.minItems)
    }
    if (typeof node.maxItems === 'number' && Number.isInteger(node.maxItems)) {
      refChecks.maxItems = Math.min(refChecks.maxItems, node.maxItems)
    }
    return
  }

  for (const val of Object.values(node)) collectBindings(val, bindings, refChecks, depth + 1)
}

function validateBoundValue(binding: RequestBinding, raw: unknown): unknown {
  let value = raw
  if (value === undefined) {
    if (Object.hasOwn(binding, 'default')) value = binding.default
    else if (binding.optional) return undefined
    else invalidParams(`Missing required request field "${binding.key}"`)
  }

  // Infer expected type from constraints when not explicitly declared.
  const expectedType =
    binding.type ??
    (binding.minimum !== undefined ||
    binding.maximum !== undefined ||
    typeof binding.default === 'number'
      ? 'number'
      : typeof binding.default === 'boolean'
        ? 'boolean'
        : binding.enum
          ? undefined
          : 'string')

  if (binding.enum) {
    if (!binding.enum.includes(value)) {
      invalidParams(`Field "${binding.key}" is not one of the allowed values`)
    }
    return value
  }

  if (expectedType === 'string') {
    if (typeof value !== 'string') invalidParams(`Field "${binding.key}" must be a string`)
    if (hasControlChars(value)) invalidParams(`Field "${binding.key}" contains invalid characters`)
    const maxLength = binding.maxLength ?? 8_000
    if (value.length > maxLength) {
      invalidParams(`Field "${binding.key}" exceeds max length ${maxLength}`)
    }
    if (binding.minLength !== undefined && value.length < binding.minLength) {
      invalidParams(`Field "${binding.key}" is shorter than ${binding.minLength}`)
    }
    return value
  }

  if (expectedType === 'integer' || expectedType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidParams(`Field "${binding.key}" must be a finite number`)
    }
    if (expectedType === 'integer' && !Number.isInteger(value)) {
      invalidParams(`Field "${binding.key}" must be an integer`)
    }
    if (binding.minimum !== undefined && value < binding.minimum) {
      invalidParams(`Field "${binding.key}" must be at least ${binding.minimum}`)
    }
    if (binding.maximum !== undefined && value > binding.maximum) {
      invalidParams(`Field "${binding.key}" must be at most ${binding.maximum}`)
    }
    return value
  }

  if (expectedType === 'boolean') {
    if (typeof value !== 'boolean') invalidParams(`Field "${binding.key}" must be a boolean`)
    return value
  }

  invalidParams(`Unsupported value for "${binding.key}"`)
}

/**
 * Validates `yuyu.jobs.submit` request values strictly against the manifest's frozen
 * `operation.parameters` schema, rejecting undeclared fields, out-of-range values, and missing refs.
 */
export function validateOperationRequest(
  operation: PlatformOperation,
  request: unknown,
  refsCount: number,
  model: string,
): ValidatedOperationRequest {
  if (!isPlainRecord(request)) invalidParams('request must be an object')
  if (!Number.isInteger(refsCount) || refsCount < 0 || refsCount > MAX_REFS) {
    invalidParams('refs count is out of range')
  }
  if (!model || typeof model !== 'string') invalidParams('profile model is required')

  const bindings = new Map<string, RequestBinding>()
  const refChecks: RefChecks = {
    minItems: 0,
    maxItems: MAX_REFS,
    requiredIndices: new Set(),
    slots: 0,
  }
  collectBindings(operation.parameters, bindings, refChecks)
  const maxRefs = Math.min(refChecks.maxItems, refChecks.slots)

  // Reject any extra undeclared fields supplied by the plugin script.
  for (const key of Object.keys(request)) {
    if (FORBIDDEN_KEYS.has(key) || !bindings.has(key)) {
      invalidParams(`Undeclared request field "${key.slice(0, 64)}"`)
    }
  }

  // Validate reference count constraints.
  if (refsCount < refChecks.minItems) {
    invalidParams(`Operation requires at least ${refChecks.minItems} reference image(s)`)
  }
  if (refsCount > maxRefs) {
    invalidParams(`Operation accepts at most ${maxRefs} reference image(s)`)
  }
  for (const idx of refChecks.requiredIndices) {
    if (idx >= refsCount) invalidParams(`Operation requires reference image at index ${idx}`)
  }

  const normalizedRequest: Record<string, unknown> = {}
  const summaryParams: PluginJobConsentParam[] = []

  for (const [key, binding] of bindings) {
    const validated = validateBoundValue(binding, request[key])
    if (validated !== undefined) {
      normalizedRequest[key] = validated
      if (key !== 'prompt') {
        summaryParams.push({ label: key, value: String(validated) })
      }
    }
  }

  const prompt = typeof normalizedRequest.prompt === 'string' ? normalizedRequest.prompt : ''
  const rawCount =
    typeof normalizedRequest.count === 'number'
      ? normalizedRequest.count
      : typeof normalizedRequest.n === 'number'
        ? normalizedRequest.n
        : 1
  if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > PLUGIN_JOB_LIMITS.maxOutputs) {
    invalidParams(`Output count must be between 1 and ${PLUGIN_JOB_LIMITS.maxOutputs}`)
  }

  return {
    normalizedRequest,
    prompt,
    maxOutputs: rawCount,
    requestCount: 1,
    parameters: summaryParams,
  }
}
