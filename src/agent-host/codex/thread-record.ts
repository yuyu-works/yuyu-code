import type { PromptOptions, PromptResult, SessionOptions } from '../connection'
import type { MapperEffect } from '../session-updates'
import type { Settings } from './config'
import { CodexRolloutContextTracker } from './context-usage'
import type { ThreadMapper } from './mapper'
import type {
  AskForApproval,
  SkillMetadata,
  ThreadSettings,
  ThreadTokenUsage,
  TokenUsageBreakdown,
  TurnError,
} from './protocol'
import type { TurnPolicy } from './turn-policy'

export interface Prompting {
  botTurn?: PromptOptions['botTurn']
  turnId: string | null
  cancel: boolean
  /** Turn id for which `turn/interrupt` has already been dispatched for this prompt. */
  interruptedTurnId: string | null
  /** True when settled as cancelled before dispatching an outbound turn RPC. */
  cancelledBeforeDispatch: boolean
  /** yuyu: The rate limit the turn last met and goes on after, as another turn of Codex's. */
  limit?: {
    turnId: string
    error: TurnError
    /** What the turns up to it used. */
    usage: TokenUsageBreakdown | null
    /** Ends the wait for the next one, as Stop does; null once that started. */
    endWait: (() => void) | null
  }
  resolve(result: PromptResult): void
  reject(error: Error): void
}

interface Running {
  id: string
  usage: TokenUsageBreakdown | null
  error: TurnError | null
  /** yuyu: The rate limit it goes on after, until it does anything. */
  resumes: TurnError | null
}

export type ThreadEvent = 'turn' | 'active' | 'inactive'

export interface ThreadRecord {
  id: string
  /** The folder the session was opened in; null for a thread Kettu only saw. */
  cwd: string | null
  /** Original drive alias, rechecked for each internal launch. */
  launchCwd?: string
  /** Last open arguments kept so a closing thread can be re-resumed before retrying `turn/start`. */
  opened?: { cwd: string; options: SessionOptions }
  /** Extra directories outside `cwd` granted to this thread's writable sandbox. */
  additionalDirectories: string[]
  /** Whether history uses paginated item listing or legacy `thread/read` turns. */
  historyMode?: string
  settings: Settings
  /** The settings are the session's own, from its open, not a guess for a thread Kettu saw. */
  known: boolean
  /** Opened for Kettu itself and kept by nobody: an ephemeral thread. */
  hidden: boolean
  prompted: boolean
  mapper: ThreadMapper
  running: Running | null
  prompting: Prompting | null
  /** yuyu: How often its current request was tried again. */
  retries: number
  /** Turns already settled locally after a failed deferred interrupt, so late notifications are ignored. */
  abandonedTurnIds: Set<string>
  /** Active autonomous turn started by Codex without a Kettu prompt (for example, `/goal`). */
  agentTurnId: string | null
  /** MCP server names injected dynamically via per-thread config (not in `config.toml`). */
  dynamicMcpServers: ReadonlySet<string>
  /** The exact key of the built-in server injected into this thread, if any. */
  kettuMcpName: string | null
  /** The latest token use Codex reported. */
  usage: ThreadTokenUsage | null
  /** Disk path to the thread's rollout file when reported by app-server. */
  rolloutPath: string | null
  /** Incrementally tracks rollout items to align context usage with Codex compaction accounting. */
  contextTracker: CodexRolloutContextTracker
  /** Latest calibrated active context token count, or null when pending/unavailable. */
  calibratedContextTokens: number | null
  contextSyncInFlight: boolean
  contextSyncQueued: boolean
  /** The skills last read for this thread's folder; null until the first read completes. */
  skills: SkillMetadata[] | null
  /** Monotonic sequence for `skills/list` reads so an older response never overwrites a newer one. */
  skillsSeq: number
  /** The commands last sent to the session, as JSON. */
  commands: string | null
  /** The config last built or sent for the session, as JSON, to skip redundant config patches. */
  configKey: string | null
  /** A command that answers without a turn, while it runs. */
  command: AbortController | null
  /** Told of the thread's turns and status, while a goal waits for its turn. */
  watch: ((event: ThreadEvent) => void) | null
  /** The item of the plan the running turn proposed, which the user is asked about once it ends. */
  plan: string | null
  /** Deferred timer scheduled to present `plan` after the host closes the planning turn. */
  planProposeTimer: ReturnType<typeof setTimeout> | null
  /** The items of questions Codex asked without waiting, each asked of the user once. */
  asked: Set<string>
  /** Null between turns and when Codex started a turn without telling us its policy. */
  activeTurnPolicy: TurnPolicy | null
  /** Whether a Full access `approvalPolicy: 'never'` sync was deferred until the running turn ends. */
  deferredModeSync: boolean
  /**
   * True when Codex reported `approvalPolicy: 'never'` paired with a non-`dangerFullAccess`
   * sandbox (for example, enterprise or model auto-review constraints). In that state, Codex
   * rejects mutating MCP tool calls unless `approvalPolicy` falls back to `'on-request'`.
   */
  sandboxConstrained: boolean
  /** Latest turn id that finished with `status: 'completed'`, cleared once another turn begins. */
  lastCompletedTurnId: string | null
  /** True when the thread runs on a custom/third-party model provider rather than official OpenAI. */
  customProvider: boolean
  /** Model provider key reported by Codex for this thread (for example `'openai'` or `'kettu_<id>'`). */
  modelProvider: string | null
  /** Count of in-flight `thread/sample` requests on this thread. */
  sampling: number
  /** Tunable effort levels from a third-party provider model when absent from Codex's catalog. */
  customEffortLevels?: readonly string[]
  /** yuyu: The model Codex last said it has nothing on, which gets every MCP tool each time. */
  modelWithoutMetadata: string | null
  /**
   * True while this thread follows Codex's own resolved config (`~/.codex/config.toml`) instead of
   * an explicit Kettu mode override. While true, turns omit hardcoded permission overrides so
   * Codex's local config stays in effect.
   */
  followConfigPolicy: boolean
  /** Explicit wire `approvalPolicy` override for ephemeral read-only side-question forks. */
  approvalPolicyOverride: AskForApproval | null
  /** Latest resolved permission policy reported by Codex for this thread. */
  nativePolicy: Pick<ThreadSettings, 'approvalPolicy' | 'approvalsReviewer' | 'sandbox'> | null
  /** Out-of-order child turn effects buffered until this thread's parent is learned. */
  pendingChildTurnEffects: MapperEffect[]
  /** Normalized `<subagent_notification>` bodies sent by the host, used to suppress live echoes. */
  sentSubagentNotifications: string[]
  /** Normalized user text sent by the host on a subagent thread, used to suppress live echoes. */
  sentSubagentUserTexts: string[]
  /** True when Codex's `config.toml` explicitly sets `model_reasoning_summary` (so turns omit `summary`). */
  configuredReasoningSummary: boolean
  /** Effective `features.default_mode_request_user_input` applied when opening/resuming this thread. */
  defaultModeRequestUserInput: boolean
}

export function threadRecord(
  id: string,
  settings: Settings,
  fields: Pick<ThreadRecord, 'cwd' | 'known' | 'hidden' | 'prompted' | 'mapper'> & {
    additionalDirectories?: readonly string[]
  },
): ThreadRecord {
  return {
    id,
    settings,
    ...fields,
    additionalDirectories: [...(fields.additionalDirectories ?? [])],
    running: null,
    prompting: null,
    retries: 0,
    abandonedTurnIds: new Set(),
    agentTurnId: null,
    dynamicMcpServers: new Set(),
    kettuMcpName: null,
    usage: null,
    rolloutPath: null,
    contextTracker: new CodexRolloutContextTracker(),
    calibratedContextTokens: null,
    contextSyncInFlight: false,
    contextSyncQueued: false,
    skills: null,
    skillsSeq: 0,
    commands: null,
    configKey: null,
    command: null,
    watch: null,
    plan: null,
    planProposeTimer: null,
    asked: new Set(),
    activeTurnPolicy: null,
    deferredModeSync: false,
    sandboxConstrained: false,
    lastCompletedTurnId: null,
    customProvider: false,
    modelProvider: null,
    modelWithoutMetadata: null, // yuyu
    sampling: 0,
    followConfigPolicy: false,
    approvalPolicyOverride: null,
    nativePolicy: null,
    pendingChildTurnEffects: [],
    sentSubagentNotifications: [],
    sentSubagentUserTexts: [],
    configuredReasoningSummary: false,
    defaultModeRequestUserInput: true,
  }
}
