// The tasks that run through workflows, as each host reports them: their sidebar summaries, and the
// full view of each task a page or card has read. The host sends the full view on every change.

import { create } from 'zustand'
import type { HostParams, Project, SessionSummary } from '@shared/agent-host'
import { normalizeProjectPathKey, pathBelongsToProject } from '@shared/project-ownership'
import { isGloballyPinned } from '@shared/session-pin'
import {
  appendTaskNeedDraftAttachments,
  appendTaskStepDraftAttachments,
  clearTaskDrafts,
  clearTaskDraftVersions,
  clearTaskNeedDraft,
  clearTaskNeedDrafts,
  clearTaskStepDraft,
  getTaskStepDraft,
  getTaskStepDraftVersion,
  mergeTaskNeedDraftAttachments,
  mergeTaskStepDraftAttachments,
  pruneTaskNeedDrafts,
  removeTaskNeedDraftAttachment,
  removeTaskStepDraftAttachment,
  setTaskNeedDraftChoice,
  setTaskNeedDraftError,
  setTaskNeedDraftText,
  setTaskStepDraftAttachments,
  setTaskStepDraftError,
  setTaskStepDraftText,
  setTaskStepDraftVersion,
  taskNeedDraftKey,
  taskNeedKey,
  type ClearTaskStepDraftOptions,
  type TaskNeedDraftMap,
  type TaskStepDraftMap,
  type TaskStepDraftVersionMap,
} from '@shared/task-workbench'
import type { TaskStepSummary, TaskSummary, TaskView, TaskWorktreeRemoved } from '@shared/workflow'
import type { StepAttachmentDraft as SharedStepAttachmentDraft } from '@shared/workflow-step-attachments'
import {
  buildWorkflowStepRows,
  workflowInHistory,
  type WorkflowStepRow,
} from '@shared/workflow-step-rows'
import { errorCode, errorMessage, hostAt, learnTaskHost, taskHost } from '@renderer/lib/host'
import { sendOnce } from '@renderer/lib/send-once'
import { TASK_START_SCOPE } from '@shared/pending-send'
import { i18n } from '@renderer/lib/i18n'
import { tooOldForTask } from '@renderer/lib/older-host'
import { useSessionsStore } from './sessions'

export type TaskStepAttachmentDraft = SharedStepAttachmentDraft<File>

/** One press of retry or stop; what it holds is let go of by the same press alone. */
export interface StepAction {
  kind: 'retry' | 'cancel'
  hostId: string | null
}

interface TasksStore {
  summaries: Record<string, TaskSummary>
  views: Record<string, TaskView>
  /** The host each task runs on, null being this computer. */
  hosts: Record<string, string | null>
  /** Unsent step composer drafts keyed by `(taskId, stepId)`. */
  stepDrafts: TaskStepDraftMap<TaskStepAttachmentDraft>
  /** Monotonic per-`(taskId, stepId)` text edit versions for in-flight send/retrigger guards. */
  stepDraftVersions: TaskStepDraftVersionMap
  /** Unsent waiting card drafts (person input, review note, retry/breaker note) keyed by `(taskId, needKey)`. */
  needDrafts: TaskNeedDraftMap<TaskStepAttachmentDraft>
  /** Retries on their way by `stepActionKey`, and stops by task ID: a stop is of the whole task. */
  stepActions: Record<string, StepAction>
  /** This computer's list was read. */
  loaded: boolean
  /** Paired remote hosts whose task list load settled (succeeded or failed) since open. */
  remoteSettled: Record<string, true>
  /** Why this computer's list could not be read, until it is. */
  error: string | null
  /** The same for each paired host. */
  remoteErrors: Record<string, string>
  /** Reads the tasks of the host named, null being this computer. */
  load(hostId?: string | null): Promise<void>
  /** Reads a list that failed once more; it counts as not read until that settles. */
  reload(hostId: string | null): Promise<void>
  /** Reads one task in full, for its page. */
  read(taskId: string): Promise<TaskView>
  /**
   * Sends a request that answers with a task's view and takes the answer, unless the task changed
   * or was removed meanwhile. Resolves to the view to go on with.
   */
  request(hostId: string | null, send: () => Promise<TaskView>): Promise<TaskView>
  /** Takes a view the host pushed; a request's answer goes through `request`. */
  receive(view: TaskView, hostId: string | null): void
  removed(taskId: string): void
  /**
   * Starts a task on the host of its project. `onArrived` hears of a start that failed for want of
   * an answer and had arrived.
   */
  start(
    params: HostParams<'tasks.start'>,
    hostId: string | null,
    onArrived?: () => void,
  ): Promise<TaskView>
  setStepDraftText(taskId: string, stepId: string, text: string): void
  setStepDraftAttachments(
    taskId: string,
    stepId: string,
    attachments: readonly TaskStepAttachmentDraft[],
  ): void
  mergeStepDraftAttachments(
    taskId: string,
    stepId: string,
    updated: readonly TaskStepAttachmentDraft[],
  ): void
  appendStepDraftAttachments(
    taskId: string,
    stepId: string,
    incoming: readonly TaskStepAttachmentDraft[],
    maxAttachments: number,
  ): readonly TaskStepAttachmentDraft[]
  removeStepDraftAttachment(taskId: string, stepId: string, attachmentId: string): void
  setStepDraftError(taskId: string, stepId: string, error: string | null): void
  clearStepDraft(taskId: string, stepId: string, options?: ClearTaskStepDraftOptions): void
  seedNeedDraft(
    taskId: string,
    needKey: string,
    initial: {
      text: string
      choice: string | null
      attachments: readonly TaskStepAttachmentDraft[]
    },
  ): void
  setNeedDraftText(taskId: string, needKey: string, text: string): void
  setNeedDraftChoice(taskId: string, needKey: string, choice: string | null): void
  appendNeedDraftAttachments(
    taskId: string,
    needKey: string,
    incoming: readonly TaskStepAttachmentDraft[],
    maxAttachments: number,
  ): readonly TaskStepAttachmentDraft[]
  mergeNeedDraftAttachments(
    taskId: string,
    needKey: string,
    updated: readonly TaskStepAttachmentDraft[],
  ): void
  removeNeedDraftAttachment(taskId: string, needKey: string, attachmentId: string): void
  setNeedDraftError(taskId: string, needKey: string, error: string | null): void
  clearNeedDraft(taskId: string, needKey: string): void
}

// Older hosts can send a final running snapshot after the stop, even with the same timestamp.
function staleRunningTask(current: TaskSummary | undefined, next: TaskSummary): boolean {
  return (
    current?.status === 'cancelled' &&
    next.status === 'running' &&
    next.updatedAt <= current.updatedAt
  )
}

/** 轻量比对侧栏依赖的 TaskSummary 字段，摘要未变化时不换引用，避免侧栏整树无意义重绘。 */
function sameTaskSummary(a: TaskSummary | undefined, b: TaskSummary): boolean {
  if (!a) return false
  if (
    a.title !== b.title ||
    a.status !== b.status ||
    a.end !== b.end ||
    a.endedAt !== b.endedAt ||
    a.from?.sessionId !== b.from?.sessionId ||
    (a.from === null) !== (b.from === null) ||
    a.at !== b.at ||
    a.needsYou !== b.needsYou ||
    a.error !== b.error ||
    a.running !== b.running ||
    a.pinnedAt !== b.pinnedAt ||
    a.pinScope !== b.pinScope ||
    a.archivedAt !== b.archivedAt ||
    a.unread !== b.unread ||
    a.manualUnread !== b.manualUnread ||
    a.updatedAt !== b.updatedAt ||
    a.sendBackLimit !== b.sendBackLimit ||
    a.steps.length !== b.steps.length ||
    (a.edges?.length ?? -1) !== (b.edges?.length ?? -1) ||
    a.agents.length !== b.agents.length
  ) {
    return false
  }
  for (let i = 0; i < a.steps.length; i++) {
    const s1 = a.steps[i]!
    const s2 = b.steps[i]!
    if (
      s1.id !== s2.id ||
      s1.displayName !== s2.displayName ||
      s1.state !== s2.state ||
      s1.heldByUser !== s2.heldByUser ||
      s1.rounds !== s2.rounds ||
      s1.agentId !== s2.agentId ||
      s1.sessionId !== s2.sessionId ||
      s1.startedAt !== s2.startedAt ||
      s1.roundStartedAt !== s2.roundStartedAt ||
      s1.endedAt !== s2.endedAt ||
      s1.question !== s2.question
    ) {
      return false
    }
    const r1 = s1.roundSessions
    const r2 = s2.roundSessions
    if ((r1?.length ?? 0) !== (r2?.length ?? 0)) return false
    if (r1 && r2) {
      for (let j = 0; j < r1.length; j++) {
        const aRef = r1[j]!
        const bRef = r2[j]!
        if (
          aRef.roundId !== bRef.roundId ||
          aRef.n !== bRef.n ||
          aRef.sessionId !== bRef.sessionId ||
          aRef.agentId !== bRef.agentId ||
          aRef.hostId !== bRef.hostId
        ) {
          return false
        }
      }
    }
  }
  if (a.edges && b.edges) {
    for (let i = 0; i < a.edges.length; i++) {
      const e1 = a.edges[i]!
      const e2 = b.edges[i]!
      if (
        e1.from !== e2.from ||
        e1.outcome !== e2.outcome ||
        e1.label !== e2.label ||
        e1.end !== e2.end ||
        e1.back !== e2.back ||
        e1.taken !== e2.taken ||
        e1.limit !== e2.limit ||
        e1.to.length !== e2.to.length
      ) {
        return false
      }
      for (let j = 0; j < e1.to.length; j++) {
        if (e1.to[j] !== e2.to[j]) return false
      }
    }
  }
  for (let i = 0; i < a.agents.length; i++) {
    if (a.agents[i] !== b.agents[i]) return false
  }
  return true
}

/** The record without the key, the same one when it has none. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const rest = { ...record }
  delete rest[key]
  return rest
}

let nextStepDraftTextVersion = 1

interface PendingRequest {
  hostId: string | null
  /** The views when it was sent: one that differs since arrived while it was pending. */
  before: Record<string, TaskView>
  /** The tasks removed since. */
  removed: Set<string>
  /** The connection to its host ended since. */
  closed: boolean
}

/** The last read of each host's list: one an answer of an older read must not mark as failed. */
const latestLoads = new Map<string | null, PendingRequest>()

/** Requests in flight, so one that answers after a task was removed does not bring it back. */
const pendingRequests = new Set<PendingRequest>()

function trackRequest(hostId: string | null): PendingRequest {
  const { views } = useTasksStore.getState()
  const pending = { hostId, before: views, removed: new Set<string>(), closed: false }
  pendingRequests.add(pending)
  return pending
}

/** The view of the task that arrived from the same host while the request was pending, if any. */
function arrivedSince(
  { views, hosts }: Pick<TasksStore, 'views' | 'hosts'>,
  pending: PendingRequest,
  taskId: string,
): TaskView | undefined {
  const current = hosts[taskId] === pending.hostId ? views[taskId] : undefined
  return current !== pending.before[taskId] ? current : undefined
}

function receiveResponse(pending: PendingRequest, view: TaskView): TaskView {
  if (pending.closed || pending.removed.has(view.id)) return view
  const state = useTasksStore.getState()
  const arrived = arrivedSince(state, pending, view.id)
  // Archiving can keep updatedAt, so the view that arrived during a tie wins.
  if (arrived && arrived.updatedAt >= view.updatedAt) return arrived
  const summary = state.summaries[view.id]
  if (summary && staleRunningTask(summary, view)) {
    const current = state.views[view.id]
    if (current?.status === 'cancelled') return current
    // A list can report the stop first. Keep the history readable without reviving its needs.
    const history: TaskView = { ...view, ...summary, needs: [], waiting: [] }
    state.receive(history, pending.hostId)
    return history
  }
  state.receive(view, pending.hostId)
  return view
}

/** Keep the removal receipt even if a newer event invalidated its task snapshot. */
export async function requestWorktreeRemoval(
  hostId: string | null,
  send: () => Promise<TaskWorktreeRemoved>,
): Promise<TaskWorktreeRemoved> {
  const pending = trackRequest(hostId)
  try {
    const result = await send()
    if (
      result.taskRemoved ||
      pending.removed.has(result.task.id) ||
      pending.closed ||
      taskHost(result.task.id) !== hostId
    )
      return { ...result, taskRemoved: true }
    return { ...result, task: receiveResponse(pending, result.task) }
  } finally {
    pendingRequests.delete(pending)
  }
}

// Ordinary empty drafts are pruned by the shared helpers. A retry the user
// explicitly emptied must stay empty until the need is submitted or dismissed.
function editedNeedDrafts(
  state: TasksStore,
  taskId: string,
  needKey: string,
  needDrafts: TasksStore['needDrafts'],
): TasksStore | Pick<TasksStore, 'needDrafts'> {
  if (needDrafts === state.needDrafts) return state
  const key = taskNeedDraftKey(taskId, needKey)
  if (key && !needDrafts[key]) {
    const previous = state.needDrafts[key]
    if (previous && 'seeded' in previous && previous.seeded === true) {
      const empty = { text: '', choice: null, attachments: [], error: null, seeded: true }
      return { needDrafts: { ...needDrafts, [key]: empty } }
    }
  }
  return { needDrafts }
}

export const useTasksStore = create<TasksStore>()((set, get) => ({
  summaries: {},
  views: {},
  hosts: {},
  stepDrafts: {},
  stepDraftVersions: {},
  needDrafts: {},
  stepActions: {},
  loaded: false,
  remoteSettled: {},
  error: null,
  remoteErrors: {},
  async load(hostId = null) {
    const pending = trackRequest(hostId)
    latestLoads.set(hostId, pending)
    try {
      const list = await hostAt(hostId, 'tasks.list', undefined)
      if (pending.closed) return
      const listed = new Set(list.map((summary) => summary.id))
      const current = get()
      const missing = Object.keys(current.hosts).filter(
        (id) =>
          current.hosts[id] === hostId && !listed.has(id) && !arrivedSince(current, pending, id),
      )
      // Deleted on the host: a request still in flight must not bring one back.
      for (const other of pendingRequests) {
        if (other.hostId === hostId) for (const id of missing) other.removed.add(id)
      }
      set((state) => {
        const summaries = { ...state.summaries }
        const views = { ...state.views }
        const hosts = { ...state.hosts }
        let stepDrafts = state.stepDrafts
        let stepDraftVersions = state.stepDraftVersions
        let needDrafts = state.needDrafts
        for (const id of missing) {
          delete summaries[id]
          delete views[id]
          delete hosts[id]
          stepDrafts = clearTaskDrafts(stepDrafts, id)
          stepDraftVersions = clearTaskDraftVersions(stepDraftVersions, id)
          needDrafts = clearTaskNeedDrafts(needDrafts, id)
        }
        for (const summary of list) {
          if (pending.removed.has(summary.id) || staleRunningTask(summaries[summary.id], summary)) {
            continue
          }
          const arrived = arrivedSince(state, pending, summary.id)
          if (arrived && arrived.updatedAt >= summary.updatedAt) continue
          if (views[summary.id] && !sameTaskSummary(views[summary.id]!, summary))
            delete views[summary.id]
          summaries[summary.id] = summary
          hosts[summary.id] = hostId
          learnTaskHost(summary.id, hostId)
        }
        return hostId === null
          ? {
              summaries,
              views,
              hosts,
              stepDrafts,
              stepDraftVersions,
              needDrafts,
              loaded: true,
              error: null,
            }
          : {
              summaries,
              views,
              hosts,
              stepDrafts,
              stepDraftVersions,
              needDrafts,
              remoteSettled: state.remoteSettled[hostId]
                ? state.remoteSettled
                : { ...state.remoteSettled, [hostId]: true },
              remoteErrors: without(state.remoteErrors, hostId),
            }
      })
    } catch (error) {
      // The connection ended, or a later read says how the list is.
      if (pending.closed || latestLoads.get(hostId) !== pending) return
      if (hostId === null) {
        set({ loaded: true, error: errorMessage(error) })
      } else {
        // A Kettu too old to know tasks has none.
        const failed = errorCode(error) !== 'unknown_method'
        set((state) => ({
          remoteSettled: { ...state.remoteSettled, [hostId]: true },
          remoteErrors: failed
            ? { ...state.remoteErrors, [hostId]: errorMessage(error) }
            : without(state.remoteErrors, hostId),
        }))
      }
    } finally {
      pendingRequests.delete(pending)
    }
  },
  async reload(hostId) {
    if (hostId === null) set({ loaded: false, error: null })
    else {
      set((state) => ({
        remoteSettled: without(state.remoteSettled, hostId),
        remoteErrors: without(state.remoteErrors, hostId),
      }))
    }
    await get().load(hostId)
  },
  async read(taskId) {
    const hostId = taskHost(taskId)
    return get().request(hostId, () => hostAt(hostId, 'tasks.get', { taskId }))
  },
  async request(hostId, send) {
    const pending = trackRequest(hostId)
    try {
      const view = await send()
      return receiveResponse(pending, view)
    } catch (error) {
      throw tooOldForTask(error)
    } finally {
      pendingRequests.delete(pending)
    }
  },
  receive(view, hostId) {
    if (staleRunningTask(get().summaries[view.id], view)) return
    learnTaskHost(view.id, hostId)
    set((state) => {
      const summaryUnchanged = sameTaskSummary(state.summaries[view.id], view)
      const hostUnchanged = state.hosts[view.id] === hostId
      const activeNeedKeys =
        view.status === 'running' ? new Set(view.needs.map(taskNeedKey)) : new Set<string>()
      const needDrafts = pruneTaskNeedDrafts(state.needDrafts, view.id, activeNeedKeys)
      return {
        summaries: summaryUnchanged ? state.summaries : { ...state.summaries, [view.id]: view },
        views: { ...state.views, [view.id]: view },
        hosts: hostUnchanged ? state.hosts : { ...state.hosts, [view.id]: hostId },
        ...(needDrafts !== state.needDrafts ? { needDrafts } : {}),
      }
    })
  },
  removed(taskId) {
    for (const pending of pendingRequests) pending.removed.add(taskId)
    set((state) => {
      const summaries = { ...state.summaries }
      const views = { ...state.views }
      const hosts = { ...state.hosts }
      delete summaries[taskId]
      delete views[taskId]
      delete hosts[taskId]
      const stepDrafts = clearTaskDrafts(state.stepDrafts, taskId)
      const stepDraftVersions = clearTaskDraftVersions(state.stepDraftVersions, taskId)
      const needDrafts = clearTaskNeedDrafts(state.needDrafts, taskId)
      return { summaries, views, hosts, stepDrafts, stepDraftVersions, needDrafts }
    })
  },
  async start(params, hostId, onArrived) {
    const language = params.language ?? (i18n.language || undefined)
    const sent = language ? { ...params, language } : params
    return sendOnce({
      place: 'task-start',
      hostId,
      scope: TASK_START_SCOPE,
      sent: [hostId, sent],
      send: (requestId) =>
        get().request(hostId, () => hostAt(hostId, 'tasks.start', { ...sent, requestId })),
      onArrived,
    })
  },
  setStepDraftText(taskId, stepId, text) {
    set((state) => {
      const stepDrafts = setTaskStepDraftText(state.stepDrafts, taskId, stepId, text)
      if (stepDrafts === state.stepDrafts) return state
      const stepDraftVersions = setTaskStepDraftVersion(
        state.stepDraftVersions,
        taskId,
        stepId,
        nextStepDraftTextVersion++,
      )
      return { stepDrafts, stepDraftVersions }
    })
  },
  setStepDraftAttachments(taskId, stepId, attachments) {
    set((state) => {
      const stepDrafts = setTaskStepDraftAttachments(state.stepDrafts, taskId, stepId, attachments)
      return stepDrafts === state.stepDrafts ? state : { stepDrafts }
    })
  },
  mergeStepDraftAttachments(taskId, stepId, updated) {
    set((state) => {
      const stepDrafts = mergeTaskStepDraftAttachments(state.stepDrafts, taskId, stepId, updated)
      return stepDrafts === state.stepDrafts ? state : { stepDrafts }
    })
  },
  appendStepDraftAttachments(taskId, stepId, incoming, maxAttachments) {
    let overflow: readonly TaskStepAttachmentDraft[] = []
    set((state) => {
      const result = appendTaskStepDraftAttachments(
        state.stepDrafts,
        taskId,
        stepId,
        incoming,
        maxAttachments,
      )
      overflow = result.overflow
      return result.drafts === state.stepDrafts ? state : { stepDrafts: result.drafts }
    })
    return overflow
  },
  removeStepDraftAttachment(taskId, stepId, attachmentId) {
    set((state) => {
      const stepDrafts = removeTaskStepDraftAttachment(
        state.stepDrafts,
        taskId,
        stepId,
        attachmentId,
      )
      return stepDrafts === state.stepDrafts ? state : { stepDrafts }
    })
  },
  setStepDraftError(taskId, stepId, error) {
    set((state) => {
      const stepDrafts = setTaskStepDraftError(state.stepDrafts, taskId, stepId, error)
      return stepDrafts === state.stepDrafts ? state : { stepDrafts }
    })
  },
  clearStepDraft(taskId, stepId, options) {
    set((state) => {
      const currentTextVersion = getTaskStepDraftVersion(state.stepDraftVersions, taskId, stepId)
      const resolvedOptions: ClearTaskStepDraftOptions | undefined =
        options && options.onlyIfTextVersion !== undefined
          ? { ...options, currentTextVersion }
          : options
      const prevText = getTaskStepDraft(state.stepDrafts, taskId, stepId).text
      const stepDrafts = clearTaskStepDraft(state.stepDrafts, taskId, stepId, resolvedOptions)
      if (stepDrafts === state.stepDrafts) return state
      const nextText = getTaskStepDraft(stepDrafts, taskId, stepId).text
      if (nextText === prevText) return { stepDrafts }
      const stepDraftVersions = setTaskStepDraftVersion(
        state.stepDraftVersions,
        taskId,
        stepId,
        nextStepDraftTextVersion++,
      )
      return { stepDrafts, stepDraftVersions }
    })
  },
  seedNeedDraft(taskId, needKey, initial) {
    set((state) => {
      const key = taskNeedDraftKey(taskId, needKey)
      if (!key || state.needDrafts[key]) return state
      const draft = {
        ...initial,
        attachments: [...initial.attachments],
        error: null,
        seeded: true,
      }
      return { needDrafts: { ...state.needDrafts, [key]: draft } }
    })
  },
  setNeedDraftText(taskId, needKey, text) {
    set((state) => {
      const needDrafts = setTaskNeedDraftText(state.needDrafts, taskId, needKey, text)
      return editedNeedDrafts(state, taskId, needKey, needDrafts)
    })
  },
  setNeedDraftChoice(taskId, needKey, choice) {
    set((state) => {
      const needDrafts = setTaskNeedDraftChoice(state.needDrafts, taskId, needKey, choice)
      return editedNeedDrafts(state, taskId, needKey, needDrafts)
    })
  },
  appendNeedDraftAttachments(taskId, needKey, incoming, maxAttachments) {
    let overflow: readonly TaskStepAttachmentDraft[] = []
    set((state) => {
      const result = appendTaskNeedDraftAttachments(
        state.needDrafts,
        taskId,
        needKey,
        incoming,
        maxAttachments,
      )
      overflow = result.overflow
      return result.drafts === state.needDrafts ? state : { needDrafts: result.drafts }
    })
    return overflow
  },
  mergeNeedDraftAttachments(taskId, needKey, updated) {
    set((state) => {
      const needDrafts = mergeTaskNeedDraftAttachments(state.needDrafts, taskId, needKey, updated)
      return editedNeedDrafts(state, taskId, needKey, needDrafts)
    })
  },
  removeNeedDraftAttachment(taskId, needKey, attachmentId) {
    set((state) => {
      const needDrafts = removeTaskNeedDraftAttachment(
        state.needDrafts,
        taskId,
        needKey,
        attachmentId,
      )
      return editedNeedDrafts(state, taskId, needKey, needDrafts)
    })
  },
  setNeedDraftError(taskId, needKey, error) {
    set((state) => {
      const needDrafts = setTaskNeedDraftError(state.needDrafts, taskId, needKey, error)
      return editedNeedDrafts(state, taskId, needKey, needDrafts)
    })
  },
  clearNeedDraft(taskId, needKey) {
    set((state) => {
      const needDrafts = clearTaskNeedDraft(state.needDrafts, taskId, needKey)
      return needDrafts === state.needDrafts ? state : { needDrafts }
    })
  },
}))

/** A step that began another round or moved to another session is not the one that was pressed. */
export function stepActionKey(
  taskId: string,
  step: Pick<TaskStepSummary, 'id' | 'rounds' | 'sessionId'>,
): string {
  return JSON.stringify([taskId, step.id, step.rounds, step.sessionId])
}

export function beginStepAction(key: string, kind: StepAction['kind'], taskId: string): StepAction {
  const action: StepAction = { kind, hostId: taskHost(taskId) }
  useTasksStore.setState((state) => ({ stepActions: { ...state.stepActions, [key]: action } }))
  return action
}

/** Whether the press still holds its step: a disconnect lets go of it. */
export function stepActionHeld(key: string, action: StepAction): boolean {
  return useTasksStore.getState().stepActions[key] === action
}

export function endStepAction(key: string, action: StepAction): void {
  if (!stepActionHeld(key, action)) return
  useTasksStore.setState((state) => ({ stepActions: without(state.stepActions, key) }))
}

/** Runs a stop of the whole workflow unless one is on its way; `held` tells whether it still is. */
export async function stopTaskOnce(
  taskId: string,
  stop: (held: () => boolean) => Promise<unknown>,
): Promise<boolean> {
  if (useTasksStore.getState().stepActions[taskId]) return false
  const action = beginStepAction(taskId, 'cancel', taskId)
  try {
    await stop(() => stepActionHeld(taskId, action))
    return true
  } finally {
    endStepAction(taskId, action)
  }
}

/** Whether a stop of this workflow is on its way, wherever it was asked. */
export function useTaskStopping(taskId: string): boolean {
  return useTasksStore((s) => taskId in s.stepActions)
}

// A workflow that is seen to have stopped has no stop left to wait for.
useTasksStore.subscribe(({ stepActions, summaries }, before) => {
  if (summaries === before.summaries) return
  for (const [taskId, action] of Object.entries(stepActions)) {
    const task = summaries[taskId]
    if (task && task.status !== 'running') endStepAction(taskId, action)
  }
})

/** A connection to another host opened: its tasks are read again. */
export function tasksHostOpened(hostId: string): void {
  void useTasksStore.getState().load(hostId)
}

/** Keep the last snapshot on disconnect. Forget it when the computer is removed. */
export function tasksHostClosed(hostId: string, retain = false): void {
  for (const pending of pendingRequests) {
    if (pending.hostId === hostId) pending.closed = true
  }
  useTasksStore.setState((state) => {
    const summaries = { ...state.summaries }
    const views = { ...state.views }
    const hosts = { ...state.hosts }
    for (const [id, on] of Object.entries(state.hosts)) {
      if (on !== hostId || retain) continue
      delete summaries[id]
      delete views[id]
      delete hosts[id]
    }
    return {
      summaries,
      views,
      hosts,
      stepActions: Object.fromEntries(
        Object.entries(state.stepActions).filter(([, action]) => action.hostId !== hostId),
      ),
      remoteSettled: without(state.remoteSettled, hostId),
      remoteErrors: without(state.remoteErrors, hostId),
    }
  })
}

/** The task a step's session works for, from its summary. */
export function stepTask(taskId: string | undefined | null): TaskSummary | undefined {
  return taskId ? useTasksStore.getState().summaries[taskId] : undefined
}

export { buildSidebarRows } from '@shared/sidebar-rows'

/** The tasks a project's group lists: neither globally/host pinned nor archived, the latest first. */
export function listedTasks(
  summaries: Record<string, TaskSummary>,
  projectPath: string | readonly string[],
): TaskSummary[] {
  let matches: (task: TaskSummary) => boolean
  if (typeof projectPath === 'string') {
    const targetKey = normalizeProjectPathKey(projectPath)
    matches = (task) => normalizeProjectPathKey(task.projectPath) === targetKey
  } else {
    const targetKeys = new Set(projectPath.map(normalizeProjectPathKey))
    matches = (task) => targetKeys.has(normalizeProjectPathKey(task.projectPath))
  }
  const sessions = useSessionsStore.getState().byId
  return Object.values(summaries)
    .filter(
      (task) =>
        matches(task) &&
        !isGloballyPinned(task) &&
        !task.archivedAt &&
        !workflowInHistory(task, task.from ? sessions[task.from.sessionId] : undefined),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * The tasks belonging to `project` under primary-path precedence: neither globally/host pinned
 * nor archived, excluding tasks whose `projectPath` belongs to another project's primary path.
 */
export function listedProjectTasks(
  summaries: Record<string, TaskSummary>,
  project: Pick<Project, 'path' | 'folders'>,
  allProjects?: readonly Pick<Project, 'path' | 'folders'>[],
): TaskSummary[] {
  return Object.values(summaries)
    .filter(
      (task) =>
        !isGloballyPinned(task) &&
        !task.archivedAt &&
        pathBelongsToProject(task.projectPath, project, allProjects),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The globally or computer-pinned tasks across the projects, in the order they were pinned. */
export function pinnedTasks(summaries: Record<string, TaskSummary>): TaskSummary[] {
  const sessions = useSessionsStore.getState().byId
  return Object.values(summaries)
    .filter(
      (task) =>
        isGloballyPinned(task) &&
        !task.archivedAt &&
        !workflowInHistory(task, task.from ? sessions[task.from.sessionId] : undefined),
    )
    .sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0))
}

export { taskFrom } from '@shared/workflow-step-rows'

/** The tasks that wait for the person or are stuck, the latest first. */
export function needingTasks(summaries: Record<string, TaskSummary>): TaskSummary[] {
  return Object.values(summaries)
    .filter((task) => !task.archivedAt && task.status === 'running' && task.needsYou)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** A started step under its task's row: its session's id, or the step's own for a person's step. */
export type StepRow = WorkflowStepRow

/** The steps that started (including distinct historical round sessions), in order under their task. */
export function startedSteps(task: TaskSummary): StepRow[] {
  return buildWorkflowStepRows(task)
}

/** Whether a task's row shows its steps: as the user left it, else while the session of one is in front. */
export function taskExpanded(
  view: {
    main: { kind: string; sessionId?: string }
    expandedParents: Record<string, boolean>
  },
  taskId: string,
  byId: Record<string, SessionSummary>,
): boolean {
  const { kind, sessionId } = view.main
  return (
    view.expandedParents[taskId] ??
    (kind === 'session' && !!sessionId && byId[sessionId]?.task?.taskId === taskId)
  )
}

/**
 * Reads the summaries of a task's step sessions into the session list, which leaves them out, so
 * their rows show their state and open them.
 */
export async function loadTaskSessions(taskId: string): Promise<void> {
  const summaries = await hostAt(taskHost(taskId), 'tasks.sessions', { taskId })
  const store = useSessionsStore.getState()
  for (const summary of summaries) store.upsert(summary)
}
