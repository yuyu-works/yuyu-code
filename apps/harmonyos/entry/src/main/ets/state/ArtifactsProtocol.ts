// Pure TS wire protocol builders & parsers for Pillar 3 (Artifacts Collaboration,
// Versions, Export, Page Runtime, Consents, & Sharing).

import type {
  ArtifactCommentAnchor,
  ArtifactCommentMessage,
  ArtifactCommentPageRef,
  ArtifactCommentThreadFull,
  ArtifactConsent,
  ArtifactConsentAsk,
  ArtifactExportFile,
  ArtifactExportFormat,
  ArtifactExportResult,
  ArtifactSessionActivity,
  ArtifactVersionSummary,
} from '../../../../../yuyu_kit/src/main/ets/index';

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

// MARK: - Versions & Deliverable Read Proxy Scope (#607)

/**
 * Optional proxy scope attached to `artifacts.read` / `file` / `versions` / `export`
 * when opening a Bot deliverable on a `personal-agent-v1` host (#607).
 * - `hostId: null` reads from the Bot's home host,
 * - `hostId: '<remoteId>'` proxies through the home host to a paired remote source computer.
 */
export interface ArtifactProxyScope {
  hostId: string | null;
  sessionId?: string;
}

function applyProxyScope(target: WireObject, proxy?: ArtifactProxyScope): void {
  if (proxy === undefined) return;
  target.hostId = proxy.hostId;
  if (proxy.sessionId !== undefined && proxy.sessionId.trim().length > 0) {
    target.sessionId = proxy.sessionId.trim();
  }
}

export function buildArtifactIdParams(id: string): Object {
  return { id };
}

export function buildArtifactReadParams(id: string, version?: number, proxy?: ArtifactProxyScope): Object {
  const out: WireObject = { id };
  if (version !== undefined && Number.isSafeInteger(version) && version >= 1) {
    out.version = version;
  }
  applyProxyScope(out, proxy);
  return out;
}

export function buildArtifactFileParams(
  id: string,
  version: number,
  path: string,
  proxy?: ArtifactProxyScope,
): Object {
  const out: WireObject = { id, version, path };
  applyProxyScope(out, proxy);
  return out;
}

export function buildArtifactVersionsParams(id: string, proxy?: ArtifactProxyScope): Object {
  const out: WireObject = { id };
  applyProxyScope(out, proxy);
  return out;
}

export function buildArtifactDeleteParams(id: string, permanently: boolean): Object {
  return permanently ? { id, permanently: true } : { id };
}

export function buildArtifactRestoreVersionParams(id: string, version: number, baseVersion: number): Object {
  return { id, version, baseVersion };
}

export function parseArtifactVersions(raw: unknown): ArtifactVersionSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: ArtifactVersionSummary[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const version = Math.round(num(o.version));
    if (version < 1) continue;
    const item: ArtifactVersionSummary = {
      version,
      createdAt: num(o.createdAt),
      size: Math.max(0, Math.round(num(o.size))),
    };
    const author = optStr(o.author);
    if (author !== undefined) item.author = author;
    const note = optStr(o.note);
    if (note !== undefined) item.note = note;
    out.push(item);
  }
  return out;
}

export function parseArtifactRestoredVersion(raw: unknown, fallbackVersion: number): number {
  const o = obj(raw);
  const v = optNum(o?.version);
  return v !== undefined && v >= 1 ? Math.round(v) : fallbackVersion;
}

// MARK: - Comments & Replies

/** Encodes ALL 7 fields of CommentAnchor with explicit nulls per iOS wire contract. */
export function encodeCommentAnchor(anchor: ArtifactCommentAnchor): Object {
  return {
    version: anchor.version,
    path: anchor.path,
    page: anchor.page !== null ? { number: anchor.page.number, name: anchor.page.name } : null,
    offset: anchor.offset,
    tag: anchor.tag,
    text: anchor.text,
    missing: anchor.missing,
  };
}

export function buildArtifactCommentParams(id: string, anchor: ArtifactCommentAnchor, body: string): Object {
  return { id, anchor: encodeCommentAnchor(anchor), body };
}

export function buildArtifactReplyParams(id: string, threadId: string, body: string): Object {
  return { id, threadId, body };
}

export function buildArtifactResolveParams(id: string, threadId: string, resolved: boolean): Object {
  return { id, threadId, resolved };
}

export function buildArtifactMarkSentParams(id: string, threadIds: string[], sessionId: string): Object {
  return { id, threadIds, sessionId };
}

export function parseArtifactCommentThreadFull(raw: unknown): ArtifactCommentThreadFull | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const id = str(o.id);
  if (id.length === 0) return null;
  const aObj = obj(o.anchor);
  const pObj = obj(aObj?.page);
  const page: ArtifactCommentPageRef | null = pObj !== undefined && typeof pObj.number === 'number'
    ? { number: Math.round(pObj.number), name: typeof pObj.name === 'string' ? pObj.name : null }
    : null;
  const anchor: ArtifactCommentAnchor = {
    version: Math.max(1, Math.round(num(aObj?.version, 1))),
    path: str(aObj?.path, 'index.html'),
    page,
    offset: optNum(aObj?.offset) !== undefined ? Math.round(optNum(aObj?.offset) as number) : null,
    tag: typeof aObj?.tag === 'string' ? aObj.tag : null,
    text: str(aObj?.text),
    missing: aObj?.missing === true,
  };
  const comments: ArtifactCommentMessage[] = [];
  if (Array.isArray(o.comments)) {
    for (let i = 0; i < o.comments.length; i++) {
      const c = obj(o.comments[i]);
      if (c === undefined) continue;
      const authObj = obj(c.author);
      const message: ArtifactCommentMessage = {
        authorPerson: str(authObj?.person, 'user'),
        authorSession: typeof authObj?.session === 'string' && authObj.session.length > 0 ? authObj.session : null,
        createdAt: num(c.createdAt),
        body: str(c.body),
      };
      if (typeof c.n === 'number' && Number.isSafeInteger(c.n) && c.n >= 0) message.n = c.n;
      if (c.sentAt === null || typeof c.sentAt === 'number') message.sentAt = optNum(c.sentAt) ?? null;
      comments.push(message);
    }
  }
  return {
    id,
    anchor,
    comments,
    resolvedAt: optNum(o.resolvedAt) ?? null,
    sentAt: optNum(o.sentAt) ?? null,
    sentTo: typeof o.sentTo === 'string' && o.sentTo.length > 0 ? o.sentTo : null,
  };
}

export function parseArtifactCommentThreadsFull(raw: unknown): ArtifactCommentThreadFull[] {
  if (!Array.isArray(raw)) return [];
  const out: ArtifactCommentThreadFull[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseArtifactCommentThreadFull(raw[i]);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

// MARK: - Print PDF & Export (DOCX / MD / PPTX)

export function buildArtifactPrintPdfParams(id: string, version: number): Object {
  return { id, version };
}

export function buildArtifactExportParams(
  id: string,
  version: number,
  format: ArtifactExportFormat,
  proxy?: ArtifactProxyScope,
): Object {
  const out: WireObject = { id, version, format };
  applyProxyScope(out, proxy);
  return out;
}

export function parseArtifactPrintPdfResult(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.length > 0) return raw;
  const o = obj(raw);
  if (typeof o?.bytes === 'string' && o.bytes.length > 0) return o.bytes;
  if (typeof o?.pdf === 'string' && o.pdf.length > 0) return o.pdf;
  return null;
}

export function parseArtifactExportResult(raw: unknown): ArtifactExportResult | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const files: ArtifactExportFile[] = [];
  if (Array.isArray(o.files)) {
    for (let i = 0; i < o.files.length; i++) {
      const f = obj(o.files[i]);
      if (f === undefined) continue;
      const path = str(f.path);
      const bytesBase64 = str(f.bytes);
      if (path.length > 0 && bytesBase64.length > 0) {
        files.push({ path, bytesBase64 });
      }
    }
  }
  return { title: str(o.title), files };
}

// MARK: - Frame Runtime & Consents

export function buildArtifactOpenFrameParams(id: string): Object {
  return { id };
}

export function buildArtifactCloseFrameParams(path: string): Object {
  return { path };
}

export function buildArtifactFrameRuntimeParams(path: string, message: Object, stream?: string): Object {
  const out: WireObject = { path, message };
  if (stream !== undefined && stream.length > 0) out.stream = stream;
  return out;
}

export function parseArtifactOpenFrameResult(raw: unknown): string | null {
  const o = obj(raw);
  const path = str(o?.path);
  return path.length > 0 ? path : null;
}

export function buildArtifactConsentAnswerParams(requestId: string, allow: boolean): Object {
  return { requestId, allow };
}

export function parseArtifactConsents(raw: unknown): ArtifactConsent[] {
  if (!Array.isArray(raw)) return [];
  const out: ArtifactConsent[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const artifactId = str(o.artifactId);
    if (artifactId.length === 0) continue;
    const caps: string[] = [];
    if (Array.isArray(o.capabilities)) {
      for (let c = 0; c < o.capabilities.length; c++) {
        if (typeof o.capabilities[c] === 'string') caps.push(o.capabilities[c] as string);
      }
    }
    out.push({
      artifactId,
      title: str(o.title) || artifactId,
      project: str(o.project),
      capabilities: caps,
      agent: typeof o.agent === 'string' && o.agent.length > 0 ? o.agent : null,
    });
  }
  return out;
}

export function parseArtifactConsentAsk(raw: unknown): ArtifactConsentAsk | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const requestId = str(o.requestId);
  const artifactId = str(o.artifactId);
  if (requestId.length === 0 || artifactId.length === 0) return null;
  return {
    requestId,
    artifactId,
    title: str(o.title) || artifactId,
    project: str(o.project),
    capability: str(o.capability, 'files'),
    agent: typeof o.agent === 'string' && o.agent.length > 0 ? o.agent : null,
  };
}

// MARK: - Sharing Write Params (`sharing.publish`, `update`, `setAccess`, `newCode`)

export function buildSharingPublishParams(
  id: string,
  version: number,
  target: 'kettu' | 'cloudflare',
  access: 'private' | 'code' | 'public',
): Object {
  return { id, version, target, access: target === 'cloudflare' ? 'public' : access };
}

export function buildSharingUpdateParams(id: string, version: number): Object {
  return { id, version };
}

export function buildSharingSetAccessParams(id: string, access: 'private' | 'code' | 'public'): Object {
  return { id, access };
}

export function buildSharingNewCodeParams(id: string): Object {
  return { id };
}

// MARK: - Live Artifact Events

export interface ArtifactVersionEvent {
  id: string;
  version: number;
}

export interface ArtifactActivityEvent {
  id: string;
  viewers: number;
  sessions: ArtifactSessionActivity[];
}

export interface ArtifactRuntimeStreamEvent {
  stream: string;
  answer: Object;
  isLast: boolean;
}

export interface ArtifactConsentSettledEvent {
  requestId: string;
  artifactId?: string;
  reload: boolean;
}

export function parseArtifactVersionEvent(raw: unknown): ArtifactVersionEvent | null {
  const o = obj(raw);
  const id = str(o?.id);
  const version = Math.round(num(o?.version));
  return id.length > 0 && version >= 1 ? { id, version } : null;
}

export function parseArtifactActivityEvent(raw: unknown): ArtifactActivityEvent | null {
  const o = obj(raw);
  const id = str(o?.id);
  if (id.length === 0) return null;
  const sessions: ArtifactSessionActivity[] = [];
  if (o !== undefined && Array.isArray(o.sessions)) {
    for (let i = 0; i < o.sessions.length; i++) {
      const s = obj(o.sessions[i]);
      if (s === undefined) continue;
      const sid = str(s.sessionId);
      if (sid.length === 0) continue;
      const focusObj = obj(s.focus);
      sessions.push({
        sessionId: sid,
        editing: s.editing === true,
        doing: optStr(s.doing),
        focus: focusObj !== undefined
          ? { path: optStr(focusObj.path), offset: optNum(focusObj.offset), page: optStr(focusObj.page) }
          : undefined,
      });
    }
  }
  return { id, viewers: Math.max(0, Math.round(num(o?.viewers))), sessions };
}

export function parseArtifactRuntimeEvent(raw: unknown): ArtifactRuntimeStreamEvent | null {
  const o = obj(raw);
  const stream = str(o?.stream);
  const answer = obj(o?.answer);
  if (stream.length === 0 || answer === undefined) return null;
  return {
    stream,
    answer: answer as Object,
    isLast: answer.event === undefined,
  };
}

export function parseArtifactConsentSettledEvent(raw: unknown): ArtifactConsentSettledEvent | null {
  const o = obj(raw);
  const requestId = str(o?.requestId);
  if (requestId.length === 0) return null;
  return {
    requestId,
    artifactId: optStr(o?.artifactId),
    reload: o?.reload === true,
  };
}
