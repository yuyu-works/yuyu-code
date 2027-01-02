import { LengthMetrics } from '@kit.ArkUI';
import { isHostOfflineErrorCode, OverviewBucket, overviewDocumentExcerpt, stepSessionHost, stepSessionKey } from '@yuyu/kit';
import type {
  ArtifactSummary, HandedDocument, HostSummary, PlanStep, RoundView, SessionOutputArtifact, SessionOutputs, SessionSummary,
  TaskDeliverable, TaskStepSummary, TaskViewSummary,
} from '@yuyu/kit';
import { PinPlaceSheet } from '../../components/PinPlaceSheet';
import type { PinTarget } from '../../components/PinPlaceSheet';
import type { AppStore } from '../../state/AppStore';
import { HostCallError, HostRequestNotStarted, isUnsentHostRequest } from '../../state/HostSessions';
import { securityLock } from '../../state/SecurityLockStore';
import { BarSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { formatRoutineSchedule } from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import { damagedPairingsStrings } from '../../theme/DamagedPairingsStrings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { formatRelativeTimestamp } from '../../theme/WorkflowStrings';
import {
  claimOverviewAction, overviewNote, overviewPinTarget, overviewRetryId, OverviewSelection, releaseOverviewAction,
} from './YuyuOverviewActions';
import type { OverviewAction } from './YuyuOverviewActions';
import { YuyuOverviewFlowViews } from './YuyuOverviewFlowViews';
import { overviewBotTarget, overviewStatus, overviewStepName, overviewStepState } from './YuyuOverviewStore';
import type { OverviewWorkItem } from './YuyuOverviewStore';
import { missingTargetComputerKind, targetComputerNotPairedText } from '../YuyuWorkflowText';
import { overviewCount, overviewWords } from './YuyuOverviewText';
import { routineAgentLabel } from './YuyuRoutineCardParts';
import type { OverviewWords } from './YuyuOverviewText';

@Component
export struct YuyuOverviewDetailPage {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop @Watch('sync') item: OverviewWorkItem;
  @Prop @Watch('sync') initialStep: string = '';
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop bottomInset: number = 0;
  @Prop busy: boolean = false;
  @Prop @Watch('sync') pageVisible: boolean = true;
  onClose: () => void = () => {};
  onOpenSession: (id: string) => void = () => {};
  onOpenTask: (host: string, task: string) => void = () => {};
  onOpenRoutine: (host: string, routine: string) => void = () => {};
  onOpenBot: (host: string, bot: string) => void = () => {};
  onOpenRequest: (host: string, key: string) => void = () => {};
  onOpenInbox: (host: string, key: string) => void = () => {};
  onOpenDocument: (host: string, task: string, artifact: string, version: number, title: string, round: string) => void = () => {};
  onOpenArtifactLink: (url: string, host: string) => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onAct: (item: OverviewWorkItem, action: OverviewAction, title?: string) => void = () => {};
  onRepairPairing?: () => void;

  @State private selected: string = '';
  @State private excerpt: string = '';
  @State private rename: boolean = false;
  @State private name: string = '';
  @State private pin: PinTarget | null = null;
  @State private revision: number = 0;
  private pinGuard?: OverviewSelection;
  private ready: boolean = false;
  private lastDetail: string = '';
  private loaded: string = '';
  private documentRead: string = '';
  private confirming: string = '';
  private lastStep: string = '';
  private scroll: Scroller = new Scroller();

  aboutToAppear(): void {
    this.ready = true;
    this.sync();
  }

  aboutToDisappear(): void {
    this.ready = false;
    this.documentRead = '';
    this.confirming = '';
  }

  private w(): OverviewWords {
    return overviewWords(this.language);
  }

  private font(size: number): number {
    return scaledFont(size, this.textSizeIndex);
  }

  private available(): boolean {
    return this.ready && this.pageVisible && !securityLock.isLocked && this.item.online &&
      this.store.isHostConnected(this.item.hostId);
  }

  private view(): TaskViewSummary | undefined {
    const t = this.item.task;
    if (!t) return undefined;
    const view = this.store.taskViewFor(this.item.hostId, t.id);
    return view?.summary.createdAt === t.createdAt && view.summary.updatedAt >= t.updatedAt ? view : undefined;
  }

  private outputs(): SessionOutputs | undefined {
    return this.item.session ? this.store.sessionOutputsFor(this.item.hostId, this.item.session.id) : undefined;
  }

  private step(): TaskStepSummary | undefined {
    const steps = this.item.task?.steps ?? [];
    return steps.find(s => s.id === this.selected) ?? steps.find(s => s.state === 'needs_you') ??
      steps.find(s => s.state === 'running') ?? steps[steps.length - 1];
  }

  private round(): RoundView | undefined {
    const step = this.step();
    if (!step) return undefined;
    const rounds = this.view()?.fullRounds?.filter(r => r.stepId === step.id) ?? [];
    return rounds[rounds.length - 1];
  }

  private select(id: string): void {
    this.selected = id;
    this.readDocument();
  }

  private sync(): void {
    if (!this.ready) return;
    const item = this.item;
    const key = JSON.stringify([item.id, this.store.workflowOwner(), this.store.hostPairingKey(item.hostId),
      this.store.hostConnectionGeneration(item.hostId), securityLock.lockCount]);
    if (key !== this.lastDetail) {
      if (this.lastDetail) this.scroll.scrollTo({ xOffset: 0, yOffset: 0 });
      this.lastDetail = key;
      this.selected = this.initialStep;
      this.lastStep = this.initialStep;
      this.pin = null;
      this.rename = false;
      this.name = '';
      this.documentRead = '';
      this.excerpt = '';
      this.confirming = '';
    }
    if (this.lastStep !== this.initialStep) {
      this.lastStep = this.initialStep;
      this.selected = this.initialStep;
    }
    if (!this.available()) {
      this.confirming = '';
      this.loaded = '';
      return;
    }
    const read = JSON.stringify([key, item.updatedAt]);
    if (this.loaded !== read) {
      this.loaded = read;
      if (item.task) void this.store.loadTaskView(item.hostId, item.task.id, item.task.updatedAt);
      if (item.session) void this.store.refreshSessionOutputs(item.hostId, item.session.id, item.session.updatedAt);
    }
    this.readDocument();
    if (this.canWrite()) {
      const note = overviewNote(this.store, item);
      const pending = note.isSending() ? '' : note.unanswered()?.requestId ?? '';
      if (this.confirming !== pending) {
        this.confirming = pending;
        if (pending) void note.confirm(() => this.available() && this.confirming === pending && this.lastDetail === key);
      }
    }
  }

  private readDocument(): void {
    const document = this.round()?.document;
    const key = document ? JSON.stringify([this.lastDetail, document.artifactId, document.version]) : '';
    if (this.documentRead === key) return;
    this.documentRead = key;
    this.excerpt = '';
    if (!document || !this.available()) return;
    void this.store.readArtifactDocumentMarkdown(this.item.hostId, document.artifactId, document.version)
      .then((text: string | null) => {
        if (this.documentRead === key && this.available() && text) this.excerpt = overviewDocumentExcerpt(text, document.title, 320) ?? '';
      }).catch(() => {});
  }

  private canWrite(): boolean {
    if (this.item.request || this.item.handOff || this.item.bucket === OverviewBucket.waiting) return false;
    const session = this.item.session;
    return this.item.task?.status === 'running' || (!!session && (!session.origin || session.origin === 'user'));
  }

  private draft(): string {
    const revision = this.revision + this.store.workflowNoteRevision;
    void revision;
    return overviewNote(this.store, this.item).text();
  }

  private edit(text: string): void {
    if (!this.available() || !this.canWrite()) return;
    const note = overviewNote(this.store, this.item);
    if (note.isSending() || note.unanswered() || text === note.text()) return;
    note.write(text);
    this.revision++;
  }

  private pending(): boolean {
    const note = overviewNote(this.store, this.item);
    return note.isSending() || !!note.unanswered();
  }

  private retryId(): string {
    return overviewRetryId(overviewNote(this.store, this.item), this.item);
  }

  private failureText(error: Error | undefined): string {
    if (error === undefined) return this.w().failed;
    if (isUnsentHostRequest(error) || error.message === 'Host is offline' ||
      (error instanceof HostCallError && (error.code === 'offline' || isHostOfflineErrorCode(error.code)))) {
      return this.w().offline;
    }
    if (error instanceof HostRequestNotStarted && error.message.length > 0) {
      return error.message;
    }
    return this.w().failed;
  }

  private async send(retryId: string = ''): Promise<void> {
    if (!this.available() || !this.canWrite() || !this.draft().trim()) return;
    if (retryId ? this.retryId() !== retryId : this.pending()) return;
    const item = this.item;
    if (!claimOverviewAction(item.id)) return;
    const target = new OverviewSelection(this.store, item);
    const key = this.lastDetail;
    let sent = false;
    let error: Error | undefined = undefined;
    try {
      sent = await target.sendNote(retryId);
    } catch (e) {
      sent = false;
      error = e instanceof Error ? e : undefined;
    } finally {
      releaseOverviewAction(item.id);
    }
    if (!this.ready || key !== this.lastDetail || !this.available()) return;
    this.revision++;
    this.store.showToast(sent ? this.w().sent : this.pending() ? this.w().pendingReply : this.failureText(error));
    this.sync();
  }

  private openBot(): void {
    const target = overviewBotTarget(this.store, this.item);
    if (target && this.pageVisible && !securityLock.isLocked) this.onOpenBot(target.hostId, target.id);
  }

  private showMissingTargetComputerToast(targetHost: string): void {
    const kind = missingTargetComputerKind(targetHost, this.store.hostsUnread, this.store.unreadableHostIds);
    if (kind === 'unpaired') {
      this.store.showToast(targetComputerNotPairedText(this.language), '', undefined, 'alert');
      return;
    }
    const damaged = damagedPairingsStrings(this.language);
    const message = kind === 'unread' ? damaged.closedTitle : damaged.oneDamaged;
    const repair = this.onRepairPairing;
    if (repair !== undefined) {
      this.store.showToast(message, stringsFor(this.language).hostsTitle, repair, 'alert', 6);
    } else {
      this.store.showToast(message, '', undefined, 'alert');
    }
  }

  private openSession(id: string): void {
    if (!id) return;
    const full = stepSessionKey(this.item.hostId, id);
    const targetHost = stepSessionHost(this.item.hostId, full);
    if (targetHost !== this.item.hostId && !this.store.hosts.some((host: HostSummary): boolean => host.id === targetHost)) {
      this.showMissingTargetComputerToast(targetHost);
      return;
    }
    this.onOpenSession(full);
  }

  private openDocument(doc: HandedDocument): void {
    const round = this.round();
    if (!round || !this.item.task || round.document?.artifactId !== doc.artifactId || round.document.version !== doc.version) return;
    this.onOpenDocument(this.item.hostId, this.item.task.id, doc.artifactId, doc.version, doc.title, round.id);
  }

  private artifact(id: string): ArtifactSummary | undefined {
    return this.store.artifacts.find(a => a.hostId === this.item.hostId && a.id === id && a.deletedAt === undefined);
  }

  private openOutput(output: TaskDeliverable): void {
    if (output.artifactId && output.version && this.item.task) {
      this.onOpenDocument(this.item.hostId, this.item.task.id, output.artifactId, output.version, output.title ?? '', '');
    } else if (output.url) this.onOpenArtifactLink(output.url, this.item.hostId);
  }

  @Builder
  private ButtonLabel(label: () => string, tap: () => void, danger: boolean = false) {
    Text(label()).fontSize(this.font(14)).fontWeight(500).fontColor(this.palette.ink)
      .wordBreak(WordBreak.BREAK_WORD)
      .padding({ left: 13, right: 13, top: 9, bottom: 9 }).borderRadius(12)
      .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
      .backgroundColor(danger ? this.palette.dangerTint : this.palette.controlTint)
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(tap);
  }

  @Builder
  private Label(text: () => string) {
    Text(text()).fontColor(this.palette.ink2).fontSize(this.font(13)).fontWeight(500);
  }

  @Builder
  private Body(text: () => string) {
    Text(text()).fontColor(this.palette.ink).fontSize(this.font(15)).copyOption(CopyOptions.LocalDevice);
  }

  @Builder
  private Property(label: () => string, value: () => string) {
    if (value()) {
      Row({ space: 8 }) {
        this.Label(label);
        Text(value()).fontSize(this.font(14)).fontColor(this.palette.ink).layoutWeight(1).textAlign(TextAlign.End);
      }.width('100%');
    }
  }

  @Builder
  private Step(step: TaskStepSummary) {
    Column({ space: 9 }) {
      Text(overviewStepName(step)).fontSize(this.font(16)).fontWeight(600).fontColor(this.palette.ink);
      this.Label(() => [overviewStepState(step, this.w()), step.agentId,
        step.rounds > 1 ? overviewCount(this.w().round, step.rounds) : ''].filter(s => !!s).join(' · '));
      if (step.question) {
        this.Body(() => step.question ?? '');
      }
      if (this.round()?.note) {
        this.Body(() => this.round()?.note ?? '');
      }
      if (this.round()?.document) {
        this.ButtonLabel(() => this.round()?.document?.title || this.w().results,
          () => this.openDocument(this.round()!.document!));
        if (this.excerpt) {
          this.Body(() => this.excerpt);
        }
      }
      if (step.sessionId) {
        this.ButtonLabel(() => this.w().openSession, () => this.openSession(step.sessionId ?? ''));
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(14).borderRadius(14).backgroundColor(this.palette.card);
  }

  @Builder
  private Workflow() {
    if (this.item.task && this.item.task.steps.length > 0) {
      YuyuOverviewFlowViews({
        task: this.item.task, detail: this.view(), expanded: true, selected: this.step()?.id ?? '',
        palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
        onStep: id => this.select(id),
      });
      if (this.step()) {
        ForEach([this.step()!], (step: TaskStepSummary) => {
          this.Step(step);
        }, (step: TaskStepSummary): string => JSON.stringify([step, this.round(), this.language]));
      }
    }
    ForEach(this.view()?.deliverables ?? [], (output: TaskDeliverable) => {
      if (output.url || (output.artifactId && output.version)) {
        this.ButtonLabel(() => output.title || output.url || this.w().results, () => this.openOutput(output));
      } else if (output.path || output.title) {
        this.Body(() => output.path || output.title || '');
      }
    }, (output: TaskDeliverable): string => JSON.stringify(output));
  }

  @Builder
  private Session(s: SessionSummary) {
    if (s.plan?.total) {
      this.Property(() => this.w().plan, () => s.plan!.done + '/' + s.plan!.total);
      Progress({ total: s.plan.total, value: s.plan.done, type: ProgressType.Linear })
        .width('100%').color(this.palette.control).backgroundColor(this.palette.line);
      ForEach(this.outputs()?.plan ?? [], (step: PlanStep, i: number) => {
        this.Property(() => String(i + 1), () => step.title + ' · ' + (step.status === 'done' ? this.w().finished :
          step.status === 'in_progress' ? this.w().running : this.w().pending));
      }, (step: PlanStep, i: number): string => JSON.stringify([i, step]));
    }
    if (this.outputs()?.reply || s.lastTurn?.summary) {
      this.Label(() => this.w().latest);
      this.Body(() => this.outputs()?.reply || s.lastTurn?.summary || '');
    }
    ForEach(this.outputs()?.artifacts ?? [], (output: SessionOutputArtifact) => {
      if (this.artifact(output.id)) {
        this.ButtonLabel(() => output.title, () => this.onOpenArtifact(this.artifact(output.id)!));
      } else {
        this.Body(() => output.title);
      }
    }, (output: SessionOutputArtifact): string => output.id);
    ForEach(s.prs?.length ? s.prs.map(pr => pr.url) : (s.pr?.url ? [s.pr.url] : []), (url: string) => {
      this.ButtonLabel(() => url, () => this.onOpenArtifactLink(url, s.hostId));
    }, (url: string): string => url);
    ForEach(this.item.children, (child: SessionSummary) => {
      this.ButtonLabel(() => child.title || child.agentName, () => this.openSession(child.id));
    }, (child: SessionSummary): string => JSON.stringify([child.id, child.title]));
  }

  @Builder
  private Properties() {
    Column({ space: 8 }) {
      this.Property(() => this.w().computer, () => this.item.hostName);
      this.Property(() => this.w().project, () => this.item.projectName);
      this.Property(() => this.w().agent, () => this.item.session?.agentName ||
        (this.item.routine ? routineAgentLabel(this.store, this.item.routine, this.language) : '') ||
        this.item.task?.agents.join(', ') || '');
      this.Property(() => this.w().branch, () => this.item.task?.branch || this.item.session?.branch || '');
      if (this.item.routine) {
        this.Property(() => this.w().routine, () => formatRoutineSchedule(this.item.routine!.trigger.schedule, this.language));
      }
    }.padding(14).backgroundColor(this.palette.card).borderRadius(14).width('100%');
  }

  @Builder
  private Actions() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
      if (this.item.task) {
        this.ButtonLabel(() => this.w().openWorkflow, () => this.onOpenTask(this.item.hostId, this.item.task!.id));
      } else if (this.item.session) {
        this.ButtonLabel(() => this.w().openSession, () => this.onOpenSession(this.item.session!.id));
      } else if (this.item.routine) {
        this.ButtonLabel(() => this.w().openRoutine, () => this.onOpenRoutine(this.item.hostId, this.item.routine!.id));
        if (this.item.routine.activeRun?.sessionId || this.item.routine.lastRun?.sessionId) {
          this.ButtonLabel(() => this.w().openSession, () => this.openSession(
            this.item.routine?.activeRun?.sessionId || this.item.routine?.lastRun?.sessionId || ''));
        }
      }
      if (overviewBotTarget(this.store, this.item)) {
        this.ButtonLabel(() => this.w().openBot, () => this.openBot());
      }
      if (this.item.online && !this.busy) {
        if (this.item.canResume) {
          this.ButtonLabel(() => this.w().resume, () => this.onAct(this.item, 'resume'));
        }
        if (this.item.canStop) {
          this.ButtonLabel(() => this.w().stop, () => this.onAct(this.item, 'stop'), true);
        }
        if (this.item.canArchive) {
          this.ButtonLabel(() => this.w().archive, () => this.onAct(this.item, 'archive'));
        }
        if (this.item.task || (this.item.session && this.item.kind === 'session')) {
          this.ButtonLabel(() => this.item.unread ? this.w().read : this.w().markUnread, () => this.onAct(this.item, 'read'));
          this.ButtonLabel(() => this.w().pin, () => {
            this.pinGuard = new OverviewSelection(this.store, this.item);
            this.pin = overviewPinTarget(this.item);
          });
          this.ButtonLabel(() => this.w().rename, () => { this.name = this.item.title; this.rename = true; });
          if (this.item.canArchive) {
            this.ButtonLabel(() => this.w().remove, () => this.onAct(this.item, 'remove'), true);
          }
        }
      }
    }.width('100%');
    if (this.rename) {
      TextInput({ text: this.name })
        .fontSize(this.font(15))
        .constraintSize({ minHeight: 48 })
        .onChange((text: string) => { this.name = text; });
      Row({ space: 10 }) {
        this.ButtonLabel(() => this.w().cancel, () => { this.rename = false; });
        if (this.name.trim()) {
          this.ButtonLabel(() => this.w().save, () => { this.onAct(this.item, 'rename', this.name); this.rename = false; });
        }
      }
    }
  }

  @Builder
  private Reply() {
    Column({ space: 8 }) {
      TextArea({ text: this.draft(), placeholder: this.item.task ? this.w().note : this.w().reply })
        .fontSize(this.font(15)).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
        .backgroundColor(this.palette.card)
        .constraintSize({ minHeight: 48 })
        .maxLines(5).enabled(!this.pending()).onChange((text: string) => this.edit(text));
      if (this.pending()) {
        this.Label(() => this.w().pendingReply);
        if (this.retryId()) {
          ForEach([this.retryId()], (id: string) => {
            this.ButtonLabel(() => stringsFor(this.language).retry, () => { void this.send(id); });
          }, (id: string): string => id);
        }
      } else if (this.draft().trim()) {
        this.ButtonLabel(() => this.w().send, () => { void this.send(); });
      }
    }.width('100%').alignItems(HorizontalAlign.End);
  }

  build() {
    Stack() {
      Column({ space: 10 }) {
        Row({ space: 12 }) {
          Text(this.w().details).fontWeight(600).fontSize(this.font(17)).fontColor(this.palette.ink).layoutWeight(1);
          this.ButtonLabel(() => this.w().close, this.onClose);
        }.width('100%');
        Scroll(this.scroll) {
          Column({ space: 13 }) {
            Text(this.item.title).fontSize(this.font(21)).fontWeight(600).fontColor(this.palette.ink);
            this.Label(() => overviewStatus(this.item, this.w()) + ' · ' + formatRelativeTimestamp(this.item.updatedAt, this.language));
            if (this.item.request) {
              this.ButtonLabel(() => this.w().review + ' · ' + this.item.request!.title,
                () => this.onOpenRequest(this.item.request!.hostId, this.item.request!.id));
            } else if (this.item.handOff) {
              this.ButtonLabel(() => this.w().review + ' · ' + this.item.handOff!.title,
                () => this.onOpenInbox(this.item.hostId, this.item.handOff!.id));
            }
            if (this.item.task) {
              this.Workflow();
            } else if (this.item.session) {
              ForEach([this.item.session], (session: SessionSummary) => {
                this.Session(session);
              }, (session: SessionSummary): string => JSON.stringify([session.id, session.updatedAt, session.prs, session.pr?.url, this.language]));
            } else if (this.item.dispatch) {
              this.Body(() => this.item.dispatch!.prompt || this.item.activity);
            } else if (this.item.routine) {
              this.Body(() => this.item.routine!.prompt);
              if (this.item.routine.lastRun?.output || this.item.routine.lastRun?.error?.message) {
                this.Body(() => this.item.routine?.lastRun?.error?.message || this.item.routine?.lastRun?.output || '');
              }
            }
            this.Properties();
            this.Actions();
            if (this.canWrite() && this.item.online) {
              this.Reply();
            }
          }.width('100%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start).padding({ bottom: this.bottomInset + 20 });
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off);
      }.width('100%').height('100%').padding({ left: 16, right: 16 }).backgroundColor(this.palette.desk);
      if (this.pin) {
        PinPlaceSheet({ store: this.store, target: this.pin, palette: this.palette, lang: this.language, isDark: this.isDark,
          canSubmit: () => this.available() && this.pinGuard?.matches(this.item) === true,
          onDismiss: () => { this.pin = null; } });
      }
    }.width('100%').height('100%');
  }
}
