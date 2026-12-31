import {
  detectHostFolderPlatform, hostFolderCrumbs, hostFolderJoin, hostFolderParent,
  isValidHostEntryName, isValidNewFolderName, MAX_UPLOAD_BYTES, utf8Encode,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  FileWritten, HostFolderCrumb, HostFolderPlatform, HostFsEntry, HostFsRoot, HostSummary, Project,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { HostCallError } from './HostSessions';
import { fileDrafts, rejectedFileWrite } from './FileDrafts';
import type { FileDraft, FileDraftItem, FileDrafts, FileDraftScope, FileDraftSession, HostFilesPosition, HostFilesView } from './FileDrafts';
import type { HostSessions } from './HostSessions';
import type { HostFileContent, LiveSessionRequest, LiveSessionUpdate } from './LiveSessions';
import { isFileConflictError, isTrashUnavailableError } from './GitFilesProtocol';
import { parseHostFsListDir, parseHostFsRoots, parseHostFsWrite } from './RemoteFilesSyncProtocol';
import { decodeFlexibleBase64 } from './MediaProtocol';

export interface FileEditorIO {
  read(): Promise<HostFileContent>;
  write(text: string, version: string | null, setUnconfirmed?: (value: boolean) => void): Promise<FileWritten>;
  draft?: FileDraftSession;
}

export interface HostFileSink {
  write(bytes: Uint8Array): Promise<number>;
  finish(): Promise<number>;
  discard(): Promise<void>;
}

interface HostFileStore {
  hostFilesView?: HostFilesView;
  fileDrafts?: FileDrafts;
  requireHostClient(hostId: string): HostSessions;
  hostWriteGuard(hostId: string): () => boolean;
  projectsForHost(hostId: string): Project[];
  hostById(hostId: string): HostSummary | undefined;
  hostOnline(hostId: string): boolean;
  hostConnectionGeneration(hostId: string): number;
  onHostConnectionChange(listener: (id: string) => void): () => void;
}

interface UploadTarget {
  projectPath: string;
  path: string;
}

export interface HostUpload {
  name: string;
  bytes: Uint8Array;
}

export type FileQuestion = 'trash' | 'permanent' | 'replace' | 'draft';
type Confirm = (action: FileQuestion, path: string, reason?: string, drafts?: FileDraftItem[]) => Promise<boolean>;

interface CallFailure {
  code?: string;
  message?: string;
}

interface ArchiveReceipt {
  kind: string;
  bytes?: string;
}

const SAMPLE_BYTES = 64 * 1024;

interface FilePart {
  info: HostChunk;
  bytes: Uint8Array;
}

interface HostChunk {
  kind: string;
  size: number;
  offset: number;
  length: number;
  bytes: string;
  mtimeMs?: number;
  fileId?: string;
}

export function downloadFailure(error: Error): string {
  const reason = (error as CallFailure).code ?? error.message;
  if (['offline', 'host_offline', 'host_restarted', 'transport'].includes(reason)) return 'offline';
  if (reason === 'Request timed out' || reason === 'timeout') return 'timeout';
  if (['not_found', 'forbidden', 'busy', 'fileChanged', 'localWrite', 'hostChanged',
    'archiveFailed', 'invalidName', 'unknown_method', 'method_not_found'].includes(reason)) return reason;
  return 'incomplete';
}

// File reads report percentages. A live ZIP has no known length, so it reports bytes written.
export class HostFileDownload {
  cancelled: boolean = false;
  private stop?: () => void;
  private readonly allowed: () => boolean;
  private readonly progress: (value: number) => void;

  constructor(allowed: () => boolean = (): boolean => true, progress: (value: number) => void = () => {}) {
    this.allowed = allowed;
    this.progress = progress;
  }

  cancel(): void {
    this.cancelled = true;
    this.stop?.();
  }

  private async write(sink: HostFileSink, bytes: Uint8Array): Promise<void> {
    if (bytes.length && await sink.write(bytes).catch((): number => -1) !== bytes.length) {
      throw new Error('localWrite');
    }
  }

  private async finish(sink: HostFileSink, expected: number): Promise<void> {
    if (await sink.finish().catch((): number => -1) !== expected) throw new Error('localWrite');
  }

  // Share the text the reader saw, even if a same-sized edit has since landed on the computer.
  async writeText(sink: HostFileSink, text: string): Promise<void> {
    const bytes = utf8Encode(text);
    await this.write(sink, bytes);
    if (this.cancelled || !this.allowed()) throw new Error('hostChanged');
    await this.finish(sink, bytes.length);
  }

  async archive(client: HostSessions, path: string, projectPath: string | undefined, name: string,
    sink: HostFileSink): Promise<void> {
    const valid = (): boolean => !this.cancelled && this.allowed();
    if (!valid()) throw new Error('hostChanged');
    const request = client.wire.archiveFiles([path], projectPath, name);
    this.stop = (): void => client.cancelRequest(request.id);
    let received = 0;
    let writing: Promise<void> | undefined;
    let failure = '';
    const timeout = (): void => client.cancelRequest(request.id, 'Request timed out');
    let timer = setTimeout(timeout, 120000);
    const append = async (bytes: Uint8Array): Promise<void> => {
      if (!valid()) throw new Error('hostChanged');
      clearTimeout(timer);
      timer = setTimeout(timeout, 120000);
      await this.write(sink, bytes);
      if (!valid()) throw new Error('hostChanged');
      received += bytes.length;
      this.progress(received);
    };
    try {
      const response = await client.archive(request, valid, (bytes: Uint8Array): Promise<void> => {
        writing = append(bytes).catch((error: Error): void => {
          failure = error.message;
          throw error;
        });
        return writing;
      });
      const result = response.result as ArchiveReceipt;
      if (!valid()) throw new Error('hostChanged');
      if (result?.kind !== 'granted') throw new Error(result?.kind ?? 'archiveFailed');
      if (received === 0 && typeof result.bytes === 'string') {
        const bytes = decodeFlexibleBase64(result.bytes);
        if (bytes) await append(bytes);
      }
      if (received === 0) throw new Error('archiveFailed');
      await this.finish(sink, received);
    } catch (error) {
      if (failure) throw new Error(failure);
      if ((error as CallFailure).code === 'invalid_params') throw new Error('archiveFailed');
      throw error;
    } finally {
      clearTimeout(timer);
      this.stop = undefined;
      // A cancellation can reject the request while a disk write is still using the file.
      await writing?.catch((): void => {});
    }
  }

  async receive(client: HostSessions, path: string, projectPath: string | undefined,
    sink: HostFileSink, current: () => boolean = (): boolean => true): Promise<void> {
    const valid = (): boolean => !this.cancelled && current() && this.allowed();
    const read = async (start: number, length?: number): Promise<FilePart> => {
      if (!valid()) throw new Error('hostChanged');
      const request = client.wire.readRawFile(path, projectPath, start, length);
      this.stop = (): void => client.cancelRequest(request.id);
      const timer = setTimeout((): void => client.cancelRequest(request.id, 'Request timed out'), 120000);
      let update: LiveSessionUpdate;
      try {
        update = await client.call(request, undefined, valid, 'noReplay');
      } catch (error) {
        const failure = error as CallFailure;
        if (failure.code === 'conflict' ||
          (failure.code === 'invalid_params' && failure.message === 'offset is past the end of the file')) {
          throw new Error('fileChanged');
        }
        throw error;
      } finally {
        clearTimeout(timer);
        this.stop = undefined;
      }
      if (!valid()) throw new Error('hostChanged');
      const chunk = update.result as HostChunk;
      if (!chunk || chunk.kind !== 'granted') throw new Error(chunk?.kind ?? 'incomplete');
      if (!Number.isSafeInteger(chunk.size) || chunk.size < 0 || chunk.offset !== start ||
        typeof chunk.bytes !== 'string') throw new Error('incomplete');
      const bytes = decodeFlexibleBase64(chunk.bytes);
      if (!bytes || bytes.length !== chunk.length) throw new Error('incomplete');
      return { info: chunk, bytes };
    };

    // The export sink is write-only. Keep just the two windows we can check on a change.
    const head = new Uint8Array(SAMPLE_BYTES);
    const tail = new Uint8Array(SAMPLE_BYTES);
    let offset = 0;
    let previousSize = 0;
    let fileId: string | undefined;
    let stamp: number | undefined;
    let total: number | undefined;
    do {
      const length = total === undefined ? undefined : Math.min(total - offset, 2 * 1024 * 1024);
      const part = await read(offset, length);
      const chunk = part.info;
      const bytes = part.bytes;
      if (total === undefined) total = chunk.size;
      if (offset > 0) {
        if (chunk.fileId !== fileId || chunk.size < previousSize ||
          (chunk.size === previousSize && chunk.mtimeMs !== stamp)) throw new Error('fileChanged');
        if (chunk.size > previousSize) {
          const verify = async (start: number, expected: Uint8Array): Promise<void> => {
            const sample = await read(start, expected.length);
            if (sample.info.fileId !== chunk.fileId || sample.info.size < chunk.size ||
              sample.bytes.length !== expected.length) throw new Error('fileChanged');
            for (let i = 0; i < expected.length; i++) {
              if (sample.bytes[i] !== expected[i]) throw new Error('fileChanged');
            }
          };
          await verify(0, head.subarray(0, offset));
          if (offset > SAMPLE_BYTES) await verify(offset - SAMPLE_BYTES, tail);
        }
      }
      if (offset + bytes.length > total || (bytes.length === 0 && total !== 0)) throw new Error('incomplete');
      fileId = chunk.fileId;
      previousSize = chunk.size;
      stamp = chunk.mtimeMs;
      if (offset < SAMPLE_BYTES) head.set(bytes.subarray(0, SAMPLE_BYTES - offset), offset);
      tail.copyWithin(0, bytes.length);
      tail.set(bytes.subarray(-SAMPLE_BYTES), Math.max(0, SAMPLE_BYTES - bytes.length));
      await this.write(sink, bytes);
      if (!valid()) throw new Error('hostChanged');
      offset += bytes.length;
      this.progress(total === 0 ? 100 : Math.floor(offset / total * 100));
    } while (offset < total);
    if (!valid()) throw new Error('hostChanged');
    await this.finish(sink, total);
    if (!valid()) throw new Error('hostChanged');
  }
}

function validName(name: string, windows: boolean): boolean {
  return isValidHostEntryName(name) && (!windows || (!/[<>:"|?*]/.test(name) && !/[. ]$/.test(name)));
}

// Compare whole path segments. Keep the host's original project key and the folder's spelling.
export function uploadDestination(folder: string, projects: Project[], name: string): UploadTarget | undefined {
  const windows = /^[A-Za-z]:[\\/]/.test(folder) || folder.startsWith('\\\\');
  if (!validName(name, windows) || (!windows && !folder.startsWith('/'))) return undefined;
  const parts = (windows ? folder.replace(/\\/g, '/') : folder).replace(/\/+$/, '').split('/');
  if (parts.some((s: string): boolean => s === '.' || s === '..')) return undefined;
  let best = -1;
  let target: UploadTarget | undefined;
  for (const project of projects) {
    if (!project.path || project.missing) continue;
    const path = windows ? project.path.replace(/\\/g, '/') : project.path;
    const root = path.replace(/\/+$/, '').split('/');
    if (root.length <= best || root.length > parts.length) continue;
    if (!root.every((part: string, index: number): boolean =>
      windows ? part.toLowerCase() === parts[index].toLowerCase() : part === parts[index])) continue;
    target = { projectPath: project.path, path: parts.slice(root.length).concat([name]).join('/') };
    best = root.length;
  }
  return target;
}

function uploadPath(target: UploadTarget): string {
  const root = target.projectPath;
  if (/^[A-Za-z]:[\\/]/.test(root) || root.startsWith('\\\\') || root.startsWith('//')) {
    return hostFolderJoin(root.replace(/\//g, '\\'), target.path.replace(/\//g, '\\'));
  }
  return hostFolderJoin(root, target.path);
}

function problem(error: Error): string {
  const code = (error as CallFailure).code;
  if (code === 'forbidden' || code === 'conflict') return code;
  return error.message || 'failed';
}

export class HostFilesState {
  private readonly view: HostFilesView;
  readonly returnPosition?: HostFilesPosition;
  get path(): string { return this.view.path; }
  get roots(): HostFsRoot[] { return this.view.roots; }
  get hidden(): boolean { return this.view.hidden; }
  private readonly drafts: FileDraftScope;
  get draft(): FileDraft | undefined { return this.drafts.active; }
  get reviewingDraft(): boolean { return this.view.reviewPath === this.drafts.activePath; }

  draftFor(entry: HostFsEntry): FileDraft | undefined {
    return this.store.hostFilesView === this.view ? this.drafts.at(entry.path) : undefined;
  }
  entries: HostFsEntry[] = [];
  truncated: boolean = false;
  total?: number;
  loading: boolean = false;
  listed: boolean = false;
  busy: boolean = false;
  uncertain: boolean = false;
  error: string = '';
  private get platform(): HostFolderPlatform { return this.view.platform; }
  private readonly store: HostFileStore;
  private readonly host: string;
  private readonly changed: () => void;
  private unsubscribe?: () => void;
  private generation: number = 0;
  private connected: boolean = false;
  private visit: number = 0;
  private writing: boolean = false;

  constructor(store: HostFileStore, host: string, changed: () => void) {
    this.store = store;
    this.host = host;
    this.changed = changed;
    this.drafts = fileDrafts(store).scope(host);
    this.drafts.detach();
    const saved = this.drafts.view;
    this.returnPosition = saved?.returnPosition;
    this.view = { hostId: host, path: saved?.path ?? '', hidden: saved?.hidden ?? false,
      roots: saved?.roots ?? [], platform: saved?.platform ?? 'linux', reviewPath: saved?.reviewPath };
    this.drafts.view = this.view;
    store.hostFilesView = this.view;
  }

  async start(): Promise<void> {
    this.unsubscribe = this.store.onHostConnectionChange((id: string): void => {
      if (id !== this.host && id !== '') return;
      if (this.generation !== this.store.hostConnectionGeneration(this.host) ||
          this.connected !== this.store.hostOnline(this.host)) void this.reconnect();
    });
    await this.reconnect();
  }

  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.visit++;
    this.entries = [];
  }

  private async reconnect(): Promise<void> {
    if (this.writing) this.uncertain = true;
    this.generation = this.store.hostConnectionGeneration(this.host);
    this.connected = this.store.hostOnline(this.host);
    await this.list(this.path);
  }

  private current(visit: number): boolean {
    return this.unsubscribe !== undefined && this.store.hostFilesView === this.view && this.visit === visit &&
      this.generation === this.store.hostConnectionGeneration(this.host);
  }

  crumbs(): HostFolderCrumb[] {
    return this.path ? hostFolderCrumbs(this.path, this.platform) : [];
  }

  parent(): string | undefined {
    return this.path ? hostFolderParent(this.path, this.platform) : undefined;
  }

  async list(path: string, hidden: boolean = this.hidden): Promise<void> {
    if (this.unsubscribe === undefined || this.store.hostFilesView !== this.view) return;
    const visit = ++this.visit;
    if (path !== this.path) {
      this.uncertain = false;
      this.drafts.deselect();
    }
    this.view.path = path;
    this.view.hidden = hidden;
    this.entries = [];
    this.truncated = false;
    this.total = undefined;
    this.listed = false;
    this.loading = true;
    this.busy = false;
    this.writing = false;
    this.error = '';
    this.changed();
    try {
      const client = this.store.requireHostClient(this.host);
      if (!path) {
        const result = parseHostFsRoots((await client.call(client.wire.fsRoots())).result);
        if (!this.current(visit)) return;
        this.view.roots = result.roots;
        this.view.path = result.home || this.roots[0]?.path || '';
        if (!this.path) throw new Error('failed');
        this.view.platform = result.sep === '\\' ? 'windows' :
          detectHostFolderPlatform(this.store.hostById(this.host)?.platform, this.path);
      }
      const update = await client.call(client.wire.fsListDir(this.path, hidden, 5000));
      if (!this.current(visit)) return;
      const listing = parseHostFsListDir(update.result);
      const uncRoot = this.platform === 'windows' && this.path.startsWith('\\\\') && listing.path === this.path + '\\';
      if ((listing.path !== this.path && !uncRoot) || listing.entries.some((entry: HostFsEntry): boolean =>
        entry.name === '.' || entry.name === '..' || entry.name.includes('/') ||
        (this.platform === 'windows' && entry.name.includes('\\')) ||
        entry.path !== hostFolderJoin(listing.path, entry.name))) throw new Error('failed');
      this.view.path = listing.path;
      this.entries = listing.entries;
      this.truncated = listing.truncated;
      this.total = listing.total;
      this.listed = true;
    } catch (error) {
      if (this.current(visit)) this.error = problem(error as Error);
    } finally {
      if (this.current(visit)) {
        this.loading = false;
        this.changed();
      }
    }
  }

  canUpload(): boolean {
    return this.listed && this.target('file') !== undefined;
  }

  private target(name: string): UploadTarget | undefined {
    return uploadDestination(this.path, this.store.projectsForHost(this.host), name);
  }

  private available(entry: HostFsEntry | null): boolean {
    return this.current(this.visit) && !this.busy && this.listed &&
      (entry === null || this.entries.includes(entry));
  }

  private async mutate(visit: number, client: HostSessions, request: LiveSessionRequest,
    bytes?: Uint8Array, allowed?: () => boolean): Promise<LiveSessionUpdate> {
    this.uncertain = false;
    this.writing = true;
    try {
      return await client.call(request, bytes, allowed, allowed ? 'noReplay' : undefined);
    } catch (error) {
      const reason = (error as CallFailure).code ?? (error as Error).message;
      if (this.current(visit) && ['host_offline', 'host_restarted', 'timeout', 'Request cancelled',
        'Request timed out', 'transport', 'invalid_message'].includes(reason)) {
        this.uncertain = true;
        this.changed();
      }
      throw error;
    } finally {
      if (this.current(visit)) this.writing = false;
    }
  }

  private async change(entry: HostFsEntry | null, action: (visit: number) => Promise<boolean>): Promise<void> {
    if (!this.available(entry)) return;
    const visit = this.visit;
    this.busy = true;
    this.error = '';
    this.changed();
    try {
      const done = await action(visit);
      if (done && this.current(visit)) await this.list(this.path);
    } catch (error) {
      if (this.current(visit) && !this.uncertain) this.error = problem(error as Error);
    } finally {
      if (this.current(visit)) {
        this.busy = false;
        this.changed();
      }
    }
  }

  async startSession(position: HostFilesPosition, open: (host: string, path: string) => void): Promise<void> {
    await this.change(null, async (visit: number): Promise<boolean> => {
      const path = this.path;
      const guard = this.store.hostWriteGuard(this.host);
      const allowed = (): boolean => this.current(visit) && guard();
      if (!allowed()) throw new Error('hostChanged');
      const known = this.store.projectsForHost(this.host).some((project: Project): boolean =>
        project.path === path && !project.missing && project.archivedAt === undefined);
      let target = path;
      if (!known) {
        const client = this.store.requireHostClient(this.host);
        const update = await this.mutate(visit, client, client.wire.addProject(path), undefined, allowed);
        if (!allowed()) throw new Error('hostChanged');
        const added = update.updatedProject;
        if (!added || added.missing || added.archivedAt !== undefined) throw new Error('projectFailed');
        target = added.path;
      }
      this.view.returnPosition = position;
      open(this.host, target);
      return false;
    });
  }

  async name(entry: HostFsEntry | null, name: string, confirm?: Confirm): Promise<void> {
    await this.change(entry, async (visit: number): Promise<boolean> => {
      if (!validName(name, this.platform === 'windows') ||
          (entry === null && !isValidNewFolderName(name))) throw new Error('invalidName');
      if (entry?.name === name) return false;
      if (this.entries.some((item: HostFsEntry): boolean => item.name === name)) throw new Error('conflict');
      const path = hostFolderJoin(this.path, name);
      const change = entry === null ? undefined : this.drafts.change([entry.path]);
      if (entry !== null && change !== undefined && change.items.length > 0 &&
          (!confirm || !await confirm('draft', entry.path, '', change.items) ||
           !change.current() || !this.current(visit))) return false;
      const client = this.store.requireHostClient(this.host);
      // Older hosts can succeed for an existing, unlisted directory.
      if (entry === null) {
        try {
          await client.call(client.wire.request('fs.stat', { path }));
          throw new Error('conflict');
        } catch (error) {
          if ((error as CallFailure).code !== 'not_found') throw error;
        }
        if (!this.current(visit) || this.store.requireHostClient(this.host) !== client) return false;
      }
      await this.mutate(visit, client, entry === null ? client.wire.fsMkdir(path, this.path) :
        client.wire.fsRename(entry.path, path));
      change?.finish();
      return true;
    });
  }

  async remove(entry: HostFsEntry, confirm: Confirm): Promise<void> {
    await this.change(entry, async (visit: number): Promise<boolean> => {
      if (!await confirm('trash', entry.path) || !this.current(visit)) return false;
      const change = this.drafts.change([entry.path]);
      if (change.items.length > 0 && (!await confirm('draft', entry.path, '', change.items) ||
          !change.current() || !this.current(visit))) return false;
      const client = this.store.requireHostClient(this.host);
      try {
        await this.mutate(visit, client, client.wire.fsDelete([entry.path]));
      } catch (error) {
        if (!isTrashUnavailableError(error) || !this.current(visit)) throw error;
        if (!await confirm('permanent', entry.path, (error as Error).message) || !this.current(visit)) return false;
        if (!change.current() || this.store.requireHostClient(this.host) !== client) return false;
        await this.mutate(visit, client, client.wire.fsDelete([entry.path], true));
      }
      change.finish();
      return true;
    });
  }

  async upload(pick: () => Promise<HostUpload | undefined>, confirm: Confirm): Promise<void> {
    if (!this.canUpload()) return;
    await this.change(null, async (visit: number): Promise<boolean> => {
      const file = await pick();
      if (file === undefined || !this.current(visit)) return false;
      if (file.bytes.length > MAX_UPLOAD_BYTES) throw new Error('tooLarge');
      const dest = this.target(file.name);
      if (!dest) throw new Error('invalidName');
      const client = this.store.requireHostClient(this.host);
      try {
        await this.mutate(visit, client, client.wire.filesUpload(dest.projectPath, dest.path), file.bytes);
      } catch (error) {
        if (!isFileConflictError(error) || !this.current(visit)) throw error;
        if (!await confirm('replace', uploadPath(dest)) || !this.current(visit)) return false;
        const now = this.target(file.name);
        if (now?.projectPath !== dest.projectPath || now.path !== dest.path ||
            this.store.requireHostClient(this.host) !== client) return false;
        await this.mutate(visit, client, client.wire.filesUpload(dest.projectPath, dest.path, true), file.bytes);
      }
      return true;
    });
  }

  editor(entry: HostFsEntry, opening: boolean = false): FileEditorIO {
    if (this.store.hostFilesView !== this.view) throw new Error('offline');
    const folder = this.path;
    const path = entry.path;
    const draft = this.drafts.open(path, entry, (): boolean =>
      this.unsubscribe !== undefined && this.store.hostFilesView === this.view && this.path === folder);
    // Rebuilding during or after a failed open must not turn a read-only draft into an editor.
    if (opening) this.view.reviewPath = path;
    let conflict = -1;
    const check = (): HostSessions => {
      // A refreshed listing can fail or omit this file. The host checks the saved version.
      if (!draft.current() || !this.current(this.visit) || hostFolderJoin(folder, entry.name) !== path) {
        throw new Error('offline');
      }
      return this.store.requireHostClient(this.host);
    };
    return {
      draft,
      read: async (): Promise<HostFileContent> => {
        conflict = -1;
        const visit = this.visit;
        const client = check();
        const content = (await client.call(client.wire.fsRead(path, true))).fileContent;
        if (!draft.current() || !this.current(visit) || content?.path !== path || content.kind !== 'text' ||
            content.editable !== true || content.text === undefined || !content.version) throw new Error('readOnly');
        this.view.reviewPath = undefined;
        return content;
      },
      write: async (text: string, version: string | null,
        setUnconfirmed?: (value: boolean) => void): Promise<FileWritten> => {
        const visit = this.visit;
        const client = check();
        if (version === null && conflict !== visit) throw new Error('retrySave');
        if (version !== null && !version) throw new Error('version');
        conflict = -1;
        const wasUnconfirmed = draft.snapshot()?.saveUnconfirmed ?? false;
        try {
          const request = client.wire.fsWrite(path, text, version);
          // The page can be rebuilt while the write is in flight, before any error reaches it.
          setUnconfirmed?.(true);
          const update = await this.mutate(visit, client, request);
          const receipt = parseHostFsWrite(update.result);
          if (!draft.current() || !this.current(visit) || !receipt) throw new Error('unconfirmed');
          return receipt;
        } catch (error) {
          if (!(error instanceof HostCallError) && (error as Error).message === 'offline') {
            setUnconfirmed?.(wasUnconfirmed);
            throw error;
          }
          if (version !== null && this.current(visit) && isFileConflictError(error)) conflict = visit;
          if (!this.current(visit) || this.uncertain) throw new Error('unconfirmed');
          // A rejection only rules out this attempt. Other errors can follow a partial write.
          if (rejectedFileWrite(error as Error)) {
            setUnconfirmed?.(wasUnconfirmed);
          }
          throw error;
        }
      },
    };
  }

  async download(entry: HostFsEntry, sink: HostFileSink, task: HostFileDownload = new HostFileDownload()): Promise<boolean> {
    const visit = this.visit;
    if (!this.available(entry) || !entry.readable || entry.kind === 'dir' || entry.targetKind === 'dir' ||
      entry.targetKind === 'broken') {
      await sink.discard();
      return false;
    }
    this.busy = true;
    this.error = '';
    this.changed();
    let complete = false;
    try {
      await task.receive(this.store.requireHostClient(this.host), entry.path, undefined, sink,
        (): boolean => this.current(visit));
      complete = true;
      return true;
    } catch (error) {
      if (this.current(visit) && !task.cancelled) this.error = downloadFailure(error as Error);
      return false;
    } finally {
      if (!complete) await sink.discard().catch((): void => {});
      if (this.current(visit)) {
        this.busy = false;
        this.changed();
      }
    }
  }
}
