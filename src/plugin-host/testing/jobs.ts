// Image services and paid jobs in a test. The app's own job code checks each request, keeps the
// limits and moves the states; only what the user and the service answer comes from the fixtures.
import { setTimeout as delay } from 'node:timers/promises'
import {
  PLUGIN_JOB_LIMITS,
  type PluginJobConsentAsk,
  type PluginJobState,
} from '@shared/plugin-jobs'
import type { ProcessedImage } from '@shared/plugin-media'
import type { PluginPlatform } from '@shared/plugin-platform'
import type { ProfileRow } from '@shared/plugin-profiles'
import type { TestFixtures, TestJob } from '../../../packages/plugin-api/testing-fixtures'
import { PluginJobs, type JobExecuteReply } from '../../agent-host/plugin-runtime/jobs'
import type { PluginMedia } from '../../agent-host/plugin-runtime/media'
import type { PluginProfileDeps } from '../../agent-host/plugin-runtime/profiles-api'
import type { TestImagesTimeline } from './images'

export const WINDOW = 'offline-window'
const UNDER_WAY: ReadonlySet<PluginJobState> = new Set(['submitting', 'running', 'downloading'])
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const PICTURE: ProcessedImage = {
  mime: 'image/png',
  width: 1024,
  height: 1024,
  data: PIXEL,
  thumbnail: PIXEL,
}

/** What outlives a restart, with how many pictures each job, in the order they came, asked for. */
export interface TestTimeline extends TestImagesTimeline {
  jobs: Map<string, number>
}

export interface TestJobsDeps {
  pluginId: string
  title: string
  platform: PluginPlatform
  /** The permissions the script holds, with the optional ones given to it so far. */
  permissions: readonly string[]
  fixtures: TestFixtures
  timeline: TestTimeline
  dir: string
  /** The images the user chose, which a job may send. */
  media: Pick<PluginMedia, 'pin' | 'take' | 'unpin'>
  stats: { requests: number; posts: number }
  /** Runs the script's listeners of an event, and resolves to whether they all finished. */
  deliver(event: string, payload: unknown): Promise<boolean>
}

export class TestJobs {
  private readonly asks: PluginJobConsentAsk[] = []
  private readonly deliveries: Promise<boolean>[] = []
  private readonly unanswered = new Set<string>()
  private readonly rows: (ProfileRow & { template: string })[]
  private readonly jobs: PluginJobs
  private started = false

  constructor(private readonly deps: TestJobsDeps) {
    const { fixtures, platform, pluginId, timeline } = deps
    const [first] = platform.profiles
    this.rows = (fixtures.profiles ?? []).map((row) => ({
      template: first?.id ?? '',
      kind: 'endpoint',
      enabled: true,
      isDefault: false,
      revision: 1,
      secretState: 'set',
      ...row,
    }))
    this.jobs = new PluginJobs({
      dir: deps.dir,
      hostLabel: () => 'Offline',
      isDesktopApp: () => true,
      owner: () => ({
        pluginId,
        title: deps.title,
        source: { kind: 'local', path: 'offline' },
        epoch: 'offline',
        revision: 'offline',
        platform,
        permissions: deps.permissions,
      }),
      windows: () => [WINDOW],
      isLocalWindow: (id) => id === WINDOW,
      send: (_, event) => {
        if (event.type !== 'plugins.jobConsentAsked') return
        this.asks.push(event.ask)
        timeline.jobs.set(event.ask.job, event.ask.maxOutputs ?? PLUGIN_JOB_LIMITS.maxOutputs)
      },
      emitPluginEvent: (_, event, payload) => {
        if (this.started) this.deliveries.push(deps.deliver(event, payload))
      },
      pinMedia: (page, refs, job) => deps.media.pin(page, refs, job),
      takeMedia: (page, job) => deps.media.take(page, job),
      unpinMedia: (job) => deps.media.unpin(job),
      prepareProfile: async ({ profileId, revision, operation }) => {
        const row = this.rows.find((item) => item.id === profileId)
        const template = platform.profiles.find((item) => item.id === row?.template)
        const spec = template?.operations.find((item) => item.id === operation)
        if (!row?.enabled || row.secretState !== 'set' || row.revision !== revision || !spec)
          return { ok: false, code: 'unavailable' }
        return {
          ok: true,
          profileLabel: row.label,
          model: row.model,
          target: `https://offline.example.com/${spec.path.replace('{model}', row.model)}`,
          auth: template!.auth,
          templateId: template!.id,
          downloadDomains: template!.downloadDomains,
          bindingDigest: 'offline',
        }
      },
      executeJob: ({ jobId }) => this.answer(jobId),
      pollJob: async () => ({ ok: false, sent: true, failureCode: 'service_error' }),
      downloadItem: async () => ({ ok: false, errorCode: 'connection_failed' }),
      abortCall: () => {},
      now: () => (fixtures.now ?? Date.now()) + timeline.ahead,
    })
  }

  /** The calls of `yuyu.jobs.*` and what the script sees of the services. */
  readonly calls = {
    available: () => true,
    submit: (...args: Parameters<PluginJobs['submit']>) => this.jobs.submit(...args),
    get: (...args: Parameters<PluginJobs['get']>) => this.jobs.get(...args),
    list: (...args: Parameters<PluginJobs['list']>) => this.jobs.list(...args),
    cancel: (...args: Parameters<PluginJobs['cancel']>) => this.jobs.cancel(...args),
    retryDownload: (...args: Parameters<PluginJobs['retryDownload']>) =>
      this.jobs.retryDownload(...args),
  }

  readonly profiles: PluginProfileDeps = {
    platform: () => this.deps.platform,
    request: async (_, query) => {
      if (query.type === 'secret') return this.deps.fixtures.secrets?.[query.key] ?? null
      // The protected window is the app's: a test changes the services in its fixtures.
      if (query.type === 'manage') return { pending: 'offline' }
      return this.rows.filter((row) => !query.template || row.template === query.template)
    },
  }

  /** Takes up the jobs of the run before. As in the app, no script is told of it. */
  async start(): Promise<void> {
    await this.jobs.recover()
    this.started = true
  }

  async stop(): Promise<void> {
    this.jobs.stop()
    await this.jobs.flush()
  }

  /** Answers the cost cards as the fixtures say, then waits until the script has heard of it all. */
  async settle(): Promise<void> {
    for (const ask of this.asks.splice(0)) {
      const { consent } = this.fixture(ask.job)
      if (!consent) continue
      this.deps.timeline.ahead +=
        consent === 'expire' ? PLUGIN_JOB_LIMITS.consentTimeoutMs : PLUGIN_JOB_LIMITS.consentArmMs
      await this.jobs.answerConsent(
        { job: ask.job, token: ask.token, allow: consent === 'confirm' },
        WINDOW,
      )
    }
    while (this.moving() || this.deliveries.length) {
      const told = await Promise.all(this.deliveries.splice(0))
      if (told.includes(false)) throw new Error('Script hook failed')
      await delay(1)
    }
  }

  private fixture(job: string): TestJob {
    const order = [...this.deps.timeline.jobs.keys()].indexOf(job)
    return this.deps.fixtures.jobs?.[order] ?? {}
  }

  /** Whether a job will still move on its own, which one the service leaves unanswered does not. */
  private moving(): boolean {
    const { jobs } = this.jobs.list(this.deps.pluginId, { limit: PLUGIN_JOB_LIMITS.listMax })
    const running = jobs.filter(({ state }) => UNDER_WAY.has(state))
    const held = running.filter(({ job }) => this.unanswered.has(job)).length
    const queued = jobs.some(({ state }) => state === 'queued')
    return running.length > held || (queued && held < PLUGIN_JOB_LIMITS.runningPerPlugin)
  }

  /** The service's side of one paid request. */
  private async answer(job: string): Promise<JobExecuteReply> {
    const { images, broken = 0, failure, pending } = this.fixture(job)
    this.deps.stats.requests++
    this.deps.stats.posts++
    if (pending) {
      this.unanswered.add(job)
      return new Promise(() => {})
    }
    if (failure) return { ok: false, sent: true, failureCode: failure }
    const good = images ?? this.deps.timeline.jobs.get(job)! - broken
    return {
      ok: true,
      sent: true,
      outputs: Array.from({ length: good + broken }, (_, index) =>
        index < good
          ? { index, kind: 'image', image: PICTURE }
          : { index, kind: 'error', errorCode: 'parse_failed' },
      ),
    }
  }
}
