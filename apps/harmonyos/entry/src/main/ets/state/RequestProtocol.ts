// Pure TypeScript wire decoders & encoders for all in-session approval and interactive
// request cards, mirroring YuyuKit (ThreadEntry.swift, ThreadRequests.swift, SessionMcp.swift,
// WorkflowSuggestion.swift, GenUiTypes.swift, HostClient+Requests.swift).

import type {
  AnsweredField,
  AskedElicitation,
  ComputerSetupStep,
  ControlAskEntry,
  ControlAskOutcome,
  ControlAskStep,
  ControlNoteEntry,
  ControlSurface,
  DeviceAccessAnswer,
  DeviceAccessEntry,
  ElicitationFormField,
  ElicitationFormValue,
  FormChoice,
  FromDevice,
  GenUiEntry,
  GenUiFooterAction,
  GenUiInteraction,
  GenUiKvItem,
  GenUiMode,
  GenUiNode,
  GenUiOption,
  GenUiStateMap,
  GenUiStatus,
  GenUiSubmission,
  GenUiTabItem,
  GenUiTableColumn,
  HostRequestAnswer,
  HostRequestEntry,
  MarketPublishAction,
  MarketPublishAdds,
  MarketPublishChange,
  MarketPublishEntry,
  MarketPublishFile,
  MarketPublishOutcome,
  MarketPublishProblem,
  MarketPublishVisibility,
  McpChangeAction,
  McpChangeCheck,
  McpChangeEntry,
  McpChangeOutcome,
  McpChangeServer,
  McpChangeSwitch,
  McpChangeTarget,
  McpChangeValue,
  MemoryAction,
  MemoryDraft,
  MemoryLayer,
  MemoryStatus,
  MemoryWriteEntry,
  PendingElicitation,
  PluginDenialEntry,
  ProblemReportEntry,
  ProblemReportOutcome,
  ProjectHookSpec,
  ProjectHooksAnswer,
  ProjectHooksEntry,
  ProjectMcpAnswer,
  ProjectMcpEntry,
  ProjectMcpItem,
  ProjectMcpItemKind,
  ProjectMcpServer,
  QuestionResult,
  SettingsChangeEntry,
  SettingsChangeItem,
  SettingsChangeOutcome,
  SshAccessEntry,
  SshAccessLease,
  SshAccessLevel,
  SshAccessOutcome,
  SshAccessOutcomeKind,
  SshAlertEntry,
  SshAlertKind,
  SshEntryTarget,
  SshExecEntry,
  SshExecNodeOutcome,
  SshExecNodeStatus,
  SshExecOutcome,
  SshExecOutcomeKind,
  SshExecPhase,
  SshExecProgress,
  SshHighRiskMatch,
  SshLeaseDurationMinutes,
  SshServerTier,
  SurfaceAccessAnswer,
  SurfaceAccessEntry,
  DecisionAnswer,
  DecisionAnswerKind,
  DecisionAnswerResult,
  DecisionCompareMode,
  DecisionEntry,
  DecisionFallbackImage,
  DecisionOption,
  DecisionOptionPreview,
  DecisionSnapshot,
  DecisionStatus,
  DecisionUndoResult,
  DelegateAgentsResult,
  DelegateModeOption,
  DelegateTargetAgent,
  DetailedOutlineEntry,
  FileAccessCopiedFile,
  FileAccessEntry,
  FileAccessMode,
  FileAccessOutcome,
  FileAccessSource,
  ForkWorktreeMode,
  FromYuyuEvent,
  FromYuyuEventKind,
  FromWorkAskKind,
  GenUiChartPoint,
  InterruptedResumeWaiting,
  MarketPublishConverted,
  MarketPublishFinding,
  MarketPublishFromTask,
  MarketPublishPluginInfo,
  RemoteDelegationEntry,
  RemoteDelegationOutcome,
  RemoteDelegationPhase,
  RemoteDelegationRecord,
  SessionBranchNode,
  SessionBranchesResult,
  StepCheckData,
  StepCheckKind,
  StepCheckLine,
  StepCheckNext,
  StepCheckNextKind,
  StepCheckPickItem,
  SurfaceAccessBrowserUpload,
  SurfaceAccessKind,
  SurfaceAccessUploadFile,
  SwarmMemberLite,
  SwarmMemberStateLite,
  SwarmReceiptEntry,
  SwarmSnapshotLite,
  WorkflowSuggestionAnswer,
  WorkflowSuggestionItem,
  WorkflowSuggestionProgress,
  WorkflowSuggestionPurpose,
  WorkflowSuggestionSource,
  WorkflowSuggestionTool,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { genUiStateValues, hostMessage } from '../../../../../yuyu_kit/src/main/ets/index';
import { parseWorkflowDefinition } from './WorkflowProtocol';

type WireObject = Record<string, unknown>;

function asObject(value: unknown): WireObject | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as WireObject;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asInt(value: unknown): number | undefined {
  const n = asNumber(value);
  return n !== undefined ? Math.round(n) : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] === 'string') out.push(value[i] as string);
  }
  return out;
}

export function parseFromDevice(value: unknown): FromDevice | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const id = asString(obj.id);
  const name = asString(obj.name);
  if (id.length === 0 && name.length === 0) return undefined;
  return { id, name: name.length > 0 ? name : id };
}

// MARK: MCP Elicitation

function parseFormChoices(value: unknown): FormChoice[] {
  if (!Array.isArray(value)) return [];
  const out: FormChoice[] = [];
  for (let i = 0; i < value.length; i++) {
    const obj = asObject(value[i]);
    if (obj === undefined) continue;
    const val = asString(obj.value);
    const label = asString(obj.label) || val;
    if (val.length > 0 || label.length > 0) out.push({ value: val, label });
  }
  return out;
}

function parseFormField(value: unknown): ElicitationFormField | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const key = asString(obj.key);
  if (key.length === 0) return undefined;
  const title = asString(obj.title) || key;
  const description = asOptionalString(obj.description);
  const required = obj.required === true;
  const type = asString(obj.type);
  if (type === 'text') {
    return {
      key,
      title,
      description,
      required,
      kind: 'text',
      format: asOptionalString(obj.format),
      minLength: asInt(obj.minLength),
      maxLength: asInt(obj.maxLength),
      defaultText: typeof obj.default === 'string' ? obj.default : undefined,
    };
  }
  if (type === 'number') {
    return {
      key,
      title,
      description,
      required,
      kind: 'number',
      integer: obj.integer === true,
      minimum: asNumber(obj.minimum),
      maximum: asNumber(obj.maximum),
      defaultNumber: asNumber(obj.default),
    };
  }
  if (type === 'boolean') {
    return {
      key,
      title,
      description,
      required,
      kind: 'boolean',
      defaultBoolean: typeof obj.default === 'boolean' ? obj.default : undefined,
    };
  }
  if (type === 'choice') {
    return {
      key,
      title,
      description,
      required,
      kind: 'choice',
      choices: parseFormChoices(obj.choices),
      defaultChoice: typeof obj.default === 'string' ? obj.default : undefined,
    };
  }
  if (type === 'choices') {
    return {
      key,
      title,
      description,
      required,
      kind: 'choices',
      choices: parseFormChoices(obj.choices),
      minItems: asInt(obj.minItems),
      maxItems: asInt(obj.maxItems),
      defaultChoices: Array.isArray(obj.default) ? asStringArray(obj.default) : undefined,
    };
  }
  return {
    key,
    title,
    description,
    required,
    kind: 'unsupported',
    unsupportedType: type || 'unknown',
  };
}

export function parsePendingElicitation(value: unknown): PendingElicitation | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const kind = asString(obj.kind);
  const server = asString(obj.server);
  const message = asString(obj.message);
  if (kind === 'form') {
    if (server.length === 0) return undefined;
    const rawFields = Array.isArray(obj.fields) ? obj.fields : [];
    const fields: ElicitationFormField[] = [];
    for (let i = 0; i < rawFields.length; i++) {
      const parsed = parseFormField(rawFields[i]);
      if (parsed !== undefined) fields.push(parsed);
    }
    return { kind: 'form', server, message, fields };
  }
  if (kind === 'url') {
    const url = asString(obj.url);
    if (server.length === 0 || url.length === 0) return undefined;
    return { kind: 'url', server, message, url };
  }
  return { kind: 'other', server, message };
}

export function parseAskedElicitation(value: unknown): AskedElicitation | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const server = asString(obj.server);
  const kind = asString(obj.kind);
  if (server.length === 0 || kind.length === 0) return undefined;
  return { server, kind, url: asOptionalString(obj.url) };
}

export function parseAnsweredFields(value: unknown): AnsweredField[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: AnsweredField[] = [];
  for (let i = 0; i < value.length; i++) {
    const obj = asObject(value[i]);
    if (obj === undefined) continue;
    out.push({ title: asString(obj.title), value: asString(obj.value) });
  }
  return out;
}

export function parseAnsweredQuestions(value: unknown): QuestionResult[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: QuestionResult[] = [];
  for (let i = 0; i < value.length; i++) {
    const obj = asObject(value[i]);
    if (obj === undefined) continue;
    out.push({
      question: asString(obj.question),
      answer: typeof obj.answer === 'string' ? obj.answer : undefined,
      answered: obj.answered === true,
      secret: obj.answered === true && obj.answer === undefined ? true : undefined,
    });
  }
  return out;
}

export function encodeElicitationValues(values: Record<string, ElicitationFormValue>): WireObject {
  const out: WireObject = {};
  const keys = Object.keys(values);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = values[k];
    if (v.kind === 'text' && v.text !== undefined) {
      out[k] = v.text;
    } else if (v.kind === 'number' && v.number !== undefined && Number.isFinite(v.number)) {
      out[k] = Math.round(v.number) === v.number && Math.abs(v.number) < 9e15 ? Math.trunc(v.number) : v.number;
    } else if (v.kind === 'bool' && v.bool !== undefined) {
      out[k] = v.bool;
    } else if (v.kind === 'list' && v.list !== undefined) {
      out[k] = v.list.slice();
    }
  }
  return out;
}

// MARK: Device Access

export function parseDeviceAccessEntry(raw: WireObject): DeviceAccessEntry | undefined {
  const id = asString(raw.id);
  const deviceId = asString(raw.deviceId);
  const deviceName = asString(raw.deviceName);
  if (id.length === 0 || deviceId.length === 0) return undefined;
  const rawDecision = asString(raw.decision);
  let decision: DeviceAccessAnswer | undefined;
  if (rawDecision === 'session' || rawDecision === 'always' || rawDecision === 'deny' || rawDecision === 'timeout') {
    decision = rawDecision;
  }
  return {
    id,
    deviceId,
    deviceName: deviceName.length > 0 ? deviceName : deviceId,
    decision,
    expiresAt: asNumber(raw.expiresAt),
    revoked: raw.revoked === true ? true : undefined,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Project MCP & Project Settings

export function parseProjectMcpEntry(raw: WireObject): ProjectMcpEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const servers: ProjectMcpServer[] = [];
  if (Array.isArray(raw.servers)) {
    for (let i = 0; i < raw.servers.length; i++) {
      const s = asObject(raw.servers[i]);
      if (s === undefined) continue;
      const name = asString(s.name);
      const target = asString(s.target);
      if (name.length > 0 || target.length > 0) servers.push({ name, target });
    }
  }
  let items: ProjectMcpItem[] | undefined;
  if (Array.isArray(raw.items)) {
    items = [];
    for (let i = 0; i < raw.items.length; i++) {
      const it = asObject(raw.items[i]);
      if (it === undefined) continue;
      const rawKind = asString(it.kind);
      const kind: ProjectMcpItemKind =
        rawKind === 'hook' || rawKind === 'plugin' || rawKind === 'command' ||
        rawKind === 'env' || rawKind === 'provider' || rawKind === 'setting'
          ? rawKind : 'other';
      items.push({ kind, target: asString(it.target) });
    }
  }
  const files = Array.isArray(raw.files) ? asStringArray(raw.files) : undefined;
  const selfRun = Array.isArray(raw.selfRun) ? asStringArray(raw.selfRun) : undefined;
  const rawDecision = asString(raw.decision);
  let decision: ProjectMcpAnswer | undefined;
  if (rawDecision === 'use' || rawDecision === 'all' || rawDecision === 'skip' || rawDecision === 'timeout') {
    decision = rawDecision;
  }
  return {
    id,
    servers,
    items,
    files,
    selfRun,
    instructions: raw.instructions === true ? true : undefined,
    folderTrust: raw.folderTrust === true ? true : undefined,
    notice: raw.notice === true ? true : undefined,
    decision,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Project Hooks

export function parseProjectHooksEntry(raw: WireObject): ProjectHooksEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const hooks: ProjectHookSpec[] = [];
  if (Array.isArray(raw.hooks)) {
    for (let i = 0; i < raw.hooks.length; i++) {
      const h = asObject(raw.hooks[i]);
      if (h === undefined) continue;
      hooks.push({ event: asString(h.event), target: asString(h.target) });
    }
  }
  const rawDecision = asString(raw.decision);
  let decision: ProjectHooksAnswer | undefined;
  if (rawDecision === 'use' || rawDecision === 'all' || rawDecision === 'skip' || rawDecision === 'timeout') {
    decision = rawDecision;
  }
  return {
    id,
    hooks,
    decision,
    device: parseFromDevice(raw.device),
  };
}

// MARK: MCP Library Change

function parseMcpChangeServer(value: unknown): McpChangeServer | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const serverId = asString(obj.serverId);
  const name = asString(obj.name);
  const title = asString(obj.title) || name;
  const type = asString(obj.type);
  const target = asString(obj.target);
  if (serverId.length === 0 && name.length === 0) return undefined;
  const values: McpChangeValue[] = [];
  if (Array.isArray(obj.values)) {
    for (let i = 0; i < obj.values.length; i++) {
      const v = asObject(obj.values[i]);
      if (v === undefined) continue;
      const st = asString(v.state);
      const state: 'reference' | 'unset' | 'fixed' =
        st === 'reference' || st === 'unset' || st === 'fixed' ? st : 'fixed';
      values.push({ name: asString(v.name), state, reference: asOptionalString(v.reference) });
    }
  }
  const agents = Array.isArray(obj.agents) ? asStringArray(obj.agents) : undefined;
  return {
    serverId,
    name,
    title,
    type,
    transport: asOptionalString(obj.transport),
    target,
    oauth: typeof obj.oauth === 'boolean' ? obj.oauth : undefined,
    values,
    agents,
  };
}

function parseMcpChangeSwitch(value: unknown): McpChangeSwitch | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const rawTarget = asObject(obj.target);
  if (rawTarget === undefined) return undefined;
  const tKind = asString(rawTarget.kind);
  let target: McpChangeTarget | undefined;
  if (tKind === 'server') target = { kind: 'server' };
  else if (tKind === 'agent') target = { kind: 'agent', agentId: asString(rawTarget.agentId) };
  else if (tKind === 'project') target = { kind: 'project', path: asString(rawTarget.path) };
  else if (tKind === 'tool') target = { kind: 'tool', tool: asString(rawTarget.tool) };
  if (target === undefined) return undefined;
  return {
    serverId: asString(obj.serverId),
    title: asString(obj.title),
    target,
    from: obj.from === true,
    to: obj.to === true,
  };
}

function parseMcpChangeCheck(value: unknown): McpChangeCheck | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const st = asString(obj.state);
  if (st === 'connected') return { state: 'connected', tools: asInt(obj.tools) ?? 0 };
  if (st === 'needs-sign-in') return { state: 'needs-sign-in' };
  if (st === 'project-only') return { state: 'project-only' };
  if (st === 'error') return { state: 'error', reason: asString(obj.reason) };
  return undefined;
}

export function parseMcpChangeEntry(raw: WireObject): McpChangeEntry | undefined {
  const id = asString(raw.id);
  const rawAction = asString(raw.action);
  if (id.length === 0 || (rawAction !== 'add' && rawAction !== 'switch')) return undefined;
  const action: McpChangeAction = rawAction;
  const items: McpChangeSwitch[] = [];
  if (Array.isArray(raw.items)) {
    for (let i = 0; i < raw.items.length; i++) {
      const parsed = parseMcpChangeSwitch(raw.items[i]);
      if (parsed !== undefined) items.push(parsed);
    }
  }
  const undoable = Array.isArray(raw.restore) && raw.restore.length > 0;
  const expiresAt = asNumber(raw.expiresAt) ?? 0;
  let outcome: McpChangeOutcome | undefined;
  const rawOutcome = asObject(raw.outcome);
  if (rawOutcome !== undefined) {
    const kind = asString(rawOutcome.kind);
    if (kind === 'done') {
      outcome = {
        kind: 'done',
        check: parseMcpChangeCheck(rawOutcome.check),
        undone: rawOutcome.undone === true,
        stale: rawOutcome.stale === true,
      };
    } else if (kind === 'declined' || kind === 'expired' || kind === 'ended') {
      outcome = { kind };
    } else if (kind === 'failed') {
      outcome = { kind: 'failed', message: asString(rawOutcome.message) };
    } else if (kind.length > 0) {
      outcome = { kind: 'other', rawKind: kind };
    }
  }
  return {
    id,
    action,
    server: parseMcpChangeServer(raw.server),
    items,
    undoable,
    expiresAt,
    outcome,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Host Request (browser_origin, computer_app, computer_setup)

function parseSetupSteps(value: unknown): ComputerSetupStep[] {
  if (!Array.isArray(value)) return [];
  const out: ComputerSetupStep[] = [];
  for (let i = 0; i < value.length; i++) {
    const s = asString(value[i]);
    if (s === 'enable' || s === 'accessibility' || s === 'screen-recording') out.push(s);
  }
  return out;
}

export function parseHostRequestEntry(kind: string, raw: WireObject): HostRequestEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  let subjectKind: 'site' | 'app' | 'computer_setup';
  let origin: string | undefined;
  let appName: string | undefined;
  if (kind === 'browser_origin') {
    origin = asString(raw.origin);
    if (origin.length === 0) return undefined;
    subjectKind = 'site';
  } else if (kind === 'computer_app') {
    appName = asString(raw.appName);
    if (appName.length === 0) return undefined;
    subjectKind = 'app';
  } else if (kind === 'computer_setup') {
    subjectKind = 'computer_setup';
  } else {
    return undefined;
  }
  const rawAnswer = kind === 'computer_setup' ? asString(raw.outcome) : asString(raw.decision);
  let answer: HostRequestAnswer | undefined;
  let unknownAnswer: string | undefined;
  if (rawAnswer.length > 0) {
    if (rawAnswer === 'session' || rawAnswer === 'project' || rawAnswer === 'always' ||
      rawAnswer === 'deny' || rawAnswer === 'timeout' || rawAnswer === 'ready' || rawAnswer === 'declined') {
      answer = rawAnswer;
    } else {
      answer = 'other';
      unknownAnswer = rawAnswer;
    }
  }
  return {
    id,
    subjectKind,
    origin,
    appName,
    answer,
    rawAnswer: unknownAnswer,
    device: parseFromDevice(raw.device),
    expiresAt: asNumber(raw.expiresAt),
    steps: parseSetupSteps(raw.steps),
    done: parseSetupSteps(raw.done),
  };
}

// MARK: Memory Write & Global Proposal

export function parseMemoryWriteEntry(raw: WireObject): MemoryWriteEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const rawLayer = asString(raw.layer);
  const rawAction = asString(raw.action);
  const rawStatus = asString(raw.status);
  const layer: MemoryLayer = rawLayer === 'bot' ? 'bot' : (rawLayer === 'global' ? 'global' : 'project');
  const action: MemoryAction =
    rawAction === 'update' || rawAction === 'forget' ? rawAction : 'remember';
  const status: MemoryStatus =
    rawStatus === 'undone' || rawStatus === 'proposed' || rawStatus === 'accepted' || rawStatus === 'declined'
      ? rawStatus : 'written';
  const rawDraft = asObject(raw.draft);
  let draft: MemoryDraft | undefined;
  if (rawDraft !== undefined) {
    draft = {
      title: asString(rawDraft.title),
      description: asString(rawDraft.description),
      body: asString(rawDraft.body),
    };
  }
  const title = asString(raw.title) || asString(raw.summary) || (draft?.title ?? '');
  return {
    id,
    layer,
    action,
    memoryId: asOptionalString(raw.memoryId),
    title,
    status,
    undo: asOptionalString(raw.undo),
    draft,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Control Ask & Control Note

function parseControlSurface(value: unknown): ControlSurface | undefined {
  const s = asString(value);
  if (s === 'browser' || s === 'device' || s === 'terminal' || s === 'computer') return s;
  return undefined;
}

export function parseControlAskEntry(raw: WireObject): ControlAskEntry | undefined {
  const id = asString(raw.id);
  const surface = parseControlSurface(raw.surface);
  if (id.length === 0 || surface === undefined) return undefined;
  const rawStep = asString(raw.step);
  const step: ControlAskStep =
    rawStep === 'sign_in' || rawStep === 'code' || rawStep === 'check' ? rawStep : 'other';
  const rawOutcome = asString(raw.outcome);
  let outcome: ControlAskOutcome | undefined;
  if (rawOutcome === 'done' || rawOutcome === 'skipped' || rawOutcome === 'ended') outcome = rawOutcome;
  return {
    id,
    surface,
    step,
    target: asOptionalString(raw.target),
    reason: asString(raw.reason),
    outcome,
    device: parseFromDevice(raw.device),
  };
}

export function parseControlNoteEntry(raw: WireObject): ControlNoteEntry | undefined {
  const id = asString(raw.id);
  const surface = parseControlSurface(raw.surface);
  if (id.length === 0 || surface === undefined) return undefined;
  const event = asString(raw.event);
  if (event === 'handed_back') {
    return { id, surface, event: 'handed_back', durationMs: asNumber(raw.durationMs) ?? 0 };
  }
  if (event === 'paused') {
    return { id, surface, event: 'paused', app: asString(raw.app) };
  }
  if (event === 'used') {
    return { id, surface, event: 'used', name: asString(raw.name) };
  }
  return { id, surface, event: 'other', name: asOptionalString(raw.name), app: asOptionalString(raw.app), rawEvent: event };
}

// MARK: Settings Change

export function parseSettingsChangeEntry(raw: WireObject): SettingsChangeEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0 || !Array.isArray(raw.items)) return undefined;
  const items: SettingsChangeItem[] = [];
  for (let i = 0; i < raw.items.length; i++) {
    const it = asObject(raw.items[i]);
    if (it === undefined) continue;
    const fromObj = asObject(it.from);
    const toObj = asObject(it.to);
    items.push({
      id: asString(it.id),
      place: asString(it.place),
      name: asString(it.name),
      from: { text: asString(fromObj?.text) },
      to: { text: asString(toObj?.text) },
      warning: asOptionalString(it.warning),
      section: asString(it.section),
      item: asOptionalString(it.item),
      row: asString(it.row),
    });
  }
  let outcome: SettingsChangeOutcome | undefined;
  const rawOutcome = asObject(raw.outcome);
  if (rawOutcome !== undefined) {
    const kind = asString(rawOutcome.kind);
    if (kind === 'changed') {
      outcome = { kind: 'changed', undone: rawOutcome.undone === true, stale: rawOutcome.stale === true };
    } else if (kind === 'declined' || kind === 'expired' || kind === 'ended') {
      outcome = { kind };
    } else if (kind === 'failed') {
      outcome = { kind: 'failed', message: asString(rawOutcome.message) };
    } else if (kind.length > 0) {
      outcome = { kind: 'other', rawKind: kind };
    }
  }
  return {
    id,
    items,
    asked: raw.asked === true,
    expiresAt: asNumber(raw.expiresAt),
    outcome,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Surface Access

export function parseSurfaceAccessEntry(raw: WireObject): SurfaceAccessEntry | undefined {
  const id = asString(raw.id);
  const rawSurface = asString(raw.surface);
  if (id.length === 0 || (rawSurface !== 'terminal' && rawSurface !== 'browser')) return undefined;
  const surface: SurfaceAccessKind = rawSurface;
  const rawDecision = asString(raw.decision);
  let decision: SurfaceAccessAnswer | undefined;
  if (rawDecision === 'allow' || rawDecision === 'deny' || rawDecision === 'timeout') decision = rawDecision;
  let browserUpload: SurfaceAccessBrowserUpload | undefined;
  const rawUpload = asObject(raw.browserUpload);
  if (rawUpload !== undefined) {
    const uploadUrl = asString(rawUpload.url);
    const files: SurfaceAccessUploadFile[] = [];
    if (Array.isArray(rawUpload.files)) {
      for (let i = 0; i < rawUpload.files.length; i++) {
        const f = asObject(rawUpload.files[i]);
        if (f === undefined) continue;
        const path = asString(f.path);
        const name = asString(f.name) || path.split('/').pop() || path;
        if (path.length === 0 && name.length === 0) continue;
        files.push({ path, name, size: Math.max(0, asInt(f.size) ?? 0) });
      }
    }
    if (uploadUrl.length > 0 || files.length > 0) {
      browserUpload = { url: uploadUrl, files };
    }
  }
  return {
    id,
    surface,
    targetId: asString(raw.targetId),
    targetName: asString(raw.targetName),
    readOnly: raw.readOnly === true ? true : undefined,
    passwords: raw.passwords === true ? true : undefined,
    rename: typeof raw.rename === 'string' ? raw.rename : undefined,
    browserTarget: raw.browserTarget === true ? true : undefined,
    browserUpload,
    decision,
    expiresAt: asNumber(raw.expiresAt),
    revoked: raw.revoked === true ? true : undefined,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Problem Report

export function parseProblemReportEntry(raw: WireObject): ProblemReportEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  let outcome: ProblemReportOutcome | undefined;
  const rawOutcome = asObject(raw.outcome);
  if (rawOutcome !== undefined) {
    const kind = asString(rawOutcome.kind);
    if (kind === 'sent') outcome = { kind: 'sent', reportId: asString(rawOutcome.reportId) };
    else if (kind === 'saved') outcome = { kind: 'saved' };
    else if (kind === 'skipped') outcome = { kind: 'skipped' };
    else if (kind.length > 0) outcome = { kind: 'other', rawKind: kind };
  }
  return {
    id,
    title: asString(raw.title),
    details: asString(raw.details),
    error: asOptionalString(raw.error),
    outcome,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Market Publish

export function parseMarketPublishEntry(raw: WireObject): MarketPublishEntry | undefined {
  const id = asString(raw.id);
  const rawAction = asString(raw.action);
  const itemObj = asObject(raw.item);
  if (id.length === 0 || (rawAction !== 'publish' && rawAction !== 'unlist' && rawAction !== 'delete') || itemObj === undefined) {
    return undefined;
  }
  const action: MarketPublishAction = rawAction;
  const rawVis = asString(raw.visibility);
  const visibility: MarketPublishVisibility =
    rawVis === 'private' || rawVis === 'unlisted' ? rawVis : 'public';

  const adds: MarketPublishAdds[] = [];
  if (Array.isArray(raw.adds)) {
    for (let i = 0; i < raw.adds.length; i++) {
      const a = asObject(raw.adds[i]);
      if (a === undefined) continue;
      adds.push({ label: asString(a.label), items: asStringArray(a.items) });
    }
  }
  const files: MarketPublishFile[] = [];
  if (Array.isArray(raw.files)) {
    for (let i = 0; i < raw.files.length; i++) {
      const f = asObject(raw.files[i]);
      if (f === undefined) continue;
      files.push({ path: asString(f.path), size: asInt(f.size) ?? 0 });
    }
  }
  let changes: MarketPublishChange[] | undefined;
  if (Array.isArray(raw.changes)) {
    changes = [];
    for (let i = 0; i < raw.changes.length; i++) {
      const ch = asObject(raw.changes[i]);
      if (ch === undefined) continue;
      changes.push({
        status: asString(ch.status),
        path: asString(ch.path),
        added: asInt(ch.added),
        removed: asInt(ch.removed),
      });
    }
  }
  let outcome: MarketPublishOutcome | undefined;
  const rawOutcome = asObject(raw.outcome);
  if (rawOutcome !== undefined) {
    const kind = asString(rawOutcome.kind);
    if (kind === 'publishing' || kind === 'unlisting' || kind === 'deleting' ||
      kind === 'unlisted' || kind === 'deleted' ||
      kind === 'later' || kind === 'expired' || kind === 'ended' || kind === 'interrupted') {
      outcome = { kind };
    } else if (kind === 'published') {
      const handle = asString(rawOutcome.handle);
      const version = asString(rawOutcome.version);
      const findings: MarketPublishFinding[] = [];
      if (Array.isArray(rawOutcome.findings)) {
        for (let i = 0; i < rawOutcome.findings.length; i++) {
          const fo = asObject(rawOutcome.findings[i]);
          if (fo === undefined) continue;
          const msg = asString(fo.message) || asString(fo.detail) || asString(fo.rule);
          if (msg.length === 0) continue;
          findings.push({
            severity: asOptionalString(fo.severity),
            rule: asOptionalString(fo.rule),
            path: asOptionalString(fo.path),
            message: msg,
          });
        }
      }
      outcome = {
        kind: rawOutcome.held === true ? 'held' : 'published',
        listingId: asOptionalString(rawOutcome.listingId),
        handle,
        version,
        holdReason: asOptionalString(rawOutcome.holdReason),
        findings: findings.length > 0 ? findings : undefined,
      };
    } else if (kind === 'failed') {
      const problems: MarketPublishProblem[] = [];
      if (Array.isArray(rawOutcome.problems)) {
        for (let i = 0; i < rawOutcome.problems.length; i++) {
          const p = asObject(rawOutcome.problems[i]);
          if (p !== undefined) {
            problems.push({ path: asOptionalString(p.path), message: asString(p.message) });
          }
        }
      }
      outcome = { kind: 'failed', message: asString(rawOutcome.message), problems };
    } else if (kind.length > 0) {
      outcome = { kind: 'other', rawKind: kind };
    }
  }
  const publisherObj = asObject(raw.publisher);
  const workflowObj = asObject(raw.workflow);
  const workflowStepCount = workflowObj !== undefined && Array.isArray(workflowObj.steps)
    ? workflowObj.steps.length
    : undefined;
  let plugin: MarketPublishPluginInfo | undefined;
  const pluginObj = asObject(raw.plugin);
  if (pluginObj !== undefined) {
    const scriptObj = asObject(pluginObj.script);
    plugin = {
      scriptEntry: asOptionalString(scriptObj?.entry),
      scriptApi: asInt(scriptObj?.api),
      permissions: asStringArray(pluginObj.permissions),
      notes: asStringArray(pluginObj.notes),
    };
  }
  let converted: MarketPublishConverted | undefined;
  const convObj = asObject(raw.converted);
  if (convObj !== undefined) {
    converted = {
      fromHarness: asOptionalString(convObj.from) ?? asOptionalString(convObj.harness),
      leftOut: asStringArray(convObj.leftOut),
      changed: asStringArray(convObj.changed),
    };
  }
  let fromTask: MarketPublishFromTask | undefined;
  const taskObj = asObject(raw.fromTask);
  if (taskObj !== undefined) {
    const taskId = asString(taskObj.taskId);
    const title = asString(taskObj.title);
    if (taskId.length > 0 || title.length > 0) {
      fromTask = {
        taskId,
        title,
        sameFlow: taskObj.sameFlow === true,
        changes: asOptionalString(taskObj.changes),
      };
    }
  }
  return {
    id,
    action,
    item: {
      name: asString(itemObj.name),
      slug: asString(itemObj.slug),
      kind: asString(itemObj.kind),
      harness: asOptionalString(itemObj.harness),
      description: asString(itemObj.description),
    },
    listingId: asOptionalString(raw.listingId),
    version: asOptionalString(raw.version),
    previous: asOptionalString(raw.previous),
    installs: asInt(raw.installs) ?? 0,
    visibility,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    adds,
    runs: asStringArray(raw.runs),
    manifest: asOptionalString(raw.manifest),
    folder: asString(raw.folder),
    files,
    bytes: asInt(raw.bytes) ?? 0,
    changes,
    suggestedPublisher: asOptionalString(publisherObj?.suggested),
    workflowStepCount,
    plugin,
    converted,
    fromTask,
    expiresAt: asNumber(raw.expiresAt),
    outcome,
    device: parseFromDevice(raw.device),
  };
}

// MARK: Plugin Denial

export function parsePluginDenialEntry(raw: WireObject): PluginDenialEntry | undefined {
  const id = asString(raw.id);
  const plugin = asString(raw.plugin);
  const request = asString(raw.request);
  if (id.length === 0 || (plugin.length === 0 && request.length === 0)) return undefined;
  return { id, plugin, request, reason: asString(raw.reason) };
}

// MARK: Workflow Suggestions

const WORKFLOW_CARD_ID_RE = /\bwfs-[a-z2-7]{12}\b/;

export function extractWorkflowSuggestionId(raw: WireObject, outputText: string): string | undefined {
  const structured = asObject(raw.structured);
  const suggestion = asObject(structured?.suggestion);
  const direct = asString(suggestion?.id);
  if (direct.length > 0) return direct;
  if (outputText.includes('wfs-')) {
    const match = WORKFLOW_CARD_ID_RE.exec(outputText);
    if (match !== null) return match[0];
  }
  return undefined;
}

export function parseWorkflowSuggestion(value: unknown): WorkflowSuggestionItem | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const id = asString(obj.id);
  const sessionId = asString(obj.sessionId);
  if (id.length === 0 || sessionId.length === 0) return undefined;

  const rawPurpose = asString(obj.purpose);
  const purpose: WorkflowSuggestionPurpose =
    rawPurpose === 'start' || rawPurpose === 'save' ? rawPurpose : 'unknown';

  const rawSource = asObject(obj.source);
  const sourceKind = asString(rawSource?.kind);
  const source: WorkflowSuggestionSource =
    sourceKind === 'library'
      ? { kind: 'library', workflowId: asString(rawSource?.workflowId) }
      : sourceKind === 'marketplace'
        ? {
            kind: 'marketplace',
            listingId: asString(rawSource?.listingId),
            version: asString(rawSource?.version),
            handle: asString(rawSource?.handle),
            slug: asString(rawSource?.slug),
            official: rawSource?.official === true,
            installs: asInt(rawSource?.installs),
          }
        : sourceKind === 'draft'
          ? { kind: 'draft', draftId: asString(rawSource?.draftId) }
          : { kind: 'unknown' };

  const wfObj = asObject(obj.workflow);
  const workflowName = asString(wfObj?.name) || asString(obj.title) || id;
  const workflowDescription = asOptionalString(wfObj?.description);

  const tools: WorkflowSuggestionTool[] = [];
  if (Array.isArray(obj.tools)) {
    for (let i = 0; i < obj.tools.length; i++) {
      const t = asObject(obj.tools[i]);
      if (t === undefined) continue;
      tools.push({
        kind: asString(t.kind),
        ref: asString(t.ref),
        title: asString(t.title) || asString(t.ref),
        description: asOptionalString(t.description),
        setup: asString(t.setup) || 'none',
      });
    }
  }

  const factsObj = asObject(obj.facts);
  const rawAnswer = asObject(obj.answer);
  const ansKind = asString(rawAnswer?.kind);
  const parseProgress = (rawItems: unknown): WorkflowSuggestionProgress[] => {
    if (!Array.isArray(rawItems)) return [];
    const list: WorkflowSuggestionProgress[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const p = asObject(rawItems[i]);
      if (p === undefined) continue;
      const item = asObject(p.item);
      const ik = asString(item?.kind);
      let itemKind: WorkflowSuggestionProgress['itemKind'] = 'unknown';
      let title = '';
      let detail: string | undefined;
      if (ik === 'connected') {
        itemKind = 'connected';
        title = asString(item?.title) || asString(item?.ref);
      } else if (ik === 'add') {
        itemKind = 'add';
        title = asString(item?.name);
        detail = asOptionalString(item?.version);
      } else if (ik === 'install') {
        itemKind = 'install';
        title = asString(item?.title) || asString(item?.ref);
        detail = asOptionalString(item?.tool);
      } else if (ik === 'start') {
        itemKind = 'start';
        title = asString(item?.step);
      }
      const st = asString(p.state);
      const state: WorkflowSuggestionProgress['state'] =
        st === 'waiting' || st === 'running' || st === 'done' || st === 'failed' ? st : 'unknown';
      list.push({ itemKind, title, detail, state, error: asOptionalString(p.error) });
    }
    return list;
  };

  let answer: WorkflowSuggestionAnswer = { kind: 'unknown' };
  if (ansKind === 'waiting' || ansKind === 'declined' || ansKind === 'not_saved') {
    answer = { kind: ansKind };
  } else if (ansKind === 'starting' || ansKind === 'failed') {
    answer = { kind: ansKind, items: parseProgress(rawAnswer?.items) };
  } else if (ansKind === 'started') {
    answer = { kind: 'started', taskId: asString(rawAnswer?.taskId), items: parseProgress(rawAnswer?.items) };
  } else if (ansKind === 'saved') {
    answer = { kind: 'saved', workflowId: asString(rawAnswer?.workflowId) };
  }

  return {
    id,
    sessionId,
    purpose,
    source,
    workflowName,
    workflowDescription,
    workflow: parseWorkflowDefinition(obj.workflow),
    hash: asString(obj.hash),
    approves: obj.approves === true,
    task: asString(obj.task),
    title: asOptionalString(obj.title),
    pace: asString(obj.pace) || 'balanced',
    paceReason: asOptionalString(obj.paceReason),
    agentId: asString(obj.agentId),
    tools,
    facts: {
      pastMs: asNumber(factsObj?.pastMs),
      runs: asInt(factsObj?.runs) ?? 0,
      worktree: typeof factsObj?.worktree === 'boolean' ? factsObj.worktree : undefined,
    },
    answer,
    device: parseFromDevice(obj.device),
    createdAt: asNumber(obj.createdAt) ?? 0,
  };
}

// MARK: GenUI

function parseGenUiOptions(value: unknown): GenUiOption[] {
  if (!Array.isArray(value)) return [];
  const out: GenUiOption[] = [];
  for (let i = 0; i < value.length; i++) {
    const o = asObject(value[i]);
    if (o !== undefined) {
      const val = asString(o.value);
      out.push({ value: val, label: asString(o.label) || val, description: asOptionalString(o.description) });
    } else if (typeof value[i] === 'string') {
      const s = value[i] as string;
      out.push({ value: s, label: s });
    }
  }
  return out;
}

function parseGenUiNode(value: unknown, depth: number = 0): GenUiNode | undefined {
  if (depth > 16) return undefined;
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const type = asString(obj.type);
  if (type.length === 0) return undefined;

  let children: GenUiNode[] | undefined;
  if (Array.isArray(obj.children)) {
    children = [];
    for (let i = 0; i < obj.children.length; i++) {
      const c = parseGenUiNode(obj.children[i], depth + 1);
      if (c !== undefined) children.push(c);
    }
  }

  let tableColumns: GenUiTableColumn[] | undefined;
  let tableRows: Record<string, string>[] | undefined;
  if (Array.isArray(obj.columns)) {
    tableColumns = [];
    for (let i = 0; i < obj.columns.length; i++) {
      const col = asObject(obj.columns[i]);
      if (col !== undefined) {
        const key = asString(col.key) || String(i);
        tableColumns.push({ key, label: asString(col.label) || key });
      } else if (typeof obj.columns[i] === 'string') {
        const s = obj.columns[i] as string;
        tableColumns.push({ key: s, label: s });
      }
    }
  }
  if (Array.isArray(obj.rows)) {
    tableRows = [];
    for (let i = 0; i < obj.rows.length; i++) {
      const row = asObject(obj.rows[i]);
      if (row !== undefined) {
        const rec: Record<string, string> = {};
        const keys = Object.keys(row);
        for (let k = 0; k < keys.length; k++) {
          const val = row[keys[k]];
          rec[keys[k]] = typeof val === 'boolean' || asNumber(val) !== undefined ? String(val) : asString(val);
        }
        tableRows.push(rec);
      } else if (Array.isArray(obj.rows[i]) && tableColumns !== undefined) {
        const arr = obj.rows[i] as unknown[];
        const rec: Record<string, string> = {};
        for (let c = 0; c < tableColumns.length; c++) {
          const val = arr[c];
          rec[tableColumns[c].key] = typeof val === 'boolean' || asNumber(val) !== undefined ? String(val) : asString(val);
        }
        tableRows.push(rec);
      }
    }
  }

  let kvItems: GenUiKvItem[] | undefined;
  if (Array.isArray(obj.items)) {
    kvItems = [];
    for (let i = 0; i < obj.items.length; i++) {
      const it = asObject(obj.items[i]);
      if (it === undefined) continue;
      const val = typeof it.value === 'string'
        ? it.value
        : (typeof it.value === 'number' || typeof it.value === 'boolean' ? String(it.value) : asString(it.expr));
      kvItems.push({
        label: asString(it.label) || asString(it.key),
        value: val,
        mono: it.mono === true ? true : undefined,
      });
    }
  }

  let tabs: GenUiTabItem[] | undefined;
  if (Array.isArray(obj.tabs)) {
    tabs = [];
    for (let i = 0; i < obj.tabs.length; i++) {
      const t = asObject(obj.tabs[i]);
      if (t === undefined) continue;
      const tabChildren: GenUiNode[] = [];
      const rawTabChildren = Array.isArray(t.children) ? t.children : Array.isArray(t.body) ? t.body : [];
      for (let j = 0; j < rawTabChildren.length; j++) {
        const parsed = parseGenUiNode(rawTabChildren[j], depth + 1);
        if (parsed !== undefined) tabChildren.push(parsed);
      }
      tabs.push({
        id: asString(t.id) || String(i),
        label: asString(t.label) || asString(t.title) || String(i + 1),
        children: tabChildren,
      });
    }
  }

  let chartData: GenUiChartPoint[] | undefined;
  if (Array.isArray(obj.data)) {
    chartData = [];
    for (let i = 0; i < obj.data.length; i++) {
      const pt = asObject(obj.data[i]);
      if (pt === undefined) continue;
      const ptVal = asNumber(pt.value);
      if (ptVal === undefined) continue;
      chartData.push({
        label: asString(pt.label) || String(i + 1),
        value: ptVal,
        tone: asOptionalString(pt.tone),
        color: asOptionalString(pt.color),
        note: asOptionalString(pt.note),
      });
    }
  }

  let gapNum = asNumber(obj.gap);
  let gapSize: 'sm' | 'md' | 'lg' | undefined;
  if (typeof obj.gap === 'string') {
    if (obj.gap === 'sm') { gapSize = 'sm'; gapNum = 6; }
    else if (obj.gap === 'md') { gapSize = 'md'; gapNum = 10; }
    else if (obj.gap === 'lg') { gapSize = 'lg'; gapNum = 14; }
  }

  const rawDir = asString(obj.direction);
  const direction: 'vertical' | 'horizontal' | undefined =
    rawDir === 'horizontal' || rawDir === 'vertical' ? rawDir : undefined;

  const rawChartType = asString(obj.chartType);
  const chartType: 'bar' | 'line' | 'donut' | undefined =
    rawChartType === 'bar' || rawChartType === 'line' || rawChartType === 'donut' ? rawChartType : undefined;

  const rawBehavior = asString(obj.behavior);
  const behavior: 'submit' | 'reset' | 'copy' | undefined =
    rawBehavior === 'submit' || rawBehavior === 'reset' || rawBehavior === 'copy' ? rawBehavior : undefined;

  let min = asNumber(obj.min);
  let max = asNumber(obj.max);
  if (min !== undefined && max !== undefined && min > max) {
    const lower = max;
    max = min;
    min = lower;
  }
  const step = asNumber(obj.step);
  const maxLength = asInt(obj.maxLength);

  const resolvedAction = asOptionalString(obj.actionId) ?? asOptionalString(obj.action) ?? asOptionalString(obj.onClick);

  return {
    type,
    id: asOptionalString(obj.id),
    bind: asOptionalString(obj.bind) ?? asOptionalString(obj.stateKey) ?? asOptionalString(obj.name),
    label: asOptionalString(obj.label),
    text: asOptionalString(obj.text) ?? asOptionalString(obj.content) ?? asOptionalString(obj.markdown),
    title: asOptionalString(obj.title),
    subtitle: asOptionalString(obj.subtitle),
    description: asOptionalString(obj.description),
    placeholder: asOptionalString(obj.placeholder),
    tone: asOptionalString(obj.tone) ?? asOptionalString(obj.severity),
    action: resolvedAction,
    actionId: resolvedAction,
    variant: asOptionalString(obj.variant),
    behavior,
    copyText: asOptionalString(obj.copyText),
    summaryTemplate: asOptionalString(obj.summaryTemplate),
    value: typeof obj.value === 'string' || typeof obj.value === 'number' ? String(obj.value) : undefined,
    prefix: asOptionalString(obj.prefix),
    suffix: asOptionalString(obj.suffix),
    delta: asOptionalString(obj.delta),
    deltaTone: asOptionalString(obj.deltaTone),
    code: asOptionalString(obj.code),
    language: asOptionalString(obj.language),
    direction,
    gapSize,
    min,
    max,
    step: step !== undefined && step > 0 ? step : undefined,
    unit: asOptionalString(obj.unit),
    minDate: typeof obj.min === 'string' && obj.min.length > 0 ? obj.min : undefined,
    maxDate: typeof obj.max === 'string' && obj.max.length > 0 ? obj.max : undefined,
    multiline: obj.multiline === true ? true : undefined,
    maxLength: maxLength !== undefined && maxLength >= 0 ? maxLength : undefined,
    collapsible: obj.collapsible === true ? true : undefined,
    defaultOpen: typeof obj.defaultOpen === 'boolean' ? obj.defaultOpen : undefined,
    defaultTab: asOptionalString(obj.defaultTab),
    gap: gapNum,
    columns: typeof obj.columns === 'number' ? obj.columns : undefined,
    rows: typeof obj.rows === 'number' ? obj.rows : undefined,
    chartType,
    chartData,
    bindSelected: asOptionalString(obj.bindSelected),
    height: asInt(obj.height),
    options: Array.isArray(obj.options) ? parseGenUiOptions(obj.options) : undefined,
    tableColumns,
    tableRows,
    kvItems,
    tabs,
    children,
    disabled: obj.disabled === true ? true : undefined,
    required: obj.required === true ? true : undefined,
    progress: asNumber(obj.value) ?? asNumber(obj.progress),
  };
}

export function parseGenUiEntry(raw: WireObject): GenUiEntry | undefined {
  const id = asString(raw.id);
  const title = asString(raw.title);
  if (id.length === 0) return undefined;
  const rawMode = asString(raw.mode);
  const mode: GenUiMode = rawMode === 'html' ? 'html' : 'spec';
  const rawInteraction = asString(raw.interaction);
  const interaction: GenUiInteraction = rawInteraction === 'blocking' ? 'blocking' : 'passive';
  const rawStatus = asString(raw.status);
  const status: GenUiStatus =
    rawStatus === 'waiting' || rawStatus === 'submitted' || rawStatus === 'dismissed' ||
    rawStatus === 'expired' || rawStatus === 'active' || rawStatus === 'error'
      ? rawStatus : (interaction === 'blocking' ? 'waiting' : 'active');

  const specObj = asObject(raw.spec);
  let specBody: GenUiNode[] | undefined;
  if (specObj !== undefined && Array.isArray(specObj.body)) {
    specBody = [];
    for (let i = 0; i < specObj.body.length; i++) {
      const node = parseGenUiNode(specObj.body[i]);
      if (node !== undefined) specBody.push(node);
    }
  }
  const footerObj = asObject(specObj?.footer);
  let specFooterActions: GenUiFooterAction[] | undefined;
  if (footerObj !== undefined && Array.isArray(footerObj.actions)) {
    specFooterActions = [];
    for (let i = 0; i < footerObj.actions.length; i++) {
      const a = asObject(footerObj.actions[i]);
      if (a === undefined) continue;
      const action = asString(a.actionId) || asString(a.action) || asString(a.id) || 'submit';
      const label = asString(a.label) || action;
      const rawBeh = asString(a.behavior);
      const behavior: 'submit' | 'reset' | 'copy' | undefined =
        rawBeh === 'submit' || rawBeh === 'reset' || rawBeh === 'copy' ? rawBeh : undefined;
      specFooterActions.push({
        id: asOptionalString(a.id),
        actionId: action,
        action,
        label,
        variant: asOptionalString(a.variant),
        behavior,
        copyText: asOptionalString(a.copyText),
        summary: asOptionalString(a.summary),
        summaryTemplate: asOptionalString(a.summaryTemplate),
      });
    }
  }

  let submission: GenUiSubmission | undefined;
  const subObj = asObject(raw.submission);
  if (subObj !== undefined) {
    submission = {
      action: asString(subObj.action),
      label: asOptionalString(subObj.label),
      summary: asOptionalString(subObj.summary),
      submittedAt: asNumber(subObj.submittedAt),
    };
  }

  const stateObj = asObject(raw.state) ?? {};
  const initialStateObj = asObject(raw.initialState) ?? stateObj;

  return {
    id,
    title,
    mode,
    interaction,
    status,
    specSubtitle: asOptionalString(specObj?.subtitle),
    specBody,
    specFooterHint: asOptionalString(footerObj?.hint),
    specFooterActions,
    html: asOptionalString(raw.html),
    fallbackMarkdown: asOptionalString(raw.fallbackMarkdown),
    stateJson: JSON.stringify(genUiStateValues(stateObj as GenUiStateMap)),
    initialStateJson: JSON.stringify(genUiStateValues(initialStateObj as GenUiStateMap)),
    submission,
    artifactId: asOptionalString(raw.artifactId),
    device: parseFromDevice(raw.device),
    expiresAt: asNumber(raw.expiresAt),
    height: asInt(raw.height),
    error: asOptionalString(raw.error),
  };
}

// ============================================================================
// ============================================================================

function parseSshServerTier(value: unknown): SshServerTier {
  return value === 'production' ? 'production' : 'standard';
}

function parseSshAccessLevel(value: unknown): SshAccessLevel {
  return value === 'exec' ? 'exec' : 'read';
}

function parseSshDurationMinutes(value: unknown): SshLeaseDurationMinutes {
  if (value === 15 || value === 30 || value === 0) return value;
  return 30;
}

function parseSshAfter(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseSshEntryTargets(value: unknown): SshEntryTarget[] {
  if (!Array.isArray(value)) return [];
  const targets: SshEntryTarget[] = [];
  for (let i = 0; i < value.length; i++) {
    const obj = asObject(value[i]);
    if (obj === undefined) continue;
    const id = asString(obj.id);
    const alias = asString(obj.alias);
    const endpoint = asString(obj.endpoint);
    if (id.length === 0 && alias.length === 0 && endpoint.length === 0) continue;
    const target: SshEntryTarget = {
      id: id.length > 0 ? id : (alias.length > 0 ? alias : endpoint),
      alias: alias.length > 0 ? alias : (endpoint.length > 0 ? endpoint : id),
      endpoint,
      tier: parseSshServerTier(obj.tier),
    };
    const jumpAlias = asOptionalString(obj.jumpAlias);
    if (jumpAlias !== undefined) target.jumpAlias = jumpAlias;
    targets.push(target);
  }
  return targets;
}

function parseSshHighRiskMatches(value: unknown): SshHighRiskMatch[] {
  if (!Array.isArray(value)) return [];
  const matches: SshHighRiskMatch[] = [];
  for (let i = 0; i < value.length; i++) {
    const obj = asObject(value[i]);
    if (obj === undefined) continue;
    const id = asString(obj.id);
    const label = asString(obj.label);
    if (id.length === 0 && label.length === 0) continue;
    matches.push({ id: id.length > 0 ? id : label, label: label.length > 0 ? label : id });
  }
  return matches;
}

function parseSshAccessOutcome(value: unknown): SshAccessOutcome | null {
  const obj = asObject(value);
  if (obj === undefined) return null;
  const rawKind = asString(obj.kind);
  if (rawKind !== 'granted' && rawKind !== 'denied' && rawKind !== 'expired' && rawKind !== 'ended') {
    return null;
  }
  const kind: SshAccessOutcomeKind = rawKind;
  const out: SshAccessOutcome = { kind };
  if (kind === 'granted') {
    const leaseId = asOptionalString(obj.leaseId);
    if (leaseId !== undefined) out.leaseId = leaseId;
    if (obj.level === 'read' || obj.level === 'exec') {
      out.level = obj.level;
    }
    if (obj.durationMinutes === 15 || obj.durationMinutes === 30 || obj.durationMinutes === 0) {
      out.durationMinutes = obj.durationMinutes;
    }
    if (obj.revoked === true) out.revoked = true;
    const closedConnections = asInt(obj.closedConnections);
    if (closedConnections !== undefined) out.closedConnections = Math.max(0, closedConnections);
  }
  return out;
}

export function parseSshAccessEntry(raw: WireObject): SshAccessEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const entry: SshAccessEntry = {
    id,
    targets: parseSshEntryTargets(raw.targets),
    requestedLevel: parseSshAccessLevel(raw.requestedLevel),
    reason: asString(raw.reason),
    defaultDurationMinutes: parseSshDurationMinutes(raw.defaultDurationMinutes),
    expiresAt: asNumber(raw.expiresAt) ?? 0,
    outcome: parseSshAccessOutcome(raw.outcome),
    after: parseSshAfter(raw.after),
  };
  const groupLabel = asOptionalString(raw.groupLabel);
  if (groupLabel !== undefined) entry.groupLabel = groupLabel;
  const device = parseFromDevice(raw.device);
  if (device !== undefined) entry.device = device;
  return entry;
}

function parseSshExecNodeStatus(value: unknown): SshExecNodeStatus {
  if (
    value === 'ok' ||
    value === 'failed' ||
    value === 'timeout' ||
    value === 'skipped' ||
    value === 'cancelled'
  ) {
    return value;
  }
  return 'failed';
}

function parseSshExecNodeOutcome(value: unknown): SshExecNodeOutcome | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const serverId = asString(obj.serverId);
  const alias = asString(obj.alias);
  if (serverId.length === 0 && alias.length === 0) return undefined;
  const exitCodeRaw = asInt(obj.exitCode);
  const node: SshExecNodeOutcome = {
    serverId: serverId.length > 0 ? serverId : alias,
    alias: alias.length > 0 ? alias : serverId,
    status: parseSshExecNodeStatus(obj.status),
    exitCode: exitCodeRaw !== undefined ? exitCodeRaw : null,
    durationMs: Math.max(0, Math.round(asNumber(obj.durationMs) ?? 0)),
  };
  if (typeof obj.stdout === 'string') node.stdout = obj.stdout;
  if (typeof obj.stderr === 'string') node.stderr = obj.stderr;
  if (obj.truncated === true) node.truncated = true;
  const err = asOptionalString(obj.error);
  if (err !== undefined) node.error = err;
  return node;
}

function parseSshExecProgress(value: unknown): SshExecProgress | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const completed = Math.max(0, Math.round(asNumber(obj.completed) ?? 0));
  const total = Math.max(0, Math.round(asNumber(obj.total) ?? 0));
  const progress: SshExecProgress = { completed, total };
  const currentAlias = asOptionalString(obj.currentAlias);
  if (currentAlias !== undefined) progress.currentAlias = currentAlias;
  return progress;
}

function parseSshExecOutcome(value: unknown): SshExecOutcome | null {
  const obj = asObject(value);
  if (obj === undefined) return null;
  const rawKind = asString(obj.kind);
  if (
    rawKind !== 'done' &&
    rawKind !== 'stopped_on_error' &&
    rawKind !== 'canary_stopped' &&
    rawKind !== 'cancelled' &&
    rawKind !== 'denied' &&
    rawKind !== 'expired' &&
    rawKind !== 'ended'
  ) {
    return null;
  }
  const kind: SshExecOutcomeKind = rawKind;
  const out: SshExecOutcome = { kind };
  if (Array.isArray(obj.nodes)) {
    const nodes: SshExecNodeOutcome[] = [];
    for (let i = 0; i < obj.nodes.length; i++) {
      const parsed = parseSshExecNodeOutcome(obj.nodes[i]);
      if (parsed !== undefined) nodes.push(parsed);
    }
    out.nodes = nodes;
  }
  const stoppedAtAlias = asOptionalString(obj.stoppedAtAlias);
  if (stoppedAtAlias !== undefined) out.stoppedAtAlias = stoppedAtAlias;
  const durationMs = asNumber(obj.durationMs);
  if (durationMs !== undefined) out.durationMs = Math.max(0, Math.round(durationMs));
  return out;
}

function parseSshExecPhase(value: unknown, hasOutcome: boolean): SshExecPhase {
  if (
    value === 'pending_exec' ||
    value === 'canary_running' ||
    value === 'pending_rollout' ||
    value === 'rolling' ||
    value === 'settled'
  ) {
    return value;
  }
  return hasOutcome ? 'settled' : 'pending_exec';
}

export function parseSshExecEntry(raw: WireObject): SshExecEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const targets = parseSshEntryTargets(raw.targets);
  const outcome = parseSshExecOutcome(raw.outcome);
  const expiresNum = asNumber(raw.expiresAt);
  const entry: SshExecEntry = {
    id,
    targets,
    command: asString(raw.command),
    hasProduction: raw.hasProduction === true,
    highRiskMatches: parseSshHighRiskMatches(raw.highRiskMatches),
    defaultCanary: raw.defaultCanary === true,
    canaryTargetAlias: asString(raw.canaryTargetAlias) || (targets.length > 0 ? targets[0].alias : ''),
    fullAccessOverride: raw.fullAccessOverride === true,
    expiresAt: expiresNum !== undefined ? expiresNum : null,
    phase: parseSshExecPhase(raw.phase, outcome !== null),
    outcome,
    after: parseSshAfter(raw.after),
  };
  const cwd = asOptionalString(raw.cwd);
  if (cwd !== undefined) entry.cwd = cwd;
  const canaryResult = parseSshExecNodeOutcome(raw.canaryResult);
  if (canaryResult !== undefined) entry.canaryResult = canaryResult;
  const progress = parseSshExecProgress(raw.progress);
  if (progress !== undefined) entry.progress = progress;
  const device = parseFromDevice(raw.device);
  if (device !== undefined) entry.device = device;
  return entry;
}

export function parseSshAlertEntry(raw: WireObject): SshAlertEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const alertKind: SshAlertKind = raw.alertKind === 'host_key_mismatch' ? 'host_key_mismatch' : 'unverified_host';
  const entry: SshAlertEntry = {
    id,
    alertKind,
    serverId: asString(raw.serverId),
    alias: asString(raw.alias),
    endpoint: asString(raw.endpoint),
    after: parseSshAfter(raw.after),
  };
  const expectedAlgorithm = asOptionalString(raw.expectedAlgorithm);
  if (expectedAlgorithm !== undefined) entry.expectedAlgorithm = expectedAlgorithm;
  const expectedFingerprint = asOptionalString(raw.expectedFingerprint);
  if (expectedFingerprint !== undefined) entry.expectedFingerprint = expectedFingerprint;
  const receivedAlgorithm = asOptionalString(raw.receivedAlgorithm);
  if (receivedAlgorithm !== undefined) entry.receivedAlgorithm = receivedAlgorithm;
  const receivedFingerprint = asOptionalString(raw.receivedFingerprint);
  if (receivedFingerprint !== undefined) entry.receivedFingerprint = receivedFingerprint;
  return entry;
}

export function parseSshAccessLease(value: unknown): SshAccessLease | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const id = asString(obj.id);
  const sessionId = asString(obj.sessionId);
  if (id.length === 0 || sessionId.length === 0) return undefined;
  const expiresNum = asNumber(obj.expiresAt);
  const lease: SshAccessLease = {
    id,
    sessionId,
    agentName: asString(obj.agentName),
    serverIds: asStringArray(obj.serverIds),
    serverAliases: asStringArray(obj.serverAliases),
    tier: parseSshServerTier(obj.tier),
    level: parseSshAccessLevel(obj.level),
    createdAt: asNumber(obj.createdAt) ?? 0,
    expiresAt: expiresNum !== undefined ? expiresNum : null,
    approvedByDevice: asString(obj.approvedByDevice),
  };
  const groupLabel = asOptionalString(obj.groupLabel);
  if (groupLabel !== undefined) lease.groupLabel = groupLabel;
  return lease;
}

export function parseSshAccessLeases(value: unknown): SshAccessLease[] {
  if (!Array.isArray(value)) return [];
  const leases: SshAccessLease[] = [];
  for (let i = 0; i < value.length; i++) {
    const parsed = parseSshAccessLease(value[i]);
    if (parsed !== undefined) leases.push(parsed);
  }
  return leases;
}

// MARK: Visual Decision Cards (`decision`, `decisions.answer`, `decisions.undo`)

function parseDecisionCompareMode(value: unknown): DecisionCompareMode {
  const s = asString(value);
  if (s === 'side' || s === 'side_by_side') return 'side';
  if (s === 'flip') return 'flip';
  return 'swipe';
}

function parseDecisionStatus(value: unknown): DecisionStatus {
  const s = asString(value);
  if (s === 'waiting' || s === 'answered' || s === 'withdrawn' || s === 'expired') return s;
  return 'waiting';
}

function parseDecisionAnswerKind(value: unknown): DecisionAnswerKind | undefined {
  const s = asString(value);
  if (s === 'pick' || s === 'revise' || s === 'none') return s;
  return undefined;
}

function parseDecisionPreview(value: unknown): DecisionOptionPreview {
  const obj = asObject(value);
  if (obj === undefined) return { kind: 'none' };
  const kind = asString(obj.kind);
  const pngBlob = asOptionalString(obj.pngBlob);
  const width = asInt(obj.width);
  const height = asInt(obj.height);
  if (kind === 'image') {
    const blob = asOptionalString(obj.blob) ?? asOptionalString(obj.blobId) ?? asOptionalString(obj.blobHash);
    if (blob === undefined && pngBlob === undefined) return { kind: 'none' };
    const mime = asString(obj.mimeType) || asString(obj.mime) || 'image/png';
    return {
      kind: 'image',
      blob,
      blobId: blob ?? pngBlob,
      mimeType: mime,
      mime,
      pngBlob,
      width,
      height,
      alt: asOptionalString(obj.alt),
    };
  }
  if (kind === 'artifact') {
    const artifactId = asString(obj.artifactId);
    if (artifactId.length === 0) return { kind: 'none' };
    const ver = asInt(obj.artifactVersion) ?? asInt(obj.version);
    const frame = asOptionalString(obj.frame) ?? asOptionalString(obj.path) ?? asOptionalString(obj.page);
    return {
      kind: 'artifact',
      artifactId,
      artifactVersion: ver,
      version: ver,
      frame,
      path: frame,
      pngBlob,
      width,
      height,
    };
  }
  if (kind === 'html') {
    const htmlBlob = asOptionalString(obj.htmlBlob);
    const html = asOptionalString(obj.html);
    if (htmlBlob === undefined && html === undefined && pngBlob === undefined) return { kind: 'none' };
    return {
      kind: 'html',
      htmlBlob,
      html,
      pngBlob,
      width,
      height,
    };
  }
  return { kind: 'none' };
}

function parseDecisionAnswerDevice(value: unknown): FromDevice | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const id = asString(obj.id) || asString(obj.clientId);
  const name = asString(obj.name);
  if (id.length === 0 && name.length === 0) return undefined;
  return { id, name: name.length > 0 ? name : id };
}

function parseDecisionOptionsList(rawOptions: unknown): DecisionOption[] {
  const options: DecisionOption[] = [];
  if (!Array.isArray(rawOptions)) return options;
  for (let i = 0; i < rawOptions.length; i++) {
    const o = asObject(rawOptions[i]);
    if (o === undefined) continue;
    const optId = asString(o.id);
    if (optId.length === 0) continue;
    options.push({
      id: optId,
      label: asString(o.label) || optId,
      summary: asString(o.summary),
      then: asOptionalString(o.then),
      role: asOptionalString(o.role),
      recommended: o.recommended === true ? true : undefined,
      preview: parseDecisionPreview(o.preview),
    });
  }
  return options;
}

function parseDecisionAnswerObj(rawAnswer: unknown): DecisionAnswer | undefined {
  const rawAns = asObject(rawAnswer);
  if (rawAns === undefined) return undefined;
  const ansKind = parseDecisionAnswerKind(rawAns.kind);
  if (ansKind === undefined) return undefined;
  const answeredAt = asNumber(rawAns.answeredAt) ?? asNumber(rawAns.at) ?? 0;
  return {
    kind: ansKind,
    optionId: asOptionalString(rawAns.optionId),
    optionLabel: asOptionalString(rawAns.optionLabel),
    note: asOptionalString(rawAns.note),
    at: answeredAt,
    answeredAt,
    device: parseDecisionAnswerDevice(rawAns.device),
    pendingDispatch: rawAns.pendingDispatch === true ? true : undefined,
    undoUntil: asNumber(rawAns.undoUntil),
  };
}

function parseDecisionHistory(rawHistory: unknown): DecisionSnapshot[] | undefined {
  if (!Array.isArray(rawHistory)) return undefined;
  const out: DecisionSnapshot[] = [];
  for (let i = 0; i < rawHistory.length; i++) {
    const snap = asObject(rawHistory[i]);
    if (snap === undefined) continue;
    const ver = asInt(snap.version) ?? (i + 1);
    out.push({
      version: ver,
      title: asString(snap.title),
      context: asString(snap.context) || asString(snap.prompt),
      options: parseDecisionOptionsList(snap.options),
      compare: parseDecisionCompareMode(snap.compare),
      status: parseDecisionStatus(snap.status),
      answer: parseDecisionAnswerObj(snap.answer),
      fallbackMarkdown: asOptionalString(snap.fallbackMarkdown),
      at: asNumber(snap.at) ?? 0,
    });
  }
  return out.length > 0 ? out : undefined;
}

export function parseDecisionEntry(raw: WireObject): DecisionEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const options = parseDecisionOptionsList(raw.options);
  const answer = parseDecisionAnswerObj(raw.answer);
  const fallbackImages: DecisionFallbackImage[] = [];
  if (Array.isArray(raw.fallbackImages)) {
    for (let i = 0; i < raw.fallbackImages.length; i++) {
      const img = asObject(raw.fallbackImages[i]);
      if (img === undefined) continue;
      // Desktop schema: { optionId, label, image: ContentRef }
      const nestedImage = asObject(img.image);
      if (nestedImage !== undefined && asString(nestedImage.kind) === 'image') {
        const blobId = asString(nestedImage.blob) || asString(nestedImage.blobId);
        if (blobId.length === 0) continue;
        fallbackImages.push({
          optionId: asOptionalString(img.optionId),
          label: asOptionalString(img.label),
          blobId,
          mime: asString(nestedImage.mimeType) || asString(nestedImage.mime) || 'image/png',
          width: asInt(nestedImage.width),
          height: asInt(nestedImage.height),
          alt: asOptionalString(img.label) ?? asOptionalString(nestedImage.alt),
        });
        continue;
      }
      // Legacy flat schema: { blobId, mime, ... }
      const blobId = asString(img.blob) || asString(img.blobId);
      if (blobId.length === 0) continue;
      fallbackImages.push({
        optionId: asOptionalString(img.optionId),
        label: asOptionalString(img.label),
        blobId,
        mime: asString(img.mimeType) || asString(img.mime) || 'image/png',
        width: asInt(img.width),
        height: asInt(img.height),
        alt: asOptionalString(img.alt) ?? asOptionalString(img.label),
      });
    }
  }
  const contextText = asOptionalString(raw.context) ?? asOptionalString(raw.prompt);
  const createdAt = asNumber(raw.at) ?? asNumber(raw.createdAt) ?? 0;
  const updatedAt = asNumber(raw.updatedAt) ?? createdAt;
  return {
    id,
    version: asInt(raw.version),
    title: asString(raw.title),
    context: contextText,
    prompt: contextText,
    compare: parseDecisionCompareMode(raw.compare),
    options,
    blocking: raw.blocking === false ? false : true,
    status: parseDecisionStatus(raw.status),
    answer,
    history: parseDecisionHistory(raw.history),
    fallbackMarkdown: asOptionalString(raw.fallbackMarkdown),
    withdrawnReason: asOptionalString(raw.withdrawnReason),
    fallbackImages: fallbackImages.length > 0 ? fallbackImages : undefined,
    expiresAt: asNumber(raw.expiresAt),
    createdAt,
    updatedAt,
  };
}

export function encodeDecisionAnswerParams(
  sessionId: string,
  entryId: string,
  kind: DecisionAnswerKind,
  optionId?: string,
  note?: string,
): WireObject {
  const params: WireObject = {
    sessionId,
    entryId,
    kind,
  };
  if (optionId !== undefined && optionId.length > 0) params.optionId = optionId;
  if (note !== undefined && note.trim().length > 0) params.note = note.trim();
  return params;
}

export function encodeDecisionUndoParams(sessionId: string, entryId: string): WireObject {
  return { sessionId, entryId };
}

export function parseDecisionAnswerResult(value: unknown): DecisionAnswerResult {
  const obj = asObject(value);
  return {
    answeredAt: asNumber(obj?.answeredAt) ?? Date.now(),
    undoUntil: asNumber(obj?.undoUntil),
  };
}

export function parseDecisionUndoResult(value: unknown): DecisionUndoResult {
  const obj = asObject(value);
  return {
    dispatched: obj?.dispatched === true,
  };
}

// MARK: Remote Delegation Thread Entries (`remote_delegation`)

export function parseRemoteDelegationEntry(raw: WireObject): RemoteDelegationEntry | undefined {
  const id = asString(raw.id);
  const delegationId = asString(raw.delegationId);
  const rawPhase = asString(raw.phase);
  const targetSessionId = asString(raw.targetSessionId);
  if (id.length === 0 || delegationId.length === 0 || (rawPhase !== 'started' && rawPhase !== 'report') || targetSessionId.length === 0) {
    return undefined;
  }
  const phase: RemoteDelegationPhase = rawPhase;
  const rawOutcome = asString(raw.outcome);
  const outcome: RemoteDelegationOutcome | undefined =
    rawOutcome === 'completed' || rawOutcome === 'stopped' || rawOutcome === 'failed'
      ? rawOutcome
      : undefined;
  const targetHostId = typeof raw.targetHostId === 'string' && raw.targetHostId.length > 0 ? raw.targetHostId : null;
  const targetProjectPath = typeof raw.targetProjectPath === 'string' && raw.targetProjectPath.length > 0
    ? raw.targetProjectPath
    : null;
  const targetProjectName = typeof raw.targetProjectName === 'string' && raw.targetProjectName.length > 0
    ? raw.targetProjectName
    : null;
  const targetAgentId = asString(raw.targetAgentId);
  return {
    id,
    delegationId,
    phase,
    targetHostId,
    targetHostName: asString(raw.targetHostName),
    targetHostPlatform: asOptionalString(raw.targetHostPlatform),
    targetSessionId,
    targetProjectPath,
    targetProjectName,
    targetAgentId,
    targetAgentName: asString(raw.targetAgentName) || targetAgentId,
    targetTitle: asString(raw.targetTitle),
    promptPreview: asOptionalString(raw.promptPreview),
    outcome,
    summary: asOptionalString(raw.summary),
    error: asOptionalString(raw.error),
    at: asNumber(raw.at) ?? 0,
    after: typeof raw.after === 'string' ? raw.after : null,
  };
}

// MARK: macOS File Access Permission Cards (`file_access`, `fileAccess.decline`, `fileAccess.dismissFallback`)

export function parseFileAccessEntry(raw: WireObject): FileAccessEntry | undefined {
  const id = asString(raw.id);
  const rawSource = asString(raw.source);
  if (id.length === 0 || (rawSource !== 'tool' && rawSource !== 'fallback')) {
    return undefined;
  }
  const source: FileAccessSource = rawSource;
  const rawAccess = asString(raw.access);
  const access: FileAccessMode = rawAccess === 'write' ? 'write' : 'read';
  const rawOutcome = asString(raw.outcome);
  const outcome: FileAccessOutcome | undefined =
    rawOutcome === 'granted' || rawOutcome === 'copied' || rawOutcome === 'declined' || rawOutcome === 'not_applicable'
      ? rawOutcome
      : undefined;
  let copied: FileAccessCopiedFile[] | undefined;
  if (Array.isArray(raw.copied)) {
    copied = [];
    for (let i = 0; i < raw.copied.length; i++) {
      const c = asObject(raw.copied[i]);
      if (c === undefined) continue;
      const originalPath = asString(c.originalPath);
      const copiedPath = asString(c.copiedPath);
      const name = asString(c.name) || originalPath.split('/').pop() || '';
      if (originalPath.length === 0 && name.length === 0) continue;
      copied.push({ originalPath, copiedPath, name });
    }
    if (copied.length === 0) copied = undefined;
  }
  return {
    id,
    source,
    requestId: asInt(raw.requestId) ?? 0,
    paths: asStringArray(raw.paths),
    access,
    reason: asString(raw.reason),
    hasDirectory: raw.hasDirectory === true,
    outcome,
    copied,
    reopened: raw.reopened === true ? true : undefined,
    dismissed: raw.dismissed === true ? true : undefined,
    device: parseFromDevice(raw.device),
    after: typeof raw.after === 'string' ? raw.after : null,
  };
}

export function encodeFileAccessDeclineParams(sessionId: string, entryId: string): WireObject {
  return { sessionId, entryId };
}

export function encodeFileAccessDismissFallbackParams(sessionId: string, entryId: string): WireObject {
  return { sessionId, entryId };
}

// MARK: Kettu Resume / Retry / File-Access Divider & Inline Event (`from.event` / `raw.event`)

export function parseFromKettuEvent(raw: WireObject, carriedText?: string): FromYuyuEvent | undefined {
  const fromObj = asObject(raw.from);
  const trimmedCarried = carriedText !== undefined && carriedText.trim().length > 0 ? carriedText : undefined;
  const hostName = asOptionalString(fromObj?.hostName);
  const hostId = asOptionalString(fromObj?.hostId);
  // An empty sender id marks a notice for this session. Never link it to a fallback sender.
  const sessionId = asOptionalString(fromObj?.sessionId);

  const eventObj = asObject(fromObj?.event) ?? asObject(raw.event);
  if (eventObj !== undefined) {
    const rawKind = asString(eventObj.kind);
    if (rawKind.length === 0) return undefined;
    let kind: FromYuyuEventKind = 'other';
    const minutes = asNumber(eventObj.minutes);
    if (rawKind === 'work_stall' && minutes !== undefined && Number.isSafeInteger(minutes) && minutes >= 1) {
      kind = 'work_stall';
    } else if (rawKind === 'work_asks' || rawKind === 'resumed' || rawKind === 'retried' ||
      rawKind === 'file_access_reopened' || rawKind === 'file_access_allowed' ||
      rawKind === 'decision_answer' || rawKind === 'decision_undo' || rawKind === 'inbox_answer') {
      kind = rawKind;
    }
    const rawWaiting = asString(eventObj.waiting);
    const waiting: InterruptedResumeWaiting | undefined =
      rawWaiting === 'background' || rawWaiting === 'user' ? rawWaiting : undefined;
    const rawAsk = asString(eventObj.ask);
    const ask: FromWorkAskKind | undefined =
      rawAsk === 'permission' || rawAsk === 'question' || rawAsk === 'plan' || rawAsk === 'elicitation'
        ? rawAsk
        : undefined;
    const answer = parseDecisionAnswerKind(eventObj.answer);
    return {
      kind,
      minutes: kind === 'work_stall' ? minutes : undefined,
      sessionId,
      hostId,
      reason: asOptionalString(eventObj.reason) ?? asOptionalString(fromObj?.reason) ?? asOptionalString(raw.reason),
      waiting,
      version: asOptionalString(eventObj.version),
      label: asOptionalString(eventObj.label),
      ask,
      decisionId: asOptionalString(eventObj.decisionId),
      answer,
      optionId: asOptionalString(eventObj.optionId),
      optionLabel: asOptionalString(eventObj.optionLabel),
      note: asOptionalString(eventObj.note),
      title: asOptionalString(eventObj.title),
      inboxId: asOptionalString(eventObj.inboxId),
      inboxKind: asOptionalString(eventObj.inboxKind),
      answeredAt: asNumber(eventObj.answeredAt),
      hostName,
      carriedText: trimmedCarried,
      rawEvent: rawKind,
    };
  }

  // Legacy string event fallback
  const rawEvent = asString(fromObj?.event) || asString(raw.event);
  if (rawEvent.length === 0) return undefined;
  let kind: FromYuyuEventKind = 'other';
  if (rawEvent === 'resumed' || rawEvent === 'restart' || rawEvent === 'crash_recovery' ||
    rawEvent === 'update_resume' || rawEvent === 'limit_resume') {
    kind = 'resumed';
  } else if (rawEvent === 'retried' || rawEvent === 'retry' || rawEvent === 'auto_retry') {
    kind = 'retried';
  } else if (rawEvent === 'file_access_reopened') {
    kind = 'file_access_reopened';
  } else if (rawEvent === 'file_access_allowed') {
    kind = 'file_access_allowed';
  } else if (rawEvent === 'work_asks') {
    kind = 'work_asks';
  } else if (rawEvent === 'decision_answer') {
    kind = 'decision_answer';
  } else if (rawEvent === 'decision_undo') {
    kind = 'decision_undo';
  } else if (rawEvent === 'inbox_answer') {
    kind = 'inbox_answer';
  }
  return {
    kind,
    sessionId,
    hostId,
    reason: asOptionalString(fromObj?.reason) ?? asOptionalString(raw.reason),
    hostName,
    carriedText: trimmedCarried,
    rawEvent,
  };
}

// MARK: Swarm Snapshot & Receipt Entry

function parseSwarmMemberState(value: unknown, quotaPaused?: boolean): SwarmMemberStateLite {
  const s = asString(value);
  if (s === 'killed' || s === 'stopped') return s;
  if (quotaPaused === true) return 'quota_paused';
  if (s === 'working' || s === 'waiting' || s === 'quota_paused' || s === 'done') {
    return s;
  }
  if (s === 'running') return 'working';
  if (s === 'idle' || s === 'sleeping') return 'waiting';
  if (s === 'paused') return 'quota_paused';
  return 'waiting';
}

function parseSwarmMembers(value: unknown): SwarmMemberLite[] {
  if (!Array.isArray(value)) return [];
  const members: SwarmMemberLite[] = [];
  for (let i = 0; i < value.length; i++) {
    const m = asObject(value[i]);
    if (m === undefined) continue;
    const name = asString(m.name) || asString(m.id);
    if (name.length === 0) continue;
    const quotaPaused = m.quotaPaused === true ? true : undefined;
    members.push({
      name,
      role: asString(m.role) || 'worker',
      model: asOptionalString(m.model),
      state: parseSwarmMemberState(m.state ?? m.status, quotaPaused),
      quotaPaused,
      sessionId: asOptionalString(m.sessionId),
      quotaReason: asOptionalString(m.quotaReason),
    });
  }
  return members;
}

export function parseSwarmSnapshotLite(value: unknown): SwarmSnapshotLite | null {
  const obj = asObject(value);
  if (obj === undefined) return null;
  const members = parseSwarmMembers(obj.members ?? obj.workers);
  const id = asString(obj.id) || asString(obj.swarmId);
  const title = asString(obj.title) || asString(obj.name);
  if (id.length === 0 && title.length === 0 && members.length === 0) return null;
  const rawStatus = asString(obj.status);
  const status: 'active' | 'idle' | 'done' | 'stopped' =
    rawStatus === 'done' || rawStatus === 'completed'
      ? 'done'
      : rawStatus === 'idle'
        ? 'idle'
        : rawStatus === 'stopped' || rawStatus === 'ended'
          ? 'stopped'
          : 'active';
  const overview = asObject(obj.overview);
  let doneCount = asInt(overview?.doneCount) ?? asInt(obj.doneCount);
  let totalCount = asInt(overview?.totalCount) ?? asInt(obj.totalCount);
  if (doneCount === undefined) {
    doneCount = 0;
    for (let i = 0; i < members.length; i++) {
      if (members[i].state === 'done' || members[i].state === 'killed') doneCount++;
    }
  }
  if (totalCount === undefined) totalCount = members.length;
  const board = Array.isArray(obj.posts) ? obj.posts.length : (asInt(obj.boardPostCount) ?? asInt(obj.postCount) ?? 0);
  return {
    id: id || 'swarm',
    title,
    goal: asOptionalString(overview?.goal) ?? asOptionalString(obj.goal),
    status,
    members,
    doneCount,
    totalCount,
    boardPostCount: Math.max(0, board),
    updatedAt: asNumber(obj.updatedAt) ?? Date.now(),
  };
}

export function parseSwarmReceiptEntry(raw: WireObject): SwarmReceiptEntry | undefined {
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  const nested = asObject(raw.swarm) ?? raw;
  const snap = parseSwarmSnapshotLite(nested);
  const members = snap !== null ? snap.members : parseSwarmMembers(raw.members);
  const memberCount = asInt(raw.memberCount) ?? (snap !== null ? snap.totalCount : members.length);
  const doneCount = asInt(raw.doneCount) ?? (snap !== null ? snap.doneCount : 0);
  const rawStatus = asString(raw.status) || (snap !== null ? snap.status : 'active');
  const status: 'active' | 'idle' | 'done' | 'stopped' =
    rawStatus === 'done' || rawStatus === 'completed'
      ? 'done'
      : rawStatus === 'idle'
        ? 'idle'
        : rawStatus === 'stopped' || rawStatus === 'ended'
          ? 'stopped'
          : 'active';
  return {
    id,
    swarmId: asString(raw.swarmId) || snap?.id || id,
    title: asString(raw.title) || snap?.title || '',
    goal: asOptionalString(raw.goal) ?? snap?.goal,
    status,
    members,
    doneCount: Math.max(0, doneCount),
    memberCount: Math.max(0, memberCount),
    boardPostCount: Math.max(0, asInt(raw.boardPostCount) ?? asInt(raw.postCount) ?? snap?.boardPostCount ?? 0),
    updatedAt: asNumber(raw.updatedAt) ?? asNumber(raw.at) ?? Date.now(),
  };
}

// MARK: Workflow Step Check Cards (`report_step` / `pick_step_agents`)

function parseCheckLines(value: unknown): StepCheckLine[] {
  if (!Array.isArray(value)) return [];
  const out: StepCheckLine[] = [];
  for (let i = 0; i < value.length; i++) {
    const row = asObject(value[i]);
    if (row === undefined) continue;
    const check = asString(row.check);
    if (check.length === 0) continue;
    out.push({
      check,
      ok: row.ok === true,
      detail: asOptionalString(row.detail),
      detailMessage: hostMessage(row.errorCode, row.errorParams),
    });
  }
  return out;
}

function parseStepCheckNext(value: unknown): StepCheckNext | undefined {
  const obj = asObject(value);
  if (obj === undefined) return undefined;
  const rawKind = asString(obj.kind);
  if (rawKind.length === 0) return undefined;
  const kind: StepCheckNextKind =
    rawKind === 'review' || rawKind === 'pick' || rawKind === 'start' || rawKind === 'wait' ||
    rawKind === 'person' || rawKind === 'end' || rawKind === 'retry' || rawKind === 'stuck'
      ? rawKind
      : 'unknown';
  const rawEnd = asString(obj.end);
  const end: 'done' | 'dropped' | undefined = rawEnd === 'done' || rawEnd === 'dropped' ? rawEnd : undefined;
  return {
    kind,
    steps: asStringArray(obj.steps),
    end,
  };
}

export function parseStepCheckFromRawTool(
  kind: StepCheckKind,
  failed: boolean,
  rawInputText: string,
  structuredRaw: unknown,
  answerText: string,
): StepCheckData {
  let inputObj: WireObject = {};
  if (rawInputText.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(rawInputText);
      const obj = asObject(parsed);
      if (obj !== undefined) inputObj = obj;
    } catch { /* Non-JSON rawInput falls back to empty object. */ }
  }
  const result = asObject(structuredRaw) ?? {};
  const accepted = typeof result.accepted === 'boolean' ? result.accepted : !failed;
  const next = parseStepCheckNext(result.next);
  const answer = answerText.trim();

  if (kind === 'report') {
    const outcome = asOptionalString(inputObj.outcome);
    let lines = parseCheckLines(result.checks).filter((l: StepCheckLine): boolean => !(l.ok && l.check === 'step_open'));
    if (lines.length === 0 && answer.length > 0) {
      const answerLines = answer.split('\n');
      for (let i = 0; i < answerLines.length; i++) {
        const line = answerLines[i].trim();
        if (line.startsWith('- ')) {
          lines.push({ check: 'detail', ok: false, detail: line.substring(2).trim() });
        }
      }
    }
    return { kind, accepted, outcome, lines, picks: [], next, answer };
  }

  const picks: StepCheckPickItem[] = [];
  const checksByStep = new Map<string, StepCheckLine[]>();
  if (Array.isArray(result.checks)) {
    for (let i = 0; i < result.checks.length; i++) {
      const item = asObject(result.checks[i]);
      if (item === undefined) continue;
      const step = asString(item.step);
      if (step.length > 0) {
        checksByStep.set(step, parseCheckLines(item.lines));
      }
    }
  }
  if (Array.isArray(inputObj.picks)) {
    for (let i = 0; i < inputObj.picks.length; i++) {
      const item = asObject(inputObj.picks[i]);
      if (item === undefined) continue;
      const step = asString(item.step);
      const agentId = asString(item.agent);
      if (step.length === 0 || agentId.length === 0) continue;
      const stepLines = (checksByStep.get(step) ?? []).filter((l: StepCheckLine): boolean => !(l.ok && l.check === 'step'));
      picks.push({
        step,
        agentId,
        model: asOptionalString(item.model),
        effort: asOptionalString(item.effort),
        reason: asOptionalString(item.reason),
        lines: stepLines,
      });
    }
  }
  const fallbackLines: StepCheckLine[] = [];
  if (checksByStep.size === 0 && answer.length > 0) {
    const answerLines = answer.split('\n');
    for (let i = 0; i < answerLines.length; i++) {
      const line = answerLines[i].trim();
      if (line.startsWith('- ')) {
        fallbackLines.push({ check: 'detail', ok: false, detail: line.substring(2).trim() });
      }
    }
  }
  return { kind, accepted, lines: fallbackLines, picks, next, answer };
}

// MARK: Session Sheets RPC Parsers & Encoders (Outline, Branches, Fork, Delegate, CancelContinue)

export function parseDetailedOutlineEntries(value: unknown): DetailedOutlineEntry[] {
  const obj = asObject(value);
  const rawList: unknown[] = obj !== undefined && Array.isArray(obj.entries)
    ? obj.entries
    : (Array.isArray(value) ? value : []);
  const out: DetailedOutlineEntry[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = asObject(rawList[i]);
    if (item === undefined) continue;
    const entryId = asString(item.entryId) || asString(item.id);
    if (entryId.length === 0) continue;
    out.push({
      pos: asInt(item.pos) ?? i,
      entryId,
      text: asString(item.text),
      title: asOptionalString(item.title),
      body: asOptionalString(item.body),
      at: asNumber(item.at),
    });
  }
  return out;
}

export function parseSessionBranchesResult(value: unknown): SessionBranchesResult {
  const obj = asObject(value);
  if (obj === undefined) {
    return { branchCount: 0, hasBranches: false, nodes: [] };
  }
  const nodes: SessionBranchNode[] = [];
  if (Array.isArray(obj.nodes)) {
    for (let i = 0; i < obj.nodes.length; i++) {
      const n = asObject(obj.nodes[i]);
      if (n === undefined) continue;
      const id = asString(n.id);
      if (id.length === 0) continue;
      nodes.push({
        id,
        parentId: asOptionalString(n.parentId),
        label: asOptionalString(n.label),
        preview: asString(n.preview),
        previewRole: asString(n.previewRole) || 'user',
        timestamp: asNumber(n.timestamp),
        turnCount: Math.max(0, asInt(n.turnCount) ?? 0),
        depth: Math.max(0, asInt(n.depth) ?? 0),
        isLeaf: n.isLeaf === true,
        isCurrent: n.isCurrent === true,
        onActivePath: n.onActivePath === true,
      });
    }
  }
  return {
    activeLeafId: asOptionalString(obj.activeLeafId),
    branchCount: Math.max(0, asInt(obj.branchCount) ?? nodes.length),
    hasBranches: obj.hasBranches === true || nodes.length > 1,
    nodes,
  };
}

export function parseDelegateAgentsResult(value: unknown): DelegateAgentsResult {
  const obj = asObject(value);
  if (obj === undefined) {
    return { canDelegate: false, agents: [] };
  }
  const agents: DelegateTargetAgent[] = [];
  if (Array.isArray(obj.agents)) {
    for (let i = 0; i < obj.agents.length; i++) {
      const a = asObject(obj.agents[i]);
      if (a === undefined) continue;
      const id = asString(a.id);
      if (id.length === 0) continue;
      const modes: DelegateModeOption[] = [];
      if (Array.isArray(a.modes)) {
        for (let j = 0; j < a.modes.length; j++) {
          const m = asObject(a.modes[j]);
          if (m === undefined) continue;
          const mId = asString(m.id);
          if (mId.length === 0) continue;
          modes.push({
            id: mId,
            name: asString(m.name) || mId,
            description: asOptionalString(m.description),
          });
        }
      }
      const inhObj = asObject(a.inheritedMode);
      const inhId = asString(inhObj?.id);
      agents.push({
        id,
        name: asString(a.name) || id,
        harnessId: asString(a.harnessId),
        harnessName: asString(a.harnessName),
        isCurrent: a.isCurrent === true,
        status: asString(a.status) || 'ready',
        modes,
        inheritedMode: inhId.length > 0 ? { id: inhId, name: asString(inhObj?.name) || inhId } : undefined,
      });
    }
  }
  return {
    canDelegate: obj.canDelegate !== false && agents.length > 0,
    reason: asOptionalString(obj.reason),
    agents,
  };
}

export function encodeForkSessionParams(
  sessionId: string,
  entryId?: string,
  worktree?: ForkWorktreeMode,
): WireObject {
  const params: WireObject = { sessionId };
  if (entryId !== undefined && entryId.length > 0) params.entryId = entryId;
  if (worktree !== undefined) params.worktree = worktree;
  return params;
}

export function encodeSwitchBranchParams(sessionId: string, branchId: string): WireObject {
  return { sessionId, branchId };
}

export function encodeSessionIdParams(sessionId: string): WireObject {
  return { sessionId };
}

export function extractSessionIdFromResult(raw: unknown): string {
  const obj = asObject(raw);
  if (obj === undefined) return '';
  const direct = asString(obj.id);
  if (direct.length > 0) return direct;
  const sessionObj = asObject(obj.session);
  return sessionObj !== undefined ? asString(sessionObj.id) : '';
}

export function encodeCancelContinueParams(sessionId: string): WireObject {
  return { sessionId };
}

export function encodeDelegateSessionParams(
  sessionId: string,
  agentId: string,
  promptText: string,
  mode?: string,
  title?: string,
  language?: string,
  requestId?: string,
): WireObject {
  const textPart: WireObject = { type: 'text', text: promptText };
  const params: WireObject = {
    sessionId,
    agentId,
    content: [textPart],
  };
  if (mode !== undefined && mode.length > 0) params.mode = mode;
  if (title !== undefined && title.length > 0) params.title = title;
  if (language !== undefined && language.length > 0) params.language = language;
  if (requestId !== undefined) params.requestId = requestId;
  return params;
}

export function encodeRemoteDelegationParams(record: RemoteDelegationRecord): WireObject {
  const params: WireObject = {
    sessionId: record.sessionId,
    delegationId: record.delegationId,
    phase: record.phase,
    targetHostId: record.targetHostId ?? null,
    targetHostName: record.targetHostName,
    targetSessionId: record.targetSessionId,
    targetProjectPath: record.targetProjectPath ?? null,
    targetProjectName: record.targetProjectName ?? null,
    targetAgentId: record.targetAgentId,
    targetAgentName: record.targetAgentName,
    targetTitle: record.targetTitle,
  };
  if (record.targetHostPlatform !== undefined && record.targetHostPlatform.length > 0) {
    params.targetHostPlatform = record.targetHostPlatform;
  }
  if (record.promptPreview !== undefined && record.promptPreview.length > 0) {
    params.promptPreview = record.promptPreview;
  }
  if (record.at !== undefined && record.at > 0) {
    params.at = record.at;
  }
  return params;
}
