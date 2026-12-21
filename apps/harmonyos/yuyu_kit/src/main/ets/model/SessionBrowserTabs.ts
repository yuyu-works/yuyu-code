// Session browser tabs reported by desktop windows (`browser.tabs` RPC and event),
// ported 1:1 from Kettu for iOS SessionBrowserTabs.swift.

export type BrowserTabOpener = 'agent' | 'user' | 'other';
export type BrowserTabControl = 'idle' | 'agent' | 'asks' | 'you' | 'other';

export interface BrowserTabAskPrompt {
  entryId?: string;
  title: string;
  reason?: string;
}

export interface BrowserTabViewport {
  name?: string;
  width: number;
  height: number;
  mobile?: boolean;
}

export interface SessionBrowserTab {
  id: string;
  url?: string;
  title?: string;
  active: boolean;
  by: BrowserTabOpener;
  allowed: boolean;
  released?: boolean;
  control?: BrowserTabControl;
  asks?: BrowserTabAskPrompt;
  viewport?: BrowserTabViewport;
  canGoBack?: boolean;
  canGoForward?: boolean;
  loading?: boolean;
}

export type BrowserPageSizePreset = 'desktop' | 'tablet' | 'phone';

export interface BrowserPageSizeSpec {
  preset: BrowserPageSizePreset;
  width: number;
  height: number;
  dimensionsText: string;
}

export const BROWSER_PAGE_SIZES: BrowserPageSizeSpec[] = [
  { preset: 'desktop', width: 1280, height: 800, dimensionsText: '1280 × 800' },
  { preset: 'tablet', width: 768, height: 1024, dimensionsText: '768 × 1024' },
  { preset: 'phone', width: 390, height: 844, dimensionsText: '390 × 844' },
];

export function browserPageSizeSpec(preset: BrowserPageSizePreset): BrowserPageSizeSpec {
  if (preset === 'tablet') return BROWSER_PAGE_SIZES[1];
  if (preset === 'phone') return BROWSER_PAGE_SIZES[2];
  return BROWSER_PAGE_SIZES[0];
}

export interface BrowserViewportFit {
  width: number;
  height: number;
  scale: number;
  percent: number;
}

/** Computes uniform down-scaling (never upscaling) of a fixed browser viewport inside a stage container. */
export function computeBrowserViewportFit(
  viewportWidth: number,
  viewportHeight: number,
  containerWidth: number,
  containerHeight: number,
): BrowserViewportFit {
  if (viewportWidth <= 0 || viewportHeight <= 0 || containerWidth <= 0 || containerHeight <= 0) {
    return {
      width: Math.max(1, containerWidth),
      height: Math.max(1, containerHeight),
      scale: 1,
      percent: 100,
    };
  }
  const scale = Math.min(1, Math.min(containerWidth / viewportWidth, containerHeight / viewportHeight));
  return {
    width: Math.max(1, Math.round(viewportWidth * scale)),
    height: Math.max(1, Math.round(viewportHeight * scale)),
    scale,
    percent: Math.max(1, Math.round(scale * 100)),
  };
}

export function browserTabDisplayName(tab: SessionBrowserTab): string {
  if (tab.title !== undefined && tab.title.length > 0) return tab.title;
  if (tab.url !== undefined && tab.url.length > 0) return tab.url;
  return tab.id;
}

/** Extracts the compact alphanumeric surface token segment after the last `:`, up to 8 chars. */
export function browserTabShortId(id: string): string {
  const colon = id.lastIndexOf(':');
  const tail = colon >= 0 ? id.substring(colon + 1) : id;
  let out = '';
  for (let i = 0; i < tail.length && out.length < 8; i++) {
    const code = tail.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    if (isDigit || isUpper || isLower) {
      out += tail.charAt(i);
    }
  }
  return out;
}

export function browserTabMention(tab: SessionBrowserTab): string {
  return `page:${browserTabShortId(tab.id)}`;
}

export function browserTabMentionToken(tab: SessionBrowserTab): string {
  return `@${browserTabMention(tab)}`;
}

/** Formats an HTTP/HTTPS URL without its scheme and without a bare trailing `/`. */
export function formatBrowserTabAddress(raw: string | undefined): string | null {
  if (raw === undefined || raw.length === 0) return null;
  const match = /^(https?):\/\/([^/?#]+)(.*)$/i.exec(raw.trim());
  if (match === null) return null;
  const scheme = match[1].toLowerCase();
  let authority = match[2];
  const rest = match[3];
  const atIndex = authority.lastIndexOf('@');
  if (atIndex >= 0) {
    authority = authority.substring(atIndex + 1);
  }
  if (authority.length === 0) return null;
  // Strip default ports (:80 for http, :443 for https)
  if (!authority.startsWith('[')) {
    const colon = authority.lastIndexOf(':');
    if (colon > 0) {
      const port = authority.substring(colon + 1);
      if ((scheme === 'http' && port === '80') || (scheme === 'https' && port === '443')) {
        authority = authority.substring(0, colon);
      }
    }
  }
  if (rest.length === 0 || rest === '/') {
    return authority;
  }
  return authority + rest;
}

export function browserTabSubtitle(tab: SessionBrowserTab): string | null {
  const address = formatBrowserTabAddress(tab.url) ?? (tab.url && tab.url.length > 0 ? tab.url : null);
  if (address === null || address === browserTabDisplayName(tab)) return null;
  return address;
}

export function browserTabMatches(tab: SessionBrowserTab, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  const haystack = `${browserTabDisplayName(tab)}\n${tab.url ?? ''}\n${browserTabMention(tab)}\npage browser tab`.toLowerCase();
  return haystack.includes(needle);
}

function parseBrowserTabControl(raw: unknown): BrowserTabControl | undefined {
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  if (raw === 'idle' || raw === 'agent' || raw === 'asks' || raw === 'you') return raw;
  return 'other';
}

function parseBrowserTabAskPrompt(raw: unknown): BrowserTabAskPrompt | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const title = typeof rec['title'] === 'string' ? rec['title'] : '';
  if (title.length === 0) return undefined;
  const entryId = typeof rec['entryId'] === 'string' && rec['entryId'].length > 0 ? rec['entryId'] : undefined;
  const reason = typeof rec['reason'] === 'string' && rec['reason'].length > 0 ? rec['reason'] : undefined;
  return { entryId, title, reason };
}

function parseBrowserTabViewport(raw: unknown): BrowserTabViewport | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const width = typeof rec['width'] === 'number' && Number.isFinite(rec['width']) ? Math.round(rec['width']) : 0;
  const height = typeof rec['height'] === 'number' && Number.isFinite(rec['height']) ? Math.round(rec['height']) : 0;
  if (width <= 0 || height <= 0) return undefined;
  const name = typeof rec['name'] === 'string' && rec['name'].length > 0 ? rec['name'] : undefined;
  const mobile = typeof rec['mobile'] === 'boolean' ? rec['mobile'] : undefined;
  return { name, width, height, mobile };
}

/** Parses raw JSON array items from `browser.tabs` RPC or live event into typed tabs. */
export function parseSessionBrowserTabs(rawList: unknown): SessionBrowserTab[] {
  if (!Array.isArray(rawList)) return [];
  const tabs: SessionBrowserTab[] = [];
  for (const item of rawList) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec['id'] === 'string' ? rec['id'] : '';
    if (id.length === 0) continue;
    const rawUrl = typeof rec['url'] === 'string' && rec['url'].length > 0 ? rec['url'] : undefined;
    const rawTitle = typeof rec['title'] === 'string' && rec['title'].length > 0 ? rec['title'] : undefined;
    const active = rec['active'] === true;
    const rawBy = rec['by'];
    const by: BrowserTabOpener = rawBy === 'agent' ? 'agent' : rawBy === 'user' ? 'user' : 'other';
    const allowed = rec['allowed'] !== false;
    const tab: SessionBrowserTab = { id, url: rawUrl, title: rawTitle, active, by, allowed };
    if (rec['released'] === true) tab.released = true;
    const control = parseBrowserTabControl(rec['control']);
    if (control !== undefined) tab.control = control;
    const asks = parseBrowserTabAskPrompt(rec['asks']);
    if (asks !== undefined) tab.asks = asks;
    const viewport = parseBrowserTabViewport(rec['viewport']);
    if (viewport !== undefined) tab.viewport = viewport;
    if (typeof rec['canGoBack'] === 'boolean') tab.canGoBack = rec['canGoBack'];
    if (typeof rec['canGoForward'] === 'boolean') tab.canGoForward = rec['canGoForward'];
    if (typeof rec['loading'] === 'boolean') tab.loading = rec['loading'];
    tabs.push(tab);
  }
  return tabs;
}
