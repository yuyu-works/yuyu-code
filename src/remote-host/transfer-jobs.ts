// The file transfers windows started: each runs until it is done, reports as it goes, and after a
// lost connection keeps what it has, so trying again goes on from there.

import type { MainToRemoteHost } from '@shared/host-control'
import { portErrorCode } from '@shared/port-rpc'
import type {
  RemoteTransferItem,
  RemoteTransferPhase,
  RemoteTransferRoute,
} from '@shared/remote/transfers'
import type { LogFn } from '../agent-host/storage'
import type { ClientDataLane } from './data-lane'
import {
  FileDownload,
  FileUpload,
  pullRemoteArchiveToPath,
  type FileTransferOpenStreamFn,
} from './file-transfer'
import { clipboardPath } from './clipboard-files'
import { transferFailureOf, type TransferRunOptions } from './transfer-run'

type StartMessage = Extract<MainToRemoteHost, { type: 'remote-host:file-transfer-start' }>

export interface TransferJobsDeps {
  open: FileTransferOpenStreamFn
  readyRelay(hostId: string, signal: AbortSignal): Promise<void>
  routeOf(lane: ClientDataLane): RemoteTransferRoute | null
  changed(item: RemoteTransferItem): void
  log: LogFn
  timing?: TransferRunOptions['timing']
}

/** How often a running transfer reports its progress at most. */
const REPORT_MS = 120
/** Lost transfers kept for another try. */
const MAX_LOST = 20

export class TransferJobs {
  private readonly running = new Map<string, { abort: AbortController; over: Promise<void> }>()
  private readonly lost = new Map<string, FileDownload | FileUpload>()

  constructor(private readonly deps: TransferJobsDeps) {}

  /** Runs a transfer; one with the id of a lost transfer goes on with that. */
  start(message: StartMessage): Promise<void> {
    const { transferId } = message
    const running = this.running.get(transferId)
    if (running) return running.over
    const abort = new AbortController()
    const over = this.run(message, abort).finally(() => this.running.delete(transferId))
    this.running.set(transferId, { abort, over })
    return over
  }

  private initialItem({ transferId, hostId, op }: StartMessage): RemoteTransferItem {
    const startedAt = Date.now()
    return {
      id: transferId,
      hostId,
      direction: op.kind === 'push-file' ? 'upload' : 'download',
      kind: op.kind === 'pull-archive' ? 'archive' : 'file',
      name: typeof op.name === 'string' && op.name.trim() ? op.name : '',
      bytesDone: 0,
      bytesTotal: null,
      state: 'running',
      startedAt,
      updatedAt: startedAt,
    }
  }

  unavailable(message: StartMessage): void {
    const item = this.initialItem(message)
    this.deps.changed(item)
    this.deps.changed({ ...item, state: 'error', failure: 'unreachable' })
  }

  private async run(message: StartMessage, abort: AbortController) {
    const { transferId, hostId, op } = message
    const item = this.initialItem(message)
    let phase: RemoteTransferPhase | null = null
    let reportedAt = 0
    const report = (patch: Partial<RemoteTransferItem>, now = Date.now()): void => {
      Object.assign(item, patch, { updatedAt: now })
      reportedAt = now
      this.deps.changed({ ...item, ...(phase && item.state === 'running' ? { phase } : {}) })
    }
    const progress = (bytesDone: number, bytesTotal: number | null): void => {
      const now = Date.now()
      if (now - reportedAt >= REPORT_MS) report({ bytesDone, bytesTotal }, now)
      else Object.assign(item, { bytesDone, bytesTotal })
    }
    const options: TransferRunOptions = {
      signal: abort.signal,
      retry: message.retry,
      timing: this.deps.timing,
      readyRelay: (signal) => this.deps.readyRelay(hostId, signal),
      onLane: (lane) => {
        const route = this.deps.routeOf(lane)
        if (route) report({ route })
      },
      onPhase: (next) => {
        if (phase === next) return
        phase = next
        report({})
      },
    }
    report({})

    let transfer = this.lost.get(transferId) ?? null
    this.lost.delete(transferId)
    try {
      if (op.kind === 'pull-archive') {
        const { paths, projectPath, archiveName, destPath } = op
        const done = await pullRemoteArchiveToPath(
          this.deps.open,
          hostId,
          { paths, projectPath, archiveName, destPath },
          { ...options, onProgress: (p) => progress(p.bytesReceived, null) },
        )
        report({
          name: item.name || done.archiveName,
          bytesDone: done.bytesWritten,
          bytesTotal: done.bytesWritten,
          state: 'done',
          savedPath: destPath,
        })
      } else if (op.kind === 'pull-file') {
        const download =
          transfer instanceof FileDownload ? transfer : new FileDownload(this.deps.open, hostId, op)
        transfer = download
        const done = await download.run({
          ...options,
          onProgress: (p) => progress(p.bytesReceived, p.totalBytes),
        })
        report({
          name: item.name || done.filename,
          bytesDone: done.bytesWritten,
          bytesTotal: done.bytesWritten,
          state: 'done',
          ...(!clipboardPath(op.path) ? { savedPath: op.destPath } : {}),
        })
      } else {
        const upload =
          transfer instanceof FileUpload ? transfer : new FileUpload(this.deps.open, hostId, op)
        transfer = upload
        const done = await upload.run({
          ...options,
          onProgress: (p) => progress(p.bytesSent, p.totalBytes),
        })
        report({
          name: done.savedName || item.name,
          bytesDone: done.bytesWritten,
          bytesTotal: done.bytesWritten,
          state: 'done',
          ...(!clipboardPath(op.targetDir) ? { savedPath: done.savedPath } : {}),
        })
      }
    } catch (error) {
      const failure = transferFailureOf(error)
      const lost = failure === 'connection_lost' || failure === 'unreachable'
      if (!abort.signal.aborted && transfer && lost) {
        this.keep(transferId, transfer)
      } else if (transfer instanceof FileDownload) {
        await transfer.discard()
      }
      if (abort.signal.aborted) return report({ state: 'cancelled' })
      // Not the message, which may hold a path.
      this.deps.log(
        'warn',
        `A file ${item.direction} failed: ${failure} (${portErrorCode(error) ?? 'no code'})`,
      )
      report({ state: 'error', failure })
    }
  }

  /** Ends a transfer, or gives up what is kept of a lost one. */
  cancel(transferId: string): void {
    this.running.get(transferId)?.abort.abort()
    void this.forget(transferId)
  }

  async stop(): Promise<void> {
    const running = [...this.running.values()]
    for (const { abort } of running) abort.abort()
    await Promise.all(running.map(({ over }) => over))
    await Promise.all([...this.lost.keys()].map((transferId) => this.forget(transferId)))
  }

  private keep(transferId: string, transfer: FileDownload | FileUpload): void {
    if (this.lost.size >= MAX_LOST) void this.forget(this.lost.keys().next().value!)
    this.lost.set(transferId, transfer)
  }

  private async forget(transferId: string): Promise<void> {
    const transfer = this.lost.get(transferId)
    this.lost.delete(transferId)
    if (transfer instanceof FileDownload) await transfer.discard()
  }
}
