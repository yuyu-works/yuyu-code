// Core domain models mirroring Kettu for iOS (Hosts, Sessions, Threads, Approvals, Questions, Diffs, Usage, Bots).

import type { GitHubRepoSlug } from './GitFilesModels';
import type { SessionComputerUseState } from './ComputerUseState';
import type { StillRunning } from './SessionWork';
import type { EmptyReply } from './EmptyReply';
import type { HostSignal } from '../protocol/HostLink';
import type { HostRelayRoutePreference } from '../protocol/ProtocolTypes';
import type { HostMessage, NoticeMessages, PermissionRuleMeta } from '../yuyu/HostMessage';
import { YUYU_BRANCH_PREFIX } from '../yuyu/YuyuBrand';
import type { ExtensionChangeEntry } from './ExtensionChangeModels';
import type { BotChangeEntry, BotDispatchEntry, BotHandoffEntry, BotSessionRef } from './BotModels';
import type {
  BotChannelReplyEntry,
  BotDeliveryEntry,
  BotEventEntry,
  BotNoticeEntry,
  BotReceiptEntry,
  BotSshAccessEntry,
  BotTargetAccessEntry,
  BotWorkRequestEntry,
} from './BotModelsV2';
import type {
  AnsweredField,
  AskedElicitation,
  ControlAskEntry,
  ControlNoteEntry,
  DecisionEntry,
  DeviceAccessEntry,
  FileAccessEntry,
  FromDevice,
  FromYuyuEvent,
  GenUiEntry,
  HostRequestEntry,
  MarketPublishEntry,
  McpChangeEntry,
  MemoryWriteEntry,
  PendingElicitation,
  PendingPlan,
  PluginDenialEntry,
  ProblemReportEntry,
  ProjectHooksEntry,
  ProjectMcpEntry,
  RemoteDelegationEntry,
  SettingsChangeEntry,
  SurfaceAccessEntry,
  SwarmReceiptEntry,
} from './ThreadRequestModels';
import type { FromHandoff } from './PersonalAgentModels';
import type { PullRequestRef, SessionTaskRef, TaskDeliveryEntry } from './WorkflowModels';
import type { RoutineChangeEntry, RoutineRef } from './RoutineModels';
import type { SshAccessEntry, SshAlertEntry, SshExecEntry } from './SshSessionModels';
import type { PinScope } from './PinModels';
import type { ProjectIcon } from './ProjectIcon';
import type { PendingSessionProvider, SessionProviderView } from './HostAdminModels';
import type { WorktreeKeptRepository, WorktreeSavedCommits } from './WorktreeRemoval';

export type HostConnectionKind = 'direct' | 'relay' | 'offline';
export type HostPlatform = 'darwin' | 'linux' | 'win32';

export interface HostSummary {
  id: string;
  name: string;
  platform: HostPlatform;
  version: string;
  connection: HostConnectionKind;
  signal?: HostSignal;
  connectionReason?: string;
  restoredAt?: number;
  latencyMs: number | null;
  relayRegion?: string;
  /** The relay origin the current connection goes through, for the connection settings screen. */
  relayOrigin?: string;
  /** Whether the current relay connection goes through an owner-hosted relay (single source of truth). */
  relayIsOwn?: boolean;
  /** Per-host relay route preference (`auto` | `own` | `official`), defaulting to `auto`. */
  relayPreference?: HostRelayRoutePreference;
  addresses: string[];
  activeSessions: number;
  needsYouCount: number;
  cpuPercent?: number;
  memoryPercent?: number;
  terminalAllowed?: boolean;
  pushSupported?: boolean;
  loadSupported?: boolean;
  personalAgentSupported?: boolean;
  queueReorderSupported?: boolean;
  cloudEnabled?: boolean;
  pairedAt: number;
}

export interface AgentCapabilities {
  reports?: boolean;
  listSessions?: boolean;
  rewind?: boolean;
  rewindFiles?: boolean;
  steering?: boolean;
  forkSession?: boolean;
  forkAtMessage?: boolean;
  mcpHttp?: boolean;
}

export interface PlanProgressStep {
  index: number;
  text: string;
}

export interface PlanProgress {
  done: number;
  total: number;
  current?: PlanProgressStep;
  lastCompleted?: PlanProgressStep;
}

export interface LastTurnLimit {
  window: string;
  label: string;
  account: string;
  resetsAt?: number;
}

export interface LastTurnInfo {
  reason: string;
  cancelledByUser?: boolean;
  endedAt: number;
  workedMs?: number;
  changedFiles?: number;
  summary?: string;
  exitCode?: number;
  error?: string;
  rateLimited?: boolean;
  switchAgentNoticeId?: string;
  continuesAt?: number | null;
  limit?: LastTurnLimit;
}

export interface BotWorkBackup {
  agentId: string;
  name: string;
  options: Record<string, string | boolean>;
}

export interface RetrySwitchAgentParams {
  agentId: string;
  options?: Record<string, string | boolean>;
  provider?: SessionProviderView | null;
  summarize?: boolean;
  language?: string;
}

export type SessionSort = 'activity' | 'created' | 'name' | 'custom' | 'pin';

export type SessionSortGroupKind = 'project' | 'no_project' | 'pinned';

export interface SessionSortGroup {
  kind: SessionSortGroupKind;
  projectPath?: string;
}

export interface ProjectRepository {
  path: string;
  name: string;
  source: string;
  git: boolean;
  missing?: boolean;
}

export interface Project {
  path: string;
  name: string;
  customName?: boolean;
  icon?: ProjectIcon;
  folders?: string[];
  missing: boolean;
  lastOpenedAt: number;
  pinnedAt?: number;
  pinScope?: 'sidebar';
  archivedAt?: number;
  order?: number;
  movable: boolean;
  sessionSort?: SessionSort;
  sessionOrder?: string[];
  repositories?: ProjectRepository[];
  /** Found repositories left out by the user, relative to `path`. */
  ignoreRepositories?: string[];
  /** Where its new sessions work, `local` or `worktree`; undefined follows the computer's setting. */
  worktreeDefault?: string;
  isRepository: boolean;
}

export interface NoProject {
  pinnedAt?: number;
  pinScope?: 'sidebar';
  sidebarPins?: boolean;
  sessionSort?: SessionSort;
  sessionOrder?: string[];
  pinnedSessionSort?: SessionSort;
  pinnedSessionOrder?: string[];
  pinnedProjectOrder?: string[];
  pinnedBotOrder?: string[];
  pinnedProjectSort?: 'custom' | 'activity' | 'name';
}

export const DEFAULT_WORKTREE_BRANCH_TEMPLATE: string = `${YUYU_BRANCH_PREFIX}/{slug}`;

export interface ProjectWorktreeSettings {
  branchTemplate: string;
  copy: string[];
  setup: string | null;
  waitForSetup: boolean;
}

export interface ImportableSession {
  acpSessionId: string;
  title?: string;
  updatedAt?: string;
  updatedTime?: number;
  imported: boolean;
  cache?: SessionPromptCache;
  held?: boolean;
}

export interface ImportableSessions {
  sessions: ImportableSession[];
  nextCursor?: string;
}

export interface RunningWork {
  sessionId: string;
  agentId: string;
  title?: string;
  turn: boolean;
  waiting: number;
  commands: string[];
  tasks: string[];
  subagents: string[];
  scheduled: number;
  unnamed: boolean;
}

export interface GitHubStarState {
  gh?: boolean;
  ghInstalled?: boolean;
  ghAccount?: string;
  starred?: boolean;
  dismissed?: boolean;
  opened?: boolean;
  checkedAt?: number;
}

/** `background`: it replied, or holds its turn open, and waits on background tasks. */
export type SessionPhase = 'needs_you' | 'running' | 'background' | 'idle' | 'error';
export type SessionStatus = 'starting' | 'auth_required' | 'ready' | 'running' | 'awaiting_permission' | 'failed' | 'closed';
export type PermissionMode = 'default' | 'accept_edits' | 'plan' | 'auto';
export type EffortLevel = 'low' | 'medium' | 'high' | 'max';

export interface DiffStat {
  added: number;
  removed: number;
  files: number;
}

export interface SessionPullRequest {
  url: string;
  owner: string;
  repo: string;
  number: number;
  state?: string;
  failing: boolean;
}

export interface WorktreeFailure {
  stage: string;
  exitCode?: number;
  timedOut?: boolean;
  message: string;
}

export interface SessionWorktree {
  path: string;
  branch: string;
  base: string;
  baseOid: string;
  state: string;
  failure?: WorktreeFailure;
  externalWorktree?: boolean;
  /** The repositories the last removal left on disk, and why. */
  kept?: WorktreeKeptRepository[];
  /** The commits its removal left no branch for, until the host restarts; absent from older hosts. */
  saved?: WorktreeSavedCommits[];
}

export interface SessionViewer {
  kind: string;
  id?: string;
  name?: string;
}

export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'stopped' | 'other';

export interface BackgroundTaskSchedule {
  mode: string;
}

export interface BackgroundTask {
  id: string;
  kind: string;
  title: string;
  command?: string;
  status: BackgroundTaskStatus;
  daemon?: boolean;
  schedule?: BackgroundTaskSchedule;
  startedAt: number;
  endedAt?: number;
  summary?: string;
}

export interface SideChatStep {
  kind: string;
  title: string;
}

export interface SideChatSawCopy {
  turns: number;
  total: number;
  first: boolean;
  bytes: number;
}

export interface SideChatSaw {
  source: string;
  compacted: number;
  copy?: SideChatSawCopy;
  fellBackFrom?: string;
}

export type SideChatEntryStatus = 'answering' | 'answered' | 'failed' | 'stopped' | 'other';

export interface SideChatEntry {
  id: string;
  question: string;
  quote?: string;
  agentId: string;
  route: string;
  status: SideChatEntryStatus;
  answer: string;
  steps: SideChatStep[];
  saw?: SideChatSaw;
  error?: string;
  askedAt: number;
  answeredAt?: number;
}

export interface SideChatView {
  route: string;
  answerAgent?: string;
  entries: SideChatEntry[];
}

export interface SideChatAgent {
  agentId: string;
  name: string;
}

export interface GitPanelChanges {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  insertions: number;
  deletions: number;
}

export interface GitPanelStatus {
  github?: GitHubRepoSlug;
  projectPath: string;
  hasRepo: boolean;
  branch?: string;
  headOid?: string;
  changeCount: number;
  changes: GitPanelChanges;
}

export type SessionOrigin = 'user' | 'subagent' | 'routine' | 'task' | 'bot_main' | 'bot_work' | 'unknown';

/** The current call, when a computer reports activity before the request arrives. */
export interface SessionActivity {
  title: string;
  detail: string;
  toolKind: string;
}

export interface SessionAutoArchived {
  at: number;
  inboxItemId?: string;
}

export function parseSessionAutoArchived(raw: Object | null | undefined): SessionAutoArchived | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const marker = raw as Record<string, Object>;
  if (typeof marker.at !== 'number' || !Number.isFinite(marker.at)) return undefined;
  const result: SessionAutoArchived = { at: marker.at };
  if (typeof marker.inboxItemId === 'string') result.inboxItemId = marker.inboxItemId;
  return result;
}

export interface SessionSummary {
  autoArchived?: SessionAutoArchived;
  id: string;
  hostId: string;
  hostName: string;
  title: string;
  rawTitle?: string;
  projectName: string;
  projectPath: string;
  scratch?: boolean;
  branch?: string;
  agentId: string;
  agentName: string;
  model: string;
  effort: EffortLevel;
  permissionMode: PermissionMode;
  phase: SessionPhase;
  status?: SessionStatus;
  attention?: string;
  needsYouReason?: string;
  pendingRequestCount: number;
  activity?: SessionActivity;
  contextPercent: number;
  cache?: SessionPromptCache;
  diffStat?: DiffStat;
  createdAt?: number;
  updatedAt: number;
  // When the current turn started running; feeds the Overview timeline bars and elapsed time.
  startedAt?: number;
  unread: boolean;
  pinned?: boolean;
  pinnedAt?: number;
  pinScope?: PinScope;
  parentId?: string;
  acpSessionId?: string;
  prs?: SessionPullRequest[];
  worktree?: SessionWorktree;
  origin?: SessionOrigin;
  description?: string;
  subagentCanCancel?: boolean;
  task?: SessionTaskRef;
  routine?: RoutineRef;
  pr?: PullRequestRef;
  lastTurnReason?: string;
  lastTurn?: LastTurnInfo;
  /** True while its running turn only waits on background work. */
  waitsOnBackground?: boolean;
  /** Whether background work is running; absent from hosts too old to tell. */
  backgroundWork?: boolean;
  /** How many background tasks it waits on, scheduled wake-ups left out; absent when it waits on none or nobody can count them. */
  backgroundTasks?: number;
  /** How many sub-agents the host reports are still running under this session. */
  stillRunningSubagents?: number;
  /** Raw counts also cover scheduled and unnamed work after a reply. */
  stillRunning?: StillRunning | null;
  /** A restart, an update or a crash cut its running turn off. */
  interrupted?: boolean;
  plan?: PlanProgress;
  bot?: BotSessionRef;
  canRetryBotWorkWithAgent?: boolean;
  supportsTargetedRetry?: boolean;
  botWorkBackup?: BotWorkBackup;
  archivedAt?: number;
  prepared?: boolean;
  mcpChanged?: string[];
  provider?: SessionProviderView | null;
  pendingProvider?: PendingSessionProvider | null;
  computer?: SessionComputerUseState | null;
}

export type DiffLineKind = 'context' | 'add' | 'remove' | 'hunk';

export interface DiffLine {
  kind: DiffLineKind;
  oldLine?: number;
  newLine?: number;
  text: string;
  noNewline?: boolean;
}

export interface DiffFile {
  path: string;
  added: number;
  removed: number;
  lines: DiffLine[];
}

/** Kettu-synthesized option id for session-scoped "Always allow in this session". */
export const KETTU_ALLOW_SESSION_OPTION_ID: string = '__kettu_allow_session__';

/** Read-only actions in the current workflow step. */
export const KETTU_ALLOW_READ_ONLY_OPTION_ID: string = '__kettu_allow_read_only__';

/** Kettu-synthesized option id for Bot-scoped persistent MCP tool authorization ("Always allow for this Bot"). */
export const KETTU_ALLOW_BOT_MCP_OPTION_ID: string = '__kettu_allow_bot_mcp__';

export interface PermissionOption {
  optionId: string;
  label: string;
  kind?: string;
  tone: 'primary' | 'secondary' | 'danger';
  description?: string;
  preferred?: boolean;
  takesNote?: boolean;
  /** What an option that is remembered covers; permissionRuleText words it. */
  ruleMeta?: PermissionRuleMeta;
  labelMessage?: HostMessage;
  descriptionMessage?: HostMessage;
}

export type PermissionRisk = 'safe' | 'risky' | 'destructive';

/** A text of a request, with the access it lists from a computer that says so. */
export interface RequestText {
  text: string;
  access?: HostMessage[];
}

/** An MCP server's tool, as the computer resolved it for a permission request. */
export interface McpToolRef {
  server: string;
  tool: string;
}

export interface PermissionRequest {
  /** Any clipped content or locations must be reviewed on the computer. */
  clippedDetails?: string[];
  /** The user's rules require a separate review for this call. */
  mustAsk?: boolean;
  requestId: string;
  sessionId: string;
  actionKind: 'execute' | 'edit' | 'review';
  toolKind?: ToolKind;
  title: string;
  /** Of a title the computer itself wrote; an agent's own has none. */
  titleMessage?: HostMessage;
  /** The command exactly as the computer sent it; undefined when it sent none. */
  command?: string;
  /** Additional execution input, such as a directory or environment, beyond the displayed command. */
  commandInput?: string;
  commandPreview?: string;
  filePath?: string;
  /** Every path of the call. */
  locationPaths?: string[];
  mcpTool?: McpToolRef;
  /** Host-resolved display identity only. It cannot identify a lasting grant. */
  displayMcpTool?: McpToolRef;
  rawInput?: string;
  /** Stands for an input the computer left out as too long. */
  rawInputDigest?: ToolInputDigest;
  /** The agent's own words about the call, never what it does. */
  description?: string;
  questionText?: string;
  /** Prompt details that the compact permission model would otherwise discard. */
  hasPromptDetails?: boolean;
  summary: string;
  risk?: PermissionRisk;
  risky?: boolean;
  reason?: string;
  texts?: RequestText[];
  hasOtherContent?: boolean;
  diff?: DiffFile;
  diffs?: DiffFile[];
  toolOutput?: string;
  toolStatus?: ToolStatus;
  plan?: PendingPlan;
  planVersion?: number;
  elicitation?: PendingElicitation;
  askedElicitation?: AskedElicitation;
  options: PermissionOption[];
  /** The options are answers of their own, such as a question's choices or a plan's, not the four of a permission. */
  ownAnswers?: boolean;
  resolvedOptionId?: string;
  resultKind?: string;
  resultLabel?: string;
  resultMessage?: HostMessage;
  answeredNote?: string;
  answeredDevice?: FromDevice;
  answeredFields?: AnsweredField[];
}

export interface QuestionChoice {
  id: string;
  label: string;
  description?: string;
}

export interface QuestionPrompt {
  header?: string;
  prompt: string;
  multiSelect: boolean;
  choices: QuestionChoice[];
  allowsText?: boolean;
  secret?: boolean;
}

export interface QuestionAnswer {
  question: number;
  choices: number[];
  text?: string;
}

export interface QuestionResult {
  question: string;
  answer?: string;
  answered: boolean;
  secret?: boolean;
}

/** Why a question ended without an answer. */
export type QuestionEnd = 'cancelled' | 'interrupted' | 'replaced';

export interface AgentQuestion extends QuestionPrompt {
  requestId: string;
  sessionId: string;
  title?: string;
  selectedIds: string[];
  customAnswer?: string;
  submitted: boolean;
  prompts?: QuestionPrompt[];
  answeredQuestions?: QuestionResult[];
  answeredDevice?: FromDevice;
  resultKind?: string;
  /** Set only on a question that ended without an answer, when the computer says why. */
  questionEnd?: QuestionEnd;
}

export type ToolStatus = 'running' | 'pending' | 'done' | 'error' | 'cancelled';
export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other';

export interface ImageBlobRef {
  hash: string;
  mimeType: string;
  /** The small picture its message carries, shown until the original is here. */
  thumb?: string;
}

export interface ToolInputDigest {
  size: number;
  lines: number;
}

export interface ToolContentDigest {
  of: 'markdown' | 'diff' | 'other';
  size: number;
  lines?: number;
  path?: string;
  added?: number;
  removed?: number;
}

export interface ToolStep {
  id: string;
  name: string;
  summary: string;
  status: ToolStatus;
  category?: ToolKind;
  target?: string;
  rawInput?: string;
  rawInputDigest?: ToolInputDigest;
  contentDigests?: ToolContentDigest[];
  digested?: boolean;
  durationMs?: number;
  output?: string;
  diff?: DiffFile;
  diffs?: DiffFile[];
  images?: string[];
  imageBlobs?: ImageBlobRef[];
  carriedRefs?: CarriedContentRef[];
  locations?: string[];
  digestedDiffPaths?: string[];
}

export interface TakeoverEntry {
  id: string;
  agentId: string;
  turns: number;
  omitted?: number;
  carried?: string;
  summarize?: boolean;
}

export interface FileChangeEdit {
  oldText?: string;
  newText: string;
}

export interface FileChange {
  path: string;
  edits: FileChangeEdit[];
  added: number;
  removed: number;
  digested: string[];
}

export interface SessionRewound {
  turns: number;
  entryId?: string;
}

export interface OutlineEntry {
  id: string;
  pos?: number;
  text: string;
  at?: number;
  title?: string;
}

export interface ContentRefItem {
  kind: 'terminal' | 'device' | 'page' | 'plugin';
  id: string;
  name: string;
  token: string;
  pluginId?: string;
  source?: string;
  word?: string;
}

export type CarriedContentRefKind =
  | 'image'
  | 'audio'
  | 'video'
  | 'link'
  | 'terminal'
  | 'device'
  | 'page'
  | 'plugin'
  | 'unsupported';

export interface CarriedContentRef {
  kind: CarriedContentRefKind;
  key: string;
  mimeType?: string;
  data?: string;
  blob?: string;
  size?: number;
  name?: string;
  uri?: string;
  id?: string;
  label?: string;
  pluginId?: string;
  source?: string;
  word?: string;
}

export type ArtifactEntryAction = 'create' | 'update' | 'restore' | 'delete';

export interface ArtifactThreadEntry {
  artifactId: string;
  title: string;
  action: ArtifactEntryAction;
  version?: number;
  writes: number;
}

export interface GitEntryCommit {
  oid: string;
  subject: string;
}

export interface GitThreadEntry {
  event: string;
  commits?: GitEntryCommit[];
  more?: number;
  upstream?: string;
  count?: number;
  branch?: string;
  url?: string;
}

export interface FromSessionEnd {
  agent: string;
  stopReason?: string;
}

export interface FromBotInfo {
  id: string;
  name: string;
}

export type ThreadEntryKind = 'user' | 'assistant' | 'thought' | 'tool' | 'permission' | 'question' | 'elicitation' | 'plan' |
  'notice' | 'compaction' | 'turn_end' | 'subagent' | 'memory' | 'device_access' | 'project_mcp' | 'project_hooks' |
  'mcp_change' | 'extension_change' | 'host_request' | 'control_ask' | 'control_note' | 'settings_change' | 'surface_access' |
  'problem_report' | 'market_publish' | 'plugin_denial' | 'genui' | 'takeover' | 'diff' | 'changes' |
  'artifact' | 'git' | 'session_message' | 'ref' | 'remote_delegation' | 'file_access' | 'decision' | 'swarm_receipt' |
  'bot_dispatch' | 'bot_handoff' | 'bot_change' | 'bot_receipt' | 'bot_delivery' | 'bot_notice' | 'bot_event' |
  'bot_target_access' | 'bot_ssh_access' | 'bot_channel_reply' | 'bot_work_request' | 'routine_change' | 'task_delivery' |
  'ssh_access' | 'ssh_exec' | 'ssh_alert' | 'unsupported';

export interface PlanStep {
  title: string;
  status: 'pending' | 'in_progress' | 'done';
}

export interface AttachmentRecord {
  id: string;
  type: string;
  name: string;
  uri?: string | null;
  mimeType?: string | null;
  size?: number | null;
  sent?: string | null;
  thumb?: string | null;
  blob?: string | null;
}

export interface SubagentEntryInfo {
  sessionId: string;
  /** True for `session_started` (started via session tools); false for harness sub-agents. */
  startedSession: boolean;
  title?: string;
}

export type CompactionStatus = 'in_progress' | 'completed' | 'failed' | 'cancelled';

export interface CompactionEntry {
  status: CompactionStatus;
  /** What triggered compaction (`'idle' | 'threshold' | 'user'`), or undefined when absent. */
  trigger?: string;
}

export type CompactionLabelKey =
  | 'inProgress'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'inProgressIdle'
  | 'completedIdle'
  | 'failedIdle'
  | 'cancelledIdle'
  | 'inProgressThreshold'
  | 'completedThreshold'
  | 'failedThreshold'
  | 'cancelledThreshold'
  | 'completedByUser';

/** Picks the localized compaction label key from status and optional trigger; unknown triggers fall back to generic status. */
export function compactionLabelKey(status: CompactionStatus, trigger?: string): CompactionLabelKey {
  if (trigger === 'idle') {
    if (status === 'in_progress') return 'inProgressIdle';
    if (status === 'failed') return 'failedIdle';
    if (status === 'cancelled') return 'cancelledIdle';
    return 'completedIdle';
  }
  if (trigger === 'threshold') {
    if (status === 'in_progress') return 'inProgressThreshold';
    if (status === 'failed') return 'failedThreshold';
    if (status === 'cancelled') return 'cancelledThreshold';
    return 'completedThreshold';
  }
  if (trigger === 'user' && status === 'completed') return 'completedByUser';
  if (status === 'in_progress') return 'inProgress';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  return 'completed';
}

export type NoticeMcpServerWhy = 'held' | 'key' | 'sign-in' | 'failed' | 'other';

export interface NoticeMcpServer {
  id: string;
  why: NoticeMcpServerWhy;
}

export interface ThreadEntry {
  id: string;
  renderId?: string;
  kind: ThreadEntryKind;
  createdAt: number;
  text?: string;
  streaming?: boolean;
  steered?: boolean;
  fromSessionId?: string;
  fromSessionTitle?: string;
  fromSessionReport?: boolean;
  fromSessionEnded?: FromSessionEnd;
  fromBot?: FromBotInfo;
  fromHandoff?: FromHandoff;
  singleTextPart?: boolean;
  approval?: boolean;
  kettu?: boolean;
  kettuEvent?: FromYuyuEvent;
  durationMs?: number;
  turnUsed?: number;
  severity?: 'info' | 'warning' | 'error';
  noticeTitle?: string;
  noticeDescription?: string;
  noticeMessages?: NoticeMessages;
  noticeCause?: string;
  retryTurnId?: string;
  noticeAfter?: string;
  dismissed?: boolean;
  mcpServer?: NoticeMcpServer;
  backgroundEnded?: boolean;
  images?: string[];
  imageBlobs?: ImageBlobRef[];
  attachments?: AttachmentRecord[];
  refs?: ContentRefItem[];
  carriedRefs?: CarriedContentRef[];
  artifactEntry?: ArtifactThreadEntry;
  gitEntry?: GitThreadEntry;
  stopReason?: string;
  questionResults?: QuestionResult[];
  tool?: ToolStep;
  permission?: PermissionRequest;
  question?: AgentQuestion;
  planSteps?: PlanStep[];
  planApproved?: boolean;
  compaction?: CompactionEntry;
  subagent?: SubagentEntryInfo;
  deviceAccess?: DeviceAccessEntry;
  projectMcp?: ProjectMcpEntry;
  projectHooks?: ProjectHooksEntry;
  mcpChange?: McpChangeEntry;
  extensionChange?: ExtensionChangeEntry;
  hostRequest?: HostRequestEntry;
  memoryWrite?: MemoryWriteEntry;
  controlAsk?: ControlAskEntry;
  controlNote?: ControlNoteEntry;
  settingsChange?: SettingsChangeEntry;
  surfaceAccess?: SurfaceAccessEntry;
  problemReport?: ProblemReportEntry;
  marketPublish?: MarketPublishEntry;
  pluginDenial?: PluginDenialEntry;
  genUi?: GenUiEntry;
  decision?: DecisionEntry;
  swarmReceipt?: SwarmReceiptEntry;
  remoteDelegation?: RemoteDelegationEntry;
  fileAccess?: FileAccessEntry;
  workflowSuggestionId?: string;
  botDispatch?: BotDispatchEntry;
  botHandoff?: BotHandoffEntry;
  botChange?: BotChangeEntry;
  botReceipt?: BotReceiptEntry;
  botDelivery?: BotDeliveryEntry;
  botNotice?: BotNoticeEntry;
  botEvent?: BotEventEntry;
  botTargetAccess?: BotTargetAccessEntry;
  botSshAccess?: BotSshAccessEntry;
  botChannelReply?: BotChannelReplyEntry;
  botWorkRequest?: BotWorkRequestEntry;
  routineChange?: RoutineChangeEntry;
  taskDelivery?: TaskDeliveryEntry;
  sshAccess?: SshAccessEntry;
  sshExec?: SshExecEntry;
  sshAlert?: SshAlertEntry;
  takeover?: TakeoverEntry;
  diffFiles?: DiffFile[];
  fileChanges?: FileChange[];
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: AttachmentRecord[];
  refs?: ContentRefItem[];
  textOnly?: boolean;
  sendable?: boolean;
  fromSessionId?: string;
  fromSessionTitle?: string;
  fromEnded?: boolean;
  kettu?: boolean;
  approval?: boolean;
  deviceName?: string;
  commentsCount?: number;
  commentsText?: string;
}

export interface ConfigChoice {
  value: string;
  name: string;
  description?: string;
  nameMessage?: HostMessage;
  descriptionMessage?: HostMessage;
  group?: string;
  modelId?: string;
  shownAs?: string;
}

export type PendingConfigWait = 'turn' | 'background' | 'restarting';

export interface PendingConfig {
  value: string;
  wait: PendingConfigWait;
}

export interface SessionConfig {
  id: string;
  category: string;
  name: string;
  description?: string;
  // 'select' or 'boolean'; absent from hosts before the field, where the value's type decides.
  type?: string;
  value: string | boolean;
  choices: ConfigChoice[];
  idleOnly?: boolean;
  // A boolean's inherited value when value is 'default'; null until resolved.
  defaultValue?: boolean | null;
  // Target value scheduled to apply once the current turn, background work, or restart finishes.
  pending?: PendingConfig;
}

export interface SessionCommand {
  name: string;
  description: string;
  inputHint?: string;
}

export interface SessionTokenTotals {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface SessionCostAmount {
  currency: string;
  amount: number;
}

export interface SessionCost {
  amount: number;
  currency: string;
  /** Amounts in further currencies, never to be added to `amount`. */
  others?: SessionCostAmount[];
  /** Billed at a provider's own prices, which a subscription does not cover. */
  custom?: boolean;
}

export interface SessionPromptCache {
  lastRequestAt: number;
  ttl?: number;
}

export interface SessionUsage {
  used: number;
  size: number;
  /** Effective auto-compact context cap in tokens when configured lower than the model's full window. */
  autoCompactWindow?: number;
  pending?: boolean;
  cost?: SessionCost;
  tokens?: SessionTokenTotals;
  cache?: SessionPromptCache;
}

/** A session cost's amounts, one per currency, in wire order. */
export function sessionCostAmounts(cost: SessionCost): SessionCostAmount[] {
  const out: SessionCostAmount[] = [{ currency: cost.currency, amount: cost.amount }];
  const others = cost.others;
  if (others !== undefined) {
    for (let i = 0; i < others.length; i++) {
      out.push(others[i]);
    }
  }
  return out;
}

/** The session's own cost where it is what the user pays; undefined leaves the estimate at API prices. */
export function billedSessionCost(usage: SessionUsage | undefined, subscribed: boolean): SessionCost | undefined {
  const cost = usage?.cost;
  if (cost === undefined) return undefined;
  if (!subscribed || cost.custom === true) return cost;
  return undefined;
}

function formatGroupedAmount(value: number, decimals: number): string {
  const neg = value < 0;
  const fixed = Math.abs(value).toFixed(decimals);
  const dot = fixed.indexOf('.');
  const intPart = dot >= 0 ? fixed.slice(0, dot) : fixed;
  const fracPart = dot >= 0 ? fixed.slice(dot) : '';
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}${fracPart}`;
}

function formatTrimmedDecimal(value: number): string {
  const full = formatGroupedAmount(value, 2);
  if (!full.includes('.')) return full;
  return full.replace(/\.?0+$/, '');
}

/** Formats a single currency amount or non-ISO billing unit for session cost display. */
export function formatSessionCurrencyAmount(amount: number, currency: string): string {
  if (!Number.isFinite(amount)) return '';
  const trimmed = currency.trim();
  const code = trimmed.length === 0
    ? 'USD'
    : (/^[A-Za-z]{3}$/.test(trimmed) ? trimmed.toUpperCase() : trimmed);
  const neg = amount < 0;
  const abs = Math.abs(amount);
  const sign = neg ? '-' : '';
  if (code === 'USD') return `${sign}$${formatGroupedAmount(abs, 2)}`;
  if (code === 'CNY') return `${sign}¥${formatGroupedAmount(abs, 2)}`;
  if (code === 'EUR') return `${sign}€${formatGroupedAmount(abs, 2)}`;
  if (code === 'GBP') return `${sign}£${formatGroupedAmount(abs, 2)}`;
  if (code === 'JPY') return `${sign}JP¥${formatGroupedAmount(abs, 0)}`;
  if (code === 'KRW') return `${sign}₩${formatGroupedAmount(abs, 0)}`;
  if (/^[A-Z]{3}$/.test(code)) return `${sign}${formatGroupedAmount(abs, 2)} ${code}`;
  return `${sign}${formatTrimmedDecimal(abs)} ${code}`;
}

/** Formats every currency in a session cost, matching the desktop `≈ … + …` form. */
export function formatSessionCost(cost: SessionCost): string {
  const amounts = sessionCostAmounts(cost);
  const parts: string[] = [];
  for (let i = 0; i < amounts.length; i++) {
    const formatted = formatSessionCurrencyAmount(amounts[i].amount, amounts[i].currency);
    if (formatted.length > 0) parts.push(formatted);
  }
  if (parts.length === 0) return '';
  return `\u2248 ${parts.join(' + ')}`;
}

/** Effective context window shown in meters and breakdowns: auto-compact cap when lower than the model's full window. */
export function effectiveContextLimit(size: number, autoCompactWindow?: number): number {
  if (
    autoCompactWindow !== undefined
    && Number.isFinite(autoCompactWindow)
    && autoCompactWindow > 0
    && (size <= 0 || autoCompactWindow < size)
  ) {
    return autoCompactWindow;
  }
  return size;
}

/** Effective context window for a SessionUsage snapshot. */
export function effectiveContextSize(usage?: SessionUsage): number {
  if (usage === undefined) return 0;
  return effectiveContextLimit(usage.size, usage.autoCompactWindow);
}

export interface OutputSpeedSample {
  tokens: number;
  ms: number;
  approx: boolean;
  firstTokenMs?: number;
  streamedTokens?: number;
}

export interface OutputSpeedReading {
  rate: number;
  approx: boolean;
}

export interface OutputSpeedTotals {
  tokens: number;
  ms: number;
  requests: number;
  approx: number;
  since?: number;
}

export interface OutputSpeedFirstToken {
  ms: number;
  requests: number;
}

export interface OutputSpeed {
  last: OutputSpeedSample;
  recent: OutputSpeedReading[];
  turn: OutputSpeedTotals;
  session: OutputSpeedTotals;
  firstToken?: OutputSpeedFirstToken;
}

export const OUTPUT_SPEED_MIN_TOKENS = 50;
export const OUTPUT_SPEED_MIN_MS = 500;

/**
 * Output speed from the first token on, matching `src/shared/output-speed.ts`'s `generationSpeed`.
 * Returns undefined when fewer than 50 tokens streamed, streaming lasted less than 500 ms, or the
 * rate is slower than with the wait included.
 */
export function generationSpeed(sample: OutputSpeedSample): number | undefined {
  if (sample.firstTokenMs === undefined) return undefined;
  const streamedMs = sample.ms - sample.firstTokenMs;
  if (streamedMs < OUTPUT_SPEED_MIN_MS) return undefined;
  const streamedTokens = sample.streamedTokens;
  if (streamedTokens === undefined || streamedTokens < OUTPUT_SPEED_MIN_TOKENS) return undefined;
  const rate = (streamedTokens * 1000) / streamedMs;
  const overall = sample.ms > 0 ? (sample.tokens * 1000) / sample.ms : 0;
  return rate < overall ? undefined : rate;
}

/** Average wait for the first token in milliseconds; undefined when no requests were timed. */
export function firstTokenAverageMs(
  firstToken: OutputSpeedFirstToken | undefined,
): number | undefined {
  if (firstToken === undefined || firstToken.requests <= 0) return undefined;
  return firstToken.ms / firstToken.requests;
}

export interface LastRequest {
  at: number;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  ms?: number;
}

export type PromptCacheDropReason = 'model_changed' | 'compacted' | 'expired' | 'other';

export interface PromptCacheDrop {
  at: number;
  baselineShare: number;
  currentShare: number;
  baselineCacheRead: number;
  currentCacheRead: number;
  currentTotalInput: number;
  missedTokens: number;
  reason?: PromptCacheDropReason;
  extraCostUsd?: number;
}

export interface SessionError {
  message: string;
  detail?: string;
  canStartOver?: boolean;
}

export interface SessionThread {
  sessionId: string;
  title?: string;
  agentId?: string;
  projectPath?: string;
  entries: ThreadEntry[];
  queuedMessages: QueuedMessage[];
  suggestion?: string;
  status?: SessionStatus;
  updatedAt?: number;
  waitingBackground?: boolean;
  /** The turns that ended though the agent returned nothing. */
  emptyReplies?: EmptyReply[];
  noRewind?: boolean;
  rewound?: SessionRewound;
  heldOutside?: boolean;
  origin?: SessionOrigin;
  bot?: BotSessionRef;
  parentId?: string;
  subagentCanCancel?: boolean;
  subagentDescription?: string;
  subagentModel?: string;
  subagentEffort?: string;
  subagentSwarmModel?: string;
  startedAt?: number;
  /** Whether `plan` was made in the latest turn: an unfinished plan of an earlier one is not its progress. */
  planOwnTurn?: boolean;
  tokensUsed?: number;
  contextPercent?: number;
  usage?: SessionUsage;
  speed?: OutputSpeed;
  lastRequest?: LastRequest;
  cacheDrop?: PromptCacheDrop;
  mcpChanged?: string[];
  sideChat?: SideChatView;
  background?: BackgroundTask[];
  hasSwarm?: boolean;
  /** One entry per working non-coordinator, empty for members without a session. */
  workingSwarmSessions?: string[];
  queuePaused?: boolean;
  config?: SessionConfig[];
  commands?: SessionCommand[];
  plan?: PlanStep[];
  older?: number;
  error?: string;
  sessionError?: SessionError;
  provider?: SessionProviderView | null;
  pendingProvider?: PendingSessionProvider | null;
  computer?: SessionComputerUseState | null;
}

export interface UsagePlanLimit {
  id: string;
  agentName: string;
  windowLabel: string;
  usedPercent: number;
  resetsIn: string;
}

export interface BotSummary {
  id: string;
  name: string;
  hostName: string;
  avatar: string;
  role: string;
  status: 'active' | 'idle' | 'needs_you';
  channels: string[];
  lastSummary: string;
  updatedAt: number;
}

export interface ArtifactProjectFilePending {
  path: string;
  reason: 'changed' | 'unverified';
  currentHash?: string;
}

export interface ArtifactSummary {
  id: string;
  title: string;
  hostName: string;
  hostId: string;
  kind: 'page' | 'document' | 'slides' | 'sheet' | 'canvas';
  version: number;
  project: string;
  scratch?: boolean;
  sessionId: string;
  pages?: number;
  size?: number;
  writing: boolean;
  editing?: string[];
  deletedAt?: number;
  canvas?: boolean;
  typeName?: string;
  projectFile?: string;
  projectFilePending?: ArtifactProjectFilePending;
  updatedAt: number;
  /**
   * Present only for Bot deliverable artifacts read via the Bot's home host proxy (#607):
   * `null` = local to home host (`hostId`), non-empty string = remote source computer ID.
   */
  deliverableSourceHostId?: string | null;
  /** Optional raw parent Bot chat session ID forwarded on proxied artifact calls. */
  deliverableSessionId?: string;
}
