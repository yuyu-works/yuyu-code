// Main-process coordinator for platform 2 managed plugin job execution.
// Decrypts endpoint credentials one-shot inside SensitiveDumpGuard, dispatches direct public HTTPS
// requests in an isolated request worker, parses untrusted responses in a separate zero-secret
// parser worker, and verifies images sequentially via Step D's sandboxed media decoder.

import { randomUUID } from 'node:crypto'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { utilityProcess } from 'electron'
import type { HostToMain, MainToHost } from '@shared/host-control'
import type { PluginJobFailureCode } from '@shared/plugin-jobs'
import type { ProcessedImage } from '@shared/plugin-media'
import type { ProxySettings } from '@shared/settings'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import type { ManagedDownloadResult, ManagedSendResult } from './plugin-job-network'
import { parseJobResponseInWorker, verifyExtractedImageFile } from './plugin-job-parser'
import requestWorkerPath from './plugin-job-request-worker?modulePath'
import type { RequestWorkerMessage, RequestWorkerReply } from './plugin-job-request-worker'
import { cancelPluginImage, parsePluginImage } from './plugin-media'
import type { PluginProfiles } from './plugin-profiles'
import type { SensitiveDumpGuard } from './sensitive-dumps'
import { workerEnv } from './worker-env'

type ExecuteMsg = Extract<HostToMain, { type: 'host:plugin-job-execute' }>
type PollMsg = Extract<HostToMain, { type: 'host:plugin-job-poll' }>
type DownloadMsg = Extract<HostToMain, { type: 'host:plugin-job-download' }>
type ExecuteResult = Extract<MainToHost, { type: 'plugin-job-execute-result' }>['result']
type DownloadResult = Extract<MainToHost, { type: 'plugin-job-download-result' }>['result']

export interface PluginJobRunnerDeps {
  profiles: PluginProfiles
  sensitiveDumps: SensitiveDumpGuard
  proxy(): ProxySettings
  /**
   * What the system's own proxy settings answer for a URL, as `Session.resolveProxy` writes it. Not
   * the windows' session, which always names the dead proxy that `WINDOW_PROXY` sets on it.
   */
  resolveSystemProxy: (url: string) => Promise<string>
}

const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((name) => [
  name,
  name.toLowerCase(),
])

/** What decides whether a managed request would go through a proxy, for Settings and for a job. */
export async function managedProxy(
  url: string,
  proxy: ProxySettings,
  resolveSystemProxy: PluginJobRunnerDeps['resolveSystemProxy'],
): Promise<{ proxyEnv: Record<string, string>; systemProxy: string }> {
  if (proxy.mode === 'off') return { proxyEnv: {}, systemProxy: 'DIRECT' }
  const proxyEnv: Record<string, string> = {}
  if (proxy.mode === 'custom' && proxy.url) {
    proxyEnv.ALL_PROXY = proxy.url
    if (proxy.noProxy) proxyEnv.NO_PROXY = proxy.noProxy
  } else {
    for (const name of PROXY_VARIABLES) {
      const value = process.env[name]
      if (value) proxyEnv[name] = value
    }
  }
  // Chromium answers a lookup that failed with an empty string, and none with DIRECT.
  const systemProxy = await resolveSystemProxy(url).catch(() => '')
  return { proxyEnv, systemProxy }
}

function runRequestWorker<T extends ManagedSendResult | ManagedDownloadResult>(
  message: RequestWorkerMessage,
  kind: 'send' | 'download',
  timeoutMs: number,
  signal: AbortSignal,
  onSent?: () => void,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false
    let sent = false
    const failed = (failureCode: PluginJobFailureCode) =>
      ({ ok: false, failureCode, ...(kind === 'send' ? { sent } : {}) }) as T
    if (signal.aborted) return resolve(failed('cancelled'))
    const child = utilityProcess.fork(requestWorkerPath, [], {
      serviceName: `${PRODUCT_NAME} Plugin Request`,
      execArgv: ['--max-old-space-size=128'],
      // A company's own certificates still count for the hosts a request may reach.
      env: workerEnv('NODE_EXTRA_CA_CERTS'),
    })

    const finish = (result: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      try {
        child.kill()
      } catch {
        // Worker already exited.
      }
      resolve(result)
    }

    const onAbort = () => {
      try {
        child.postMessage({ type: 'abort' } satisfies RequestWorkerMessage)
      } catch {
        // Worker port already closed.
      }
      finish(failed('cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => finish(failed('timeout')), timeoutMs + 5_000)
    timer.unref?.()

    child.on('message', (data) => {
      const reply = data as RequestWorkerReply
      if (!reply || typeof reply !== 'object') return
      if (reply.type === 'sent') {
        sent = true
        onSent?.()
        return
      }
      if (kind === 'send' && reply.type === 'send-result') {
        if (reply.result.sent) {
          sent = true
          onSent?.()
        }
        finish(reply.result as T)
        return
      }
      if (kind === 'download' && reply.type === 'download-result') {
        finish(reply.result as T)
      }
    })

    // The worker tells `sent` before the first byte of a request, so without it none has left.
    child.once('exit', () => finish(failed('connection_failed')))

    child.postMessage(message)
  })
}

export class PluginJobRunner {
  private readonly active = new Map<string, AbortController>()

  constructor(private readonly deps: PluginJobRunnerDeps) {}

  prepare(msg: Extract<HostToMain, { type: 'host:plugin-job-prepare' }>) {
    return this.deps.profiles.inspectForJob(
      msg.pluginId,
      msg.profileId,
      msg.revision,
      msg.operation,
    )
  }

  abort(callId: string): void {
    const controller = this.active.get(callId)
    if (controller) {
      this.active.delete(callId)
      controller.abort()
    }
  }

  async execute(msg: ExecuteMsg): Promise<ExecuteResult> {
    const controller = new AbortController()
    this.active.set(msg.callId, controller)
    const responseFile = path.join(msg.outputDir, `response-${randomUUID()}.bin`)
    let sent = false
    let closeWindow: (() => Promise<void>) | undefined
    try {
      // Parsing belongs to it as well: a response can hold signed links.
      closeWindow = await this.deps.sensitiveDumps.enter()
      await mkdir(msg.outputDir, { recursive: true })
      const redeemer = await this.deps.profiles.approve(
        msg.pluginId,
        msg.profileId,
        msg.revision,
        msg.operation,
        msg.target,
      )
      const proxy = await this.proxyOf(msg.target)

      const sendBox: { value: ManagedSendResult } = {
        value: { ok: false, failureCode: 'unavailable', sent: false },
      }
      await redeemer(async (target, auth, secret) => {
        sendBox.value = await runRequestWorker<ManagedSendResult>(
          {
            type: 'send',
            params: {
              target,
              auth,
              secret,
              bodySpec: msg.bodySpec,
              inputs: msg.inputFiles,
              responseFile,
              timeoutMs: msg.timeoutMs,
            },
            ...proxy,
          },
          'send',
          msg.timeoutMs,
          controller.signal,
          () => {
            sent = true
          },
        )
        if (sendBox.value.sent) sent = true
      })

      const finalSend = sendBox.value
      if (finalSend.sent) sent = true
      if (!finalSend.ok) {
        return {
          ok: false,
          sent: finalSend.sent,
          failureCode: finalSend.failureCode,
        }
      }

      return await this.parseAndVerifyResponse({
        responseFile,
        contentEncoding: finalSend.contentEncoding,
        resultSpec: msg.resultSpec,
        pollSpec: msg.pollSpec,
        outputDir: msg.outputDir,
        signal: controller.signal,
      })
    } catch {
      return { ok: false, sent, failureCode: 'unavailable' }
    } finally {
      this.active.delete(msg.callId)
      await unlink(responseFile).catch(() => {})
      await closeWindow?.().catch(() => {})
    }
  }

  async poll(msg: PollMsg): Promise<ExecuteResult> {
    const controller = new AbortController()
    this.active.set(msg.callId, controller)
    const responseFile = path.join(msg.outputDir, `poll-${randomUUID()}.bin`)
    let closeWindow: (() => Promise<void>) | undefined
    try {
      closeWindow = await this.deps.sensitiveDumps.enter()
      await mkdir(msg.outputDir, { recursive: true })
      const redeemer = await this.deps.profiles.approvePoll(
        msg.pluginId,
        msg.profileId,
        msg.revision,
        msg.operation,
        msg.serverJobId,
      )
      const pollBox: { value: ManagedSendResult } = {
        value: { ok: false, failureCode: 'unavailable', sent: false },
      }
      await redeemer(async (pollTarget, auth, secret) => {
        const proxy = await this.proxyOf(pollTarget)
        pollBox.value = await runRequestWorker<ManagedSendResult>(
          {
            type: 'poll',
            params: {
              target: pollTarget,
              auth,
              secret,
              responseFile,
              timeoutMs: msg.timeoutMs,
            },
            ...proxy,
          },
          'send',
          msg.timeoutMs,
          controller.signal,
        )
      })

      const finalPoll = pollBox.value
      if (!finalPoll.ok) {
        return { ok: false, sent: true, failureCode: finalPoll.failureCode }
      }

      return await this.parseAndVerifyResponse({
        responseFile,
        contentEncoding: finalPoll.contentEncoding,
        resultSpec: msg.resultSpec,
        pollSpec: msg.pollSpec,
        outputDir: msg.outputDir,
        signal: controller.signal,
      })
    } catch {
      return { ok: false, sent: true, failureCode: 'unavailable' }
    } finally {
      this.active.delete(msg.callId)
      await unlink(responseFile).catch(() => {})
      await closeWindow?.().catch(() => {})
    }
  }

  async download(msg: DownloadMsg): Promise<DownloadResult> {
    const controller = new AbortController()
    this.active.set(msg.callId, controller)
    const rawFile = path.join(msg.outputDir, `dl-${msg.index}-${randomUUID()}.bin`)
    try {
      await mkdir(msg.outputDir, { recursive: true })
      const proxy = await this.proxyOf(msg.url)
      const dlResult = await this.deps.sensitiveDumps.withWindow(() =>
        runRequestWorker<ManagedDownloadResult>(
          {
            type: 'download',
            params: {
              url: msg.url,
              downloadDomains: msg.downloadDomains,
              outputFile: rawFile,
              timeoutMs: msg.timeoutMs,
            },
            ...proxy,
          },
          'download',
          msg.timeoutMs,
          controller.signal,
        ),
      )
      if (!dlResult.ok) {
        return { ok: false, errorCode: dlResult.failureCode }
      }
      const verified = await this.decodeImageFile(rawFile, controller.signal)
      if (!verified.ok) return { ok: false, errorCode: verified.errorCode }
      return { ok: true, image: verified.image }
    } catch {
      return { ok: false, errorCode: 'connection_failed' }
    } finally {
      this.active.delete(msg.callId)
      await unlink(rawFile).catch(() => {})
    }
  }

  private proxyOf(url: string) {
    return managedProxy(url, this.deps.proxy(), this.deps.resolveSystemProxy)
  }

  private async parseAndVerifyResponse(params: {
    responseFile: string
    contentEncoding: string
    resultSpec: ExecuteMsg['resultSpec']
    pollSpec?: ExecuteMsg['pollSpec']
    outputDir: string
    signal: AbortSignal
  }): Promise<ExecuteResult> {
    const parsed = await parseJobResponseInWorker(
      {
        responseFile: params.responseFile,
        contentEncoding: params.contentEncoding,
        resultSpec: params.resultSpec,
        pollIdField: params.pollSpec?.idField,
        statusField: params.pollSpec?.statusField,
        outputDir: params.outputDir,
      },
      params.signal,
    )
    if (!parsed.ok) {
      return { ok: false, sent: true, failureCode: parsed.errorCode ?? 'parse_failed' }
    }

    let pollStatus: 'pending' | 'done' | 'failed' | undefined
    if (params.pollSpec && parsed.pollStatus) {
      if (params.pollSpec.failedValues?.includes(parsed.pollStatus)) pollStatus = 'failed'
      else if (params.pollSpec.doneValues?.includes(parsed.pollStatus)) pollStatus = 'done'
      else pollStatus = 'pending'
    }

    const outputs: NonNullable<ExecuteResult['outputs']> = []
    for (const item of parsed.items) {
      if (params.signal.aborted) {
        return { ok: false, sent: true, failureCode: 'cancelled' }
      }
      if (item.kind === 'binary' && item.filePath) {
        const verified = await this.decodeImageFile(item.filePath, params.signal)
        if (verified.ok) {
          outputs.push({ index: item.index, kind: 'image', image: verified.image })
        } else {
          outputs.push({ index: item.index, kind: 'error', errorCode: verified.errorCode })
        }
      } else if (item.kind === 'url' && item.url) {
        outputs.push({ index: item.index, kind: 'url', url: item.url })
      } else {
        outputs.push({
          index: item.index,
          kind: 'error',
          errorCode: item.errorCode ?? 'parse_failed',
        })
      }
    }

    return {
      ok: true,
      sent: true,
      ...(parsed.pollId ? { serverJobId: parsed.pollId } : {}),
      ...(pollStatus ? { pollStatus } : {}),
      outputs,
    }
  }

  private decodeImageFile(
    filePath: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; image: ProcessedImage } | { ok: false; errorCode: PluginJobFailureCode }> {
    return verifyExtractedImageFile(filePath, (bytes) => {
      if (signal.aborted) return Promise.resolve(null)
      const id = randomUUID()
      const onAbort = () => cancelPluginImage(id)
      signal.addEventListener('abort', onAbort, { once: true })
      return parsePluginImage(id, bytes, 'wait').finally(() =>
        signal.removeEventListener('abort', onAbort),
      )
    })
  }
}
