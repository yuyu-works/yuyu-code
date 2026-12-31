// Waiting request extraction, dock eligibility, calm/inline classification, risky command
// detection, and countdown formatting — ported from Kettu for iOS OpenRequest.swift & RequestChoices.swift.

import { KETTU_ALLOW_SESSION_OPTION_ID } from './DomainModels';
import type { McpToolRef, PermissionOption, PermissionRequest, PermissionRisk, ThreadEntry, ToolKind } from './DomainModels';
import { extensionChangeWaits } from './ExtensionChangeModels';
import { isBotWorkHostRestrictedRequest } from './BotWorkApproval';
import { botDeliveryAwaitsAction, botWorkRequestWaits } from './BotModelsV2';
import { permissionDiffs, permissionEditContentMissing, permissionFitsLine, permissionLacksTarget, permissionTarget, shownTargetName } from './PermissionTarget';
import {
  decisionByEntryId,
  isFileAccessWaiting,
  isWorkflowSuggestionWaiting,
  kettuEventByEntryId,
  normalizeKettuToolName,
  projectMcpWaits,
  stepCheckByEntryId,
  swarmReceiptByEntryId,
  unknownEntryKindByEntryId,
} from './ThreadRequestModels';
import type {
  DecisionEntry,
  FromYuyuEvent,
  StepCheckData,
  SwarmReceiptEntry,
  WorkflowSuggestionItem,
} from './ThreadRequestModels';
import { asksForAccess } from '../yuyu/AskedAccess';
import { wordedText } from '../yuyu/HostMessage';
import { approvalToolTitle, yuyuApprovalScriptTitle } from '../yuyu/YuyuBrand';

export function decisionEntryOf(entry: ThreadEntry | undefined): DecisionEntry | undefined {
  if (entry === undefined) return undefined;
  if (entry.decision !== undefined) return entry.decision;
  return decisionByEntryId(entry.id, entry.kind, entry.text);
}

export function swarmReceiptOf(entry: ThreadEntry | undefined): SwarmReceiptEntry | undefined {
  if (entry === undefined) return undefined;
  if (entry.swarmReceipt !== undefined) return entry.swarmReceipt;
  return swarmReceiptByEntryId(entry.id, entry.kind, entry.text);
}

export function kettuEventOf(entry: ThreadEntry | undefined): FromYuyuEvent | undefined {
  if (entry === undefined) return undefined;
  if (entry.kettuEvent !== undefined) return entry.kettuEvent;
  return kettuEventByEntryId(entry.id, entry.kind);
}

export function unknownEntryKindOf(entry: ThreadEntry | undefined): string | undefined {
  if (entry === undefined) return undefined;
  return unknownEntryKindByEntryId(entry.id, entry.kind, entry.text);
}

export function stepCheckDataOf(entry: ThreadEntry | undefined): StepCheckData | undefined {
  if (entry === undefined) return undefined;
  return stepCheckByEntryId(entry.id, entry.kind);
}

/** Finds the thread entry id where the Swarm receipt card anchors (latest swarm receipt or swarm tool call). */
export function findSwarmReceiptAnchor(entries: ReadonlyArray<ThreadEntry>): string | undefined {
  let latestReceiptId: string | undefined;
  let latestSwarmToolId: string | undefined;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (swarmReceiptOf(e) !== undefined) {
      latestReceiptId = e.id;
    } else if (e.kind === 'tool' && e.tool !== undefined && e.tool.name.length > 0) {
      const short = normalizeKettuToolName(e.tool.name).toLowerCase();
      if (short === 'swarm' || short.startsWith('swarm_') || short.includes('swarm')) {
        latestSwarmToolId = e.id;
      }
    }
  }
  return latestReceiptId ?? latestSwarmToolId;
}

export type OpenRequestKind =
  | 'permission'
  | 'plan'
  | 'questions'
  | 'mcp_ask'
  | 'settings'
  | 'surface'
  | 'device'
  | 'project_mcp'
  | 'extension_change'
  | 'mcp_change'
  | 'bot_change'
  | 'bot_target_access'
  | 'bot_ssh_access'
  | 'bot_channel_reply'
  | 'bot_work_request'
  | 'bot_delivery'
  | 'routine_change'
  | 'ssh_access'
  | 'ssh_exec'
  | 'ssh_rollout'
  | 'project_hooks'
  | 'memory'
  | 'control'
  | 'host_request'
  | 'file_access'
  | 'publish'
  | 'report'
  | 'suggestion'
  | 'genui'
  | 'decision';

export interface OpenRequest {
  id: string;
  kind: OpenRequestKind;
  entryId: string;
  calm: boolean;
  answeredInline: boolean;
  expiresAt?: number;
  closesOnExpire: boolean;
  entry?: ThreadEntry;
  suggestion?: WorkflowSuggestionItem;
  /** What a Bot's work asks in a chat, as the request it is in the work's own session. */
  asks?: OpenRequest;
}

const RISKY_COMMAND_FRAGMENTS: string[] = [
  'rm -rf',
  'rm -r ',
  'git push --force',
  'git push -f',
  'git reset --hard',
  'sudo ',
  'mkfs',
  'dd if=',
];

export function parseMcpToolRef(value: unknown): McpToolRef | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const server = raw.server;
  const tool = raw.tool;
  return typeof server === 'string' && server.length > 0 && typeof tool === 'string' && tool.length > 0
    ? { server, tool } : undefined;
}

export function parsePermissionRisk(value: unknown): PermissionRisk | undefined {
  if (value === 'safe' || value === 'risky' || value === 'destructive') {
    return value;
  }
  return undefined;
}

export function isRiskyPermission(toolKind?: ToolKind, command?: string): boolean {
  if (toolKind === 'delete') return true;
  if (toolKind !== 'execute') return false;
  const lower = (command ?? '').toLowerCase();
  for (let i = 0; i < RISKY_COMMAND_FRAGMENTS.length; i++) {
    if (lower.includes(RISKY_COMMAND_FRAGMENTS[i])) return true;
  }
  return false;
}

// Host risk wins when present; older hosts without risk fall back to risky + local check (never destructive).
export function permissionRiskOf(permission: PermissionRequest): PermissionRisk {
  if (permission.risk !== undefined) {
    return permission.risk;
  }
  if (permission.risky === true) {
    return 'risky';
  }
  if (isRiskyPermission(permission.toolKind, permission.command ?? permission.rawInput)) {
    return 'risky';
  }
  // Nobody can judge a command that did not arrive.
  if (permission.toolKind === 'execute' && permissionTarget(permission).missing) {
    return 'risky';
  }
  return 'safe';
}

export function isDestructivePermission(permission: PermissionRequest): boolean {
  return permission.risk === 'destructive';
}

export function batchAllowOnceOption(permission: PermissionRequest): PermissionOption | undefined {
  return permission.options.find(
    (opt: PermissionOption): boolean => opt.kind === 'allow_once' && opt.takesNote !== true,
  );
}

export function batchDenyOption(permission: PermissionRequest): PermissionOption | undefined {
  const rejectOnce = permission.options.find(
    (opt: PermissionOption): boolean => opt.kind === 'reject_once' && opt.takesNote !== true,
  );
  if (rejectOnce !== undefined) return rejectOnce;
  return permission.options.find(
    (opt: PermissionOption): boolean => !permissionAllows(opt.kind) && opt.takesNote !== true,
  );
}

/**
 * True when a request from Bot work asks to edit or move files without sending either a diff or
 * raw input details, or to delete files without a path, so one-tap approval surfaces must refuse
 * to allow it directly.
 */
export function botWorkEditMissing(request: OpenRequest | undefined, isBotWork: boolean = false): boolean {
  if (request === undefined) return false;
  const fromBotWork = isBotWork || request.kind === 'bot_work_request' || request.entry?.botWorkRequest !== undefined;
  if (!fromBotWork) return false;
  const askPerm = request.asks?.entry?.permission;
  const wrPerm = request.entry?.botWorkRequest?.permission;
  if (askPerm !== undefined && wrPerm !== undefined) {
    return permissionEditContentMissing(askPerm) && permissionEditContentMissing(wrPerm);
  }
  return permissionEditContentMissing(askPerm ?? wrPerm ?? request.entry?.permission);
}

/**
 * True when inside a Bot's work session a file-edit permission request carries no diff or
 * raw input details: the dock still allows answering here (nowhere else on the phone can),
 * but must state that the edit content cannot be seen.
 */
export function botWorkSessionEditContentMissing(
  request: OpenRequest | undefined,
  inBotWorkSession: boolean,
): boolean {
  if (!inBotWorkSession || request === undefined || request.kind !== 'permission') return false;
  const perm = request.entry?.permission;
  if (perm === undefined || permissionLacksTarget(perm)) return false;
  return permissionEditContentMissing(perm);
}

export function isBatchSafePermission(request: OpenRequest, isBotWork: boolean = false): boolean {
  if (botWorkEditMissing(request, isBotWork)) return false;
  const req = request.asks ?? request;
  if (req.kind !== 'permission') return false;
  const perm = req.entry?.permission;
  if (perm === undefined || perm.plan !== undefined || perm.elicitation !== undefined) return false;
  // Only the batch list can wrap a longer command without cutting it.
  if (permissionRiskOf(perm) !== 'safe' || asksForAccess(perm) || !permissionFitsLine(perm, '', 'batch')) return false;
  return batchAllowOnceOption(perm) !== undefined && batchDenyOption(perm) !== undefined;
}

/** From this step of the text size on, a line that wraps needs the room of the button beside it. */
const LARGE_TEXT_INDEX: number = 4;

/** Whether "Reply instead" stands below the buttons of a session rather than beside the line above them. */
export function replyStandsBelow(requests: number, expires: boolean, lineWraps: boolean, textSizeIndex: number): boolean {
  return requests > 1 || expires || (lineWraps && textSizeIndex >= LARGE_TEXT_INDEX);
}

export function relativeDisplayPath(path: string, folder?: string): string {
  const trimmed = path.trim();
  if (trimmed.length === 0) return '';
  if (folder === undefined || folder.length === 0) return trimmed;
  const normFolder = folder.replace(/[\\/]+$/, '');
  if (normFolder.length === 0) return trimmed;
  if (trimmed.startsWith(normFolder + '/') || trimmed.startsWith(normFolder + '\\')) {
    return trimmed.substring(normFolder.length + 1);
  }
  return trimmed;
}

export function permissionTitle(permission: PermissionRequest, shown: string): string {
  const label = approvalToolTitle(permission, shown);
  if (label !== undefined) return label;
  const title = wordedText(permission.titleMessage, permission.title, shown);
  return permission.toolKind === 'other' ? yuyuApprovalScriptTitle(title, shown.startsWith('zh')) : title;
}

export function permissionSubject(permission: PermissionRequest, folder: string, shown: string): string {
  const target = permissionTarget(permission, folder);
  if (!target.missing) {
    if (target.toolLabel !== undefined) return shownTargetName(target, shown.startsWith('zh'));
    if (target.kind === 'tool' && permission.titleMessage !== undefined && target.text === permission.title.trim()) {
      return permissionTitle(permission, shown);
    }
    return target.text;
  }
  return permissionTitle(permission, shown);
}

/** Why it is asked, as the computer and then the agent put it, unless its subject says that already. */
export function permissionReasons(permission: PermissionRequest, folder: string): string[] {
  const target = permissionTarget(permission, folder);
  const subject = target.missing ? permission.title : target.text;
  const reasons: string[] = [];
  for (const reason of [permission.reason ?? '', permission.description ?? '']) {
    if (reason.length > 0 && reason !== subject && !reasons.includes(reason)) reasons.push(reason);
  }
  if (reasons.length === 0 && permission.summary.length > 0 && permission.summary !== subject) {
    reasons.push(permission.summary);
  }
  return reasons;
}

export function permissionAllows(kind?: string): boolean {
  if (kind === undefined) return false;
  return kind === 'allow_once' || kind === 'allow_always';
}

export function isSessionApproval(optionId?: string, kind?: string): boolean {
  // Codex and ACP use allow_always for both session and persistent grants.
  if (optionId === KETTU_ALLOW_SESSION_OPTION_ID) return true;
  return kind === 'allow_always' && (optionId === 'allow_session' || optionId === 'allow_for_session' ||
    optionId === 'allow_permissions_session' || optionId === 'kettu:allow-session');
}

export function isPermissionCancelled(optionId?: string, kind?: string): boolean {
  // Codex sends both decline and dismiss as reject_once, but dismiss returns a cancellation.
  return kind === 'cancelled' || (kind === 'reject_once' && optionId === 'dismiss');
}

export function isPlanApproval(request: PermissionRequest): boolean {
  // Settlement clears the pending plan but keeps its version on the tool entry.
  return request.plan !== undefined || (request.resolvedOptionId !== undefined && request.planVersion !== undefined);
}

export function permissionWasAllowed(request: PermissionRequest): boolean {
  // The host clears the pending options when it sends the decision.
  if (request.resultKind !== undefined && request.resultKind !== 'answered') {
    return permissionAllows(request.resultKind);
  }
  const option = request.options.find((o: PermissionOption): boolean => o.optionId === request.resolvedOptionId);
  return permissionAllows(option?.kind);
}

/** How a request ended. An answer of a kind this app does not know is `unknown`, never `allowed`. */
export type RequestVerdict = 'allowed' | 'denied' | 'cancelled' | 'withdrawn' | 'unknown';

/**
 * How an answered request ended, by the kind the computer sends with the answer. It sends no options any
 * more by then; one that is still here is asked only when the answer came without its kind.
 */
export function requestVerdict(request: PermissionRequest): RequestVerdict {
  const kind = (request.resultKind !== undefined && request.resultKind !== 'answered')
    ? request.resultKind
    : request.options.find((opt: PermissionOption): boolean => opt.optionId === request.resolvedOptionId)?.kind;
  if (permissionAllows(kind)) return 'allowed';
  if (isPermissionCancelled(request.resolvedOptionId, kind)) return 'cancelled';
  if (kind === 'reject_once' || kind === 'reject_always') return 'denied';
  if (kind === 'withdrawn') return 'withdrawn';
  return 'unknown';
}

/** The options in the agent's order, except that one that rejects for good never comes before one that rejects once. */
export function rejectOnceFirst(options: PermissionOption[]): PermissionOption[] {
  const rejects = options.filter((opt: PermissionOption): boolean => !permissionAllows(opt.kind));
  const ordered = rejects.filter((opt: PermissionOption): boolean => opt.kind !== 'reject_always')
    .concat(rejects.filter((opt: PermissionOption): boolean => opt.kind === 'reject_always'));
  let next = 0;
  return options.map((opt: PermissionOption): PermissionOption => permissionAllows(opt.kind) ? opt : ordered[next++]);
}

export function isBypassModeOption(option: PermissionOption): boolean {
  const idLower = option.optionId.toLowerCase();
  const labelLower = option.label.toLowerCase();
  return idLower.includes('bypass') || idLower.includes('full_access') || idLower.includes('fullaccess') ||
    labelLower.includes('full access') || labelLower.includes('bypass');
}

export function planBuildOptions(options: PermissionOption[]): PermissionOption[] {
  return options.filter((opt: PermissionOption): boolean =>
    permissionAllows(opt.kind) && opt.takesNote !== true && !isBypassModeOption(opt));
}

export function planFeedbackOption(options: PermissionOption[]): PermissionOption | undefined {
  return options.find((opt: PermissionOption): boolean => opt.takesNote === true) ??
    options.find((opt: PermissionOption): boolean => !permissionAllows(opt.kind));
}

export function preferredPlanOptionId(options: PermissionOption[]): string {
  const buildOpts = planBuildOptions(options);
  const preferred = buildOpts.find((opt: PermissionOption): boolean => opt.preferred === true);
  if (preferred !== undefined) return preferred.optionId;
  return buildOpts[0]?.optionId ?? '';
}

export function isGlobalMemoryEntry(entry: ThreadEntry): boolean {
  return entry.kind === 'memory' && entry.memoryWrite?.layer === 'global';
}

export function isProposedMemoryEntry(entry: ThreadEntry): boolean {
  return entry.kind === 'memory' && entry.memoryWrite !== undefined &&
    (entry.memoryWrite.layer === 'global' || entry.memoryWrite.layer === 'bot') &&
    entry.memoryWrite.status === 'proposed';
}

export function openRequestFromEntry(entry: ThreadEntry): OpenRequest | undefined {
  if (entry.kind === 'permission' && entry.permission !== undefined && entry.permission.resolvedOptionId === undefined) {
    const perm = entry.permission;
    if (perm.elicitation !== undefined) {
      if (perm.elicitation.kind === 'form') {
        return {
          id: entry.id,
          kind: 'mcp_ask',
          entryId: entry.id,
          calm: false,
          answeredInline: true,
          closesOnExpire: false,
          entry,
        };
      }
      if (perm.elicitation.kind === 'url') {
        return {
          id: entry.id,
          kind: 'mcp_ask',
          entryId: entry.id,
          calm: false,
          answeredInline: false,
          closesOnExpire: false,
          entry,
        };
      }
    }
    if (perm.plan !== undefined) {
      return {
        id: entry.id,
        kind: 'plan',
        entryId: entry.id,
        calm: false,
        answeredInline: false,
        closesOnExpire: false,
        entry,
      };
    }
    return {
      id: entry.id,
      kind: 'permission',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'elicitation' && entry.permission !== undefined && entry.permission.resolvedOptionId === undefined) {
    const isForm = entry.permission.elicitation?.kind === 'form';
    return {
      id: entry.id,
      kind: 'mcp_ask',
      entryId: entry.id,
      calm: false,
      answeredInline: isForm,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'question' && entry.question !== undefined && !entry.question.submitted) {
    // Questions are always answered directly inline in the session thread (matching iOS answeredInlineInSession).
    return {
      id: entry.id,
      kind: 'questions',
      entryId: entry.id,
      calm: false,
      answeredInline: true,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'settings_change' && entry.settingsChange !== undefined &&
    entry.settingsChange.asked && entry.settingsChange.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'settings',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.settingsChange.expiresAt,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'surface_access' && entry.surfaceAccess !== undefined && entry.surfaceAccess.decision === undefined) {
    return {
      id: entry.id,
      kind: 'surface',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.surfaceAccess.expiresAt,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'device_access' && entry.deviceAccess !== undefined && entry.deviceAccess.decision === undefined) {
    return {
      id: entry.id,
      kind: 'device',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.deviceAccess.expiresAt,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'project_mcp' && entry.projectMcp !== undefined && projectMcpWaits(entry.projectMcp)) {
    return {
      id: entry.id,
      kind: 'project_mcp',
      entryId: entry.id,
      calm: true,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'extension_change' && entry.extensionChange !== undefined &&
    extensionChangeWaits(entry.extensionChange)) {
    return {
      id: entry.id,
      kind: 'extension_change',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.extensionChange.expiresAt > 0 ? entry.extensionChange.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'mcp_change' && entry.mcpChange !== undefined && entry.mcpChange.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'mcp_change',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.mcpChange.expiresAt > 0 ? entry.mcpChange.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'bot_change' && entry.botChange !== undefined && entry.botChange.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'bot_change',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.botChange.expiresAt > 0 ? entry.botChange.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'bot_target_access' && entry.botTargetAccess !== undefined &&
    entry.botTargetAccess.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'bot_target_access',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.botTargetAccess.expiresAt > 0 ? entry.botTargetAccess.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'bot_ssh_access' && entry.botSshAccess !== undefined &&
    entry.botSshAccess.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'bot_ssh_access',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.botSshAccess.expiresAt > 0 ? entry.botSshAccess.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'bot_channel_reply' && entry.botChannelReply !== undefined &&
    entry.botChannelReply.state === 'waiting') {
    return {
      id: entry.id,
      kind: 'bot_channel_reply',
      entryId: entry.id,
      calm: false,
      answeredInline: true,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'bot_work_request' && entry.botWorkRequest !== undefined &&
    botWorkRequestWaits(entry.botWorkRequest)) {
    return {
      id: entry.id,
      kind: 'bot_work_request',
      entryId: entry.id,
      calm: false,
      answeredInline: true,
      closesOnExpire: false,
      entry,
      asks: entry.botWorkRequest.step !== undefined ? openRequestFromEntry(entry.botWorkRequest.step) : undefined,
    };
  }
  if (entry.kind === 'bot_delivery' && entry.botDelivery !== undefined &&
    botDeliveryAwaitsAction(entry.botDelivery.delivery)) {
    return {
      id: entry.id,
      kind: 'bot_delivery',
      entryId: entry.id,
      calm: false,
      answeredInline: true,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'routine_change' && entry.routineChange !== undefined && entry.routineChange.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'routine_change',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.routineChange.expiresAt > 0 ? entry.routineChange.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'ssh_access' && entry.sshAccess !== undefined && entry.sshAccess.outcome === null) {
    return {
      id: entry.id,
      kind: 'ssh_access',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.sshAccess.expiresAt > 0 ? entry.sshAccess.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'ssh_exec' && entry.sshExec !== undefined && entry.sshExec.phase === 'pending_exec') {
    return {
      id: entry.id,
      kind: 'ssh_exec',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.sshExec.expiresAt !== null && entry.sshExec.expiresAt > 0 ? entry.sshExec.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'ssh_exec' && entry.sshExec !== undefined && entry.sshExec.phase === 'pending_rollout') {
    return {
      id: `${entry.id}:rollout`,
      kind: 'ssh_rollout',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.sshExec.expiresAt !== null && entry.sshExec.expiresAt > 0 ? entry.sshExec.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  if (entry.kind === 'project_hooks' && entry.projectHooks !== undefined && entry.projectHooks.decision === undefined) {
    return {
      id: entry.id,
      kind: 'project_hooks',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'memory' && entry.memoryWrite !== undefined &&
    (entry.memoryWrite.layer === 'global' || entry.memoryWrite.layer === 'bot') &&
    entry.memoryWrite.status === 'proposed') {
    return {
      id: entry.id,
      kind: 'memory',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'control_ask' && entry.controlAsk !== undefined && entry.controlAsk.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'control',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'host_request' && entry.hostRequest !== undefined && entry.hostRequest.answer === undefined) {
    return {
      id: entry.id,
      kind: 'host_request',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: entry.hostRequest.expiresAt,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'file_access' && isFileAccessWaiting(entry.fileAccess)) {
    return {
      id: entry.id,
      kind: 'file_access',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'market_publish' && entry.marketPublish !== undefined && entry.marketPublish.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'publish',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'problem_report' && entry.problemReport !== undefined && entry.problemReport.outcome === undefined) {
    return {
      id: entry.id,
      kind: 'report',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      closesOnExpire: false,
      entry,
    };
  }
  if (entry.kind === 'genui' && entry.genUi !== undefined && entry.genUi.status === 'waiting') {
    return {
      id: entry.id,
      kind: 'genui',
      entryId: entry.id,
      calm: false,
      answeredInline: true,
      expiresAt: entry.genUi.expiresAt,
      closesOnExpire: true,
      entry,
    };
  }
  const decision = decisionEntryOf(entry);
  if (decision !== undefined && decision.status === 'waiting' && decision.blocking !== false) {
    return {
      id: entry.id,
      kind: 'decision',
      entryId: entry.id,
      calm: false,
      answeredInline: false,
      expiresAt: decision.expiresAt !== undefined && decision.expiresAt > 0 ? decision.expiresAt : undefined,
      closesOnExpire: true,
      entry,
    };
  }
  return undefined;
}

export function waitingOpenRequests(
  entries: ThreadEntry[],
  suggestions: WorkflowSuggestionItem[] = [],
): OpenRequest[] {
  const byId = new Map<string, WorkflowSuggestionItem>();
  for (let i = 0; i < suggestions.length; i++) {
    const s = suggestions[i];
    if (isWorkflowSuggestionWaiting(s)) byId.set(s.id, s);
  }
  // A user message sent after a workflow suggestion suppresses that suggestion from the dock, matching iOS.
  const activeSuggestionByEntry = new Map<string, WorkflowSuggestionItem>();
  if (byId.size > 0) {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.kind === 'user') {
        activeSuggestionByEntry.clear();
      } else if (entry.workflowSuggestionId !== undefined) {
        const card = byId.get(entry.workflowSuggestionId);
        if (card !== undefined) activeSuggestionByEntry.set(entry.id, card);
      }
    }
  }
  const out: OpenRequest[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const suggestion = activeSuggestionByEntry.get(entry.id);
    if (suggestion !== undefined) {
      out.push({
        id: suggestion.id,
        kind: 'suggestion',
        entryId: entry.id,
        calm: suggestion.answer.kind === 'starting',
        answeredInline: false,
        closesOnExpire: false,
        entry,
        suggestion,
      });
      continue;
    }
    const req = openRequestFromEntry(entry);
    if (req !== undefined) out.push(req);
  }
  return out;
}

export function dockOpenRequests(
  entries: ThreadEntry[],
  suggestions: WorkflowSuggestionItem[] = [],
): OpenRequest[] {
  return waitingOpenRequests(entries, suggestions).filter((req: OpenRequest): boolean => !req.answeredInline);
}

/**
 * Filters session dock requests, hiding locally dismissed extension approvals, restricted bot_work asks and
 * suggested workflows, which their card in the conversation answers so that the composer stays.
 */
export function filterSessionDockRequests(
  requests: ReadonlyArray<OpenRequest>,
  dismissedExtensionIds: ReadonlyArray<string>,
  restrictBotWork: boolean,
): OpenRequest[] {
  const out: OpenRequest[] = [];
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    if (req.kind === 'extension_change' && dismissedExtensionIds.includes(req.entryId)) {
      continue;
    }
    if (restrictBotWork && isBotWorkHostRestrictedRequest(req.kind)) {
      continue;
    }
    if (req.kind === 'suggestion') continue;
    out.push(req);
  }
  return out;
}

export function formatCountdown(expiresAt: number, now: number): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function threadHasGrantedSshLease(entries: ThreadEntry[]): boolean {
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind === 'ssh_access' && entry.sshAccess !== undefined) {
      const outcome = entry.sshAccess.outcome;
      if (outcome !== null && outcome.kind === 'granted' && outcome.revoked !== true) {
        return true;
      }
    }
  }
  return false;
}

/** Whether `sentTo`, the id an answer is sent with, belongs to this request. */
export function requestTakes(request: OpenRequest, sentTo: string): boolean {
  if (sentTo.length === 0) return false;
  const entry = request.entry;
  return [
    request.id, request.entryId, entry?.permission?.requestId, entry?.question?.requestId,
    entry?.botChannelReply?.replyId, entry?.botWorkRequest?.permission?.requestId, entry?.botDelivery?.requestId,
  ].includes(sentTo);
}

/**
 * Whether a thread entry (or its attached workflow suggestion) is awaiting user action or approval,
 * so its UI must render with the built-in protected palette instead of a third-party theme.
 */
export function threadEntryAwaitsApproval(
  entry: ThreadEntry,
  suggestion?: WorkflowSuggestionItem,
): boolean {
  if (suggestion !== undefined && isWorkflowSuggestionWaiting(suggestion)) {
    return true;
  }
  if (openRequestFromEntry(entry) !== undefined) {
    return true;
  }
  if (entry.kind === 'bot_work_request' && entry.botWorkRequest?.step !== undefined &&
    openRequestFromEntry(entry.botWorkRequest.step) !== undefined) {
    return true;
  }
  if (entry.kind === 'file_access' && entry.fileAccess !== undefined &&
    entry.fileAccess.outcome === undefined && entry.fileAccess.dismissed !== true) {
    return true;
  }
  if (entry.kind === 'genui' && entry.genUi !== undefined &&
    entry.genUi.status !== 'submitted' && entry.genUi.status !== 'dismissed' &&
    entry.genUi.status !== 'expired' && entry.genUi.status !== 'error') {
    return true;
  }
  const decision = decisionEntryOf(entry);
  if (decision !== undefined && decision.status === 'waiting') {
    return true;
  }
  return false;
}

// A tool entry can ask again. Permission ids are scoped to the full session, not to its entry.
export function permissionAnswerKey(sessionId: string | undefined, request: OpenRequest | undefined): string | undefined {
  const id = (request?.asks ?? request)?.entry?.permission?.requestId ??
    request?.entry?.botWorkRequest?.permission?.requestId;
  return sessionId && id ? JSON.stringify([sessionId, id]) : undefined;
}

// Only older requests without a permission id need the entry and its time.
export function overviewAnswerMatches(
  sessionId: string | undefined, request: OpenRequest | undefined, itemId: string, askedAt: number,
  answeredAt: (key: string) => number | undefined,
): boolean {
  const key = permissionAnswerKey(sessionId, request);
  const at = answeredAt(key ?? itemId);
  return at !== undefined && (key !== undefined || at >= askedAt);
}

/** Names what an answer to `request` goes to; changes when another ask takes the same entry id. */
export function requestAnswerId(request: OpenRequest | undefined): string {
  if (request === undefined) return '';
  const entry = request.entry;
  const inner = request.asks?.entry;
  return [
    request.id,
    entry?.permission?.requestId ?? '',
    entry?.question?.requestId ?? '',
    entry?.botChannelReply?.replyId ?? '',
    entry?.botWorkRequest?.permission?.requestId ?? '',
    entry?.botDelivery?.requestId ?? '',
    entry?.botTargetAccess?.grantRevision?.toString() ?? '',
    inner?.permission?.requestId ?? '',
    inner?.question?.requestId ?? '',
  ].join('\u0001');
}
