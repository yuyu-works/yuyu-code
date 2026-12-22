// Pure Overview Inbox helpers: request filtering, row title extraction, waiting duration,
// "It just said" last agent message lookup, and batch safe-permission execution.
// Kept ArkTS-strict with zero Node/DOM globals.

import type { PermissionRequest, ThreadEntry } from './DomainModels';
import {
  batchAllowOnceOption,
  batchDenyOption,
  isBatchSafePermission,
  permissionSubject,
} from './OpenRequests';
import type { OpenRequest } from './OpenRequests';
import { sanitizeSessionMarkdown } from './SessionSanitizer';

export type InboxNeedFilter = 'all' | 'permissions' | 'questions' | 'plans';
export type InboxNeedCategory = 'permissions' | 'questions' | 'plans' | 'other';

export interface InboxFilterCounts {
  all: number;
  permissions: number;
  questions: number;
  plans: number;
}

export interface BatchPermissionTarget {
  id: string;
  sessionId: string;
  requestId: string;
  optionId: string;
}

export interface BatchPermissionOutcome {
  verified: boolean;
  succeededIds: string[];
  failures: Record<string, string>;
}

export function inboxNeedCategoryOf(request?: OpenRequest, needsYouReason?: string): InboxNeedCategory {
  if (request !== undefined) {
    const kind = (request.asks ?? request).kind;
    if (kind === 'permission') return 'permissions';
    if (kind === 'questions') return 'questions';
    if (kind === 'plan') return 'plans';
    return 'other';
  }
  if (needsYouReason === 'plan_approval') return 'plans';
  if (needsYouReason === 'awaiting_question') return 'questions';
  return 'other';
}

export function inboxFilterMatches(category: InboxNeedCategory, filter: InboxNeedFilter): boolean {
  if (filter === 'all') return true;
  return category === filter;
}

export function countInboxFilterCategories(categories: InboxNeedCategory[]): InboxFilterCounts {
  let permissions = 0;
  let questions = 0;
  let plans = 0;
  for (let i = 0; i < categories.length; i++) {
    const cat = categories[i];
    if (cat === 'permissions') permissions++;
    else if (cat === 'questions') questions++;
    else if (cat === 'plans') plans++;
  }
  return { all: categories.length, permissions, questions, plans };
}

function collapseSingleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function extractPermissionCommand(permission: PermissionRequest, folder: string, shown: string): string {
  if (permission.command !== undefined && permission.command.trim().length > 0) {
    return collapseSingleLine(permission.command);
  }
  if (permission.toolKind === 'execute') {
    const subj = permissionSubject(permission, folder, shown);
    if (subj.length > 0) return collapseSingleLine(subj);
  }
  return '';
}

export function extractQuestionPrompt(entry?: ThreadEntry): string {
  const q = entry?.question;
  if (q === undefined) return '';
  const raw = q.prompts !== undefined && q.prompts.length > 0 ? q.prompts[0].prompt : q.prompt;
  return collapseSingleLine(raw ?? '');
}

export function extractPlanTitle(markdown?: string, fallbackTitle?: string): string {
  if (markdown !== undefined && markdown.trim().length > 0) {
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.length === 0) continue;
      if (line.startsWith('#')) {
        const heading = line.replace(/^#+\s*/, '').replace(/[*_`]/g, '').trim();
        if (heading.length > 0) return collapseSingleLine(heading);
      }
      break;
    }
  }
  if (fallbackTitle !== undefined) {
    const cleaned = collapseSingleLine(fallbackTitle);
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

export function extractLastAgentMessage(entries?: ThreadEntry[], outputReply?: string): string {
  if (entries !== undefined && entries.length > 0) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.kind === 'assistant' && entry.text !== undefined) {
        const cleaned = sanitizeSessionMarkdown(entry.text).trim();
        if (cleaned.length > 0) return cleaned;
      }
    }
  }
  if (outputReply !== undefined) {
    const cleaned = sanitizeSessionMarkdown(outputReply).trim();
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

export function formatWaitingDuration(askedAt: number, now: number, zh: boolean): string {
  if (askedAt <= 0) return '';
  const diffSec = Math.max(0, Math.floor((now - askedAt) / 1000));
  if (diffSec < 60) return zh ? '刚刚' : 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return zh ? `${mins} 分钟` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return zh ? `${hrs} 小时` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return zh ? `${days} 天` : `${days}d`;
}

export function canBatchSelectRequest(request: OpenRequest | undefined, hostOnline: boolean): boolean {
  if (!hostOnline || request === undefined) return false;
  return isBatchSafePermission(request);
}

export function resolveBatchPermissionTarget(
  id: string,
  sessionId: string | undefined,
  request: OpenRequest | undefined,
  hostOnline: boolean,
  mode: 'allow_once' | 'deny',
): BatchPermissionTarget | undefined {
  if (!hostOnline || sessionId === undefined || sessionId.length === 0 || request === undefined) {
    return undefined;
  }
  if (!isBatchSafePermission(request)) return undefined;
  const perm = (request.asks ?? request).entry?.permission;
  if (perm === undefined) return undefined;
  const opt = mode === 'allow_once' ? batchAllowOnceOption(perm) : batchDenyOption(perm);
  if (opt === undefined) return undefined;
  return {
    id,
    sessionId,
    requestId: perm.requestId,
    optionId: opt.optionId,
  };
}

export async function runBatchPermissionResponses(
  targets: BatchPermissionTarget[],
  mode: 'allow_once' | 'deny',
  send: (sessionId: string, requestId: string, optionId: string) => Promise<string | undefined>,
  verifyOnce?: () => Promise<boolean>,
): Promise<BatchPermissionOutcome> {
  const succeededIds: string[] = [];
  const failures: Record<string, string> = {};
  if (targets.length === 0) {
    return { verified: true, succeededIds, failures };
  }
  if (mode === 'allow_once' && verifyOnce !== undefined) {
    const ok = await verifyOnce();
    if (!ok) {
      return { verified: false, succeededIds, failures };
    }
  }
  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    try {
      const error = await send(item.sessionId, item.requestId, item.optionId);
      if (error === undefined || error.length === 0) {
        succeededIds.push(item.id);
      } else {
        failures[item.id] = error;
      }
    } catch (err) {
      const msg = (err as Error)?.message;
      failures[item.id] = msg !== undefined && msg.length > 0 ? msg : 'Request failed';
    }
  }
  return { verified: true, succeededIds, failures };
}
