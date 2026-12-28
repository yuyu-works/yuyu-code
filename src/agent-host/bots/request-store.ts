// The Bots' requests on disk: each is a row of the Bots' database, and the file they were all in
// before is moved there, takes what the database cannot, and is left behind for older versions.

import { readFile, rm } from 'node:fs/promises'
import type { BotPageCursor } from '@shared/bot-paging'
import { BOT_TERMINAL_STATUSES, type BotRequest } from '@shared/bots'
import { writeFileAtomic, type LogFn } from '../storage'
import type { UnreadableEntries, UnreadableEntry } from '../unreadable'
import type { UnreadableRows } from '../unreadable-rows'
import type { BotRecords } from './bot-records'
import type { BotRequestStart, HandoffDeletion } from './records/calls'
import { BOT_RECORDS_FILE } from './records/db'
import type { RequestSource } from './request-ledger'
import { requestForStorage } from './request-times'

/** The most requests the file left for older versions holds, which is what those keep. */
export const OLDER_REQUESTS = 500

/** The requests in memory from the start, and what memory knows of the older ones. */
export interface LoadedRequests {
  requests: BotRequest[]
  /** Where each Bot with older ones goes on. */
  tails: Record<string, BotPageCursor>
  starts: BotRequestStart[]
}

interface RequestsEnvelope {
  version: 1
  requests: BotRequest[]
  /** Only for failed writes, never for a file left for older versions. */
  retryAgainst?: Record<string, string>
}

/** `request` with the texts an older version cut short put back as the database has them. */
function unclipped(request: BotRequest, before: BotRequest): BotRequest {
  const whole = <T extends string | null | undefined>(text: T, full: T): T =>
    text && full && text.endsWith('\u2026') && full.startsWith(text.slice(0, -1)) ? full : text
  return {
    ...request,
    prompt: whole(request.prompt, before.prompt),
    summary: whole(request.summary, before.summary),
    error: whole(request.error, before.error),
    source: { ...request.source, asked: whole(request.source.asked, before.source.asked) },
  }
}

export class RequestStore implements RequestSource {
  /** The file holds requests the database does not have. */
  private inFile = false
  /** Until the next load can check deletions, even a later save must not reinsert old work. */
  private deferImport = false
  /** The file did not read whole and could not be copied, so it stays as it is. */
  private stuck = false
  private windowRead = false
  private readonly retryAgainst = new Map<string, string>()

  constructor(
    private readonly file: string,
    private readonly records: BotRecords,
    private readonly log: LogFn,
    private readonly unreadable: UnreadableEntries,
    private readonly parse: (raw: unknown) => BotRequest | null,
    /** What did not read of the database. */
    private readonly rows: UnreadableRows,
  ) {}

  /** Whether memory started with all the open work there is, as far as can be told. */
  get readWhole(): boolean {
    return this.windowRead && !this.stuck && !this.unreadable.any
  }

  /** Whether the initial database request window was loaded. */
  get windowLoaded(): boolean {
    return this.windowRead
  }

  /** Whether the requests file could not be backed up so it stays read-only. */
  get isStuck(): boolean {
    return this.stuck
  }

  /** Whether a request missing from memory may be one that could not be read. */
  mayHold(requestId: string): boolean {
    return !this.windowRead || this.stuck || this.unreadable.mayHold(requestId)
  }

  /** What memory starts with, once the requests in the file have moved to the database. */
  async load(): Promise<LoadedRequests> {
    const held = await this.readFile()
    await this.rows.load()
    const deleted = held && (await this.records.deletedRequests())
    this.deferImport = held !== null && deleted === null
    if (this.deferImport) {
      this.log('warn', 'Cannot check deleted work. Keeping requests in the file until restart.')
    }
    if (held && deleted?.size) {
      held.requests = held.requests.filter(({ id }) => !deleted.has(id))
    }
    const moved = held === null || (!this.deferImport && (await this.moveIn(held.requests)))
    if (held && moved) {
      await this.dropFile()
      await held.finish()
      if (deleted?.size && !this.stuck) await this.records.removeList('request_deletion', '')
    }
    // Only what stays in memory is compared from here on.
    for (const { id } of held?.requests ?? []) this.records.forgetRequest(id)
    const window = await this.records.requestWindow()
    this.windowRead = window !== null
    await this.unreadable.noteDatabase(BOT_RECORDS_FILE, 'botRecords')
    await this.rows.check((ids) => this.records.checkRequests(ids))
    this.inFile = !moved
    if (moved) return window ?? { requests: [], tails: {}, starts: [] }
    const ids = new Set(held.requests.map((request) => request.id))
    const others = (window?.requests ?? []).filter((request) => !ids.has(request.id))
    return {
      requests: [...held.requests, ...others],
      tails: window?.tails ?? {},
      starts: window?.starts ?? [],
    }
  }

  /** Saves the file's requests that are new to the database or changed since it had them. */
  private async moveIn(requests: readonly BotRequest[]): Promise<boolean> {
    const known = await this.records.lookUpRequests(requests.map((request) => request.id))
    if (!known) return false
    const saved = new Map(known.map((request) => [request.id, request]))
    return this.records.saveRequests(
      requests.flatMap((request) => {
        const before = saved.get(request.id)
        if (!before) return request
        // An id can be reused on a slower clock. A failed correction belongs only to
        // its original row, even when its timestamp looks newer than the replacement.
        const expected = this.retryAgainst.get(request.id)
        if (expected !== undefined) {
          if (this.records.savedRequestDigest(request.id) !== expected) return []
          if (request.updatedAt === before.updatedAt) return request
        }
        return request.updatedAt > before.updatedAt ? unclipped(request, before) : []
      }),
    )
  }

  /**
   * The requests of the file, with those an earlier start could not read; null without either.
   * `finish` is to be called once they are saved.
   */
  private async readFile(): Promise<{
    requests: BotRequest[]
    finish: () => Promise<void>
  } | null> {
    try {
      await this.unreadable.load()
    } catch (error) {
      this.stuck = true
      this.log('error', `Could not keep ${this.file}, so it is not written: ${String(error)}`)
    }
    let text: string | null = null
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (text === null && !this.unreadable.any) return null
    let found: unknown = []
    try {
      if (text !== null) {
        const envelope = JSON.parse(text) as Partial<RequestsEnvelope>
        found = envelope.requests
        for (const [id, digest] of Object.entries(envelope.retryAgainst ?? {})) {
          if (typeof digest === 'string') this.retryAgainst.set(id, digest)
        }
      }
    } catch (error) {
      found = null
      this.log('warn', `Could not read bot requests ledger: ${(error as Error).message}`)
    }
    const whole = Array.isArray(found)
    const requests: BotRequest[] = []
    const left: UnreadableEntry[] = []
    for (const value of this.unreadable.join({ requests: whole ? found : [] })
      .requests as unknown[]) {
      const request = this.parse(value)
      if (request) requests.push(request)
      else left.push({ list: 'requests', value })
    }
    if (this.stuck) return { requests, finish: () => Promise.resolve() }
    try {
      if (!whole) await this.unreadable.lose()
      const { finish } = await this.unreadable.settle(left)
      return { requests, finish }
    } catch (error) {
      this.stuck = true
      this.log('error', `Could not keep ${this.file}, so it is not written: ${String(error)}`)
      return { requests, finish: () => Promise.resolve() }
    }
  }

  private async dropFile(): Promise<void> {
    if (!this.stuck) await rm(this.file, { force: true })
    this.retryAgainst.clear()
  }

  /**
   * Saves the requests that changed and removes those deleted. While the database takes none, the
   * file holds every request in memory; false then.
   */
  async save(
    requests: readonly BotRequest[],
    removed: readonly string[] = [],
    deletions?: readonly HandoffDeletion[],
  ): Promise<boolean> {
    if (removed.length && this.stuck) {
      if (!this.deferImport) await this.records.saveRequests(requests)
      return false
    }
    const saved =
      !this.deferImport && (await this.records.saveRequests(requests, removed, deletions))
    if (!saved) {
      // Until commit the file may be the only copy of a completion. Keep it alongside new work.
      const keep = new Set(removed)
      const previous =
        this.inFile && keep.size
          ? (JSON.parse(await readFile(this.file, 'utf8')) as RequestsEnvelope).requests
          : []
      await this.writeFallback(
        requests,
        previous.filter(({ id }) => keep.has(id)),
      )
    } else {
      if (this.inFile) await this.dropFile()
      if (removed.length) await this.records.removeList('request_deletion', '')
    }
    this.inFile = !saved
    return saved
  }

  private async writeFallback(
    requests: readonly BotRequest[],
    retained: readonly BotRequest[],
  ): Promise<void> {
    for (const request of requests) {
      const digest = this.records.savedRequestDigest(request.id)
      if (!digest) continue
      if (this.records.isRequestSaved(request)) this.retryAgainst.delete(request.id)
      else this.retryAgainst.set(request.id, digest)
    }
    await this.writeFile([...requests, ...retained], Object.fromEntries(this.retryAgainst))
  }

  private async writeFile(
    requests: readonly BotRequest[],
    retryAgainst?: Record<string, string>,
  ): Promise<void> {
    if (this.stuck) return
    const payload: RequestsEnvelope = {
      version: 1,
      requests: requests.map(requestForStorage),
      retryAgainst,
    }
    await writeFileAtomic(this.file, `${JSON.stringify(payload)}\n`)
  }

  /**
   * Leaves the open and newest requests in the file, for a version from before the database. The
   * next start moves them back, so they also stand in for a database damaged by then.
   */
  async leaveForOlder(
    requests: readonly BotRequest[],
    pinned: ReadonlySet<string>,
    compact: (request: BotRequest, pinned: boolean) => BotRequest,
  ): Promise<void> {
    if (this.inFile) return
    const open = requests.filter(
      (item) => !BOT_TERMINAL_STATUSES.has(item.status) || pinned.has(item.id),
    )
    const ids = new Set(open.map((item) => item.id))
    const recent = (await this.records.recentRequests(OLDER_REQUESTS)).filter(
      (item) => !ids.has(item.id),
    )
    const kept = [...open, ...recent.slice(0, Math.max(0, OLDER_REQUESTS - open.length))]
    if (kept.length > 0) await this.writeFile(kept.map((r) => compact(r, pinned.has(r.id))))
  }

  readRequests(ids: readonly string[]): Promise<BotRequest[]> {
    return this.records.requests(ids)
  }

  readRequestsOfSession(sessionId: string): Promise<BotRequest[]> {
    return this.records.requestsOfSession(sessionId)
  }

  readRelated(ids: readonly string[]): Promise<BotRequest[]> {
    return this.records.relatedRequests(ids)
  }

  readRequestsOfThread(botId: string, threadId: string): Promise<BotRequest[]> {
    return this.records.requestsOfThread(botId, threadId)
  }

  readUnarchived(botId: string): Promise<BotRequest[]> {
    return this.records.unarchivedRequests(botId)
  }

  requestsToShow(ids: readonly string[]): Promise<BotRequest[]> {
    return this.records.requestsToShow(ids)
  }

  requestPage(
    botId: string,
    before: BotPageCursor | null,
    limit: number,
  ): Promise<{ requests: BotRequest[]; before: BotPageCursor | null } | null> {
    return this.records.requestPage(botId, before, limit)
  }

  forgetRequest(id: string): void {
    this.records.forgetRequest(id)
  }
}
