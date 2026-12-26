import type { HostFolderPlatform, HostFsEntry, HostFsRoot } from '../../../../../yuyu_kit/src/main/ets/index';
import { HostCallError } from './HostSessions';

export interface HostFilesView {
  hostId: string;
  path: string;
  hidden: boolean;
  roots: HostFsRoot[];
  platform: HostFolderPlatform;
}

export interface FileDraft {
  entry?: HostFsEntry;
  text: string;
  savedText: string;
  version: string;
  saveUnconfirmed: boolean;
}

export interface FileDraftSession {
  snapshot(): FileDraft | undefined;
  current(): boolean;
  remember(text: string, savedText: string, version: string, saveUnconfirmed: boolean): void;
  discard(): void;
  detach(): void;
}

// Keep only the selection and data, never a page, connection or permission to overwrite.
export class FileDraftScope {
  view?: HostFilesView;
  private drafts: Map<string, FileDraft> = new Map();
  private selected: string = '';
  private generation: number = 0;
  readonly hostId: string;

  constructor(hostId: string) {
    this.hostId = hostId;
  }

  get activePath(): string {
    return this.drafts.has(this.selected) ? this.selected : '';
  }

  get active(): FileDraft | undefined {
    return this.drafts.get(this.selected);
  }

  detach(): void {
    this.generation++;
  }

  deselect(): void {
    this.detach();
    this.selected = '';
  }

  open(path: string, entry?: HostFsEntry, ownsPage?: () => boolean): FileDraftSession {
    this.selected = path;
    const generation = ++this.generation;
    const current = (): boolean => generation === this.generation && (ownsPage === undefined || ownsPage());
    return {
      snapshot: (): FileDraft | undefined => current() ? this.drafts.get(path) : undefined,
      current,
      remember: (text: string, savedText: string, version: string, saveUnconfirmed: boolean): void => {
        if (!current()) return;
        if (text === savedText && !saveUnconfirmed) this.drafts.delete(path);
        else this.drafts.set(path, { entry, text, savedText, version, saveUnconfirmed });
      },
      discard: (): void => {
        if (current()) this.drafts.delete(path);
      },
      detach: (): void => {
        if (current()) this.detach();
      },
    };
  }

  invalidate(path: string): void {
    const separator = this.view?.platform === 'windows' ? '\\' : '/';
    const below = (key: string): boolean => key === path || key.startsWith(path + separator);
    if (below(this.selected)) this.deselect();
    this.drafts.forEach((_draft: FileDraft, key: string): void => {
      if (below(key)) this.drafts.delete(key);
    });
  }

  clear(): void {
    this.deselect();
    this.drafts.clear();
    this.view = undefined;
  }
}

export class FileDrafts {
  private scopes: Map<string, FileDraftScope> = new Map();

  // A null project identifies absolute paths in the whole-computer browser.
  scope(hostId: string, projectPath: string | null = null): FileDraftScope {
    const key = JSON.stringify([hostId, projectPath]);
    let scope = this.scopes.get(key);
    if (scope === undefined) {
      scope = new FileDraftScope(hostId);
      this.scopes.set(key, scope);
    }
    return scope;
  }

  forgetHost(hostId: string): void {
    this.scopes.forEach((scope: FileDraftScope, key: string): void => {
      if (scope.hostId !== hostId) return;
      scope.clear();
      this.scopes.delete(key);
    });
  }
}

interface DraftStore {
  fileDrafts?: FileDrafts;
}

export function fileDrafts(store: DraftStore): FileDrafts {
  if (store.fileDrafts === undefined) store.fileDrafts = new FileDrafts();
  return store.fileDrafts;
}

export function rejectedFileWrite(error: Error): boolean {
  return error instanceof HostCallError &&
    ['conflict', 'forbidden', 'not_found', 'invalid_params', 'unknown_method'].includes(error.code);
}
