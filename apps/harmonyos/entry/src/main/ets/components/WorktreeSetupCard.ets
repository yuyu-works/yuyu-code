import type { SessionWorktree } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { WorktreeSetupLog } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { worktreeSetupText } from '../yuyu/YuyuWorktreeText';

class SetupOutput implements IDataSource {
  private listeners: Set<DataChangeListener> = new Set();
  private lines: string[] = [];
  private text: string = '';
  private end?: number;

  totalCount(): number { return this.lines.length; }
  getData(index: number): string { return this.lines[index]; }
  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.add(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners.delete(listener); }

  readFrom(): number | undefined {
    if (this.end === undefined || this.text.length === 0) return undefined;
    return Math.max(0, this.end - Math.min(256, this.text.length));
  }

  // The host resets offsets after copying files. Only join output with a matching overlap.
  extend(from: number, read: WorktreeSetupLog): WorktreeSetupLog | undefined {
    if (from === 0 || this.end === undefined || read.start !== from) return read;
    const overlap = this.end - from;
    if (!read.log.startsWith(this.text.slice(-overlap))) return undefined;
    const log = (this.text + read.log.slice(overlap)).slice(-256 * 1024);
    return { log, end: read.end };
  }

  update(read: WorktreeSetupLog): boolean {
    this.end = read.end;
    const next = read.log;
    if (this.text === next) return false;
    this.text = next;
    this.lines = next.length > 0 ? next.replace(/\r?\n$/, '').split(/\r?\n/) : [];
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
    return true;
  }

  tail(count: number): string {
    return this.lines.slice(-count).join('\n').slice(-2000);
  }
}

@Component
export struct WorktreeSetupCard {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop @Watch('sync') sessionId: string;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage;
  @Prop textSizeIndex: number;
  @State private phase: string = '';
  @State private load: 'loading' | 'ready' | 'unsupported' | 'offline' | 'error' = 'loading';
  @State private preview: string = '';
  @State private empty: boolean = true;
  @State private expanded: boolean = false;
  @State private pending: boolean = false;
  @State private problem: 'refused' | 'unconfirmed' | '' = '';
  private output: SetupOutput = new SetupOutput();
  private scroller: Scroller = new Scroller();
  private follow: boolean = true;
  private asking: boolean = false;
  private boundId: string = '';
  private tree?: SessionWorktree;
  private retryAcknowledgedAt?: number;
  private connection: number = -1;
  private fallback: string = '';
  private generation: number = 0;
  private poll: number = -1;
  private wait: number = -1;

  aboutToAppear(): void { this.sync(); }

  aboutToDisappear(): void {
    this.reset();
    this.boundId = '';
    this.phase = '';
  }

  private reset(keepOutput: boolean = false): void {
    this.generation++;
    clearTimeout(this.poll);
    clearTimeout(this.wait);
    this.asking = false;
    this.pending = false;
    this.retryAcknowledgedAt = undefined;
    if (!keepOutput) this.expanded = false;
    this.follow = true;
    this.output.update({ log: '' });
    this.empty = true;
  }

  private sameTree(tree?: SessionWorktree): boolean {
    if (tree?.state === 'setup-failed' && this.retryAcknowledgedAt !== undefined &&
        this.store.worktreeFailureRevision(this.sessionId) !== this.retryAcknowledgedAt) {
      return false;
    }
    return this.boundId === this.sessionId && (tree?.state ?? '') === this.phase && (tree === this.tree ||
      (tree?.path === this.tree?.path && tree?.branch === this.tree?.branch &&
        tree?.externalWorktree === this.tree?.externalWorktree &&
        JSON.stringify(tree?.failure) === JSON.stringify(this.tree?.failure)));
  }

  private sync(): void {
    const summary = this.store.activeSummary;
    const tree = summary?.id === this.sessionId ? summary.worktree : undefined;
    const phase = tree?.state ?? '';
    const online = summary !== undefined && this.store.hostOnline(summary.hostId);
    const connection = this.store.readySession === this.sessionId && summary !== undefined &&
      this.store.desktopReachable(summary.hostId) ? this.store.hostConnectionGeneration(summary.hostId) : (online ? -1 : -2);
    const sameTree = this.sameTree(tree);
    const keepOutput = this.boundId === this.sessionId && connection === this.connection &&
      tree?.path === this.tree?.path && (phase === 'setup' || phase === 'setup-failed');
    this.tree = tree;
    if (sameTree && connection === this.connection) return;
    this.problem = sameTree ? (this.pending ? 'unconfirmed' : this.problem) : '';
    this.reset(keepOutput);
    this.boundId = this.sessionId;
    this.connection = connection;
    this.phase = phase;
    this.load = online ? 'loading' : 'offline';
    this.fallback = (tree?.failure?.message ?? '').trimEnd().split(/\r?\n/).slice(-6).join('\n').slice(-2000);
    this.preview = this.fallback;
    if (connection >= 0 && (phase === 'setup' || phase === 'setup-failed')) void this.read();
  }

  private async read(): Promise<void> {
    const generation = this.generation;
    try {
      const from = this.output.readFrom();
      let read = await this.store.worktreeSetupLog(this.sessionId, from);
      if (generation !== this.generation) return;
      if (read !== null && from !== undefined) {
        read = this.output.extend(from, read) ?? await this.store.worktreeSetupLog(this.sessionId);
        if (generation !== this.generation) return;
      }
      if (read === null) {
        this.load = 'unsupported';
        return;
      }
      this.load = 'ready';
      // The host only clears the last command's log after local files have been copied.
      const changed = this.tree?.failure?.stage === 'copy'
        ? this.output.update({ log: this.tree.failure.message }) : this.output.update(read);
      this.empty = this.output.totalCount() === 0;
      this.preview = this.output.tail(this.phase === 'setup' ? 1 : 6) || this.fallback;
      if (changed && this.expanded && this.follow && !this.empty) {
        this.scroller.scrollToIndex(this.output.totalCount() - 1, false, ScrollAlign.END);
      }
      if (this.phase === 'setup') this.poll = setTimeout((): void => { void this.read(); }, 2000);
    } catch {
      if (generation === this.generation) this.load = 'error';
    }
  }

  private askSkip(): void {
    if (this.asking || this.pending) return;
    this.asking = true;
    const generation = this.generation;
    const words = worktreeSetupText(this.lang);
    const dismiss = (): void => {
      if (generation === this.generation) this.asking = false;
    };
    this.getUIContext().showAlertDialog({
      title: words.question, message: words.consequence, autoCancel: true, cancel: dismiss,
      primaryButton: { value: words.cancel, fontColor: this.palette.ink2, action: dismiss },
      secondaryButton: {
        value: words.confirm, fontColor: this.palette.dangerStrong,
        action: (): void => {
          if (generation !== this.generation || !this.asking) return;
          dismiss();
          void this.run('skip');
        },
      },
    });
  }

  private async run(action: 'retry' | 'skip'): Promise<void> {
    if (this.pending || this.asking || this.load !== 'ready' || this.phase !== 'setup-failed') return;
    const generation = this.generation;
    this.sync();
    if (generation !== this.generation) return;
    this.pending = true;
    this.problem = '';
    const failed = (refused: boolean): void => {
      if (generation !== this.generation) return;
      this.retryAcknowledgedAt = undefined;
      this.pending = false;
      this.problem = refused ? 'refused' : 'unconfirmed';
    };
    const current = (): boolean => generation === this.generation && this.sameTree(this.store.activeSummary?.worktree);
    try {
      const supported = await this.store.runWorktreeSetup(this.sessionId, action, current, (revision: number): void => {
        if (generation === this.generation) this.retryAcknowledgedAt = revision;
      });
      if (generation !== this.generation) return;
      if (!supported) {
        this.load = 'unsupported';
        this.pending = false;
        return;
      }
      // A void reply only acknowledges the action. If its event never arrives, read state once.
      this.wait = setTimeout((): void => {
        if (!current()) return;
        void this.store.recheckWorktreeSetup(this.sessionId, current).then((): void => {
          if (generation !== this.generation) return;
          this.sync();
          if (this.pending) failed(false);
        }, (): void => failed(false));
      }, 15000);
    } catch (error) {
      failed(error instanceof HostCallError && error.code !== 'invalid_message');
    }
  }

  private reason(): string {
    const failure = this.store.activeSummary?.worktree?.failure;
    const words = worktreeSetupText(this.lang);
    if (failure === undefined) return '';
    if (failure.stage === 'copy') return words.copyFailed;
    if (failure.timedOut) return words.timedOut;
    if (failure.exitCode === undefined) return words.stopped;
    return words.exitCode.replace('{code}', String(failure.exitCode));
  }

  @Builder
  private OutputSheet() {
    Column({ space: 10 }) {
      Row() {
        Text(worktreeSetupText(this.lang).outputTitle)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
        Button(worktreeSetupText(this.lang).done)
          .fontColor(this.palette.control).backgroundColor(this.palette.subtle)
          .onClick((): void => { this.expanded = false; });
      }.width('100%');
      if (this.load === 'error') {
        Text(worktreeSetupText(this.lang).readError).fontColor(this.palette.danger);
      } else if (this.empty) {
        Text(worktreeSetupText(this.lang).empty).fontColor(this.palette.ink2);
      }
      List({ scroller: this.scroller, initialIndex: Math.max(0, this.output.totalCount() - 1) }) {
        LazyForEach(this.output, (line: string) => {
          ListItem() {
            Text(line || ' ').fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink).fontSize(scaledFont(12.5, this.textSizeIndex))
              .copyOption(CopyOptions.LocalDevice).width('100%');
          }
        }, (line: string, index: number): string => String(index) + ':' + line);
      }
      .width('100%').layoutWeight(1).cachedCount(1)
      .onDidScroll((offset: number, state: ScrollState): void => {
        if (state !== ScrollState.Idle) this.follow = this.scroller.isAtEnd();
        else if (offset < 0) this.follow = false;
      });
    }.width('100%').height('100%').padding(16).backgroundColor(this.palette.card);
  }

  @Builder
  private Controls() {
    if (this.load === 'ready') {
      if (this.phase === 'setup-failed' && this.store.canRunWorktreeSetup(this.sessionId)) {
        Row({ space: 8 }) {
          Button(worktreeSetupText(this.lang).retry)
            .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg).enabled(!this.pending)
            .onClick((): void => { void this.run('retry'); });
          Button(worktreeSetupText(this.lang).skip)
            .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle).enabled(!this.pending)
            .onClick((): void => this.askSkip());
        }
      }
      Button(worktreeSetupText(this.lang).output)
        .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.control)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => {
          this.follow = true;
          this.expanded = true;
          if (this.phase === 'setup-failed') void this.read();
        });
    } else if (this.load === 'error') {
      Text(worktreeSetupText(this.lang).readError).fontColor(this.palette.danger);
      Button(worktreeSetupText(this.lang).reload)
        .fontColor(this.palette.control).backgroundColor(this.palette.subtle)
        .onClick((): void => { this.load = 'loading'; void this.read(); });
    } else {
      Text(this.load === 'loading' ? worktreeSetupText(this.lang).loading :
        this.load === 'offline' ? worktreeSetupText(this.lang).offline : worktreeSetupText(this.lang).unsupported)
        .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
    }
  }

  build() {
    if (this.phase === 'creating' || this.phase === 'setup' || this.phase === 'setup-failed') {
      Column({ space: 8 }) {
        Text(this.phase === 'creating' ? worktreeSetupText(this.lang).creating :
          this.phase === 'setup' ? worktreeSetupText(this.lang).preparing : worktreeSetupText(this.lang).failed)
          .fontColor(this.phase === 'setup-failed' ? this.palette.dangerStrong : this.palette.ink)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(FontWeight.Medium);
        if (this.phase === 'setup-failed' && this.reason().length > 0) {
          Text(this.reason()).fontColor(this.palette.ink2).fontSize(scaledFont(13, this.textSizeIndex));
        }
        if (this.phase !== 'creating') {
          if (this.preview.length > 0) {
            Text(this.preview).fontFamily(MONO_FONT_FAMILY).width('100%')
              .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink)
              .maxLines(this.phase === 'setup' ? 1 : 6).padding(10)
              .backgroundColor(this.palette.subtle).borderRadius(10);
          }
          if (this.pending || this.problem !== '') {
            Text(this.pending ? worktreeSetupText(this.lang).waiting :
              this.problem === 'refused' ? worktreeSetupText(this.lang).refused : worktreeSetupText(this.lang).unconfirmed)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.pending ? this.palette.ink2 : this.palette.dangerStrong);
          }
          this.Controls();
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding(14)
      .backgroundColor(this.palette.card).borderRadius(16).border({ width: 1, color: this.palette.line })
      .bindSheet($$this.expanded, this.OutputSheet, { height: SheetSize.LARGE, showClose: false });
    }
  }
}
