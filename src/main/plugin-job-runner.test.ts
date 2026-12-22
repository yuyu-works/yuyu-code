import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlatformProfile, PlatformSecret } from '@shared/plugin-platform'
import type { ProfileOwner } from '@shared/plugin-profiles'
import { PluginProfiles } from './plugin-profiles'
import type { IdentityCipher } from './remote-identity'
import { SensitiveDumpGuard } from './sensitive-dumps'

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
  session: {
    defaultSession: {
      resolveProxy: vi.fn(async () => 'DIRECT'),
    },
  },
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

vi.mock('./plugin-job-parser', () => ({
  parseJobResponseInWorker: (...args: unknown[]) => parseJobResponseInWorkerMock(...args),
  verifyExtractedImageFile: vi.fn(),
}))

vi.mock('./plugin-media', () => ({
  parsePluginImage: vi.fn(),
  cancelPluginImage: vi.fn(),
}))

const { PluginJobRunner } = await import('./plugin-job-runner')

const tempDirs: string[] = []
afterEach(async () => {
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

async function setupRunner() {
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
    proxyEnv: () => ({}),
  })
  return { dir, profiles, runner, row, sensitiveDumps }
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
})
