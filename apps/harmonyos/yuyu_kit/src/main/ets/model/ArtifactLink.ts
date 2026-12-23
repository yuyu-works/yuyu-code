// Links to an artifact and to a place in it (`kettu://artifact/<id>[/<place>]`), aligned with
// desktop `src/shared/artifact-links.ts`, iOS `ArtifactLink.swift`, and Android `YuyuLink.kt`.

import {
  isValidArtifactRelativePath,
  parseSheetRange,
  sheetColumnName,
} from './ArtifactModels';
import type {
  ArtifactPathEntry,
  CanvasDocumentModel,
  CanvasPageFrame,
  CanvasSheet,
  SlideElement,
  SlideItem,
  SlidesDeck,
  WorkbookModel,
} from './ArtifactModels';
import type { ArtifactSummary } from './DomainModels';
import type { MarkdownBlock, MarkdownSpan } from './Markdown';
import type { HostSignal } from '../protocol/HostLink';
import { reconnectsAfter } from '../protocol/RelayDial';
import { YUYU_URL_SCHEME } from '../yuyu/YuyuBrand';

/** Protocol prefix kept unchanged across desktop, iOS, Android, and HarmonyOS. */
export const ARTIFACT_LINK_PREFIX: string = 'kettu://artifact/';

/** What links in replies start with. Those that people copy have the app's own scheme. */
const ARTIFACT_LINK_PREFIXES: string[] = [ARTIFACT_LINK_PREFIX, `${YUYU_URL_SCHEME}://artifact/`];
/** An artifact's address in a text. Marks that only end the sentence around it are no part of it. */
const ADDRESS_RE: RegExp =
  new RegExp(`(?:${ARTIFACT_LINK_PREFIXES.join('|')})[A-Za-z0-9\\-._~!*'():%/]*[A-Za-z0-9_-]`, 'gi');

export interface ArtifactNumberedRef {
  number: number;
  slug?: string;
}

export type ArtifactPlaceKind = 'page' | 'frame' | 'file' | 'section' | 'slide' | 'range';

export interface ArtifactPlace {
  kind: ArtifactPlaceKind;
  /** Canvas page (sheet) id or frame id when kind is `'page'` or `'frame'`. */
  id?: string;
  /** HTML file path when kind is `'file'`. */
  path?: string;
  /** Heading slug when kind is `'section'`. */
  slug?: string;
  /** Optional 1-based block reference within a document section. */
  paragraph?: ArtifactNumberedRef;
  /** 1-based slide reference when kind is `'slide'`. */
  slide?: ArtifactNumberedRef;
  /** Workbook sheet name when kind is `'range'`. */
  sheet?: string;
  /** A1 cell range (e.g. `B2:D10`) when kind is `'range'`. */
  range?: string;
}

export interface ParsedArtifactLink {
  artifactId: string;
  place: ArtifactPlace | null;
}

export interface CanvasInitialTarget {
  sheetId: string;
  frameIndex: number;
  focus: boolean;
  fitWholeSheet: boolean;
}

export interface SheetInitialTarget {
  sheetIndex: number;
  row: number;
  col: number;
  address: string;
  cellKey: string;
}

export type ArtifactLinkHostProbeStatus = 'found' | 'missing' | 'error';

export interface ArtifactLinkHostProbeResult {
  status: ArtifactLinkHostProbeStatus;
  artifact?: ArtifactSummary;
  inTrash?: boolean;
}

/**
 * How a computer stands for a link that needs it. It is `offline` only when a relay said that it is away or when it
 * turned this device away. One that the last try did not reach may well be on: it is `unreached`.
 */
export type ArtifactLinkHostStatus = 'connected' | 'connecting' | 'unreached' | 'offline';

/** What is known of the connection to a computer. */
export interface ArtifactLinkHostState {
  signal: HostSignal;
  /** Why it is not connected, in the word of the computer or of a relay. */
  reason?: string;
  /** The ms until it is dialed, see `HostLink.timeToDial`. */
  timeToDial: number | null;
  /** Whether it is away for an update and due back. */
  isRestarting: boolean;
}

export interface ArtifactLinkHostHandle {
  id: string;
  name: string;
  status: ArtifactLinkHostStatus;
  findArtifact: (artifactId: string) => Promise<ArtifactLinkHostProbeResult>;
}

/** The time a link waits by, which tests replace. */
export interface ArtifactLinkClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface ArtifactLinkSearch {
  /** The paired computers as they stand now, in the order they are shown, or null while they are still being read. */
  hosts: () => ArtifactLinkHostHandle[] | null;
  /** The only computer to ask, for a link tapped on one of its pages. */
  onlyHostId?: string;
  /** The computer to ask first, for a link from elsewhere. */
  firstHostId?: string;
  /** Called once, when it starts to take time. */
  onWait?: () => void;
  isCancelled?: () => boolean;
  clock?: ArtifactLinkClock;
}

export type ArtifactLinkNoticeCode =
  | 'invalid'
  | 'no_host'
  | 'no_computers'
  | 'host_unanswered'
  | 'some_unanswered'
  | 'host_offline'
  | 'all_offline'
  | 'not_found_some_offline'
  | 'not_found_on_host'
  | 'not_found';

export interface ArtifactLinkResolution {
  kind: 'open' | 'notice' | 'cancelled';
  artifact?: ArtifactSummary;
  inTrash?: boolean;
  place?: ArtifactPlace | null;
  placePath?: string;
  hostId?: string;
  hostName?: string;
  switchedHost?: boolean;
  noticeCode?: ArtifactLinkNoticeCode;
}

const ARTIFACT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FRAME_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SLUG_RE = /^[\p{L}\p{N}_-]+$/u;
const NUMBERED_RE = /^([1-9][0-9]{0,5})(?:-(.+))?$/;
const RANGE_CHARS_RE = /^[A-Z0-9:]+$/;
const HTML_EXT_RE = /\.html?$/i;
const MAX_SLUG_CHARS = 120;
const MAX_PARAGRAPH_NUMBER = 100000;
const MAX_SLIDE_NUMBER = 10000;
const MAX_SHEET_NAME_CHARS = 120;

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function strictDecodePercent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function codePointCount(text: string): number {
  return Array.from(text).length;
}

function isValidArtifactSlug(value: string): boolean {
  if (value.length === 0 || codePointCount(value) > MAX_SLUG_CHARS) return false;
  return SLUG_RE.test(value);
}

function isValidSheetName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_SHEET_NAME_CHARS) return false;
  if (name.trim().length === 0) return false;
  if (name.startsWith("'") || name.endsWith("'")) return false;
  if (hasControlChars(name)) return false;
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '[' || ch === ']' || ch === ':' || ch === '*' || ch === '?' || ch === '/' || ch === '\\') {
      return false;
    }
  }
  return true;
}

function readNumberedRef(value: string, maxNumber: number): ArtifactNumberedRef | null {
  const match = NUMBERED_RE.exec(value);
  if (match === null) return null;
  const num = Number(match[1]);
  if (!Number.isSafeInteger(num) || num < 1 || num > maxNumber) return null;
  const rawSlug = match[2];
  if (rawSlug !== undefined) {
    if (!isValidArtifactSlug(rawSlug)) return null;
    return { number: num, slug: rawSlug };
  }
  return { number: num };
}

function parsePlaceParts(parts: string[]): ArtifactPlace | null {
  if (parts.length < 2) return null;
  const kind = parts[0];

  if (kind === 'file') {
    const decoded: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      const seg = strictDecodePercent(parts[i]);
      if (seg === null || seg.length === 0) return null;
      decoded.push(seg);
    }
    const filePath = decoded.join('/');
    if (!isValidArtifactRelativePath(filePath) || !HTML_EXT_RE.test(filePath)) return null;
    return { kind: 'file', path: filePath };
  }

  if (kind === 'range') {
    if (parts.length !== 3) return null;
    const sheet = strictDecodePercent(parts[1]);
    const range = parts[2];
    if (sheet === null || !isValidSheetName(sheet)) return null;
    if (!RANGE_CHARS_RE.test(range) || parseSheetRange(range) === null) return null;
    return { kind: 'range', sheet, range };
  }

  if (kind === 'section') {
    if (parts.length !== 2 && parts.length !== 3) return null;
    const slug = strictDecodePercent(parts[1]);
    if (slug === null || !isValidArtifactSlug(slug)) return null;
    if (parts.length === 2) return { kind: 'section', slug };
    const paragraphRaw = strictDecodePercent(parts[2]);
    if (paragraphRaw === null) return null;
    const ref = readNumberedRef(paragraphRaw, MAX_PARAGRAPH_NUMBER);
    if (ref === null) return null;
    return { kind: 'section', slug, paragraph: ref };
  }

  if (parts.length !== 2) return null;
  const value = strictDecodePercent(parts[1]);
  if (value === null) return null;

  if (kind === 'page') {
    return FRAME_ID_RE.test(value) ? { kind: 'page', id: value } : null;
  }
  if (kind === 'frame') {
    return FRAME_ID_RE.test(value) ? { kind: 'frame', id: value } : null;
  }
  if (kind === 'slide') {
    const ref = readNumberedRef(value, MAX_SLIDE_NUMBER);
    return ref !== null ? { kind: 'slide', slide: ref } : null;
  }
  return null;
}

/** The length of the prefix of an artifact's address that begins at `start`, or 0 when none does. */
export function artifactLinkPrefixLength(text: string, start: number = 0): number {
  const prefix = ARTIFACT_LINK_PREFIXES.find((candidate: string): boolean =>
    text.slice(start, start + candidate.length).toLowerCase() === candidate);
  return prefix?.length ?? 0;
}

/** Parses `kettu://artifact/<id>[/<place>]`, or the same under the app's own scheme, returning null for any non-artifact or unsafe URI. */
export function parseArtifactLink(raw: string): ParsedArtifactLink | null {
  const trimmed = raw.trim();
  const prefixLength = artifactLinkPrefixLength(trimmed);
  if (prefixLength === 0 || hasControlChars(trimmed)) return null;
  if (trimmed.includes('?') || trimmed.includes('#')) return null;

  const rest = trimmed.slice(prefixLength);
  const parts = rest.split('/');
  const artifactId = parts[0] ?? '';
  if (!ARTIFACT_ID_RE.test(artifactId)) return null;
  if (parts.length === 1) {
    return { artifactId, place: null };
  }
  const place = parsePlaceParts(parts.slice(1));
  if (place === null) return null;
  return { artifactId, place };
}

/** The artifact that a link without a name leads to, whose title it shows instead of its address, or ''. */
export function unnamedArtifactId(span: MarkdownSpan): string {
  if (span.linkKind !== 'artifact' || parseArtifactLink(span.text) === null) return '';
  return parseArtifactLink(span.url ?? '')?.artifactId ?? '';
}

/** Whether a link in `blocks` has no name, so that it needs its artifact's title. */
export function hasUnnamedArtifact(blocks: MarkdownBlock[]): boolean {
  const unnamed = (span: MarkdownSpan): boolean => unnamedArtifactId(span).length > 0;
  return blocks.some((block: MarkdownBlock): boolean => block.spans.some(unnamed) ||
    (block.rows ?? []).some((row: MarkdownSpan[][]): boolean =>
      row.some((cell: MarkdownSpan[]): boolean => cell.some(unnamed))));
}

/** Returns true when text contains at least one valid link to an artifact. */
export function containsArtifactLink(text: string): boolean {
  return (text.match(ADDRESS_RE) ?? []).some((address: string): boolean => parseArtifactLink(address) !== null);
}

/** The artifact's address written out at `start`, or null when none is or it is malformed. */
export function artifactAddressAt(text: string, start: number): string | null {
  if (artifactLinkPrefixLength(text, start) === 0) return null;
  ADDRESS_RE.lastIndex = start;
  const found = ADDRESS_RE.exec(text);
  return found !== null && found.index === start && parseArtifactLink(found[0]) !== null ? found[0] : null;
}

/** Encodes a parsed place into a canonical relative path string for ArkUI `@Prop` / route state. */
export function formatArtifactPlace(place: ArtifactPlace | null | undefined): string {
  if (place === null || place === undefined) return '';
  if (place.kind === 'page' && place.id !== undefined) {
    return `page/${place.id}`;
  }
  if (place.kind === 'frame' && place.id !== undefined) {
    return `frame/${place.id}`;
  }
  if (place.kind === 'file' && place.path !== undefined) {
    const encoded = place.path.split('/').map((seg: string): string => encodeURIComponent(seg)).join('/');
    return `file/${encoded}`;
  }
  if (place.kind === 'section' && place.slug !== undefined) {
    const base = `section/${encodeURIComponent(place.slug)}`;
    if (place.paragraph !== undefined) {
      const tail = place.paragraph.slug !== undefined && place.paragraph.slug.length > 0
        ? `${place.paragraph.number}-${encodeURIComponent(place.paragraph.slug)}`
        : String(place.paragraph.number);
      return `${base}/${tail}`;
    }
    return base;
  }
  if (place.kind === 'slide' && place.slide !== undefined) {
    const tail = place.slide.slug !== undefined && place.slide.slug.length > 0
      ? `${place.slide.number}-${encodeURIComponent(place.slide.slug)}`
      : String(place.slide.number);
    return `slide/${tail}`;
  }
  if (place.kind === 'range' && place.sheet !== undefined && place.range !== undefined) {
    return `range/${encodeURIComponent(place.sheet)}/${place.range}`;
  }
  return '';
}

/** Parses a canonical relative place path produced by `formatArtifactPlace`. */
export function parseArtifactPlace(serialized: string | undefined | null): ArtifactPlace | null {
  if (serialized === undefined || serialized === null) return null;
  const trimmed = serialized.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (trimmed.length === 0) return null;
  return parsePlaceParts(trimmed.split('/'));
}

/**
 * Heading/title slug matching desktop `headingSlug`, iOS `ArtifactLink.slug`, and Android `YuyuLink.headingSlug`.
 */
export function artifactHeadingSlug(heading: string, limit: number = MAX_SLUG_CHARS): string {
  const cleaned = heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/[\s-]+/g, '-');
  const sliced = Array.from(cleaned).slice(0, limit).join('').replace(/-+$/, '');
  return sliced.length === 0 ? 'section' : sliced;
}

/**
 * Resolves a numbered reference (slide or document block) by closest matching title/lead-words slug,
 * falling back to its 1-based position when renamed.
 */
export function resolveNumberedIndex(
  ref: ArtifactNumberedRef,
  titles: Array<string | null | undefined>,
  paragraph: boolean = false,
): number | null {
  const original = ref.number - 1;
  if (ref.slug !== undefined && ref.slug.length > 0) {
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    const limit = paragraph ? 48 : MAX_SLUG_CHARS;
    for (let i = 0; i < titles.length; i++) {
      const raw = titles[i];
      if (raw === null || raw === undefined || raw.trim().length === 0) continue;
      const source = paragraph
        ? raw.trim().split(/\s+/).slice(0, 6).join(' ')
        : raw;
      if (artifactHeadingSlug(source, limit) === ref.slug) {
        const dist = Math.abs(i - original);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) return bestIdx;
  }
  return original >= 0 && original < titles.length ? original : null;
}

/** Resolves initial canvas sheet and frame index for a canvas artifact link. */
export function resolveCanvasInitialTarget(
  doc: CanvasDocumentModel | null,
  place: ArtifactPlace | null,
): CanvasInitialTarget | null {
  if (doc === null || place === null || doc.sheets.length === 0) return null;
  if (place.kind === 'page' && place.id !== undefined) {
    const matched = doc.sheets.find((sh: CanvasSheet): boolean => sh.id === place.id);
    if (matched === undefined) return null;
    return {
      sheetId: matched.id,
      frameIndex: 0,
      focus: false,
      fitWholeSheet: true,
    };
  }
  if (place.kind === 'frame' && place.id !== undefined) {
    let foundFrame: CanvasPageFrame | undefined;
    for (let i = 0; i < doc.pages.length; i++) {
      if (doc.pages[i].id === place.id) {
        foundFrame = doc.pages[i];
        break;
      }
    }
    if (foundFrame === undefined) return null;
    const hasSheet = doc.sheets.some((sh: CanvasSheet): boolean => sh.id === foundFrame!.canvasId);
    const sheetId = hasSheet ? foundFrame.canvasId : doc.sheets[0].id;
    const sheetPages = doc.pages.filter((p: CanvasPageFrame): boolean => p.canvasId === sheetId);
    const frameIndex = sheetPages.findIndex((p: CanvasPageFrame): boolean => p.id === foundFrame!.id);
    if (frameIndex < 0) return null;
    return {
      sheetId,
      frameIndex,
      focus: !foundFrame.blank,
      fitWholeSheet: false,
    };
  }
  return null;
}

function slideTitleOf(slide: SlideItem): string | null {
  if (slide.layout === 'quote') return null;
  if (slide.layout === 'blank') {
    const elements: SlideElement[] = slide.elements ?? [];
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      if (el.type === 'text' && el.role === 'title' && el.text !== undefined && el.text.trim().length > 0) {
        return el.text;
      }
    }
    return null;
  }
  const primary = slide.title ?? slide.heading;
  return primary !== undefined && primary.trim().length > 0 ? primary : null;
}

/** Resolves the 0-based initial slide index for a slides artifact link. */
export function resolveSlideInitialIndex(deck: SlidesDeck, place: ArtifactPlace | null): number {
  if (place === null || place.kind !== 'slide' || place.slide === undefined || deck.slides.length === 0) {
    return 0;
  }
  const titles: Array<string | null> = [];
  for (let i = 0; i < deck.slides.length; i++) {
    titles.push(slideTitleOf(deck.slides[i]));
  }
  return resolveNumberedIndex(place.slide, titles, false) ?? 0;
}

function spansPlainText(spans: MarkdownSpan[]): string {
  let out = '';
  for (let i = 0; i < spans.length; i++) {
    out += spans[i].text;
  }
  return out;
}

function markdownBlockPlainText(block: MarkdownBlock): string | null {
  if (block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'quote' || block.kind === 'list') {
    return spansPlainText(block.spans);
  }
  if (block.kind === 'code') {
    return block.code ?? '';
  }
  if (block.kind === 'table' && block.rows !== undefined && block.rows.length > 0) {
    const headerCells: string[] = [];
    const firstRow = block.rows[0];
    for (let c = 0; c < firstRow.length; c++) {
      headerCells.push(spansPlainText(firstRow[c]));
    }
    return headerCells.join(' ');
  }
  return null;
}

/**
 * Resolves the target block index in parsed document Markdown for a `section/<slug>[/<n>[-<slug>]]`
 * link, matching desktop, iOS, and Android repeated-heading disambiguation and moved-paragraph lookup.
 */
export function resolveDocumentTargetBlockIndex(
  blocks: MarkdownBlock[],
  place: ArtifactPlace | null,
): number | null {
  if (place === null || place.kind !== 'section' || place.slug === undefined) return null;
  const used = new Set<string>();
  const counts = new Map<string, number>();
  let headingIdx = -1;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.kind !== 'heading') continue;
    const base = artifactHeadingSlug(spansPlainText(block.spans));
    let slug = base;
    let count = counts.get(base) ?? 1;
    while (used.has(slug)) {
      slug = `${base}-${count}`;
      count++;
    }
    used.add(slug);
    counts.set(base, count);
    if (slug === place.slug) {
      headingIdx = i;
      break;
    }
  }

  if (headingIdx < 0) return null;
  if (place.paragraph === undefined) return headingIdx;

  const sectionTexts: Array<string | null> = [];
  for (let i = headingIdx + 1; i < blocks.length; i++) {
    if (blocks[i].kind === 'heading') break;
    sectionTexts.push(markdownBlockPlainText(blocks[i]));
  }
  const offset = resolveNumberedIndex(place.paragraph, sectionTexts, true);
  return offset !== null ? headingIdx + 1 + offset : headingIdx;
}

/** Resolves initial workbook sheet index and cell target for a `range/<sheet>/<range>` link. */
export function resolveSheetInitialTarget(
  workbook: WorkbookModel | null,
  place: ArtifactPlace | null,
): SheetInitialTarget | null {
  if (workbook === null || place === null || place.kind !== 'range') return null;
  if (place.sheet === undefined || place.range === undefined) return null;
  const targetName = place.sheet.toLowerCase();
  let sheetIndex = -1;
  for (let i = 0; i < workbook.sheets.length; i++) {
    if (workbook.sheets[i].name.toLowerCase() === targetName) {
      sheetIndex = i;
      break;
    }
  }
  if (sheetIndex < 0) return null;
  const parsed = parseSheetRange(place.range);
  if (parsed === null) return null;
  return {
    sheetIndex,
    row: parsed.r1,
    col: parsed.c1,
    address: `${sheetColumnName(parsed.c1)}${parsed.r1 + 1}`,
    cellKey: `${parsed.r1},${parsed.c1}`,
  };
}

/** Resolves the initial HTML file path for a web page artifact link, defaulting to `index.html`. */
export function resolvePageInitialFile(files: ArtifactPathEntry[], place: ArtifactPlace | null): string {
  if (place !== null && place.kind === 'file' && place.path !== undefined) {
    for (let i = 0; i < files.length; i++) {
      if (files[i].path === place.path) return place.path;
    }
  }
  return 'index.html';
}

/** How long a link waits for computers that connect or have yet to answer, about one try to connect. */
const LINK_WAIT_MS: number = 10000;
/** How long it waits for a computer to start to connect, as when the app has only just come back. */
const LINK_FIRST_HOST_WAIT_MS: number = 2500;
/** How long the first computer has to answer before the others are asked too, and before the wait is told. */
const LINK_ANSWER_MS: number = 1000;
const LINK_POLL_MS: number = 100;

export function artifactLinkHostStatus(host: ArtifactLinkHostState): ArtifactLinkHostStatus {
  if (host.signal === 'connected') return 'connected';
  if (host.signal === 'connecting' || host.signal === 'reconnecting' || host.timeToDial === 0 || host.isRestarting) {
    return 'connecting';
  }
  const isTurnedAway = host.reason !== undefined && !reconnectsAfter(host.reason);
  if (host.signal === 'offline' || isTurnedAway) return 'offline';
  // One that is dialed again while a link waits may still connect in time.
  return host.timeToDial !== null && host.timeToDial <= LINK_WAIT_MS ? 'connecting' : 'unreached';
}

const SYSTEM_LINK_CLOCK: ArtifactLinkClock = {
  now: (): number => Date.now(),
  sleep: (ms: number): Promise<void> => new Promise<void>((resolve: () => void): void => {
    setTimeout((): void => resolve(), ms);
  }),
};

/** One question to a computer, with its answer once there is one. */
interface ArtifactLinkAsk {
  askedAt: number;
  answer: ArtifactLinkHostProbeResult | null;
}

/**
 * Looks for the artifact of a `kettu://artifact/...` link on the paired computers.
 *
 * - A link tapped on a page of a computer stays there: only `onlyHostId` is asked. One from elsewhere asks
 *   `firstHostId` first, then the others.
 * - Connected computers are asked at once. Those still connecting are waited for and asked as they connect.
 * - A computer that did not answer is neither offline nor without the artifact, and the notice says so.
 */
export async function resolveArtifactLinkOnHosts(
  rawUrl: string,
  search: ArtifactLinkSearch,
): Promise<ArtifactLinkResolution> {
  const link = parseArtifactLink(rawUrl);
  if (link === null) return { kind: 'notice', noticeCode: 'invalid' };

  const clock = search.clock ?? SYSTEM_LINK_CLOCK;
  const startedAt = clock.now();
  const firstHostId = search.onlyHostId ?? search.firstHostId;
  const asks = new Map<string, ArtifactLinkAsk>();
  let onAnswer: () => void = (): void => {};
  let hasToldWait = false;

  while (true) {
    if (search.isCancelled?.() === true) return { kind: 'cancelled' };
    const now = clock.now();
    const hosts = linkHosts(search);
    const connected = (hosts ?? []).filter((host: ArtifactLinkHostHandle): boolean => host.status === 'connected');
    for (const id of Array.from(asks.keys())) {
      // One that dropped before it answered is asked again once it is back.
      const isConnected = connected.some((host: ArtifactLinkHostHandle): boolean => host.id === id);
      if (!isConnected && asks.get(id)?.answer?.status !== 'missing') asks.delete(id);
    }

    for (const host of connected) {
      const answer = asks.get(host.id)?.answer;
      if (answer?.status !== 'found' || answer.artifact === undefined) continue;
      return {
        kind: 'open',
        artifact: answer.artifact,
        inTrash: answer.inTrash === true,
        place: link.place,
        placePath: formatArtifactPlace(link.place),
        hostId: host.id,
        hostName: host.name,
        switchedHost: firstHostId !== undefined && host.id !== firstHostId,
      };
    }

    for (const host of hostsToAsk(connected, asks, firstHostId, now)) {
      const ask: ArtifactLinkAsk = { askedAt: now, answer: null };
      asks.set(host.id, ask);
      void askForArtifact(host, link.artifactId).then((answer: ArtifactLinkHostProbeResult): void => {
        ask.answer = answer;
        onAnswer();
      });
    }

    const isAsking = connected.some((host: ArtifactLinkHostHandle): boolean => asks.get(host.id)?.answer === null);
    let worthMs = 0;
    if (hosts === null || isAsking || hosts.some((host: ArtifactLinkHostHandle): boolean => host.status === 'connecting')) {
      worthMs = LINK_WAIT_MS;
    } else if (hosts.length > 0 && connected.length === 0 && search.onlyHostId === undefined) {
      worthMs = LINK_FIRST_HOST_WAIT_MS;
    }
    const waitedMs = now - startedAt;
    if (waitedMs >= worthMs) return missingArtifactNotice(hosts, asks, search);

    if (!hasToldWait && (!isAsking || waitedMs >= LINK_ANSWER_MS)) {
      hasToldWait = true;
      search.onWait?.();
    }
    await Promise.race([
      clock.sleep(Math.min(LINK_POLL_MS, worthMs - waitedMs)),
      new Promise<void>((resolve: () => void): void => { onAnswer = resolve; }),
    ]);
  }
}

/** The computers that `search` may ask, or null while they are still being read. */
function linkHosts(search: ArtifactLinkSearch): ArtifactLinkHostHandle[] | null {
  const hosts = search.hosts();
  if (hosts === null || search.onlyHostId === undefined) return hosts;
  return hosts.filter((host: ArtifactLinkHostHandle): boolean => host.id === search.onlyHostId);
}

/** The connected computers to ask now. The others wait a moment for the answer of the first. */
function hostsToAsk(
  connected: ArtifactLinkHostHandle[],
  asks: Map<string, ArtifactLinkAsk>,
  firstHostId: string | undefined,
  now: number,
): ArtifactLinkHostHandle[] {
  const first = connected.find((host: ArtifactLinkHostHandle): boolean => host.id === firstHostId);
  if (first !== undefined) {
    const ask = asks.get(first.id);
    if (ask === undefined) return [first];
    if (ask.answer === null && now - ask.askedAt < LINK_ANSWER_MS) return [];
  }
  return connected.filter((host: ArtifactLinkHostHandle): boolean => !asks.has(host.id));
}

async function askForArtifact(
  host: ArtifactLinkHostHandle,
  artifactId: string,
): Promise<ArtifactLinkHostProbeResult> {
  try {
    return await host.findArtifact(artifactId);
  } catch {
    return { status: 'error' };
  }
}

/** Says why no computer opened the artifact, by what is known of each. */
function missingArtifactNotice(
  hosts: ArtifactLinkHostHandle[] | null,
  asks: Map<string, ArtifactLinkAsk>,
  search: ArtifactLinkSearch,
): ArtifactLinkResolution {
  if (hosts === null) return { kind: 'notice', noticeCode: 'some_unanswered' };
  if (hosts.length === 0) {
    return { kind: 'notice', noticeCode: search.onlyHostId !== undefined ? 'no_host' : 'no_computers' };
  }
  const silent = hosts.filter((host: ArtifactLinkHostHandle): boolean => asks.get(host.id)?.answer?.status !== 'missing');
  const offline = silent.filter((host: ArtifactLinkHostHandle): boolean => host.status === 'offline');
  const unanswered = silent.filter((host: ArtifactLinkHostHandle): boolean => host.status !== 'offline');
  if (unanswered.length === 1) {
    return { kind: 'notice', noticeCode: 'host_unanswered', hostName: unanswered[0].name };
  }
  if (unanswered.length > 1) return { kind: 'notice', noticeCode: 'some_unanswered' };

  const firstHostId = search.onlyHostId ?? search.firstHostId;
  const first = offline.find((host: ArtifactLinkHostHandle): boolean => host.id === firstHostId);
  if (first !== undefined) return { kind: 'notice', noticeCode: 'host_offline', hostName: first.name };
  if (offline.length === hosts.length) return { kind: 'notice', noticeCode: 'all_offline' };
  if (offline.length > 0) return { kind: 'notice', noticeCode: 'not_found_some_offline' };
  if (hosts.length === 1) return { kind: 'notice', noticeCode: 'not_found_on_host', hostName: hosts[0].name };
  return { kind: 'notice', noticeCode: 'not_found' };
}
