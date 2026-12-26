// JSON-only fixtures for the Marketplace harness's settings, clock, media and fake services.
// No address, agent or credential ever resolves against the developer's machine.
import { harnessOf, isAgentId } from '@shared/agents'
import {
  isRankedHarness,
  permissionModeRank,
  RANKED_HARNESSES,
  rankedModesOf,
  type ModeRank,
  type RankedHarness,
} from '@shared/permission-modes'
import { customUrlOrigin } from '@shared/plugin-bot-channels'
import { PluginCallError, type PluginCallErrorCode } from '@shared/plugin-host'
import { effectiveSetting, PLUGIN_API_VERSIONS } from '@shared/plugins'
import type { AgentId } from '@shared/thread'
import type { TestFixtures } from '../../../packages/plugin-api/testing-fixtures'
import {
  madeInAction,
  missingPermission,
  optionalPermission,
  SecretAnswer,
  type PluginApiCall,
  type PluginInvocationContext,
} from '../../agent-host/plugin-runtime/call'
import { PluginFiles } from '../../agent-host/plugin-runtime/files'
import { imageCalls } from '../../agent-host/plugin-runtime/files-api'
import { jobCalls } from '../../agent-host/plugin-runtime/jobs-api'
import {
  FETCH_RESPONSE_BYTES,
  networkDownload,
  networkFetch,
  type BinaryHttpTransport,
  type HttpTransport,
} from '../../agent-host/plugin-runtime/network'
import { ownCalls } from '../../agent-host/plugin-runtime/own-api'
import { profileCalls } from '../../agent-host/plugin-runtime/profiles-api'
import { sessions as sessionChecks } from '../../agent-host/plugin-runtime/args'
import type { PluginSessionInfo } from '../../agent-host/plugin-runtime/sessions-api'
import type { PluginStorage } from '../../agent-host/plugin-runtime/storage'
import { yuyuCalls } from '../../agent-host/plugin-runtime/yuyu-api'
import type { PluginManifest } from '../../agent-host/plugins/manifest'
import { HOST_FUNCTIONS } from '../host-functions'
import { TestImages, type TestImagesDeps } from './images'
import { TestJobs, type TestJobsDeps } from './jobs'

export type { TestFixtures }

export interface TestStats {
  calls: number
  denied: number
  requests: number
  posts: number
  bytes: number
  elapsedMs: number
  lastError?: PluginCallErrorCode
}

const FIXTURE_STARTED_MAX: ModeRank = 3

function isRankedFixtureStartMode(harness: RankedHarness, mode: string): boolean {
  if (mode === 'plan') return false
  if (!rankedModesOf(harness).includes(mode)) return false
  const rank = permissionModeRank(harness, mode)
  return rank !== null && rank <= FIXTURE_STARTED_MAX
}

function parseFixtureSessionStart(input: unknown) {
  let parsed: ReturnType<(typeof sessionChecks)['sessions.start']>
  try {
    parsed = sessionChecks['sessions.start'](input)
  } catch (error) {
    throw new PluginCallError('invalid_params', (error as Error).message)
  }
  let agent: AgentId | undefined
  if (parsed.agent !== undefined) {
    if (!isAgentId(parsed.agent))
      throw new PluginCallError('invalid_params', 'agent must be an agent id')
    agent = parsed.agent
  }
  if (parsed.mode !== undefined) {
    if (agent !== undefined) {
      const harness = harnessOf(agent)
      if (!isRankedHarness(harness) || !isRankedFixtureStartMode(harness, parsed.mode)) {
        throw new PluginCallError(
          'invalid_params',
          `${agent} has no mode ${parsed.mode} that a plugin can start a session in`,
        )
      }
    } else if (
      !RANKED_HARNESSES.some((harness) => isRankedFixtureStartMode(harness, parsed.mode!))
    ) {
      throw new PluginCallError(
        'invalid_params',
        `fake-agent has no mode ${parsed.mode} that a plugin can start a session in`,
      )
    }
  }
  return { ...parsed, agent }
}

function offline(): never {
  throw new PluginCallError('network_error', 'No matching offline fixture')
}

export function fixtureCalls(
  manifest: PluginManifest,
  fixtures: TestFixtures,
  storage: PluginStorage,
  stats: TestStats,
  run: Pick<TestJobsDeps, 'timeline' | 'dir' | 'deliver'> & Pick<TestImagesDeps, 'page'>,
) {
  const files = new PluginFiles({ now: () => fixtures.now ?? Date.now() })
  const permissions = [
    ...(manifest.kettu?.permissions ?? []),
    ...(manifest.platform?.permissions ?? []),
  ]
  const optional = manifest.platform?.optionalPermissions ?? []
  const answers = new Map<string, boolean>()
  const settings = manifest.kettu?.settings ?? []
  const customOrigins = () =>
    settings.flatMap((field) => {
      const value = fixtures.settings?.[field.key]
      const origin = field.type === 'url' && typeof value === 'string' && customUrlOrigin(value)
      return origin ? [origin] : []
    })

  const fetch: HttpTransport = async ({ url, method, body }) => {
    if (fixtures.offline) offline()
    const match = fixtures.network?.find((item) => item.url === url.href && item.method === method)
    if (!match) offline()
    stats.requests++
    if (method === 'POST') stats.posts++
    const size = Buffer.byteLength(match.body)
    stats.bytes += size + Buffer.byteLength(body ?? '')
    if (size > FETCH_RESPONSE_BYTES)
      throw new PluginCallError('too_large', 'Response exceeds limit')
    return { status: match.status, headers: {}, body: match.body }
  }
  const download: BinaryHttpTransport = async ({ url, maxBytes }) => {
    if (fixtures.offline) offline()
    const match = fixtures.media?.find((item) => item.url === url.href)
    if (!match) offline()
    if (typeof match.base64 !== 'string' || !match.base64)
      throw new PluginCallError('invalid_params', 'Expected Base64 text')
    if (match.base64.length > Math.ceil(maxBytes / 3) * 4)
      throw new PluginCallError('too_large', 'Download exceeds limit')
    stats.requests++
    const body = Buffer.from(match.base64, 'base64')
    if (body.toString('base64') !== match.base64)
      throw new PluginCallError('invalid_params', 'Expected Base64 text')
    stats.bytes += body.length
    if (body.length > maxBytes) throw new PluginCallError('too_large', 'Download exceeds limit')
    return { status: 200, headers: {}, body }
  }

  let sessions = 0
  const api: Record<string, PluginApiCall> = {
    'api.version': { permission: null, run: () => PLUGIN_API_VERSIONS.at(-1) },
    'app.locale': { permission: null, run: () => fixtures.locale ?? 'en' },
    'app.colorMode': { permission: null, run: () => fixtures.colorMode ?? 'light' },
    'network.fetch': networkFetch(fetch, { customTransport: fetch, customOrigins }),
    'network.download': networkDownload(download, {
      files,
      customTransport: download,
      customOrigins,
    }),
    'sessions.start': {
      permission: 'sessions.start',
      run: (_, [input]): Omit<PluginSessionInfo, 'agent'> & { agent: string } => {
        if (fixtures.agent !== true) throw new PluginCallError('unavailable', 'No fake agent')
        const parsed = parseFixtureSessionStart(input)
        const now = fixtures.now ?? Date.now()
        return {
          id: 'fixture-' + ++sessions,
          agent: parsed.agent ?? 'fake-agent',
          title: parsed.title ?? null,
          project: parsed.project ?? '',
          projectKey: null,
          projectName: null,
          parentId: null,
          createdAt: now,
          updatedAt: now,
          archived: false,
          state: 'ready',
          doing: null,
          origin: 'user',
          model: null,
          effort: null,
          mode: parsed.mode ?? null,
          branch: null,
          pullRequests: [],
          attention: 'none',
          waiting: 0,
          activity: null,
          plan: null,
          background: null,
          turnStartedAt: null,
          lastTurn: null,
        }
      },
    },
    ...ownCalls({
      storage,
      setting: (_, key) => {
        const field = settings.find((item) => item.key === key)
        if (!field || field.type === 'secret')
          throw new PluginCallError('not_found', 'No such setting')
        return effectiveSetting(field, fixtures.settings?.[key])!
      },
      secret: (_, key) => {
        if (!settings.some((item) => item.key === key && item.type === 'secret')) {
          throw new PluginCallError('not_found', 'No such secret')
        }
        return fixtures.secrets && Object.hasOwn(fixtures.secrets, key)
          ? fixtures.secrets[key]
          : null
      },
      setStatus: () => {},
    }),
  }
  const { platform } = manifest
  const desktop = fixtures.desktop !== false
  const { pluginId } = run.page
  const common = { ...run, title: manifest.name, permissions, fixtures }
  const images = desktop && !fixtures.legacy ? new TestImages(common) : undefined
  const jobs =
    platform && images
      ? new TestJobs({ ...common, pluginId, platform, stats, media: images.media })
      : undefined
  if (!fixtures.legacy) {
    const calls = {
      ...profileCalls(jobs?.profiles),
      ...jobCalls(jobs?.calls),
      ...imageCalls(images?.calls),
    }
    Object.assign(api, calls, {
      'yuyu.pages.invalidate': {
        permission: 'yuyu.pages',
        run: (_, [input]) => {
          if (!platform?.pages.some(({ id }) => id === Object(input).page))
            throw new PluginCallError('invalid_params', 'page is not a page of the plugin')
          return { queued: true }
        },
      },
    } satisfies Record<string, PluginApiCall>)
    const names = [...Object.keys(HOST_FUNCTIONS), ...Object.keys(api)]
    Object.assign(
      api,
      yuyuCalls(names, undefined, () => desktop),
    )
  }
  return {
    files,
    answers,
    images,
    jobs,
    async invoke(
      pluginId: string,
      name: string,
      args: unknown[],
      invocation?: PluginInvocationContext,
    ) {
      const start = performance.now()
      stats.calls++
      try {
        if (!Object.hasOwn(api, name))
          throw new PluginCallError('unknown_function', 'Not available offline')
        const call = api[name]!
        if (!madeInAction(call, invocation, () => images?.pageOpen ?? true))
          throw new PluginCallError(
            'permission_denied',
            'Only an action on an open page may do this',
          )
        const request = optionalPermission(call.permission, permissions, optional, name, args)
        if (request) {
          const allowed = answers.get(request)
          answers.delete(request)
          if (allowed !== true)
            throw new PluginCallError('permission_denied', 'Optional permission denied')
          permissions.push(request)
        }
        if (missingPermission(call.permission, permissions))
          throw new PluginCallError('permission_denied', 'Missing permission')
        const answer = await call.run(
          { pluginId, permissions, ...(invocation && { invocation }) },
          args,
        )
        return answer instanceof SecretAnswer ? answer.result : answer
      } catch (error) {
        stats.denied++
        stats.lastError = error instanceof PluginCallError ? error.code : 'failed'
        throw new PluginCallError(stats.lastError, 'Offline call rejected')
      } finally {
        stats.elapsedMs += performance.now() - start
      }
    },
  }
}
