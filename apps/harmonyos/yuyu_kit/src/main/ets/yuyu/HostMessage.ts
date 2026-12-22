// Words what a computer sends beside its own text: the key of a text that both know, and what fills
// it in. It is worded when it is shown, so it is in the app's language and follows a switch of it.

/** Plain data, since the device cache keeps it as JSON. */
export interface HostMessage {
  key: string;
  params: Record<string, string | number>;
}

/** What a notice says. A provider's failure adds another way to reach it, a page and its own words. */
export interface NoticeMessages {
  title?: HostMessage;
  description?: HostMessage;
  route?: HostMessage;
  link?: string;
  detail?: string;
}

/** What an option that is remembered covers: rules or folders, and where they count. */
export interface PermissionRuleMeta {
  label: HostMessage;
  changes?: PermissionRuleChange[];
}

export interface PermissionRuleChange {
  label: HostMessage;
  place: HostMessage;
  items: string[];
}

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
  if (typeof key !== 'string' || key.length === 0) return undefined;
  const filled: Record<string, string | number> = {};
  if (params !== null && typeof params === 'object') {
    for (const [name, value] of Object.entries(params as Record<string, unknown>)) {
      if (typeof value === 'string' || typeof value === 'number') filled[name] = value;
    }
  }
  return { key, params: filled };
}

export function parseHostMessage(value: unknown): HostMessage | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  return hostMessage(raw.key, raw.params);
}

/**
 * The message in the language given. Undefined for one this version does not know, or that lacks
 * something to fill it in with: the computer's own words are shown then.
 */
export function hostMessageText(_message: HostMessage | undefined, _shown: string): string | undefined {
  return undefined;
}

/** A text the computer sends, in the language given where this version knows the message beside it. */
export function wordedText(message: HostMessage | undefined, raw: string, shown: string): string {
  return hostMessageText(message, shown) ?? raw;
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
    const place = parseHostMessage(change?.place);
    const items = change?.items;
    if (what === undefined || place === undefined || !Array.isArray(items)) return undefined;
    changes.push({ label: what, place, items: items.filter((part: unknown): boolean => typeof part === 'string') });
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
    const place = hostMessageText(change.place, shown);
    if (place === undefined) return undefined;
    const items = change.items.join(comma);
    const text = hostMessageText(
      { key: change.label.key, params: { ...change.label.params, rules: items, directories: items, place } }, shown);
    if (text === undefined) return undefined;
    changes.push(text);
  }
  return hostMessageText(
    { key: meta.label.key, params: { ...meta.label.params, changes: changes.join(semicolon) } }, shown);
}
