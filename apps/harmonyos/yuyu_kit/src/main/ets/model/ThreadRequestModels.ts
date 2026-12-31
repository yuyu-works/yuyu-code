// Pure ArkTS-strict models for all in-session approval and interactive request cards,
// mirroring Kettu for iOS (ThreadEntry.swift, ThreadRequests.swift, SessionMcp.swift,
// WorkflowSuggestion.swift, GenUiTypes.swift).

import type { HostMessage } from '../yuyu/HostMessage';
import type { WorkflowDefinition } from './WorkflowModels';

export interface FromDevice {
  id: string;
  name: string;
}

export interface PendingPlan {
  markdown: string;
  previous?: string;
}

// MARK: MCP Elicitation

export interface FormChoice {
  value: string;
  label: string;
}

export type ElicitationFormFieldKind = 'text' | 'number' | 'boolean' | 'choice' | 'choices' | 'unsupported';

export interface ElicitationFormField {
  key: string;
  title: string;
  description?: string;
  required: boolean;
  kind: ElicitationFormFieldKind;
  format?: string;
  minLength?: number;
  maxLength?: number;
  defaultText?: string;
  integer?: boolean;
  minimum?: number;
  maximum?: number;
  defaultNumber?: number;
  defaultBoolean?: boolean;
  choices?: FormChoice[];
  defaultChoice?: string;
  minItems?: number;
  maxItems?: number;
  defaultChoices?: string[];
  unsupportedType?: string;
}

export interface PendingElicitation {
  kind: 'form' | 'url' | 'other';
  server: string;
  message: string;
  fields?: ElicitationFormField[];
  url?: string;
}

export interface AskedElicitation {
  server: string;
  kind: string;
  url?: string;
}

export interface AnsweredField {
  title: string;
  value: string;
}

export interface ElicitationFormValue {
  kind: 'text' | 'number' | 'bool' | 'list';
  text?: string;
  number?: number;
  bool?: boolean;
  list?: string[];
}

export interface ElicitationDraftState {
  texts: Record<string, string>;
  booleans: Record<string, boolean>;
  lists: Record<string, string[]>;
  touched: Record<string, boolean>;
}

export function canDrawElicitationForm(fields: ElicitationFormField[] | undefined): boolean {
  if (fields === undefined || fields.length === 0) return false;
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].kind === 'unsupported') return false;
  }
  return true;
}

export function createElicitationDraft(fields: ElicitationFormField[]): ElicitationDraftState {
  const texts: Record<string, string> = {};
  const booleans: Record<string, boolean> = {};
  const lists: Record<string, string[]> = {};
  const touched: Record<string, boolean> = {};
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.kind === 'text') {
      texts[f.key] = f.defaultText ?? '';
    } else if (f.kind === 'number') {
      texts[f.key] = f.defaultNumber !== undefined ? String(f.defaultNumber) : '';
    } else if (f.kind === 'boolean') {
      booleans[f.key] = f.defaultBoolean === true;
    } else if (f.kind === 'choice') {
      texts[f.key] = f.defaultChoice ?? '';
    } else if (f.kind === 'choices') {
      lists[f.key] = f.defaultChoices !== undefined ? f.defaultChoices.slice() : [];
    }
  }
  return { texts, booleans, lists, touched };
}

export type ElicitationValidationError =
  | 'required'
  | 'min_length'
  | 'max_length'
  | 'invalid_email'
  | 'invalid_uri'
  | 'invalid_number'
  | 'invalid_integer'
  | 'below_min'
  | 'above_max'
  | 'too_few_items'
  | 'too_many_items';

export function validateElicitationField(
  field: ElicitationFormField,
  draft: ElicitationDraftState,
): ElicitationValidationError | undefined {
  if (field.kind === 'text') {
    const raw = (draft.texts[field.key] ?? '').trim();
    if (raw.length === 0) return field.required ? 'required' : undefined;
    if (field.minLength !== undefined && raw.length < field.minLength) return 'min_length';
    if (field.maxLength !== undefined && raw.length > field.maxLength) return 'max_length';
    if (field.format === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return 'invalid_email';
    if (field.format === 'uri' && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+$/.test(raw)) return 'invalid_uri';
    return undefined;
  }
  if (field.kind === 'number') {
    const raw = (draft.texts[field.key] ?? '').trim();
    if (raw.length === 0) return field.required ? 'required' : undefined;
    const num = Number(raw);
    if (!Number.isFinite(num)) return 'invalid_number';
    if (field.integer === true && !Number.isInteger(num)) return 'invalid_integer';
    if (field.minimum !== undefined && num < field.minimum) return 'below_min';
    if (field.maximum !== undefined && num > field.maximum) return 'above_max';
    return undefined;
  }
  if (field.kind === 'choice') {
    const raw = (draft.texts[field.key] ?? '').trim();
    if (raw.length === 0 && field.required) return 'required';
    return undefined;
  }
  if (field.kind === 'choices') {
    const picked = draft.lists[field.key] ?? [];
    if (picked.length === 0 && field.required) return 'required';
    if (picked.length > 0 && field.minItems !== undefined && picked.length < field.minItems) return 'too_few_items';
    if (field.maxItems !== undefined && picked.length > field.maxItems) return 'too_many_items';
    return undefined;
  }
  return undefined;
}

export function canSubmitElicitationForm(fields: ElicitationFormField[], draft: ElicitationDraftState): boolean {
  if (!canDrawElicitationForm(fields)) return false;
  for (let i = 0; i < fields.length; i++) {
    if (validateElicitationField(fields[i], draft) !== undefined) return false;
  }
  return true;
}

export function buildElicitationValues(
  fields: ElicitationFormField[],
  draft: ElicitationDraftState,
): Record<string, ElicitationFormValue> {
  const out: Record<string, ElicitationFormValue> = {};
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.kind === 'text') {
      const val = draft.texts[f.key] ?? '';
      if (val.length > 0) out[f.key] = { kind: 'text', text: val };
    } else if (f.kind === 'number') {
      const raw = (draft.texts[f.key] ?? '').trim();
      if (raw.length > 0) {
        const num = Number(raw);
        if (Number.isFinite(num)) out[f.key] = { kind: 'number', number: num };
      }
    } else if (f.kind === 'boolean') {
      out[f.key] = { kind: 'bool', bool: draft.booleans[f.key] === true };
    } else if (f.kind === 'choice') {
      const val = draft.texts[f.key] ?? '';
      if (val.length > 0) out[f.key] = { kind: 'text', text: val };
    } else if (f.kind === 'choices') {
      const list = draft.lists[f.key] ?? [];
      if (list.length > 0 || f.required) out[f.key] = { kind: 'list', list: list.slice() };
    }
  }
  return out;
}

// MARK: Device Access

export type DeviceAccessChoice = 'session' | 'always' | 'deny';
export type DeviceAccessAnswer = 'session' | 'always' | 'deny' | 'timeout';

export interface DeviceAccessEntry {
  id: string;
  deviceId: string;
  deviceName: string;
  decision?: DeviceAccessAnswer;
  expiresAt?: number;
  revoked?: boolean;
  device?: FromDevice;
}

// MARK: Project MCP & Project Settings

export type ProjectMcpChoice = 'use' | 'all' | 'skip';
export type ProjectMcpAnswer = 'use' | 'all' | 'skip' | 'timeout';
export type ProjectMcpItemKind = 'hook' | 'plugin' | 'command' | 'env' | 'provider' | 'setting' | 'other';

export interface ProjectMcpServer {
  name: string;
  target: string;
}

export interface ProjectMcpItem {
  kind: ProjectMcpItemKind;
  target: string;
}

export interface ProjectMcpEntry {
  id: string;
  servers: ProjectMcpServer[];
  items?: ProjectMcpItem[];
  files?: string[];
  selfRun?: string[];
  instructions?: boolean;
  folderTrust?: boolean;
  notice?: boolean;
  decision?: ProjectMcpAnswer;
  device?: FromDevice;
}

export function projectMcpWaits(entry: ProjectMcpEntry): boolean {
  return entry.notice !== true && entry.decision === undefined;
}

export function projectMcpIsWhole(entry: ProjectMcpEntry): boolean {
  return entry.files !== undefined;
}

// MARK: Project Hooks

export type ProjectHooksChoice = 'use' | 'all' | 'skip';
export type ProjectHooksAnswer = 'use' | 'all' | 'skip' | 'timeout';

export interface ProjectHookSpec {
  event: string;
  target: string;
}

export interface ProjectHooksEntry {
  id: string;
  hooks: ProjectHookSpec[];
  decision?: ProjectHooksAnswer;
  device?: FromDevice;
}

// MARK: MCP Library Change

export type McpChangeAction = 'add' | 'switch';
export type McpChangeDecision = 'confirm' | 'decline';
export type McpChangeValueState = 'reference' | 'unset' | 'fixed';

export interface McpChangeValue {
  name: string;
  state: McpChangeValueState;
  reference?: string;
}

export interface McpChangeServer {
  serverId: string;
  name: string;
  title: string;
  type: string;
  transport?: string;
  target: string;
  oauth?: boolean;
  values: McpChangeValue[];
  agents?: string[];
}

export interface McpChangeTarget {
  kind: 'server' | 'agent' | 'project' | 'tool';
  agentId?: string;
  path?: string;
  tool?: string;
}

export interface McpChangeSwitch {
  serverId: string;
  title: string;
  target: McpChangeTarget;
  from: boolean;
  to: boolean;
}

export interface McpChangeCheck {
  state: 'connected' | 'needs-sign-in' | 'project-only' | 'error';
  tools?: number;
  reason?: string;
}

export interface McpChangeOutcome {
  kind: 'done' | 'declined' | 'expired' | 'ended' | 'failed' | 'other';
  check?: McpChangeCheck;
  undone?: boolean;
  stale?: boolean;
  message?: string;
  rawKind?: string;
}

export interface McpChangeEntry {
  id: string;
  action: McpChangeAction;
  server?: McpChangeServer;
  items: McpChangeSwitch[];
  undoable: boolean;
  expiresAt: number;
  outcome?: McpChangeOutcome;
  device?: FromDevice;
}

export function mcpChangeTurnsOn(entry: McpChangeEntry): boolean {
  return entry.items.length > 0 && entry.items.every((item: McpChangeSwitch): boolean => item.to);
}

export function canUndoMcpChange(entry: McpChangeEntry): boolean {
  return entry.action === 'switch' && entry.undoable && entry.outcome?.kind === 'done' &&
    entry.outcome.undone !== true && entry.outcome.stale !== true;
}

// MARK: Host Requests (Browser Origin, Computer App, Computer Setup)

export type HostRequestSubjectKind = 'site' | 'app' | 'computer_setup';
export type HostRequestAnswer = 'session' | 'project' | 'always' | 'deny' | 'timeout' | 'ready' | 'declined' | 'other';
export type SiteAccessChoice = 'session' | 'project' | 'deny';
export type ComputerAppChoice = 'session' | 'always' | 'deny';
export type ComputerSetupStep = 'enable' | 'accessibility' | 'screen-recording';

export interface HostRequestEntry {
  id: string;
  subjectKind: HostRequestSubjectKind;
  origin?: string;
  appName?: string;
  answer?: HostRequestAnswer;
  rawAnswer?: string;
  device?: FromDevice;
  expiresAt?: number;
  steps: ComputerSetupStep[];
  done: ComputerSetupStep[];
}

// MARK: Memory Write & Global Memory Proposal

export type MemoryLayer = 'global' | 'project' | 'bot';
export type MemoryAction = 'remember' | 'update' | 'forget';
export type MemoryStatus = 'written' | 'undone' | 'proposed' | 'accepted' | 'declined';

export interface MemoryDraft {
  title: string;
  description: string;
  body: string;
}

export interface MemoryWriteEntry {
  id: string;
  layer: MemoryLayer;
  action: MemoryAction;
  memoryId?: string;
  title: string;
  status: MemoryStatus;
  undo?: string;
  draft?: MemoryDraft;
  device?: FromDevice;
}

// MARK: Control Ask & Control Note

export type ControlSurface = 'browser' | 'device' | 'terminal' | 'computer';
export type ControlAskStep = 'sign_in' | 'code' | 'check' | 'other';
export type ControlAskOutcome = 'done' | 'skipped' | 'ended';
export type ControlAskAnswer = 'done' | 'skipped';

export interface ControlAskEntry {
  id: string;
  surface: ControlSurface;
  step: ControlAskStep;
  target?: string;
  reason: string;
  outcome?: ControlAskOutcome;
  device?: FromDevice;
}

export interface ControlNoteEntry {
  id: string;
  surface: ControlSurface;
  event: 'handed_back' | 'paused' | 'used' | 'other';
  durationMs?: number;
  app?: string;
  name?: string;
  rawEvent?: string;
}

// MARK: Settings Change

export type SettingsChangeDecision = 'change' | 'keep';

export interface SettingsChangeValue {
  text: string;
}

export interface SettingsChangeItem {
  id: string;
  place: string;
  name: string;
  from: SettingsChangeValue;
  to: SettingsChangeValue;
  warning?: string;
  section: string;
  item?: string;
  row: string;
}

export interface SettingsChangeOutcome {
  kind: 'changed' | 'declined' | 'expired' | 'ended' | 'failed' | 'other';
  undone?: boolean;
  stale?: boolean;
  message?: string;
  rawKind?: string;
}

export interface SettingsChangeEntry {
  id: string;
  items: SettingsChangeItem[];
  asked: boolean;
  expiresAt?: number;
  outcome?: SettingsChangeOutcome;
  device?: FromDevice;
}

export function canUndoSettingsChange(entry: SettingsChangeEntry): boolean {
  return entry.outcome?.kind === 'changed' && entry.outcome.undone !== true && entry.outcome.stale !== true;
}

// MARK: Surface Access (User Terminal / Browser Tab)

export type SurfaceAccessKind = 'terminal' | 'browser';
export type SurfaceAccessChoice = 'allow' | 'deny';
export type SurfaceAccessAnswer = 'allow' | 'deny' | 'timeout';

export interface SurfaceAccessUploadFile {
  path: string;
  name: string;
  size: number;
}

export interface SurfaceAccessBrowserUpload {
  url: string;
  files: SurfaceAccessUploadFile[];
}

export interface SurfaceAccessEntry {
  id: string;
  surface: SurfaceAccessKind;
  targetId: string;
  targetName: string;
  readOnly?: boolean;
  passwords?: boolean;
  rename?: string;
  browserTarget?: boolean;
  browserUpload?: SurfaceAccessBrowserUpload;
  decision?: SurfaceAccessAnswer;
  expiresAt?: number;
  revoked?: boolean;
  device?: FromDevice;
}

// MARK: Problem Report

export interface ProblemReportOutcome {
  kind: 'sent' | 'saved' | 'skipped' | 'other';
  reportId?: string;
  rawKind?: string;
}

export interface ProblemReportEntry {
  id: string;
  title: string;
  details: string;
  error?: string;
  outcome?: ProblemReportOutcome;
  device?: FromDevice;
}

export interface ReportContext {
  sessionId?: string;
  agentId?: string;
  error?: string;
}

export interface BuiltReportResult {
  ref: string;
  size: number;
  fileCount: number;
}

export interface SubmittedReportResult {
  id: string;
  version: string;
  system: string;
}

// MARK: Marketplace Publish

export type MarketPublishAction = 'publish' | 'unlist' | 'delete';
export type MarketPublishVisibility = 'public' | 'private' | 'unlisted';
export type MarketPublishDecision = 'confirm' | 'later';

export interface MarketPublishItem {
  name: string;
  slug: string;
  kind: string;
  harness?: string;
  description: string;
}

export interface MarketPublishAdds {
  label: string;
  items: string[];
}

export interface MarketPublishFile {
  path: string;
  size: number;
}

export interface MarketPublishChange {
  status: string;
  path: string;
  added?: number;
  removed?: number;
}

export interface MarketPublishProblem {
  path?: string;
  message: string;
}

export interface MarketPublishFinding {
  severity?: string;
  rule?: string;
  path?: string;
  message: string;
}

export interface MarketPublishPluginInfo {
  scriptEntry?: string;
  scriptApi?: number;
  permissions: string[];
  notes: string[];
}

export interface MarketPublishConverted {
  fromHarness?: string;
  leftOut: string[];
  changed: string[];
}

export interface MarketPublishFromTask {
  taskId: string;
  title: string;
  sameFlow: boolean;
  changes?: string;
}

export interface MarketPublishOutcome {
  kind: 'publishing' | 'unlisting' | 'deleting' | 'published' | 'held' | 'unlisted' | 'deleted' | 'failed' | 'later' | 'expired' | 'ended' | 'interrupted' | 'other';
  listingId?: string;
  handle?: string;
  version?: string;
  holdReason?: string;
  findings?: MarketPublishFinding[];
  message?: string;
  problems?: MarketPublishProblem[];
  rawKind?: string;
}

export interface MarketPublishEntry {
  id: string;
  action: MarketPublishAction;
  item: MarketPublishItem;
  listingId?: string;
  version?: string;
  previous?: string;
  installs: number;
  visibility: MarketPublishVisibility;
  notes?: string;
  adds: MarketPublishAdds[];
  runs: string[];
  manifest?: string;
  folder: string;
  files: MarketPublishFile[];
  bytes: number;
  changes?: MarketPublishChange[];
  suggestedPublisher?: string;
  workflowStepCount?: number;
  plugin?: MarketPublishPluginInfo;
  converted?: MarketPublishConverted;
  fromTask?: MarketPublishFromTask;
  expiresAt?: number;
  outcome?: MarketPublishOutcome;
  device?: FromDevice;
}

export function isNewMarketListing(entry: MarketPublishEntry): boolean {
  return entry.action === 'publish' && (entry.listingId === undefined || entry.listingId.length === 0);
}

export function isNewMarketVersion(entry: MarketPublishEntry): boolean {
  return entry.action === 'publish' && entry.listingId !== undefined && entry.listingId.length > 0;
}

export function isValidPublisherHandle(raw: string): boolean {
  const clean = raw.trim().replace(/^@/, '');
  return /^[a-z0-9][a-z0-9-]{1,31}$/.test(clean) && !clean.endsWith('-');
}

// MARK: Plugin Denial

export interface PluginDenialEntry {
  id: string;
  plugin: string;
  request: string;
  reason: string;
}

// MARK: Workflow Suggestion Card

export type WorkflowSuggestionPurpose = 'start' | 'save' | 'unknown';
export type WorkflowSuggestionReply = 'start' | 'decline' | 'another' | 'reconsider' | 'save' | 'not_save';

export interface WorkflowSuggestionSource {
  kind: 'library' | 'marketplace' | 'draft' | 'unknown';
  workflowId?: string;
  listingId?: string;
  version?: string;
  handle?: string;
  slug?: string;
  official?: boolean;
  installs?: number;
  draftId?: string;
}

export interface WorkflowSuggestionTool {
  kind: string;
  ref: string;
  title: string;
  description?: string;
  setup: string;
}

export interface WorkflowSuggestionFacts {
  pastMs?: number;
  runs: number;
  worktree?: boolean;
}

export interface WorkflowSuggestionProgress {
  itemKind: 'connected' | 'add' | 'install' | 'start' | 'unknown';
  title: string;
  detail?: string;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'unknown';
  error?: string;
}

export interface WorkflowSuggestionAnswer {
  kind: 'waiting' | 'starting' | 'failed' | 'started' | 'declined' | 'saved' | 'not_saved' | 'unknown';
  items?: WorkflowSuggestionProgress[];
  taskId?: string;
  workflowId?: string;
}

export interface WorkflowSuggestionItem {
  id: string;
  sessionId: string;
  purpose: WorkflowSuggestionPurpose;
  source: WorkflowSuggestionSource;
  workflowName: string;
  workflowDescription?: string;
  /** The steps it plans, as the computer would run them. */
  workflow?: WorkflowDefinition;
  hash: string;
  approves: boolean;
  task: string;
  title?: string;
  pace?: string;
  paceReason?: string;
  agentId: string;
  tools: WorkflowSuggestionTool[];
  facts: WorkflowSuggestionFacts;
  answer: WorkflowSuggestionAnswer;
  device?: FromDevice;
  createdAt: number;
}

export function isWorkflowSuggestionWaiting(card: WorkflowSuggestionItem): boolean {
  if (card.purpose === 'unknown') return false;
  return card.answer.kind === 'waiting' || card.answer.kind === 'starting' || card.answer.kind === 'failed';
}

// MARK: Inline GenUI Card

export type GenUiMode = 'spec' | 'html';
export type GenUiInteraction = 'blocking' | 'passive';
export type GenUiStatus = 'waiting' | 'submitted' | 'dismissed' | 'expired' | 'active' | 'error';
export type GenUiStateScalar = string | number | boolean | null | string[];
export type GenUiStateMap = Record<string, GenUiStateScalar>;

// The host supports only scalars and string lists. Keep valid sibling fields on older cards.
export function genUiStateValues(state: GenUiStateMap): GenUiStateMap {
  const values: GenUiStateMap = {};
  for (const key of Object.keys(state)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    const value = state[key];
    if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (Array.isArray(value) && value.every((item: string): boolean => typeof item === 'string'))) {
      values[key] = value;
    }
  }
  return values;
}

export function parseGenUiStateJson(json: string): GenUiStateMap {
  try {
    const parsed: Object = JSON.parse(json) as Object;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return genUiStateValues(parsed as GenUiStateMap);
    }
  } catch { /* ignore */ }
  return {};
}

export interface GenUiOption {
  value: string;
  label: string;
  description?: string;
}

export interface GenUiTableColumn {
  key: string;
  label: string;
}

export interface GenUiKvItem {
  label: string;
  value: string;
  mono?: boolean;
}

export interface GenUiTabItem {
  id: string;
  label: string;
  children: GenUiNode[];
}

export interface GenUiChartPoint {
  label: string;
  value: number;
  tone?: string;
  color?: string;
  note?: string;
}

export interface GenUiNode {
  type: string;
  id?: string;
  bind?: string;
  label?: string;
  text?: string;
  title?: string;
  subtitle?: string;
  description?: string;
  placeholder?: string;
  tone?: string;
  action?: string;
  actionId?: string;
  variant?: string;
  behavior?: 'submit' | 'reset' | 'copy';
  copyText?: string;
  summaryTemplate?: string;
  value?: string;
  prefix?: string;
  suffix?: string;
  delta?: string;
  deltaTone?: string;
  code?: string;
  language?: string;
  direction?: 'vertical' | 'horizontal';
  gapSize?: 'sm' | 'md' | 'lg';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  minDate?: string;
  maxDate?: string;
  multiline?: boolean;
  maxLength?: number;
  collapsible?: boolean;
  defaultOpen?: boolean;
  defaultTab?: string;
  gap?: number;
  columns?: number;
  rows?: number;
  chartType?: 'bar' | 'line' | 'donut';
  chartData?: GenUiChartPoint[];
  bindSelected?: string;
  height?: number;
  options?: GenUiOption[];
  tableColumns?: GenUiTableColumn[];
  tableRows?: Record<string, string>[];
  kvItems?: GenUiKvItem[];
  tabs?: GenUiTabItem[];
  children?: GenUiNode[];
  disabled?: boolean;
  required?: boolean;
  progress?: number;
}

export interface GenUiFooterAction {
  id?: string;
  actionId?: string;
  action: string;
  label: string;
  variant?: string;
  behavior?: 'submit' | 'reset' | 'copy';
  copyText?: string;
  summary?: string;
  summaryTemplate?: string;
}

export interface GenUiSubmission {
  action: string;
  label?: string;
  summary?: string;
  submittedAt?: number;
}

export interface GenUiEntry {
  id: string;
  title: string;
  mode: GenUiMode;
  interaction: GenUiInteraction;
  status: GenUiStatus;
  specSubtitle?: string;
  specBody?: GenUiNode[];
  specFooterHint?: string;
  specFooterActions?: GenUiFooterAction[];
  html?: string;
  fallbackMarkdown?: string;
  stateJson: string;
  initialStateJson: string;
  submission?: GenUiSubmission;
  artifactId?: string;
  device?: FromDevice;
  expiresAt?: number;
  height?: number;
  error?: string;
}

// MARK: Visual Decision Cards (request_decision / decisions.answer / decisions.undo)

export type DecisionCompareMode = 'swipe' | 'side' | 'flip';
export type DecisionStatus = 'waiting' | 'answered' | 'withdrawn' | 'expired';
export type DecisionAnswerKind = 'pick' | 'revise' | 'none';
export type DecisionPreviewKind = 'artifact' | 'image' | 'html' | 'none';

export interface DecisionFallbackImage {
  optionId?: string;
  label?: string;
  blobId: string;
  mime: string;
  width?: number;
  height?: number;
  alt?: string;
}

export interface DecisionOptionPreview {
  kind: DecisionPreviewKind;
  artifactId?: string;
  artifactVersion?: number;
  version?: number;
  frame?: string;
  path?: string;
  blob?: string;
  blobId?: string;
  mimeType?: string;
  mime?: string;
  htmlBlob?: string;
  pngBlob?: string;
  alt?: string;
  html?: string;
  width?: number;
  height?: number;
}

export interface DecisionOption {
  id: string;
  label: string;
  summary: string;
  then?: string;
  role?: string;
  recommended?: boolean;
  preview: DecisionOptionPreview;
}

export interface DecisionAnswer {
  kind: DecisionAnswerKind;
  optionId?: string;
  optionLabel?: string;
  note?: string;
  at: number;
  answeredAt?: number;
  device?: FromDevice;
  pendingDispatch?: boolean;
  undoUntil?: number;
}

export interface DecisionSnapshot {
  version: number;
  title: string;
  context: string;
  options: DecisionOption[];
  compare: DecisionCompareMode;
  status: DecisionStatus;
  answer?: DecisionAnswer;
  fallbackMarkdown?: string;
  at: number;
}

export interface DecisionEntry {
  id: string;
  version?: number;
  title: string;
  context?: string;
  prompt?: string;
  compare: DecisionCompareMode;
  options: DecisionOption[];
  blocking?: boolean;
  status: DecisionStatus;
  answer?: DecisionAnswer;
  history?: DecisionSnapshot[];
  fallbackMarkdown?: string;
  withdrawnReason?: string;
  fallbackImages?: DecisionFallbackImage[];
  expiresAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface DecisionAnswerResult {
  answeredAt: number;
  undoUntil?: number;
}

export interface DecisionUndoResult {
  dispatched: boolean;
}

export function isCurrentDecisionOption(option: DecisionOption): boolean {
  return option.role === 'current';
}

/** Orders decision options with any `role === 'current'` baseline first, preserving relative order otherwise. */
export function orderedDecisionOptions(options: DecisionOption[]): DecisionOption[] {
  const current: DecisionOption[] = [];
  const rest: DecisionOption[] = [];
  for (let i = 0; i < options.length; i++) {
    if (isCurrentDecisionOption(options[i])) {
      current.push(options[i]);
    } else {
      rest.push(options[i]);
    }
  }
  return current.concat(rest);
}

/** Short badge letter for a non-current option (A, B, C, ...), or empty string for `current`. */
export function decisionOptionLetter(option: DecisionOption, ordered: DecisionOption[]): string {
  if (isCurrentDecisionOption(option)) return '';
  let letterIdx = 0;
  for (let i = 0; i < ordered.length; i++) {
    if (isCurrentDecisionOption(ordered[i])) continue;
    if (ordered[i].id === option.id) {
      if (letterIdx < 26) {
        return String.fromCharCode(65 + letterIdx);
      }
      return String(letterIdx + 1);
    }
    letterIdx++;
  }
  return '';
}

/** Concise badge label for an option: "Current" (or localized) when current, otherwise its letter or label. */
export function decisionShortLabel(option: DecisionOption, ordered: DecisionOption[], zh: boolean = false): string {
  if (isCurrentDecisionOption(option)) {
    return option.label.trim().length > 0 ? option.label.trim() : (zh ? '当前' : 'Current');
  }
  const letter = decisionOptionLetter(option, ordered);
  if (letter.length > 0) return letter;
  return option.label;
}

/** Recommended option id, falling back to the first non-current option, or first option. */
export function defaultDecisionOptionId(options: DecisionOption[]): string {
  const ordered = orderedDecisionOptions(options);
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].recommended === true) return ordered[i].id;
  }
  for (let i = 0; i < ordered.length; i++) {
    if (!isCurrentDecisionOption(ordered[i])) return ordered[i].id;
  }
  return ordered.length > 0 ? ordered[0].id : '';
}

export function decisionOptionById(options: DecisionOption[], optionId?: string): DecisionOption | undefined {
  if (optionId === undefined || optionId.length === 0) return undefined;
  for (let i = 0; i < options.length; i++) {
    if (options[i].id === optionId) return options[i];
  }
  return undefined;
}

export function decisionHasVisualPreviews(entry: DecisionEntry): boolean {
  for (let i = 0; i < entry.options.length; i++) {
    const p = entry.options[i].preview;
    if (p.kind !== 'none' || (p.pngBlob !== undefined && p.pngBlob.length > 0)) return true;
  }
  return entry.fallbackImages !== undefined && entry.fallbackImages.length > 0;
}

export function decisionCanUndo(entry: DecisionEntry, now: number = Date.now()): boolean {
  if (entry.status !== 'answered') return false;
  if (entry.answer?.pendingDispatch === true) return true;
  const until = entry.answer?.undoUntil;
  if (until === undefined || until <= 0) return false;
  return now < until;
}

export interface DecisionArtifactTarget {
  artifactId: string;
  version?: number;
  path?: string;
}

export function decisionArtifactPreview(
  entry: DecisionEntry,
  preferredOptionId?: string,
): DecisionArtifactTarget | undefined {
  if (preferredOptionId !== undefined && preferredOptionId.length > 0) {
    const preferred = decisionOptionById(entry.options, preferredOptionId);
    if (preferred !== undefined && preferred.preview.kind === 'artifact' &&
      preferred.preview.artifactId !== undefined && preferred.preview.artifactId.length > 0) {
      return {
        artifactId: preferred.preview.artifactId,
        version: preferred.preview.artifactVersion ?? preferred.preview.version,
        path: preferred.preview.frame ?? preferred.preview.path,
      };
    }
  }
  const ordered = orderedDecisionOptions(entry.options);
  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i].preview;
    if (p.kind === 'artifact' && p.artifactId !== undefined && p.artifactId.length > 0) {
      return { artifactId: p.artifactId, version: p.artifactVersion ?? p.version, path: p.frame ?? p.path };
    }
  }
  return undefined;
}

// MARK: Remote Delegation Thread Entries (`remote_delegation`)

export type RemoteDelegationPhase = 'started' | 'report';
export type RemoteDelegationOutcome = 'completed' | 'stopped' | 'failed';

export interface RemoteDelegationEntry {
  id: string;
  delegationId: string;
  phase: RemoteDelegationPhase;
  targetHostId: string | null;
  targetHostName: string;
  targetHostPlatform?: string;
  targetSessionId: string;
  targetProjectPath: string | null;
  targetProjectName: string | null;
  targetAgentId: string;
  targetAgentName: string;
  targetTitle: string;
  promptPreview?: string;
  outcome?: RemoteDelegationOutcome;
  summary?: string;
  error?: string;
  at: number;
  after?: string | null;
}

// MARK: macOS File Access Permission Cards (`file_access`)

export const FILE_ACCESS_TOOL: string = 'request_file_access';

export type FileAccessSource = 'tool' | 'fallback';
export type FileAccessMode = 'read' | 'write';
export type FileAccessOutcome = 'granted' | 'copied' | 'declined' | 'not_applicable';
export type FileAccessCategory =
  | 'other_app'
  | 'desktop'
  | 'documents'
  | 'downloads'
  | 'icloud'
  | 'volumes'
  | 'mail'
  | 'messages'
  | 'safari'
  | 'protected';

export interface FileAccessCopiedFile {
  originalPath: string;
  copiedPath: string;
  name: string;
}

export interface ProtectedPathInfo {
  path: string;
  name: string;
  category: FileAccessCategory;
  appName: string | null;
  crumbs: string[];
  isDirectory: boolean;
}

export interface FileAccessEntry {
  id: string;
  source: FileAccessSource;
  requestId: number;
  paths: string[];
  access: FileAccessMode;
  reason: string;
  hasDirectory: boolean;
  outcome?: FileAccessOutcome;
  copied?: FileAccessCopiedFile[];
  reopened?: boolean;
  dismissed?: boolean;
  device?: FromDevice;
  after?: string | null;
}

export function isFileAccessWaiting(entry: FileAccessEntry | undefined): boolean {
  return entry !== undefined && entry.source === 'tool' && entry.outcome === undefined;
}

interface KnownAppContainerPattern {
  pattern: RegExp;
  name: string;
}

const KNOWN_APP_CONTAINERS: KnownAppContainerPattern[] = [
  { pattern: /^com\.tencent\.xinWeChat$/i, name: 'WeChat' },
  { pattern: /xinWeChat/i, name: 'WeChat' },
  { pattern: /^com\.tencent\.qq$/i, name: 'QQ' },
  { pattern: /\.tencent\.qq\b/i, name: 'QQ' },
  { pattern: /^com\.tencent\.WeWorkMac$/i, name: 'WeCom' },
  { pattern: /WeWorkMac/i, name: 'WeCom' },
  { pattern: /^com\.alibaba\.DingTalkMac$/i, name: 'DingTalk' },
  { pattern: /DingTalk/i, name: 'DingTalk' },
  { pattern: /^(?:com\.electron\.lark|com\.bytedance\.feishu)$/i, name: 'Feishu' },
  { pattern: /^ru\.keepcoder\.Telegram$/i, name: 'Telegram' },
  { pattern: /Telegram/i, name: 'Telegram' },
  { pattern: /WhatsApp/i, name: 'WhatsApp' },
  { pattern: /^com\.tinyspeck\.slackmacgap$/i, name: 'Slack' },
  { pattern: /^com\.apple\.Notes$/i, name: 'Notes' },
  { pattern: /^com\.apple\.mail$/i, name: 'Mail' },
  { pattern: /^com\.apple\.MobileSMS$/i, name: 'Messages' },
  { pattern: /^com\.apple\.Safari$/i, name: 'Safari' },
  { pattern: /^com\.apple\.Photos$/i, name: 'Photos' },
  { pattern: /^com\.apple\.Preview$/i, name: 'Preview' },
  { pattern: /^com\.microsoft\.Word$/i, name: 'Microsoft Word' },
  { pattern: /^com\.microsoft\.Excel$/i, name: 'Microsoft Excel' },
  { pattern: /^com\.microsoft\.Powerpoint$/i, name: 'Microsoft PowerPoint' },
  { pattern: /^com\.microsoft\.Outlook$/i, name: 'Microsoft Outlook' },
];

const SELF_BUNDLE_RE: RegExp = /(?:^|\.)(?:com\.anzhiyu\.yuyucode|sh\.kettu)\./i;
const CONTAINER_SCAFFOLD: Set<string> = new Set([
  'Data',
  'Library',
  'Application Support',
  'Caches',
  'Documents',
  'xwechat_files',
]);
const OPAQUE_SEGMENT_RE: RegExp = /^(?:[0-9a-f]{16,}|[0-9a-f-]{24,}|wxid_[a-z0-9_-]+|v\d+_[a-z0-9]+)$/i;

function normalizeFileSlashes(input: string): string {
  const collapsed = input.replace(/\/+/g, '/');
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
}

export function inferFileAccessHomeDir(paths: ReadonlyArray<string>): string {
  for (let i = 0; i < paths.length; i++) {
    const match = /^(\/Users\/[^/]+)(?:\/|$)/.exec(paths[i]);
    if (match !== null && match[1].length > 0) return match[1];
  }
  return '/Users/user';
}

export function expandFileAccessHomePath(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return '';
  const home = normalizeFileSlashes(homeDir);
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return normalizeFileSlashes(`${home}/${trimmed.slice(2)}`);
  return normalizeFileSlashes(trimmed);
}

export function normalizeFileAccessPath(rawPath: string, homeDir: string): string {
  const expanded = expandFileAccessHomePath(rawPath, homeDir);
  if (expanded.length === 0) return '';
  const absolute = expanded.startsWith('/');
  const rawParts = expanded.split('/');
  const stack: string[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const seg = rawParts[i];
    if (seg.length === 0 || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  const joined = `${absolute ? '/' : ''}${stack.join('/')}`;
  return joined.length > 0 ? joined : (absolute ? '/' : '');
}

function appNameForContainer(id: string): string | null {
  for (let i = 0; i < KNOWN_APP_CONTAINERS.length; i++) {
    if (KNOWN_APP_CONTAINERS[i].pattern.test(id)) return KNOWN_APP_CONTAINERS[i].name;
  }
  return null;
}

interface SplitPathParts {
  parent: string[];
  name: string;
}

function splitFileAccessParts(normalized: string): SplitPathParts {
  const raw = normalized.split('/');
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].length > 0) parts.push(raw[i]);
  }
  const name = parts.length > 0 ? parts[parts.length - 1] : normalized;
  return { parent: parts.slice(0, Math.max(0, parts.length - 1)), name };
}

function readableFileAccessCrumbs(segments: ReadonlyArray<string>, filterContainer: boolean = false): string[] {
  const filtered: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (filterContainer) {
      if (CONTAINER_SCAFFOLD.has(seg)) continue;
      if (i < segments.length - 1 && OPAQUE_SEGMENT_RE.test(seg)) continue;
    }
    filtered.push(seg);
  }
  const usable = filtered.length > 0 ? filtered : segments.slice(Math.max(0, segments.length - 3));
  return usable.slice(Math.max(0, usable.length - 3));
}

function relativeUnderPrefix(normalized: string, prefix: string): string[] | null {
  if (normalized === prefix) return [];
  if (normalized.startsWith(`${prefix}/`)) {
    const raw = normalized.slice(prefix.length + 1).split('/');
    const out: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i].length > 0) out.push(raw[i]);
    }
    return out;
  }
  return null;
}

export function classifyProtectedPath(
  rawPath: string,
  homeDir: string,
  isDirectoryHint?: boolean,
): ProtectedPathInfo | null {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;
  const isDirectory = isDirectoryHint !== undefined ? isDirectoryHint : (trimmed.length > 1 && trimmed.endsWith('/'));
  const normalized = normalizeFileAccessPath(trimmed, homeDir);
  const home = normalizeFileAccessPath(homeDir, homeDir);
  if (normalized.length === 0 || home.length === 0) return null;

  const split = splitFileAccessParts(normalized);
  const name = split.name;

  const containers = relativeUnderPrefix(normalized, `${home}/Library/Containers`);
  if (containers !== null && containers.length >= 1) {
    const bundleId = containers[0];
    if (SELF_BUNDLE_RE.test(bundleId)) return null;
    const appName = appNameForContainer(bundleId);
    const rest = containers.slice(1);
    const parentSegs = isDirectory ? rest : rest.slice(0, Math.max(0, rest.length - 1));
    return {
      path: normalized,
      name: rest.length > 0 ? name : bundleId,
      category: 'other_app',
      appName,
      crumbs: readableFileAccessCrumbs(parentSegs, true),
      isDirectory: isDirectory || rest.length === 0,
    };
  }

  const groupContainers = relativeUnderPrefix(normalized, `${home}/Library/Group Containers`);
  if (groupContainers !== null && groupContainers.length >= 1) {
    const groupId = groupContainers[0];
    if (SELF_BUNDLE_RE.test(groupId)) return null;
    const appName = appNameForContainer(groupId);
    const rest = groupContainers.slice(1);
    const parentSegs = isDirectory ? rest : rest.slice(0, Math.max(0, rest.length - 1));
    return {
      path: normalized,
      name: rest.length > 0 ? name : groupId,
      category: 'other_app',
      appName,
      crumbs: readableFileAccessCrumbs(parentSegs, true),
      isDirectory: isDirectory || rest.length === 0,
    };
  }

  const mail = relativeUnderPrefix(normalized, `${home}/Library/Mail`);
  if (mail !== null) {
    return {
      path: normalized,
      name: mail.length > 0 ? name : 'Mail',
      category: 'mail',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? mail : mail.slice(0, Math.max(0, mail.length - 1))),
      isDirectory: isDirectory || mail.length === 0,
    };
  }
  const messages = relativeUnderPrefix(normalized, `${home}/Library/Messages`);
  if (messages !== null) {
    return {
      path: normalized,
      name: messages.length > 0 ? name : 'Messages',
      category: 'messages',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? messages : messages.slice(0, Math.max(0, messages.length - 1))),
      isDirectory: isDirectory || messages.length === 0,
    };
  }
  const safari = relativeUnderPrefix(normalized, `${home}/Library/Safari`);
  if (safari !== null) {
    return {
      path: normalized,
      name: safari.length > 0 ? name : 'Safari',
      category: 'safari',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? safari : safari.slice(0, Math.max(0, safari.length - 1))),
      isDirectory: isDirectory || safari.length === 0,
    };
  }

  const protectedLibraryRoots: string[] = [
    `${home}/Library/Calendars`,
    `${home}/Library/Contacts`,
    `${home}/Library/Cookies`,
    `${home}/Library/HomeKit`,
    `${home}/Library/Suggestions`,
    `${home}/Library/Application Support/AddressBook`,
    `${home}/Library/Application Support/CallHistoryDB`,
    `${home}/Library/Application Support/com.apple.TCC`,
    '/Library/Application Support/com.apple.TCC',
  ];
  for (let i = 0; i < protectedLibraryRoots.length; i++) {
    const rel = relativeUnderPrefix(normalized, protectedLibraryRoots[i]);
    if (rel !== null) {
      return {
        path: normalized,
        name,
        category: 'protected',
        appName: null,
        crumbs: readableFileAccessCrumbs(isDirectory ? rel : rel.slice(0, Math.max(0, rel.length - 1))),
        isDirectory: isDirectory || rel.length === 0,
      };
    }
  }

  const desktop = relativeUnderPrefix(normalized, `${home}/Desktop`);
  if (desktop !== null) {
    return {
      path: normalized,
      name: desktop.length > 0 ? name : 'Desktop',
      category: 'desktop',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? desktop : desktop.slice(0, Math.max(0, desktop.length - 1))),
      isDirectory: isDirectory || desktop.length === 0,
    };
  }
  const documents = relativeUnderPrefix(normalized, `${home}/Documents`);
  if (documents !== null) {
    return {
      path: normalized,
      name: documents.length > 0 ? name : 'Documents',
      category: 'documents',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? documents : documents.slice(0, Math.max(0, documents.length - 1))),
      isDirectory: isDirectory || documents.length === 0,
    };
  }
  const downloads = relativeUnderPrefix(normalized, `${home}/Downloads`);
  if (downloads !== null) {
    return {
      path: normalized,
      name: downloads.length > 0 ? name : 'Downloads',
      category: 'downloads',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? downloads : downloads.slice(0, Math.max(0, downloads.length - 1))),
      isDirectory: isDirectory || downloads.length === 0,
    };
  }

  const icloud = relativeUnderPrefix(normalized, `${home}/Library/Mobile Documents`);
  if (icloud !== null) {
    const cleaned = icloud.length > 0 && icloud[0] === 'com~apple~CloudDocs' ? icloud.slice(1) : icloud;
    return {
      path: normalized,
      name: cleaned.length > 0 ? name : 'iCloud Drive',
      category: 'icloud',
      appName: null,
      crumbs: readableFileAccessCrumbs(isDirectory ? cleaned : cleaned.slice(0, Math.max(0, cleaned.length - 1))),
      isDirectory: isDirectory || cleaned.length === 0,
    };
  }

  const volumes = relativeUnderPrefix(normalized, '/Volumes');
  if (volumes !== null && volumes.length >= 1) {
    const rest = volumes.slice(1);
    const volumeName = volumes[0];
    const parentSegs: string[] = [];
    if (rest.length > 0) {
      parentSegs.push(volumeName);
      const tail = isDirectory ? rest : rest.slice(0, Math.max(0, rest.length - 1));
      for (let i = 0; i < tail.length; i++) parentSegs.push(tail[i]);
    }
    return {
      path: normalized,
      name: rest.length > 0 ? name : volumeName,
      category: 'volumes',
      appName: null,
      crumbs: readableFileAccessCrumbs(parentSegs),
      isDirectory: isDirectory || rest.length === 0,
    };
  }

  return null;
}

export function describeFileAccessPath(
  rawPath: string,
  homeDir: string,
  isDirectoryHint?: boolean,
): ProtectedPathInfo {
  const classified = classifyProtectedPath(rawPath, homeDir, isDirectoryHint);
  if (classified !== null) return classified;
  const trimmed = rawPath.trim();
  const isDirectory = isDirectoryHint !== undefined ? isDirectoryHint : (trimmed.length > 1 && trimmed.endsWith('/'));
  const normalized = normalizeFileAccessPath(trimmed, homeDir) || trimmed;
  const split = splitFileAccessParts(normalized);
  return {
    path: normalized,
    name: split.name,
    category: 'protected',
    appName: null,
    crumbs: readableFileAccessCrumbs(split.parent),
    isDirectory,
  };
}

// MARK: Kettu Resume / Retry / File-Access Dividers & Inline Events (FromYuyuEvent)

export type FromYuyuEventKind =
  | 'resumed'
  | 'retried'
  | 'file_access_reopened'
  | 'file_access_allowed'
  | 'work_asks'
  | 'work_stall'
  | 'decision_answer'
  | 'decision_undo'
  | 'inbox_answer'
  | 'other';

export type FromWorkAskKind = 'permission' | 'question' | 'plan' | 'elicitation';
export type InterruptedResumeWaiting = 'background' | 'user';

export interface FromYuyuEvent {
  kind: FromYuyuEventKind;
  reason?: string;
  waiting?: InterruptedResumeWaiting;
  version?: string;
  label?: string;
  ask?: FromWorkAskKind;
  minutes?: number;
  sessionId?: string;
  hostId?: string;
  decisionId?: string;
  answer?: DecisionAnswerKind;
  optionId?: string;
  optionLabel?: string;
  note?: string;
  title?: string;
  inboxId?: string;
  inboxKind?: string;
  answeredAt?: number;
  hostName?: string;
  carriedText?: string;
  rawEvent: string;
}

export function isKettuDividerEvent(event: FromYuyuEvent | undefined): boolean {
  if (event === undefined) return false;
  if (event.kind === 'retried' || event.kind === 'file_access_reopened' || event.kind === 'file_access_allowed') {
    return true;
  }
  if (event.kind === 'resumed') {
    if (event.reason === 'cut' || event.reason === 'background' || event.reason === 'released') {
      return false;
    }
    return true;
  }
  return false;
}

export function isKettuInlineEvent(event: FromYuyuEvent | undefined): boolean {
  if (event === undefined || isKettuDividerEvent(event)) return false;
  return event.kind === 'work_asks' || event.kind === 'work_stall' ||
    event.kind === 'other' || event.kind === 'resumed' ||
    event.kind === 'decision_answer' || event.kind === 'decision_undo' ||
    event.kind === 'inbox_answer';
}

// MARK: Swarm Receipt & Live Summary Models (for Session thread & Integration hook)

export type SwarmMemberStateLite = 'working' | 'waiting' | 'stopped' | 'killed' | 'quota_paused' | 'done';

export interface SwarmMemberLite {
  name: string;
  role: string;
  model?: string;
  state: SwarmMemberStateLite;
  quotaPaused?: boolean;
  sessionId?: string;
  quotaReason?: string;
}

export interface SwarmSnapshotLite {
  id: string;
  title: string;
  goal?: string;
  status: 'active' | 'idle' | 'done' | 'stopped';
  members: SwarmMemberLite[];
  doneCount: number;
  totalCount: number;
  boardPostCount: number;
  updatedAt: number;
}

export interface SwarmReceiptEntry {
  id: string;
  swarmId: string;
  title: string;
  goal?: string;
  status: 'active' | 'idle' | 'done' | 'stopped';
  members: SwarmMemberLite[];
  doneCount: number;
  memberCount: number;
  boardPostCount: number;
  updatedAt: number;
}

// MARK: Workflow Step Check Cards (`report_step` / `pick_step_agents`)

export type StepCheckKind = 'report' | 'pick';

export interface StepCheckLine {
  check: string;
  ok: boolean;
  detail?: string;
  detailMessage?: HostMessage;
}

export interface StepCheckPickItem {
  step: string;
  agentId: string;
  model?: string;
  effort?: string;
  reason?: string;
  lines: StepCheckLine[];
}

export type StepCheckNextKind =
  | 'review'
  | 'pick'
  | 'start'
  | 'wait'
  | 'person'
  | 'end'
  | 'retry'
  | 'stuck'
  | 'unknown';

export interface StepCheckNext {
  kind: StepCheckNextKind;
  steps: string[];
  end?: 'done' | 'dropped';
}

export interface StepCheckData {
  kind: StepCheckKind;
  accepted: boolean;
  outcome?: string;
  lines: StepCheckLine[];
  picks: StepCheckPickItem[];
  next?: StepCheckNext;
  answer: string;
}

/** Normalizes `mcp__kettu__report_step` / `kettu: report_step` / `kettu_pick_step_agents` to its short tool name. */
export function normalizeKettuToolName(title: string): string {
  let name = title.trim();
  if (name.startsWith('mcp__kettu__')) {
    name = name.substring('mcp__kettu__'.length);
  } else if (name.startsWith('kettu')) {
    const rest = name.substring('kettu'.length);
    const trimmed = rest.replace(/^ +/, '');
    if (trimmed.startsWith(':') || trimmed.startsWith('：')) {
      name = trimmed.substring(1).replace(/^ +/, '');
    } else if (rest.startsWith('_') || rest.startsWith('.') || rest.startsWith('/')) {
      name = rest.substring(1);
    }
  }
  return name;
}

export function stepCheckKindOfTitle(title: string): StepCheckKind | undefined {
  const short = normalizeKettuToolName(title);
  if (short === 'report_step') return 'report';
  if (short === 'pick_step_agents') return 'pick';
  return undefined;
}

// MARK: Sidecar Metadata Registries (immune to ArkUI @Prop proxying, zero DomainModels.ts edits)

export const KETTU_DECISION_MARKER: string = '__kettu_decision__';
export const KETTU_SWARM_RECEIPT_MARKER: string = '__kettu_swarm_receipt__';
export const KETTU_UNKNOWN_ENTRY_MARKER: string = '__kettu_unknown__';

const MAX_REGISTRY_SIZE: number = 2048;

const decisionRegistry: Map<string, DecisionEntry> = new Map();
const swarmReceiptRegistry: Map<string, SwarmReceiptEntry> = new Map();
const kettuEventRegistry: Map<string, FromYuyuEvent> = new Map();
const unknownEntryKindRegistry: Map<string, string> = new Map();
const stepCheckRegistry: Map<string, StepCheckData> = new Map();
const sessionSwarmRegistry: Map<string, SwarmSnapshotLite> = new Map();
const sessionContinuesAtRegistry: Map<string, number> = new Map();

function boundedSet<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_REGISTRY_SIZE) {
    for (const oldest of map.keys()) {
      map.delete(oldest);
      break;
    }
  }
}

export function decisionEntryRevisionMarker(decision: DecisionEntry): string {
  const ans = decision.answer;
  return `${KETTU_DECISION_MARKER}:${decision.status}:${decision.updatedAt}:${ans?.kind ?? ''}:${ans?.optionId ?? ''}`;
}

export function swarmReceiptRevisionMarker(receipt: SwarmReceiptEntry): string {
  return `${KETTU_SWARM_RECEIPT_MARKER}:${receipt.swarmId}:${receipt.status}:${receipt.doneCount}:${receipt.memberCount}:${receipt.boardPostCount}`;
}

export function unknownEntryMarker(rawKind: string): string {
  return `${KETTU_UNKNOWN_ENTRY_MARKER}:${rawKind}`;
}

export function registerDecisionEntry(entryId: string, decision: DecisionEntry): void {
  boundedSet(decisionRegistry, entryId, decision);
}

export function decisionByEntryId(entryId: string, kind: string, text?: string): DecisionEntry | undefined {
  if (kind === 'decision') {
    return decisionRegistry.get(entryId);
  }
  if (kind !== 'unsupported') return undefined;
  if (text === undefined || !text.startsWith(KETTU_DECISION_MARKER)) return undefined;
  return decisionRegistry.get(entryId);
}

export function registerSwarmReceiptEntry(entryId: string, receipt: SwarmReceiptEntry): void {
  boundedSet(swarmReceiptRegistry, entryId, receipt);
}

export function swarmReceiptByEntryId(entryId: string, kind: string, text?: string): SwarmReceiptEntry | undefined {
  if (kind === 'swarm_receipt') {
    return swarmReceiptRegistry.get(entryId);
  }
  if (kind !== 'unsupported') return undefined;
  if (text === undefined || !text.startsWith(KETTU_SWARM_RECEIPT_MARKER)) return undefined;
  return swarmReceiptRegistry.get(entryId);
}

export function registerKettuEvent(entryId: string, event: FromYuyuEvent): void {
  boundedSet(kettuEventRegistry, entryId, event);
}

export function kettuEventByEntryId(entryId: string, kind: string): FromYuyuEvent | undefined {
  if (kind !== 'user') return undefined;
  return kettuEventRegistry.get(entryId);
}

export function registerUnknownEntryKind(entryId: string, rawKind: string): void {
  boundedSet(unknownEntryKindRegistry, entryId, rawKind);
}

export function unknownEntryKindByEntryId(entryId: string, kind: string, text?: string): string | undefined {
  if (kind !== 'unsupported') return undefined;
  if (text !== undefined && text.startsWith(KETTU_UNKNOWN_ENTRY_MARKER + ':')) {
    return text.substring(KETTU_UNKNOWN_ENTRY_MARKER.length + 1);
  }
  return unknownEntryKindRegistry.get(entryId);
}

export function registerStepCheckData(entryId: string, data: StepCheckData): void {
  boundedSet(stepCheckRegistry, entryId, data);
}

export function stepCheckByEntryId(entryId: string, kind: string): StepCheckData | undefined {
  if (kind !== 'tool') return undefined;
  return stepCheckRegistry.get(entryId);
}

export function registerSessionSwarm(sessionId: string, swarm: SwarmSnapshotLite | null): void {
  if (swarm === null) {
    sessionSwarmRegistry.delete(sessionId);
  } else {
    boundedSet(sessionSwarmRegistry, sessionId, swarm);
  }
}

export function sessionSwarmOf(sessionId: string): SwarmSnapshotLite | undefined {
  return sessionSwarmRegistry.get(sessionId);
}

export function registerSessionContinuesAt(sessionId: string, continuesAt: number | null): void {
  if (continuesAt === null || continuesAt <= 0) {
    sessionContinuesAtRegistry.delete(sessionId);
  } else {
    boundedSet(sessionContinuesAtRegistry, sessionId, continuesAt);
  }
}

export function sessionContinuesAtOf(sessionId: string): number | undefined {
  return sessionContinuesAtRegistry.get(sessionId);
}

export function clearThreadEntrySidecars(): void {
  decisionRegistry.clear();
  swarmReceiptRegistry.clear();
  kettuEventRegistry.clear();
  unknownEntryKindRegistry.clear();
  stepCheckRegistry.clear();
  sessionSwarmRegistry.clear();
  sessionContinuesAtRegistry.clear();
}
