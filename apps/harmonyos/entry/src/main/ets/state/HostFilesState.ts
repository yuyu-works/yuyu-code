import {
  detectHostFolderPlatform, hostFolderCrumbs, hostFolderJoin, hostFolderParent,
  isValidNewFolderName, MAX_UPLOAD_BYTES,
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
}

interface HostChunk {
  kind: string;
  size: number;
  offset: number;
  length: number;
  bytes: string;
  mtimeMs?: number;
}

function validName(name: string, windows: boolean): boolean {
  return isValidNewFolderName(name) && (!windows || (!/[<>:"|?*]/.test(name) && !/[. ]$/.test(name)));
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
      if (!validName(name, this.platform === 'windows')) throw new Error('invalidName');
      if (entry?.name === name) return false;
      if (this.entries.some((item: HostFsEntry): boolean => item.name === name)) throw new Error('conflict');
      const path = hostFolderJoin(this.path, name);
      const change = entry === null ? undefined : this.drafts.change([entry.path]);
      if (entry !== null && change !== undefined && change.items.length > 0 &&
          (!confirm || !await confirm('draft', entry.path, '', change.items) ||
           !change.current() || !this.current(visit))) return false;
      const client = this.store.requireHostClient(this.host);
      // mkdir is recursive on the host and succeeds for an existing, unlisted directory.
      if (entry === null) {
        try {
          await client.call(client.wire.request('fs.stat', { path }));
          throw new Error('conflict');
        } catch (error) {
          if ((error as CallFailure).code !== 'not_found') throw error;
        }
        if (!this.current(visit) || this.store.requireHostClient(this.host) !== client) return false;
      }
      await this.mutate(visit, client, entry === null ? client.wire.fsMkdir(path) : client.wire.fsRename(entry.path, path));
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

  async download(entry: HostFsEntry, sink: HostFileSink): Promise<boolean> {
    const visit = this.visit;
    if (!this.available(entry) || !entry.readable) {
      await sink.discard();
      return false;
    }
    this.busy = true;
    this.error = '';
    this.changed();
    let complete = false;
    try {
      const client = this.store.requireHostClient(this.host);
      let offset = 0;
      let stamp: number | undefined;
      do {
        const update = await client.call(client.wire.readRawFile(entry.path, undefined, offset));
        const chunk = update.result as HostChunk;
        if (!this.current(visit) || chunk.kind !== 'granted' || chunk.size !== entry.size ||
            chunk.offset !== offset || (offset > 0 && stamp !== chunk.mtimeMs)) return false;
        stamp = chunk.mtimeMs;
        const bytes = decodeFlexibleBase64(chunk.bytes);
        if (!bytes || bytes.length !== chunk.length || offset + bytes.length > chunk.size ||
            (bytes.length === 0 && chunk.size !== 0)) return false;
        if (bytes.length > 0 && await sink.write(bytes) !== bytes.length) return false;
        if (!this.current(visit)) return false;
        offset += bytes.length;
      } while (offset < entry.size);
      complete = await sink.finish() === offset && offset === entry.size && this.current(visit);
      return complete;
    } catch {
      return false;
    } finally {
      if (!complete) await sink.discard().catch((): void => {});
      if (this.current(visit)) {
        this.busy = false;
        if (!complete) this.error = 'incomplete';
        this.changed();
      }
    }
  }
}
