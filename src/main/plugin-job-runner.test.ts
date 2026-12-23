import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlatformProfile, PlatformSecret } from '@shared/plugin-platform'
import type { ProfileOwner } from '@shared/plugin-profiles'
import type { ProxySettings } from '@shared/settings'
import { PluginProfiles } from './plugin-profiles'
import type { IdentityCipher } from './remote-identity'
import { SensitiveDumpGuard } from './sensitive-dumps'
import { workerEnv } from './worker-env'

class FakeChild extends EventEmitter {
  messages: unknown[] = []
  killed = false
  postMessage(msg: unknown) {
    this.messages.push(msg)
  }
  kill() {
    this.killed = true
  }
}

const fakeChildren: FakeChild[] = []
const parseJobResponseInWorkerMock = vi.fn()

vi.mock('electron', () => ({
  // As in the app, where the windows' session is given a dead proxy (`WINDOW_PROXY`).
  session: { defaultSession: { resolveProxy: async () => 'PROXY 127.0.0.1:9' } },
  utilityProcess: {
    fork: vi.fn(() => {
      const child = new FakeChild()
      fakeChildren.push(child)
      return child
    }),
  },
}))

vi.mock('./plugin-job-request-worker?modulePath', () => ({
  default: '/fake/request-worker.js',
}))

vi.mock('./plugin-job-parser-worker?modulePath', () => ({
  default: '/fake/parser-worker.js',
}))

vi.mock('./plugin-job-parser', () => ({
  parseJobResponseInWorker: (...args: unknown[]) => parseJobResponseInWorkerMock(...args),
  verifyExtractedImageFile: vi.fn(),
}))

vi.mock('./plugin-media', () => ({
  parsePluginImage: vi.fn(),
  cancelPluginImage: vi.fn(),
}))

const { utilityProcess } = await import('electron')
const { PluginJobRunner } = await import('./plugin-job-runner')
const { verifyExtractedImageFile } = await import('./plugin-job-parser')
const { parsePluginImage } = await import('./plugin-media')

const tempDirs: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  fakeChildren.length = 0
  parseJobResponseInWorkerMock.mockReset()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

const pluginId = 'paaaaaaaaaaaa'
const secretSpec: PlatformSecret = {
  type: 'secret',
  key: 'token',
  title: { en: 'Key' },
  access: 'inject',
  sync: false,
  required: true,
}
const template: PlatformProfile = {
  id: 'images',
  kind: 'endpoint',
  auth: 'bearer',
  secret: secretSpec,
  downloadDomains: ['images.example.com'],
  operations: [
    {
      id: 'draw',
      method: 'POST',
      path: 'v1/images/generations',
      body: 'json',
      parameters: { prompt: { from: 'request.prompt' } },
      result: {
        kind: 'json',
        each: 'data[]',
        firstOf: [{ field: 'url', as: 'url' }],
      },
      poll: {
        method: 'GET',
        path: 'tasks/{jobId}',
        idField: 'task_id',
        statusField: 'status',
        doneValues: ['succeeded'],
        failedValues: ['failed'],
      },
    },
  ],
}
const owner: ProfileOwner = {
  pluginId,
  source: { kind: 'kettu', id: 'sample' },
  epoch: 'first',
  bindings: { templates: { images: 'images-1' }, settings: { token: 'token-1' } },
  revision: 'a',
  title: 'Sample',
  templates: [template],
  settings: [secretSpec],
}
const target = 'https://images.example.com/root/v1/images/generations'

async function setupRunner(
  proxy: ProxySettings = { mode: 'environment' },
  resolveSystemProxy: (url: string) => Promise<string> = async () => 'DIRECT',
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'yuyu-job-runner-'))
  tempDirs.push(dir)
  const fake = new Map<string, string>()
  const cipher: IdentityCipher = {
    available: async () => true,
    plainText: () => false,
    async encrypt(text) {
      const handle = String(fake.size + 1)
      fake.set(handle, text)
      return Buffer.from(handle)
    },
    async decrypt(bytes) {
      const result = fake.get(bytes.toString())
      if (!result) throw new Error('missing')
      return { result, shouldReEncrypt: false }
    },
  }
  const sensitiveDumps = new SensitiveDumpGuard(path.join(dir, 'sensitive-dumps.json'))
  const profiles = new PluginProfiles({
    dir: path.join(dir, 'profiles'),
    host: async () => 'host-1',
    cipher,
    sync: { values: () => ({}), write: async () => {} },
    prompt: () => true,
    sensitiveDumps,
  })
  profiles.activate([owner])
  const initial = await profiles.read(pluginId)
  const saved = await profiles.save(pluginId, initial.version, {
    action: 'add',
    template: 'images',
    address: 'https://images.example.com/root/',
    label: 'Studio',
    model: 'm1',
    enabled: true,
    value: 'sk-test-secret',
  })
  const row = saved.rows[0]!
  const runner = new PluginJobRunner({
    profiles,
    sensitiveDumps,
    proxy: () => proxy,
    resolveSystemProxy,
  })
  return { dir, profiles, runner, row, sensitiveDumps }
}

function drawing(
  row: { id: string; revision: number },
  dir: string,
): Parameters<InstanceType<typeof PluginJobRunner>['execute']>[0] {
  const operation = template.operations[0]!
  return {
    type: 'host:plugin-job-execute',
    callId: 'call-1',
    jobId: 'job_test1234',
    pluginId,
    profileId: row.id,
    revision: row.revision,
    operation: 'draw',
    target,
    bodySpec: {
      body: 'json',
      parameters: operation.parameters,
      model: 'm1',
      request: { prompt: 'hello' },
    },
    inputFiles: [],
    resultSpec: operation.result,
    pollSpec: operation.poll,
    downloadDomains: ['images.example.com'],
    outputDir: path.join(dir, 'out'),
    timeoutMs: 30_000,
  }
}

describe('PluginJobRunner', () => {
  it('preserves paid execute results across a mid-flight package update and keeps sent=true on post-send failure', async () => {
    const { dir, profiles, runner, row } = await setupRunner()
    parseJobResponseInWorkerMock.mockResolvedValueOnce({
      ok: true,
      items: [{ index: 0, kind: 'url', url: 'https://images.example.com/out.png' }],
    })

    const execPromise = runner.execute({
      type: 'host:plugin-job-execute',
      callId: 'call-1',
      jobId: 'job_test1234',
      pluginId,
      profileId: row.id,
      revision: row.revision,
      operation: 'draw',
      target,
      bodySpec: {
        body: 'json',
        parameters: { prompt: { from: 'request.prompt' } },
        model: 'm1',
        request: { prompt: 'hello' },
      },
      inputFiles: [],
      resultSpec: template.operations[0]!.result,
      pollSpec: template.operations[0]!.poll,
      downloadDomains: ['images.example.com'],
      outputDir: path.join(dir, 'out-1'),
      timeoutMs: 30_000,
    })

    await vi.waitFor(() => {
      expect(fakeChildren).toHaveLength(1)
    })
    const child = fakeChildren[0]!
    // Package update arrives while remote paid request is already in flight
    profiles.activate([{ ...owner, title: 'Sample v2' }])
    child.emit('message', { type: 'sent' })
    child.emit('message', {
      type: 'send-result',
      result: { ok: true, status: 200, bytes: 32, contentEncoding: '', sent: true },
    })

    const res = await execPromise
    expect(res).toEqual({
      ok: true,
      sent: true,
      outputs: [{ index: 0, kind: 'url', url: 'https://images.example.com/out.png' }],
    })

    // If parser throws unexpectedly AFTER send succeeded, sent must stay true (never misreport sent: false)
    parseJobResponseInWorkerMock.mockRejectedValueOnce(new Error('worker boom'))
    const execPromise2 = runner.execute({
      type: 'host:plugin-job-execute',
      callId: 'call-2',
      jobId: 'job_test5678',
      pluginId,
      profileId: row.id,
      revision: row.revision,
      operation: 'draw',
      target,
      bodySpec: {
        body: 'json',
        parameters: { prompt: { from: 'request.prompt' } },
        model: 'm1',
        request: { prompt: 'hello 2' },
      },
      inputFiles: [],
      resultSpec: template.operations[0]!.result,
      pollSpec: template.operations[0]!.poll,
      downloadDomains: ['images.example.com'],
      outputDir: path.join(dir, 'out-2'),
      timeoutMs: 30_000,
    })

    await vi.waitFor(() => {
      expect(fakeChildren).toHaveLength(2)
    })
    const child2 = fakeChildren[1]!
    child2.emit('message', { type: 'sent' })
    child2.emit('message', {
      type: 'send-result',
      result: { ok: true, status: 200, bytes: 32, contentEncoding: '', sent: true },
    })

    const res2 = await execPromise2
    expect(res2).toEqual({ ok: false, sent: true, failureCode: 'unavailable' })
  })

  it('forwards pollSpec in poll() so failed and empty-done poll statuses resolve cleanly', async () => {
    const { dir, runner, row } = await setupRunner()
    const pollSpec = template.operations[0]!.poll!

    parseJobResponseInWorkerMock.mockResolvedValueOnce({
      ok: true,
      pollId: 'srv-fail-1',
      pollStatus: 'failed',
      items: [],
    })
    const failPoll = runner.poll({
      type: 'host:plugin-job-poll',
      callId: 'poll-1',
      jobId: 'job_poll_fail',
      pluginId,
      profileId: row.id,
      revision: row.revision,
      operation: 'draw',
      target,
      pollPath: pollSpec.path,
      pollSpec,
      serverJobId: 'srv-fail-1',
      resultSpec: template.operations[0]!.result,
      downloadDomains: ['images.example.com'],
      outputDir: path.join(dir, 'poll-out-1'),
      timeoutMs: 30_000,
    })

    await vi.waitFor(() => {
      expect(fakeChildren).toHaveLength(1)
    })
    fakeChildren[0]!.emit('message', {
      type: 'send-result',
      result: { ok: true, status: 200, bytes: 42, contentEncoding: '', sent: true },
    })

    const failRes = await failPoll
    expect(parseJobResponseInWorkerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pollIdField: 'task_id',
        statusField: 'status',
      }),
      expect.any(AbortSignal),
    )
    expect(failRes).toMatchObject({
      ok: true,
      sent: true,
      serverJobId: 'srv-fail-1',
      pollStatus: 'failed',
      outputs: [],
    })

    parseJobResponseInWorkerMock.mockResolvedValueOnce({
      ok: true,
      pollId: 'srv-empty-1',
      pollStatus: 'succeeded',
      items: [],
    })
    const emptyDonePoll = runner.poll({
      type: 'host:plugin-job-poll',
      callId: 'poll-2',
      jobId: 'job_poll_empty',
      pluginId,
      profileId: row.id,
      revision: row.revision,
      operation: 'draw',
      target,
      pollPath: pollSpec.path,
      pollSpec,
      serverJobId: 'srv-empty-1',
      resultSpec: template.operations[0]!.result,
      downloadDomains: ['images.example.com'],
      outputDir: path.join(dir, 'poll-out-2'),
      timeoutMs: 30_000,
    })

    await vi.waitFor(() => {
      expect(fakeChildren).toHaveLength(2)
    })
    fakeChildren[1]!.emit('message', {
      type: 'send-result',
      result: { ok: true, status: 200, bytes: 36, contentEncoding: '', sent: true },
    })

    const emptyRes = await emptyDonePoll
    expect(emptyRes).toMatchObject({
      ok: true,
      sent: true,
      pollStatus: 'done',
      outputs: [],
    })
  })

  it('leaves dumps out until a response is parsed, not only while a request is sent', async () => {
    const { dir, runner, row, sensitiveDumps } = await setupRunner()
    const isOpen = async () => (await sensitiveDumps.windows()).some((w) => w.end === null)
    const whileParsing: boolean[] = []
    parseJobResponseInWorkerMock.mockImplementation(async () => {
      whileParsing.push(await isOpen())
      return { ok: true, items: [] }
    })
    const poll = template.operations[0]!.poll!
    const job = drawing(row, dir)
    for (const run of [
      () => runner.execute(job),
      () =>
        runner.poll({
          ...job,
          type: 'host:plugin-job-poll',
          pollPath: poll.path,
          pollSpec: poll,
          serverJobId: 'srv-1',
        }),
    ]) {
      fakeChildren.length = 0
      const answer = run()
      await vi.waitFor(() => expect(fakeChildren).toHaveLength(1))
      fakeChildren[0]!.emit('message', {
        type: 'send-result',
        result: { ok: true, status: 200, bytes: 2, contentEncoding: '', sent: true },
      })
      await answer
      expect(await isOpen()).toBe(false)
    }
    expect(whileParsing).toEqual([true, true])
  })

  it('starts no request for a job cancelled while its key is read', async () => {
    const { dir, profiles, runner, row } = await setupRunner()
    const approve = profiles.approve.bind(profiles)
    vi.spyOn(profiles, 'approve').mockImplementation(async (...args) => {
      const redeem = await approve(...args)
      runner.abort('call-1')
      return redeem
    })
    await expect(runner.execute(drawing(row, dir))).resolves.toEqual({
      ok: false,
      sent: false,
      failureCode: 'cancelled',
    })
    expect(fakeChildren).toHaveLength(0)
  })

  it.each([
    [{ mode: 'off' }, {}, 'DIRECT'],
    [{ mode: 'environment' }, { HTTPS_PROXY: 'http://proxy.test:1' }, 'PROXY system.test:2'],
    [
      { mode: 'custom', url: 'http://proxy.test:3', noProxy: 'a.test' },
      { ALL_PROXY: 'http://proxy.test:3', NO_PROXY: 'a.test' },
      'PROXY system.test:2',
    ],
  ] satisfies [ProxySettings, Record<string, string>, string][])(
    'tells a request which proxies to refuse under %j',
    async (proxy, proxyEnv, systemProxy) => {
      for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
        vi.stubEnv(name, name === 'HTTPS_PROXY' ? 'http://proxy.test:1' : '')
        vi.stubEnv(name.toLowerCase(), '')
      }
      const { dir, runner, row } = await setupRunner(proxy, async () => 'PROXY system.test:2')
      const result = runner.execute(drawing(row, dir))
      await vi.waitFor(() => expect(fakeChildren).toHaveLength(1))
      expect(fakeChildren[0]!.messages[0]).toMatchObject({ proxyEnv, systemProxy })
      expect(Object.keys((fakeChildren[0]!.messages[0] as { proxyEnv: object }).proxyEnv)).toEqual(
        Object.keys(proxyEnv),
      )
      fakeChildren[0]!.emit('exit', 0)
      await result
    },
  )

  it('looks up the proxy of every request in the settings of the system', async () => {
    const looked: string[] = []
    const { dir, runner, row } = await setupRunner(undefined, async (url) => {
      looked.push(url)
      return 'DIRECT'
    })
    const poll = template.operations[0]!.poll!
    const job = drawing(row, dir)
    const url = 'https://images.example.com/out/1.png'
    for (const run of [
      () => runner.execute(job),
      () =>
        runner.poll({
          ...job,
          type: 'host:plugin-job-poll',
          pollPath: poll.path,
          pollSpec: poll,
          serverJobId: 'srv-1',
        }),
      () => runner.download({ ...job, type: 'host:plugin-job-download', url, index: 0 }),
    ]) {
      fakeChildren.length = 0
      const answer = run()
      await vi.waitFor(() => expect(fakeChildren).toHaveLength(1))
      expect(fakeChildren[0]!.messages[0]).toMatchObject({ systemProxy: 'DIRECT' })
      fakeChildren[0]!.emit('exit', 0)
      await answer
    }
    expect(looked).toEqual([target, 'https://images.example.com/root/tasks/srv-1', url])
  })

  it('starts its workers without the environment the app was started with', async () => {
    const { dir, runner, row } = await setupRunner()
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    vi.stubEnv('TEMP', 'C:\\Temp')
    vi.stubEnv('NODE_EXTRA_CA_CERTS', '/etc/ssl/company.pem')
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
    vi.stubEnv('OTHER_API_KEY', 'sk-other')
    const fork = vi.mocked(utilityProcess.fork).mockClear()
    const sending = runner.execute(drawing(row, dir))
    await vi.waitFor(() => expect(fakeChildren).toHaveLength(1))
    fakeChildren[0]!.emit('exit', 0)
    await sending

    const { parseJobResponseInWorker } =
      await vi.importActual<typeof import('./plugin-job-parser')>('./plugin-job-parser')
    const task = { responseFile: '', contentEncoding: '', resultSpec: { kind: 'binary' as const } }
    const parsing = parseJobResponseInWorker(
      { ...task, outputDir: dir },
      new AbortController().signal,
    )
    fakeChildren[1]!.emit('exit', 0)
    await parsing

    // Electron hands a child everything where `env` is empty, so each list has to hold something.
    const windows = { YUYU_WORKER: '1', SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp' }
    expect(fork.mock.calls.map(([, , options]) => options?.env)).toEqual([
      { ...windows, NODE_EXTRA_CA_CERTS: '/etc/ssl/company.pem' },
      windows,
    ])
    vi.unstubAllEnvs()
    for (const name of ['SystemRoot', 'TEMP']) vi.stubEnv(name, undefined)
    expect(workerEnv()).toEqual({ YUYU_WORKER: '1' })
  })

  it('lets a paid image wait for the decoder instead of giving it up', async () => {
    const { dir, runner, row } = await setupRunner()
    parseJobResponseInWorkerMock.mockResolvedValueOnce({
      ok: true,
      items: [{ index: 0, kind: 'binary', filePath: path.join(dir, 'raw-0.bin') }],
    })
    vi.mocked(verifyExtractedImageFile).mockImplementationOnce(async (_file, decodeImage) => {
      await decodeImage(new Uint8Array([1]))
      return { ok: false, errorCode: 'parse_failed' }
    })
    const result = runner.execute(drawing(row, dir))
    await vi.waitFor(() => expect(fakeChildren).toHaveLength(1))
    fakeChildren[0]!.emit('message', {
      type: 'send-result',
      result: { ok: true, status: 200, bytes: 32, contentEncoding: '', sent: true },
    })
    await result
    expect(parsePluginImage).toHaveBeenCalledWith(expect.any(String), new Uint8Array([1]), 'wait')
  })
})
