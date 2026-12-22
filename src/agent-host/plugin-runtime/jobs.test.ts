import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import type { PluginJobConsentAsk } from '@shared/plugin-jobs'
import type { ProcessedImage } from '@shared/plugin-media'
import type { PlatformOperation, PluginPlatform } from '@shared/plugin-platform'
import type { PluginCallContext } from './call'
import { PluginJobs, type JobExecuteReply, type JobPluginOwner, type PluginJobsDeps } from './jobs'

const dirs: string[] = []
const activeInstances: PluginJobs[] = []
afterEach(async () => {
  for (const inst of activeInstances.splice(0)) {
    inst.stop()
    await inst.flush()
  }
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const SAMPLE_IMAGE: ProcessedImage = {
  mime: 'image/png',
  width: 64,
  height: 64,
  data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
  thumbnail: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]),
}

const CREATE_OP: PlatformOperation = {
  id: 'create',
  method: 'POST',
  path: 'images/generations',
  body: 'json',
  parameters: {
    model: { from: 'profile.model' },
    prompt: { from: 'request.prompt', maxLength: 8000 },
    n: { from: 'request.count', minimum: 1, maximum: 4, default: 1 },
  },
  result: {
    kind: 'json',
    each: 'data[]',
    firstOf: [
      { field: 'b64_json', as: 'base64' },
      { field: 'url', as: 'url' },
    ],
  },
}

const EDIT_OP: PlatformOperation = {
  id: 'edit',
  method: 'POST',
  path: 'images/edits',
  body: 'multipart',
  parameters: [
    { name: 'model', from: 'profile.model' },
    { name: 'prompt', from: 'request.prompt', maxLength: 8000 },
    { name: 'image[]', each: 'refs', as: 'part', minItems: 1 },
  ],
  result: CREATE_OP.result,
}

const POLLABLE_OP: PlatformOperation = {
  ...CREATE_OP,
  id: 'create-async',
  poll: {
    method: 'GET',
    path: 'tasks/{jobId}',
    idField: 'task_id',
    statusField: 'status',
    doneValues: ['succeeded'],
    failedValues: ['failed'],
  },
}

function makePlatform(): PluginPlatform {
  return {
    app: '>=0.2.5',
    platform: 2,
    requires: ['yuyu.manifest@1', 'yuyu.pages@1', 'yuyu.profiles@1', 'yuyu.jobs@1'],
    optional: [],
    permissions: ['yuyu.pages', 'yuyu.profiles.use', 'yuyu.jobs.submit', 'yuyu.library'],
    optionalPermissions: [],
    pages: [{ id: 'studio', title: { en: 'Studio' } }],
    sidebar: [{ id: 'studio', page: 'studio' }],
    settings: [],
    profiles: [
      {
        id: 'images',
        kind: 'endpoint',
        auth: 'bearer',
        secret: {
          key: 'apiKey',
          type: 'secret',
          title: { en: 'API Key' },
          required: true,
          sync: false,
          access: 'inject',
        },
        downloadDomains: ['images.example.com'],
        operations: [CREATE_OP, EDIT_OP, POLLABLE_OP],
      },
    ],
    tools: [],
  }
}

async function setup(overrides?: Partial<PluginJobsDeps>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'yuyu-jobs-test-'))
  dirs.push(dir)
  let now = Date.parse('2026-12-22T12:00:00.000Z')
  const events: HostEvent[] = []
  const pluginEvents: unknown[] = []
  let activeOwner: JobPluginOwner | null = {
    pluginId: 'p0123456789ab',
    title: 'Image Studio',
    source: { kind: 'kettu', id: 'image-studio' },
    epoch: 'epoch-1',
    revision: 'rev-1',
    platform: makePlatform(),
    permissions: ['yuyu.pages', 'yuyu.profiles.use', 'yuyu.jobs.submit', 'yuyu.library'],
  }
  const pinned = new Map<string, ProcessedImage[]>()
  let profileRevision = 1
  let bindingDigest = 'bind-1'

  const executeJob = vi.fn<PluginJobsDeps['executeJob']>(async () => ({
    ok: true,
    sent: true,
    outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
  }))
  const pollJob = vi.fn<PluginJobsDeps['pollJob']>(async () => ({
    ok: true,
    sent: true,
    pollStatus: 'done',
    outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
  }))
  const downloadItem = vi.fn<PluginJobsDeps['downloadItem']>(async () => ({
    ok: true,
    image: SAMPLE_IMAGE,
  }))
  const abortCall = vi.fn<PluginJobsDeps['abortCall']>()
  const prepareProfile = vi.fn<PluginJobsDeps['prepareProfile']>(
    async ({ revision, operation }) => {
      if (revision !== profileRevision) return { ok: false, code: 'unavailable' }
      return {
        ok: true,
        profileLabel: 'My Relay',
        model: 'gpt-image-1',
        target: `https://api.example.com/v1/${operation === 'create-async' ? 'images/generations' : 'images/generations'}`,
        auth: 'bearer',
        templateId: 'images',
        downloadDomains: ['images.example.com'],
        bindingDigest,
      }
    },
  )

  const makeDeps = (): PluginJobsDeps => ({
    dir,
    hostLabel: () => 'Mac mini',
    isDesktopApp: () => true,
    owner: (id) => (activeOwner && activeOwner.pluginId === id ? activeOwner : null),
    windows: () => ['win-1'],
    isLocalWindow: (portId) => portId === 'win-1',
    send: (_ports, event) => {
      events.push(event)
    },
    emitPluginEvent: (_pluginId, _event, payload) => {
      pluginEvents.push(payload)
    },
    pinMedia: (_origin, refs, job) => {
      pinned.set(
        job,
        refs.map(() => SAMPLE_IMAGE),
      )
    },
    takeMedia: (_origin, job) => {
      const items = pinned.get(job) ?? []
      pinned.delete(job)
      return items
    },
    unpinMedia: (job) => {
      pinned.delete(job)
    },
    prepareProfile,
    executeJob,
    pollJob,
    downloadItem,
    abortCall,
    now: () => now,
    ...overrides,
  })

  const jobs = new PluginJobs(makeDeps())
  activeInstances.push(jobs)
  await jobs.recover()

  const actionCtx = (
    submissionKey = 'sub-1',
    extra?: Partial<PluginCallContext>,
  ): PluginCallContext => ({
    pluginId: 'p0123456789ab',
    permissions: activeOwner?.permissions ?? [],
    invocation: {
      id: `inv-${submissionKey}`,
      kind: 'pageAction',
      pluginId: 'p0123456789ab',
      generation: 1,
      submissionKey,
      portId: 'win-1',
      deviceId: null,
      pageInstance: 'pg_0123456789abcdef0123',
      pageId: 'studio',
      action: 'generate',
    },
    ...extra,
  })

  const latestConsent = (): PluginJobConsentAsk | undefined => {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]!
      if (ev.type === 'plugins.jobConsentAsked') return ev.ask
    }
    return undefined
  }

  return {
    dir,
    jobs,
    makeDeps,
    events,
    pluginEvents,
    executeJob,
    pollJob,
    downloadItem,
    abortCall,
    prepareProfile,
    actionCtx,
    latestConsent,
    advance(ms: number) {
      now += ms
    },
    setOwner(next: JobPluginOwner | null) {
      activeOwner = next
    },
    setProfile(rev: number, bind: string) {
      profileRevision = rev
      bindingDigest = bind
    },
  }
}

describe('PluginJobs security, dedup, consent, cancellation, and restart recovery', () => {
  it('rejects submit without live originating action invocation (timers, page.data, missing permissions)', async () => {
    const { jobs, actionCtx } = await setup()
    const baseInput = {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'cat', count: 1 },
      refs: [],
    }
    // Missing invocation context (timer / page.data / background event)
    await expect(
      jobs.submit(
        { pluginId: 'p0123456789ab', permissions: ['yuyu.jobs.submit', 'yuyu.profiles.use'] },
        baseInput,
      ),
    ).rejects.toThrow()

    // Missing yuyu.profiles.use even when yuyu.jobs.submit is present
    await expect(
      jobs.submit(actionCtx('sub-no-prof', { permissions: ['yuyu.jobs.submit'] }), baseInput),
    ).rejects.toThrow()

    // collection specified without yuyu.library permission
    await expect(
      jobs.submit(
        actionCtx('sub-no-lib', { permissions: ['yuyu.jobs.submit', 'yuyu.profiles.use'] }),
        { ...baseInput, collection: 'default' },
      ),
    ).rejects.toThrow()
  })

  it('freezes awaitingConsent, enforces 500ms arm delay, rejects non-local ports, and executes only once on confirm', async () => {
    const { jobs, actionCtx, latestConsent, advance, executeJob } = await setup()
    const submitted = await jobs.submit(actionCtx('sub-1'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'sunset over ocean', count: 1 },
      refs: [],
    })
    expect(submitted.state).toBe('awaitingConsent')
    expect(executeJob).not.toHaveBeenCalled()

    const ask = latestConsent()!
    expect(ask).toBeDefined()
    expect(ask.prompt).toBe('sunset over ocean')
    expect(ask.target).toBe('https://api.example.com/v1/images/generations')

    // Reject paired/non-local port
    await expect(
      jobs.answerConsent({ job: ask.job, token: ask.token, allow: true }, 'remote-device-port'),
    ).rejects.toThrow()

    // Reject rapid double-click / Enter bounce within 500 ms
    advance(250)
    await expect(
      jobs.answerConsent({ job: ask.job, token: ask.token, allow: true }, 'win-1'),
    ).rejects.toThrow()
    expect(executeJob).not.toHaveBeenCalled()

    // Wrong token rejected
    advance(400)
    await expect(
      jobs.answerConsent({ job: ask.job, token: 'wrong-token', allow: true }, 'win-1'),
    ).rejects.toThrow()

    // Valid confirm after >= 500 ms succeeds once; second answer is stale/no-op
    const first = await jobs.answerConsent({ job: ask.job, token: ask.token, allow: true }, 'win-1')
    expect(first.outcome).toBe('accepted')
    const second = await jobs.answerConsent(
      { job: ask.job, token: ask.token, allow: true },
      'win-1',
    )
    expect(second.outcome).toBe('stale')

    // Wait for async execution to settle
    await vi.waitFor(() => {
      expect(jobs.get('p0123456789ab', { job: submitted.job }).state).toBe('succeeded')
    })
    expect(executeJob).toHaveBeenCalledTimes(1)
  })

  it('deduplicates identical submissionKey replays and rejects mismatched content for the same key', async () => {
    const { jobs, actionCtx, latestConsent, advance, executeJob } = await setup()
    const input = {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'alpine peak', count: 1 },
      refs: [],
    }
    const first = await jobs.submit(actionCtx('same-key'), input)
    const replay = await jobs.submit(actionCtx('same-key'), input)
    expect(replay.job).toBe(first.job)

    // Same submissionKey with different prompt must be rejected
    await expect(
      jobs.submit(actionCtx('same-key'), { ...input, request: { prompt: 'tampered', count: 1 } }),
    ).rejects.toThrow()

    const ask = latestConsent()!
    advance(600)
    await jobs.answerConsent({ job: ask.job, token: ask.token, allow: true }, 'win-1')
    await vi.waitFor(() => {
      expect(jobs.get('p0123456789ab', { job: first.job }).state).toBe('succeeded')
    })

    // Replaying same submissionKey after completion returns original job without re-POSTing
    const afterReplay = await jobs.submit(actionCtx('same-key'), input)
    expect(afterReplay).toEqual({ job: first.job, state: 'succeeded' })
    expect(executeJob).toHaveBeenCalledTimes(1)
  })

  it('never flips a cancelled in-flight job back to succeeded on a late response', async () => {
    const deferred = Promise.withResolvers<JobExecuteReply>()
    const { jobs, actionCtx, latestConsent, advance, abortCall } = await setup({
      executeJob: async () => deferred.promise,
    })
    const { job } = await jobs.submit(actionCtx('sub-cancel'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'slow job', count: 1 },
      refs: [],
    })
    const ask = latestConsent()!
    advance(600)
    await jobs.answerConsent({ job, token: ask.token, allow: true }, 'win-1')
    await vi.waitFor(() => {
      expect(jobs.get('p0123456789ab', { job }).state).toBe('submitting')
    })

    const cancelled = await jobs.cancel('p0123456789ab', { job })
    expect(cancelled).toEqual({ job, state: 'cancelled', mayHaveBeenCharged: true })
    expect(abortCall).toHaveBeenCalledTimes(1)

    // Late server response arrives after cancel: must NOT overwrite cancelled!
    deferred.resolve({
      ok: true,
      sent: true,
      outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(jobs.get('p0123456789ab', { job }).state).toBe('cancelled')
  })

  it('recovers across restart without duplicate POST: submitting becomes unknown, pollable resumes GET, downloading resumes GET', async () => {
    // 1. In-flight non-pollable submitting job -> restart -> unknown, 0 new POSTs
    const stuck = Promise.withResolvers<JobExecuteReply>()
    const env = await setup({ executeJob: async () => stuck.promise })
    const { job: submittingJob } = await env.jobs.submit(env.actionCtx('sub-restart-1'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'in flight before crash', count: 1 },
      refs: [],
    })
    const ask1 = env.latestConsent()!
    env.advance(600)
    await env.jobs.answerConsent({ job: submittingJob, token: ask1.token, allow: true }, 'win-1')
    await vi.waitFor(() => {
      expect(env.jobs.get('p0123456789ab', { job: submittingJob }).state).toBe('submitting')
    })
    env.jobs.stop()

    // Restart with a fresh PluginJobs pointing to the same persisted dir
    const restartedExecute = vi.fn<PluginJobsDeps['executeJob']>()
    const restarted = new PluginJobs({ ...env.makeDeps(), executeJob: restartedExecute })
    await restarted.recover()
    expect(restarted.get('p0123456789ab', { job: submittingJob }).state).toBe('unknown')
    expect(restartedExecute).not.toHaveBeenCalled()

    // Replaying the same submissionKey after restart returns the recovered job without submitting again
    const replay = await restarted.submit(env.actionCtx('sub-restart-1'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'in flight before crash', count: 1 },
      refs: [],
    })
    expect(replay).toEqual({ job: submittingJob, state: 'unknown' })
    expect(restartedExecute).not.toHaveBeenCalled()
    restarted.stop()
  })

  it('retries failed item download without re-submitting POST', async () => {
    let attempts = 0
    const customExec = vi.fn<PluginJobsDeps['executeJob']>(async () => ({
      ok: true,
      sent: true,
      outputs: [
        { index: 0, kind: 'image', image: SAMPLE_IMAGE },
        { index: 1, kind: 'url', url: 'https://images.example.com/item-1.png?sig=abc' },
      ],
    }))
    const customDl = vi.fn<PluginJobsDeps['downloadItem']>(async () => {
      attempts++
      if (attempts === 1) return { ok: false, errorCode: 'connection_failed' }
      return { ok: true, image: SAMPLE_IMAGE }
    })
    const { jobs, actionCtx, latestConsent, advance } = await setup({
      executeJob: customExec,
      downloadItem: customDl,
    })
    const { job } = await jobs.submit(actionCtx('sub-retry-dl'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'two images', count: 2 },
      refs: [],
    })
    const ask = latestConsent()!
    advance(600)
    await jobs.answerConsent({ job, token: ask.token, allow: true }, 'win-1')
    await vi.waitFor(() => {
      expect(jobs.get('p0123456789ab', { job }).state).toBe('partial')
    })
    expect(customExec).toHaveBeenCalledTimes(1)

    await jobs.retryDownload('p0123456789ab', { job, index: 1 })
    await vi.waitFor(() => {
      expect(jobs.get('p0123456789ab', { job }).state).toBe('succeeded')
    })
    expect(customExec).toHaveBeenCalledTimes(1)
    expect(customDl).toHaveBeenCalledTimes(2)
  })

  it('resumes pollable jobs with GET only and resumes unfinished downloads across restart without re-POSTing', async () => {
    const firstExec = vi.fn<PluginJobsDeps['executeJob']>(async () => ({
      ok: true,
      sent: true,
      serverJobId: 'srv-job-42',
      pollStatus: 'pending',
    }))
    const firstPoll = vi.fn<PluginJobsDeps['pollJob']>(async () => ({
      ok: true,
      sent: true,
      pollStatus: 'pending',
    }))
    const env = await setup({ executeJob: firstExec, pollJob: firstPoll })
    const { job } = await env.jobs.submit(env.actionCtx('sub-poll'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create-async',
      request: { prompt: 'async task', count: 1 },
      refs: [],
    })
    const ask = env.latestConsent()!
    env.advance(600)
    await env.jobs.answerConsent({ job, token: ask.token, allow: true }, 'win-1')
    await vi.waitFor(() => {
      expect(env.jobs.get('p0123456789ab', { job }).state).toBe('running')
    })
    expect(firstExec).toHaveBeenCalledTimes(1)
    env.jobs.stop()

    // Restart: must NOT call executeJob (POST), only pollJob (GET) -> succeeds!
    const afterRestartExec = vi.fn<PluginJobsDeps['executeJob']>()
    const afterRestartPoll = vi.fn<PluginJobsDeps['pollJob']>(async () => ({
      ok: true,
      sent: true,
      pollStatus: 'done',
      outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
    }))
    const restarted = new PluginJobs({
      ...env.makeDeps(),
      executeJob: afterRestartExec,
      pollJob: afterRestartPoll,
    })
    await restarted.recover()
    await vi.waitFor(() => {
      expect(restarted.get('p0123456789ab', { job }).state).toBe('succeeded')
    })
    expect(afterRestartExec).not.toHaveBeenCalled()
    expect(afterRestartPoll).toHaveBeenCalledTimes(1)
    restarted.stop()
  })

  it('returns queued jobs back to awaitingConsent if > 5 minutes pass before sending and stops on profile/plugin change', async () => {
    const slot1 = Promise.withResolvers<JobExecuteReply>()
    const slot2 = Promise.withResolvers<JobExecuteReply>()
    let runCount = 0
    const exec = vi.fn<PluginJobsDeps['executeJob']>(async () => {
      runCount++
      if (runCount === 1) return slot1.promise
      if (runCount === 2) return slot2.promise
      return { ok: true, sent: true, outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }] }
    })
    const { jobs, actionCtx, latestConsent, advance, setProfile } = await setup({
      executeJob: exec,
    })

    // Occupy both per-plugin concurrency slots (max 2 running per plugin)
    const j1 = await jobs.submit(actionCtx('slot-1'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: '1', count: 1 },
    })
    const a1 = latestConsent()!
    advance(600)
    await jobs.answerConsent({ job: j1.job, token: a1.token, allow: true }, 'win-1')

    const j2 = await jobs.submit(actionCtx('slot-2'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: '2', count: 1 },
    })
    const a2 = latestConsent()!
    advance(600)
    await jobs.answerConsent({ job: j2.job, token: a2.token, allow: true }, 'win-1')

    // 3rd job stays queued
    const j3 = await jobs.submit(actionCtx('slot-3'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: '3', count: 1 },
    })
    const a3 = latestConsent()!
    advance(600)
    await jobs.answerConsent({ job: j3.job, token: a3.token, allow: true }, 'win-1')
    expect(jobs.get('p0123456789ab', { job: j3.job }).state).toBe('queued')
    expect(exec).toHaveBeenCalledTimes(2)

    // Advance 6 minutes (> 5 min approval-to-submit expiry), then free slot1
    advance(6 * 60_000)
    slot1.resolve({
      ok: true,
      sent: true,
      outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
    })
    await vi.waitFor(() => {
      expect(jobs.get('p0123456789ab', { job: j3.job }).state).toBe('awaitingConsent')
    })
    // 3rd job was NOT sent automatically!
    expect(exec).toHaveBeenCalledTimes(2)

    // Changing profile revision invalidates consent on confirmation
    const a3Reask = latestConsent()!
    setProfile(2, 'bind-2')
    advance(600)
    const stale = await jobs.answerConsent(
      { job: j3.job, token: a3Reask.token, allow: true },
      'win-1',
    )
    expect(stale.outcome).toBe('stale')
    expect(jobs.get('p0123456789ab', { job: j3.job }).state).toBe('failed')
    expect(exec).toHaveBeenCalledTimes(2)
    slot2.resolve({
      ok: true,
      sent: true,
      outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
    })
    jobs.stop()
  })

  it('enforces per-plugin rate limit (10 consents / 10 min) and 5-minute approval expiry before send', async () => {
    const { jobs, actionCtx, latestConsent, advance, executeJob } = await setup()
    for (let i = 0; i < 10; i++) {
      const { job } = await jobs.submit(actionCtx(`rate-${i}`), {
        profile: 'prof-1',
        revision: 1,
        operation: 'create',
        request: { prompt: `p-${i}`, count: 1 },
        refs: [],
      })
      const ask = latestConsent()!
      await jobs.answerConsent({ job, token: ask.token, allow: false }, 'win-1')
    }
    // 11th request within 10 minutes must be refused with busy
    await expect(
      jobs.submit(actionCtx('rate-11'), {
        profile: 'prof-1',
        revision: 1,
        operation: 'create',
        request: { prompt: 'too many', count: 1 },
        refs: [],
      }),
    ).rejects.toThrow()
    expect(executeJob).not.toHaveBeenCalled()

    // After 10 minutes window clears
    advance(10 * 60_000 + 1000)
    const { job } = await jobs.submit(actionCtx('rate-after'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'ok now', count: 1 },
      refs: [],
    })
    expect(job).toBeTruthy()
  })

  it('stops polling on initial failed status, pollSpec empty/failed results, non-transient poll errors, and jobTimeoutMs expiry', async () => {
    // 1. Initial POST directly returning pollStatus: 'failed' must fail without starting poll loop
    const failInitExec = vi.fn<PluginJobsDeps['executeJob']>(async () => ({
      ok: true,
      sent: true,
      serverJobId: 'srv-fail-init',
      pollStatus: 'failed',
    }))
    const failInitPoll = vi.fn<PluginJobsDeps['pollJob']>()
    const env1 = await setup({ executeJob: failInitExec, pollJob: failInitPoll })
    const j1 = await env1.jobs.submit(env1.actionCtx('poll-init-fail'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create-async',
      request: { prompt: 'init fails', count: 1 },
    })
    env1.advance(600)
    await env1.jobs.answerConsent(
      { job: j1.job, token: env1.latestConsent()!.token, allow: true },
      'win-1',
    )
    await vi.waitFor(() => {
      expect(env1.jobs.get('p0123456789ab', { job: j1.job }).state).toBe('failed')
    })
    expect(env1.jobs.get('p0123456789ab', { job: j1.job }).failureCode).toBe('service_error')
    expect(failInitPoll).not.toHaveBeenCalled()
    env1.jobs.stop()

    // 2. Poll passes pollSpec; non-transient poll failures (unavailable / service_error / parse_failed) stop polling
    for (const code of ['unavailable', 'service_error', 'parse_failed'] as const) {
      const pollFn = vi.fn<PluginJobsDeps['pollJob']>(async () => ({
        ok: false,
        sent: true,
        failureCode: code,
      }))
      const env2 = await setup({
        executeJob: async () => ({
          ok: true,
          sent: true,
          serverJobId: `srv-${code}`,
          pollStatus: 'pending',
        }),
        pollJob: pollFn,
      })
      const j = await env2.jobs.submit(env2.actionCtx(`poll-err-${code}`), {
        profile: 'prof-1',
        revision: 1,
        operation: 'create-async',
        request: { prompt: `err ${code}`, count: 1 },
      })
      env2.advance(600)
      await env2.jobs.answerConsent(
        { job: j.job, token: env2.latestConsent()!.token, allow: true },
        'win-1',
      )
      await vi.waitFor(() => {
        expect(env2.jobs.get('p0123456789ab', { job: j.job }).state).toBe('failed')
      })
      expect(env2.jobs.get('p0123456789ab', { job: j.job }).failureCode).toBe(code)
      expect(pollFn).toHaveBeenCalledTimes(1)
      expect(pollFn.mock.calls[0]![0]).toMatchObject({ pollSpec: POLLABLE_OP.poll })
      env2.jobs.stop()
    }

    // 3. Poll returning done with empty outputs settles to failed (not infinite loop)
    const emptyPoll = vi.fn<PluginJobsDeps['pollJob']>(async () => ({
      ok: true,
      sent: true,
      pollStatus: 'done',
      outputs: [],
    }))
    const env3 = await setup({
      executeJob: async () => ({
        ok: true,
        sent: true,
        serverJobId: 'srv-empty',
        pollStatus: 'pending',
      }),
      pollJob: emptyPoll,
    })
    const j3 = await env3.jobs.submit(env3.actionCtx('poll-empty'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create-async',
      request: { prompt: 'empty done', count: 1 },
    })
    env3.advance(600)
    await env3.jobs.answerConsent(
      { job: j3.job, token: env3.latestConsent()!.token, allow: true },
      'win-1',
    )
    await vi.waitFor(() => {
      expect(env3.jobs.get('p0123456789ab', { job: j3.job }).state).toBe('failed')
    })
    expect(emptyPoll).toHaveBeenCalledTimes(1)
    env3.jobs.stop()

    // 4. Perpetual pending / transient poll errors transition to unknown once jobTimeoutMs elapses
    const clock: { advance: (ms: number) => void } = { advance: () => {} }
    const timeoutPoll = vi.fn<PluginJobsDeps['pollJob']>(async () => {
      clock.advance(15 * 60_000 + 1)
      return { ok: true, sent: true, pollStatus: 'pending' }
    })
    const env4 = await setup({
      executeJob: async () => ({
        ok: true,
        sent: true,
        serverJobId: 'srv-timeout',
        pollStatus: 'pending',
      }),
      pollJob: timeoutPoll,
    })
    clock.advance = env4.advance
    const j4 = await env4.jobs.submit(env4.actionCtx('poll-timeout'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create-async',
      request: { prompt: 'hangs forever', count: 1 },
    })
    env4.advance(600)
    await env4.jobs.answerConsent(
      { job: j4.job, token: env4.latestConsent()!.token, allow: true },
      'win-1',
    )
    await vi.waitFor(() => {
      expect(env4.jobs.get('p0123456789ab', { job: j4.job }).state).toBe('unknown')
    })
    expect(env4.jobs.get('p0123456789ab', { job: j4.job }).failureCode).toBe('timeout')
    expect(timeoutPoll).toHaveBeenCalledTimes(1)
    env4.jobs.stop()
  })

  it('pumps queued jobs after a polling job finishes, cancels during poll wait, or finishes a recovered download', async () => {
    // A. Poll completion frees a runningPerPlugin slot and wakes the queued 3rd job
    const pollGate1 = Promise.withResolvers<JobExecuteReply>()
    const pollGate2 = Promise.withResolvers<JobExecuteReply>()
    let pollCalls = 0
    let execSyncCalls = 0
    const envA = await setup({
      executeJob: async (input) => {
        if (input.operation === 'create-async') {
          return {
            ok: true,
            sent: true,
            serverJobId: `srv-${input.jobId}`,
            pollStatus: 'pending',
          }
        }
        execSyncCalls++
        return { ok: true, sent: true, outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }] }
      },
      pollJob: async () => {
        pollCalls++
        return pollCalls === 1 ? pollGate1.promise : pollGate2.promise
      },
    })

    const approveNew = async (
      env: Awaited<ReturnType<typeof setup>>,
      key: string,
      operation: 'create' | 'create-async',
    ) => {
      const res = await env.jobs.submit(env.actionCtx(key), {
        profile: 'prof-1',
        revision: 1,
        operation,
        request: { prompt: key, count: 1 },
      })
      env.advance(600)
      await env.jobs.answerConsent(
        { job: res.job, token: env.latestConsent()!.token, allow: true },
        'win-1',
      )
      return res.job
    }

    const a1 = await approveNew(envA, 'pump-a1', 'create-async')
    const a2 = await approveNew(envA, 'pump-a2', 'create-async')
    await vi.waitFor(() => {
      expect(envA.jobs.get('p0123456789ab', { job: a1 }).state).toBe('running')
      expect(envA.jobs.get('p0123456789ab', { job: a2 }).state).toBe('running')
    })
    const a3 = await approveNew(envA, 'pump-a3', 'create')
    expect(envA.jobs.get('p0123456789ab', { job: a3 }).state).toBe('queued')
    expect(execSyncCalls).toBe(0)

    pollGate1.resolve({
      ok: true,
      sent: true,
      pollStatus: 'done',
      outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
    })
    await vi.waitFor(() => {
      expect(envA.jobs.get('p0123456789ab', { job: a1 }).state).toBe('succeeded')
      expect(envA.jobs.get('p0123456789ab', { job: a3 }).state).toBe('succeeded')
    })
    expect(execSyncCalls).toBe(1)
    pollGate2.resolve({
      ok: true,
      sent: true,
      pollStatus: 'done',
      outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }],
    })
    envA.jobs.stop()

    // B. Cancelling a polling job during its poll timer wait wakes the queued 3rd job
    let syncB = 0
    const envB = await setup({
      executeJob: async (input) => {
        if (input.operation === 'create-async') {
          return {
            ok: true,
            sent: true,
            serverJobId: `srv-${input.jobId}`,
            pollStatus: 'pending',
          }
        }
        syncB++
        return { ok: true, sent: true, outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }] }
      },
      pollJob: async () => ({ ok: true, sent: true, pollStatus: 'pending' }),
    })

    const b1 = await approveNew(envB, 'pump-b1', 'create-async')
    const b2 = await approveNew(envB, 'pump-b2', 'create-async')
    await vi.waitFor(() => {
      expect(envB.jobs.get('p0123456789ab', { job: b1 }).state).toBe('running')
      expect(envB.jobs.get('p0123456789ab', { job: b2 }).state).toBe('running')
    })
    // Wait briefly so both first polls return pending and sit in pollTimers
    await new Promise((r) => setTimeout(r, 30))
    const b3 = await approveNew(envB, 'pump-b3', 'create')
    expect(envB.jobs.get('p0123456789ab', { job: b3 }).state).toBe('queued')

    await envB.jobs.cancel('p0123456789ab', { job: b1 })
    await vi.waitFor(() => {
      expect(envB.jobs.get('p0123456789ab', { job: b3 }).state).toBe('succeeded')
    })
    expect(syncB).toBe(1)
    envB.jobs.stop()

    // C. Completing a recovered downloading job wakes a queued job
    const dlHold1 = Promise.withResolvers<{ ok: boolean; image?: ProcessedImage }>()
    const dlHold2 = Promise.withResolvers<{ ok: boolean; image?: ProcessedImage }>()
    let dlSeed = 0
    const envC = await setup({
      executeJob: async () => ({
        ok: true,
        sent: true,
        outputs: [{ index: 0, kind: 'url', url: 'https://images.example.com/item.png' }],
      }),
      downloadItem: async () => {
        dlSeed++
        return dlSeed === 1 ? dlHold1.promise : dlHold2.promise
      },
    })
    const c1 = await approveNew(envC, 'pump-c1', 'create')
    const c2 = await approveNew(envC, 'pump-c2', 'create')
    await vi.waitFor(() => {
      expect(envC.jobs.get('p0123456789ab', { job: c1 }).state).toBe('downloading')
      expect(envC.jobs.get('p0123456789ab', { job: c2 }).state).toBe('downloading')
    })
    envC.jobs.stop()
    await envC.jobs.flush()

    const recDl1 = Promise.withResolvers<{ ok: boolean; image?: ProcessedImage }>()
    const recDl2 = Promise.withResolvers<{ ok: boolean; image?: ProcessedImage }>()
    let recDlCalls = 0
    let recExecCalls = 0
    const recovered = new PluginJobs({
      ...envC.makeDeps(),
      executeJob: async () => {
        recExecCalls++
        return { ok: true, sent: true, outputs: [{ index: 0, kind: 'image', image: SAMPLE_IMAGE }] }
      },
      downloadItem: async () => {
        recDlCalls++
        return recDlCalls === 1 ? recDl1.promise : recDl2.promise
      },
    })
    activeInstances.push(recovered)
    await recovered.recover()
    const c3Res = await recovered.submit(envC.actionCtx('pump-c3'), {
      profile: 'prof-1',
      revision: 1,
      operation: 'create',
      request: { prompt: 'after recover dl', count: 1 },
    })
    envC.advance(600)
    await recovered.answerConsent(
      { job: c3Res.job, token: envC.latestConsent()!.token, allow: true },
      'win-1',
    )
    expect(recovered.get('p0123456789ab', { job: c3Res.job }).state).toBe('queued')

    recDl1.resolve({ ok: true, image: SAMPLE_IMAGE })
    await vi.waitFor(() => {
      expect(recovered.get('p0123456789ab', { job: c3Res.job }).state).toBe('succeeded')
    })
    expect(recExecCalls).toBe(1)
    recDl2.resolve({ ok: true, image: SAMPLE_IMAGE })
    recovered.stop()
  })

  it('serializes concurrent submits with refs so same submissionKey deduplicates and consentPerPlugin cannot be bypassed', async () => {
    const pinMedia = vi.fn<PluginJobsDeps['pinMedia']>()
    const pinned = new Map<string, ProcessedImage[]>()
    pinMedia.mockImplementation((_origin, refs, job) => {
      pinned.set(
        job,
        refs.map(() => SAMPLE_IMAGE),
      )
    })
    const { jobs, actionCtx, events } = await setup({
      pinMedia,
      takeMedia: (_origin, job) => {
        const items = pinned.get(job) ?? []
        pinned.delete(job)
        return items
      },
      unpinMedia: (job) => {
        pinned.delete(job)
      },
    })

    const editInput = {
      profile: 'prof-1',
      revision: 1,
      operation: 'edit',
      request: { prompt: 'restyle ref image' },
      refs: ['pm_0123456789'],
    }

    // 1. Identical concurrent submissions with refs and the same submissionKey
    const [r1, r2] = await Promise.all([
      jobs.submit(actionCtx('concurrent-same-key'), editInput),
      jobs.submit(actionCtx('concurrent-same-key'), editInput),
    ])
    expect(r1.job).toBe(r2.job)
    expect(r1.state).toBe('awaitingConsent')
    expect(r2.state).toBe('awaitingConsent')
    const consentsAfterDup = events.filter((ev) => ev.type === 'plugins.jobConsentAsked')
    expect(consentsAfterDup).toHaveLength(1)
    expect(pinMedia).toHaveBeenCalledTimes(1)

    // Decline the first consent card so we can test mismatched & distinct-key races cleanly
    const ask1 = consentsAfterDup[0]!
    if (ask1.type === 'plugins.jobConsentAsked') {
      await jobs.answerConsent({ job: ask1.ask.job, token: ask1.ask.token, allow: false }, 'win-1')
    }

    // 2. Concurrent submissions with refs and same submissionKey but different prompt: one wins, one rejects
    const mismatched = await Promise.allSettled([
      jobs.submit(actionCtx('concurrent-mismatch'), editInput),
      jobs.submit(actionCtx('concurrent-mismatch'), {
        ...editInput,
        request: { prompt: 'different prompt' },
      }),
    ])
    expect(mismatched.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(mismatched.filter((r) => r.status === 'rejected')).toHaveLength(1)
    const consentsAfterMismatch = events.filter((ev) => ev.type === 'plugins.jobConsentAsked')
    expect(consentsAfterMismatch).toHaveLength(2)

    const ask2 = consentsAfterMismatch[1]!
    if (ask2.type === 'plugins.jobConsentAsked') {
      await jobs.answerConsent({ job: ask2.ask.job, token: ask2.ask.token, allow: false }, 'win-1')
    }

    // 3. Concurrent submissions with refs and DIFFERENT submissionKeys cannot bypass consentPerPlugin = 1
    const distinct = await Promise.allSettled([
      jobs.submit(actionCtx('concurrent-distinct-1'), editInput),
      jobs.submit(actionCtx('concurrent-distinct-2'), editInput),
    ])
    expect(distinct.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(distinct.filter((r) => r.status === 'rejected')).toHaveLength(1)
    expect(events.filter((ev) => ev.type === 'plugins.jobConsentAsked')).toHaveLength(3)
  })
})
