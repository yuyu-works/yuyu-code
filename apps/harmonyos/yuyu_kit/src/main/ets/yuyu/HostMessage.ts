// Words what a computer sends beside its own text: the key of a text that both know, and what fills
// it in. It is worded when it is shown, so it is in the app's language and follows a switch of it.

import { HOST_MESSAGES } from './HostMessageTable';
import { builtinYuyuToolName, builtinYuyuToolTitle, displayYuyuToolTitle, yuyuShownName } from './YuyuBrand';

/** What fills a message in: the user's or an agent's own words, a number, or another message. */
export type HostMessageParam = string | number | HostMessage;

/** Plain data, since the device cache keeps it as JSON. */
export interface HostMessage {
  key: string;
  params: Record<string, HostMessageParam>;
}

/** What a notice says. A provider's failure adds another way to reach it, a page and its own words. */
export interface NoticeMessages {
  title?: HostMessage;
  description?: HostMessage;
  route?: HostMessage;
  link?: string;
  detail?: string;
}

/** What an option that is remembered covers: rules or folders and where they count, or a mode. */
export interface PermissionRuleMeta {
  label: HostMessage;
  changes?: PermissionRuleChange[];
}

export interface PermissionRuleChange {
  label: HostMessage;
  place?: HostMessage;
  items?: string[];
}

/** Computers nest messages far less deep. What is deeper is left out, so that the text beside it shows. */
const MAX_DEPTH = 12;

let language = 'en';

/** Sets the app's language for what no view words: an error, and what the Marketplace is asked for. */
export function setShownLanguage(shown: string): void {
  language = shown;
}

export function shownLanguage(): string {
  return language;
}

/** The message of a code and params that a computer sends beside a text. */
export function hostMessage(key: unknown, params?: unknown): HostMessage | undefined {
  return messageOf(key, params, 0);
}

export function parseHostMessage(value: unknown): HostMessage | undefined {
  return nestedMessage(value, 0);
}

function nestedMessage(value: unknown, depth: number): HostMessage | undefined {
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return undefined;
  const raw = value as Record<string, unknown>;
  return messageOf(raw.key, raw.params, depth);
}

function messageOf(key: unknown, params: unknown, depth: number): HostMessage | undefined {
  if (typeof key !== 'string' || key.length === 0) return undefined;
  const filled: Record<string, HostMessageParam> = {};
  if (params !== null && typeof params === 'object') {
    for (const [name, value] of Object.entries(params as Record<string, unknown>)) {
      const param = typeof value === 'string' || typeof value === 'number' ? value : nestedMessage(value, depth + 1);
      if (param !== undefined) filled[name] = param;
    }
  }
  return { key, params: filled };
}

/**
 * The message in the language given. Undefined for one this version does not know, or that lacks
 * something to fill it in with: the computer's own words are shown then.
 */
export function hostMessageText(
  message: HostMessage | undefined, shown: string, limits?: PlanNoticeFormat,
): string | undefined {
  if (message === undefined || (!limits && (message.key === 'planLimitNotice.resetTime' ||
    (message.key.startsWith('routines.paused') && 'limit' in message.params)))) return undefined;
  const words = wordsOf(message, isChinese(shown));
  if (words === undefined) return undefined;
  let complete = true;
  const text = words.replace(/\{\{(\w+)\}\}/g, (_slot: string, name: string): string => {
    const value = valueOf(message, name, shown, limits);
    if (value === undefined) complete = false;
    return value ?? '';
  });
  return complete ? text : undefined;
}

/** A text the computer sends, in the language given where this version knows the message beside it. */
export function wordedText(message: HostMessage | undefined, raw: string, shown: string): string {
  return hostMessageText(message, shown) ?? raw;
}

function isChinese(shown: string): boolean {
  return shown.toLowerCase().startsWith('zh');
}

/** A counted message has a form for one in English, and only the other form in Chinese. */
function wordsOf(message: HostMessage, chinese: boolean): string | undefined {
  const find = (key: string): string | undefined => {
    const words = HOST_MESSAGES.get(key);
    return chinese ? words?.zh : words?.en;
  };
  return find(message.key) ??
    (message.params.count === 1 ? find(`${message.key}_one`) : undefined) ??
    find(`${message.key}_other`);
}

/** A pause names a plan window by id and a reset carries epoch milliseconds. Never show the raw values. */
export interface PlanNoticeFormat {
  window: (id: string, label: string, language: string) => string | undefined;
  time: (at: number, language: string) => string;
}

function valueOf(message: HostMessage, name: string, shown: string, limits?: PlanNoticeFormat): string | undefined {
  const value = message.params[name];
  if (typeof value === 'object') return hostMessageText(value, shown, limits);
  const paused = message.key.startsWith('routines.paused');
  if (paused && name === 'limit') {
    const label = message.params.label;
    return typeof value === 'string' ? limits?.window(value, typeof label === 'string' ? label : '', shown) : undefined;
  }
  if ((paused || message.key === 'planLimitNotice.resetTime') && name === 'time') {
    return typeof value === 'number' && Number.isFinite(new Date(value).getTime()) ? limits?.time(value, shown) : undefined;
  }
  // The status of a busy session is an id too, and so is the mode an option switches to.
  if (message.key === 'session.busy' && name === 'status') {
    return hostMessageText({ key: `session.status.${value}`, params: {} }, shown);
  }
  if (message.key === 'permission.setMode' && name === 'mode') {
    return hostMessageText({ key: `claude.mode.${value}.name`, params: {} }, shown);
  }
  if (typeof value === 'string') {
    if (isMcpServerMessageKey(message.key)) {
      if (name === 'server' && value === 'kettu') {
        return yuyuShownName(isChinese(shown));
      }
      if (name === 'tool' && message.params.server === 'kettu') {
        return builtinYuyuToolName(value);
      }
    }
    if (message.key === 'attention.wantsToUse' && name === 'tool') {
      return displayYuyuToolTitle(value, isChinese(shown));
    }
    return value;
  }
  if (typeof value !== 'number') return value;
  // Only a count is grouped, "1,234 files"; an exit code or a status is not.
  return name === 'count' ? value.toLocaleString(isChinese(shown) ? 'zh-CN' : 'en-US') : `${value}`;
}

const MCP_SERVER_MESSAGE_KEYS: string[] = [
  'codex.approval.mcpToolTitle',
  'codex.approval.mcp',
  'codex.approval.elicitationTitle',
  'permission.allowBotMcpDescription',
  'elicitation.formTitle',
  'elicitation.urlTitle',
];

function isMcpServerMessageKey(key: string): boolean {
  return MCP_SERVER_MESSAGE_KEYS.includes(key) || key.startsWith('notice.mcp.');
}

const RULE_KETTU_TOOL_RE: RegExp = /^mcp__kettu__([a-z0-9_]+)$/;

function displayRuleItem(item: string, shown: string): string {
  if (item.length < 3 || !item.startsWith('`') || !item.endsWith('`')) return item;
  const inner = item.substring(1, item.length - 1);
  const paren = inner.indexOf('(');
  const hasArgs = paren > 0 && inner.endsWith(')');
  const head = hasArgs ? inner.substring(0, paren) : inner;
  const rest = hasArgs ? inner.substring(paren) : '';
  const match = RULE_KETTU_TOOL_RE.exec(head);
  if (match === null) return item;
  return `\`${builtinYuyuToolTitle(match[1], isChinese(shown))}${rest}\``;
}

/** The messages of a notice from a computer that sends them. */
export function parseNoticeMessages(raw: Record<string, unknown>): NoticeMessages | undefined {
  const messages: NoticeMessages = {
    title: parseHostMessage(raw.titleTemplate),
    description: parseHostMessage(raw.descriptionTemplate),
  };
  if (messages.title === undefined && messages.description === undefined) return undefined;
  if (raw.routeTemplate !== undefined && raw.routeTemplate !== null) {
    messages.route = parseHostMessage(raw.routeTemplate) ?? { key: '', params: {} };
  }
  if (typeof raw.link === 'string') messages.link = raw.link;
  if (typeof raw.detail === 'string') messages.detail = raw.detail;
  return messages;
}

/**
 * What happened and what to do, with a provider's page and its own words below. Undefined unless
 * all of it can be worded here.
 */
export function noticeMessageText(messages: NoticeMessages | undefined, shown: string): string | undefined {
  const steps = hostMessageText(messages?.description, shown);
  const route = messages?.route === undefined ? '' : hostMessageText(messages.route, shown);
  if (steps === undefined || route === undefined) return undefined;
  return [steps + route, messages?.link ?? '', messages?.detail ?? '']
    .filter((part: string): boolean => part.length > 0).join('\n');
}

/** What an option remembers; undefined where the computer does not say, or not in a way this version reads. */
export function parsePermissionRuleMeta(value: unknown): PermissionRuleMeta | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const label = parseHostMessage(raw.label);
  if (label === undefined) return undefined;
  if (!Array.isArray(raw.changes)) return { label };
  const changes: PermissionRuleChange[] = [];
  for (const item of raw.changes as unknown[]) {
    const change = item as Record<string, unknown> | null;
    const what = parseHostMessage(change?.label);
    if (what === undefined) return undefined;
    const items = change?.items;
    changes.push({
      label: what,
      place: parseHostMessage(change?.place),
      items: Array.isArray(items) ? items.filter((part: unknown): boolean => typeof part === 'string') : undefined,
    });
  }
  return { label, changes };
}

/**
 * The name of an option that is remembered, with what it covers: "Always allow `pnpm test` in this
 * project". Undefined for something this version does not know.
 */
export function permissionRuleText(meta: PermissionRuleMeta | undefined, shown: string): string | undefined {
  if (meta?.changes === undefined) return hostMessageText(meta?.label, shown);
  const comma = hostMessageText({ key: 'permission.listSeparator', params: {} }, shown);
  const semicolon = hostMessageText({ key: 'permission.changeSeparator', params: {} }, shown);
  if (comma === undefined || semicolon === undefined) return undefined;
  const changes: string[] = [];
  for (const change of meta.changes) {
    const params: Record<string, HostMessageParam> = { ...change.label.params };
    if (change.items !== undefined) {
      const items = change.label.key === 'permission.addRules'
        ? change.items.map((item: string): string => displayRuleItem(item, shown))
        : change.items;
      params.rules = items.join(comma);
      params.directories = params.rules;
    }
    const place = hostMessageText(change.place, shown);
    if (place !== undefined) params.place = place;
    const text = hostMessageText({ key: change.label.key, params }, shown);
    if (text === undefined) return undefined;
    changes.push(text);
  }
  return hostMessageText(
    { key: meta.label.key, params: { ...meta.label.params, changes: changes.join(semicolon) } }, shown);
}
