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
  consentParameters: 40,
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
  /** The model the request names; null when it names none. */
  model: string | null
  operation: string
  requestCount: number
  /** How many images the request asks for; null when only the service knows. */
  maxOutputs: number | null
  /** Every other value the request sends. */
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
  /** When the host drops this job's pictures; absent while it holds none. */
  resultsExpireAt?: number
}

export interface ValidatedOperationRequest extends Pick<
  PluginJobConsentAsk,
  'prompt' | 'model' | 'maxOutputs' | 'requestCount' | 'parameters'
> {
  normalizedRequest: Record<string, unknown>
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

/** A name the script gave, whole or not at all: a log knows a secret only where all of it is. */
export function givenName(name: string): string {
  return name.length > 64 ? `of ${name.length} characters` : `"${name}"`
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

/** Where a reference image goes in a request body. Its bytes are read as the body is written. */
export class RequestRef {
  constructor(
    readonly index: number,
    readonly as: string,
  ) {}
}

/** The keys and positions that lead to a value; null stands for each reference image. */
type RequestPath = readonly (string | number | null)[]

/** A value a request sends. */
interface RequestValue {
  path: RequestPath
  value: unknown
  /** What the template bound it to, if anything. */
  from: string | undefined
  /** How often it is sent. What stands beside the reference images goes out with each of them. */
  times: number
}

interface SentRequest {
  values: RequestValue[]
  /** Every place a reference image goes to. */
  images: { path: RequestPath; index: number }[]
}

type ExpandedRequest = SentRequest &
  (
    | { body: 'json'; json: unknown }
    | { body: 'multipart'; fields: { name: string; value: unknown }[] }
  )

const OMITTED = Symbol('omitted')

/**
 * Works out the body of a request from its operation's template. The request is written from this
 * body and the cost confirmation lists its values, so what a user confirms is what is sent.
 */
export function expandRequest(spec: ManagedRequestBodySpec, refs: number): ExpandedRequest {
  const values: RequestValue[] = []
  const images: SentRequest['images'] = []
  const send = (path: RequestPath, raw: unknown, ref?: number, from?: string): unknown => {
    const value = spec.body === 'multipart' ? String(raw) : raw
    // The same stands beside every reference image, so it is noted at the first.
    if (!ref) values.push({ path, value, from, times: ref === undefined ? 1 : refs })
    return value
  }
  const attach = (path: RequestPath, index: number, as: string): RequestRef => {
    if (as !== 'mime') images.push({ path, index })
    return new RequestRef(index, as)
  }
  const refKind = (node: Record<string, unknown>) =>
    typeof node.as === 'string' ? node.as : 'base64'

  const bound = (node: Record<string, unknown>, from: string, path: RequestPath, ref?: number) => {
    if (ref !== undefined && from.startsWith('ref.')) return attach(path, ref, from.slice(4))
    const index = REF_INDEX_FROM.exec(from)?.[1]
    if (index !== undefined) {
      return Number(index) < refs ? attach(path, Number(index), refKind(node)) : OMITTED
    }
    if (from === 'profile.model') return send(path, spec.model, ref, from)
    const key = REQUEST_FROM.exec(from)?.[1]
    const value = key && Object.hasOwn(spec.request, key) ? spec.request[key] : undefined
    return value === undefined ? OMITTED : send(path, value, ref, from)
  }

  const eachRef = (node: Record<string, unknown>, path: RequestPath, ref?: number): unknown[] => {
    // Every level would send each image as many times again as there are images.
    if (ref !== undefined) invalidParams('A list of reference images cannot hold another one')
    const items: unknown[] = []
    for (let i = 0; i < refs; i++) {
      const place = [...path, null]
      const item =
        node.map === undefined ? attach(place, i, refKind(node)) : expand(node.map, place, i)
      if (item !== OMITTED) items.push(item)
    }
    return items
  }

  const expand = (node: unknown, path: RequestPath, ref?: number): unknown => {
    if (Array.isArray(node)) {
      const items: unknown[] = []
      for (const element of node) {
        if (isPlainRecord(element) && element.each === 'refs') {
          items.push(...eachRef(element, path, ref))
          continue
        }
        const item = expand(element, [...path, items.length], ref)
        if (item !== OMITTED) items.push(item)
      }
      return items.length ? items : send(path, items, ref)
    }
    if (!isPlainRecord(node)) return send(path, node, ref)
    if (ref !== undefined && typeof node.as === 'string' && Object.keys(node).length === 1) {
      return attach(path, ref, node.as)
    }
    if (node.each === 'refs') return eachRef(node, path, ref)
    if (typeof node.from === 'string') return bound(node, node.from, path, ref)
    const record: Record<string, unknown> = {}
    for (const [key, element] of Object.entries(node)) {
      const item = expand(element, [...path, key], ref)
      if (item !== OMITTED) record[key] = item
    }
    return Object.keys(record).length ? record : send(path, record, ref)
  }

  if (spec.body === 'json') {
    const json = expand(spec.parameters, [])
    return { body: 'json', json: json === OMITTED ? null : json, values, images }
  }
  const fields: { name: string; value: unknown }[] = []
  for (const node of Array.isArray(spec.parameters) ? spec.parameters : []) {
    if (!isPlainRecord(node) || typeof node.name !== 'string') continue
    const name = node.name.replace(/["\r\n]/g, '')
    if (node.each === 'refs') {
      for (let i = 0; i < refs; i++) fields.push({ name, value: attach([name], i, 'part') })
      continue
    }
    const value =
      typeof node.from === 'string'
        ? bound(node, node.from, [name])
        : node.value === undefined
          ? OMITTED
          : send([name], node.value)
    if (value !== OMITTED) fields.push({ name, value })
  }
  return { body: 'multipart', fields, values, images }
}

/** Such as `messages[0].content`, or `images[].detail` for what stands beside each image. */
function pathLabel(path: RequestPath): string {
  const label = path.map((step) => (typeof step === 'string' ? `.${step}` : `[${step ?? ''}]`))
  return label.join('').replace(/^\./, '') || 'body'
}

function wholeNumber(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) ? number : null
}

/**
 * What the cost confirmation shows of a request: the prompt, the model, the number of images and
 * each reference image in a place of their own, and all else it sends as parameters.
 * `addressed` holds the model the address names, if it names one.
 */
function describeRequest(
  { values, images }: SentRequest,
  addressed: readonly string[],
): Pick<ValidatedOperationRequest, 'prompt' | 'model' | 'maxOutputs' | 'parameters'> {
  const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))
  const isField = (name: string, { path }: RequestValue) => path.length === 1 && path[0] === name

  // The script's prompt, or else the one the manifest fixes.
  const prompts = values.filter(({ value, times }) => typeof value === 'string' && times === 1)
  const prompt =
    prompts.find(({ from }) => from === 'request.prompt') ??
    prompts.find((sent) => isField('prompt', sent))

  const named = values.filter((sent) => isField('model', sent))
  const models = [...addressed, ...named.map(({ value }) => text(value))]

  // A field named `n` holds the count, at the top of the body or inside it.
  const counts = values.filter(({ path }) => path.at(-1) === 'n')
  for (const { value } of counts) {
    const count = wholeNumber(value)
    if (count !== null && (count < 1 || count > PLUGIN_JOB_LIMITS.maxOutputs)) {
      invalidParams(`A request may ask for 1 to ${PLUGIN_JOB_LIMITS.maxOutputs} images`)
    }
  }
  const count = counts.length === 1 && counts[0]!.times === 1 ? counts[0]! : undefined
  const maxOutputs = count ? wholeNumber(count.value) : null

  const shown = new Set([prompt, ...named, ...(maxOutputs === null ? [] : [count])])
  const parameters = values
    .filter((sent) => !shown.has(sent))
    .map(({ path, value }) => ({ label: pathLabel(path), value: text(value) }))
  const pictured = new Set<number>()
  for (const { path, index } of images) {
    if (pictured.has(index)) parameters.push({ label: pathLabel(path), value: `refs[${index}]` })
    pictured.add(index)
  }
  if (parameters.length > PLUGIN_JOB_LIMITS.consentParameters) {
    invalidParams(`A request may send at most ${PLUGIN_JOB_LIMITS.consentParameters} parameters`)
  }
  return {
    prompt: text(prompt?.value ?? ''),
    model: models.length ? [...new Set(models)].join(', ') : null,
    maxOutputs,
    parameters,
  }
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
      invalidParams(`Undeclared request field ${givenName(key)}`)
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
  for (const [key, binding] of bindings) {
    const validated = validateBoundValue(binding, request[key])
    if (validated !== undefined) normalizedRequest[key] = validated
  }

  const { body, parameters } = operation
  const sent = expandRequest({ body, parameters, model, request: normalizedRequest }, refsCount)
  const addressed = operation.path.includes('{model}') ? [model] : []
  return { normalizedRequest, requestCount: 1, ...describeRequest(sent, addressed) }
}
