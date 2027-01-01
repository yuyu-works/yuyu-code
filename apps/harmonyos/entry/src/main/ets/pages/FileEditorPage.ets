// D3 Project File Preview & Monospace Text Editor (1:1 parity with hi-fi g6-workbench & iOS PR #222):
// - FilePreviewPage: syntax-highlighted source with line numbers + Git diff gutter, Markdown Reading/Source toggle,
//   inline uncommitted diff viewer, read-only reasons, and bottom Liquid Glass `Changes` / `Edit` capsule.
// - FileEditorPage: monospace text editor with line numbers + live Git diff gutter, Undo/Redo, Indent/Outdent,
//   Find & Replace (match case / whole word / regex), unsaved-changes confirmation, and `files.write` conflict resolution.

import type { common } from '@kit.AbilityKit';
import type { UIContext } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  FileEditorState,
  computeEditorLineChanges,
  fileWriteLimitFor,
  isValidProjectRelativePath,
  findEditorMatches,
  parseMarkdown,
  resolveGitFileDiffView,
  tokenizeCodeLine,
  utf8ByteLength,
} from '@yuyu/kit';
import type {
  DiffFile,
  FileWritten,
  GitFileDiffView,
  GitRepoStatus,
  EditorFindMatch,
  EditorFindOptions,
  EditorLineChanges,
  MarkdownBlock,
  SyntaxToken,
} from '@yuyu/kit';
import { HostFileExport } from '../state/HostFileTransfer';
import type { FileEditorIO, HostFileDownload, HostFileSink } from '../state/HostFilesState';
import { fileDrafts, rejectedFileWrite } from '../state/FileDrafts';
import type { FileDraftItem, FileDraftSession } from '../state/FileDrafts';
import { fileExportError, hostFilesCopy } from '../yuyu/YuyuHostFilesText';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import {
  buildFilesWriteParams,
  isFileConflictError,
  parseFileWrittenResult,
} from '../state/GitFilesProtocol';
import type { GitFileDiffResult, HostFileContent } from '../state/LiveSessions';
import { gitFilesCopy } from '../theme/GitFilesStrings';
import type { GitFilesCopy } from '../theme/GitFilesStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { DiffBlock } from '../components/DiffBlock';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostMarkdownText } from '../components/ArtifactLinkHosts';
import { TurnDots } from '../components/TurnDots';
import { minTouchRegion } from '../theme/TouchRegion';
import { projectFilesText } from '../yuyu/YuyuProjectToolsText';
import { gitFileDiffNoticeText, yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow, BackStep } from '../components/BackStep';

const EDITOR_LINE_HEIGHT: number = 20;

function sameFileContent(a: HostFileContent | null, b: HostFileContent): boolean {
  if (a === null || a.path !== b.path || a.kind !== b.kind) return false;
  if (a.version || b.version) return a.version === b.version;
  return a.text === b.text && a.size === b.size && a.editable === b.editable;
}

export interface FileEditorExit {
  cancel?: () => void;
  canRead?: () => boolean;
  needsRead?: () => boolean;
  refresh?: (changed: boolean, current: () => boolean) => void;
}

interface EditorLineItem {
  num: number;
  text: string;
}

function isMarkdownPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.mdx');
}

function fileBasename(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function fileDirname(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx > 0 ? path.slice(0, idx) : '';
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCopyTemplate(template: string, key: string, value: string): string {
  return template.split(`{${key}}`).join(value);
}

function lineNumberAtOffset(text: string, offset: number): number {
  const bounded = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  for (let i = 0; i < bounded; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function lineSnippetAt(text: string, lineNo: number): string {
  const lines = text.split('\n');
  const idx = Math.max(0, Math.min(lineNo - 1, lines.length - 1));
  return (lines[idx] ?? '').trim();
}

// MARK: - Monospace File Editor

@Component
export struct FileEditorPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop relativePath: string = '';
  access?: FileEditorIO;
  draft?: FileDraftSession;
  exit?: FileEditorExit;
  @Prop writeLimit: number = 0;
  @Prop changedOnHost: boolean = false;
  @Prop initialText: string = '';
  @Prop initialVersion: string = '';
  @Prop baselineOldText: string = '';
  @Prop hasGitBaseline: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};
  onSaved: (nextText: string, nextVersion: string, nextSize: number) => void = () => {};

  @State private text: string = '';
  @State private savedText: string = '';
  @State private currentVersion: string = '';
  @State private saveUnconfirmed: boolean = false;
  @State private saving: boolean = false;
  @State private errorText: string = '';
  @State private selStart: number = 0;
  @State private selEnd: number = 0;
  @State private undoStack: string[] = [];
  @State private redoStack: string[] = [];
  @State private showFindBar: boolean = false;
  @State private findQuery: string = '';
  @State private replaceQuery: string = '';
  @State private matchCase: boolean = false;
  @State private wholeWord: boolean = false;
  @State private useRegex: boolean = false;
  @State private activeMatchIndex: number = 0;
  @State private unsavedConfirmOpen: boolean = false;
  @State private conflictConfirmOpen: boolean = false;
  @State private closeAfterSave: boolean = false;
  private textController: TextAreaController = new TextAreaController();
  private suppressUndoPush: boolean = false;
  private editorState: FileEditorState = new FileEditorState();

  private attempt: number = 0;
  private closed: boolean = false;
  private conflictGeneration: number = -1;
  private cancel: () => void = (): void => this.handleCancelTap();

  aboutToAppear(): void {
    const saved = this.session()?.snapshot();
    this.editorState.reset(saved?.savedText ?? this.initialText, saved?.version ?? this.initialVersion);
    this.editorState.text = saved?.text ?? this.initialText;
    this.saveUnconfirmed = saved?.saveUnconfirmed ?? false;
    this.syncEditorDraft();
    if (this.exit !== undefined) this.exit.cancel = this.cancel;
  }

  aboutToDisappear(): void {
    this.editorState.dispose();
    this.closed = true;
    if (this.exit !== undefined && this.exit.cancel === this.cancel) this.exit.cancel = undefined;
  }

  private session(): FileDraftSession | undefined {
    return this.access?.draft ?? this.draft;
  }

  private current(attempt: number = this.attempt): boolean {
    return !this.closed && this.attempt === attempt && this.session()?.current() !== false;
  }

  private syncEditorDraft(unconfirmed: boolean = this.saveUnconfirmed): void {
    this.text = this.editorState.text;
    this.savedText = this.editorState.savedText;
    this.currentVersion = this.editorState.currentVersion;
    this.undoStack = this.editorState.undoStack;
    this.redoStack = this.editorState.redoStack;
    this.saving = this.editorState.saving;
    this.closeAfterSave = this.editorState.closeAfterSave;
    this.rememberDraft(unconfirmed);
  }

  private closeEditor(): void {
    if (!this.current()) return;
    this.session()?.discard();
    this.closed = true;
    this.editorState.dispose();
    this.onClose();
  }

  private cancelConflict(): void {
    this.conflictConfirmOpen = false;
    this.editorState.cancelConflict();
    this.closeAfterSave = this.editorState.closeAfterSave;
  }

  private copy(): GitFilesCopy {
    return gitFilesCopy(this.language);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'the computer');
  }

  private isDirty(): boolean {
    return this.saveUnconfirmed || this.text !== this.savedText;
  }

  private rememberDraft(unconfirmed: boolean = this.saveUnconfirmed): void {
    if (!this.current()) return;
    this.saveUnconfirmed = unconfirmed;
    this.session()?.remember(this.text, this.savedText, this.currentVersion, unconfirmed);
  }

  private lineChanges(): EditorLineChanges {
    return computeEditorLineChanges(
      this.hasGitBaseline ? this.baselineOldText : undefined,
      this.text,
      false,
    );
  }

  private lineNumbers(): number[] {
    const count = Math.max(1, this.text.split('\n').length);
    const out: number[] = [];
    for (let i = 1; i <= count; i++) out.push(i);
    return out;
  }

  private activeLineNumber(): number {
    return lineNumberAtOffset(this.text, this.selStart);
  }

  private findOptions(): EditorFindOptions {
    return {
      matchCase: this.matchCase,
      wholeWord: this.wholeWord,
      useRegex: this.useRegex,
    };
  }

  private currentMatches(): EditorFindMatch[] {
    if (!this.showFindBar || this.findQuery.length === 0) return [];
    return findEditorMatches(this.text, this.findQuery, this.findOptions());
  }

  private clampedMatchIndex(matches: EditorFindMatch[]): number {
    if (matches.length === 0) return -1;
    if (this.activeMatchIndex < 0) return 0;
    if (this.activeMatchIndex >= matches.length) return matches.length - 1;
    return this.activeMatchIndex;
  }

  private applyTextChange(next: string, recordUndo: boolean): void {
    if (!this.editorState.applyChange(next, recordUndo && !this.suppressUndoPush)) return;
    this.syncEditorDraft();
    this.errorText = '';
  }

  private performUndo(): void {
    if (!this.editorState.undo()) return;
    this.suppressUndoPush = true;
    this.syncEditorDraft();
    this.suppressUndoPush = false;
  }

  private performRedo(): void {
    if (!this.editorState.redo()) return;
    this.suppressUndoPush = true;
    this.syncEditorDraft();
    this.suppressUndoPush = false;
  }

  private performIndent(outdent: boolean): void {
    const res = this.editorState.indent(this.selStart, this.selEnd, outdent);
    this.syncEditorDraft();
    this.errorText = '';
    this.selStart = res.start;
    this.selEnd = res.end;
  }

  private jumpMatch(delta: number): void {
    const matches = this.currentMatches();
    if (matches.length === 0) return;
    const current = this.clampedMatchIndex(matches);
    const next = (current + delta + matches.length) % matches.length;
    this.activeMatchIndex = next;
    const m = matches[next];
    this.selStart = m.start;
    this.selEnd = m.start + m.length;
    this.textController.caretPosition(m.start);
  }

  private replaceCurrentMatch(): void {
    const matches = this.currentMatches();
    const idx = this.clampedMatchIndex(matches);
    if (idx < 0) return;
    const target = matches[idx];
    if (!this.editorState.replaceMatch(target, this.replaceQuery)) return;
    this.syncEditorDraft();
    this.errorText = '';
    const after = findEditorMatches(this.text, this.findQuery, this.findOptions());
    if (after.length === 0) {
      this.activeMatchIndex = 0;
    } else {
      this.activeMatchIndex = Math.min(idx, after.length - 1);
    }
  }

  private replaceAllMatches(): void {
    if (this.findQuery.length === 0) return;
    if (this.editorState.replaceAll(this.findQuery, this.replaceQuery, this.findOptions())) {
      this.syncEditorDraft();
      this.errorText = '';
      this.activeMatchIndex = 0;
    }
  }

  private handleCancelTap(): void {
    if (!this.current()) return;
    if (this.isDirty()) {
      this.unsavedConfirmOpen = true;
    } else {
      this.closeEditor();
    }
  }

  private fileAccess(): FileEditorIO {
    if (this.access !== undefined) return this.access;
    return {
      read: (): Promise<HostFileContent> => this.store.readProjectFile(this.hostId, this.projectPath, this.relativePath),
      write: async (text: string, version: string | null,
        setUnconfirmed?: (value: boolean) => void): Promise<FileWritten> => {
        const wasUnconfirmed = this.saveUnconfirmed;
        const params = buildFilesWriteParams(this.projectPath, this.relativePath, text, version);
        let started = false;
        let raw: Object | null;
        try {
          raw = await this.store.requestHost(this.hostId, 'files.write', params, (): void => {
            // requestHost has passed its offline check and is about to submit the write.
            started = true;
            setUnconfirmed?.(true);
          });
        } catch (error) {
          if (!started || rejectedFileWrite(error as Error)) setUnconfirmed?.(wasUnconfirmed);
          throw error as Error;
        }
        const written = parseFileWrittenResult(raw);
        if (written === null) throw new Error('unconfirmed');
        return written;
      },
    };
  }

  private fileError(err: Error): string {
    if (this.access !== undefined && err.message === 'retrySave') return hostFilesCopy(this.language).hostRetrySave;
    if (err.message === 'unconfirmed' || (err.message === 'offline' && this.saveUnconfirmed)) {
      return hostFilesCopy(this.language).hostSaveUnconfirmed;
    }
    if (err.message === 'version') return hostFilesCopy(this.language).hostVersion;
    if (err.message === 'readOnly') return hostFilesCopy(this.language).hostReadOnly;
    if (err.message === 'offline') return this.access === undefined ?
      hostFilesCopy(this.language).hostUnconfirmed : hostFilesCopy(this.language).hostNotSaved;
    return err.message || hostFilesCopy(this.language).hostFailed;
  }

  private projectGeneration(): number {
    return this.draft === undefined ? 0 : this.store.hostConnectionGeneration(this.hostId);
  }

  private async saveFile(forceOverwrite: boolean): Promise<void> {
    if (!this.current() || this.saving || (forceOverwrite && !this.conflictConfirmOpen)) return;
    const generation = this.projectGeneration();
    if (forceOverwrite && generation !== this.conflictGeneration) {
      this.conflictConfirmOpen = false;
      this.errorText = hostFilesCopy(this.language).hostRetrySave;
      return;
    }
    if (!this.currentVersion) {
      this.errorText = hostFilesCopy(this.language).hostVersion;
      return;
    }
    this.editorState.closeAfterSave = this.closeAfterSave;
    const limit = this.writeLimit > 0 ? Math.min(this.writeLimit, fileWriteLimitFor(this.relativePath)) :
      fileWriteLimitFor(this.relativePath);
    const begin = this.editorState.beginSave(forceOverwrite, limit);
    if (!begin.started || begin.snapshot === null) {
      if (begin.tooLarge) {
        this.closeAfterSave = this.editorState.closeAfterSave;
        this.errorText = this.copy().tooLargeSaveError;
      }
      return;
    }
    const snapshot = begin.snapshot;
    const attempt = ++this.attempt;
    this.saving = this.editorState.saving;
    this.errorText = '';
    try {
      const written = await this.fileAccess().write(snapshot.sentText, snapshot.versionToSend,
        (unconfirmed: boolean): void => {
          if (this.current(attempt)) this.rememberDraft(unconfirmed);
        });
      if (!this.current(attempt)) return;
      if (this.projectGeneration() !== generation) throw new Error('unconfirmed');
      const effect = this.editorState.finishSaveSuccess(snapshot, written);
      if (effect.ignored) return;
      this.syncEditorDraft(false);
      this.conflictConfirmOpen = false;
      if (!effect.dirtyAfter) {
        this.unsavedConfirmOpen = false;
      }
      if (effect.showSavedToast && !effect.dirtyAfter) {
        this.store.showToast(this.copy().fileSaved);
      }
      if (effect.notifySaved) {
        this.onSaved(effect.savedText, effect.nextVersion, effect.nextSize);
      }
      if (effect.shouldClose) {
        this.closeEditor();
      }
    } catch (err) {
      if (!this.current(attempt)) return;
      const effect = this.editorState.finishSaveFailure(snapshot,
        this.projectGeneration() === generation && isFileConflictError(err));
      if (effect.ignored) return;
      this.syncEditorDraft();
      if (effect.conflict) {
        this.conflictGeneration = generation;
        this.conflictConfirmOpen = true;
      } else {
        this.conflictConfirmOpen = false;
        this.errorText = this.fileError(err as Error);
      }
    }
  }

  private async reloadLatestFromHost(): Promise<void> {
    if (!this.current() || this.saving) return;
    const attempt = ++this.attempt;
    const generation = this.projectGeneration();
    const snapshot = this.editorState.beginReload();
    if (snapshot === null) return;
    this.saving = this.editorState.saving;
    this.closeAfterSave = this.editorState.closeAfterSave;
    this.errorText = '';
    try {
      const content = await this.fileAccess().read();
      if (!this.current(attempt)) return;
      if (this.projectGeneration() !== generation) throw new Error('offline');
      if (content.kind !== 'text' || content.editable === false || content.text === undefined || !content.version ||
          (this.draft !== undefined && content.path !== this.relativePath) ||
          (content.size ?? utf8ByteLength(content.text)) > (content.limit ?? fileWriteLimitFor(this.relativePath))) {
        throw new Error('readOnly');
      }
      const effect = this.editorState.finishReloadSuccess(
        snapshot,
        content.text,
        content.version,
        content.size,
      );
      if (effect.ignored) return;
      this.suppressUndoPush = true;
      this.syncEditorDraft(effect.conflictReopened ? this.saveUnconfirmed : false);
      this.suppressUndoPush = false;
      if (effect.conflictReopened) {
        this.conflictGeneration = generation;
        this.conflictConfirmOpen = true;
        return;
      }
      this.conflictConfirmOpen = false;
      if (effect.showReloadedToast) {
        this.store.showToast(this.copy().fileReloaded);
      }
      if (effect.notifySaved) {
        this.onSaved(effect.nextText, effect.nextVersion, effect.nextSize);
      }
    } catch (err) {
      if (!this.current(attempt) || !this.editorState.finishReloadFailure()) return;
      this.syncEditorDraft();
      this.conflictConfirmOpen = false;
      this.errorText = this.fileError(err as Error);
    }
  }

  @Builder
  private FindOptionChip(label: string, active: boolean, onToggle: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(active ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(active ? this.palette.onFill : this.palette.ink2)
      .padding({ left: 10, right: 10, top: 4, bottom: 4 })
      .borderRadius(999)
      .backgroundColor(active ? this.palette.control : this.palette.subtle)
      .onClick((): void => onToggle());
  }

  @Builder
  private FindReplaceBar() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        TextInput({ text: this.findQuery, placeholder: this.copy().findPlaceholder })
          .placeholderColor(this.palette.faint)
          .fontSize(13)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(9)
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .layoutWeight(1)
          .onChange((val: string): void => {
            this.findQuery = val;
            this.activeMatchIndex = 0;
          });

        Text(this.currentMatches().length > 0
          ? `${this.clampedMatchIndex(this.currentMatches()) + 1}/${this.currentMatches().length}`
          : '0')
          .fontSize(11.5)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .constraintSize({ minWidth: 32 })
          .textAlign(TextAlign.Center);

        Row() { YuyuIcon({ icon: 'chevron-up', iconSize: 14, tint: this.palette.ink }).accessibilityLevel('no-hide-descendants'); }
          .width(30).height(30).borderRadius(8).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.language === 'zh-CN' ? '上一个' : 'Previous')
          .onClick((): void => this.jumpMatch(-1));

        Row() { YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink }).accessibilityLevel('no-hide-descendants'); }
          .width(30).height(30).borderRadius(8).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.language === 'zh-CN' ? '下一个' : 'Next')
          .onClick((): void => this.jumpMatch(1));

        Row() { YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants'); }
          .width(30).height(30).borderRadius(8).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
          .onClick((): void => { this.showFindBar = false; });
      }.width('100%').alignItems(VerticalAlign.Center);

      Row({ space: 6 }) {
        TextInput({ text: this.replaceQuery, placeholder: this.copy().replacePlaceholder })
          .placeholderColor(this.palette.faint)
          .fontSize(13)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(9)
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .layoutWeight(1)
          .onChange((val: string): void => { this.replaceQuery = val; });

        Button(this.copy().replaceOne)
          .height(30)
          .fontSize(12)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(8)
          .enabled(this.currentMatches().length > 0)
          .onClick((): void => this.replaceCurrentMatch());

        Button(this.copy().replaceAll)
          .height(30)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .borderRadius(8)
          .enabled(this.currentMatches().length > 0)
          .onClick((): void => this.replaceAllMatches());
      }.width('100%').alignItems(VerticalAlign.Center);

      Row({ space: 6 }) {
        this.FindOptionChip(this.copy().matchCase, this.matchCase, (): void => {
          this.matchCase = !this.matchCase;
          this.activeMatchIndex = 0;
        });
        this.FindOptionChip(this.copy().wholeWord, this.wholeWord, (): void => {
          this.wholeWord = !this.wholeWord;
          this.activeMatchIndex = 0;
        });
        this.FindOptionChip(this.copy().regex, this.useRegex, (): void => {
          this.useRegex = !this.useRegex;
          this.activeMatchIndex = 0;
        });
      }.width('100%');

      if (this.currentMatches().length > 0) {
        Text(`L${lineNumberAtOffset(this.text, this.currentMatches()[this.clampedMatchIndex(this.currentMatches())].start)} · ${lineSnippetAt(this.text, lineNumberAtOffset(this.text, this.currentMatches()[this.clampedMatchIndex(this.currentMatches())].start))}`)
          .fontSize(11.5)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .borderRadius(6)
          .backgroundColor(this.palette.searchMark);
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(14)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 12, color: '#1F000000', offsetY: 4 });
  }

  @Builder
  private UnsavedConfirmSheet() {
    Column({ space: 14 }) {
      Text(formatCopyTemplate(this.copy().saveChangesTitle, 'file', fileBasename(this.relativePath)))
        .fontSize(17)
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%');
      Text(this.saveUnconfirmed ? hostFilesCopy(this.language).hostSaveUnconfirmed : this.copy().saveChangesMessage)
        .fontSize(13.5)
        .fontColor(this.palette.ink2)
        .width('100%');
      Column({ space: 8 }) {
        Button(this.copy().save)
          .height(42)
          .width('100%')
          .fontSize(14.5)
          .fontWeight(600)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .borderRadius(12)
          .enabled(!this.saving)
          .onClick((): void => {
            this.closeAfterSave = true;
            this.unsavedConfirmOpen = false;
            void this.saveFile(false);
          });
        Button(this.copy().dontSave)
          .height(42)
          .width('100%')
          .fontSize(14.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong)
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(12)
          .onClick((): void => {
            this.unsavedConfirmOpen = false;
            this.closeEditor();
          });
        Button(this.copy().cancel)
          .height(40)
          .width('100%')
          .fontSize(14)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .onClick((): void => { this.unsavedConfirmOpen = false; });
      }.width('100%');
    }
    .padding(20)
    .width('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private SaveConflictSheet() {
    Column({ space: 14 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'alert-circle', iconSize: 18, tint: this.palette.warning });
        Text(formatCopyTemplate(this.copy().conflictTitle, 'file', fileBasename(this.relativePath)))
          .fontSize(17)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }.width('100%').alignItems(VerticalAlign.Center);

      Text(formatCopyTemplate(this.access === undefined ? this.copy().conflictMessage :
        hostFilesCopy(this.language).hostConflict, 'host', this.hostName()))
        .fontSize(13.5)
        .lineHeight(20)
        .fontColor(this.palette.ink2)
        .width('100%');

      Column({ space: 8 }) {
        Button(this.copy().reloadFromHost)
          .height(42)
          .width('100%')
          .fontSize(14.5)
          .fontWeight(600)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .borderRadius(12)
          .enabled(!this.saving)
          .onClick((): void => { void this.reloadLatestFromHost(); });

        Button(this.access === undefined ? this.copy().keepMine : hostFilesCopy(this.language).hostReplace)
          .height(42)
          .width('100%')
          .fontSize(14.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong)
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(12)
          .enabled(!this.saving)
          .onClick((): void => { void this.saveFile(true); });

        Button(this.copy().cancel)
          .height(40)
          .width('100%')
          .fontSize(14)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .onClick((): void => { this.cancelConflict(); });
      }.width('100%');
    }
    .padding(20)
    .width('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private AccessoryButton(icon: string, label: string, active: boolean, enabled: boolean, onTap: () => void) {
    Row({ space: 4 }) {
      YuyuIcon({
        icon,
        iconSize: 14,
        tint: !enabled ? this.palette.disabled : (active ? this.palette.control : this.palette.ink),
      });
      if (label.length > 0) {
        Text(label)
          .fontSize(11.5)
          .fontColor(!enabled ? this.palette.disabled : (active ? this.palette.control : this.palette.ink2))
          .maxLines(1);
      }
    }
    .height(32)
    .padding({ left: 9, right: 9 })
    .borderRadius(999)
    .backgroundColor(active ? this.palette.controlTint : Color.Transparent)
    .alignItems(VerticalAlign.Center)
    .enabled(enabled)
    .onClick((): void => onTap());
  }

  build() {
    Column({ space: 0 }) {
      BackStep({ over: this.access === undefined, onBack: (): void => this.handleCancelTap() });
      // Top navigation bar
      Row({ space: 10 }) {
        Text(this.copy().cancel)
          .fontSize(14.5)
          .fontColor(this.palette.ink2)
          .padding({ left: 4, right: 6, top: 6, bottom: 6 })
          .onClick((): void => this.handleCancelTap());

        Column({ space: 2 }) {
          Text(fileBasename(this.relativePath))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.isDirty()) {
            Text(this.copy().unsavedChanges)
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.warning)
              .padding({ left: 6, right: 6, top: 1, bottom: 1 })
              .backgroundColor(this.palette.warningTint)
              .borderRadius(999);
          } else if (fileDirname(this.relativePath).length > 0) {
            Text(fileDirname(this.relativePath))
              .fontSize(11)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Center);

        Row({ space: 6 }) {
          if (this.saving) {
            TurnDots({ phase: 'write', color: this.palette.onFill, dotGridSize: 14 });
          } else {
            Text(this.copy().save)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.isDirty() ? this.palette.onFill : this.palette.disabled);
          }
        }
        .height(32)
        .padding({ left: 14, right: 14 })
        .borderRadius(999)
        .backgroundColor(this.isDirty() ? this.palette.control : this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .enabled(this.isDirty() && !this.saving)
        .onClick((): void => {
          this.closeAfterSave = false;
          void this.saveFile(false);
        });
      }
      .width('100%')
      .padding({ left: 12, right: 14, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      if (this.changedOnHost) {
        Text(projectFilesText(this.language).changedOnHost)
          .fontSize(12.5).fontColor(this.palette.warning).padding(8).width('100%')
          .backgroundColor(this.palette.warningTint);
      }
      if (this.saveUnconfirmed && !this.saving && this.errorText !== hostFilesCopy(this.language).hostSaveUnconfirmed) {
        Text(hostFilesCopy(this.language).hostSaveUnconfirmed)
          .fontSize(12.5).fontColor(this.palette.warning).width('100%')
          .padding({ left: 14, right: 14, top: 8, bottom: 8 })
          .backgroundColor(this.palette.warningTint);
      }
      if (this.errorText.length > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.danger });
          Text(this.errorText)
            .fontSize(12.5)
            .fontColor(this.palette.danger)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 8, bottom: 8 })
        .backgroundColor(this.palette.dangerTint);
      }

      if (this.showFindBar) {
        Column() {
          this.FindReplaceBar();
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 6 });
      }

      // Main monospace editor with synchronized line-number + Git diff gutter
      Scroll() {
        Row({ space: 0 }) {
          // Gutter column
          Column({ space: 0 }) {
            ForEach(this.lineNumbers(), (lineNo: number) => {
              Row({ space: 4 }) {
                Column()
                  .width(3)
                  .height(this.lineChanges().changedLines.includes(lineNo) ? EDITOR_LINE_HEIGHT - 2 : 0)
                  .borderRadius(1.5)
                  .backgroundColor(this.palette.added);
                Text(`${lineNo}`)
                  .fontSize(11.5)
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(lineNo === this.activeLineNumber() ? this.palette.ink : this.palette.faint)
                  .textAlign(TextAlign.End)
                  .layoutWeight(1);
              }
              .width(44)
              .height(EDITOR_LINE_HEIGHT)
              .padding({ left: 4, right: 6 })
              .alignItems(VerticalAlign.Center)
              .border(this.lineChanges().removedBeforeLines.includes(lineNo)
                ? { width: { top: 2 }, color: this.palette.removed }
                : { width: 0 });
            }, (lineNo: number): string => `g:${lineNo}`);
          }
          .padding({ top: 10, bottom: 24 })
          .backgroundColor(this.palette.subtle)
          .border({ width: { right: 0.5 }, color: this.palette.lineSubtle });

          // Editable monospace text area
          TextArea({ text: this.text, controller: this.textController })
            .fontSize(13.5)
            .lineHeight(EDITOR_LINE_HEIGHT)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .backgroundColor(Color.Transparent)
            .padding({ left: 10, right: 14, top: 10, bottom: 24 })
            .layoutWeight(1)
            .constraintSize({ minHeight: 420 })
            .onChange((val: string): void => {
              this.applyTextChange(val, true);
            })
            .onTextSelectionChange((start: number, end: number): void => {
              this.selStart = start;
              this.selEnd = end;
            });
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
      .backgroundColor(this.palette.app);

      // Liquid Glass editor accessory bar
      Row({ space: 4 }) {
        this.AccessoryButton('undo', '', false, this.undoStack.length > 0, (): void => this.performUndo());
        this.AccessoryButton('arrow-right', '', false, this.redoStack.length > 0, (): void => this.performRedo());
        Divider().vertical(true).height(16).color(this.palette.line);
        this.AccessoryButton('arrow-left', '', false, true, (): void => this.performIndent(true));
        this.AccessoryButton('arrow-right-to-line', '', false, true, (): void => this.performIndent(false));
        Divider().vertical(true).height(16).color(this.palette.line);
        this.AccessoryButton('search', this.copy().findPlaceholder, this.showFindBar, true, (): void => {
          this.showFindBar = !this.showFindBar;
        });
        Blank().layoutWeight(1);
        Text(`L${this.activeLineNumber()}`)
          .fontSize(11.5)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .padding({ right: 4 });
        this.AccessoryButton('keyboard', '', false, true, (): void => {
          this.textController.stopEditing();
        });
      }
      .width('100%')
      .padding({ left: 10, right: 10, top: 7, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: { top: 0.5 }, color: this.palette.line });
      Column().width(0).height(0).bindSheet($$this.unsavedConfirmOpen, this.UnsavedConfirmSheet, { height: SheetSize.FIT_CONTENT, showClose: false });
      Column().width(0).height(0).bindSheet($$this.conflictConfirmOpen, this.SaveConflictSheet, { height: SheetSize.FIT_CONTENT, showClose: false });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}

export async function confirmFileDrafts(context: UIContext, language: AppLanguage, palette: ThemePalette,
  items: FileDraftItem[], review: () => void): Promise<boolean> {
  const words = hostFilesCopy(language);
  const warning = items.some((item: FileDraftItem): boolean => item.draft.saveUnconfirmed)
    ? '\n\n' + words.hostSaveUnconfirmed : '';
  try {
    const answer = await context.getPromptAction().showDialog({
      title: gitFilesCopy(language).unsavedChanges,
      message: words.hostDraftWarning + warning + '\n\n' + items.map((item: FileDraftItem): string => item.path).join('\n'),
      buttons: [
        { text: words.hostReviewDrafts, color: palette.ink },
        { text: words.hostDiscardDrafts, color: palette.dangerStrong },
      ],
    });
    if (answer.index === 0) review();
    return answer.index === 1;
  } catch {
    return false;
  }
}

@Component
export struct FileDraftReview {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  items: FileDraftItem[] = [];
  onClose?: () => void;
  private owner: number = 0;

  aboutToAppear(): void {
    this.owner = this.store.fileDraftRevision;
  }

  private async copyDraft(text: string): Promise<void> {
    if (this.owner !== this.store.fileDraftRevision) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      await pasteboard.getSystemPasteboard().setData(data);
      this.store.showToast(hostFilesCopy(this.language).hostDraftCopied);
    } catch {
      this.store.showToast(hostFilesCopy(this.language).hostFailed);
    }
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.owner === this.store.fileDraftRevision) {
          Row({ space: 8 }) {
            Text(hostFilesCopy(this.language).hostLocalDraft)
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
            if (this.onClose !== undefined) {
              Button(this.language === 'zh-CN' ? '完成' : 'Done')
                .fontColor(this.palette.control).backgroundColor(this.palette.subtle)
                .onClick((): void => { this.onClose?.(); });
            }
          }.width('100%');
          ForEach(this.items, (item: FileDraftItem) => {
            Row({ space: 8 }) {
              Text(item.path).fontSize(13).fontColor(this.palette.ink2).layoutWeight(1);
              Button(hostFilesCopy(this.language).hostCopyDraft)
                .fontSize(13).fontColor(this.palette.control).backgroundColor(this.palette.subtle)
                .onClick((): void => { void this.copyDraft(item.draft.text); });
            }.width('100%');
            if (item.draft.saveUnconfirmed) {
              Text(hostFilesCopy(this.language).hostSaveUnconfirmed)
                .fontSize(13).fontColor(this.palette.warning).width('100%');
            }
            Text(item.draft.text).fontSize(14).fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink).width('100%').copyOption(CopyOptions.LocalDevice);
          }, (item: FileDraftItem): string => item.path);
        }
      }.width('100%').padding(16);
    }.width('100%').height('100%');
  }
}

// MARK: - Project File Preview Page with Bottom Liquid Glass Changes / Edit Capsule

@Component
export struct FilePreviewPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop relativePath: string = '';
  @Prop focusLine: number = 0;
  @Prop gitStatus: string = '';
  @Prop oldPath: string = '';
  @Prop editOnOpen: boolean = false;
  exit?: FileEditorExit;
  private draft?: FileDraftSession;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};
  onSaved?: () => void;

  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private content: HostFileContent | null = null;
  @State private diffResult: GitFileDiffResult | null = null;
  @State private readingDiff: boolean = false;
  @State private diffView: GitFileDiffView | null = null;
  @State private markdownReading: boolean = true;
  @State private showingDiff: boolean = false;
  @State private editing: boolean = false;
  @State private changedOnHost: boolean = false;
  private readVersion: number = 0;
  private refresh = (changed: boolean, current: () => boolean): void => {
    if (!this.draft?.current() || !current()) return;
    if (this.editing || this.draft.snapshot() !== undefined) {
      if (changed) this.changedOnHost = true;
      return;
    }
    if (this.content === null || this.content.kind === 'text') void this.reload(current, changed);
  };
  private autoEditTriggered: boolean = false;
  private exporter?: HostFileExport;
  @State private exportPercent: number = -1;
  @State private exportBusy: boolean = false;
  @State private exportError: string = '';
  private exportAction: 'share' | 'save' = 'save';
  private exportOwner: () => boolean = (): boolean => false;

  aboutToAppear(): void {
    this.draft = fileDrafts(this.store).scope(this.hostId, this.projectPath).open(this.relativePath);
    if (this.exit) {
      this.exit.refresh = this.refresh;
      this.exit.needsRead = (): boolean => this.content === null;
    }
    this.markdownReading = isMarkdownPath(this.relativePath) && this.focusLine <= 0 && !this.editOnOpen;
    void this.reload();
  }

  aboutToDisappear(): void {
    this.readVersion++;
    if (this.exit?.refresh === this.refresh) {
      this.exit.refresh = undefined;
      this.exit.needsRead = undefined;
    }
    this.exporter?.close();
    this.exporter = undefined;
    this.draft?.detach();
  }

  private copy(): GitFilesCopy {
    return gitFilesCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  async reload(active?: () => boolean, changed: boolean = false): Promise<void> {
    const version = ++this.readVersion;
    if (!this.hostId || !this.projectPath || !this.relativePath) {
      this.loading = false;
      return;
    }
    this.readingDiff = false;
    const previous = this.content;
    const quiet = active !== undefined && previous !== null;
    const current = (): boolean => version === this.readVersion && !!this.draft?.current() &&
      (this.exit?.canRead?.() ?? true) && (!active || active());
    const protectedText = (): boolean => active !== undefined && (this.editing || this.draft?.snapshot() !== undefined);
    const canSend = (): boolean => current() && !protectedText();
    if (!canSend()) {
      this.loading = false;
      if (!this.store.hostOnline(this.hostId)) this.errorText = projectFilesText(this.language).offlinePreview;
      return;
    }
    this.loading = !quiet;
    this.errorText = '';
    try {
      const read = this.store.readProjectFile(this.hostId, this.projectPath, this.relativePath, canSend);
      const diff = this.previewDiff(canSend).catch((): GitFileDiffResult | null => null);
      const content = await read;
      if (!current() || this.content !== previous) return;
      if (protectedText()) {
        if (changed) this.changedOnHost = true;
        return;
      }
      if (content.path !== this.relativePath) throw new Error(hostFilesCopy(this.language).hostReadOnly);
      this.changedOnHost = false;
      if (!quiet || !sameFileContent(previous, content)) {
        this.content = content;
        this.setDiffResult(null);
      }
      this.loading = false;
      this.readingDiff = true;
      const baseline = this.content;
      if ((this.editOnOpen || this.draft?.snapshot() !== undefined) && !this.autoEditTriggered && this.canEdit()) {
        this.autoEditTriggered = true;
        this.editing = true;
      }
      const result = await diff;
      if (!current()) return;
      if (this.content === baseline) this.setDiffResult(result);
      // A save can replace the body without starting a new read. Only keep the Git side.
      else if (result && result.oldText !== undefined) this.setSavedDiff(result, this.fileText());
    } catch (err) {
      if (!current()) return;
      if (changed && protectedText()) this.changedOnHost = true;
      if (!quiet) this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      if (version === this.readVersion) {
        this.loading = false;
        this.readingDiff = false;
      }
    }
  }

  private canExport(): boolean {
    const content = this.content;
    return !this.loading && !this.errorText && content !== null && content.path === this.relativePath &&
      ['text', 'binary', 'media', 'too-large', 'unsupported'].includes(content.kind) && this.localDrafts().length === 0 &&
      isValidProjectRelativePath(this.relativePath) && this.relativePath !== '~' && !/^(?:[A-Za-z]:|~[\\/])/.test(this.relativePath);
  }

  private exportMenu(): MenuElement[] {
    const words = hostFilesCopy(this.language);
    return [
      { value: words.hostShare, action: (): void => { void this.exportFile('share'); } },
      { value: words.hostDownload, action: (): void => { void this.exportFile('save'); } },
    ];
  }

  private async exportFile(action: 'share' | 'save'): Promise<void> {
    const content = this.content;
    const draft = this.draft;
    if (!this.canExport() || !content || !draft?.current() || this.exportBusy || this.editing || this.showingDiff) return;
    const host = this.hostId;
    const project = this.projectPath;
    const path = this.relativePath;
    const exporter = this.exporter ?? new HostFileExport();
    this.exporter = exporter;
    const sameFile = (): boolean => this.exporter === exporter && draft.current() && this.hostId === host &&
      this.projectPath === project && this.relativePath === path;
    const current = (): boolean => sameFile() && this.content === content;
    this.exportBusy = true;
    this.exportError = '';
    this.exportAction = action;
    this.exportOwner = sameFile;
    try {
      const guard = this.store.hostWriteGuard(host);
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const error = await exporter.run(context, fileBasename(path), action, (): boolean => current() && guard(),
        (percent: number): void => { if (current()) this.exportPercent = percent; },
        async (task: HostFileDownload, sink: HostFileSink): Promise<boolean> => {
          if (action === 'share' && content.kind === 'text' && content.text !== undefined) {
            await task.writeText(sink, content.text);
          } else {
            await task.receive(this.store.requireHostClient(host), path, project, sink);
          }
          return true;
        });
      if (sameFile()) {
        if (error === 'hostChanged' && guard() && this.content !== content) {
          this.exportError = this.content?.kind === 'missing' ? 'not_found' : 'fileChanged';
        } else {
          this.exportError = error;
        }
      }
    } catch {
      if (sameFile()) this.exportError = 'offline';
    } finally {
      if (this.exporter === exporter) {
        this.exportBusy = false;
        this.exportPercent = -1;
      }
    }
  }

  // The preview may have read the changed file again since, so only the file has to be the same.
  private canRetryExport(): boolean {
    return this.exportError === 'fileChanged' && this.store.hostOnline(this.hostId) && this.canExport() && this.exportOwner();
  }

  private retryExport(): void {
    if (this.canRetryExport()) void this.exportFile(this.exportAction);
  }

  private localDrafts(): FileDraftItem[] {
    const draft = this.draft?.snapshot();
    if (draft === undefined || this.canEdit()) return [];
    return [{ path: this.relativePath, draft }];
  }

  private fileText(): string {
    return this.content?.text ?? '';
  }

  private fileSize(): number {
    if (this.content?.size !== undefined) return this.content.size;
    return utf8ByteLength(this.fileText());
  }

  private writeLimit(): number {
    if (this.content?.limit !== undefined && this.content.limit > 0) return this.content.limit;
    return fileWriteLimitFor(this.relativePath);
  }

  private canEdit(): boolean {
    if (this.errorText || this.content === null) return false;
    if (this.content.kind !== 'text' || this.content.text === undefined || !this.content.version) return false;
    if (this.content.editable === false) return false;
    return this.fileSize() <= this.writeLimit();
  }

  private readOnlyReason(): string {
    if (this.content === null || this.canEdit()) return '';
    if (this.content.kind === 'too-large' || this.fileSize() > this.writeLimit()) {
      return this.copy().readOnlyTooLarge;
    }
    if (!this.content.version && this.content.kind === 'text') return hostFilesCopy(this.language).hostVersion;
    if (this.content.editable === false || this.content.kind !== 'text' || this.content.text === undefined) {
      return this.copy().readOnlyNonUtf8;
    }
    return '';
  }

  private async previewDiff(current: () => boolean): Promise<GitFileDiffResult> {
    const host = this.hostId;
    const project = this.projectPath;
    const path = this.relativePath;
    const oldPath = this.oldPath || null;
    const initial = await this.store.gitFileDiff(host, project, path, oldPath, null, current);
    if (!current() || oldPath || !initial || initial.binary || initial.oldText !== undefined || initial.patch ||
      initial.tooLargeReason === 'long-lines' || initial.tooLargeReason === 'diff-too-large' ||
      this.gitStatus === 'added' || this.gitStatus === 'untracked') return initial;

    // Search results and restored drafts can open before the tree knows about a rename.
    const status = await this.store.gitFullStatus(host, project, current).catch((): GitRepoStatus | null => null);
    if (!current() || (status && !status.repo)) return initial;
    const folder = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '');
    const root = status?.repo ? folder(status.repo.root) + '/' : '';
    const base = folder(project);
    if (status?.projectPath && folder(status.projectPath) !== base) return initial;
    const target = root && base.startsWith(root) ? base.slice(root.length) + '/' + path : path;
    if (!isValidProjectRelativePath(target)) return initial;
    try {
      const changes = await this.store.gitChangesDetailed(host, project, current);
      if (!current()) return initial;
      const source = changes.find(change => change.path === target)?.oldPath ?? null;
      if (path === target && !source) return initial;
      return await this.store.gitFileDiff(host, project, target, source, null, current);
    } catch {
      return initial;
    }
  }

  private setSavedDiff(diff: GitFileDiffResult, text: string): void {
    this.setDiffResult({
      path: diff.path,
      oldText: diff.oldText,
      newText: text,
      binary: diff.binary,
      tooLarge: diff.tooLarge,
    });
  }

  private setDiffResult(diff: GitFileDiffResult | null): void {
    this.diffResult = diff;
    this.diffView = diff !== null ? resolveGitFileDiffView(diff) : null;
  }

  private resolvedDiffKind(): string {
    return this.diffView !== null ? this.diffView.kind : '';
  }

  private resolvedDiffFile(): DiffFile {
    const view = this.diffView;
    if (view !== null && (view.kind === 'patch' || view.kind === 'full')) {
      return view.diff;
    }
    return { path: this.diffResult?.path ?? this.relativePath, added: 0, removed: 0, lines: [] };
  }

  private resolvedDiffNotice(): string {
    const view = this.diffView;
    return view !== null ? gitFileDiffNoticeText(view, this.language) : '';
  }

  private hasUncommittedDiff(): boolean {
    if (this.readingDiff && this.diffResult === null) return false;
    if (this.gitStatus.length > 0) return true;
    if (this.diffResult === null || this.diffResult.binary) return false;
    if (this.diffView !== null && this.diffView.kind === 'patch') return true;
    if (this.diffResult.tooLarge) return false;
    const oldText = this.diffResult.oldText ?? '';
    const newText = this.diffResult.newText ?? this.fileText();
    return oldText !== newText;
  }

  private lineChanges(): EditorLineChanges {
    const oldText = this.diffResult !== null && !this.diffResult.binary ? this.diffResult.oldText : undefined;
    const isNew = this.gitStatus === 'added' || this.gitStatus === 'untracked';
    return computeEditorLineChanges(oldText, this.fileText(), isNew);
  }

  private lineItems(): EditorLineItem[] {
    const text = this.fileText();
    if (text.length === 0) return [];
    const raw = text.endsWith('\n') ? text.slice(0, text.length - 1).split('\n') : text.split('\n');
    const out: EditorLineItem[] = [];
    for (let i = 0; i < raw.length; i++) {
      out.push({ num: i + 1, text: raw[i] });
    }
    return out;
  }

  private cachedMarkdownSource: string = '';
  private cachedMarkdownBlocks: MarkdownBlock[] = [];

  private markdownBlocks(): MarkdownBlock[] {
    const text = this.fileText();
    if (text !== this.cachedMarkdownSource || this.cachedMarkdownBlocks.length === 0) {
      this.cachedMarkdownSource = text;
      this.cachedMarkdownBlocks = parseMarkdown(text, { allowReplyCards: false });
    }
    return this.cachedMarkdownBlocks;
  }

  private tokenColor(kind: string): string {
    if (kind === 'keyword') return this.palette.syntaxKeyword;
    if (kind === 'string') return this.palette.syntaxString;
    if (kind === 'number') return this.palette.syntaxNumber;
    if (kind === 'function') return this.palette.syntaxFunction;
    if (kind === 'type') return this.palette.syntaxType;
    if (kind === 'comment') return this.palette.syntaxComment;
    return this.palette.ink;
  }

  private copyAllText(): void {
    const text = this.fileText();
    if (text.length === 0) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard.getSystemPasteboard().setData(data);
      this.store.showToast(this.zh() ? '已复制文件内容' : 'Copied file contents');
    } catch {
      // Ignore pasteboard unavailability in preview/test environments.
    }
  }

  build() {
    if (this.editing) {
      FileEditorPage({
        store: this.store,
        hostId: this.hostId,
        projectPath: this.projectPath,
        relativePath: this.relativePath,
        draft: this.draft,
        exit: this.exit,
        writeLimit: this.writeLimit(),
        changedOnHost: this.changedOnHost,
        initialText: this.fileText(),
        initialVersion: this.content?.version ?? '',
        baselineOldText: this.diffResult?.oldText ?? '',
        hasGitBaseline: this.diffResult !== null && this.diffResult.oldText !== undefined,
        palette: this.palette,
        language: this.language,
        isDark: this.isDark,
        onClose: (): void => {
          this.editing = false;
          if (this.changedOnHost && !this.draft?.snapshot()) void this.reload((): boolean => !this.editing);
        },
        onSaved: (nextText: string, nextVersion: string, nextSize: number): void => {
          this.changedOnHost = false;
          if (this.content !== null) {
            const updated: HostFileContent = {
              kind: 'text',
              path: this.content.path,
              size: nextSize,
              text: nextText,
              version: nextVersion,
              editable: true,
              limit: this.content.limit,
            };
            this.content = updated;
          }
          if (this.diffResult !== null) this.setSavedDiff(this.diffResult, nextText);
          this.onSaved?.();
        },
      });
    } else if (this.showingDiff && this.diffResult !== null) {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Row() { BackArrow({ iconSize: 16, tint: this.palette.ink, onBack: (): void => { this.showingDiff = false; } }); }
            .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '返回' : 'Back')
            .onClick((): void => { this.showingDiff = false; });
          Column({ space: 1 }) {
            Text(fileBasename(this.relativePath))
              .fontSize(15).fontWeight(600).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.copy().changesTitle)
              .fontSize(11.5).fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });

        Divider().color(this.palette.lineSubtle);

        Scroll() {
          Column({ space: 10 }) {
            if (this.resolvedDiffKind() === 'patch' || this.resolvedDiffKind() === 'full') {
              if (this.resolvedDiffKind() === 'patch') {
                Text(yuyuUiCopy(this.language).diffPartialPatchNotice)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                  .borderRadius(8)
                  .backgroundColor(this.palette.subtle);
              }
              DiffBlock({
                diff: this.resolvedDiffFile(),
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                language: this.language,
              });
            } else {
              Text(this.resolvedDiffNotice())
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
            }
          }.padding(12);
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%');
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);
    } else {
      Stack({ alignContent: Alignment.BottomEnd }) {
        Column({ space: 0 }) {
          // Top bar
          Row({ space: 10 }) {
            Row() { BackArrow({ iconSize: 16, tint: this.palette.ink, onBack: (): void => this.onClose() }); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
              .accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.language === 'zh-CN' ? '返回' : 'Back')
              .onClick((): void => this.onClose());

            Column({ space: 1 }) {
              Text(fileBasename(this.relativePath))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              if (fileDirname(this.relativePath).length > 0) {
                Text(fileDirname(this.relativePath))
                  .fontSize(11)
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            if (isMarkdownPath(this.relativePath) && this.content?.kind === 'text') {
              Row({ space: 2 }) {
                Text(this.copy().readingView)
                  .fontSize(11.5)
                  .fontWeight(this.markdownReading ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(this.markdownReading ? this.palette.onFill : this.palette.ink2)
                  .padding({ left: 9, right: 9, top: 4, bottom: 4 })
                  .borderRadius(999)
                  .backgroundColor(this.markdownReading ? this.palette.inkFill : Color.Transparent)
                  .onClick((): void => { this.markdownReading = true; });
                Text(this.copy().sourceView)
                  .fontSize(11.5)
                  .fontWeight(!this.markdownReading ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(!this.markdownReading ? this.palette.onFill : this.palette.ink2)
                  .padding({ left: 9, right: 9, top: 4, bottom: 4 })
                  .borderRadius(999)
                  .backgroundColor(!this.markdownReading ? this.palette.inkFill : Color.Transparent)
                  .onClick((): void => { this.markdownReading = false; });
              }
              .padding(2)
              .borderRadius(999)
              .backgroundColor(this.palette.subtle);
            }

            if (this.content?.kind === 'text' && this.localDrafts().length === 0) {
              Row() { YuyuIcon({ icon: 'copy', iconSize: 15, tint: this.palette.ink2 }); }
                .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
                .justifyContent(FlexAlign.Center)
                .onClick((): void => this.copyAllText());
            }
            if (this.canExport()) {
              Row() { YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink2 }); }
                .width(36).height(36).justifyContent(FlexAlign.Center)
                .accessibilityText(hostFilesCopy(this.language).hostMore)
                .enabled(!this.exportBusy).bindMenu(this.exportMenu());
            }
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .alignItems(VerticalAlign.Center);

          Divider().color(this.palette.lineSubtle);

          if (this.exportPercent >= 0) {
            Row({ space: 12 }) {
              Text(hostFilesCopy(this.language).hostDownloading + ' ' + this.exportPercent + '%')
                .fontSize(14).fontColor(this.palette.ink).layoutWeight(1);
              Button(this.copy().cancel).height(34).fontSize(14).fontColor(this.palette.control)
                .backgroundColor(this.palette.controlTint).onClick((): void => this.exporter?.cancel());
            }.width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 });
          } else if (this.exportError) {
            Row({ space: 12 }) {
              Text(fileExportError(this.language, this.exportError))
                .fontColor(this.palette.dangerStrong).fontSize(14).layoutWeight(1);
              if (this.canRetryExport()) {
                Button(projectFilesText(this.language).retry).constraintSize({ minHeight: 36 })
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 }).responseRegion(minTouchRegion(36))
                  .fontSize(14).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                  .onClick((): void => this.retryExport());
              }
            }.width('100%').padding(12);
          }
          if (this.changedOnHost) {
            Text(projectFilesText(this.language).changedOnHost).fontSize(12.5).fontColor(this.palette.warning);
          }
          if (this.localDrafts().length > 0) {
            Column({ space: 8 }) {
              if (this.loading) {
                TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
              } else {
                Text(this.errorText || this.readOnlyReason()).fontSize(13).fontColor(this.palette.ink2);
                Button(this.zh() ? '重试' : 'Retry').height(36)
                  .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                  .enabled(this.store.hostOnline(this.hostId))
                  .onClick((): void => { void this.reload(); });
              }
              FileDraftReview({
                store: this.store, palette: this.palette, language: this.language, items: this.localDrafts(),
              }).layoutWeight(1);
            }.layoutWeight(1).width('100%');
          } else if (this.loading) {
            Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
              .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
          } else if (this.errorText.length > 0) {
            Column({ space: 10 }) {
              Text(this.errorText).fontSize(13.5).fontColor(this.palette.danger).textAlign(TextAlign.Center);
              Button(this.zh() ? '重试' : 'Retry')
                .height(36).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
                .enabled(this.store.hostOnline(this.hostId))
                .onClick((): void => { void this.reload(); });
            }.layoutWeight(1).width('100%').padding(24).justifyContent(FlexAlign.Center);
          } else if (this.content === null || this.content.kind !== 'text') {
            Column({ space: 8 }) {
              YuyuIcon({ icon: 'file', iconSize: 28, tint: this.palette.faint });
              Text(this.readOnlyReason().length > 0
                ? this.readOnlyReason()
                : (this.zh() ? '无法以文本预览此文件' : 'This file cannot be previewed as text.'))
                .fontSize(14).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
              Text(formatByteSize(this.fileSize()))
                .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
            }.layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
          } else if (this.fileText().length === 0) {
            Column({ space: 8 }) {
              Text(this.copy().fileEmpty).fontSize(14).fontColor(this.palette.ink3);
            }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
          } else if (isMarkdownPath(this.relativePath) && this.markdownReading) {
            Scroll() {
              Column({ space: 12 }) {
                HostMarkdownText({
                  store: this.store,
                  hostId: this.hostId,
                  blocks: this.markdownBlocks(),
                  palette: this.palette,
                  language: this.language,
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                });
                this.FactsFooter();
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 88 })
              .alignItems(HorizontalAlign.Start);
            }
            .align(Alignment.Top)
            .layoutWeight(1)
            .width('100%');
          } else {
            Scroll() {
              Column({ space: 0 }) {
                ForEach(this.lineItems(), (item: EditorLineItem) => {
                  Row({ space: 0 }) {
                    // Diff gutter + line number
                    Row({ space: 4 }) {
                      Column()
                        .width(3)
                        .height(this.lineChanges().changedLines.includes(item.num) ? 18 : 0)
                        .borderRadius(1.5)
                        .backgroundColor(this.palette.added);
                      Text(`${item.num}`)
                        .fontSize(11)
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(item.num === this.focusLine ? this.palette.control : this.palette.faint)
                        .textAlign(TextAlign.End)
                        .layoutWeight(1);
                    }
                    .width(44)
                    .padding({ left: 4, right: 8 })
                    .alignItems(VerticalAlign.Center);

                    // Syntax-highlighted code line
                    Text() {
                      ForEach(tokenizeCodeLine(item.text), (tok: SyntaxToken, idx: number) => {
                        Span(tok.text)
                          .fontColor(this.tokenColor(tok.kind))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontSize(scaledFont(12.5, this.store.textSizeIndex));
                      }, (tok: SyntaxToken, idx: number): string => `${item.num}:${idx}:${tok.kind}`);
                    }
                    .lineHeight(19)
                    .layoutWeight(1)
                    .padding({ right: 14 });
                  }
                  .width('100%')
                  .padding({ top: 1, bottom: 1 })
                  .backgroundColor(item.num === this.focusLine ? this.palette.controlTint : Color.Transparent)
                  .border(this.lineChanges().removedBeforeLines.includes(item.num)
                    ? { width: { top: 2 }, color: this.palette.removed }
                    : { width: 0 });
                }, (item: EditorLineItem): string => `l:${item.num}:${item.text}`);

                Column() {
                  this.FactsFooter();
                }.padding({ left: 14, right: 14, top: 16, bottom: 88 });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
            .align(Alignment.Top)
            .layoutWeight(1)
            .width('100%');
          }
        }
        .width('100%')
        .height('100%');

        // Bottom-trailing Liquid Glass `Changes` / `Edit` floating capsule
        if (!this.loading && !this.exportBusy && this.content !== null && this.localDrafts().length === 0 && (this.hasUncommittedDiff() || this.canEdit())) {
          Row({ space: 2 }) {
            if (this.hasUncommittedDiff()) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'git-compare', iconSize: 15, tint: this.palette.ink });
                Text(this.copy().changesTitle)
                  .fontSize(13.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
              }
              .height(40)
              .padding({ left: 14, right: 14 })
              .borderRadius(999)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                if (this.diffResult !== null) {
                  this.showingDiff = true;
                } else {
                  void this.reload();
                }
              });
            }
            if (this.hasUncommittedDiff() && this.canEdit()) {
              Divider().vertical(true).height(18).color(this.palette.line);
            }
            if (this.canEdit()) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'edit', iconSize: 15, tint: this.palette.control });
                Text(this.copy().editAction)
                  .fontSize(13.5)
                  .fontWeight(600)
                  .fontColor(this.palette.control);
              }
              .height(40)
              .padding({ left: 14, right: 16 })
              .borderRadius(999)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => { this.editing = true; });
            }
          }
          .padding(4)
          .borderRadius(999)
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          })
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 14, color: '#24000000', offsetY: 4 })
          .margin({ right: 16, bottom: 18 });
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);
    }
  }

  @Builder
  private FactsFooter() {
    Column({ space: 4 }) {
      Text(`${formatByteSize(this.fileSize())} · ${this.lineItems().length} ${this.zh() ? '行' : 'lines'}`)
        .fontSize(11.5)
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink3);
      if (this.lineChanges().changedLines.length > 0) {
        Text(formatCopyTemplate(
          this.copy().changedSinceLastCommit,
          'count',
          `${this.lineChanges().changedLines.length}`,
        ))
          .fontSize(11.5)
          .fontColor(this.palette.added);
      }
      if (this.readOnlyReason().length > 0) {
        Text(this.readOnlyReason())
          .fontSize(11.5)
          .fontColor(this.palette.warning);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
