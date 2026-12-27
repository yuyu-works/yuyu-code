// Models, wire decoder, and answer state machine for Marketplace `extension_change`
// approval entries (install and switch), matching iOS ExtensionChange.swift and
// Android ExtensionChangeEntry.kt. Pure ArkTS-strict TypeScript.

import type { FromDevice } from './ThreadRequestModels';

export type ExtensionChangeAction = 'install' | 'switch';
export type ExtensionChangeDecision = 'confirm' | 'decline';
export type ExtensionKind = 'plugin' | 'skill' | 'theme';
export type ExtensionSwitchField = 'enabled' | 'agents' | 'theme';
export type ExtensionSwitchValue = boolean | string;
export type ExtensionAgentsScope = 'all' | string[];

export interface ExtensionInstallServer {
  name: string;
  type?: string;
  runs: string;
}

export interface ExtensionInstallPermission {
  permission: string;
  risk: string;
}

export interface ExtensionInstallPreview {
  kind: ExtensionKind;
  title: string;
  version?: string;
  sourceLabel: string;
  trust: string;
  risk: string;
  activate?: boolean;
  agents?: ExtensionAgentsScope;
  allowedTools?: string[];
  runtimeTier?: number;
  counts?: Record<string, number>;
  servers?: ExtensionInstallServer[];
  permissions?: ExtensionInstallPermission[];
  hasHooks?: boolean;
  hasScript?: boolean;
}

export interface ExtensionSwitchItem {
  kind: ExtensionKind;
  id?: string;
  title: string;
  field: ExtensionSwitchField;
  from: ExtensionSwitchValue;
  to: ExtensionSwitchValue;
}

export type ExtensionChangeOutcomeKind =
  | 'done'
  | 'declined'
  | 'expired'
  | 'ended'
  | 'failed'
  | 'other';

export interface ExtensionChangeOutcome {
  kind: ExtensionChangeOutcomeKind;
  rawKind?: string;
  undone?: boolean;
  stale?: boolean;
  needsSetup?: string[];
  message?: string;
}

export interface ExtensionChangeEntry {
  id: string;
  action: ExtensionChangeAction;
  install?: ExtensionInstallPreview;
  items: ExtensionSwitchItem[];
  expiresAt: number;
  outcome?: ExtensionChangeOutcome;
  canUndo: boolean;
  device?: FromDevice;
}

export type ExtensionUndoState = 'idle' | 'busy' | 'uncertain' | 'retry' | 'denied' | 'conflict' | 'unsupported';

export type ExtensionChangeRpcOutcomeKind = 'ok' | 'already_answered' | 'failed';

export interface ExtensionChangeRpcOutcome {
  kind: ExtensionChangeRpcOutcomeKind;
  offline?: boolean;
  code?: string;
  reason?: string;
  message?: string;
}

export type ExtensionChangeAnswerPhase =
  | 'idle'
  | 'submitting'
  | 'submitted'
  | 'already_answered'
  | 'failed';

export interface ExtensionChangeAnswerState {
  phase: ExtensionChangeAnswerPhase;
  decision?: ExtensionChangeDecision;
  offline?: boolean;
  errorCode?: string;
  errorReason?: string;
  errorMessage?: string;
}

export type ExtensionChangeCardStatusKind =
  | 'waiting'
  | 'submitting'
  | 'already_answered'
  | 'failed_retry'
  | 'approved_pending'
  | 'installed'
  | 'applied'
  | 'needs_setup'
  | 'undone'
  | 'stale'
  | 'declined'
  | 'expired'
  | 'ended'
  | 'failed_outcome'
  | 'other_outcome';

export type ExtensionChangeCardTone = 'ok' | 'danger' | 'muted' | 'busy';

export interface ExtensionChangeCardState {
  kind: ExtensionChangeCardStatusKind;
  settled: boolean;
  interactive: boolean;
  busy: boolean;
  canRetry: boolean;
  tone: ExtensionChangeCardTone;
  decision?: ExtensionChangeDecision;
  offline?: boolean;
  errorCode?: string;
  errorReason?: string;
  errorMessage?: string;
  outcomeMessage?: string;
  rawOutcomeKind?: string;
  deviceName?: string;
}

type RawRecord = Record<string, unknown>;

function asRecord(raw: unknown): RawRecord | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  return raw as RawRecord;
}

function hasOwnKey(obj: RawRecord, key: string): boolean {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === key) return true;
  }
  return false;
}

function readString(raw: unknown): string | undefined {
  return typeof raw === 'string' ? raw : undefined;
}

function readNonEmptyString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

function readFiniteNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function readFiniteInteger(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw) ? raw : undefined;
}

function readStrictStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item: unknown = raw[i];
    if (typeof item !== 'string' || item.length === 0) {
      return undefined;
    }
    out.push(item);
  }
  return out;
}

function parseExtensionKind(raw: unknown): ExtensionKind | undefined {
  if (raw === 'plugin' || raw === 'skill' || raw === 'theme') {
    return raw;
  }
  return undefined;
}

function parseSwitchField(raw: unknown): ExtensionSwitchField | undefined {
  if (raw === 'enabled' || raw === 'agents' || raw === 'theme') {
    return raw;
  }
  return undefined;
}

function parseSwitchValue(raw: unknown): ExtensionSwitchValue | undefined {
  if (typeof raw === 'boolean' || typeof raw === 'string') {
    return raw;
  }
  return undefined;
}

function parseDevice(raw: unknown): FromDevice | undefined {
  const obj = asRecord(raw);
  if (obj === undefined) return undefined;
  const id = readString(obj.id);
  const name = readString(obj.name);
  if (id === undefined || name === undefined) return undefined;
  if (id.length === 0 && name.length === 0) return undefined;
  return { id, name: name.length > 0 ? name : id };
}

function parseInstallPreview(raw: unknown): ExtensionInstallPreview | undefined {
  const obj = asRecord(raw);
  if (obj === undefined) return undefined;
  const kind = parseExtensionKind(obj.kind);
  const title = readNonEmptyString(obj.title);
  const sourceLabel = readString(obj.sourceLabel);
  const trust = readNonEmptyString(obj.trust);
  const risk = readNonEmptyString(obj.risk);
  if (
    kind === undefined ||
    title === undefined ||
    sourceLabel === undefined ||
    trust === undefined ||
    risk === undefined
  ) {
    return undefined;
  }

  let version: string | undefined = undefined;
  if (obj.version !== undefined && obj.version !== null) {
    const ver = readString(obj.version);
    if (ver === undefined) return undefined;
    if (ver.length > 0) version = ver;
  }

  let activate: boolean | undefined = undefined;
  if (obj.activate !== undefined && obj.activate !== null) {
    if (typeof obj.activate !== 'boolean') return undefined;
    activate = obj.activate;
  }

  let agents: ExtensionAgentsScope | undefined = undefined;
  if (obj.agents !== undefined && obj.agents !== null) {
    if (obj.agents === 'all') {
      agents = 'all';
    } else {
      const list = readStrictStringArray(obj.agents);
      if (list === undefined) return undefined;
      agents = list;
    }
  }

  let allowedTools: string[] | undefined = undefined;
  if (obj.allowedTools !== undefined && obj.allowedTools !== null) {
    const allowedToolsRaw = readStrictStringArray(obj.allowedTools);
    if (allowedToolsRaw === undefined) return undefined;
    if (allowedToolsRaw.length > 0) allowedTools = allowedToolsRaw;
  }

  let runtimeTier: number | undefined = undefined;
  if (obj.runtimeTier !== undefined && obj.runtimeTier !== null) {
    const tierNum = readFiniteInteger(obj.runtimeTier);
    if (tierNum === undefined) return undefined;
    runtimeTier = tierNum;
  }

  let counts: Record<string, number> | undefined = undefined;
  if (obj.counts !== undefined && obj.counts !== null) {
    const rawCounts = asRecord(obj.counts);
    if (rawCounts === undefined) return undefined;
    const keys = Object.keys(rawCounts);
    const parsed: Record<string, number> = {};
    let hasCount = false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = readFiniteInteger(rawCounts[k]);
      if (v === undefined) return undefined;
      parsed[k] = v;
      hasCount = true;
    }
    if (hasCount) counts = parsed;
  }

  let servers: ExtensionInstallServer[] | undefined = undefined;
  if (obj.servers !== undefined && obj.servers !== null) {
    if (!Array.isArray(obj.servers)) return undefined;
    const list: ExtensionInstallServer[] = [];
    for (let i = 0; i < obj.servers.length; i++) {
      const sObj = asRecord(obj.servers[i]);
      if (sObj === undefined) return undefined;
      const name = readNonEmptyString(sObj.name);
      const runs = readString(sObj.runs);
      if (name === undefined || runs === undefined) return undefined;
      let serverType: string | undefined = undefined;
      if (sObj.type !== undefined && sObj.type !== null) {
        const parsedType = readString(sObj.type);
        if (parsedType === undefined) return undefined;
        if (parsedType.length > 0) serverType = parsedType;
      }
      list.push({
        name,
        type: serverType,
        runs,
      });
    }
    if (list.length > 0) servers = list;
  }

  let permissions: ExtensionInstallPermission[] | undefined = undefined;
  if (obj.permissions !== undefined && obj.permissions !== null) {
    if (!Array.isArray(obj.permissions)) return undefined;
    const list: ExtensionInstallPermission[] = [];
    for (let i = 0; i < obj.permissions.length; i++) {
      const pObj = asRecord(obj.permissions[i]);
      if (pObj === undefined) return undefined;
      const perm = readNonEmptyString(pObj.permission);
      const permRisk = readNonEmptyString(pObj.risk);
      if (perm === undefined || permRisk === undefined) return undefined;
      list.push({
        permission: perm,
        risk: permRisk,
      });
    }
    if (list.length > 0) permissions = list;
  }

  let hasHooks: boolean | undefined = undefined;
  if (obj.hasHooks !== undefined && obj.hasHooks !== null) {
    if (typeof obj.hasHooks !== 'boolean') return undefined;
    if (obj.hasHooks) hasHooks = true;
  }

  let hasScript: boolean | undefined = undefined;
  if (obj.hasScript !== undefined && obj.hasScript !== null) {
    if (typeof obj.hasScript !== 'boolean') return undefined;
    if (obj.hasScript) hasScript = true;
  }

  return {
    kind,
    title,
    version,
    sourceLabel,
    trust,
    risk,
    activate,
    agents,
    allowedTools,
    runtimeTier,
    counts,
    servers,
    permissions,
    hasHooks,
    hasScript,
  };
}

function parseSwitchItem(raw: unknown): ExtensionSwitchItem | undefined {
  const obj = asRecord(raw);
  if (obj === undefined) return undefined;
  const kind = parseExtensionKind(obj.kind);
  const title = readNonEmptyString(obj.title);
  const field = parseSwitchField(obj.field);
  const from = parseSwitchValue(obj.from);
  const to = parseSwitchValue(obj.to);
  if (
    kind === undefined ||
    title === undefined ||
    field === undefined ||
    from === undefined ||
    to === undefined
  ) {
    return undefined;
  }
  let id: string | undefined = undefined;
  if (obj.id !== undefined && obj.id !== null) {
    const parsedId = readString(obj.id);
    if (parsedId === undefined) return undefined;
    if (parsedId.length > 0) id = parsedId;
  }
  return {
    kind,
    id,
    title,
    field,
    from,
    to,
  };
}

function parseOutcome(raw: unknown): ExtensionChangeOutcome | undefined {
  const obj = asRecord(raw);
  if (obj === undefined) return undefined;
  const rawKind = readNonEmptyString(obj.kind);
  if (rawKind === undefined) return undefined;
  let kind: ExtensionChangeOutcomeKind = 'other';
  if (
    rawKind === 'done' ||
    rawKind === 'declined' ||
    rawKind === 'expired' ||
    rawKind === 'ended' ||
    rawKind === 'failed'
  ) {
    kind = rawKind;
  }
  let undone: boolean | undefined = undefined;
  if (obj.undone !== undefined && obj.undone !== null) {
    if (typeof obj.undone !== 'boolean') return undefined;
    if (obj.undone) undone = true;
  }
  let stale: boolean | undefined = undefined;
  if (obj.stale !== undefined && obj.stale !== null) {
    if (typeof obj.stale !== 'boolean') return undefined;
    if (obj.stale) stale = true;
  }
  let needsSetup: string[] | undefined = undefined;
  if (obj.needsSetup !== undefined && obj.needsSetup !== null) {
    const needsSetupRaw = readStrictStringArray(obj.needsSetup);
    if (needsSetupRaw === undefined) return undefined;
    if (needsSetupRaw.length > 0) needsSetup = needsSetupRaw;
  }
  let message: string | undefined = undefined;
  if (obj.message !== undefined && obj.message !== null) {
    const parsedMessage = readString(obj.message);
    if (parsedMessage === undefined) return undefined;
    if (parsedMessage.length > 0) message = parsedMessage;
  }
  return {
    kind,
    rawKind: kind === 'other' ? rawKind : undefined,
    undone,
    stale,
    needsSetup,
    message,
  };
}

/**
 * Decodes an `extension_change` thread entry from wire JSON.
 *
 * Requires an explicit `outcome` key (`null` for pending, object for settled) and finite
 * `expiresAt`, and rejects any known field present with a wrong type or malformed element so
 * partial or corrupted payloads fall back to unsupported rather than offering unsafe approvals.
 */
export function parseExtensionChangeEntry(raw: unknown): ExtensionChangeEntry | undefined {
  const obj = asRecord(raw);
  if (obj === undefined) return undefined;

  const id = readNonEmptyString(obj.id);
  if (id === undefined) return undefined;

  const actionRaw = obj.action;
  if (actionRaw !== 'install' && actionRaw !== 'switch') return undefined;
  const action: ExtensionChangeAction = actionRaw;

  // Missing `outcome` key must be rejected so partial payloads are never mistaken for pending asks.
  if (!hasOwnKey(obj, 'outcome') || obj.outcome === undefined) {
    return undefined;
  }

  let outcome: ExtensionChangeOutcome | undefined = undefined;
  if (obj.outcome !== null) {
    const parsedOutcome = parseOutcome(obj.outcome);
    if (parsedOutcome === undefined) return undefined;
    outcome = parsedOutcome;
  }

  const expiresAt = readFiniteNumber(obj.expiresAt);
  if (expiresAt === undefined) return undefined;

  let device: FromDevice | undefined = undefined;
  if (obj.device !== undefined && obj.device !== null) {
    const parsedDevice = parseDevice(obj.device);
    if (parsedDevice === undefined) return undefined;
    device = parsedDevice;
  }

  let install: ExtensionInstallPreview | undefined = undefined;
  const items: ExtensionSwitchItem[] = [];

  if (action === 'install') {
    install = parseInstallPreview(obj.install);
    if (install === undefined) return undefined;
    if (obj.items !== undefined && obj.items !== null) {
      if (!Array.isArray(obj.items) || obj.items.length > 0) return undefined;
    }
  } else {
    if (obj.install !== undefined && obj.install !== null) return undefined;
    if (!Array.isArray(obj.items) || obj.items.length === 0) return undefined;
    for (let i = 0; i < obj.items.length; i++) {
      const parsedItem = parseSwitchItem(obj.items[i]);
      if (parsedItem === undefined) return undefined;
      items.push(parsedItem);
    }
  }

  return {
    id,
    action,
    install,
    items,
    expiresAt,
    outcome,
    canUndo: Array.isArray(obj.restore) && obj.restore.length > 0 &&
      outcome?.kind === 'done' && outcome.undone !== true && outcome.stale !== true,
    device,
  };
}

/**
 * True while the entry still awaits a user answer.
 * The host records the approving `device` before installation finishes, so a present `device`
 * already stops waiting even while `outcome` is still unset.
 */
export function extensionChangeWaits(entry: ExtensionChangeEntry): boolean {
  return entry.outcome === undefined && entry.device === undefined;
}

export function isUnsupportedExtensionChangeMethodCode(code?: string): boolean {
  return code === 'unknown_method' || code === 'method_not_found';
}

export function classifyExtensionChangeError(
  code?: string,
  reason?: string,
  message?: string,
): ExtensionChangeRpcOutcome {
  const cleanCode = code !== undefined && code.length > 0 ? code : undefined;
  const cleanReason = reason !== undefined && reason.length > 0 ? reason : undefined;
  const cleanMsg = message !== undefined && message.length > 0 ? message : undefined;
  const kind: ExtensionChangeRpcOutcomeKind =
    cleanReason === 'already_answered' || cleanCode === 'not_found'
      ? 'already_answered'
      : 'failed';
  const outcome: ExtensionChangeRpcOutcome = { kind };
  if (cleanCode !== undefined) outcome.code = cleanCode;
  if (cleanReason !== undefined) outcome.reason = cleanReason;
  if (cleanMsg !== undefined) outcome.message = cleanMsg;
  return outcome;
}

export type ExtensionChangeAnswerMap = Record<string, ExtensionChangeAnswerState>;

export function createExtensionChangeAnswerState(): ExtensionChangeAnswerState {
  return { phase: 'idle' };
}

export function extensionChangeAnswerStateFor(
  map: ExtensionChangeAnswerMap,
  key: string,
): ExtensionChangeAnswerState {
  return map[key] ?? createExtensionChangeAnswerState();
}

export function withExtensionChangeAnswerState(
  map: ExtensionChangeAnswerMap,
  key: string,
  next: ExtensionChangeAnswerState,
): ExtensionChangeAnswerMap {
  const out: ExtensionChangeAnswerMap = {};
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    out[k] = map[k];
  }
  out[key] = next;
  return out;
}

export function pruneExtensionChangeAnswerMap(
  map: ExtensionChangeAnswerMap,
  liveKeys: ReadonlyArray<string>,
): ExtensionChangeAnswerMap {
  const out: ExtensionChangeAnswerMap = {};
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (liveKeys.includes(k)) {
      out[k] = map[k];
    }
  }
  return out;
}

export function canSubmitExtensionChangeAnswer(
  entry: ExtensionChangeEntry,
  state: ExtensionChangeAnswerState,
): boolean {
  if (!extensionChangeWaits(entry)) return false;
  return state.phase === 'idle' || state.phase === 'failed';
}

export function beginExtensionChangeAnswer(
  entry: ExtensionChangeEntry,
  state: ExtensionChangeAnswerState,
  decision: ExtensionChangeDecision,
): ExtensionChangeAnswerState {
  if (!canSubmitExtensionChangeAnswer(entry, state)) return state;
  return { phase: 'submitting', decision };
}

export function applyExtensionChangeRpcOutcome(
  state: ExtensionChangeAnswerState,
  outcome: ExtensionChangeRpcOutcome,
): ExtensionChangeAnswerState {
  if (outcome.kind === 'ok') {
    return { phase: 'submitted', decision: state.decision };
  }
  if (outcome.kind === 'already_answered') {
    return { phase: 'already_answered', decision: state.decision };
  }
  return {
    phase: 'failed',
    decision: state.decision,
    offline: outcome.offline,
    errorCode: outcome.code,
    errorReason: outcome.reason,
    errorMessage: outcome.message,
  };
}

export function resolveExtensionChangeCardState(
  entry: ExtensionChangeEntry,
  answer?: ExtensionChangeAnswerState,
): ExtensionChangeCardState {
  if (entry.outcome !== undefined) {
    const out = entry.outcome;
    const deviceName = entry.device?.name;
    if (out.kind === 'declined') {
      return {
        kind: 'declined',
        settled: true,
        interactive: false,
        busy: false,
        canRetry: false,
        tone: 'danger',
        deviceName,
      };
    }
    if (out.kind === 'expired') {
      return {
        kind: 'expired',
        settled: true,
        interactive: false,
        busy: false,
        canRetry: false,
        tone: 'muted',
        deviceName,
      };
    }
    if (out.kind === 'ended') {
      return {
        kind: 'ended',
        settled: true,
        interactive: false,
        busy: false,
        canRetry: false,
        tone: 'muted',
        deviceName,
      };
    }
    if (out.kind === 'failed') {
      return {
        kind: 'failed_outcome',
        settled: true,
        interactive: false,
        busy: false,
        canRetry: false,
        tone: 'danger',
        outcomeMessage: out.message,
        deviceName,
      };
    }
    if (out.kind === 'done') {
      if (out.undone === true) {
        return {
          kind: 'undone',
          settled: true,
          interactive: false,
          busy: false,
          canRetry: false,
          tone: 'muted',
          deviceName,
        };
      }
      if (out.stale === true) {
        return {
          kind: 'stale',
          settled: true,
          interactive: false,
          busy: false,
          canRetry: false,
          tone: 'muted',
          deviceName,
        };
      }
      if (out.needsSetup !== undefined && out.needsSetup.length > 0) {
        return {
          kind: 'needs_setup',
          settled: true,
          interactive: false,
          busy: false,
          canRetry: false,
          tone: 'ok',
          deviceName,
        };
      }
      return {
        kind: entry.action === 'install' ? 'installed' : 'applied',
        settled: true,
        interactive: false,
        busy: false,
        canRetry: false,
        tone: 'ok',
        deviceName,
      };
    }
    return {
      kind: 'other_outcome',
      settled: true,
      interactive: false,
      busy: false,
      canRetry: false,
      tone: 'muted',
      rawOutcomeKind: out.rawKind,
      deviceName,
    };
  }

  if (entry.device !== undefined) {
    return {
      kind: 'approved_pending',
      settled: true,
      interactive: false,
      busy: true,
      canRetry: false,
      tone: 'busy',
      deviceName: entry.device.name,
    };
  }

  const phase: ExtensionChangeAnswerPhase = answer !== undefined ? answer.phase : 'idle';
  if (phase === 'submitting') {
    return {
      kind: 'submitting',
      settled: false,
      interactive: false,
      busy: true,
      canRetry: false,
      tone: 'busy',
      decision: answer?.decision,
    };
  }
  if (phase === 'submitted') {
    if (answer?.decision === 'confirm') {
      return {
        kind: 'approved_pending',
        settled: false,
        interactive: false,
        busy: true,
        canRetry: false,
        tone: 'busy',
        decision: 'confirm',
      };
    }
    return {
      kind: 'submitting',
      settled: false,
      interactive: false,
      busy: true,
      canRetry: false,
      tone: 'busy',
      decision: answer?.decision,
    };
  }
  if (phase === 'already_answered') {
    return {
      kind: 'already_answered',
      settled: true,
      interactive: false,
      busy: false,
      canRetry: false,
      tone: 'muted',
      decision: answer?.decision,
    };
  }
  if (phase === 'failed') {
    const unsupportedMethod = isUnsupportedExtensionChangeMethodCode(answer?.errorCode);
    return {
      kind: 'failed_retry',
      settled: false,
      interactive: true,
      busy: false,
      canRetry: answer?.decision !== undefined && !unsupportedMethod,
      tone: 'danger',
      decision: answer?.decision,
      offline: answer?.offline,
      errorCode: answer?.errorCode,
      errorReason: answer?.errorReason,
      errorMessage: answer?.errorMessage,
    };
  }
  return {
    kind: 'waiting',
    settled: false,
    interactive: true,
    busy: false,
    canRetry: false,
    tone: 'muted',
  };
}
