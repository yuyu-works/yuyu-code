// What the thread worker keeps of the Bots in a database of its own, and the calls the host makes
// on it. Rows carry their JSON as text: the host parses it with the readers its files use.

import type { BotPageCursor } from '@shared/bot-paging'

/** Lists the host holds whole and saves entry by entry. */
export type BotListKind =
  'chat' | 'channel_group' | 'channel_peer' | 'handoff_deletion' | 'request_deletion'

export interface BotListRow {
  id: string
  at: number
  json: string
}

/** A deleted request's links until the hand-off file records the deletion. */
export interface HandoffDeletion extends BotListRow {
  requestId: string
}

/** Where a request came from, which the host keeps at hand for every one. */
export interface BotRequestStart {
  id: string
  botId: string
  /** Null for the computer the Bot lives on. */
  hostId: string | null
  sessionId: string | null
  parentId: string | null
  sourceSessionId: string | null
  /** Whether it came through a channel or a webhook, from such work or from another computer. */
  outside: boolean
}

export interface BotRequestRow extends BotRequestStart {
  /** The conversation of a shared channel it answers: its plugin's key, else the thread. */
  threadId: string | null
  /** The task it is an attempt of. */
  taskId: string
  /** Still running or waiting for someone, so the host needs it whatever its age. */
  open: boolean
  archived: boolean
  createdAt: number
  updatedAt: number
  json: string
}

export interface BotWebhookCallRow {
  id: string
  botId: string
  webhookId: string
  at: number
  json: string
}

export type StoredRequest = Pick<BotRequestRow, 'id' | 'json'>

export interface BotRequestPage<T = StoredRequest> {
  rows: T[]
  before: BotPageCursor | null
}

/** A session a request ran in. */
export interface BotWorkSession {
  hostName?: string
  /** Null for the computer the Bot lives on. */
  hostId: string | null
  sessionId: string
  /** Whether it worked in the Bot's own folder rather than a project. */
  workspace: boolean
  projectName: string
}

export interface BotRecordCalls {
  /** Every list of a kind by its owner, each in the order its entries were added. */
  lists: {
    params: { kind: BotListKind }
    result: { owner: string; rows: BotListRow[] }[]
  }
  /** Adds or replaces entries of one list and removes others. */
  saveList: {
    params: { kind: BotListKind; owner: string; put: BotListRow[]; remove: string[] }
    result: null
  }
  removeList: { params: { kind: BotListKind; owner: string }; result: null }
  /**
   * The requests the host starts with: the newest `perBot` of each Bot, those since `since` and
   * every open one. `tails` says where each Bot with more goes on, and `starts` where the others
   * came from, the oldest first.
   */
  requestWindow: {
    params: { perBot: number; since: number }
    result: {
      rows: StoredRequest[]
      tails: Record<string, BotPageCursor>
      starts: BotRequestStart[]
    }
  }
  saveRequests: {
    params: { put: BotRequestRow[]; remove: string[]; deletions?: readonly HandoffDeletion[] }
    result: null
  }
  requests: { params: { ids: string[] }; result: StoredRequest[] }
  /** Those whose content does not say the id they have, as when it was cut short. */
  unnamedRequests: { params: Record<string, never>; result: StoredRequest[] }
  requestsOfSession: { params: { sessionId: string }; result: StoredRequest[] }
  /** Every attempt of the tasks these requests are of, and what ran in the same sessions. */
  relatedRequests: { params: { ids: string[] }; result: StoredRequest[] }
  /** The requests of a Bot still on its task list. */
  unarchivedRequests: { params: { botId: string }; result: StoredRequest[] }
  /** The requests of a channel's thread still on the task list. */
  requestsOfThread: { params: { botId: string; threadId: string }; result: StoredRequest[] }
  /** The newest requests of all Bots, for a copy an older version reads. */
  recentRequests: { params: { limit: number }; result: StoredRequest[] }
  requestPage: {
    params: { botId: string; before: BotPageCursor | null; limit: number }
    result: BotRequestPage
  }
  /** Where every request of a Bot ran, for what counts or removes all of them. */
  requestSessions: {
    params: { botId: string }
    result: (Omit<BotWorkSession, 'sessionId'> & { id: string; sessionId: string | null })[]
  }
  saveWebhookCalls: { params: { put: BotWebhookCallRow[] }; result: null }
  /** The newest `perEntry` calls of every webhook. */
  recentWebhookCalls: {
    params: { perEntry: number }
    result: { botId: string; json: string }[]
  }
  webhookCallPage: {
    params: { webhookId: string; before: BotPageCursor | null; limit: number }
    result: BotRequestPage<string>
  }
  webhookCall: { params: { webhookId: string; id: string }; result: string | null }
  removeWebhookCalls: { params: { webhookId: string }; result: null }
  /** Drops the chats, requests and webhook calls of a Bot that was deleted or moved away. */
  removeBot: { params: { botId: string }; result: null }
}

export type BotRecordCallName = keyof BotRecordCalls

export type BotRecordCall = {
  [K in BotRecordCallName]: { name: K; params: BotRecordCalls[K]['params'] }
}[BotRecordCallName]

/** Where the host's calls go: the thread worker, or a database in its own process in tests. */
export interface BotRecordStore {
  call<K extends BotRecordCallName>(
    name: K,
    params: BotRecordCalls[K]['params'],
  ): Promise<BotRecordCalls[K]['result']>
  /** Only for a store of its own; the thread worker closes with the threads. */
  close?(): Promise<void>
}
