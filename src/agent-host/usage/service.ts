// The usage worker's work, apart from the worker itself so tests can run it in their own thread.
// Requests are answered in order; a scan runs in the background, so queries keep being answered
// while the logs are read.

import { open, realpath as fsRealpath, type FileHandle } from 'node:fs/promises'
import { harnessOf } from '@shared/agents'
import type { AgentId } from '@shared/thread'
import type { ScanProgress } from '@shared/usage'
import { isAbsolutePath, isInside } from '../paths'
import { startWalFolding, type WalFoldingOptions } from '../wal'
import { UsageDb } from './db'
import { FailedReads } from './failed-reads'
import { canonicalLocationKey, type RealpathFn } from './locations'
import { releasePeerLogs } from './log-owners'
import type { LogReader, ScanContext } from './model'
import type { ScanRequest, ScanResult, UsageReply, UsageRequest } from './protocol'
import { settledWith } from './unlogged'

/** How often progress notices go out while a scan writes. */
export const NOTICE_MS = 200
/**
 * How often change notices do. Each has an open usage page read its figures again, which takes
 * the worker 100-200 ms on a year of logs, so more often would slow the scan it reports on.
 */
export const CHANGE_MS = 1000
/** How many sessions are settled at a time, so queries are answered in between. */
const SETTLE_SESSIONS = 40
// Even a synchronous reader gives the inbox a turn between whole files. Limit work in both
// directions so a busy reader and a stream of queries can each keep making progress.
const IMPORT_ROWS = 256
const IMPORT_FILES = 8
const REQUESTS_PER_BATCH = 4

export interface ScanOutcome {
  results: ScanResult[]
  cancelled: boolean
}

export interface RemoveLogsOutcome {
  cleared: number
  kept: number
  cancelled: boolean
}

/** Upper bound on concurrent file opens when probing stored absolute log cursors. */
const MAX_PROBE_CONCURRENCY = 32

async function canReadStoredLog(file: string, buf: Buffer): Promise<boolean> {
  let handle: FileHandle | null = null
  try {
    handle = await open(file, 'r')
    await handle.read(buf, 0, 1, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    return code === 'ENOENT' || code === 'ENOTDIR'
  } finally {
    await handle?.close().catch(() => {})
  }
}

export interface UsageReclaimOptions {
  /** Delay after startup before checking whether freelist pages should be reclaimed. */
  startDelayMs?: number
  /** Rest between bounded incremental_vacuum slices so worker queries stay responsive. */
  sliceRestMs?: number
  /** Maximum pages moved per incremental_vacuum slice. */
  pagesPerSlice?: number
  /** Called once a reclaim pass finishes (or finds nothing to reclaim); for tests. */
  onIdle?: () => void
}

const DEFAULT_RECLAIM_START_DELAY_MS = 5_000
const DEFAULT_RECLAIM_SLICE_REST_MS = 50
const DEFAULT_RECLAIM_PAGES_PER_SLICE = 500

/** Calls `run` at most once per `ms`, the last call coming through. */
function throttle(run: () => void, ms: number): { call(): void; flush(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = 0
  const fire = (): void => {
    timer = null
    last = Date.now()
    run()
  }
  return {
    call() {
      if (timer) return
      const wait = last + ms - Date.now()
      if (wait <= 0) fire()
      else timer = setTimeout(fire, wait)
    },
    flush() {
      if (!timer) return
      clearTimeout(timer)
      fire()
    },
  }
}

/** How many messages of the readers are remembered. */
const MOST_SAID = 2_000

type Reply = (message: UsageReply) => void

export function startUsageService(
  file: string,
  readers: readonly LogReader[],
  channel: Reply | { reply: Reply; receive(): UsageRequest | undefined },
  now?: () => number,
  reclaimOptions?: UsageReclaimOptions,
  walFolding?: WalFoldingOptions,
  realpath?: RealpathFn,
): (request: UsageRequest) => void {
  const { reply, receive } =
    typeof channel === 'function' ? { reply: channel, receive: undefined } : channel
  const log = (level: 'info' | 'warn' | 'error', message: string): void =>
    reply({ type: 'log', level, message })
  let db: UsageDb | null = null
  try {
    db = UsageDb.open(file, log, now)
    reply({ type: 'ready', status: db.open ? db.status : 'newer' })
  } catch (error) {
    log('error', `Could not open the usage database: ${(error as Error).message}`)
    reply({ type: 'ready', status: 'unavailable' })
  }

  const changed = throttle(() => reply({ type: 'changed' }), CHANGE_MS)
  let progress: ScanProgress | null = null
  const progressed = throttle(() => reply({ type: 'progress', progress }), NOTICE_MS)
  let scanning: AbortController | null = null
  // What reading the logs said, so that the scans after it do not say it again.
  const said = new Set<string>()
  const logOnce: typeof log = (level, message) => {
    if (said.has(message)) return
    if (said.size >= MOST_SAID) said.clear()
    said.add(message)
    log(level, message)
  }
  const failedPeerLogs = new FailedReads()
  // Scans run one after another; a request during one waits for it.
  let queue: Promise<unknown> = Promise.resolve()
  let cancelAllGen = 0
  let cancelAgentSeq = 0
  const cancelledAgentGen = new Map<AgentId, number>()
  const readerCache = new Map<AgentId, LogReader>(readers.map((reader) => [reader.agentId, reader]))

  const reclaimStartDelayMs = reclaimOptions?.startDelayMs ?? DEFAULT_RECLAIM_START_DELAY_MS
  const reclaimSliceRestMs = reclaimOptions?.sliceRestMs ?? DEFAULT_RECLAIM_SLICE_REST_MS
  const reclaimPagesPerSlice = reclaimOptions?.pagesPerSlice ?? DEFAULT_RECLAIM_PAGES_PER_SLICE
  let reclaimTimer: ReturnType<typeof setTimeout> | null = null
  let reclaimedSinceCheckpoint = false
  let closed = false

  function scheduleReclaim(delayMs: number): void {
    if (closed || !db || !db.open) return
    if (reclaimTimer) clearTimeout(reclaimTimer)
    reclaimTimer = setTimeout(stepReclaim, delayMs)
    reclaimTimer.unref()
  }

  function stepReclaim(): void {
    reclaimTimer = null
    if (closed || !db || !db.open) return
    // Defer reclamation while a log scan is actively writing; scan's finally block reschedules it.
    if (scanning) return
    try {
      const result = db.reclaim(reclaimPagesPerSlice)
      if (result.before > result.after) reclaimedSinceCheckpoint = true
      if (result.autoVacuum !== 2 || result.after === 0 || result.after >= result.before) {
        if (reclaimedSinceCheckpoint) {
          reclaimedSinceCheckpoint = false
          db.checkpointPassive()
        }
        reclaimOptions?.onIdle?.()
        return
      }
      scheduleReclaim(reclaimSliceRestMs)
    } catch (error) {
      reclaimedSinceCheckpoint = false
      log('warn', `Could not reclaim usage database pages: ${(error as Error).message}`)
    }
  }

  if (db?.open) scheduleReclaim(reclaimStartDelayMs)
  const opened = db
  const stopWalFolding = opened?.open
    ? startWalFolding({ 'usage database': (minBytes) => opened.foldWal(minBytes) }, log, walFolding)
    : null

  function resolveReader(agentId: AgentId): LogReader | null {
    const cached = readerCache.get(agentId)
    if (cached) return cached
    const base = readers.find((reader) => reader.agentId === harnessOf(agentId))
    if (!base?.forAgent) return null
    const derived = base.forAgent(agentId)
    readerCache.set(agentId, derived)
    return derived
  }

  /** Fills in what the logs just read leave out; stops early when `signal` aborts. */
  async function settle(
    store: UsageDb,
    agents: readonly AgentId[],
    signal?: AbortSignal,
  ): Promise<void> {
    if (closed || signal?.aborted) return
    try {
      for (const agentId of new Set(agents.map(settledWith))) {
        if (store.settleUnlogged(agentId) > 0) changed.call()
      }
      for (;;) {
        if (closed || signal?.aborted) return
        const { changed: rows, more } = store.settle(SETTLE_SESSIONS)
        if (rows > 0) changed.call()
        if (!more) return
        await new Promise((resolve) => setImmediate(resolve))
      }
    } catch (error) {
      log('warn', `Working out what the logs leave out failed: ${(error as Error).message}`)
    }
  }

  async function scan(store: UsageDb, request: ScanRequest): Promise<ScanOutcome> {
    const controller = new AbortController()
    scanning = controller
    let batchRows = 0
    let batchFiles = 0
    progress = { files: 0, bytes: 0, doneFiles: 0, doneBytes: 0 }
    progressed.call()
    const results: ScanResult[] = []
    let cancelled = false
    try {
      try {
        const released = await releasePeerLogs(
          store,
          request,
          resolveReader,
          {
            signal: controller.signal,
            log: logOnce,
          },
          failedPeerLogs,
        )
        if (released > 0) changed.call()
      } catch (error) {
        if (controller.signal.aborted) return { results, cancelled: true }
        log('warn', `Checking who owns shared logs failed: ${(error as Error).message}`)
      }
      const ignoreCursors = new Set(request.ignoreCursors ?? [])
      for (const agentId of request.agents) {
        const reader = resolveReader(agentId)
        if (!reader) continue
        const extraPaths = request.extraPaths?.[agentId]
        const excludePaths = request.excludePaths?.[agentId]
        const peerPaths = request.peerPaths?.[agentId]
        const ignoreCursor = ignoreCursors.has(agentId)
        const isCodex = harnessOf(agentId) === 'codex'
        const roots = isCodex ? request.codexRoots : undefined
        const context: ScanContext = {
          env: request.envs[agentId] ?? {},
          home: request.home,
          platform: request.platform,
          signal: controller.signal,
          ...(extraPaths && extraPaths.length > 0 ? { extraPaths } : {}),
          ...(excludePaths && excludePaths.length > 0 ? { excludePaths } : {}),
          ...(peerPaths && peerPaths.length > 0 ? { peerPaths } : {}),
          ...(isCodex && { codexOwner: (id: string) => store.codexOwner(id) }),
          ...(roots && {
            async ownsPath(file: string) {
              const key = await canonicalLocationKey(file, request.home, request.platform, realpath)
              const owner = roots.find(
                ({ root }) => key === root || isInside(key, root, request.platform),
              )
              return !owner || owner.agentId === agentId
            },
          }),
          cursor: (id) => (ignoreCursor ? null : store.cursor(id)),
          stored: (id) => store.cursor(id),
          storedCursors: () => store.cursorsOf(agentId),
          commit: (rows, cursor, totals) => {
            if (store.write(rows, cursor, totals) > 0) changed.call()
            batchRows += rows.length
            batchFiles++
            if (!receive || (batchRows < IMPORT_ROWS && batchFiles < IMPORT_FILES)) return
            batchRows = 0
            batchFiles = 0
            // Never expose a partial file or skip over an earlier write. The same handler as
            // the event loop keeps destructive requests behind their usual scan barriers.
            for (let i = 0; i < REQUESTS_PER_BATCH; i++) {
              const next = receive()
              if (!next) break
              handle(next)
              controller.signal.throwIfAborted()
              if (next.op === 'summary') break
            }
          },
          plan: (files, bytes) => {
            progress!.files += files
            progress!.bytes += bytes
            progressed.call()
          },
          done: (bytes) => {
            progress!.doneFiles++
            progress!.doneBytes += bytes
            progressed.call()
          },
          log: (level, message) => logOnce(level, `${agentId}: ${message}`),
        }
        try {
          const found = await reader.scan(context)
          // A reader may catch the abort to finish its own cleanup and return normally.
          controller.signal.throwIfAborted()
          results.push({ agentId, found, error: null })
        } catch (error) {
          if (controller.signal.aborted) {
            cancelled = true
            break
          }
          const message = (error as Error)?.message ?? String(error)
          logOnce('warn', `Reading ${agentId}'s logs failed: ${message}`)
          results.push({ agentId, found: null, error: message })
        }
      }
      await settle(store, request.agents, controller.signal)
    } finally {
      scanning = null
      progress = null
      changed.flush()
      progressed.call()
      progressed.flush()
      if (!closed) scheduleReclaim(reclaimSliceRestMs)
    }
    return { results, cancelled }
  }

  function handle(request: UsageRequest): void {
    const answer = (run: () => unknown): void => {
      try {
        reply({ type: 'result', id: request.id, value: run() })
      } catch (error) {
        reply({ type: 'error', id: request.id, message: (error as Error).message })
      }
    }
    if (request.op === 'cancel') {
      if (request.agents && request.agents.length > 0) {
        const next = ++cancelAgentSeq
        for (const agentId of request.agents) cancelledAgentGen.set(agentId, next)
      } else {
        cancelAllGen++
        scanning?.abort()
      }
      answer(() => null)
      return
    }
    if (!db || !db.open) {
      if (request.op === 'close' || request.op === 'shrinkMemory') {
        answer(() => null)
        return
      }
      reply({ type: 'error', id: request.id, message: 'The usage database is not open' })
      return
    }
    const store = db
    switch (request.op) {
      case 'scan':
      case 'removeLogs': {
        // Both wait for the scan in progress, so a re-import never races the reader it resets.
        const queuedAllGen = cancelAllGen
        const queuedAgentSeq = cancelAgentSeq
        const run = async (): Promise<ScanOutcome | RemoveLogsOutcome> => {
          const cancelled = closed || cancelAllGen !== queuedAllGen
          // A cancellation before this request must not suppress the scan after a re-import.
          const current = (id: AgentId) => (cancelledAgentGen.get(id) ?? 0) <= queuedAgentSeq
          if (request.op === 'scan') {
            const agents = cancelled ? [] : request.agents.filter(current)
            if (agents.length === 0) return { results: [], cancelled: true }
            if (agents.length === request.agents.length) return scan(store, request)
            const { peerFolders } = request
            const checkPeers = peerFolders && agents.some((id) => harnessOf(id) in peerFolders)
            return scan(store, {
              ...request,
              agents,
              peerFolders: checkPeers ? peerFolders : undefined,
            })
          }
          const aborted = () =>
            closed || !store.open || cancelAllGen !== queuedAllGen || !current(request.agentId)
          const abortOutcome: RemoveLogsOutcome = { cleared: 0, kept: 0, cancelled: true }
          if (aborted()) return abortOutcome
          const {
            directories,
            accounts = [request.agentId],
            codexPeers,
            home = '',
            platform = process.platform,
          } = request.removal ?? {}
          const requestedAccounts = new Set(accounts)
          const clear = new Set(requestedAccounts)
          const cursors = store.cursorsOf(request.agentId)
          if (directories) {
            const resolveRealpath =
              realpath ??
              ((platform === 'win32') === (process.platform === 'win32') ? fsRealpath : undefined)
            const normalize = async (value: string): Promise<string | null> => {
              if (!isAbsolutePath(value, platform)) return null
              return canonicalLocationKey(value, home, platform, resolveRealpath)
            }
            // A missing layout matters only if this account actually imported files from it.
            // Keep the whole account when any old folder is outside the readable set.
            const readableRoots = new Map<AgentId, string[]>()
            for (const id of requestedAccounts) {
              if (aborted()) return abortOutcome
              const dirs = directories.get(id)
              if (!dirs?.length) {
                clear.delete(id)
                continue
              }
              const roots = (await Promise.all(dirs.map(normalize))).filter(
                (root): root is string => root !== null,
              )
              if (roots.length === 0) clear.delete(id)
              else readableRoots.set(id, roots)
            }
            if (aborted()) return abortOutcome
            for (const { id, agentId } of cursors) {
              if (aborted()) return abortOutcome
              if (!clear.has(agentId)) continue
              const cursorKey = await normalize(id)
              if (
                !cursorKey ||
                !readableRoots.get(agentId)?.some((dir) => isInside(cursorKey, dir, platform))
              ) {
                clear.delete(agentId)
              }
            }
            if (aborted()) return abortOutcome
          }
          if (clear.size > 0 && (platform === 'win32') === (process.platform === 'win32')) {
            const toProbe = cursors.filter(
              ({ id, agentId }) => clear.has(agentId) && isAbsolutePath(id, platform),
            )
            if (toProbe.length > 0) {
              let next = 0
              const worker = async (): Promise<void> => {
                const buf = Buffer.allocUnsafe(1)
                while (!aborted()) {
                  const index = next++
                  if (index >= toProbe.length) return
                  const item = toProbe[index]!
                  if (!clear.has(item.agentId)) continue
                  if (!(await canReadStoredLog(item.id, buf))) clear.delete(item.agentId)
                }
              }
              await Promise.all(
                Array.from({ length: Math.min(MAX_PROBE_CONCURRENCY, toProbe.length) }, worker),
              )
              if (aborted()) return abortOutcome
            }
          }
          const kept = requestedAccounts.size - clear.size
          if (clear.size > 0) {
            store.removeLogs(request.agentId, { accounts: [...clear], codexPeers })
            said.clear()
            // Reset cached reader state (such as Codex deferred rollouts) before re-import.
            const base = readers.find((reader) => reader.agentId === harnessOf(request.agentId))
            if (request.agentId !== base?.agentId) readerCache.delete(request.agentId)
            else if (base?.forAgent) {
              readerCache.set(request.agentId, base.forAgent(request.agentId))
            }
            changed.call()
            scheduleReclaim(reclaimSliceRestMs)
          }
          return { cleared: clear.size, kept, cancelled: false }
        }
        queue = queue.then(run, run).then(
          (value) => reply({ type: 'result', id: request.id, value }),
          (error: unknown) =>
            reply({ type: 'error', id: request.id, message: (error as Error).message }),
        )
        return
      }
      case 'write':
        answer(() => {
          const count = store.write(request.rows)
          if (count > 0) changed.call()
          return count
        })
        return
      case 'summary':
        answer(() =>
          store.summary(
            request.dayStarts,
            request.from,
            request.to,
            request.sources,
            request.clock,
            request.filter,
          ),
        )
        return
      case 'projects':
        answer(() => store.projects())
        return
      case 'buckets':
        answer(() => store.buckets(request.query))
        return
      case 'ownTurns': // yuyu: ours
        answer(() => store.ownTurns(request.from, request.to))
        return
      case 'sessionSpend':
        answer(() => store.sessionSpend(request.query))
        return
      case 'totals':
        answer(() => store.totals(request.from, request.to, request.sources))
        return
      case 'sessionTurnUsage':
        answer(() => store.sessionTurnUsage(request.sessionId, request.turnEntryIds))
        return
      case 'subagentTurnUsage':
        answer(() => store.subagentTurnUsage(request.agentId, request.acpSessionId))
        return
      case 'stats':
        answer(() => store.stats())
        return
      case 'awaitsTurnCosts':
        answer(() => store.awaitsTurnCosts())
        return
      case 'restoreTurnCosts':
        answer(() => {
          const count = store.restoreTurnCosts(request.costs, request.last)
          if (count > 0) changed.call()
          return count
        })
        return
      case 'clearRecord':
        answer(() => {
          store.clearRecord()
          queue = queue.then(() => settle(store, []))
          changed.call()
          scheduleReclaim(reclaimSliceRestMs)
          return null
        })
        return
      case 'shrinkMemory':
        answer(() => {
          store.shrinkMemory()
          return null
        })
        return
      case 'close':
        closed = true
        cancelAllGen++
        stopWalFolding?.()
        if (reclaimTimer) {
          clearTimeout(reclaimTimer)
          reclaimTimer = null
        }
        scanning?.abort()
        answer(() => {
          store.close()
          return null
        })
        return
    }
  }
  return handle
}
