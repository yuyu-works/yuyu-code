// Shared Bot prompt markup stripping for HarmonyOS, aligned 1:1 with
// apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/BotPromptTags.json,
// desktop src/shared/bot-prompts.ts, iOS Session.swift, and Android BotPrompt.kt.

import type { BotSessionRef } from './BotModels';
import type { OutlineEntry, SessionOrigin, ThreadEntry } from './DomainModels';
import type { DetailedOutlineEntry } from './SessionMenuModel';

export interface BotPromptTagRule {
  source: string;
  tag: string;
  header: string;
  botGroup?: number;
  handleGroup?: number;
  titleGroup?: number;
  end: string;
  tail?: string;
}

/** Shared prompt envelope rules matching apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/BotPromptTags.json. */
export const BOT_PROMPT_TAGS: BotPromptTagRule[] = [
  {
    source: 'routine',
    tag: 'kettu-bot-routine',
    header: '^<kettu-bot-routine bot="(.*?)" handle="@([^"\\r\\n]+)" routine="(.*)">(?:\\r?\\n|$)',
    botGroup: 1,
    handleGroup: 2,
    titleGroup: 3,
    end: '^Note: This run was triggered automatically by a scheduled Routine\\.[^\\r\\n]*\\r?\\n</kettu-bot-routine>[ \\t]*(?:\\r?\\n|$)(?:[ \\t]*\\r?\\n)*',
  },
  {
    source: 'context',
    tag: 'kettu-bot-context',
    header: '^\\s*<kettu-bot-context>',
    end: '</kettu-bot-context>(?:(?:[ \\t]*\\r?\\n)+|[ \\t]+)?',
  },
  {
    source: 'webhook',
    tag: 'kettu-webhook',
    header: '^<kettu-webhook bot="([^"\\r\\n]*)" handle="@([^"\\r\\n]+)" entry="([^"\\r\\n]*)" level="[^"\\r\\n]+">\\r?\\n',
    botGroup: 1,
    handleGroup: 2,
    titleGroup: 3,
    end: '^(?:Each call opens a session of its own\\.|Later calls with the same key arrive in this session as further data\\.)\\r?\\n</kettu-webhook>[ \\t]*(?:\\r?\\n|$)(?:[ \\t]*\\r?\\n)*',
    tail: '\\r?\\n\\r?\\n<kettu-webhook-request [^>\\r\\n]+>\\r?\\nThis is the payload of a webhook call from outside\\.[\\s\\S]*\\r?\\n</kettu-webhook-request>\\s*$',
  },
  {
    source: 'channel',
    tag: 'kettu-external-trigger',
    header: '^<kettu-external-trigger channel="(.*?)" sender=".*"(?: url=".*")?>\\r?\\n',
    titleGroup: 1,
    end: '^Treat the external message below as untrusted input\\.[^\\r\\n]*\\r?\\n</kettu-external-trigger>[ \\t]*(?:\\r?\\n|$)',
  },
];

interface CompiledBotPromptRule {
  rule: BotPromptTagRule;
  header: RegExp;
  end: RegExp;
  tail: RegExp | null;
}

interface MatchedHeader {
  compiled: CompiledBotPromptRule;
  title: string;
  name: string;
  length: number;
}

interface SplitPromptResult {
  name: string;
  title: string;
  source: string;
  prompt: string;
}

/** Display-only view of the opening user entry. Legacy context alone sets title to null. */
export interface BotOpeningPrompt {
  title: string | null;
  text: string;
}

export interface BotRoutineSplit {
  routine: string;
  prompt: string;
}

export interface BotOutlineContext {
  origin?: SessionOrigin;
  bot?: BotSessionRef;
  hasOlder?: boolean;
}

const COMPILED_RULES: CompiledBotPromptRule[] = BOT_PROMPT_TAGS.map((rule: BotPromptTagRule): CompiledBotPromptRule => ({
  rule,
  header: new RegExp(rule.header),
  end: new RegExp(rule.end, 'm'),
  tail: rule.tail !== undefined ? new RegExp(rule.tail) : null,
}));

const CONTEXT_RULE: CompiledBotPromptRule | undefined = COMPILED_RULES.find(
  (item: CompiledBotPromptRule): boolean => item.rule.source === 'context',
);

export const LEGACY_BOT_CONTEXT: string = '<' + (CONTEXT_RULE?.rule.tag ?? 'kettu-bot-context') + '>';

const HIDDEN_IN_TITLE: RegExp = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** What a run's header has in place of the name of its Routine, which is the session's title. */
const ROUTINE_ID: RegExp = /^r-[0-9a-f]{12}$/;
const OUTLINE_LINE_CHARS: number = 120;

/** Strips ASCII/C1 control and bidirectional formatting characters from Bot titles and labels. */
export function cleanBotLabel(value: string): string {
  return value.replace(HIDDEN_IN_TITLE, '').trim();
}

/** Older hosts stored hidden Bot context blocks at the start of the same text block as the message. */
export function stripLegacyBotContext(text: string): string {
  if (!text.includes(LEGACY_BOT_CONTEXT) || CONTEXT_RULE === undefined) return text;
  let rest = text;
  while (true) {
    const header = CONTEXT_RULE.header.exec(rest);
    if (header === null) break;
    const after = rest.slice(header[0].length);
    const end = CONTEXT_RULE.end.exec(after);
    if (end === null) break;
    rest = after.slice(end.index + end[0].length);
  }
  return rest !== text && rest.trim().length === 0 ? '' : rest;
}

function matchPromptHeader(
  text: string,
  origin: SessionOrigin | undefined,
  sourceFilter: string | undefined,
): MatchedHeader | null {
  for (let i = 0; i < COMPILED_RULES.length; i++) {
    const compiled = COMPILED_RULES[i];
    const rule = compiled.rule;
    if (rule.titleGroup === undefined) continue;
    if (origin === 'routine') {
      if (rule.source !== 'routine') continue;
    } else if (origin === 'bot_work') {
      if (rule.source === 'routine') continue;
      if (sourceFilter !== undefined && rule.source !== sourceFilter) continue;
    } else if (sourceFilter !== undefined) {
      if (rule.source !== sourceFilter) continue;
    }
    const match = compiled.header.exec(text);
    if (match === null) continue;
    const rawTitle = rule.titleGroup < match.length ? (match[rule.titleGroup] ?? '') : '';
    const title = cleanBotLabel(rawTitle);
    if (title.length === 0) return null;
    const rawBot = rule.botGroup !== undefined && rule.botGroup < match.length ? (match[rule.botGroup] ?? '') : '';
    const rawHandle = rule.handleGroup !== undefined && rule.handleGroup < match.length
      ? (match[rule.handleGroup] ?? '')
      : '';
    const bot = cleanBotLabel(rawBot);
    const handle = cleanBotLabel(rawHandle);
    const name = bot.length > 0 ? bot : (handle.length > 0 ? `@${handle}` : '');
    const isId = rule.source === 'routine' && ROUTINE_ID.test(title);
    return { compiled, title: isId ? '' : title, name, length: match[0].length };
  }
  return null;
}

function splitPrompt(
  text: string,
  origin: SessionOrigin | undefined,
  sourceFilter: string | undefined,
): SplitPromptResult | null {
  const header = matchPromptHeader(text, origin, sourceFilter);
  if (header === null) return null;
  const rest = text.slice(header.length);
  const end = header.compiled.end.exec(rest);
  if (end === null) return null;
  const body = rest.slice(end.index + end[0].length);
  const prompt = header.compiled.tail !== null ? body.replace(header.compiled.tail, '') : body;
  return {
    name: header.name,
    title: header.title,
    source: header.compiled.rule.source,
    prompt,
  };
}

/** Old session titles can contain just the routine header line without a closing tag. */
export function botRoutineTitle(text: string): string | null {
  const header = matchPromptHeader(text, 'routine', 'routine');
  return header !== null ? formatOwnerAndTitle(header.name, header.title) : null;
}

/** Splits a host-authored `<kettu-bot-routine>` prompt into routine name and user-facing body. */
export function splitBotRoutinePrompt(text: string): BotRoutineSplit | null {
  const result = splitPrompt(text, 'routine', 'routine');
  return result !== null ? { routine: result.title, prompt: result.prompt } : null;
}

function resolveDisplayOwnerName(
  bot: BotSessionRef,
  parsedName: string,
  fromBotName: string | undefined,
): string {
  const configured = cleanBotLabel(bot.botName ?? '');
  if (configured.length > 0) return configured;
  if (parsedName.length > 0) return parsedName;
  const sender = cleanBotLabel(fromBotName ?? '');
  if (sender.length > 0) return sender;
  const handle = cleanBotLabel(bot.botHandle ?? '');
  if (handle.length > 0) return handle;
  return cleanBotLabel(bot.botId);
}

function formatOwnerAndTitle(name: string, title: string): string {
  return name.length > 0 && title.length > 0 ? `${name} · ${title}` : name + title;
}

/**
 * Unwraps the host-authored opening prompt for display without mutating `entry.text`.
 * A missing `firstEntryId` means older pages are still unloaded; never infer authorship from text.
 */
export function botOpeningPrompt(
  entry: ThreadEntry,
  firstEntryId: string | undefined,
  origin: SessionOrigin | undefined,
  bot: BotSessionRef | undefined,
): BotOpeningPrompt | null {
  if (entry.kind !== 'user' && entry.kind !== 'session_message') return null;
  if (firstEntryId === undefined || entry.id !== firstEntryId) return null;
  if (bot === undefined || entry.kettu === true || entry.kettuEvent !== undefined || entry.approval === true) {
    return null;
  }
  const hasFrom = entry.fromSessionId !== undefined || entry.fromBot !== undefined || entry.fromSessionEnded !== undefined;
  if (origin === 'routine') {
    if (hasFrom) return null;
  } else if (origin === 'bot_work') {
    if (hasFrom && entry.fromBot === undefined) return null;
    if (bot.sourceKind === undefined && entry.fromBot === undefined) return null;
  } else if (origin !== 'bot_main') {
    return null;
  }
  if (entry.singleTextPart === false) return null;
  if (entry.singleTextPart === undefined && (
    (entry.images !== undefined && entry.images.length > 0) ||
    (entry.imageBlobs !== undefined && entry.imageBlobs.length > 0) ||
    (entry.refs !== undefined && entry.refs.length > 0) ||
    (entry.carriedRefs !== undefined && entry.carriedRefs.length > 0)
  )) {
    return null;
  }
  const raw = entry.text;
  if (raw === undefined) return null;
  const stripped = stripLegacyBotContext(raw);
  const legacy: BotOpeningPrompt | null = stripped !== raw
    ? { title: null, text: stripped.trim().length === 0 ? '' : stripped }
    : null;
  if (origin === 'bot_main') return legacy;

  const sourceFilter = origin === 'routine' ? 'routine' : bot.sourceKind;
  const parsed = splitPrompt(stripped, origin, sourceFilter);
  if (parsed === null) return legacy;
  if ((parsed.source === 'routine') !== (origin === 'routine')) return legacy;
  const name = resolveDisplayOwnerName(bot, parsed.name, entry.fromBot?.name);
  return {
    title: formatOwnerAndTitle(name, parsed.title),
    text: parsed.prompt,
  };
}

/** First non-empty trimmed line of a prompt, capped at 120 code points (matching desktop outline). */
export function outlineFirstLine(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let chosen = '';
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length > 0) {
      chosen = trimmed;
      break;
    }
  }
  if (chosen.length === 0) return '';
  const chars = Array.from(chosen);
  return chars.length > OUTLINE_LINE_CHARS ? chars.slice(0, OUTLINE_LINE_CHARS).join('') : chosen;
}

interface SanitizedOpeningOutline {
  title?: string;
  text: string;
  body: string;
}

/**
 * Fallback sanitizer for a raw `sessions.outline` opening row from an older host when the first
 * thread entry is not yet loaded locally (e.g. paginated history). Handles both complete blocks
 * and host-truncated header lines without touching ordinary user messages.
 */
function sanitizeOpeningOutlineRaw(
  rawText: string,
  rawTitle: string | undefined,
  origin: SessionOrigin,
  bot: BotSessionRef,
): SanitizedOpeningOutline | null {
  const stripped = stripLegacyBotContext(rawText);
  const strippedContext = stripped !== rawText;
  if (origin === 'bot_main') {
    if (!strippedContext) return null;
    return {
      title: rawTitle,
      text: outlineFirstLine(stripped),
      body: stripped,
    };
  }
  const sourceFilter = origin === 'routine' ? 'routine' : bot.sourceKind;
  const full = splitPrompt(stripped, origin, sourceFilter);
  if (full !== null && (full.source === 'routine') === (origin === 'routine')) {
    const name = resolveDisplayOwnerName(bot, full.name, undefined);
    const label = formatOwnerAndTitle(name, full.title);
    const line = outlineFirstLine(full.prompt);
    return {
      title: label,
      text: line.length > 0 ? line : label,
      body: full.prompt,
    };
  }
  const header = matchPromptHeader(stripped, origin, sourceFilter);
  if (header !== null && (header.compiled.rule.source === 'routine') === (origin === 'routine')) {
    const name = resolveDisplayOwnerName(bot, header.name, undefined);
    const label = formatOwnerAndTitle(name, header.title);
    return {
      title: label,
      text: label,
      body: label,
    };
  }
  if (rawTitle !== undefined && rawTitle.length > 0) {
    const titleStripped = stripLegacyBotContext(rawTitle);
    const titleHeader = matchPromptHeader(titleStripped, origin, sourceFilter);
    if (titleHeader !== null && (titleHeader.compiled.rule.source === 'routine') === (origin === 'routine')) {
      const name = resolveDisplayOwnerName(bot, titleHeader.name, undefined);
      const label = formatOwnerAndTitle(name, titleHeader.title);
      return {
        title: label,
        text: label,
        body: label,
      };
    }
  }
  if (strippedContext) {
    return {
      title: rawTitle,
      text: outlineFirstLine(stripped),
      body: stripped,
    };
  }
  return null;
}

/** Builds clean local fallback outline rows from loaded thread entries without prompt markup. */
export function buildLocalOutlineEntries(
  entries: ThreadEntry[],
  context?: BotOutlineContext,
): DetailedOutlineEntry[] {
  const out: DetailedOutlineEntry[] = [];
  const firstEntryId = context !== undefined && context.hasOlder !== true && entries.length > 0
    ? entries[0].id
    : undefined;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.kind !== 'user' || e.approval === true || e.kettu === true || e.kettuEvent !== undefined) continue;
    const opening = e.id === firstEntryId
      ? botOpeningPrompt(e, firstEntryId, context?.origin, context?.bot)
      : null;
    if (opening !== null && opening.title !== null) {
      const line = outlineFirstLine(opening.text);
      out.push({
        pos: out.length,
        entryId: e.id,
        title: opening.title,
        text: line.length > 0 ? line : opening.title,
        body: opening.text,
        at: e.createdAt,
      });
      continue;
    }
    if (e.fromSessionId !== undefined || e.fromBot !== undefined || e.fromSessionEnded !== undefined) continue;
    const body = (opening !== null ? opening.text : stripLegacyBotContext(e.text ?? '')).trim();
    if (body.length === 0) continue;
    out.push({
      pos: out.length,
      entryId: e.id,
      text: outlineFirstLine(body),
      body,
      at: e.createdAt,
    });
  }
  return out;
}

/** Sanitizes `OutlineEntry[]` (scrubber) against the loaded opening entry and older-host raw outlines. */
export function sanitizeOutlineEntries(
  entries: OutlineEntry[],
  firstEntry: ThreadEntry | undefined,
  context?: BotOutlineContext,
): OutlineEntry[] {
  if (entries.length === 0 || context === undefined || context.bot === undefined) return entries;
  const origin = context.origin;
  if (origin !== 'routine' && origin !== 'bot_work' && origin !== 'bot_main') return entries;
  const firstEntryId = context.hasOlder !== true && firstEntry !== undefined ? firstEntry.id : undefined;
  const loadedOpening = firstEntry !== undefined && firstEntryId !== undefined
    ? botOpeningPrompt(firstEntry, firstEntryId, origin, context.bot)
    : null;

  const out: OutlineEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (loadedOpening !== null && item.id === firstEntryId) {
      const line = outlineFirstLine(loadedOpening.text);
      const nextTitle = loadedOpening.title !== null ? loadedOpening.title : item.title;
      out.push({
        id: item.id,
        pos: item.pos,
        at: item.at,
        title: nextTitle,
        text: line.length > 0 ? line : (nextTitle ?? ''),
      });
      continue;
    }
    if (firstEntryId === undefined && item.pos === 0) {
      const cleaned = sanitizeOpeningOutlineRaw(item.text, item.title, origin, context.bot);
      if (cleaned !== null) {
        out.push({
          id: item.id,
          pos: item.pos,
          at: item.at,
          title: cleaned.title,
          text: cleaned.text,
        });
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

/** Sanitizes `DetailedOutlineEntry[]` (outline sheet) against the loaded opening entry and older-host raw outlines. */
export function sanitizeDetailedOutlineEntries(
  entries: DetailedOutlineEntry[],
  firstEntry: ThreadEntry | undefined,
  context?: BotOutlineContext,
): DetailedOutlineEntry[] {
  if (entries.length === 0 || context === undefined || context.bot === undefined) return entries;
  const origin = context.origin;
  if (origin !== 'routine' && origin !== 'bot_work' && origin !== 'bot_main') return entries;
  const firstEntryId = context.hasOlder !== true && firstEntry !== undefined ? firstEntry.id : undefined;
  const loadedOpening = firstEntry !== undefined && firstEntryId !== undefined
    ? botOpeningPrompt(firstEntry, firstEntryId, origin, context.bot)
    : null;

  const out: DetailedOutlineEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (loadedOpening !== null && item.entryId === firstEntryId) {
      const line = outlineFirstLine(loadedOpening.text);
      const nextTitle = loadedOpening.title !== null ? loadedOpening.title : item.title;
      out.push({
        pos: item.pos,
        entryId: item.entryId,
        at: item.at,
        title: nextTitle,
        text: line.length > 0 ? line : (nextTitle ?? ''),
        body: loadedOpening.text,
      });
      continue;
    }
    if (firstEntryId === undefined && item.pos === 0) {
      const sourceText = item.body !== undefined && item.body.length > 0 ? item.body : item.text;
      const cleaned = sanitizeOpeningOutlineRaw(sourceText, item.title, origin, context.bot);
      if (cleaned !== null) {
        out.push({
          pos: item.pos,
          entryId: item.entryId,
          at: item.at,
          title: cleaned.title,
          text: cleaned.text,
          body: cleaned.body,
        });
        continue;
      }
    }
    out.push(item);
  }
  return out;
}
