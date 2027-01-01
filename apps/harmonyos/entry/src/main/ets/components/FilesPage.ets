// Complete 1:1 Files browser + write actions (`files.create`, `files.rename`, `files.copy`, `files.delete`):
// - Collapsible folder tree, Changes / All files filter, Show hidden, Collapse all, `?` content search
// - New file / New folder dialog (`files.create`), Rename / Move dialog (`files.rename`),
//   Duplicate & Cut/Copy/Paste (`files.copy` / `files.rename`), and Two-Stage Trash -> Permanent Delete (`files.delete`)
// - Mention in conversation, Copy path / Copy relative path, Open in terminal, and rich LocalFilePreviewSheet.

import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import { backSteps } from '../state/BackSteps';
import type { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  buildFileTreeRows,
  fileMatchSpans,
  findEditorMatches,
  foldersAbove,
  formatDiskBytes,
  isLazyIgnoredFolder,
  isValidProjectRelativePath,
  mediaKindOfPath,
  outermostPaths,
  parentFolderOf,
} from '@yuyu/kit';
import type { FileTreeRow, GitChangedFileItem, HighlightSpan, IgnoredFileTree, ProjectFolderList } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { isTrashUnavailableError } from '../state/GitFilesProtocol';
import { HostCallError } from '../state/HostSessions';
import { HostFileExport } from '../state/HostFileTransfer';
import type { HostFileDownload, HostFileSink } from '../state/HostFilesState';
import {
  APPEARANCE_KEY_FILES_HIDDEN, APPEARANCE_KEY_FILES_IGNORED, loadStoredBooleanPref, writeAppearancePref,
} from '../state/AppearancePrefs';
import type { FileSearchMatch, HostFileList } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { projectFilesText, terminalPageText } from '../yuyu/YuyuProjectToolsText';
import { fileExportError, hostFilesCopy } from '../yuyu/YuyuHostFilesText';
import { gitFilesCopy } from '../theme/GitFilesStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { confirmFileDrafts, FileDraftReview, FilePreviewPage } from '../pages/FileEditorPage';
import type { FileEditorExit } from '../pages/FileEditorPage';
import { SurfacesPage } from '../pages/SurfacesPage';
import type { FileTerminalRequest } from '../pages/SurfacesPage';
import type { FileDraftItem } from '../state/FileDrafts';
import { fileDrafts } from '../state/FileDrafts';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { minTouchRegion } from '../theme/TouchRegion';

interface FileTreeView {
  rows: FileTreeRow[];
}

interface FileHit {
  line: number;
  spans: HighlightSpan[];
}

interface FileHitGroup {
  path: string;
  name: string;
  folder: string;
  hits: FileHit[];
}

function groupFileHits(matches: FileSearchMatch[], query: string): FileHitGroup[] {
  const groups = new Map<string, FileHitGroup>();
  for (const match of matches) {
    const path = match.path;
    let group = groups.get(path);
    if (group === undefined) {
      group = { path, name: path.slice(path.lastIndexOf('/') + 1), folder: parentFolderOf(path), hits: [] };
      groups.set(path, group);
    }
    const text = match.text.trim();
    const ranges = findEditorMatches(text, query, { matchCase: false, wholeWord: false, useRegex: false });
    group.hits.push({ line: match.line, spans: fileMatchSpans(text, ranges) });
  }
  return Array.from(groups.values());
}

@Component
export struct FilesPage {
  @ObjectLink @Watch('storeChanged') store: AppStore;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('storeChanged') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('storeChanged') inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('storeChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  private stopWatching?: () => void;
  private watchSupported: boolean = false;
  private filesChanged: boolean = false;
  private changeTimer: number = -1;
  private readable: boolean = false;
  private connection: number = 0;
  private readEpoch: number = 0;
  private draftRevision: number = 0;
  private treeRevision: string = '';
  private online: boolean = false;
  private projectReady: boolean = false;
  @Prop @Watch('projectChanged') hostId: string = '';
  @Prop @Watch('projectChanged') projectPath: string = '';
  @Prop @Watch('closeTerminal') sessionId: string = '';
  @Prop @Watch('refreshRequested') refreshVersion: number = 0;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private loading: boolean = true;
  @State private busy: boolean = false;
  @State private errorText: string = '';
  @State private list: HostFileList = { paths: [], truncated: false };
  @State private hasListing: boolean = false;
  @State private showIgnored: boolean = false;
  @State private folderReads: Map<string, ProjectFolderList> = new Map();
  @State private folderErrors: Map<string, string> = new Map();
  @State private loadingFolders: Set<string> = new Set();
  private ignoredRoots: Set<string> = new Set();
  private loadVersion: number = 0;
  @State private changesMap: Map<string, string> | null = null;
  @State private renameSources: Map<string, string> = new Map();
  @State private expandedList: string[] = [];
  @State private showHidden: boolean = false;
  @State private changesOnly: boolean = false;
  @State private query: string = '';
  @State private searchGroups: FileHitGroup[] = [];
  @State private searchingText: boolean = false;
  @State private searchFailed: boolean = false;
  @State private searchTruncated: boolean = false;
  private searchVersion: number = 0;
  @State private previewPath: string = '';
  @State private previewLine: number = 0;
  @State private previewEditOnOpen: boolean = false;
  @State private previewOpen: boolean = false;
  private exporter?: HostFileExport;
  private exportBusy: boolean = false;
  @State private exportPercent: number = -1;
  @State private exportError: string = '';
  private exportPath: string = '';
  private exportAction: 'share' | 'save' = 'save';
  // Write dialog state
  @State private promptMode: 'none' | 'createFile' | 'createFolder' | 'rename' = 'none';
  @State private promptOpen: boolean = false;
  @State private promptTarget: string = '';
  @State private promptInput: string = '';
  // Clipboard for Cut / Copy / Paste
  @State private clipMode: 'none' | 'copy' | 'cut' = 'none';
  @State private clipPaths: string[] = [];
  // Two-stage delete confirmation
  @State private deleteTargets: string[] = [];
  @State private deletePermanent: boolean = false;
  @State private deleteConfirmOpen: boolean = false;
  onMentionPath?: (relPath: string) => void;
  @State private terminalOpen: boolean = false;
  private fileTerminal?: FileTerminalRequest;
  onOpenMediaPath?: (relPath: string) => void;

  private archive?: HostFileExport;
  @State private archiveBytes: number = -1;
  @State private archiveError: string = '';
  private editorExit: FileEditorExit = {};
  private projectRevision: number = 0;
  private reviewItems: FileDraftItem[] = [];
  @State private reviewOpen: boolean = false;

  aboutToAppear(): void {
    this.showHidden = loadStoredBooleanPref(APPEARANCE_KEY_FILES_HIDDEN, false);
    this.showIgnored = loadStoredBooleanPref(APPEARANCE_KEY_FILES_IGNORED, false);
    this.openProject();
  }

  private closeArchive(): void {
    this.archive?.close();
    this.archive = undefined;
    this.archiveBytes = -1;
    this.archiveError = '';
  }

  aboutToDisappear(): void {
    this.closeArchive();
    this.projectReady = false;
    this.stopFileWatch();
    this.projectRevision++;
    this.closeTerminal();
    this.closeExports();
    this.loadVersion++;
    this.resetReads();
  }

  private cacheRevision(): string {
    const cache = this.store.deviceCache;
    return cache ? JSON.stringify([this.store.workflowOwner(), cache.projectTreeRevision(this.hostId)]) : '';
  }

  private storeChanged(): void {
    if (!this.projectReady) return;
    if (this.draftRevision !== this.store.fileDraftRevision || this.treeRevision !== this.cacheRevision()) {
      this.showHidden = false;
      this.changesOnly = false;
      this.projectChanged();
      return;
    }
    const online = this.store.hostOnline(this.hostId);
    const connection = this.store.hostConnectionGeneration(this.hostId);
    const readable = this.canRead();
    const reconnect = this.online !== online || this.connection !== connection;
    if (!reconnect && this.readable === readable) return;
    this.readable = readable;
    this.online = online;
    this.connection = connection;
    this.readEpoch++;
    this.loadVersion++;
    clearTimeout(this.changeTimer);
    if (reconnect) this.stopFileWatch();
    if (!readable) {
      this.resetReads(true);
      if (!online) this.refreshRequested();
      return;
    }
    this.startFileWatch();
    if (reconnect || this.watchSupported || this.filesChanged || !this.hasListing) {
      this.refreshInPlace();
      if ((reconnect || this.searchingText) && this.contentSearch()) void this.runContentSearch(this.query);
    }
  }

  private canRead(): boolean {
    return this.projectReady && this.foreground && !this.inactive && !this.security.locked &&
      this.store.canReadProjectFiles(this.hostId);
  }

  private startFileWatch(): void {
    if (this.stopWatching || !this.readable || !this.projectPath || !this.hostId) return;
    this.stopWatching = this.store.watchProjectFiles(this.hostId, this.projectPath, (): void => {
      this.filesChanged = true;
      clearTimeout(this.changeTimer);
      if (this.canRead()) {
        this.changeTimer = setTimeout((): void => this.refreshInPlace(), 1000);
      }
    }, (): void => { this.watchSupported = true; });
  }

  private stopFileWatch(): void {
    clearTimeout(this.changeTimer);
    this.stopWatching?.();
    this.stopWatching = undefined;
  }

  private refreshInPlace(): void {
    if (!this.canRead() || this.draftRevision !== this.store.fileDraftRevision ||
      this.treeRevision !== this.cacheRevision()) return;
    clearTimeout(this.changeTimer);
    const changed = this.filesChanged;
    this.filesChanged = false;
    void this.reload(true);
    if (this.previewOpen && (changed || this.watchSupported || this.editorExit.needsRead?.())) {
      const epoch = this.readEpoch;
      const path = this.previewPath;
      this.editorExit.refresh?.(changed, (): boolean => epoch === this.readEpoch && this.previewOpen &&
        this.previewPath === path && this.canRead());
    }
  }

  private refreshRequested(): void {
    if (!this.projectReady) return;
    void this.reload();
    if (this.contentSearch()) void this.runContentSearch(this.query);
  }

  private projectChanged(): void {
    this.closeArchive();
    this.projectReady = false;
    this.stopFileWatch();
    const revision = ++this.projectRevision;
    this.closeTerminal();
    this.closeExports();
    this.loadVersion++;
    this.resetReads();
    this.list = { paths: [], truncated: false };
    this.hasListing = false;
    this.errorText = '';
    this.ignoredRoots.clear();
    this.expandedList = [];
    this.changesMap = null;
    this.renameSources = new Map();
    this.query = '';
    this.searchGroups = [];
    this.previewOpen = false;
    this.clipMode = 'none';
    this.clipPaths = [];
    this.promptOpen = false;
    this.deleteConfirmOpen = false;
    this.searchingText = false;
    this.searchFailed = false;
    this.searchTruncated = false;
    this.reviewOpen = false;
    this.reviewItems = [];
    // ArkUI updates hostId and projectPath one at a time. Never read a mixed pair.
    void Promise.resolve().then((): void => {
      if (this.projectRevision === revision) this.openProject();
    });
  }

  private openProject(): void {
    this.readEpoch++;
    this.editorExit = { canRead: (): boolean => this.canRead() };
    this.filesChanged = false;
    this.watchSupported = false;
    const drafts = fileDrafts(this.store).scope(this.hostId, this.projectPath);
    this.draftRevision = this.store.fileDraftRevision;
    this.treeRevision = this.cacheRevision();
    this.projectReady = true;
    this.connection = this.store.hostConnectionGeneration(this.hostId);
    this.readable = this.canRead();
    this.startFileWatch();
    drafts.detach();
    this.previewPath = drafts.activePath;
    this.previewLine = 0;
    this.previewEditOnOpen = this.previewPath.length > 0;
    this.previewOpen = this.previewEditOnOpen;
    void this.reload();
  }

  private closePreview(): void {
    if (this.editorExit.cancel !== undefined) {
      this.editorExit.cancel();
      return;
    }
    this.previewOpen = false;
    this.previewEditOnOpen = false;
  }

  private copy() {
    return gitFilesCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private rememberTree(): void {
    this.store.deviceCache?.saveProjectTree(this.hostId, this.store.workflowOwner(), this.projectPath,
      this.list, this.folderReads);
  }

  private showOfflineTree(): void {
    this.changesOnly = false;
    this.changesMap = null;
    this.renameSources = new Map();
    if (this.hasListing) return;
    const saved = this.store.deviceCache?.projectTree(this.hostId, this.store.workflowOwner(), this.projectPath);
    if (saved === undefined) return;
    this.list = saved.list;
    this.hasListing = true;
    this.folderReads = new Map(saved.reads);
    if (this.showIgnored) this.updateIgnoredRoots();
  }

  async reload(quiet: boolean = false): Promise<void> {
    const version = ++this.loadVersion;
    this.online = this.store.hostOnline(this.hostId);
    this.errorText = '';
    // Invalidate in-flight folder reads, retaining the last complete tree until a new root arrives.
    this.resetReads(true);
    if (this.hostId.length === 0 || this.projectPath.length === 0) {
      this.loading = false;
      return;
    }
    if (!this.online) {
      this.showOfflineTree();
      this.loading = false;
      return;
    }
    if (!this.canRead()) return;
    const keepTree = quiet && this.hasListing;
    this.loading = !keepTree;
    const current = (): boolean => version === this.loadVersion && this.canRead() &&
      this.draftRevision === this.store.fileDraftRevision && this.treeRevision === this.cacheRevision() &&
      this.connection === this.store.hostConnectionGeneration(this.hostId);
    try {
      const results = await Promise.all([
        this.store.listProjectFiles(this.hostId, this.projectPath, current),
        this.store.gitChangesDetailed(this.hostId, this.projectPath, current).catch((): GitChangedFileItem[] | null => null),
      ]);
      if (!current()) return;
      this.resetReads(keepTree && this.showIgnored);
      this.list = results[0];
      this.hasListing = true;
      this.rememberTree();
      if (this.showIgnored) {
        this.updateIgnoredRoots();
        this.loadOpenFolders(keepTree);
      }
      const changes = results[1];
      const sources = new Map<string, string>();
      if (changes === null) {
        this.changesMap = null;
      } else {
        const map = new Map<string, string>();
        for (const change of changes) {
          map.set(change.path, change.status);
          if (change.oldPath) sources.set(change.path, change.oldPath);
        }
        this.changesMap = map;
      }
      this.renameSources = sources;
    } catch (err) {
      if (!keepTree && current()) this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      if (version === this.loadVersion) this.loading = false;
    }
  }

  private contentSearch(): boolean {
    return this.query.startsWith('?') || this.query.startsWith('？');
  }

  private async runContentSearch(rawQuery: string, typing: boolean = false): Promise<void> {
    const project = this.projectPath;
    const host = this.hostId;
    const version = ++this.searchVersion;
    this.searchGroups = [];
    this.searchFailed = false;
    this.searchTruncated = false;
    this.searchingText = false;
    const q = rawQuery.slice(1).trim();
    if (!this.contentSearch() || q.length === 0 || !this.canRead()) return;
    const owner = this.store.fileDraftRevision;
    const revision = this.projectRevision;
    this.searchingText = true;
    if (typing) {
      await new Promise<void>((resolve) => { setTimeout(resolve, 250); });
      if (version !== this.searchVersion || revision !== this.projectRevision ||
        owner !== this.store.fileDraftRevision || rawQuery !== this.query || !this.canRead()) return;
    }
    const result = await this.store.searchProjectFiles(host, project, q).catch((): null => null);
    if (version !== this.searchVersion || revision !== this.projectRevision ||
      owner !== this.store.fileDraftRevision || host !== this.hostId ||
      project !== this.projectPath || rawQuery !== this.query || !this.canRead()) return;
    this.searchGroups = groupFileHits(result?.matches ?? [], q);
    this.searchTruncated = result?.truncated === true;
    this.searchFailed = result === null;
    this.searchingText = false;
  }

  private resetReads(keepLoaded: boolean = false): void {
    this.folderReads = keepLoaded ? new Map(this.folderReads) : new Map();
    this.folderErrors = new Map();
    this.loadingFolders = new Set();
  }

  private updateIgnoredRoots(): void {
    const roots = new Set<string>(this.list.ignoredFolders ?? []);
    // Expanding a tracked folder did not request a lazy read if it later becomes ignored.
    this.expandedList = this.expandedList.filter((path: string): boolean =>
      !roots.has(path) || this.ignoredRoots.has(path));
    this.ignoredRoots = roots;
  }

  private loadOpenFolders(refresh: boolean = false): void {
    if (!this.showIgnored || this.ignoredRoots.size === 0) return;
    for (const path of this.expandedList) {
      if (!this.folderErrors.has(path) && (!refresh || this.ignoredRoots.has(path))) void this.loadFolder(path, refresh);
    }
  }

  private async loadFolder(path: string, refresh: boolean = false): Promise<void> {
    if (!this.canRead() || !this.showIgnored || this.loadingFolders.has(path) || (!refresh && this.folderReads.has(path)) ||
      !this.expandedList.includes(path) || !isLazyIgnoredFolder(path, this.ignoredRoots, this.folderReads)) return;
    if (foldersAbove(path).some((parent: string): boolean => !this.expandedList.includes(parent))) return;
    const reads = this.folderReads;
    const host = this.hostId;
    const project = this.projectPath;
    this.loadingFolders.add(path);
    this.folderErrors.delete(path);
    try {
      const list = await this.store.listProjectFolder(host, project, path,
        (): boolean => reads === this.folderReads && this.canRead());
      if (reads !== this.folderReads || host !== this.hostId || project !== this.projectPath ||
        this.draftRevision !== this.store.fileDraftRevision || this.treeRevision !== this.cacheRevision() ||
        !this.canRead()) return;
      this.folderReads.set(path, list);
      this.rememberTree();
      for (const child of list.folders) {
        if (this.expandedList.includes(child)) void this.loadFolder(child, refresh);
      }
    } catch (err) {
      if (reads === this.folderReads && host === this.hostId && project === this.projectPath) {
        this.folderErrors.set(path, err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (reads === this.folderReads) this.loadingFolders.delete(path);
    }
  }

  private toggleHidden(): void {
    this.showHidden = !this.showHidden;
    writeAppearancePref(APPEARANCE_KEY_FILES_HIDDEN, this.showHidden);
  }

  private toggleIgnored(): void {
    this.showIgnored = !this.showIgnored;
    writeAppearancePref(APPEARANCE_KEY_FILES_IGNORED, this.showIgnored);
    if (this.showIgnored) {
      this.updateIgnoredRoots();
    } else {
      this.expandedList = this.expandedList.filter((path: string): boolean =>
        !isLazyIgnoredFolder(path, this.ignoredRoots, this.folderReads));
      this.ignoredRoots.clear();
      this.resetReads(true);
    }
  }

  private fileMenu(): MenuElement[] {
    const items: MenuElement[] = [];
    if (this.store.hostOnline(this.hostId)) {
      items.push({ value: this.copy().newFile, action: (): void => this.openCreatePrompt('createFile', '') });
      items.push({ value: this.copy().newFolder, action: (): void => this.openCreatePrompt('createFolder', '') });
      items.push({ value: this.zh() ? '刷新' : 'Refresh', action: (): void => { void this.reload(); } });
    }
    items.push({
      value: this.showHidden ? `✓ ${this.copy().showHidden}` : this.copy().showHidden,
      action: (): void => this.toggleHidden(),
    });
    if (this.list.ignored !== undefined || this.list.ignoredFolders !== undefined) {
      items.push({
        value: this.showIgnored ? `✓ ${projectFilesText(this.language).showIgnored}` : projectFilesText(this.language).showIgnored,
        action: (): void => this.toggleIgnored(),
      });
    }
    items.push({ value: this.copy().collapseAll, action: (): void => { this.expandedList = []; } });
    return items;
  }

  private toggleFolder(path: string): void {
    if (this.expandedList.includes(path)) {
      this.expandedList = this.expandedList.filter((p: string): boolean => p !== path);
    } else {
      this.expandedList = this.expandedList.concat([path]);
      this.loadOpenFolders();
    }
  }

  private expandAncestors(relPath: string): void {
    const dirs = foldersAbove(relPath);
    const next = this.expandedList.slice();
    for (let i = 0; i < dirs.length; i++) {
      if (!next.includes(dirs[i])) next.push(dirs[i]);
    }
    this.expandedList = next;
  }

  private openCreatePrompt(kind: 'createFile' | 'createFolder', baseFolder: string): void {
    this.promptMode = kind;
    this.promptTarget = baseFolder;
    this.promptInput = baseFolder.length > 0 ? `${baseFolder}/` : '';
    this.promptOpen = true;
  }

  private openRenamePrompt(path: string): void {
    this.promptMode = 'rename';
    this.promptTarget = path;
    this.promptInput = path;
    this.promptOpen = true;
  }

  private async confirmDrafts(items: FileDraftItem[]): Promise<boolean> {
    const revision = this.projectRevision;
    const owner = this.store.fileDraftRevision;
    const current = (): boolean => revision === this.projectRevision && owner === this.store.fileDraftRevision;
    const confirmed = await confirmFileDrafts(this.getUIContext(), this.language, this.palette, items, (): void => {
      if (!current()) return;
      this.promptOpen = false;
      this.deleteConfirmOpen = false;
      this.reviewItems = items;
      this.reviewOpen = true;
    });
    return confirmed && current();
  }

  @Builder
  private ReviewSheet() {
    FileDraftReview({ store: this.store, palette: this.palette, language: this.language, items: this.reviewItems,
      onClose: (): void => { this.reviewOpen = false; },
    });
  }

  private async submitPrompt(): Promise<void> {
    const nextPath = this.promptInput.trim();
    if (!isValidProjectRelativePath(nextPath) || this.busy) {
      this.store.showToast(this.copy().invalidName);
      return;
    }
    this.busy = true;
    try {
      if (this.promptMode === 'createFile' || this.promptMode === 'createFolder') {
        const isFile = this.promptMode === 'createFile';
        await this.store.filesCreate(this.hostId, this.projectPath, nextPath, isFile ? 'file' : 'folder');
        this.expandAncestors(nextPath);
        this.store.showToast(this.zh() ? '已创建' : 'Created');
        this.promptOpen = false;
        await this.reload();
        if (isFile && mediaKindOfPath(nextPath) === null) {
          this.previewPath = nextPath;
          this.previewLine = 0;
          this.previewEditOnOpen = true;
          this.previewOpen = true;
        }
        return;
      } else if (this.promptMode === 'rename' && nextPath !== this.promptTarget) {
        if (!await this.store.filesRename(this.hostId, this.projectPath, this.promptTarget, nextPath,
          (items: FileDraftItem[]): Promise<boolean> => this.confirmDrafts(items))) return;
        this.expandAncestors(nextPath);
        this.store.showToast(this.zh() ? '已重命名' : 'Renamed');
      }
      this.promptOpen = false;
      await this.reload();
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'conflict') {
        this.store.showToast(this.copy().alreadyExists);
      } else {
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.busy = false;
    }
  }

  private async duplicateItem(path: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.store.filesCopy(this.hostId, this.projectPath, [path], parentFolderOf(path));
      this.store.showToast(this.zh() ? '已创建副本' : 'Duplicated');
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private async pasteInto(targetFolder: string): Promise<void> {
    if (this.clipMode === 'none' || this.clipPaths.length === 0 || this.busy) return;
    const sources = outermostPaths(this.clipPaths);
    const revision = this.projectRevision;
    this.busy = true;
    try {
      if (this.clipMode === 'copy') {
        await this.store.filesCopy(this.hostId, this.projectPath, sources, targetFolder);
      } else {
        for (let i = 0; i < sources.length; i++) {
          const src = sources[i];
          const leaf = src.split('/').pop() ?? src;
          const dest = targetFolder.length > 0 ? `${targetFolder}/${leaf}` : leaf;
          if (dest !== src) {
            if (revision !== this.projectRevision || !await this.store.filesRename(this.hostId, this.projectPath, src, dest,
              (items: FileDraftItem[]): Promise<boolean> => this.confirmDrafts(items))) return;
          }
        }
        this.clipMode = 'none';
        this.clipPaths = [];
      }
      if (targetFolder.length > 0) this.expandAncestors(targetFolder + '/_');
      this.store.showToast(this.zh() ? '已粘贴' : 'Pasted');
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private askDelete(paths: string[]): void {
    this.deleteTargets = outermostPaths(paths);
    this.deletePermanent = false;
    this.deleteConfirmOpen = true;
  }

  private async confirmDelete(): Promise<void> {
    if (this.deleteTargets.length === 0 || this.busy) return;
    const targets = this.deleteTargets.slice();
    const permanent = this.deletePermanent;
    this.busy = true;
    try {
      if (!await this.store.filesDelete(this.hostId, this.projectPath, targets, permanent,
        (items: FileDraftItem[]): Promise<boolean> => this.confirmDrafts(items))) return;
      this.deleteConfirmOpen = false;
      this.deleteTargets = [];
      this.store.showToast(this.zh() ? '已删除' : 'Deleted');
      await this.reload();
    } catch (err) {
      if (!permanent && (isTrashUnavailableError(err) || (err instanceof HostCallError && err.code === 'unavailable'))) {
        // Stage 2 fallback: host has no trash -> re-confirm permanent delete!
        this.deletePermanent = true;
      } else {
        this.deleteConfirmOpen = false;
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.busy = false;
    }
  }

  private copyString(value: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value);
      void pasteboard.getSystemPasteboard().setData(data);
      this.store.showToast(this.zh() ? '已复制' : 'Copied');
    } catch {
      // Ignore pasteboard unavailability in preview/test environments.
    }
  }

  private statusLetter(status: string): string {
    if (status === 'added') return 'A';
    if (status === 'untracked') return 'U';
    if (status === 'deleted') return 'D';
    if (status === 'renamed') return 'R';
    if (status === 'copied') return 'C';
    if (status === 'conflicted') return '!';
    return 'M';
  }

  private statusColor(status: string): string {
    if (status === 'added' || status === 'untracked' || status === 'copied') return this.palette.added;
    if (status === 'deleted' || status === 'conflicted') return this.palette.removed;
    return this.palette.warning;
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.zh() ? '这台电脑' : 'this computer');
  }

  private closeExports(): void {
    this.exporter?.close();
    this.exporter = undefined;
    this.exportBusy = false;
    this.exportPercent = -1;
    this.exportError = '';
  }

  private async exportRow(row: FileTreeRow, revision: number, action: 'share' | 'save'): Promise<void> {
    if (this.exportBusy || !this.projectReady || revision !== this.projectRevision ||
      !this.store.hostOnline(this.hostId) || this.changesMap?.get(row.path) === 'deleted') return;
    const host = this.hostId;
    const project = this.projectPath;
    const exporter = this.exporter ?? new HostFileExport();
    this.exporter = exporter;
    const current = (): boolean => this.exporter === exporter && this.projectRevision === revision &&
      this.hostId === host && this.projectPath === project;
    this.exportBusy = true;
    this.exportError = '';
    this.exportPath = row.path;
    this.exportAction = action;
    try {
      const guard = this.store.hostWriteGuard(host);
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const error = await exporter.run(context, row.name, action, (): boolean => current() && guard(),
        (percent: number): void => { if (current()) this.exportPercent = percent; },
        async (task: HostFileDownload, sink: HostFileSink): Promise<boolean> => {
          await task.receive(this.store.requireHostClient(host), row.path, project, sink);
          return true;
        });
      if (current()) this.exportError = error;
    } catch {
      if (current()) this.exportError = 'offline';
    } finally {
      if (current()) {
        this.exportBusy = false;
        this.exportPercent = -1;
      }
    }
  }

  // Look the file up again: its folder may be collapsed or filtered out by now, or the file gone.
  private retryRow(): FileTreeRow | undefined {
    if (this.exportError !== 'fileChanged' || !this.store.hostOnline(this.hostId)) return undefined;
    return buildFileTreeRows(this.list.paths, new Set<string>(foldersAbove(this.exportPath)), true,
      this.changesMap ?? new Map<string, string>(), false, '', this.list.folders, this.ignoredTree())
      .find((row: FileTreeRow): boolean => row.path === this.exportPath && !row.folder && row.gitStatus !== 'deleted');
  }

  private retryExport(): void {
    const row = this.retryRow();
    if (row) void this.exportRow(row, this.projectRevision, this.exportAction);
  }

  private async saveFolder(path: string, revision: number): Promise<void> {
    if (!this.projectReady || this.projectRevision !== revision || this.archive || this.busy ||
      !this.store.hostOnline(this.hostId)) return;
    const host = this.hostId;
    const project = this.projectPath;
    const archive = new HostFileExport();
    this.archive = archive;
    this.archiveError = '';
    const current = (): boolean => this.archive === archive && this.projectRevision === revision &&
      this.hostId === host && this.projectPath === project && this.draftRevision === this.store.fileDraftRevision;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const error = await archive.saveFolder(context, this.store, host, path, project, current,
        (bytes: number): void => { if (current()) this.archiveBytes = bytes; });
      if (current()) this.archiveError = error;
    } finally {
      if (this.archive === archive) {
        this.archive = undefined;
        this.archiveBytes = -1;
      }
    }
  }

  private canOpenTerminal(): boolean {
    return this.store.hostOnline(this.hostId) && this.store.hostById(this.hostId)?.terminalAllowed === true &&
      (!this.sessionId.includes('/') || this.sessionId.startsWith(this.hostId + '/'));
  }

  private closeTerminal(): void {
    this.terminalOpen = false;
    this.fileTerminal = undefined;
  }

  private openTerminal(folder: string, revision: number, session: string): void {
    if (!this.projectReady || this.terminalOpen || revision !== this.projectRevision ||
      session !== this.sessionId || !this.canOpenTerminal()) return;
    const host = this.hostId;
    const project = this.projectPath;
    let guard: () => boolean;
    try {
      guard = this.store.hostWriteGuard(host);
    } catch {
      this.store.showToast(terminalPageText(this.language).notSent);
      return;
    }
    const request: FileTerminalRequest = {
      folder,
      started: false,
      current: (): boolean => this.terminalOpen && this.fileTerminal === request && this.sessionId === session &&
        this.hostId === host && this.projectPath === project && this.canOpenTerminal() && guard(),
    };
    this.fileTerminal = request;
    this.terminalOpen = true;
  }

  private rowMenu(row: FileTreeRow): MenuElement[] {
    const items: MenuElement[] = [];
    const revision = this.projectRevision;
    const folder = row.folder ? row.path : parentFolderOf(row.path);
    const online = this.store.hostOnline(this.hostId);
    if (online) {
      items.push({ value: this.copy().newFile, action: (): void => this.openCreatePrompt('createFile', folder) });
      items.push({ value: this.copy().newFolder, action: (): void => this.openCreatePrompt('createFolder', folder) });
    }
    items.push({
      value: this.copy().copyPath,
      action: (): void => this.copyString(`${this.projectPath.replace(/[\\/]+$/, '')}/${row.path}`),
    });
    items.push({ value: this.copy().copyRelativePath, action: (): void => this.copyString(row.path) });
    if (this.onMentionPath !== undefined) {
      items.push({ value: this.copy().mentionInChat, action: (): void => { this.onMentionPath?.(row.path); } });
    }
    if (!online) return items;
    const validPath = isValidProjectRelativePath(row.path) && row.path !== '~' && !/^(?:[A-Za-z]:|~[\\/])/.test(row.path);
    if (row.folder && validPath) {
      items.push({ value: projectFilesText(this.language).downloadZip,
        action: (): void => { void this.saveFolder(row.path, revision); } });
    }
    if (validPath && this.canOpenTerminal()) {
      const session = this.sessionId;
      items.push({
        value: projectFilesText(this.language).openInTerminal,
        action: (): void => this.openTerminal(folder, revision, session),
      });
    }
    if (validPath && !row.folder && row.gitStatus !== 'deleted') {
      const words = hostFilesCopy(this.language);
      items.push({ value: words.hostShare + '…', action: (): void => { void this.exportRow(row, revision, 'share'); } });
      items.push({ value: words.hostDownload, action: (): void => { void this.exportRow(row, revision, 'save'); } });
    }
    items.push({ value: this.copy().rename, action: (): void => this.openRenamePrompt(row.path) });
    items.push({ value: this.copy().duplicate, action: (): void => { void this.duplicateItem(row.path); } });
    items.push({ value: this.copy().cut, action: (): void => { this.clipMode = 'cut'; this.clipPaths = [row.path]; } });
    items.push({ value: this.copy().copy, action: (): void => { this.clipMode = 'copy'; this.clipPaths = [row.path]; } });
    if (row.folder && this.clipMode !== 'none' && this.clipPaths.length > 0) {
      items.push({ value: this.copy().paste, action: (): void => { void this.pasteInto(row.path); } });
    }
    items.push({ value: this.copy().deleteAction, action: (): void => this.askDelete([row.path]) });
    return items;
  }

  private ignoredTree(): IgnoredFileTree | undefined {
    return this.showIgnored && (this.list.ignored !== undefined || this.list.ignoredFolders !== undefined) ? {
      files: this.list.ignored ?? [], folders: this.list.ignoredFolders ?? [], reads: this.folderReads,
    } : undefined;
  }

  private visibleRows(): FileTreeRow[] {
    return buildFileTreeRows(
      this.list.paths,
      new Set<string>(this.expandedList),
      this.showHidden,
      this.changesMap ?? new Map<string, string>(),
      this.changesOnly && !this.query.trim(),
      this.contentSearch() ? '' : this.query,
      this.list.folders,
      this.ignoredTree(),
    );
  }

  @Builder
  private TerminalSheet() {
    if (this.terminalOpen && this.fileTerminal !== undefined) {
      SurfacesPage({
        store: this.store,
        hostId: this.hostId,
        sessionId: this.sessionId,
        projectPath: this.projectPath,
        terminalOnly: true,
        initialFocus: 'terminal',
        fileTerminal: this.fileTerminal,
        palette: this.palette,
        language: this.language,
        isDark: this.isDark,
        onClose: (): void => this.closeTerminal(),
      });
    }
  }

  @Builder
  private FilePreviewBuilder() {
    ForEach([JSON.stringify([this.store.fileDraftRevision, this.hostId, this.projectPath, this.previewPath])], (_key: string) => {
      FilePreviewPage({
        store: this.store,
        hostId: this.hostId,
        projectPath: this.projectPath,
        relativePath: this.previewPath,
        focusLine: this.previewLine,
        gitStatus: this.changesMap?.get(this.previewPath) ?? '',
        oldPath: this.renameSources.get(this.previewPath) ?? '',
        editOnOpen: this.previewEditOnOpen,
        palette: this.palette,
        language: this.language,
        isDark: this.isDark,
        exit: this.editorExit,
        onClose: (): void => this.closePreview(),
        onSaved: (): void => {
          void this.reload();
        },
      });
    }, (key: string): string => key);
  }

  @Builder
  private PromptDialogSheet() {
    Column({ space: 14 }) {
      Text(this.promptMode === 'createFile'
        ? this.copy().newFile
        : this.promptMode === 'createFolder'
          ? this.copy().newFolder
          : this.copy().rename)
        .fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      TextInput({
        text: this.promptInput,
        placeholder: this.promptMode === 'createFolder' ? this.copy().newFolderPlaceholder : this.copy().newFilePlaceholder,
      })
        .placeholderColor(this.palette.faint)
        .fontSize(14).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).borderRadius(12).padding(12)
        .onChange((val: string): void => { this.promptInput = val; });
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .height(40).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick((): void => { this.promptOpen = false; });
        Button(this.promptMode === 'rename' ? this.copy().save : this.copy().create)
          .height(40).layoutWeight(1).fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .enabled(!this.busy && isValidProjectRelativePath(this.promptInput))
          .onClick((): void => { void this.submitPrompt(); });
      }.width('100%');
    }
    .padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private DeleteConfirmSheet() {
    Column({ space: 14 }) {
      Text(this.deletePermanent
        ? (this.deleteTargets.length === 1
          ? (this.zh() ? `永久删除“${this.deleteTargets[0]}”？` : `Delete “${this.deleteTargets[0]}” for good?`)
          : (this.zh() ? `永久删除这 ${this.deleteTargets.length} 项？` : `Delete ${this.deleteTargets.length} items for good?`))
        : (this.deleteTargets.length === 1
          ? (this.zh() ? `删除“${this.deleteTargets[0]}”？` : `Delete “${this.deleteTargets[0]}”?`)
          : (this.zh() ? `删除这 ${this.deleteTargets.length} 项？` : `Delete ${this.deleteTargets.length} items?`)))
        .fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      Text(this.deletePermanent
        ? (this.zh()
          ? `${this.hostName()} 上无法放进废纸篓，删除后无法撤销。`
          : `It couldn't go to the trash on ${this.hostName()}, so this can't be undone.`)
        : this.copy().trashHint)
        .fontSize(13.5).fontColor(this.palette.ink2).width('100%');
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .height(40).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick((): void => { this.deleteConfirmOpen = false; });
        Button(this.deletePermanent ? this.copy().deleteForGood : this.copy().moveToTrash)
          .height(40).layoutWeight(1).fontWeight(600).fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong).borderRadius(12)
          .enabled(!this.busy)
          .onClick((): void => { void this.confirmDelete(); });
      }.width('100%');
    }
    .padding(20).width('100%').backgroundColor(this.palette.card);
  }

  private canRevealIgnored(): boolean {
    return !this.showIgnored && ((this.list.ignoredFolders?.length ?? 0) > 0 || (this.list.ignored?.length ?? 0) > 0);
  }

  private canRevealHidden(): boolean {
    return !this.showHidden && (this.list.paths.length > 0 || (this.list.folders?.length ?? 0) > 0 ||
      (this.showIgnored && ((this.list.ignoredFolders?.length ?? 0) > 0 || (this.list.ignored?.length ?? 0) > 0)));
  }

  @Builder
  private EmptyTree() {
    Column({ space: 10 }) {
      if (this.query.trim().length > 0) {
        Text(projectFilesText(this.language).noNames).fontColor(this.palette.ink2);
      } else if (this.changesOnly) {
        if (this.changesMap === null) {
          Text(projectFilesText(this.language).changesFailed).fontColor(this.palette.ink2);
          Button(projectFilesText(this.language).retry).constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(36)).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).enabled(this.store.hostOnline(this.hostId)).onClick((): void => { void this.reload(); });
        } else if (this.changesMap.size === 0) {
          Text(this.copy().noUncommitted).fontColor(this.palette.ink2);
        } else {
          Text(projectFilesText(this.language).noNames).fontColor(this.palette.ink2);
        }
      } else if (!this.canRevealIgnored() && !this.canRevealHidden()) {
        Text(projectFilesText(this.language).empty).fontColor(this.palette.ink2);
      }
      if (!this.query.trim() && !this.changesOnly && this.canRevealIgnored()) {
        Button(projectFilesText(this.language).ignored)
          .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
          .onClick((): void => this.toggleIgnored());
      }
      if (!this.query.trim() && !this.changesOnly && this.canRevealHidden()) {
        Button(projectFilesText(this.language).hidden)
          .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
          .onClick((): void => this.toggleHidden());
      }
    }
    .width('100%').padding(22);
  }

  @Builder
  private Tree($$: FileTreeView) {
    List({ space: 2 }) {
      if ($$.rows.length === 0) {
        ListItem() { this.EmptyTree(); }
      }
      ForEach($$.rows, (row: FileTreeRow) => {
        ListItem() {
          Row({ space: 8 }) {
            YuyuIcon({
              icon: row.folder ? 'folder' : 'file',
              iconSize: 15,
              tint: row.ignored ? this.palette.faint : (row.folder ? this.palette.folder : this.palette.ink3),
            });
            if (row.matchRanges !== undefined) {
              Column({ space: 2 }) {
                Text() {
                  ForEach(fileMatchSpans(row.name, row.matchRanges, row.path.length - row.name.length), (part: HighlightSpan) => {
                    Span(part.text).fontWeight(part.matched ? 600 : 400)
                      .textBackgroundStyle({ color: part.matched ? this.palette.searchMark : Color.Transparent });
                  });
                }
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(row.ignored ? this.palette.ink3 : this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                if (row.path !== row.name) {
                  Text() {
                    ForEach(fileMatchSpans(parentFolderOf(row.path), row.matchRanges), (part: HighlightSpan) => {
                      Span(part.text).textBackgroundStyle({ color: part.matched ? this.palette.searchMark : Color.Transparent });
                    });
                  }
                  .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.START);
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            } else {
              Text(row.name)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(row.ignored ? this.palette.ink3 : this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            if (row.folder && row.changed) {
              Column().width(6).height(6).borderRadius(3).backgroundColor(this.palette.warning);
            } else if (!row.folder && this.changesMap?.has(row.path)) {
              Text(this.statusLetter(this.changesMap?.get(row.path) ?? 'modified'))
                .fontSize(11)
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(600)
                .fontColor(this.statusColor(this.changesMap?.get(row.path) ?? 'modified'));
            }
            Text('•••')
              .fontSize(13).fontColor(this.palette.faint).padding({ left: 6, right: 4 })
              .bindMenu(this.rowMenu(row));
          }
          .width('100%')
          .padding({ left: 12 + row.depth * 16, right: 10, top: 8, bottom: 8 })
          .borderRadius(8)
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            if (row.folder) {
              this.toggleFolder(row.path);
            } else if (mediaKindOfPath(row.path) !== null && this.onOpenMediaPath !== undefined) {
              this.onOpenMediaPath(row.path);
            } else {
              this.previewPath = row.path;
              this.previewLine = 0;
              this.previewEditOnOpen = false;
              this.previewOpen = true;
            }
          });
        }
        if (row.folder && row.expanded && (this.folderErrors.has(row.path) ||
          this.loadingFolders.has(row.path) || this.folderReads.get(row.path)?.truncated)) {
          ListItem() {
            Row({ space: 8 }) {
              if (this.folderErrors.has(row.path)) {
                Text(this.folderErrors.get(row.path) ?? '').fontSize(12).fontColor(this.palette.danger).layoutWeight(1);
                Button(projectFilesText(this.language).retry).fontSize(12).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                  .enabled(this.store.hostOnline(this.hostId))
                  .onClick((): void => { void this.loadFolder(row.path); });
              } else if (this.loadingFolders.has(row.path)) {
                TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 14 });
              } else {
                Text(projectFilesText(this.language).partialList).fontSize(12).fontColor(this.palette.ink3);
              }
            }.width('100%').padding({ left: 28 + row.depth * 16, right: 10, bottom: 6 });
          }
        }
      }, (row: FileTreeRow): string =>
        JSON.stringify([row.path, row.folder, row.expanded, row.changed, row.gitStatus, row.ignored, row.depth,
          this.query, this.projectRevision, this.sessionId, this.store.hostOnline(this.hostId), this.canOpenTerminal()]));
    }.layoutWeight(1).width('100%').padding({ left: 6, right: 6, top: 4, bottom: 16 });
  }

  @Builder
  private SearchResults() {
    List({ space: 4 }) {
      ForEach(this.searchGroups, (group: FileHitGroup) => {
        ListItemGroup() {
          ListItem() {
            Row({ space: 7 }) {
              YuyuIcon({ icon: 'file', iconSize: 15, tint: this.palette.ink3 });
              Text(group.name).fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(500)
                .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: group.folder ? '55%' : '80%' });
              Text(group.folder).fontSize(12).fontColor(this.palette.ink3).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.START);
              Text(String(group.hits.length)).fontSize(12).fontColor(this.palette.ink2);
            }.width('100%').padding({ top: 10, bottom: 6 });
          }
          ForEach(group.hits, (hit: FileHit) => {
            ListItem() {
              Row({ space: 10 }) {
                Text(String(hit.line)).fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3)
                  .constraintSize({ minWidth: 24 }).textAlign(TextAlign.End);
                Text() {
                  ForEach(hit.spans, (part: HighlightSpan) => {
                    Span(part.text).fontColor(part.matched ? this.palette.ink : this.palette.ink2)
                      .textBackgroundStyle({ color: part.matched ? this.palette.searchMark : Color.Transparent });
                  });
                }
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
                .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .width('100%').padding({ top: 7, bottom: 7 })
              .onClick((): void => {
                this.previewPath = group.path;
                this.previewLine = hit.line;
                this.previewEditOnOpen = false;
                this.previewOpen = true;
              });
            }
          }, (hit: FileHit, index: number): string => `${hit.line}:${index}`);
        }
      }, (group: FileHitGroup): string => `${this.searchVersion}:${group.path}`);
    }.layoutWeight(1).width('100%').padding(12);
  }

  build() {
    Column({ space: 0 }) {
      if (this.archiveBytes >= 0) {
        Row({ space: 12 }) {
          Text(hostFilesCopy(this.language).hostPacking + ' ' + formatDiskBytes(this.archiveBytes))
            .fontSize(14).fontColor(this.palette.ink).layoutWeight(1);
          Button(this.copy().cancel).constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(36)).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).onClick((): void => this.archive?.cancel());
        }.width('100%').padding({ left: 14, right: 14, top: 8 });
      } else if (this.archiveError) {
        Text(fileExportError(this.language, this.archiveError)).fontSize(14)
          .fontColor(this.palette.dangerStrong).width('100%').padding(10);
      }
      // Search & actions bar
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          TextInput({ text: this.query, placeholder: this.store.hostOnline(this.hostId)
            ? this.copy().searchFilesPlaceholder : projectFilesText(this.language).filterLoaded })
            .placeholderColor(this.palette.faint)
            .fontSize(13.5).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .borderRadius(10).padding({ left: 10, right: 10, top: 8, bottom: 8 }).layoutWeight(1)
            .onChange((v: string): void => {
              this.query = v;
              void this.runContentSearch(v, true);
            });

          Row() { YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.control }); }
            .width(34).height(34).borderRadius(10).backgroundColor(this.palette.controlTint)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.copy().newFile)
            .bindMenu(this.fileMenu());
        }.width('100%');

        if (this.query.trim().length === 0 && this.store.hostOnline(this.hostId)) {
          Row({ space: 8 }) {
            Text(this.copy().allFiles)
              .fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(!this.changesOnly ? this.palette.onFill : this.palette.ink2)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 }).borderRadius(999)
              .backgroundColor(!this.changesOnly ? this.palette.inkFill : this.palette.subtle)
              .onClick((): void => { this.changesOnly = false; });
            Text(this.changesMap === null ? this.copy().changesFilter : `${this.copy().changesFilter} (${this.changesMap.size})`)
              .fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(this.changesOnly ? this.palette.onFill : this.palette.ink2)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 }).borderRadius(999)
              .backgroundColor(this.changesOnly ? this.palette.inkFill : this.palette.subtle)
              .onClick((): void => { this.changesOnly = true; });
            if (this.store.hostOnline(this.hostId) && this.clipMode !== 'none' && this.clipPaths.length > 0) {
              Text(this.copy().paste)
                .fontSize(12).fontWeight(600).fontColor(this.palette.control)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 }).borderRadius(999)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => { void this.pasteInto(''); });
            }
          }.width('100%');
        }
      }
      .width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 });

      Divider().color(this.palette.lineSubtle);

      if (this.exportPercent >= 0) {
        Row({ space: 12 }) {
          Text(hostFilesCopy(this.language).hostDownloading + ' ' + this.exportPercent + '%')
            .fontSize(14).fontColor(this.palette.ink).layoutWeight(1);
          Button(this.copy().cancel).constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12, top: 6, bottom: 6 }).responseRegion(minTouchRegion(36)).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).onClick((): void => this.exporter?.cancel());
        }.width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 });
      } else if (this.exportError) {
        Row({ space: 12 }) {
          Text(fileExportError(this.language, this.exportError))
            .fontColor(this.palette.dangerStrong).fontSize(14).layoutWeight(1);
          if (this.retryRow() !== undefined) {
            Button(projectFilesText(this.language).retry).constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .responseRegion(minTouchRegion(36)).fontSize(14).fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint).onClick((): void => this.retryExport());
          }
        }.width('100%').padding(12);
      }
      if (!this.store.hostOnline(this.hostId) && this.hasListing && !this.contentSearch()) {
        Text(projectFilesText(this.language).offlineCache).fontSize(13).fontColor(this.palette.ink2).padding(10);
      }
      if (this.hasListing && this.errorText.length > 0 && !this.loading && !this.contentSearch()) {
        Row({ space: 12 }) {
          Text(this.errorText).fontColor(this.palette.dangerStrong).fontSize(14).layoutWeight(1);
          Button(projectFilesText(this.language).retry).constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(36)).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).enabled(this.store.hostOnline(this.hostId)).onClick((): void => { void this.reload(); });
        }.width('100%').padding(12);
      }
      if (this.list.truncated && !this.loading && !this.contentSearch()) {
        Text(projectFilesText(this.language).partialList).fontSize(12).fontColor(this.palette.ink3).padding(6);
      }
      if (!this.store.hostOnline(this.hostId) && (this.contentSearch() || !this.hasListing)) {
        Column() {
          Text(this.contentSearch() ? projectFilesText(this.language).offlineSearch
            : projectFilesText(this.language).offlineEmpty).fontSize(13.5).fontColor(this.palette.ink2);
        }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center).padding(20);
      } else if (this.loading && !this.contentSearch()) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (!this.hasListing && this.errorText.length > 0 && !this.contentSearch()) {
        Column({ space: 8 }) {
          Text(this.errorText).fontSize(13.5).fontColor(this.palette.danger);
          Button(projectFilesText(this.language).retry).constraintSize({ minHeight: 36 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .responseRegion(minTouchRegion(36)).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).onClick((): void => { void this.reload(); });
        }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center).padding(20);
      } else if (this.contentSearch()) {
        if (this.searchingText) {
          Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 18 }); }
            .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
        } else if (this.searchFailed || this.searchGroups.length === 0) {
          Column({ space: 8 }) {
            if (this.searchFailed) {
              Text(projectFilesText(this.language).searchFailed).fontColor(this.palette.ink2);
              Button(projectFilesText(this.language).retry).height(34)
                .onClick((): void => { void this.runContentSearch(this.query); });
            } else {
              Text(this.query.slice(1).trim().length === 0 ? projectFilesText(this.language).searchHint
                : projectFilesText(this.language).noMatches).fontColor(this.palette.ink2);
            }
          }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center).padding(20);
        } else {
          if (this.searchTruncated) {
            Text(projectFilesText(this.language).partialSearch).fontSize(12).fontColor(this.palette.ink3).padding(6);
          }
          this.SearchResults();
        }
      } else {
        this.Tree({ rows: this.visibleRows() });
      }
      Column().width(0).height(0).bindSheet($$this.terminalOpen, this.TerminalSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.LARGE, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.reviewOpen, this.ReviewSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.LARGE, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.previewOpen, this.FilePreviewBuilder, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.LARGE, showClose: false,
        onWillDismiss: (action: DismissSheetAction): void => {
          if (this.editorExit.cancel !== undefined) this.editorExit.cancel();
          else action.dismiss();
        },
      });
      Column().width(0).height(0).bindSheet($$this.promptOpen, this.PromptDialogSheet, { height: SheetSize.MEDIUM,
        onWillAppear: (): void => backSteps.notifyCover(), showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.deleteConfirmOpen, this.DeleteConfirmSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.FIT_CONTENT, showClose: false,
      });
    }
    .width('100%').height('100%');
  }
}
