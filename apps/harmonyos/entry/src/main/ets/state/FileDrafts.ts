import type { HostFolderPlatform, HostFsEntry, HostFsRoot } from '../../../../../yuyu_kit/src/main/ets/index';
import { HostCallError } from './HostSessions';

export interface HostFilesPosition {
  filter: string;
  firstIndex: number;
}

export interface HostFilesView {
  returnPosition?: HostFilesPosition;
  hostId: string;
  path: string;
  hidden: boolean;
  roots: HostFsRoot[];
  platform: HostFolderPlatform;
  reviewPath?: string;
}

export interface FileDraft {
  entry?: HostFsEntry;
  text: string;
  savedText: string;
  version: string;
  saveUnconfirmed: boolean;
}

export interface FileDraftItem {
  path: string;
  draft: FileDraft;
}

export type ConfirmDrafts = (items: FileDraftItem[]) => Promise<boolean>;

interface DraftChange {
  items: FileDraftItem[];
  current(): boolean;
  finish(): void;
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
  readonly instance: string;

  constructor(instance: string, hostId: string) {
    this.instance = instance;
    this.hostId = hostId;
  }

  get activePath(): string {
    return this.drafts.has(this.selected) ? this.selected : '';
  }

  get active(): FileDraft | undefined {
    return this.drafts.get(this.selected);
  }

  at(path: string): FileDraft | undefined {
    return this.drafts.get(path);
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

  // Consent covers exactly the drafts shown. Neither a delayed dialog nor a late
  // receipt may discard text typed after the question was asked.
  change(paths: string[]): DraftChange {
    const generation = this.generation;
    const separator = this.view?.platform === 'windows' ? '\\' : '/';
    const affected = (key: string): boolean =>
      paths.some((path: string): boolean => key === path || key.startsWith(path + separator));
    const items: FileDraftItem[] = [];
    this.drafts.forEach((draft: FileDraft, path: string): void => {
      if (affected(path)) items.push({ path, draft });
    });
    const unchanged = (): boolean => items.every((item: FileDraftItem): boolean =>
      this.drafts.get(item.path) === item.draft);
    const selected = this.selected;
    const active = this.active;
    return {
      items,
      current: (): boolean => this.generation === generation && unchanged() && this.active === active,
      finish: (): void => {
        if (affected(selected) && this.selected === selected && this.active === active) this.deselect();
        items.forEach((item: FileDraftItem): void => {
          if (this.drafts.get(item.path) === item.draft) this.drafts.delete(item.path);
        });
      },
    };
  }

  clear(): void {
    this.deselect();
    this.drafts.clear();
    this.view = undefined;
  }
}

export class FileDrafts {
  private scopes: Map<string, FileDraftScope> = new Map();

  private instance: string = '';
  private account: string = '';

  select(instance: string, account: string): boolean {
    if (this.instance === instance && this.account === account) return false;
    const switched = this.scopes.size > 0;
    this.scopes.forEach((scope: FileDraftScope): void => scope.detach());
    this.instance = instance;
    this.account = account;
    return switched;
  }

  // A null project identifies absolute paths in the whole-computer browser.
  scope(hostId: string, projectPath: string | null = null): FileDraftScope {
    const key = JSON.stringify([this.instance, this.account, hostId, projectPath]);
    let scope = this.scopes.get(key);
    if (scope === undefined) {
      scope = new FileDraftScope(this.instance, hostId);
      this.scopes.set(key, scope);
    }
    return scope;
  }

  forgetHost(hostId: string, instance: string = this.instance): void {
    this.scopes.forEach((scope: FileDraftScope, key: string): void => {
      if (scope.instance !== instance || scope.hostId !== hostId) return;
      scope.clear();
      this.scopes.delete(key);
    });
  }
}

interface DraftStore {
  refreshFileDraftOwner?(): void;
  fileDrafts?: FileDrafts;
}

export function fileDrafts(store: DraftStore): FileDrafts {
  if (store.fileDrafts === undefined) store.fileDrafts = new FileDrafts();
  store.refreshFileDraftOwner?.();
  return store.fileDrafts;
}

export function rejectedFileWrite(error: Error): boolean {
  return error instanceof HostCallError &&
    ['conflict', 'forbidden', 'not_found', 'invalid_params', 'unknown_method'].includes(error.code);
}
