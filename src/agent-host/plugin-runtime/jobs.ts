// Host-owned managed plugin job runtime: freezing requests, dedicated cost consent gate,
// idempotent deduplication, concurrency & quota limits, cancellation, download retries, and
// crash/restart recovery without duplicate billing.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { AttachmentBytes, HostEvent } from '@shared/agent-host'
import { PluginCallError } from '@shared/plugin-host'
import {
  givenName,
  PLUGIN_JOB_LIMITS,
  validateOperationRequest,
  type ManagedRequestBodySpec,
  type PluginJobCancelResult,
  type PluginJobCardView,
  type PluginJobConsentAsk,
  type PluginJobConsentParam,
  type PluginJobConsentThumbnail,
  type PluginJobErrorEntry,
  type PluginJobFailureCode,
  type PluginJobItem,
  type PluginJobListResult,
  type PluginJobOutcome,
  type PluginJobSnapshot,
  type PluginJobState,
  type PluginJobSubmitResult,
} from '@shared/plugin-jobs'
import { MEDIA_LIMITS, type ProcessedImage } from '@shared/plugin-media'
import type { PlatformOperation, PlatformProfile, PluginPlatform } from '@shared/plugin-platform'
import { hasPermission, type PluginSource } from '@shared/plugins'
import { toArrayBuffer } from '../attachments'
import { corruptName, renameWithRetry } from '../storage'
import type { PluginCallContext } from './call'
import type { MediaOrigin } from './media'

export interface JobPluginOwner {
  pluginId: string
  title: string
  source: PluginSource
  epoch: string
  revision: string
  platform: PluginPlatform
  permissions: readonly string[]
}

export interface JobPrepareResult {
  ok: true
  profileLabel: string
  model: string
  target: string
  auth: PlatformProfile['auth']
  templateId: string
  downloadDomains: string[]
  bindingDigest: string
}

export interface JobPrepareFailure {
  ok: false
  code: 'address_restricted' | 'unavailable'
}

export interface JobParsedOutput {
  index: number
  kind: 'image' | 'url' | 'error'
  image?: ProcessedImage
  url?: string
  errorCode?: PluginJobFailureCode
}

export interface JobExecuteReply {
  ok: boolean
  sent: boolean
  failureCode?: PluginJobFailureCode
  serverJobId?: string
  pollStatus?: 'pending' | 'done' | 'failed'
  outputs?: JobParsedOutput[]
}

export interface JobDownloadReply {
  ok: boolean
  image?: ProcessedImage
  errorCode?: PluginJobFailureCode
}

export interface PluginJobsDeps {
  dir: string
  hostLabel(): string
  isDesktopApp(): boolean
  owner(pluginId: string): JobPluginOwner | null
  windows(): string[]
  isLocalWindow(portId: string): boolean
  send(ports: Iterable<string>, event: HostEvent): void
  emitPluginEvent(pluginId: string, event: 'yuyu.job.changed', payload: unknown): void
  pinMedia(origin: MediaOrigin, refs: readonly string[], job: string): void
  takeMedia(origin: MediaOrigin, job: string): ProcessedImage[]
  unpinMedia(job: string): void
  prepareProfile(input: {
    pluginId: string
    profileId: string
    revision: number
    operation: string
  }): Promise<JobPrepareResult | JobPrepareFailure>
  executeJob(input: {
    callId: string
    jobId: string
    pluginId: string
    profileId: string
    revision: number
    operation: string
    target: string
    bodySpec: ManagedRequestBodySpec
    inputFiles: { path: string; mime: ProcessedImage['mime']; bytes: number }[]
    resultSpec: PlatformOperation['result']
    pollSpec?: PlatformOperation['poll']
    downloadDomains: string[]
    outputDir: string
    timeoutMs: number
  }): Promise<JobExecuteReply>
  pollJob(input: {
    callId: string
    jobId: string
    pluginId: string
    profileId: string
    revision: number
    operation: string
    target: string
    pollPath: string
    pollSpec: NonNullable<PlatformOperation['poll']>
    serverJobId: string
    resultSpec: PlatformOperation['result']
    downloadDomains: string[]
    outputDir: string
    timeoutMs: number
  }): Promise<JobExecuteReply>
  downloadItem(input: {
    callId: string
    jobId: string
    url: string
    downloadDomains: string[]
    outputDir: string
    index: number
    timeoutMs: number
  }): Promise<JobDownloadReply>
  abortCall(callId: string): void
  now?(): number
  log?(level: 'info' | 'warn', message: string): void
}

interface StoredInputRef {
  path: string
  mime: ProcessedImage['mime']
  bytes: number
}

interface StoredJob {
  job: string
  pluginId: string
  pluginTitle: string
  source: PluginSource
  epoch: string
  pluginRevision: string
  originDeviceId: string | null
  sessionId?: string
  profileId: string
  profileLabel: string
  profileRevision: number
  templateId: string
  bindingDigest: string
  target: string
  /** The profile's model. The one the request names, if any, is `requestModel`. */
  model: string
  requestModel: string | null
  operation: string
  operationSpec: PlatformOperation
  downloadDomains: string[]
  request: Record<string, unknown>
  prompt: string
  requestCount: number
  maxOutputs: number | null
  parameters: PluginJobConsentParam[]
  thumbnails: PluginJobConsentThumbnail[]
  inputFiles: StoredInputRef[]
  collection?: string
  sequence: number
  state: PluginJobState
  progress?: number
  items: PluginJobItem[]
  errors: PluginJobErrorEntry[]
  outcome?: PluginJobOutcome
  failureCode?: PluginJobFailureCode
  sent: boolean
  serverJobId?: string
  pollStartedAt?: number
  consentToken?: string
  consentExpiresAt?: number
  remoteMasked?: boolean
  approvedAt?: number
  tempExpiresAt?: number
  createdAt: number
  updatedAt: number
}

interface DedupEntry {
  jobId: string
  contentDigest: string
  createdAt: number
}

interface PersistedState {
  version: 1
  jobs: StoredJob[]
  dedup: Record<string, DedupEntry>
  consentLog: Record<string, number[]>
}

interface PendingUrlEntry {
  url: string
  expiresAt: number
}

type PendingUrlsStore = Record<string, Record<string, PendingUrlEntry>>

const JOB_ID_RE = /^job_[A-Za-z0-9_-]{8,64}$/
const COLLECTION_RE = /^[a-z][a-z0-9-]{0,31}$/
const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/
const OP_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
const RATE_WINDOW_MS = 10 * 60_000
const POLL_INTERVAL_MS = 2_000
const TERMINAL_STATES: ReadonlySet<PluginJobState> = new Set([
  'declined',
  'expired',
  'succeeded',
  'partial',
  'failed',
  'cancelled',
  'unknown',
])
const RUNNING_STATES: ReadonlySet<PluginJobState> = new Set([
  'submitting',
  'running',
  'downloading',
])
const STATES: ReadonlySet<PluginJobState> = new Set([
  'awaitingConsent',
  'queued',
  ...RUNNING_STATES,
  ...TERMINAL_STATES,
])
const RESULT_FILE_RE = /^(?:img|thumb)-\d+\.(?:png|jpg|webp)$/

function digest(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extForMime(mime: ProcessedImage['mime']): string {
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/webp') return 'webp'
  return 'png'
}

/** Flushes before the rename, so that a file in place is a whole one. Only the user can read it. */
async function writeAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const file = await open(tmp, 'w', 0o600)
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await renameWithRetry(tmp, filePath)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/** One that cannot be removed now is tried again at the next start. */
async function removeLeftover(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => {})
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function isStoredJob(value: unknown): value is StoredJob {
  return (
    isPlainRecord(value) &&
    typeof value.job === 'string' &&
    JOB_ID_RE.test(value.job) &&
    typeof value.pluginId === 'string' &&
    STATES.has(value.state as PluginJobState) &&
    Array.isArray(value.items) &&
    value.items.every(isPlainRecord) &&
    Array.isArray(value.errors) &&
    isPlainRecord(value.operationSpec)
  )
}

function parseState(text: string): PersistedState | null {
  let state: unknown
  try {
    state = JSON.parse(text)
  } catch {
    return null
  }
  return isPlainRecord(state) &&
    state.version === 1 &&
    Array.isArray(state.jobs) &&
    state.jobs.every(isStoredJob)
    ? (state as unknown as PersistedState)
    : null
}

export class PluginJobs {
  private readonly now: () => number
  private readonly jobs = new Map<string, StoredJob>()
  private readonly dedup = new Map<string, DedupEntry>()
  private readonly consentLog = new Map<string, number[]>()
  private pendingUrls: PendingUrlsStore = {}
  private readonly activeCalls = new Map<string, string>() // jobId -> callId
  private readonly consentTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly jobTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly pollTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly outputFiles = new Map<
    string,
    { path: string; thumbPath: string; mime: string }
  >()
  private readonly submitTails = new Map<string, Promise<void>>()
  private readonly retryTails = new Map<string, Promise<void>>()
  private persistChain = Promise.resolve()
  private sweepTimer: ReturnType<typeof setTimeout> | null = null
  private pumping = false
  private pumpAgain = false
  private stopped = false
  /** What the saved jobs are is unknown, so none is taken and nothing is written over them. */
  private unreadable = false

  constructor(private readonly deps: PluginJobsDeps) {
    this.now = deps.now ?? Date.now
  }

  private get stateFile(): string {
    return path.join(this.deps.dir, 'jobs.json')
  }

  private get pendingUrlsFile(): string {
    return path.join(this.deps.dir, 'pending-urls.json')
  }

  /** Saves the jobs, and resolves to whether they reached the disk. */
  private persist(): Promise<boolean> {
    if (this.unreadable) return Promise.resolve(false)
    this.armSweep()
    const payload: PersistedState = {
      version: 1,
      jobs: [...this.jobs.values()],
      dedup: Object.fromEntries(this.dedup),
      consentLog: Object.fromEntries(this.consentLog),
    }
    const urlsSnapshot = structuredClone(this.pendingUrls)
    const saved = this.persistChain.then(async () => {
      try {
        await writeAtomic(this.stateFile, JSON.stringify(payload))
        await writeAtomic(this.pendingUrlsFile, JSON.stringify(urlsSnapshot))
        return true
      } catch (error) {
        this.warn('Failed to persist plugin jobs', error)
        return false
      }
    })
    this.persistChain = saved.then(() => {})
    return saved
  }

  private warn(message: string, error: unknown): void {
    this.deps.log?.('warn', `${message}: ${error instanceof Error ? error.message : String(error)}`)
  }

  /** The saved jobs, or null for none. A file with anything else in it is moved aside. */
  private async readState(): Promise<PersistedState | null> {
    let text: string
    try {
      text = await readFile(this.stateFile, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const state = parseState(text)
    if (state) return state
    const aside = corruptName(this.stateFile, this.now())
    await renameWithRetry(this.stateFile, aside)
    this.deps.log?.('warn', `The saved plugin jobs are damaged; kept as ${path.basename(aside)}`)
    return null
  }

  /** Loads persisted jobs & dedup table and reconciles interrupted states without duplicate billing. */
  async recover(): Promise<void> {
    let stored: PersistedState | null
    try {
      stored = await this.readState()
    } catch (error) {
      this.unreadable = true
      this.warn('Could not read the plugin jobs', error)
      return
    }
    const urls = await readJsonSafe<PendingUrlsStore>(this.pendingUrlsFile)
    if (urls && isPlainRecord(urls)) this.pendingUrls = urls

    const now = this.now()
    if (stored) {
      if (isPlainRecord(stored.dedup)) {
        for (const [k, v] of Object.entries(stored.dedup)) {
          if (v && typeof v.jobId === 'string' && typeof v.contentDigest === 'string') {
            this.dedup.set(k, v)
          }
        }
      }
      if (isPlainRecord(stored.consentLog)) {
        for (const [pluginId, stamps] of Object.entries(stored.consentLog)) {
          if (Array.isArray(stamps)) {
            this.consentLog.set(
              pluginId,
              stamps.filter((t) => typeof t === 'number' && now - t < RATE_WINDOW_MS),
            )
          }
        }
      }
      for (const job of stored.jobs) {
        this.jobs.set(job.job, job)
        await this.reconcileOutputFiles(job)
      }
    }
    for (const name of await readdir(this.deps.dir).catch(() => [] as string[])) {
      if (name.endsWith('.tmp')) await removeLeftover(path.join(this.deps.dir, name))
    }

    const toResumePoll: StoredJob[] = []
    const toResumeDownload: StoredJob[] = []

    for (const job of this.jobs.values()) {
      if (this.resultsEnd(job) <= now) await this.dropResults(job)

      if (job.state === 'awaitingConsent') {
        if (!job.consentExpiresAt || job.consentExpiresAt <= now) {
          this.setState(job, 'expired', { outcome: 'expired', failureCode: 'expired' })
          await this.cleanupInputs(job)
        } else {
          this.armConsentTimer(job)
        }
        continue
      }

      if (job.state === 'queued') {
        // In-memory one-shot credential approvals do not survive restart. Never auto-submit on boot.
        this.setState(job, 'expired', { outcome: 'expired', failureCode: 'expired' })
        await this.cleanupInputs(job)
        continue
      }

      if (job.state === 'submitting' || job.state === 'running') {
        if (job.serverJobId && job.operationSpec.poll) {
          toResumePoll.push(job)
        } else {
          // Entered submission before crash with no server job id: cannot prove server result.
          this.setState(job, 'unknown', { sent: true })
          await this.cleanupInputs(job)
        }
        continue
      }

      if (job.state === 'downloading') {
        const urlsForJob = this.pendingUrls[job.job]
        const hasLiveUrls =
          urlsForJob && Object.values(urlsForJob).some((entry) => entry.expiresAt > now)
        if (hasLiveUrls) {
          toResumeDownload.push(job)
        } else {
          this.finalizeDownloadsAfterExpiry(job)
        }
      }
    }

    this.purgeExpiredPendingUrls(now)
    await this.persist()

    for (const job of toResumePoll) void this.runPollLoop(job, true)
    for (const job of toResumeDownload) void this.downloadPendingItems(job)
  }

  private async reconcileOutputFiles(job: StoredJob): Promise<void> {
    const outDir = path.join(this.deps.dir, 'outputs', job.job)
    const names = await readdir(outDir).catch(() => [] as string[])
    // A crash can leave a response behind, which may hold signed links.
    for (const name of names) {
      if (!RESULT_FILE_RE.test(name)) await removeLeftover(path.join(outDir, name))
    }
    for (const item of job.items) {
      if (item.state !== 'ready' || !item.ref) continue
      const match = names.find((name) => name.startsWith(`img-${item.index}.`))
      const thumb = names.find((name) => name === `thumb-${item.index}.webp`)
      if (match) {
        this.outputFiles.set(item.ref, {
          path: path.join(outDir, match),
          thumbPath: thumb ? path.join(outDir, thumb) : path.join(outDir, match),
          mime: item.mime ?? 'image/png',
        })
      }
    }
  }

  /**
   * Freezes a plugin job submission into `awaitingConsent` and opens the dedicated host-owned
   * cost confirmation card. Requires a live originating user action or trusted tool invocation.
   */
  submit(context: PluginCallContext, rawInput: unknown): Promise<PluginJobSubmitResult> {
    return this.inTurn(this.submitTails, context.pluginId, () =>
      this.submitSerialized(context, rawInput),
    )
  }

  /** Runs `task` once the plugin's earlier ones in `tails` have settled. */
  private inTurn<T>(
    tails: Map<string, Promise<void>>,
    pluginId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const run = (tails.get(pluginId) ?? Promise.resolve()).then(task)
    const tail = run.then(
      () => {},
      () => {},
    )
    tails.set(pluginId, tail)
    void tail.finally(() => {
      if (tails.get(pluginId) === tail) tails.delete(pluginId)
    })
    return run
  }

  private async submitSerialized(
    context: PluginCallContext,
    rawInput: unknown,
  ): Promise<PluginJobSubmitResult> {
    if (this.stopped) {
      throw new PluginCallError('unavailable', 'Plugin host is stopping')
    }
    if (this.unreadable) {
      throw new PluginCallError('unavailable', 'The saved jobs cannot be read')
    }
    const { pluginId, permissions, invocation } = context
    if (!this.deps.isDesktopApp()) {
      throw new PluginCallError('unavailable', 'Managed jobs require the desktop host')
    }
    if (!invocation || invocation.pluginId !== pluginId) {
      throw new PluginCallError(
        'permission_denied',
        'Jobs can only be submitted from a live user action or trusted tool call',
      )
    }
    if (!hasPermission(permissions, 'yuyu.jobs.submit')) {
      throw new PluginCallError('permission_denied', 'Missing permission yuyu.jobs.submit')
    }
    if (!hasPermission(permissions, 'yuyu.profiles.use')) {
      throw new PluginCallError('permission_denied', 'Missing permission yuyu.profiles.use')
    }

    const owner = this.deps.owner(pluginId)
    if (!owner || owner.platform.platform !== 2) {
      throw new PluginCallError('unavailable', 'Plugin is not active for platform 2 jobs')
    }

    if (!isPlainRecord(rawInput)) {
      throw new PluginCallError('invalid_params', 'Job submit options must be an object')
    }
    const allowedKeys = new Set([
      'profile',
      'revision',
      'operation',
      'request',
      'refs',
      'collection',
    ])
    for (const key of Object.keys(rawInput)) {
      if (!allowedKeys.has(key)) {
        throw new PluginCallError('invalid_params', `Unknown option ${givenName(key)}`)
      }
    }

    const { profile, revision, operation, request, refs: rawRefs, collection } = rawInput
    if (typeof profile !== 'string' || !PROFILE_ID_RE.test(profile)) {
      throw new PluginCallError('invalid_params', 'Invalid profile id')
    }
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision <= 0) {
      throw new PluginCallError('invalid_params', 'Invalid profile revision')
    }
    if (typeof operation !== 'string' || !OP_ID_RE.test(operation)) {
      throw new PluginCallError('invalid_params', 'Invalid operation id')
    }
    if (collection !== undefined) {
      if (typeof collection !== 'string' || !COLLECTION_RE.test(collection)) {
        throw new PluginCallError('invalid_params', 'Invalid collection name')
      }
      if (!hasPermission(permissions, 'yuyu.library')) {
        throw new PluginCallError('permission_denied', 'Writing to a library requires yuyu.library')
      }
    }

    let refs: string[] = []
    if (rawRefs !== undefined) {
      if (
        !Array.isArray(rawRefs) ||
        rawRefs.length > MEDIA_LIMITS.items ||
        !rawRefs.every((r) => typeof r === 'string' && /^pm_[A-Za-z0-9_-]{8,64}$/.test(r))
      ) {
        throw new PluginCallError('invalid_params', 'Invalid refs list')
      }
      refs = rawRefs
    }

    // Prepare profile metadata in main (never decrypts secret).
    const prepared = await this.deps.prepareProfile({
      pluginId,
      profileId: profile,
      revision,
      operation,
    })
    if (!prepared.ok) {
      throw new PluginCallError(
        prepared.code === 'address_restricted' ? 'restricted' : 'unavailable',
        prepared.code === 'address_restricted'
          ? 'Profile address is restricted to direct public HTTPS'
          : 'Profile is unavailable or outdated',
      )
    }

    const template = owner.platform.profiles.find((t) => t.id === prepared.templateId)
    const opSpec = template?.operations.find((op) => op.id === operation)
    if (!template || !opSpec) {
      throw new PluginCallError('not_found', 'Operation is not declared on this profile template')
    }

    const validated = validateOperationRequest(opSpec, request, refs.length, prepared.model)

    // Deduplicate by (pluginId, install epoch, submissionKey).
    const dedupKey = digest(pluginId, owner.epoch, invocation.submissionKey)
    const contentDigest = digest(
      profile,
      revision,
      prepared.bindingDigest,
      prepared.target,
      operation,
      validated.normalizedRequest,
      refs,
      collection ?? null,
    )
    const existingDedup = this.dedup.get(dedupKey)
    if (existingDedup) {
      if (existingDedup.contentDigest !== contentDigest) {
        throw new PluginCallError(
          'invalid_params',
          'Duplicate submission key cannot be reused with different request parameters',
        )
      }
      const existingJob = this.jobs.get(existingDedup.jobId)
      if (existingJob) return { job: existingJob.job, state: existingJob.state }
      throw new PluginCallError('invalid_params', 'This submission key has already expired')
    }

    // Enforce per-plugin pending consent limit, rolling 10-minute rate limit, and queue cap.
    const now = this.now()
    let pendingConsentCount = 0
    let queuedCount = 0
    for (const j of this.jobs.values()) {
      if (j.pluginId !== pluginId) continue
      if (j.state === 'awaitingConsent') {
        if (j.consentExpiresAt && j.consentExpiresAt <= now) {
          this.expireConsent(j)
        } else {
          pendingConsentCount++
        }
      } else if (j.state === 'queued') {
        queuedCount++
      }
    }
    if (pendingConsentCount >= PLUGIN_JOB_LIMITS.consentPerPlugin) {
      throw new PluginCallError('busy', 'Another job confirmation is already open for this plugin')
    }
    if (queuedCount >= PLUGIN_JOB_LIMITS.queuedPerPlugin) {
      throw new PluginCallError('busy', 'Too many queued jobs for this plugin')
    }
    const recentConsents = (this.consentLog.get(pluginId) ?? []).filter(
      (at) => now - at < RATE_WINDOW_MS,
    )
    if (recentConsents.length >= PLUGIN_JOB_LIMITS.consentsPerTenMinutes) {
      throw new PluginCallError('busy', 'Too many job confirmation requests in the last 10 minutes')
    }

    // Reserve worst-case storage quota before asking the user to pay.
    this.checkStorageQuota(pluginId, validated.maxOutputs ?? PLUGIN_JOB_LIMITS.maxOutputs)

    // Ensure at least one local desktop window is available to show the cost consent card.
    const localWindows = this.deps.windows().filter((id) => this.deps.isLocalWindow(id))
    if (!localWindows.length) {
      throw new PluginCallError('unavailable', 'No local window is available to confirm charges')
    }

    const jobId = 'job_' + randomBytes(16).toString('base64url')
    const inputFiles: StoredInputRef[] = []
    const thumbnails: PluginJobConsentThumbnail[] = []

    if (refs.length > 0) {
      if (!invocation.pageInstance) {
        throw new PluginCallError('permission_denied', 'Media refs require an originating page')
      }
      const origin: MediaOrigin = {
        pluginId,
        portId: invocation.portId,
        instance: invocation.pageInstance,
      }
      this.deps.pinMedia(origin, refs, jobId)
      try {
        const images = this.deps.takeMedia(origin, jobId)
        const inputDir = path.join(this.deps.dir, 'inputs', jobId)
        await mkdir(inputDir, { recursive: true })
        for (let i = 0; i < images.length; i++) {
          const img = images[i]!
          const filePath = path.join(inputDir, `ref-${i}.${extForMime(img.mime)}`)
          await writeAtomic(filePath, img.data)
          inputFiles.push({ path: filePath, mime: img.mime, bytes: img.data.byteLength })
          thumbnails.push({
            index: i + 1,
            width: img.width,
            height: img.height,
            dataUrl: `data:image/webp;base64,${Buffer.from(img.thumbnail).toString('base64')}`,
          })
        }
      } catch (error) {
        this.deps.unpinMedia(jobId)
        await rm(path.join(this.deps.dir, 'inputs', jobId), { recursive: true, force: true }).catch(
          () => {},
        )
        throw error
      }
    }

    const token = randomBytes(24).toString('base64url')
    const expiresAt = now + PLUGIN_JOB_LIMITS.consentTimeoutMs
    const remoteMasked = invocation.deviceId !== null

    const storedJob: StoredJob = {
      job: jobId,
      pluginId,
      pluginTitle: owner.title,
      source: owner.source,
      epoch: owner.epoch,
      pluginRevision: owner.revision,
      originDeviceId: invocation.deviceId,
      ...(invocation.sessionId ? { sessionId: invocation.sessionId } : {}),
      profileId: profile,
      profileLabel: prepared.profileLabel,
      profileRevision: revision,
      templateId: prepared.templateId,
      bindingDigest: prepared.bindingDigest,
      target: prepared.target,
      model: prepared.model,
      requestModel: validated.model,
      operation,
      operationSpec: structuredClone(opSpec),
      downloadDomains: [...prepared.downloadDomains],
      request: validated.normalizedRequest,
      prompt: validated.prompt,
      requestCount: validated.requestCount,
      maxOutputs: validated.maxOutputs,
      parameters: validated.parameters,
      thumbnails,
      inputFiles,
      ...(collection !== undefined ? { collection } : {}),
      sequence: 1,
      state: 'awaitingConsent',
      items: [],
      errors: [],
      sent: false,
      consentToken: token,
      consentExpiresAt: expiresAt,
      ...(remoteMasked ? { remoteMasked: true } : {}),
      createdAt: now,
      updatedAt: now,
    }

    recentConsents.push(now)
    this.consentLog.set(pluginId, recentConsents)
    this.jobs.set(jobId, storedJob)
    this.dedup.set(dedupKey, { jobId, contentDigest, createdAt: now })
    await this.persist()

    this.armConsentTimer(storedJob)
    this.deps.send(localWindows, {
      type: 'plugins.jobConsentAsked',
      ask: this.toConsentAsk(storedJob),
    })
    this.broadcastJob(storedJob)
    return { job: jobId, state: 'awaitingConsent' }
  }

  get(pluginId: string, rawInput: unknown): PluginJobSnapshot {
    if (
      !isPlainRecord(rawInput) ||
      typeof rawInput.job !== 'string' ||
      !JOB_ID_RE.test(rawInput.job)
    ) {
      throw new PluginCallError('invalid_params', 'Invalid job id')
    }
    const job = this.jobs.get(rawInput.job)
    if (!job || job.pluginId !== pluginId) {
      throw new PluginCallError('not_found', 'Job not found')
    }
    return this.toSnapshot(job)
  }

  list(pluginId: string, rawInput: unknown): PluginJobListResult {
    const input = rawInput === undefined ? {} : rawInput
    if (!isPlainRecord(input)) {
      throw new PluginCallError('invalid_params', 'List options must be an object')
    }
    let limit: number = PLUGIN_JOB_LIMITS.listDefault
    if (input.limit !== undefined) {
      if (
        typeof input.limit !== 'number' ||
        !Number.isInteger(input.limit) ||
        input.limit < 1 ||
        input.limit > PLUGIN_JOB_LIMITS.listMax
      ) {
        throw new PluginCallError(
          'invalid_params',
          `limit must be an integer between 1 and ${PLUGIN_JOB_LIMITS.listMax}`,
        )
      }
      limit = input.limit
    }
    const cursor = typeof input.cursor === 'string' && input.cursor ? input.cursor : undefined
    const owned = [...this.jobs.values()]
      .filter((j) => j.pluginId === pluginId)
      .sort((a, b) => b.createdAt - a.createdAt || b.job.localeCompare(a.job))

    let start = 0
    if (cursor) {
      const idx = owned.findIndex((j) => j.job === cursor)
      start = idx >= 0 ? idx + 1 : owned.length
    }
    const page = owned.slice(start, start + limit)
    const next = start + limit < owned.length ? page.at(-1)?.job : undefined
    return {
      jobs: page.map((j) => this.toSnapshot(j)),
      ...(next ? { next } : {}),
    }
  }

  async cancel(pluginId: string, rawInput: unknown): Promise<PluginJobCancelResult> {
    if (
      !isPlainRecord(rawInput) ||
      typeof rawInput.job !== 'string' ||
      !JOB_ID_RE.test(rawInput.job)
    ) {
      throw new PluginCallError('invalid_params', 'Invalid job id')
    }
    const job = this.jobs.get(rawInput.job)
    if (!job || job.pluginId !== pluginId) {
      throw new PluginCallError('not_found', 'Job not found')
    }
    return this.cancelJobInternal(job)
  }

  async retryDownload(pluginId: string, rawInput: unknown): Promise<PluginJobSubmitResult> {
    if (
      !isPlainRecord(rawInput) ||
      typeof rawInput.job !== 'string' ||
      !JOB_ID_RE.test(rawInput.job) ||
      typeof rawInput.index !== 'number' ||
      !Number.isInteger(rawInput.index) ||
      rawInput.index < 0 ||
      rawInput.index >= PLUGIN_JOB_LIMITS.maxOutputs
    ) {
      throw new PluginCallError('invalid_params', 'Invalid retryDownload arguments')
    }
    const job = this.jobs.get(rawInput.job)
    if (!job || job.pluginId !== pluginId) {
      throw new PluginCallError('not_found', 'Job not found')
    }
    await this.retryDownloadInternal(job, rawInput.index)
    return { job: job.job, state: job.state }
  }

  pendingConsents(portId: string): PluginJobConsentAsk[] {
    if (!this.deps.isDesktopApp() || !this.deps.isLocalWindow(portId)) return []
    const now = this.now()
    const out: PluginJobConsentAsk[] = []
    for (const job of this.jobs.values()) {
      if (job.state !== 'awaitingConsent') continue
      if (!job.consentExpiresAt || job.consentExpiresAt <= now) {
        this.expireConsent(job)
        continue
      }
      out.push(this.toConsentAsk(job))
    }
    return out.sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * Dedicated cost confirmation gate. Accepts ONLY local desktop windows in Step E.
   * Rejects paired devices, bots, routines, workflows, channel plugins, and rapid clicks < 500 ms.
   */
  async answerConsent(
    input: { job: string; token: string; allow: boolean; revealConfirmed?: boolean },
    portId: string,
  ): Promise<{ outcome: 'accepted' | 'declined' | 'expired' | 'stale' }> {
    if (!this.deps.isDesktopApp() || !this.deps.isLocalWindow(portId)) {
      throw new PluginCallError(
        'permission_denied',
        'Only the local desktop user can confirm plugin charges',
      )
    }
    const job = this.jobs.get(input.job)
    if (!job || job.state !== 'awaitingConsent') {
      return { outcome: 'stale' }
    }
    if (!job.consentToken || job.consentToken !== input.token) {
      throw new PluginCallError('permission_denied', 'Confirmation token mismatch')
    }

    const now = this.now()
    if (!job.consentExpiresAt || now >= job.consentExpiresAt) {
      this.expireConsent(job)
      await this.persist()
      return { outcome: 'expired' }
    }

    if (input.allow) {
      const askedAt = job.consentExpiresAt - PLUGIN_JOB_LIMITS.consentTimeoutMs
      if (now - askedAt < PLUGIN_JOB_LIMITS.consentArmMs) {
        throw new PluginCallError('busy', 'Confirmation button is not armed yet')
      }
      if (job.remoteMasked && input.revealConfirmed !== true) {
        throw new PluginCallError(
          'restricted',
          'Review the prompt and references before confirming',
        )
      }
      // Re-verify installation, permissions, and profile binding before accepting.
      const stillValid = await this.verifyStillAuthorized(job)
      // Another answer, a cancellation or the timeout may have settled the card meanwhile.
      if (this.currentState(job) !== 'awaitingConsent' || job.consentToken !== input.token) {
        return { outcome: 'stale' }
      }
      if (!stillValid) {
        this.clearConsentTimer(job.job)
        job.consentToken = undefined
        this.setState(job, 'failed', { failureCode: 'revoked' })
        await this.cleanupInputs(job)
        await this.persist()
        this.notifyConsentSettled(job.job, 'cancelled')
        return { outcome: 'stale' }
      }

      this.clearConsentTimer(job.job)
      job.consentToken = undefined
      job.approvedAt = now
      this.setState(job, 'queued', { outcome: 'accepted' })
      await this.persist()
      this.notifyConsentSettled(job.job, 'accepted')
      void this.pump()
      return { outcome: 'accepted' }
    }

    this.clearConsentTimer(job.job)
    job.consentToken = undefined
    this.setState(job, 'declined', { outcome: 'declined', failureCode: 'declined' })
    await this.cleanupInputs(job)
    await this.persist()
    this.notifyConsentSettled(job.job, 'declined')
    return { outcome: 'declined' }
  }

  jobCard(pluginId: string, jobId: string, portId: string): PluginJobCardView | null {
    if (!this.deps.isLocalWindow(portId)) return null
    const job = this.jobs.get(jobId)
    if (!job || job.pluginId !== pluginId) return null
    return this.toCardView(job)
  }

  async hostCancel(
    pluginId: string,
    jobId: string,
    portId: string,
  ): Promise<PluginJobCardView | null> {
    if (!this.deps.isLocalWindow(portId)) return null
    const job = this.jobs.get(jobId)
    if (!job || job.pluginId !== pluginId) return null
    await this.cancelJobInternal(job)
    return this.toCardView(job)
  }

  async hostRetryDownload(
    pluginId: string,
    jobId: string,
    index: number | undefined,
    portId: string,
  ): Promise<PluginJobCardView | null> {
    if (!this.deps.isLocalWindow(portId)) return null
    const job = this.jobs.get(jobId)
    if (!job || job.pluginId !== pluginId) return null
    if (index !== undefined) {
      await this.retryDownloadInternal(job, index)
    } else {
      const urls = this.pendingUrls[job.job] ?? {}
      const indices = Object.keys(urls).map(Number).filter(Number.isInteger)
      for (const idx of indices) {
        const item = job.items.find((i) => i.index === idx)
        if (!item || item.state !== 'ready') {
          await this.retryDownloadInternal(job, idx)
        }
      }
    }
    return this.toCardView(job)
  }

  async hostCheckStatus(
    pluginId: string,
    jobId: string,
    portId: string,
  ): Promise<PluginJobCardView | null> {
    if (!this.deps.isLocalWindow(portId)) return null
    const job = this.jobs.get(jobId)
    if (!job || job.pluginId !== pluginId || !job.serverJobId || !job.operationSpec.poll) {
      return job && job.pluginId === pluginId ? this.toCardView(job) : null
    }
    // A settled job has nothing left to ask for, and a request under way answers for this one.
    if (this.activeCalls.has(job.job)) return this.toCardView(job)
    if (job.state === 'running') {
      this.clearPollTimer(job.job)
      await this.runPollLoop(job)
    } else if (job.state === 'unknown') {
      await this.runSinglePoll(job)
    }
    return this.toCardView(job)
  }

  /** Resolves a verified job output thumbnail/image for a trusted local plugin page. */
  async readOutputThumbnail(
    pluginId: string,
    ref: string,
  ): Promise<{ mime: string; bytes: Uint8Array } | null> {
    const entry = this.outputFiles.get(ref)
    if (!entry) return null
    // Verify ownership across jobs
    const owned = [...this.jobs.values()].some(
      (j) =>
        j.pluginId === pluginId &&
        j.items.some((item) => item.ref === ref && item.state === 'ready'),
    )
    if (!owned) return null
    const bytes = await readFile(entry.thumbPath).catch(() => null)
    // The picture itself stands in for a thumbnail that is gone.
    const mime = entry.thumbPath === entry.path ? entry.mime : 'image/webp'
    return bytes && { mime, bytes }
  }

  /** The full picture of a ready output, for the user of a local window to open, copy or save. */
  async readOutputImage(
    pluginId: string,
    jobId: string,
    index: number,
    portId: string,
  ): Promise<AttachmentBytes | null> {
    if (!this.deps.isLocalWindow(portId)) return null
    const job = this.jobs.get(jobId)
    if (!job || job.pluginId !== pluginId) return null
    const item = job.items.find((i) => i.index === index && i.state === 'ready')
    const entry = item?.ref ? this.outputFiles.get(item.ref) : undefined
    const bytes = entry && (await readFile(entry.path).catch(() => null))
    return bytes ? { mimeType: entry.mime, bytes: toArrayBuffer(bytes) } : null
  }

  /** Called when a plugin is disabled, updated, or uninstalled. */
  async pluginChanged(pluginId: string, activeRevision: string | null): Promise<void> {
    let changed = false
    for (const job of this.jobs.values()) {
      if (job.pluginId !== pluginId) continue
      const revoked = activeRevision === null
      const updated = activeRevision !== null && job.pluginRevision !== activeRevision
      if (!revoked && !updated) continue
      if (job.state === 'awaitingConsent' || job.state === 'queued') {
        this.clearConsentTimer(job.job)
        job.consentToken = undefined
        this.setState(job, 'cancelled', { outcome: 'cancelled', failureCode: 'revoked' })
        await this.cleanupInputs(job)
        this.notifyConsentSettled(job.job, 'cancelled')
        changed = true
      } else if (revoked && RUNNING_STATES.has(job.state)) {
        // Revocation aborts in-flight jobs and marks them cancelled with possible charge.
        await this.cancelJobInternal(job)
        changed = true
      }
      // Note: On a package update (`updated && !revoked`), already-submitted jobs finish under
      // their frozen snapshot without being handed to the new script.
    }
    if (changed) await this.persist()
  }

  flush(): Promise<void> {
    return this.persistChain
  }

  stop(): void {
    this.stopped = true
    for (const timer of this.consentTimers.values()) clearTimeout(timer)
    this.consentTimers.clear()
    for (const timer of this.jobTimers.values()) clearTimeout(timer)
    this.jobTimers.clear()
    for (const timer of this.pollTimers.values()) clearTimeout(timer)
    this.pollTimers.clear()
    if (this.sweepTimer) clearTimeout(this.sweepTimer)
    for (const callId of this.activeCalls.values()) {
      try {
        this.deps.abortCall(callId)
      } catch {
        // Best-effort abort during host shutdown.
      }
    }
    this.activeCalls.clear()
  }

  // ---- Internal scheduling & execution ----

  private async pump(): Promise<void> {
    if (this.stopped) return
    if (this.pumping) {
      this.pumpAgain = true
      return
    }
    this.pumping = true
    try {
      do {
        this.pumpAgain = false
        while (!this.stopped) {
          let runningTotal = 0
          const runningByPlugin = new Map<string, number>()
          for (const j of this.jobs.values()) {
            if (RUNNING_STATES.has(j.state)) {
              runningTotal++
              runningByPlugin.set(j.pluginId, (runningByPlugin.get(j.pluginId) ?? 0) + 1)
            }
          }
          if (runningTotal >= PLUGIN_JOB_LIMITS.runningPerHost) break

          const candidate = [...this.jobs.values()]
            .filter(
              (j) =>
                j.state === 'queued' &&
                (runningByPlugin.get(j.pluginId) ?? 0) < PLUGIN_JOB_LIMITS.runningPerPlugin,
            )
            .sort((a, b) => (a.approvedAt ?? a.createdAt) - (b.approvedAt ?? b.createdAt))[0]

          if (!candidate) break

          const now = this.now()
          // Section 6.2: If 5 minutes elapsed since approval without sending, return to awaitingConsent.
          if (
            !candidate.approvedAt ||
            now - candidate.approvedAt > PLUGIN_JOB_LIMITS.approvedToSubmitMs
          ) {
            candidate.approvedAt = undefined
            candidate.outcome = undefined
            candidate.consentToken = randomBytes(24).toString('base64url')
            candidate.consentExpiresAt = now + PLUGIN_JOB_LIMITS.consentTimeoutMs
            this.setState(candidate, 'awaitingConsent')
            await this.persist()
            this.armConsentTimer(candidate)
            const localWindows = this.deps.windows().filter((id) => this.deps.isLocalWindow(id))
            if (localWindows.length) {
              this.deps.send(localWindows, {
                type: 'plugins.jobConsentAsked',
                ask: this.toConsentAsk(candidate),
              })
            }
            continue
          }

          // Re-verify authorization immediately before transitioning queued -> submitting.
          const authorized = await this.verifyStillAuthorized(candidate)
          if (this.stopped || candidate.state !== 'queued') continue
          if (!authorized) {
            this.setState(candidate, 'failed', { failureCode: 'revoked' })
            await this.cleanupInputs(candidate)
            await this.persist()
            continue
          }

          // Atomically commit `submitting` to disk BEFORE dispatching to main so a crash after this
          // point never duplicates a paid request on restart. Without that record nothing is sent.
          this.setState(candidate, 'submitting')
          const recorded = await this.persist()
          if (recorded) {
            void this.executeSubmitted(candidate)
          } else if (this.currentState(candidate) === 'submitting') {
            this.setState(candidate, 'failed', { failureCode: 'unavailable' })
            await this.cleanupInputs(candidate)
          }
        }
      } while (this.pumpAgain && !this.stopped)
    } finally {
      this.pumping = false
    }
  }

  private async executeSubmitted(job: StoredJob): Promise<void> {
    const callId = randomUUID()
    this.activeCalls.set(job.job, callId)
    const outDir = path.join(this.deps.dir, 'outputs', job.job)

    const jobTimer = setTimeout(() => {
      if (this.activeCalls.get(job.job) === callId) {
        this.deps.abortCall(callId)
      }
    }, PLUGIN_JOB_LIMITS.jobTimeoutMs)
    jobTimer.unref?.()
    this.jobTimers.set(job.job, jobTimer)

    try {
      await mkdir(outDir, { recursive: true })
      // The last point where a cancellation still means that nothing was sent.
      if (this.stopped || job.state !== 'submitting') return
      const reply = await this.deps.executeJob({
        callId,
        jobId: job.job,
        pluginId: job.pluginId,
        profileId: job.profileId,
        revision: job.profileRevision,
        operation: job.operation,
        target: job.target,
        bodySpec: {
          body: job.operationSpec.body,
          parameters: job.operationSpec.parameters,
          model: job.model,
          request: job.request,
        },
        inputFiles: job.inputFiles,
        resultSpec: job.operationSpec.result,
        pollSpec: job.operationSpec.poll,
        downloadDomains: job.downloadDomains,
        outputDir: outDir,
        timeoutMs: PLUGIN_JOB_LIMITS.networkTimeoutMs,
      })

      // Late reply MUST NEVER flip a cancelled job back to succeeded/partial.
      if (this.stopped || this.currentState(job) === 'cancelled') return

      if (reply.sent) job.sent = true

      if (!reply.ok) {
        const code = reply.failureCode ?? 'service_error'
        if (code === 'cancelled') {
          this.setState(job, 'cancelled', { outcome: 'cancelled', failureCode: 'cancelled' })
        } else if (reply.sent && (code === 'timeout' || code === 'connection_failed')) {
          this.setState(job, 'unknown', { failureCode: code, sent: true })
        } else {
          this.setState(job, 'failed', { failureCode: code, sent: reply.sent })
        }
        await this.cleanupInputs(job)
        await this.persist()
        return
      }

      if (reply.pollStatus === 'failed') {
        if (reply.serverJobId) job.serverJobId = reply.serverJobId
        this.setState(job, 'failed', { failureCode: 'service_error', sent: true })
        await this.cleanupInputs(job)
        await this.persist()
        return
      }

      if (reply.serverJobId && job.operationSpec.poll && reply.pollStatus !== 'done') {
        job.serverJobId = reply.serverJobId
        job.pollStartedAt = this.now()
        this.setState(job, 'running', { sent: true })
        await this.cleanupInputs(job)
        await this.persist()
        void this.runPollLoop(job)
        return
      }

      await this.applyOutputs(job, reply.outputs ?? [])
    } catch {
      if (!this.stopped && this.currentState(job) !== 'cancelled') {
        this.setState(job, job.sent ? 'unknown' : 'failed', {
          failureCode: 'connection_failed',
        })
        await this.cleanupInputs(job)
        await this.persist()
      }
    } finally {
      clearTimeout(jobTimer)
      this.jobTimers.delete(job.job)
      if (this.activeCalls.get(job.job) === callId) this.activeCalls.delete(job.job)
      void this.pump()
    }
  }

  private async runPollLoop(job: StoredJob, isRecovery = false): Promise<void> {
    try {
      if (
        this.stopped ||
        TERMINAL_STATES.has(job.state) ||
        !job.serverJobId ||
        !job.operationSpec.poll
      ) {
        return
      }
      const startedAt = job.pollStartedAt ?? job.approvedAt ?? job.createdAt
      const deadline = startedAt + PLUGIN_JOB_LIMITS.jobTimeoutMs
      if (!isRecovery && this.now() >= deadline) {
        this.setState(job, 'unknown', { failureCode: 'timeout', sent: true })
        await this.persist()
        return
      }
      const finished = await this.runSinglePoll(job, deadline)
      if (finished || this.stopped || TERMINAL_STATES.has(job.state)) return
      const remaining = deadline - this.now()
      if (remaining <= 0) {
        this.setState(job, 'unknown', { failureCode: 'timeout', sent: true })
        await this.persist()
        return
      }
      const timer = setTimeout(
        () => {
          this.pollTimers.delete(job.job)
          void this.runPollLoop(job)
        },
        Math.min(POLL_INTERVAL_MS, Math.max(1, remaining)),
      )
      timer.unref?.()
      this.pollTimers.set(job.job, timer)
    } finally {
      if (!this.stopped && !RUNNING_STATES.has(job.state)) void this.pump()
    }
  }

  private async runSinglePoll(job: StoredJob, deadline?: number): Promise<boolean> {
    const pollSpec = job.operationSpec.poll
    if (!pollSpec || !job.serverJobId) return true
    const callId = randomUUID()
    this.activeCalls.set(job.job, callId)
    const outDir = path.join(this.deps.dir, 'outputs', job.job)
    const remaining =
      deadline !== undefined ? deadline - this.now() : PLUGIN_JOB_LIMITS.networkTimeoutMs
    const timeoutMs =
      remaining > 0
        ? Math.min(PLUGIN_JOB_LIMITS.networkTimeoutMs, remaining)
        : PLUGIN_JOB_LIMITS.networkTimeoutMs
    try {
      await mkdir(outDir, { recursive: true })
      const reply = await this.deps.pollJob({
        callId,
        jobId: job.job,
        pluginId: job.pluginId,
        profileId: job.profileId,
        revision: job.profileRevision,
        operation: job.operation,
        target: job.target,
        pollPath: pollSpec.path,
        pollSpec,
        serverJobId: job.serverJobId,
        resultSpec: job.operationSpec.result,
        downloadDomains: job.downloadDomains,
        outputDir: outDir,
        timeoutMs,
      })
      if (this.stopped || job.state === 'cancelled') return true
      if (!reply.ok) {
        const code = reply.failureCode ?? 'service_error'
        if (code === 'cancelled') {
          this.setState(job, 'cancelled', { outcome: 'cancelled', failureCode: 'cancelled' })
          await this.persist()
          return true
        }
        if (code === 'connection_failed' || code === 'timeout') {
          return false
        }
        // A check that fails says nothing of the job, which the service may still finish.
        this.setState(job, 'unknown', { failureCode: code })
        await this.persist()
        return true
      }
      if (reply.pollStatus === 'failed') {
        this.setState(job, 'failed', { failureCode: 'service_error' })
        await this.persist()
        return true
      }
      if (reply.pollStatus === 'done' || (reply.outputs && reply.outputs.length > 0)) {
        await this.applyOutputs(job, reply.outputs ?? [])
        return true
      }
      return false
    } catch {
      return false
    } finally {
      if (this.activeCalls.get(job.job) === callId) this.activeCalls.delete(job.job)
    }
  }

  private async applyOutputs(job: StoredJob, outputs: readonly JobParsedOutput[]): Promise<void> {
    if (this.stopped || job.state === 'cancelled') return
    const now = this.now()
    const items: PluginJobItem[] = []
    const errors: PluginJobErrorEntry[] = []
    const urlsToFetch: Record<string, PendingUrlEntry> = {}

    for (const out of outputs.slice(0, PLUGIN_JOB_LIMITS.maxOutputs)) {
      if (out.kind === 'image' && out.image) {
        const committed = await this.commitVerifiedImage(job, out.index, out.image)
        items.push(committed)
      } else if (out.kind === 'url' && out.url) {
        items.push({ index: out.index, state: 'pending' })
        urlsToFetch[String(out.index)] = {
          url: out.url,
          expiresAt: now + PLUGIN_JOB_LIMITS.tempResultMs,
        }
      } else {
        const code = out.errorCode ?? 'parse_failed'
        items.push({ index: out.index, state: 'failed', errorCode: code })
        errors.push({ index: out.index, code })
      }
    }

    job.items = items
    job.errors = errors
    await this.cleanupInputs(job)

    if (Object.keys(urlsToFetch).length > 0) {
      this.pendingUrls[job.job] = { ...(this.pendingUrls[job.job] ?? {}), ...urlsToFetch }
      this.setState(job, 'downloading')
      await this.persist()
      await this.downloadPendingItems(job)
      return
    }

    await this.finalizeJobFromItemsDurable(job)
  }

  private async downloadPendingItems(job: StoredJob): Promise<void> {
    try {
      const map = this.pendingUrls[job.job]
      if (!map) {
        await this.finalizeJobFromItemsDurable(job)
        return
      }
      const outDir = path.join(this.deps.dir, 'outputs', job.job)
      await mkdir(outDir, { recursive: true })

      const indices = Object.keys(map)
        .map(Number)
        .filter((n) => Number.isInteger(n))
        .sort((a, b) => a - b)

      for (const index of indices) {
        if (this.stopped || job.state === 'cancelled') return
        const existing = job.items.find((i) => i.index === index)
        if (existing?.state === 'ready') {
          delete map[String(index)]
          continue
        }
        await this.downloadSingleItem(job, index, outDir)
      }

      if (this.stopped || job.state === 'cancelled') return
      if (this.pendingUrls[job.job] && Object.keys(this.pendingUrls[job.job]!).length === 0) {
        delete this.pendingUrls[job.job]
      }
      await this.finalizeJobFromItemsDurable(job)
    } finally {
      if (!this.stopped && !RUNNING_STATES.has(job.state)) void this.pump()
    }
  }

  private async downloadSingleItem(job: StoredJob, index: number, outDir: string): Promise<void> {
    const entry = this.pendingUrls[job.job]?.[String(index)]
    if (!entry || entry.expiresAt <= this.now()) {
      this.updateItemFailure(job, index, 'expired', false)
      if (this.pendingUrls[job.job]) delete this.pendingUrls[job.job]![String(index)]
      return
    }

    const item = job.items.find((i) => i.index === index)
    if (item) item.state = 'downloading'
    this.touch(job)
    this.broadcastJob(job)

    const callId = randomUUID()
    this.activeCalls.set(job.job, callId)
    try {
      const reply = await this.deps.downloadItem({
        callId,
        jobId: job.job,
        url: entry.url,
        downloadDomains: job.downloadDomains,
        outputDir: outDir,
        index,
        timeoutMs: PLUGIN_JOB_LIMITS.networkTimeoutMs,
      })
      if (this.stopped || job.state === 'cancelled') return
      if (reply.ok && reply.image) {
        const committed = await this.commitVerifiedImage(job, index, reply.image)
        const pos = job.items.findIndex((i) => i.index === index)
        if (pos >= 0) job.items[pos] = committed
        else job.items.push(committed)
        job.errors = job.errors.filter((e) => e.index !== index)
        // Purge temporary signed URL once downloaded cleanly.
        if (this.pendingUrls[job.job]) delete this.pendingUrls[job.job]![String(index)]
      } else {
        const code = reply.errorCode ?? 'connection_failed'
        const retryable =
          code === 'connection_failed' || code === 'timeout' || code === 'service_error'
        this.updateItemFailure(job, index, code, retryable)
        if (!retryable && this.pendingUrls[job.job]) {
          delete this.pendingUrls[job.job]![String(index)]
        }
      }
    } finally {
      if (this.activeCalls.get(job.job) === callId) this.activeCalls.delete(job.job)
    }
  }

  /** Retries of a plugin run one after another, so a repeated one finds the item there. */
  private retryDownloadInternal(job: StoredJob, index: number): Promise<void> {
    return this.inTurn(this.retryTails, job.pluginId, () => this.retryInTurn(job, index))
  }

  private async retryInTurn(job: StoredJob, index: number): Promise<void> {
    if (job.items.some((item) => item.index === index && item.state === 'ready')) return
    if (job.state === 'cancelled' || !TERMINAL_STATES.has(job.state)) {
      throw new PluginCallError('invalid_params', 'Job cannot retry download in its current state')
    }
    const entry = this.pendingUrls[job.job]?.[String(index)]
    if (!entry || entry.expiresAt <= this.now()) {
      throw new PluginCallError('not_found', 'No downloadable URL is available for this item')
    }
    const outDir = path.join(this.deps.dir, 'outputs', job.job)
    await mkdir(outDir, { recursive: true })
    this.setState(job, 'downloading')
    try {
      await this.persist()
      await this.downloadSingleItem(job, index, outDir)
      if (this.stopped || this.currentState(job) === 'cancelled') return
      if (this.pendingUrls[job.job] && Object.keys(this.pendingUrls[job.job]!).length === 0) {
        delete this.pendingUrls[job.job]
      }
      await this.finalizeJobFromItemsDurable(job)
    } finally {
      if (!this.stopped && !RUNNING_STATES.has(job.state)) void this.pump()
    }
  }

  private updateItemFailure(
    job: StoredJob,
    index: number,
    code: PluginJobFailureCode,
    retryable: boolean,
  ): void {
    const state = code === 'download_domain_blocked' ? 'blocked' : retryable ? 'missing' : 'failed'
    const pos = job.items.findIndex((i) => i.index === index)
    const updated: PluginJobItem = { index, state, errorCode: code }
    if (pos >= 0) job.items[pos] = updated
    else job.items.push(updated)
    job.errors = [
      ...job.errors.filter((e) => e.index !== index),
      { index, code, retryableDownload: retryable },
    ]
  }

  private finalizeDownloadsAfterExpiry(job: StoredJob): void {
    for (const item of job.items) {
      if (item.state === 'pending' || item.state === 'downloading') {
        item.state = 'missing'
        item.errorCode = 'expired'
      }
    }
    delete this.pendingUrls[job.job]
    this.finalizeJobFromItems(job)
  }

  /** Gives what a settled job fetched its time to live, unless it is a library's. */
  private keepForNow(job: StoredJob): void {
    if (job.collection || !job.items.some((item) => item.state === 'ready')) return
    job.tempExpiresAt = this.now() + PLUGIN_JOB_LIMITS.tempResultMs
  }

  private finalizeJobFromItems(job: StoredJob, silent = false): void {
    const readyCount = job.items.filter((i) => i.state === 'ready').length
    const totalCount = job.items.length
    this.keepForNow(job)
    if (totalCount > 0 && readyCount === totalCount) {
      this.setState(job, 'succeeded', { failureCode: undefined }, silent)
    } else if (readyCount > 0) {
      const firstErr = job.errors[0]?.code
      this.setState(job, 'partial', { ...(firstErr ? { failureCode: firstErr } : {}) }, silent)
    } else {
      const firstErr = job.errors[0]?.code ?? 'parse_failed'
      this.setState(job, 'failed', { failureCode: firstErr }, silent)
    }
  }

  private async finalizeJobFromItemsDurable(job: StoredJob): Promise<void> {
    this.finalizeJobFromItems(job, true)
    await this.persist()
    this.broadcastJob(job)
  }

  private async commitVerifiedImage(
    job: StoredJob,
    index: number,
    image: ProcessedImage,
  ): Promise<PluginJobItem> {
    const outDir = path.join(this.deps.dir, 'outputs', job.job)
    await mkdir(outDir, { recursive: true })
    const imgPath = path.join(outDir, `img-${index}.${extForMime(image.mime)}`)
    const thumbPath = path.join(outDir, `thumb-${index}.webp`)
    // Write image + thumbnail atomically BEFORE updating the job record.
    await writeAtomic(imgPath, image.data)
    await writeAtomic(thumbPath, image.thumbnail)
    const ref = 'pjo_' + randomBytes(18).toString('base64url')
    this.outputFiles.set(ref, { path: imgPath, thumbPath, mime: image.mime })
    return {
      index,
      state: 'ready',
      ref,
      width: image.width,
      height: image.height,
      mime: image.mime,
      bytes: image.data.byteLength,
    }
  }

  private async cancelJobInternal(job: StoredJob): Promise<PluginJobCancelResult> {
    if (TERMINAL_STATES.has(job.state)) {
      return {
        job: job.job,
        state: job.state,
        ...(job.sent ? { mayHaveBeenCharged: true } : {}),
      }
    }
    const wasAwaiting = job.state === 'awaitingConsent'
    const wasRunning = RUNNING_STATES.has(job.state)
    const wasSent = job.sent || wasRunning
    this.clearConsentTimer(job.job)
    this.clearPollTimer(job.job)
    job.consentToken = undefined
    const activeCall = this.activeCalls.get(job.job)
    if (activeCall) {
      this.activeCalls.delete(job.job)
      try {
        this.deps.abortCall(activeCall)
      } catch {
        // Best-effort abort if the worker already exited.
      }
    }
    this.keepForNow(job)
    this.setState(job, 'cancelled', {
      outcome: 'cancelled',
      failureCode: 'cancelled',
      sent: wasSent,
    })
    delete this.pendingUrls[job.job]
    await this.cleanupInputs(job)
    await this.persist()
    if (wasAwaiting) this.notifyConsentSettled(job.job, 'cancelled')
    if (wasRunning) void this.pump()
    return {
      job: job.job,
      state: 'cancelled',
      ...(wasSent ? { mayHaveBeenCharged: true } : {}),
    }
  }

  private async verifyStillAuthorized(job: StoredJob): Promise<boolean> {
    const owner = this.deps.owner(job.pluginId)
    if (!owner || owner.epoch !== job.epoch || owner.revision !== job.pluginRevision) return false
    if (
      !hasPermission(owner.permissions, 'yuyu.jobs.submit') ||
      !hasPermission(owner.permissions, 'yuyu.profiles.use')
    ) {
      return false
    }
    if (job.collection && !hasPermission(owner.permissions, 'yuyu.library')) return false
    const prepared = await this.deps.prepareProfile({
      pluginId: job.pluginId,
      profileId: job.profileId,
      revision: job.profileRevision,
      operation: job.operation,
    })
    return (
      prepared.ok && prepared.bindingDigest === job.bindingDigest && prepared.target === job.target
    )
  }

  private checkStorageQuota(pluginId: string, maxOutputs: number): void {
    const reserveBytes = maxOutputs * PLUGIN_JOB_LIMITS.maxOutputFileBytes
    let pluginBytes = 0
    let pluginItems = 0
    let hostBytes = 0
    for (const j of this.jobs.values()) {
      const ready = j.items.filter((item) => item.state === 'ready')
      // What an unfinished job may still write is taken already.
      const open = TERMINAL_STATES.has(j.state)
        ? 0
        : Math.max(0, (j.maxOutputs ?? PLUGIN_JOB_LIMITS.maxOutputs) - ready.length)
      const used = ready.reduce(
        (sum, item) => sum + (item.bytes ?? 0),
        open * PLUGIN_JOB_LIMITS.maxOutputFileBytes,
      )
      hostBytes += used
      if (j.pluginId === pluginId) {
        pluginBytes += used
        pluginItems += ready.length + open
      }
    }
    if (
      pluginBytes + reserveBytes > PLUGIN_JOB_LIMITS.pluginLibraryBytes ||
      pluginItems + maxOutputs > PLUGIN_JOB_LIMITS.pluginLibraryItems ||
      hostBytes + reserveBytes > PLUGIN_JOB_LIMITS.hostLibraryBytes
    ) {
      throw new PluginCallError(
        'too_large',
        'Plugin storage quota is full; export or clean up items first',
      )
    }
  }

  private armConsentTimer(job: StoredJob): void {
    this.clearConsentTimer(job.job)
    const remaining = Math.max(0, (job.consentExpiresAt ?? 0) - this.now())
    const timer = setTimeout(() => {
      this.consentTimers.delete(job.job)
      if (job.state === 'awaitingConsent') {
        this.expireConsent(job)
        void this.persist()
      }
    }, remaining)
    timer.unref?.()
    this.consentTimers.set(job.job, timer)
  }

  private clearConsentTimer(jobId: string): void {
    const timer = this.consentTimers.get(jobId)
    if (timer) clearTimeout(timer)
    this.consentTimers.delete(jobId)
  }

  private clearPollTimer(jobId: string): void {
    const timer = this.pollTimers.get(jobId)
    if (timer) clearTimeout(timer)
    this.pollTimers.delete(jobId)
  }

  private expireConsent(job: StoredJob): void {
    if (job.state !== 'awaitingConsent') return
    this.clearConsentTimer(job.job)
    job.consentToken = undefined
    this.setState(job, 'expired', { outcome: 'expired', failureCode: 'expired' })
    void this.cleanupInputs(job)
    this.notifyConsentSettled(job.job, 'expired')
  }

  /** Forgets the links that ran out, and returns the jobs they were of. */
  private purgeExpiredPendingUrls(now: number): string[] {
    const jobs: string[] = []
    for (const [jobId, entries] of Object.entries(this.pendingUrls)) {
      const expired = Object.keys(entries).filter((idx) => entries[idx]!.expiresAt <= now)
      if (expired.length) jobs.push(jobId)
      for (const idx of expired) delete entries[idx]
      if (Object.keys(entries).length === 0) delete this.pendingUrls[jobId]
    }
    return jobs
  }

  /** When a job's results are due to go: never for a library's, nor while more are fetched. */
  private resultsEnd(job: StoredJob): number {
    return job.collection || RUNNING_STATES.has(job.state)
      ? Infinity
      : (job.tempExpiresAt ?? Infinity)
  }

  private async dropResults(job: StoredJob): Promise<void> {
    job.tempExpiresAt = undefined
    job.items = job.items.map((item) => {
      if (item.state !== 'ready') return item
      if (item.ref) this.outputFiles.delete(item.ref)
      return { ...item, state: 'missing', ref: undefined, bytes: undefined }
    })
    await this.cleanupJobFiles(job.job, true)
  }

  /** Sets the one timer for the next temporary result or signed link that runs out. */
  private armSweep(): void {
    if (this.sweepTimer) clearTimeout(this.sweepTimer)
    this.sweepTimer = null
    const next = Math.min(
      ...[...this.jobs.values()].map((job) => this.resultsEnd(job)),
      ...Object.values(this.pendingUrls).flatMap((entries) =>
        Object.values(entries).map((entry) => entry.expiresAt),
      ),
    )
    if (this.stopped || next === Infinity) return
    this.sweepTimer = setTimeout(() => void this.sweep(), Math.max(0, next - this.now()))
    this.sweepTimer.unref?.()
  }

  private async sweep(): Promise<void> {
    const now = this.now()
    const changed = new Set(this.purgeExpiredPendingUrls(now))
    for (const job of this.jobs.values()) {
      if (this.resultsEnd(job) > now) continue
      await this.dropResults(job)
      changed.add(job.job)
    }
    for (const id of changed) {
      const job = this.jobs.get(id)
      if (!job) continue
      this.touch(job)
      this.broadcastJob(job)
    }
    await this.persist()
  }

  private async cleanupInputs(job: StoredJob): Promise<void> {
    this.deps.unpinMedia(job.job)
    job.inputFiles = []
    job.thumbnails = []
    await rm(path.join(this.deps.dir, 'inputs', job.job), { recursive: true, force: true }).catch(
      () => {},
    )
  }

  private async cleanupJobFiles(jobId: string, outputsOnly: boolean): Promise<void> {
    if (!outputsOnly) {
      await rm(path.join(this.deps.dir, 'inputs', jobId), { recursive: true, force: true }).catch(
        () => {},
      )
    }
    await rm(path.join(this.deps.dir, 'outputs', jobId), { recursive: true, force: true }).catch(
      () => {},
    )
  }

  private currentState(job: StoredJob): PluginJobState {
    return job.state
  }

  private setState(
    job: StoredJob,
    next: PluginJobState,
    patch?: Partial<Pick<StoredJob, 'outcome' | 'failureCode' | 'sent' | 'progress'>>,
    silent = false,
  ): void {
    job.state = next
    if (patch) {
      if ('outcome' in patch) job.outcome = patch.outcome
      if ('failureCode' in patch) job.failureCode = patch.failureCode
      if ('sent' in patch && patch.sent !== undefined) job.sent = patch.sent
      if ('progress' in patch) job.progress = patch.progress
    }
    this.touch(job)
    if (!silent) this.broadcastJob(job)
  }

  private touch(job: StoredJob): void {
    job.sequence++
    job.updatedAt = this.now()
  }

  private notifyConsentSettled(jobId: string, outcome: PluginJobOutcome): void {
    const localWindows = this.deps.windows().filter((id) => this.deps.isLocalWindow(id))
    if (localWindows.length) {
      this.deps.send(localWindows, { type: 'plugins.jobConsentSettled', job: jobId, outcome })
    }
  }

  private broadcastJob(job: StoredJob): void {
    const localWindows = this.deps.windows().filter((id) => this.deps.isLocalWindow(id))
    if (localWindows.length) {
      this.deps.send(localWindows, {
        type: 'plugins.jobChanged',
        pluginId: job.pluginId,
        job: this.toCardView(job),
      })
    }
    this.deps.emitPluginEvent(job.pluginId, 'yuyu.job.changed', {
      job: job.job,
      state: job.state,
      sequence: job.sequence,
    })
  }

  private toConsentAsk(job: StoredJob): PluginJobConsentAsk {
    return {
      job: job.job,
      token: job.consentToken ?? '',
      pluginId: job.pluginId,
      pluginTitle: job.pluginTitle,
      source: job.source,
      hostLabel: this.deps.hostLabel(),
      target: job.target,
      model: job.requestModel,
      operation: job.operation,
      requestCount: job.requestCount,
      maxOutputs: job.maxOutputs,
      parameters: job.parameters.map((p) => ({ ...p })),
      costKnown: false,
      prompt: job.prompt,
      thumbnails: job.thumbnails.map((t) => ({ ...t })),
      createdAt: job.createdAt,
      expiresAt: job.consentExpiresAt ?? job.createdAt,
      ...(job.remoteMasked ? { remoteMasked: true } : {}),
    }
  }

  private toSnapshot(job: StoredJob): PluginJobSnapshot {
    return {
      job: job.job,
      sequence: job.sequence,
      state: job.state,
      ...(job.progress !== undefined ? { progress: job.progress } : {}),
      items: job.items.map((item) => ({ ...item })),
      errors: job.errors.map((err) => ({ ...err })),
      ...(job.outcome !== undefined ? { outcome: job.outcome } : {}),
      ...(job.failureCode !== undefined ? { failureCode: job.failureCode } : {}),
      ...(job.sent ? { sent: true } : {}),
      ...(job.serverJobId && job.operationSpec.poll ? { pollable: true } : {}),
    }
  }

  private toCardView(job: StoredJob): PluginJobCardView {
    const now = this.now()
    const pendingMap = this.pendingUrls[job.job] ?? {}
    const hasRetryableDownload = Object.entries(pendingMap).some(([idx, entry]) => {
      if (entry.expiresAt <= now) return false
      const item = job.items.find((i) => i.index === Number(idx))
      return !item || item.state !== 'ready'
    })
    const pollable = Boolean(job.serverJobId && job.operationSpec.poll)
    const resultsEnd = this.resultsEnd(job)
    return {
      job: job.job,
      pluginId: job.pluginId,
      sequence: job.sequence,
      state: job.state,
      ...(job.progress !== undefined ? { progress: job.progress } : {}),
      profileId: job.profileId,
      profileLabel: job.profileLabel,
      model: job.requestModel ?? job.model,
      operation: job.operation,
      ...(job.failureCode !== undefined ? { failureCode: job.failureCode } : {}),
      sent: job.sent,
      pollable,
      items: job.items.map((item) => ({ ...item })),
      errors: job.errors.map((err) => ({ ...err })),
      canCancel: job.state === 'awaitingConsent' || job.state === 'queued',
      canStop: RUNNING_STATES.has(job.state),
      canRetryDownload: hasRetryableDownload && !RUNNING_STATES.has(job.state),
      canCheckStatus: pollable && (job.state === 'running' || job.state === 'unknown'),
      canRegenerate:
        job.state === 'failed' ||
        job.state === 'partial' ||
        job.state === 'cancelled' ||
        job.state === 'declined' ||
        job.state === 'expired' ||
        job.state === 'unknown',
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      ...(resultsEnd !== Infinity ? { resultsExpireAt: resultsEnd } : {}),
    }
  }
}
