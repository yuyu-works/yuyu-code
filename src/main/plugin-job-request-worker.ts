// Isolated short-lived request worker process for platform 2 managed plugin jobs.
// Receives one approved request's credential over parentPort IPC (never argv or env), executes a
// single direct public HTTPS operation, drops the credential reference immediately, and exits.

import {
  executeManagedDownload,
  executeManagedPoll,
  executeManagedSend,
  type ManagedDownloadParams,
  type ManagedDownloadResult,
  type ManagedPollParams,
  type ManagedSendParams,
  type ManagedSendResult,
} from './plugin-job-network'

export type RequestWorkerMessage =
  | {
      type: 'send'
      params: Omit<ManagedSendParams, 'signal' | 'onSent'>
      proxyEnv: Record<string, string>
      systemProxy: string | null
    }
  | {
      type: 'poll'
      params: Omit<ManagedPollParams, 'signal'>
      proxyEnv: Record<string, string>
      systemProxy: string | null
    }
  | {
      type: 'download'
      params: Omit<ManagedDownloadParams, 'signal'>
      proxyEnv: Record<string, string>
      systemProxy: string | null
    }
  | { type: 'abort' }

export type RequestWorkerReply =
  | { type: 'sent' }
  | { type: 'send-result'; result: ManagedSendResult }
  | { type: 'download-result'; result: ManagedDownloadResult }

const parentPort = (
  process as NodeJS.Process & {
    parentPort?: {
      on(event: 'message', listener: (ev: { data: unknown }) => void): void
      postMessage(message: unknown): void
    }
  }
).parentPort

if (parentPort) {
  const controller = new AbortController()
  let started = false

  parentPort.on('message', (event) => {
    const msg = event.data as RequestWorkerMessage
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'abort') {
      controller.abort()
      return
    }
    if (started) return
    started = true

    const netOptions = {
      env: () => msg.proxyEnv,
      resolveSystemProxy: async () => msg.systemProxy,
    }

    if (msg.type === 'send') {
      const secret = msg.params.secret
      msg.params.secret = ''
      void executeManagedSend(
        {
          ...msg.params,
          secret,
          signal: controller.signal,
          onSent: () => parentPort.postMessage({ type: 'sent' } satisfies RequestWorkerReply),
        },
        netOptions,
      )
        .catch<ManagedSendResult>(() => ({
          ok: false,
          failureCode: 'connection_failed',
          sent: false,
        }))
        .then((result) => {
          parentPort.postMessage({ type: 'send-result', result } satisfies RequestWorkerReply)
          process.exit(0)
        })
      return
    }

    if (msg.type === 'poll') {
      const secret = msg.params.secret
      msg.params.secret = ''
      void executeManagedPoll({ ...msg.params, secret, signal: controller.signal }, netOptions)
        .catch<ManagedSendResult>(() => ({
          ok: false,
          failureCode: 'connection_failed',
          sent: false,
        }))
        .then((result) => {
          parentPort.postMessage({ type: 'send-result', result } satisfies RequestWorkerReply)
          process.exit(0)
        })
      return
    }

    if (msg.type === 'download') {
      void executeManagedDownload({ ...msg.params, signal: controller.signal }, netOptions)
        .catch<ManagedDownloadResult>(() => ({ ok: false, failureCode: 'connection_failed' }))
        .then((result) => {
          parentPort.postMessage({ type: 'download-result', result } satisfies RequestWorkerReply)
          process.exit(0)
        })
    }
  })
}
