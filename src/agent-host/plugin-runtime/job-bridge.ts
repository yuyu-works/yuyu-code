// Bridges agent-host PluginJobs requests (`prepare`, `execute`, `poll`, `download`, `abort`)
// to the desktop main process over HostToMain / MainToHost control messages.

import type { HostToMain, MainToHost } from '@shared/host-control'
import type { JobDownloadReply, JobExecuteReply, JobPrepareFailure, JobPrepareResult } from './jobs'

type PrepareResult = JobPrepareResult | JobPrepareFailure

export class PluginJobBridge {
  private readonly prepares = new Map<string, (result: PrepareResult) => void>()
  private readonly executes = new Map<string, (result: JobExecuteReply) => void>()
  private readonly downloads = new Map<string, (result: JobDownloadReply) => void>()

  constructor(private readonly send: (message: HostToMain) => void) {}

  prepare(input: {
    callId: string
    pluginId: string
    profileId: string
    revision: number
    operation: string
  }): Promise<PrepareResult> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.prepares.delete(input.callId)
        resolve({ ok: false, code: 'unavailable' })
      }, 15_000)
      timer.unref?.()
      this.prepares.set(input.callId, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      try {
        this.send({ type: 'host:plugin-job-prepare', ...input })
      } catch {
        this.finishPrepare(input.callId, { ok: false, code: 'unavailable' })
      }
    })
  }

  execute(
    input: Omit<Extract<HostToMain, { type: 'host:plugin-job-execute' }>, 'type'>,
  ): Promise<JobExecuteReply> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.executes.delete(input.callId)
        resolve({ ok: false, sent: true, failureCode: 'timeout' })
      }, input.timeoutMs + 15_000)
      timer.unref?.()
      this.executes.set(input.callId, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      try {
        this.send({ type: 'host:plugin-job-execute', ...input })
      } catch {
        this.finishExecute(input.callId, { ok: false, sent: false, failureCode: 'unavailable' })
      }
    })
  }

  poll(
    input: Omit<Extract<HostToMain, { type: 'host:plugin-job-poll' }>, 'type'>,
  ): Promise<JobExecuteReply> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.executes.delete(input.callId)
        resolve({ ok: false, sent: true, failureCode: 'timeout' })
      }, input.timeoutMs + 15_000)
      timer.unref?.()
      this.executes.set(input.callId, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      try {
        this.send({ type: 'host:plugin-job-poll', ...input })
      } catch {
        this.finishExecute(input.callId, { ok: false, sent: true, failureCode: 'unavailable' })
      }
    })
  }

  download(
    input: Omit<Extract<HostToMain, { type: 'host:plugin-job-download' }>, 'type'>,
  ): Promise<JobDownloadReply> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.downloads.delete(input.callId)
        resolve({ ok: false, errorCode: 'timeout' })
      }, input.timeoutMs + 15_000)
      timer.unref?.()
      this.downloads.set(input.callId, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      try {
        this.send({ type: 'host:plugin-job-download', ...input })
      } catch {
        this.finishDownload(input.callId, { ok: false, errorCode: 'unavailable' })
      }
    })
  }

  abort(callId: string): void {
    try {
      this.send({ type: 'host:plugin-job-abort', callId })
    } catch {
      // Main control channel may already be closed during shutdown.
    }
  }

  finishPrepare(
    callId: string,
    result: Extract<MainToHost, { type: 'plugin-job-prepare-result' }>['result'],
  ): void {
    const settle = this.prepares.get(callId)
    this.prepares.delete(callId)
    settle?.(result)
  }

  finishExecute(
    callId: string,
    result: Extract<MainToHost, { type: 'plugin-job-execute-result' }>['result'],
  ): void {
    const settle = this.executes.get(callId)
    this.executes.delete(callId)
    settle?.(result)
  }

  finishDownload(
    callId: string,
    result: Extract<MainToHost, { type: 'plugin-job-download-result' }>['result'],
  ): void {
    const settle = this.downloads.get(callId)
    this.downloads.delete(callId)
    settle?.(result)
  }
}
