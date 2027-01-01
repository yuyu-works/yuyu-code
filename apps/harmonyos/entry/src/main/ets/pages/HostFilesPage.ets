import { common } from '@kit.AbilityKit';
import type { HostFolderCrumb, HostFsEntry, HostFsRoot } from '@yuyu/kit';
import { isValidNewFolderName } from '@yuyu/kit';
import { copyPlainText } from '../components/BotV2Parts';
import { PageTitleBar } from '../components/PageTitleBar';
import { YuyuIcon } from '../components/YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { fileExportError, hostFilesCopy } from '../yuyu/YuyuHostFilesText';
import type { AppStore } from '../state/AppStore';
import type { HostFileAction } from '../state/HostFileTransfer';
import { HostFileExport, pickHostUpload } from '../state/HostFileTransfer';
import { HostFilesState } from '../state/HostFilesState';
import type { FileEditorIO, FileQuestion, HostFileDownload, HostFileSink, HostUpload } from '../state/HostFilesState';
import type { HostFileContent } from '../state/LiveSessions';
import { gitFilesCopy, GitFilesCopy } from '../theme/GitFilesStrings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { minTouchRegion } from '../theme/TouchRegion';
import { scaledFont } from '../theme/Typography';
import type { FileDraftItem } from '../state/FileDrafts';
import { confirmFileDrafts, FileDraftReview, FileEditorPage } from './FileEditorPage';

class HostFileRows implements IDataSource {
  private items: HostFsEntry[] = [];
  private listeners: Set<DataChangeListener> = new Set();
  revision: number = 0;

  replace(items: HostFsEntry[]): void {
    if (items === this.items) return;
    this.items = items;
    this.revision++;
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
  }

  totalCount(): number { return this.items.length; }
  getData(index: number): HostFsEntry { return this.items[index]; }
  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.add(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners.delete(listener); }
}

function directory(entry: HostFsEntry): boolean {
  return entry.kind === 'dir' || entry.targetKind === 'dir';
}

function fileSize(size: number): string {
  if (size < 1024) return size + ' B';
  if (size < 1048576) return (size / 1024).toFixed(1) + ' KB';
  return (size / 1048576).toFixed(1) + ' MB';
}

interface ErrorWithCode {
  code?: string;
}

@Component
export struct HostFilesPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink @Watch('draftOwnerChanged') store: AppStore;
  private draftRevision: number = 0;
  @Prop @Watch('openHost') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onNewSession: (hostId: string, path: string) => void = () => {};

  private rows: HostFileRows = new HostFileRows();
  private files?: HostFilesState;
  @State private filter: string = '';
  private filteredPath: string = '';
  private firstIndex: number = 0;
  private selected: HostFsEntry | null = null;
  private access?: FileEditorIO;
  private content?: HostFileContent;
  @State private revision: number = 0;
  @State private naming: boolean = false;
  private reviewItems: FileDraftItem[] = [];
  @State private reviewOpen: boolean = false;
  @State private draft: string = '';
  @State private editing: boolean = false;
  @State private reading: boolean = false;
  @State private progressValue: number = -1;
  @State private packing: boolean = false;
  private exporter?: HostFileExport;
  private retryAction?: () => void;
  @State private localError: string = '';

  aboutToAppear(): void { this.openHost(); }

  private closeExports(): void {
    this.retryAction = undefined;
    this.exporter?.close();
    this.exporter = undefined;
    this.progressValue = -1;
  }

  aboutToDisappear(): void {
    this.closeExports();
    this.files?.close();
    this.files = undefined;
  }

  private draftOwnerChanged(): void {
    if (this.draftRevision !== this.store.fileDraftRevision) this.openHost();
  }

  private openHost(): void {
    this.draftRevision = this.store.fileDraftRevision;
    this.reviewOpen = false;
    this.reviewItems = [];
    this.closeExports();
    this.localError = '';
    this.reading = false;
    this.naming = false;
    this.files?.close();
    this.editing = false;
    this.selected = null;
    this.access = undefined;
    this.content = undefined;
    const files = new HostFilesState(this.store, this.hostId, (): void => {
      if (files !== this.files) return;
      if (files.loading) {
        this.closeExports();
        this.naming = false;
        this.localError = '';
        this.reading = false;
      }
      if (this.filteredPath !== files.path) {
        this.firstIndex = 0;
        this.filteredPath = files.path;
        this.filter = '';
      }
      this.filterRows(files);
      this.revision++;
    });
    this.files = files;
    this.filteredPath = files.path;
    this.filter = files.returnPosition?.filter ?? '';
    this.firstIndex = files.returnPosition?.firstIndex ?? 0;
    const draft = files.draft;
    if (draft?.entry !== undefined && files.reviewingDraft) {
      this.reviewItems = [{ path: draft.entry.path, draft }];
      this.reviewOpen = true;
    } else if (draft?.entry !== undefined) {
      this.selected = draft.entry;
      this.access = files.editor(draft.entry);
      this.content = { kind: 'text', path: draft.entry.path, text: draft.savedText, version: draft.version };
      this.editing = true;
    }
    void files.start();
  }

  private filterRows(files: HostFilesState): void {
    const query = this.filter.trim().toLowerCase();
    this.rows.replace(query.length === 0 ? files.entries :
      files.entries.filter((entry: HostFsEntry): boolean => entry.name.toLowerCase().includes(query)));
  }

  private model(): HostFilesState {
    void this.revision;
    return this.files as HostFilesState;
  }

  private copy(): GitFilesCopy {
    return gitFilesCopy(this.strings.language);
  }

  private rootName(root: HostFsRoot): string {
    if (root.kind === 'home') return hostAdminStrings(this.strings.language).folderHome;
    if (root.kind === 'desktop') return hostFilesCopy(this.strings.language).hostDesktop;
    if (root.kind === 'downloads') return hostFilesCopy(this.strings.language).hostDownloads;
    if (root.kind === 'documents') return hostFilesCopy(this.strings.language).hostDocuments;
    return root.label;
  }

  private errorText(): string {
    const copy = this.copy();
    const words = hostFilesCopy(this.strings.language);
    const error = this.localError || this.model().error;
    if (error === 'hostChanged') return words.hostChanged;
    if (error === 'projectFailed') return words.hostProjectFailed;
    if (error === 'forbidden') return words.hostForbidden;
    if (error === 'incomplete') return words.hostIncomplete;
    if (error === 'invalidName') return copy.invalidName;
    if (error === 'tooLarge') return words.hostUploadLimit;
    if (error === 'conflict') return copy.alreadyExists;
    if (error === 'readOnly') return words.hostReadOnly;
    if (error === 'offline') return hostAdminStrings(this.strings.language).hostOfflineNotice;
    return error ? fileExportError(this.strings.language, error) : '';
  }

  private async confirm(action: FileQuestion, path: string, reason: string = '',
    items: FileDraftItem[] = []): Promise<boolean> {
    if (action === 'draft') {
      const files = this.files;
      const owner = this.store.fileDraftRevision;
      return confirmFileDrafts(this.getUIContext(), this.strings.language, this.palette, items, (): void => {
        if (files !== this.files || owner !== this.store.fileDraftRevision) return;
        this.reviewItems = items;
        this.reviewOpen = true;
      });
    }
    const copy = this.copy();
    const words = hostFilesCopy(this.strings.language);
    const label = action === 'replace' ? words.hostReplace :
      action === 'permanent' ? copy.deleteForGood : copy.moveToTrash;
    const hint = action === 'replace' ? words.hostReplaceHint :
      action === 'permanent' ? words.hostDeleteHint.replace('{reason}', (): string => reason ? '\n' + reason : '') : copy.trashHint;
    try {
      const result = await this.getUIContext().getPromptAction().showDialog({
        title: label,
        message: hint + '\n\n' + path,
        buttons: [
          { text: words.hostCancel, color: this.palette.ink2 },
          { text: label, color: this.palette.dangerStrong },
        ],
      });
      return result.index === 1;
    } catch {
      return false;
    }
  }

  private upload(): void {
    this.localError = '';
    this.retryAction = undefined;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    void this.model().upload((): Promise<HostUpload | undefined> => pickHostUpload(context),
      (action: FileQuestion, path: string): Promise<boolean> => this.confirm(action, path));
  }

  private async download(entry: HostFsEntry | null, action: HostFileAction | 'archive'): Promise<void> {
    const files = this.files;
    if (!files || files.busy || this.reading || !files.listed || !this.store.hostOnline(this.hostId)) return;
    if (entry && (!files.entries.includes(entry) || !entry.readable || directory(entry) !== (action === 'archive') ||
      (action !== 'archive' && entry.targetKind === 'broken'))) return;
    const path = files.path;
    const exporter = this.exporter ?? new HostFileExport();
    this.exporter = exporter;
    this.retryAction = undefined;
    const current = (): boolean => this.exporter === exporter && files === this.files && files.path === path &&
      (!entry || files.entries.includes(entry));
    this.localError = '';
    if (files.error) {
      files.error = '';
      this.revision++;
    }
    this.reading = true;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const progress = (value: number): void => { if (current()) this.progressValue = value; };
      this.packing = action === 'archive';
      let error = '';
      if (action === 'archive') {
        error = await exporter.saveFolder(context, this.store, this.hostId, entry?.path ?? path, undefined, current, progress);
        if (current() && !error && files.error) {
          files.error = '';
          this.revision++;
        }
      } else if (entry) {
        const guard = this.store.hostWriteGuard(this.hostId);
        let started = false;
        error = await exporter.run(context, entry.name, action, (): boolean => current() && guard(), progress,
          (task: HostFileDownload, sink: HostFileSink): Promise<boolean> => {
            started = true;
            return files.download(entry, sink, task);
          });
        if (current() && started && !error && (files.error === 'fileChanged' || files.error === 'timeout' ||
          files.error === 'incomplete' || files.error === 'busy' || files.error === 'offline')) {
          this.retryAction = (): void => {
            if (current() && this.store.hostOnline(this.hostId)) void this.download(entry, action);
          };
        }
      }
      if (current()) {
        if (error) this.retryAction = undefined;
        this.localError = error;
      }
    } catch {
      if (current()) {
        this.retryAction = undefined;
        this.localError = 'offline';
      }
    } finally {
      if (current()) {
        this.progressValue = -1;
        this.reading = false;
      }
    }
  }

  private async edit(entry: HostFsEntry): Promise<void> {
    const files = this.model();
    if (files.busy || this.reading || !files.entries.includes(entry)) return;
    this.localError = '';
    this.retryAction = undefined;
    this.reading = true;
    try {
      const io = files.editor(entry, true);
      const content = await io.read();
      if (files !== this.files || !files.entries.includes(entry)) return;
      this.access = io;
      this.content = content;
      this.selected = entry;
      this.editing = true;
    } catch (error) {
      if (files === this.files && files.entries.includes(entry)) {
        const msg = (error as Error).message;
        const code = (error as ErrorWithCode).code;
        this.localError = msg;
        if (msg !== 'readOnly' && msg !== 'forbidden' && msg !== 'not_found' &&
          code !== 'forbidden' && code !== 'not_found') {
          this.retryAction = (): void => {
            if (files === this.files && files.entries.includes(entry) && this.store.hostOnline(this.hostId)) {
              void this.edit(entry);
            }
          };
        } else {
          this.retryAction = undefined;
        }
        this.reviewDraft(entry);
      }
    } finally {
      if (files === this.files && files.entries.includes(entry)) this.reading = false;
    }
  }

  private canRetryError(): boolean {
    if (!this.errorText() || this.model().loading || this.model().busy || this.reading) return false;
    if (this.retryAction !== undefined) return true;
    return !this.localError && !this.model().listed && this.model().error.length > 0;
  }

  private runRetry(): void {
    if (!this.store.hostOnline(this.hostId) || !this.canRetryError()) return;
    if (this.retryAction !== undefined) {
      this.retryAction();
    } else if (!this.localError && !this.model().listed && this.model().error.length > 0) {
      void this.model().list(this.model().path);
    }
  }

  private reviewDraft(entry: HostFsEntry): void {
    const draft = this.model().draftFor(entry);
    if (draft === undefined) return;
    this.reviewItems = [{ path: entry.path, draft }];
    this.reviewOpen = true;
  }

  private openName(entry: HostFsEntry | null): void {
    if (entry !== null && !this.model().entries.includes(entry)) return;
    this.localError = '';
    this.retryAction = undefined;
    this.selected = entry;
    this.draft = entry?.name ?? '';
    this.naming = true;
  }

  private menu(entry: HostFsEntry): MenuElement[] {
    const copy = this.copy();
    const words = hostFilesCopy(this.strings.language);
    const items: MenuElement[] = [];
    if (this.model().draftFor(entry) !== undefined) {
      items.push({ value: words.hostLocalDraft, action: (): void => this.reviewDraft(entry) });
    }
    if (directory(entry) && entry.readable && this.store.hostOnline(this.hostId)) {
      items.push({ value: words.hostSaveZip, action: (): void => { void this.download(entry, 'archive'); } });
    }
    if (!directory(entry) && entry.readable && entry.targetKind !== 'broken') {
      items.push({ value: words.hostPreview, action: (): void => { void this.download(entry, 'preview'); } });
      if (entry.writable) items.push({ value: copy.editAction, action: (): void => { void this.edit(entry); } });
      items.push({ value: words.hostDownload, action: (): void => { void this.download(entry, 'save'); } });
      items.push({ value: words.hostShare, action: (): void => { void this.download(entry, 'share'); } });
    }
    const files = this.files;
    items.push({ value: copy.copyPath, action: (): void => {
      if (files && files === this.files && files.entries.includes(entry)) {
        copyPlainText(entry.path, this.strings.actionCopied);
      }
    } });
    items.push({ value: copy.rename, action: (): void => this.openName(entry) });
    items.push({ value: copy.deleteAction, action: (): void => {
      this.localError = '';
      this.retryAction = undefined;
      void this.model().remove(entry,
        (action: FileQuestion, path: string, reason?: string, items?: FileDraftItem[]): Promise<boolean> =>
          this.confirm(action, path, reason, items));
    } });
    return items;
  }

  @Builder
  private ReviewSheet() {
    FileDraftReview({ store: this.store, palette: this.palette, language: this.strings.language, items: this.reviewItems,
      onClose: (): void => { this.reviewOpen = false; },
    });
  }

  private canSubmitName(): boolean {
    return this.selected === null ? isValidNewFolderName(this.draft) : this.draft.trim().length > 0;
  }

  private submitName(): void {
    if (!this.naming || !this.canSubmitName()) return;
    this.naming = false;
    this.localError = '';
    this.retryAction = undefined;
    void this.model().name(this.selected, this.draft,
      (action: FileQuestion, path: string, reason?: string, items?: FileDraftItem[]): Promise<boolean> =>
        this.confirm(action, path, reason, items));
  }

  @Builder
  private NameSheet() {
    Column({ space: 16 }) {
      Scroll() {
        Column({ space: 16 }) {
          Text(this.selected === null ? this.copy().newFolder : this.copy().rename)
            .fontSize(17).fontWeight(600).fontColor(this.palette.ink);
          TextInput({ text: this.draft }).placeholderColor(this.palette.ink3)
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .enterKeyType(EnterKeyType.Done)
            .onSubmit((): void => this.submitName())
            .onChange((text: string): void => { this.draft = text; });
        }.width('100%');
      }.width('100%').flexShrink(1);
      Row({ space: 12 }) {
        Button(this.copy().cancel).layoutWeight(1).fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle).onClick((): void => { this.naming = false; });
        Button(this.selected === null ? this.copy().create : this.copy().rename)
          .layoutWeight(1).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
          .enabled(this.canSubmitName())
          .onClick((): void => this.submitName());
      }.width('100%').flexShrink(0);
    }.padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private Locations() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(this.model().roots, (root: HostFsRoot) => {
          Button(this.rootName(root)).height(34).fontSize(14)
            .fontColor(this.model().path === root.path ? this.palette.control : this.palette.ink2)
            .backgroundColor(this.model().path === root.path ? this.palette.controlTint : this.palette.card)
            .onClick((): void => { void this.model().list(root.path); });
        }, (root: HostFsRoot): string => root.path + this.strings.language);
      }
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start);
    Row({ space: 6 }) {
      Row() { YuyuIcon({ icon: 'chevron-up', iconSize: 16, tint: this.palette.ink2 }); }
        .width(36).height(38).justifyContent(FlexAlign.Center).accessibilityText(hostFilesCopy(this.strings.language).hostUp)
        .enabled(this.model().parent() !== undefined).opacity(this.model().parent() ? 1 : 0.4)
        .onClick((): void => {
          const parent = this.model().parent();
          if (parent) void this.model().list(parent);
        });
      Scroll() {
        Row({ space: 6 }) {
          ForEach(this.model().crumbs(), (crumb: HostFolderCrumb) => {
            Text(crumb.name).fontColor(this.palette.control).fontSize(14)
              .padding({ top: 10, bottom: 10 })
              .onClick((): void => { void this.model().list(crumb.path); });
            if (crumb.path !== this.model().path) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.ink3 });
            }
          }, (crumb: HostFolderCrumb): string => crumb.path);
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).layoutWeight(1).align(Alignment.Start);
      Row() { YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 }); }
        .width(36).height(38).justifyContent(FlexAlign.Center)
        .accessibilityText(hostAdminStrings(this.strings.language).refresh)
        .onClick((): void => { void this.model().list(this.model().path); });
    }.width('100%').borderRadius(12).backgroundColor(this.palette.card);
    Scroll() {
      Row({ space: 10 }) {
        Row({ space: 2 }) {
          Toggle({ type: ToggleType.Switch, isOn: this.model().hidden })
            .selectedColor(this.palette.control).scale({ x: 0.8, y: 0.8 })
            .onChange((on: boolean): void => {
              if (on !== this.model().hidden) void this.model().list(this.model().path, on);
            });
          Text(this.copy().showHidden).fontSize(13).fontColor(this.palette.ink2);
        }
        if (this.model().listed) {
          Button(hostFilesCopy(this.strings.language).hostNewSession).height(34).fontSize(14)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .onClick((): void => {
              this.localError = '';
              this.retryAction = undefined;
              void this.files?.startSession({ filter: this.filter, firstIndex: this.firstIndex }, this.onNewSession);
            });
          Button(this.copy().copyPath).height(34).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).onClick((): void => {
              if (this.files?.listed) copyPlainText(this.files.path, this.strings.actionCopied);
            });
          if (this.store.hostOnline(this.hostId)) {
            Button(hostFilesCopy(this.strings.language).hostFolderZip).height(34).fontSize(14)
              .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
              .onClick((): void => { void this.download(null, 'archive'); });
          }
          Button(this.copy().newFolder).height(34).fontSize(14).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).onClick((): void => this.openName(null));
        }
        if (this.model().canUpload()) {
          Button(hostFilesCopy(this.strings.language).hostUpload).height(34).fontSize(14).fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control).onClick((): void => this.upload());
        }
      }
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start);
  }

  @Builder
  private TruncationNotice() {
    Text(this.truncationText()).fontSize(13).fontColor(this.palette.ink2).width('100%').padding(14);
  }

  private truncationText(): string {
    const copy = hostFilesCopy(this.strings.language);
    const files = this.model();
    const total = files.total;
    const text = total !== undefined && total > files.entries.length ?
      copy.hostTruncatedTotal.replace('{total}', String(total)) : copy.hostTruncated;
    return text.replace('{count}', String(files.entries.length));
  }

  @Builder
  private Listing() {
    List({ initialIndex: Math.min(this.firstIndex, Math.max(0, this.rows.totalCount() - 1)) }) {
      LazyForEach(this.rows, (entry: HostFsEntry) => {
        ListItem() {
          Row() {
            Row({ space: 10 }) {
              YuyuIcon({ icon: directory(entry) ? 'folder' : 'file', iconSize: 20,
                tint: directory(entry) ? this.palette.folder : this.palette.ink2 });
              Text(entry.name).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
              if (!entry.readable) {
                YuyuIcon({ icon: 'lock', iconSize: 15, tint: this.palette.ink3 });
              } else if (directory(entry)) {
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
              } else {
                Text(fileSize(entry.size)).fontSize(12).fontColor(this.palette.ink3);
              }
            }.height(52).layoutWeight(1).onClick((): void => {
              if (!entry.readable) {
                this.localError = 'forbidden';
                this.retryAction = undefined;
              } else if (directory(entry)) {
                void this.model().list(entry.path);
              } else {
                void this.download(entry, 'preview');
              }
            });
            Row() { YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink2 }); }
              .width(44).height(52).justifyContent(FlexAlign.Center)
              .accessibilityText(hostFilesCopy(this.strings.language).hostMore).bindMenu(this.menu(entry));
          }.padding({ left: 14 }).width('100%');
        }
      }, (entry: HostFsEntry): string => this.rows.revision + ':' + entry.path);
      if (this.model().truncated) {
        ListItem() { this.TruncationNotice(); }
      }
    }.layoutWeight(1).width('100%').backgroundColor(this.palette.card).borderRadius(14)
      .onScrollIndex((first: number): void => { this.firstIndex = Math.max(0, first); })
      .divider({ strokeWidth: 0.5, color: this.palette.lineSubtle, startMargin: 44 });
  }

  build() {
    Column() {
      if (this.editing) {
        ForEach([JSON.stringify([this.store.fileDraftRevision, this.hostId, this.selected?.path])], (_key: string) => {
          FileEditorPage({
            store: this.store, hostId: this.hostId, relativePath: this.selected?.name ?? '',
            access: this.access, initialText: this.content?.text ?? '', initialVersion: this.content?.version ?? '',
            palette: this.palette, language: this.strings.language, isDark: this.isDark,
            onClose: (): void => {
              this.editing = false;
              this.content = undefined;
              this.access = undefined;
              void this.model().list(this.model().path);
            },
          });
        }, (key: string): string => key);
      } else {
        PageTitleBar({
          title: hostFilesCopy(this.strings.language).hostManageFiles,
          subtitle: this.store.hostById(this.hostId)?.name ?? '',
          backLabel: hostAdminStrings(this.strings.language).back,
          palette: this.palette, isDark: this.isDark, textStep: this.store.textSizeIndex,
          onBack: (): void => this.onBack(),
        });
        if (this.progressValue >= 0) {
          Row({ space: 12 }) {
            Text(this.packing ? hostFilesCopy(this.strings.language).hostPacking + ' ' + fileSize(this.progressValue)
              : hostFilesCopy(this.strings.language).hostDownloading + ' ' + this.progressValue + '%')
              .fontSize(14).fontColor(this.palette.ink).layoutWeight(1);
            Button(this.copy().cancel).height(34).fontSize(14).fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint).onClick((): void => this.exporter?.cancel());
          }.width('100%').padding({ left: 14, right: 14, top: 8 });
        }
        Column({ space: 10 }) {
          this.Locations();
          if (this.model().uncertain) {
            Text(hostFilesCopy(this.strings.language).hostUnconfirmed).fontColor(this.palette.warning).fontSize(14)
              .padding(10).backgroundColor(this.palette.card).borderRadius(10).width('100%');
          }
          if (this.errorText()) {
            Row({ space: 12 }) {
              Text(this.errorText()).fontColor(this.palette.dangerStrong).fontSize(14).layoutWeight(1);
              if (this.canRetryError()) {
                Button(hostAdminStrings(this.strings.language).retry)
                  .constraintSize({ minHeight: 36 })
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .responseRegion(minTouchRegion(36))
                  .fontSize(14)
                  .fontColor(this.store.hostOnline(this.hostId) ? this.palette.control : this.palette.disabled)
                  .backgroundColor(this.palette.controlTint)
                  .enabled(this.store.hostOnline(this.hostId))
                  .onClick((): void => this.runRetry());
              }
            }.width('100%').alignItems(VerticalAlign.Center);
          }
          if (this.progressValue < 0 && (this.model().loading || this.model().busy || this.reading)) {
            Text(this.model().loading ? hostAdminStrings(this.strings.language).loading : hostFilesCopy(this.strings.language).hostWorking)
              .fontSize(14).fontColor(this.palette.ink2);
          }
          if (this.model().listed && this.model().entries.length > 0) {
            TextInput({ text: this.filter, placeholder: hostFilesCopy(this.strings.language).hostFilter })
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
              .placeholderColor(this.palette.ink3).backgroundColor(this.palette.card).borderRadius(12)
              .cancelButton({ style: CancelButtonStyle.INPUT })
              .onChange((text: string): void => {
                this.firstIndex = 0;
                this.filter = text;
                this.filterRows(this.model());
                this.revision++;
              });
          }
          if (this.model().listed && this.rows.totalCount() === 0) {
            Text(this.filter.trim() ? hostFilesCopy(this.strings.language).hostNoMatch
              : hostFilesCopy(this.strings.language).hostEmpty)
              .fontSize(14).fontColor(this.palette.ink3).padding(24);
            if (this.model().truncated) {
              this.TruncationNotice();
            }
          } else if (this.model().listed) {
            this.Listing();
          }
        }.width('100%').layoutWeight(1).enabled(!this.model().busy && !this.reading)
          .padding({ left: 14, right: 14, bottom: this.bottomInset + 12, top: 8 });
        Column().height(0).width(0).bindSheet($$this.reviewOpen, this.ReviewSheet, {
          height: SheetSize.LARGE, showClose: false,
        });
        Column().height(0).width(0).bindSheet($$this.naming, this.NameSheet, {
          height: SheetSize.FIT_CONTENT, showClose: false,
          keyboardAvoidMode: SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
        });
      }
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
