import type { BotSessionRef } from './BotModels';
import { botOpeningPrompt } from './BotPrompt';
import type { AttachmentRecord, FileChange, PlanStep, SessionOrigin, ThreadEntry, ToolKind } from './DomainModels';
import { parseMarkdown, splitReply } from './Markdown';
import type { MarkdownBlock } from './Markdown';
import { ReplyCard } from './ReplyCard';
import { kettuEventOf, stepCheckDataOf } from './OpenRequests';
import { stripBotContextPreamble } from './SessionSanitizer';
import {
  FILE_ACCESS_TOOL, isKettuDividerEvent, isKettuInlineEvent, normalizeKettuToolName,
} from './ThreadRequestModels';
import { allowsTurnClosingItems, collectTurnFileChanges } from './TurnSettlement';
import type { TurnRunState } from './TurnSettlement';

export interface ConversationBuildContext {
  origin?: SessionOrigin;
  bot?: BotSessionRef;
  hasOlder?: boolean;
  /** The personal assistant's own chat. */
  assistantChat?: boolean;
}

export interface ConversationRow {
  id: string;
  revision?: number;
  entries: ThreadEntry[];
  work: boolean;
  markdown?: MarkdownBlock[];
  fileChanges?: FileChange[];
  turnDurationMs?: number;
  replyEntryId?: string;
  replyMarkdown?: string;
  botPromptTitle?: string;
  botPromptText?: string;
}

export interface WorkPart {
  kind: ToolKind;
  count: number;
}

export function workKind(entry: ThreadEntry): ToolKind {
  if (entry.kind === 'thought' || entry.kind === 'memory') return 'think';
  return entry.tool?.category ?? 'other';
}

function groupable(entry: ThreadEntry): boolean {
  if (entry.kind === 'tool') {
    if (entry.workflowSuggestionId !== undefined) return false;
    if (stepCheckDataOf(entry) !== undefined) return false;
    return true;
  }
  if (entry.kind === 'thought') return true;
  if (entry.kind === 'memory') {
    const status = entry.memoryWrite?.status;
    return status === 'written' || status === 'undone';
  }
  return false;
}

function isNormalTurnEnd(stopReason: string | undefined): boolean {
  return stopReason === undefined || stopReason === '' || stopReason === 'end_turn' || stopReason === 'completed';
}

function startsTurn(entry: ThreadEntry): boolean {
  if (entry.kind === 'user') {
    const ev = kettuEventOf(entry);
    if (isKettuDividerEvent(ev) || isKettuInlineEvent(ev)) return false;
  }
  return (entry.kind === 'user' || entry.kind === 'session_message') && entry.steered !== true && entry.approval !== true;
}

/**
 * Leaves out the calls that hand a job out while they run, and once their turn shows a receipt, which
 * says the same and more. A call that failed, came to no receipt or asked first keeps its row.
 */
function withoutHandOuts(entries: ThreadEntry[]): ThreadEntry[] {
  const kept: ThreadEntry[] = [];
  let receipt = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind === 'bot_handoff' || entry.kind === 'bot_receipt') {
      receipt = true;
    } else if (entry.kind === 'turn_end' || startsTurn(entry)) {
      receipt = false;
    } else if (entry.kind === 'tool' && entry.tool !== undefined) {
      const name = normalizeKettuToolName(entry.tool.name);
      const status = entry.tool.status;
      if ((name === 'handoff_to_bot' || name === 'start_session') &&
        (status === 'pending' || status === 'running' || (receipt && status === 'done'))) continue;
    }
    kept.push(entry);
  }
  return kept.length === entries.length ? entries : kept.reverse();
}

interface ReplyPart {
  text: string;
  streaming: boolean;
  markdown: MarkdownBlock[];
}

interface ParsedReply {
  text: string;
  streaming: boolean;
  parts: ReplyPart[];
}

interface CachedReplyEntry {
  id: string;
  reply: ParsedReply;
}

interface CachedTurn {
  entries: ThreadEntry[];
  runState: TurnRunState;
  firstEntryId: string | undefined;
  origin: SessionOrigin | undefined;
  hasBot: boolean;
  botId: string | undefined;
  botName: string | undefined;
  botHandle: string | undefined;
  botSourceKind: string | undefined;
  rows: ConversationRow[];
  replies: CachedReplyEntry[];
}

function sameCachedTurn(
  cached: CachedTurn,
  entries: ThreadEntry[],
  runState: TurnRunState,
  firstEntryId: string | undefined,
  context: ConversationBuildContext | undefined,
): boolean {
  if (cached.runState !== runState) return false;
  if (cached.firstEntryId !== firstEntryId) return false;
  if (cached.origin !== context?.origin) return false;
  const bot = context?.bot;
  const hasBot = bot !== undefined;
  if (cached.hasBot !== hasBot) return false;
  if (hasBot && bot !== undefined) {
    if (cached.botId !== bot.botId ||
      cached.botName !== bot.botName ||
      cached.botHandle !== bot.botHandle ||
      cached.botSourceKind !== bot.sourceKind) {
      return false;
    }
  }
  if (cached.entries.length !== entries.length) return false;
  for (let i = 0; i < entries.length; i++) {
    if (cached.entries[i] !== entries[i]) return false;
  }
  return true;
}

export class ConversationRows {
  private replies: Map<string, ParsedReply> = new Map();
  private previous: Map<string, ConversationRow> = new Map();
  private previousTurns: Map<ThreadEntry, CachedTurn> = new Map();
  private revision: number = 0;

  private splitTurns(entries: ThreadEntry[]): ThreadEntry[][] {
    if (entries.length === 0) return [];
    const turns: ThreadEntry[][] = [];
    let current: ThreadEntry[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (i > 0 && startsTurn(entry) && current.length > 0) {
        turns.push(current);
        current = [];
      }
      current.push(entry);
    }
    if (current.length > 0) turns.push(current);
    return turns;
  }

  private buildTurnRows(
    turnEntries: ThreadEntry[],
    runState: TurnRunState,
    replies: Map<string, ParsedReply>,
    turnReplies: CachedReplyEntry[],
    firstEntryId: string | undefined,
    context: ConversationBuildContext | undefined,
  ): ConversationRow[] {
    const allowsClosing = allowsTurnClosingItems(turnEntries, runState);
    const rows: ConversationRow[] = [];
    let work: ConversationRow | undefined;
    let accumulatedMs = 0;
    let lastReplyEntryId: string | undefined;
    const replyPartsForCopy: string[] = [];

    const flushWork = (): void => {
      work = undefined;
    };

    const removeEarlierClosingRows = (): void => {
      for (let i = rows.length - 1; i >= 0; i--) {
        const kind = rows[i].entries[0]?.kind;
        if (kind === 'changes') {
          rows.splice(i, 1);
        } else if (kind === 'turn_end' && isNormalTurnEnd(rows[i].entries[0]?.stopReason)) {
          accumulatedMs += rows[i].turnDurationMs ?? rows[i].entries[0]?.durationMs ?? 0;
          rows.splice(i, 1);
        }
      }
    };

    for (const entry of turnEntries) {
      if (entry.kind === 'plan') continue;
      if (entry.kind === 'user' && entry.approval === true) continue;
      if (groupable(entry)) {
        if (work === undefined) {
          work = { id: `work:${entry.id}`, work: true, entries: [] };
          rows.push(work);
        }
        work.entries.push(entry);
        continue;
      }
      flushWork();
      if (entry.kind === 'notice' && entry.backgroundEnded === true) {
        continue;
      }
      if (entry.kind === 'diff') {
        // Diff entries are folded into the per-turn ChangesCard once the turn settles.
        continue;
      }
      if (entry.kind === 'turn_end') {
        if (allowsClosing) {
          removeEarlierClosingRows();
          const files = collectTurnFileChanges(turnEntries);
          if (files.length > 0) {
            const changesEntry: ThreadEntry = {
              id: `changes:${entry.id}`,
              kind: 'changes',
              createdAt: entry.createdAt,
              fileChanges: files,
            };
            rows.push({
              id: changesEntry.id,
              work: false,
              entries: [changesEntry],
              fileChanges: files,
            });
          }
          const totalDuration = accumulatedMs + (entry.durationMs ?? 0);
          const replyMd = replyPartsForCopy.join('\n\n').trim();
          rows.push({
            id: entry.renderId ?? entry.id,
            work: false,
            entries: [entry],
            turnDurationMs: totalDuration,
            replyEntryId: lastReplyEntryId ?? entry.id,
            replyMarkdown: replyMd.length > 0 ? replyMd : undefined,
          });
          accumulatedMs = 0;
        } else if (!isNormalTurnEnd(entry.stopReason)) {
          // Non-normal stops (cancelled, refusal, max_tokens) still show their stop line without ChangesCard.
          const replyMd = replyPartsForCopy.join('\n\n').trim();
          rows.push({
            id: entry.renderId ?? entry.id,
            work: false,
            entries: [entry],
            turnDurationMs: entry.durationMs ?? 0,
            replyEntryId: lastReplyEntryId ?? entry.id,
            replyMarkdown: replyMd.length > 0 ? replyMd : undefined,
          });
        }
        continue;
      }
      if (entry.kind === 'notice' && entry.dismissed === true) {
        continue;
      }
      if (entry.kind === 'git') {
        const ev = entry.gitEntry?.event ?? '';
        if (ev !== 'branch' && ev !== 'commit' && ev !== 'push' && ev !== 'pull_request') continue;
      }
      if (entry.kind === 'file_access' && entry.fileAccess !== undefined) {
        if (entry.fileAccess.source === 'fallback' &&
          (entry.fileAccess.dismissed === true || entry.fileAccess.outcome !== undefined)) {
          continue;
        }
        if (entry.fileAccess.source === 'tool' && entry.fileAccess.outcome !== undefined) {
          const hasTool = turnEntries.some((te: ThreadEntry): boolean =>
            te.kind === 'tool' && te.tool !== undefined &&
            (te.tool.name === FILE_ACCESS_TOOL || te.tool.name.endsWith(`_${FILE_ACCESS_TOOL}`) ||
              te.tool.name.endsWith(`:${FILE_ACCESS_TOOL}`)));
          if (hasTool) continue;
        }
      }
      const id = entry.renderId ?? entry.id;
      if (entry.kind === 'assistant' && entry.text) {
        lastReplyEntryId = entry.id;
        const plainReply = ReplyCard.plain(entry.text).trim();
        if (plainReply.length > 0) {
          replyPartsForCopy.push(plainReply);
        }
        const cached = this.replies.get(id);
        let reply: ParsedReply;
        if (cached?.text === entry.text && cached.streaming === false && entry.streaming !== true) {
          reply = cached;
        } else {
          const chunks = splitReply(entry.text);
          const parts: ReplyPart[] = [];
          let formulaCount = 0;
          for (let index = 0; index < chunks.length; index++) {
            const chunk = chunks[index];
            const isLastStreaming = entry.streaming === true && index === chunks.length - 1;
            const prevPart = cached?.parts[index];
            const markdown = (!isLastStreaming && prevPart?.text === chunk && prevPart.streaming === false)
              ? prevPart.markdown
              : parseMarkdown(chunk, { streaming: isLastStreaming, formulasBefore: formulaCount });
            for (let b = 0; b < markdown.length; b++) {
              if (markdown[b].equationNumber !== undefined) {
                formulaCount = Math.max(formulaCount, markdown[b].equationNumber ?? 0);
              }
            }
            parts.push({ text: chunk, streaming: isLastStreaming, markdown });
          }
          reply = { text: entry.text, streaming: entry.streaming === true, parts };
        }
        replies.set(id, reply);
        turnReplies.push({ id, reply });
        for (let index = 0; index < reply.parts.length; index++) {
          const rowId = index === 0 ? id : `${id}#${index + 1}`;
          const old = this.previous.get(rowId);
          const markdown = reply.parts[index].markdown;
          rows.push(old?.entries[0] === entry && old.markdown === markdown ? old :
            { id: rowId, work: false, entries: [entry], markdown });
        }
      } else {
        if (entry.kind === 'compaction' && rows[rows.length - 1]?.entries[0].kind === 'compaction') rows.pop();
        let markdown: MarkdownBlock[] | undefined;
        let botPromptTitle: string | undefined;
        let botPromptText: string | undefined;
        if (entry.kind === 'user' || entry.kind === 'session_message') {
          const opening = botOpeningPrompt(entry, firstEntryId, context?.origin, context?.bot);
          if (opening !== null) {
            botPromptTitle = opening.title ?? undefined;
            botPromptText = opening.text;
          }
          const prior = this.previous.get(id);
          const sameOpening = prior !== undefined &&
            prior.entries[0] === entry &&
            prior.botPromptTitle === botPromptTitle &&
            prior.botPromptText === botPromptText;
          markdown = sameOpening
            ? prior.markdown
            : parseMarkdown(opening !== null ? opening.text : stripBotContextPreamble(entry.text ?? ''), {
              // The user may be asking about the UI example itself. Keep gallery navigation.
              allowReplyCards: entry.kind === 'user' ? 'gallery' : true,
            });
        }
        rows.push({ id, work: false, entries: [entry], markdown, botPromptTitle, botPromptText });
      }
    }
    return rows;
  }

  build(
    entries: ThreadEntry[],
    lastTurnRunState: TurnRunState = 'idle',
    context?: ConversationBuildContext,
  ): ConversationRow[] {
    const rows: ConversationRow[] = [];
    const replies = new Map<string, ParsedReply>();
    const nextTurns = new Map<ThreadEntry, CachedTurn>();
    const firstEntryId = context !== undefined && context.hasOlder !== true && entries.length > 0
      ? entries[0].id
      : undefined;
    const turns = this.splitTurns(context?.assistantChat === true ? withoutHandOuts(entries) : entries);
    for (let t = 0; t < turns.length; t++) {
      const turnEntries = turns[t];
      const state: TurnRunState = t === turns.length - 1 ? lastTurnRunState : 'idle';
      const head = turnEntries[0];
      const cached = this.previousTurns.get(head);
      if (cached !== undefined && sameCachedTurn(cached, turnEntries, state, firstEntryId, context)) {
        this.previousTurns.delete(head);
        for (let r = 0; r < cached.rows.length; r++) {
          rows.push(cached.rows[r]);
        }
        for (let k = 0; k < cached.replies.length; k++) {
          replies.set(cached.replies[k].id, cached.replies[k].reply);
        }
        nextTurns.set(head, cached);
        continue;
      }
      const turnReplies: CachedReplyEntry[] = [];
      const turnRows = this.buildTurnRows(turnEntries, state, replies, turnReplies, firstEntryId, context);
      for (let r = 0; r < turnRows.length; r++) {
        rows.push(turnRows[r]);
      }
      const bot = context?.bot;
      nextTurns.set(head, {
        entries: turnEntries,
        runState: state,
        firstEntryId,
        origin: context?.origin,
        hasBot: bot !== undefined,
        botId: bot?.botId,
        botName: bot?.botName,
        botHandle: bot?.botHandle,
        botSourceKind: bot?.sourceKind,
        rows: turnRows,
        replies: turnReplies,
      });
    }
    const previous = new Map<string, ConversationRow>();
    let hasDuplicateId = false;
    for (const row of rows) {
      if (previous.has(row.id)) hasDuplicateId = true;
      const old = this.previous.get(row.id);
      previous.set(row.id, row);
      if (row === old) continue;
      if (old === undefined) {
        row.revision = ++this.revision;
        continue;
      }
      const sameChanges = (row.fileChanges === undefined && old.fileChanges === undefined) ||
        (row.fileChanges !== undefined && old.fileChanges !== undefined &&
          row.fileChanges.length === old.fileChanges.length &&
          row.fileChanges.every((fc: FileChange, idx: number): boolean =>
            fc.path === old.fileChanges![idx].path &&
            fc.added === old.fileChanges![idx].added &&
            fc.removed === old.fileChanges![idx].removed &&
            fc.edits.length === old.fileChanges![idx].edits.length));
      if (sameChanges && row.turnDurationMs === old.turnDurationMs &&
        row.replyEntryId === old.replyEntryId &&
        row.replyMarkdown === old.replyMarkdown &&
        row.botPromptTitle === old.botPromptTitle &&
        row.botPromptText === old.botPromptText &&
        row.entries.length === old.entries.length &&
        row.entries.every((entry: ThreadEntry, index: number): boolean => entry === old.entries[index])) {
        row.revision = old.revision;
        continue;
      }
      const imageSources = row.entries[0].images ?? [];
      const oldImages = old?.entries[0].images ?? [];
      const attachments = row.entries[0].attachments ?? [];
      const oldAttachments = old?.entries[0].attachments ?? [];
      const sameReply = row.markdown !== undefined && row.markdown === old.markdown &&
        row.botPromptTitle === old.botPromptTitle && row.botPromptText === old.botPromptText &&
        row.entries[0].kind === old.entries[0].kind && row.entries[0].steered === old.entries[0].steered &&
        attachments.length === oldAttachments.length && attachments.every((attachment: AttachmentRecord, index: number): boolean =>
          attachment.id === oldAttachments[index].id && attachment.name === oldAttachments[index].name) &&
        imageSources.length === oldImages.length && imageSources.every((image: string, index: number): boolean => image === oldImages[index]);
      // ArkUI V1 needs a changed key for replaced content and stable keys for untouched rows.
      row.revision = sameReply ? old.revision : ++this.revision;
    }
    this.previous = previous;
    this.replies = replies;
    this.previousTurns = hasDuplicateId ? new Map() : nextTurns;
    return rows;
  }
}

interface TimedTool {
  started: number;
  finished?: number;
  observed: boolean;
}

export class ToolTimes {
  private tools: Map<string, TimedTool> = new Map();
  private sessionId: string = '';

  update(sessionId: string, entries: ThreadEntry[], now: number): void {
    const first = this.sessionId !== sessionId;
    if (first) {
      this.tools.clear();
      this.sessionId = sessionId;
    }
    const seen = new Set<string>();
    for (const entry of entries) {
      const status = entry.tool?.status;
      if (status === undefined) continue;
      seen.add(entry.id);
      const prior = this.tools.get(entry.id);
      if (status === 'running') {
        if (prior === undefined) this.tools.set(entry.id, { started: now, observed: !first });
      } else if (prior !== undefined && prior.finished === undefined) {
        prior.finished = now;
      }
    }
    for (const id of this.tools.keys()) {
      if (!seen.has(id)) this.tools.delete(id);
    }
  }

  start(id: string): number | undefined {
    const tool = this.tools.get(id);
    return tool?.observed === true && tool.finished === undefined ? tool.started : undefined;
  }

  duration(id: string): number | undefined {
    const tool = this.tools.get(id);
    return tool?.observed === true && tool.finished !== undefined ? tool.finished - tool.started : undefined;
  }
}

export function workParts(entries: ThreadEntry[]): WorkPart[] {
  const parts: WorkPart[] = [];
  const counts: Map<ToolKind, number> = new Map();
  for (const entry of entries) {
    if (entry.tool?.status !== 'done') continue;
    const kind = workKind(entry);
    const target: ToolKind = kind === 'delete' || kind === 'move' ? 'edit' : kind;
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  const order: ToolKind[] = ['edit', 'read', 'search', 'execute', 'fetch', 'other', 'think'];
  for (const kind of order) {
    const count = counts.get(kind);
    if (count !== undefined) parts.push({ kind, count });
  }
  return parts;
}

export function elapsed(ms: number, chinese: boolean): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  const sep = chinese ? '' : ' ';
  if (hours > 0) return `${hours}${chinese ? '小时' : 'h'}${minutes > 0 ? `${sep}${minutes}${chinese ? '分钟' : 'm'}` : ''}`;
  if (minutes > 0) return `${minutes}${chinese ? '分钟' : 'm'}${remainder > 0 ? `${sep}${remainder}${chinese ? '秒' : 's'}` : ''}`;
  return `${remainder}${chinese ? '秒' : 's'}`;
}

export function stepTime(ms: number, chinese: boolean): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 9950) return `${(ms / 1000).toFixed(1)}s`;
  return elapsed(Math.round(ms / 1000) * 1000, chinese);
}

export function currentPlanStep(steps: PlanStep[]): number {
  const active = steps.findIndex((step: PlanStep): boolean => step.status === 'in_progress');
  if (active >= 0) return active;
  const next = steps.findIndex((step: PlanStep): boolean => step.status === 'pending');
  return next >= 0 ? next : steps.length - 1;
}
