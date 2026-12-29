import { agentInboxRecommendedOption, isSafeAgentInboxUrl, isUnsupportedAgentInboxRpcError } from './AgentInboxModels';
import type {
  AgentInboxAnswer, AgentInboxArtifact, AgentInboxItem, AgentInboxOption, AgentInboxSender, AgentInboxSenderKind,
  ScopedAgentInboxItem,
} from './AgentInboxModels';
import type { SessionSummary } from './DomainModels';

export function resolvedInboxSender(item: AgentInboxItem): AgentInboxSender {
  if (item.sender?.id) return item.sender;
  if (item.botId) return { kind: 'bot', id: item.botId };
  if (item.routineId) return { kind: 'routine', id: item.routineId };
  if (item.taskId) return { kind: 'task', id: item.taskId };
  return { kind: 'session', id: item.sessionId };
}

export function isArchivedInInbox(item: AgentInboxItem): boolean {
  const done = item.done;
  if (item.status !== 'done' || done?.answer !== 'archive') return false;
  // Other terminal closures (e.g. "Handled in session") use the same answer.
  return done.label?.trim() === 'Archived' || done.outcome?.split('\n').includes('Archived') === true;
}

export function overviewWaitingKey(hostId: string, kind: AgentInboxSenderKind, id: string): string {
  return hostId + '/' + kind + ':' + id;
}

export function inboxWaitingKey(hostId: string, item: AgentInboxItem): string {
  const sender = resolvedInboxSender(item);
  if (sender.kind === 'bot' || sender.kind === 'session') {
    if (item.taskId) return overviewWaitingKey(hostId, 'task', item.taskId);
    if (item.routineId) return overviewWaitingKey(hostId, 'routine', item.routineId);
  }
  return overviewWaitingKey(hostId, sender.kind, sender.id);
}

export function uniqueOverviewWaitingKeys(blocking: string[], handOffs: string[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const key of blocking.concat(handOffs)) {
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

export interface InboxSenderThread {
  id: string;
  hostId: string;
  sender: AgentInboxSender;
  latest: AgentInboxItem;
  earlier: AgentInboxItem[];
  allItems: AgentInboxItem[];
  isMuted: boolean;
  supportsSenderActions: boolean;
  hasWaitingHandOff: boolean;
  hasUnread: boolean;
  isUnreadFailure: boolean;
  sortTimestamp: number;
}

interface SenderGroup {
  hostId: string;
  sender: AgentInboxSender;
  items: AgentInboxItem[];
}

export function inboxSenderThreads(
  items: ScopedAgentInboxItem[],
  mutedByHost?: Map<string, AgentInboxSender[]>,
  archivedSession?: (hostId: string, id: string) => boolean,
  archivedTask?: (hostId: string, id: string) => boolean,
  taskIdForSession?: (hostId: string, id: string) => string | undefined,
): InboxSenderThread[] {
  const groups = new Map<string, SenderGroup>();
  for (const scoped of items) {
    const item = scoped.item;
    const host = scoped.hostId;
    const sender = resolvedInboxSender(item);
    if (isArchivedInInbox(item)) continue;
    if (!item.autoArchiveSummary && (archivedSession?.(host, item.sessionId) ||
      (sender.kind === 'session' && sender.id !== item.sessionId && archivedSession?.(host, sender.id)))) continue;
    const taskId = item.taskId ?? (sender.kind === 'task' ? sender.id : taskIdForSession?.(host, item.sessionId));
    if (taskId && archivedTask?.(host, taskId)) continue;
    const key = overviewWaitingKey(host, sender.kind, sender.id);
    const group = groups.get(key);
    if (group !== undefined) group.items.push(item);
    else groups.set(key, { hostId: host, sender, items: [item] });
  }

  const threads: InboxSenderThread[] = [];
  groups.forEach((group: SenderGroup, id: string): void => {
    const allItems = group.items.sort((a: AgentInboxItem, b: AgentInboxItem): number =>
      b.createdAt - a.createdAt || b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
    const latest = allItems[0];
    const muted = mutedByHost?.get(group.hostId);
    const isMuted = muted?.some((s: AgentInboxSender): boolean => s.kind === group.sender.kind && s.id === group.sender.id) === true;
    const waiting = !isMuted && allItems.some((it: AgentInboxItem): boolean => it.kind === 'hand_off' && it.status === 'open');
    threads.push({
      id, hostId: group.hostId, sender: group.sender, allItems, latest, earlier: allItems.slice(1), isMuted,
      supportsSenderActions: muted !== undefined,
      hasWaitingHandOff: waiting,
      hasUnread: !waiting && !isMuted && allItems.some((it: AgentInboxItem): boolean => it.unread),
      isUnreadFailure: !isMuted && latest.kind === 'failed' && latest.unread,
      sortTimestamp: Math.max(latest.createdAt, latest.done?.at ?? 0),
    });
  });
  return threads.sort((a: InboxSenderThread, b: InboxSenderThread): number =>
    b.sortTimestamp - a.sortTimestamp || a.id.localeCompare(b.id));
}

export type InboxTabDot = 'none' | 'waiting' | 'unread';

export function inboxTabDot(threads: InboxSenderThread[]): InboxTabDot {
  if (threads.some((t: InboxSenderThread): boolean => t.hasWaitingHandOff)) return 'waiting';
  return threads.some((t: InboxSenderThread): boolean => t.hasUnread) ? 'unread' : 'none';
}

export class InboxDetailReadTracker {
  private activeSender?: string;
  private suppressedLatestItemId?: string;
  private attemptedUnreadIds: Set<string> = new Set<string>();

  reset(): void {
    this.activeSender = undefined;
    this.suppressedLatestItemId = undefined;
    this.attemptedUnreadIds.clear();
  }

  didMarkUnread(senderId: string, latestItemId: string): void {
    this.activeSender = senderId;
    this.suppressedLatestItemId = latestItemId;
    this.attemptedUnreadIds.clear();
  }

  shouldAutoMarkSenderRead(thread: InboxSenderThread | undefined, isPageVisible: boolean, isAppForeground: boolean): boolean {
    if (!isPageVisible || !isAppForeground) {
      this.attemptedUnreadIds.clear();
      return false;
    }
    if (!thread) return false;
    if (this.activeSender !== thread.id) {
      this.reset();
      this.activeSender = thread.id;
    }
    const unread = thread.allItems.filter((item: AgentInboxItem): boolean => item.unread);
    if (unread.length === 0) {
      this.attemptedUnreadIds.clear();
      return false;
    }
    if (this.suppressedLatestItemId === thread.latest.id) return false;
    this.suppressedLatestItemId = undefined;
    if (unread.every((item: AgentInboxItem): boolean => this.attemptedUnreadIds.has(item.id))) return false;
    for (const item of unread) this.attemptedUnreadIds.add(item.id);
    return true;
  }
}

export interface AgentInboxApprovalSubmission {
  answer: AgentInboxAnswer;
  label?: string;
  consumesNote: boolean;
}

export function resolveInboxApproval(action: 'primary' | 'decline', note: string): AgentInboxApprovalSubmission {
  if (action === 'decline') return { answer: 'decline', label: 'Declined', consumesNote: false };
  const text = note.trim();
  if (!text) return { answer: 'approve', label: 'Approved', consumesNote: false };
  return { answer: { text }, consumesNote: true };
}

export class AgentInboxOptionSelection {
  itemId?: string;
  optionId?: string;

  select(optionId: string, itemId: string): void {
    this.itemId = itemId;
    this.optionId = optionId;
  }

  sync(itemId?: string): void {
    if (itemId === this.itemId) return;
    this.itemId = itemId;
    this.optionId = undefined;
  }

  reset(): void {
    this.itemId = undefined;
    this.optionId = undefined;
  }

  activeOption(item: AgentInboxItem): AgentInboxOption | undefined {
    if (item.status !== 'open' || !item.options?.length) return undefined;
    if (this.itemId === item.id) {
      const choice = item.options.find((opt: AgentInboxOption): boolean => opt.id === this.optionId);
      if (choice) return choice;
    }
    return agentInboxRecommendedOption(item);
  }
}

export interface AgentInboxHandOffSubmission {
  answer: AgentInboxAnswer;
  label?: string;
}

export function resolveInboxHandOff(item: AgentInboxItem, selectedOption?: AgentInboxOption): AgentInboxHandOffSubmission {
  if (item.status === 'open' && selectedOption && item.options?.some((opt: AgentInboxOption): boolean => opt.id === selectedOption.id)) {
    return { answer: { option: selectedOption.id } };
  }
  return { answer: 'approve', label: 'Done' };
}

export function reconcileInboxReplyDraft(current: string, submitted: string, sameTarget: boolean = true): string {
  return sameTarget && !current.trim() ? submitted : current;
}

export function isInboxSessionArchived(summary: SessionSummary | undefined, item: AgentInboxItem): boolean {
  return summary !== undefined ? summary.archivedAt !== undefined : item.sessionArchived === true;
}

export function shouldFallbackLegacyUnarchive(code: string, message: string): boolean {
  const lower = message.toLowerCase();
  if (lower.includes('project') || lower.includes('项目')) return false;
  if (isUnsupportedAgentInboxRpcError(code)) return true;
  if (code.toLowerCase() === 'invalid_params') return lower.includes('unarchive');
  return code.toLowerCase() === 'restricted' && (lower.includes('archived') || lower.includes('已归档'));
}

export interface ResolvedInboxAttachment {
  kind: 'pr' | 'link' | 'artifact' | 'fact';
  id: string;
  title: string;
  subtitle?: string;
  url?: string;
  repo?: string;
  number?: number;
  state?: string;
  artifact?: AgentInboxArtifact;
  mono?: boolean;
  opensSession?: boolean;
}

interface InboxPrRef {
  repo: string;
  number: number;
  key: string;
}

function githubPull(url: string): InboxPrRef | undefined {
  const match = /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(url.trim());
  if (!match) return undefined;
  const number = Number(match[2]);
  if (number <= 0 || !Number.isSafeInteger(number)) return undefined;
  return { repo: match[1], number, key: match[1].toLowerCase() + '#' + number };
}

function duplicatePull(label: string, value: string, known: Map<string, InboxPrRef>): boolean {
  for (const text of [label, value]) {
    const url = /https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/i.exec(text);
    const pr = url ? githubPull(url[0]) : undefined;
    if (pr && known.has(pr.key)) return true;
  }
  const reference = /^(?:(?:合并请求|pull\s*request|pr)\s*)?#(\d+)$/i.exec(label.trim());
  if (!reference) return false;
  const repo = /\b([\w.-]+\/[\w.-]+)\b/.exec(value);
  const number = Number(reference[1]);
  if (repo) return known.has(repo[1].toLowerCase() + '#' + number);
  let matches = 0;
  known.forEach((pr: InboxPrRef): void => {
    if (pr.number === number) matches++;
  });
  return matches === 1;
}

export function resolveInboxAttachments(
  item: AgentInboxItem, summary?: SessionSummary, hasSessionTarget: boolean = false,
): ResolvedInboxAttachment[] {
  const rows: ResolvedInboxAttachment[] = [];
  const known = new Map<string, InboxPrRef>();
  const liveStates = new Map<string, string>();
  const remember = (url: string, repo: string, number: number, state?: string): void => {
    const key = githubPull(url)?.key ?? repo.toLowerCase() + '#' + number;
    if (state?.trim() && !liveStates.has(key)) liveStates.set(key, state.trim().toLowerCase());
  };
  for (const pr of summary?.prs ?? []) remember(pr.url, pr.owner + '/' + pr.repo, pr.number, pr.state);
  if (summary?.pr) remember(summary.pr.url, '', summary.pr.number, summary.pr.state);
  const pushPull = (url: string, repo: string, number: number, fallback?: string): void => {
    if (!isSafeAgentInboxUrl(url)) return;
    const ref: InboxPrRef = githubPull(url) ?? { repo, number, key: repo.toLowerCase() + '#' + number };
    if (known.has(ref.key)) return;
    known.set(ref.key, ref);
    rows.push({
      kind: 'pr', id: 'pr:' + ref.key, title: ref.repo + ' #' + ref.number, url, repo: ref.repo,
      number: ref.number, state: liveStates.get(ref.key) ?? fallback?.trim().toLowerCase(),
    });
  };
  if (item.finished?.pullRequests?.length) {
    for (const pr of item.finished.pullRequests) pushPull(pr.url, pr.repo, pr.number, pr.state);
  } else if (summary?.prs?.length) {
    for (const pr of summary.prs) pushPull(pr.url, pr.owner + '/' + pr.repo, pr.number, pr.state);
  } else if (summary?.pr) {
    pushPull(summary.pr.url, '', summary.pr.number, summary.pr.state);
  }
  const pushLink = (id: string, title: string, url: string, subtitle?: string): void => {
    const pr = githubPull(url);
    if (pr) {
      pushPull(url, pr.repo, pr.number);
      return;
    }
    const host = url.trim().replace(/^https?:\/\/(?:www\.)?/i, '').split(/[/?#]/)[0];
    rows.push({ kind: 'link', title, id, url, subtitle: subtitle?.trim() || (host !== title ? host : undefined) });
  };
  if (item.link && isSafeAgentInboxUrl(item.link.url)) {
    pushLink('link:' + item.link.url, item.link.label, item.link.url, item.link.subtitle);
  }
  for (const artifact of item.artifacts ?? []) {
    rows.push({ kind: 'artifact', id: 'artifact:' + artifact.id, title: artifact.title, artifact });
  }
  const facts = item.facts ?? [];
  for (let i = 0; i < facts.length; i++) {
    const fact = facts[i];
    if (fact.url && isSafeAgentInboxUrl(fact.url)) {
      pushLink('fact:' + i, fact.label, fact.url, fact.value);
    } else if (!duplicatePull(fact.label, fact.value, known)) {
      rows.push({
        kind: 'fact', id: 'fact:' + i, title: fact.label, subtitle: fact.value.trim(), mono: fact.mono,
        opensSession: item.autoArchiveSummary === true && hasSessionTarget,
      });
    }
  }
  return rows;
}
