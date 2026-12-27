// Full Workflow Task screen with Interactive Flowchart, Timeline, TaskDock,
// Documents panel sheet, StepPickSheet, Note composer, and full task management
// actions (Pin / Unread / Rename / Archive / Save workflow / Stop / Delete).
// Ported 1:1 from Kettu for iOS TaskScreen.swift & TaskPanel.swift.

import {
  currentWorkflowStep, workflowSourceId,
  isNoteOnlyReview,
  workflowLocaleName,
  workflowStepDisplayName,
} from '@yuyu/kit';
import type {
  SessionSummary,
  RoundView,
  StepPick,
  TaskKeptWorktree,
  TaskDeliverable,
  TaskNeedSummary,
  TaskSummary,
  TaskViewSummary,
  WorkflowStep,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { taskReadFailed } from '../yuyu/YuyuWorkflowText';
import { taskWorktreeQuestion } from '../state/WorktreeQuestions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  taskStatusLabel,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { countedWords, worktreeStrings } from '../theme/WorktreeStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import { StepPickSheet } from '../components/StepPickSheet';
import { TaskDeliverablesList } from '../components/TaskDeliverables';
import { TaskDock, taskNeedKey } from '../components/TaskDock';
import { TaskFlowchart } from '../components/TaskFlowchart';
import { WorkflowTabs } from '../components/WorkflowTabs';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { TaskTimeline } from '../components/TaskTimeline';
import { TurnDots } from '../components/TurnDots';
import { askWorktreeRemoval } from '../components/WorktreeRemovalSheet';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

type TaskViewTab = 'flowchart' | 'timeline';

interface TaskDocRow {
  artifactId: string;
  version: number;
  title: string;
  stepName: string;
  reviewRoundId?: string;
}

@Component
export struct TaskScreen {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenDocument: (hostId: string, taskId: string, artifactId: string, version: number, title: string, reviewRoundId: string) => void = () => {};
  onOpenLink?: (url: string) => void;

  onCarry: (path: string, text: string) => void = () => {};
  @State remoteSource: SessionSummary | undefined = undefined;
  @State missing: boolean = false;
  @State activeTab: TaskViewTab = 'timeline';
  @State loading: boolean = false;
  @State actionBusy: boolean = false;
  @State draftRevision: number = 0;
  @State dockNeed: string = '';
  @State pickingStep: WorkflowStep | undefined = undefined;
  @State showDocsSheet: boolean = false;
  @State showRenameModal: boolean = false;
  @State renameDraft: string = '';
  @State confirmAction: '' | 'cancel' | 'delete' = '';

  aboutToAppear(): void {
    void this.loadTask();
  }

  private async loadTask(): Promise<void> {
    this.loading = true;
    try {
      await this.store.loadTaskView(this.hostId, this.taskId);
      const sum = this.summary();
      if (sum?.from && this.hostOnline() && !this.source()) {
        const source = await this.store.resolveWorkflowSource(this.hostId, sum.from.sessionId);
        this.missing = source === null;
        this.remoteSource = source ?? undefined;
      }
      if (this.hostOnline() && sum !== undefined && sum.unread) {
        void this.store.updateTask(this.hostId, this.taskId, { unread: false });
      }
    } finally {
      this.loading = false;
    }
  }

  private taskView(): TaskViewSummary | undefined {
    return this.store.taskViewFor(this.hostId, this.taskId);
  }

  private summary(): TaskSummary | undefined {
    const view = this.taskView();
    if (view !== undefined) return view.summary;
    return this.store.tasks.find((t: TaskSummary): boolean => t.hostId === this.hostId && t.id === this.taskId);
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private isTaskActive(): boolean {
    const sum = this.summary();
    return sum !== undefined && sum.status === 'running';
  }

  private taskTitle(): string {
    const sum = this.summary();
    if (sum === undefined) return this.taskId;
    if (sum.title.trim().length > 0) return sum.title.trim();
    return workflowLocaleName(this.taskView(), sum, this.lang);
  }

  private taskSubtitle(): string {
    const sum = this.summary();
    if (sum === undefined) return '';
    const wf = workflowLocaleName(this.taskView(), sum, this.lang);
    const st = sum.needsYou ? workflowCopy(this.lang).statusWaiting : taskStatusLabel(sum.status, this.lang);
    return wf.length > 0 ? `${wf} · ${st}` : st;
  }

  private documentsInTask(): TaskDocRow[] {
    const view = this.taskView();
    if (view === undefined) return [];
    const seen = new Map<string, TaskDocRow>();
    const rounds: RoundView[] = view.fullRounds ?? [];
    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      if (r.document === undefined) continue;
      const rev = view.needs.find((n: TaskNeedSummary): boolean => n.kind === 'review' && n.roundId === r.id);
      seen.set(r.document.artifactId, {
        artifactId: r.document.artifactId,
        version: r.document.version,
        title: r.document.title,
        stepName: r.stepId,
        reviewRoundId: rev !== undefined ? rev.roundId : undefined,
      });
    }
    const delivs: TaskDeliverable[] = view.deliverables ?? [];
    for (let i = 0; i < delivs.length; i++) {
      const d = delivs[i];
      if (d.kind === 'document' && d.artifactId !== undefined && d.artifactId.length > 0 && !seen.has(d.artifactId)) {
        seen.set(d.artifactId, {
          artifactId: d.artifactId,
          version: d.version ?? 1,
          title: d.title ?? '',
          stepName: '',
        });
      }
    }
    return Array.from(seen.values());
  }

  private pickFor(stepId: string): StepPick | undefined {
    const pins = this.taskView()?.pins;
    return pins !== undefined ? pins[stepId] : undefined;
  }

  private avoidAgentFor(step: WorkflowStep): string {
    const view = this.taskView();
    if (view === undefined || step.reviewOf.length === 0) return '';
    const reviewed = step.reviewOf[0];
    const pin = view.pins !== undefined ? view.pins[reviewed] : undefined;
    if (pin !== undefined) return pin.agentId;
    const rounds = view.fullRounds ?? [];
    for (let i = rounds.length - 1; i >= 0; i--) {
      if (rounds[i].stepId === reviewed && rounds[i].by !== undefined) {
        return rounds[i].by!.agentId;
      }
    }
    return '';
  }

  private async runAction(work: () => Promise<void>): Promise<boolean> {
    if (this.actionBusy || !this.hostOnline()) return false;
    this.actionBusy = true;
    try {
      await work();
      return true;
    } catch (e) {
      this.store.showToast((e as Error).message, '', undefined, 'alert');
      return false;
    } finally {
      this.actionBusy = false;
    }
  }

  private sourceId(): string {
    const run = this.summary();
    return run ? workflowSourceId(run) ?? '' : '';
  }

  private source(): SessionSummary | undefined {
    const id = this.sourceId();
    return id ? this.store.findSession(id) ?? this.remoteSource : undefined;
  }

  private canReturn(): boolean {
    return !!this.sourceId() && (!this.missing || !!this.source());
  }

  private sourceTitle(): string {
    return this.source()?.title || returnCopy(this.lang).original;
  }

  private stepId(): string {
    const run = this.summary();
    if (!run || !run.from) return '';
    const id = currentWorkflowStep(run)?.sessionId ?? '';
    return id !== run.from.sessionId ? id : '';
  }

  private draftKey(): string {
    return this.hostId + '/' + this.taskId + '/' + this.stepId();
  }

  private draft(): string {
    const revision = this.draftRevision;
    return this.store.workflowDrafts.get(this.draftKey()) ?? '';
  }

  private placeholder(): string {
    const run = this.summary();
    if (!run?.from) return workflowCopy(this.lang).notePlaceholder;
    return returnCopy(this.lang).destination.replace('{1}', currentWorkflowStep(run)?.name ?? run.title);
  }

  private async sendNote(): Promise<void> {
    const text = this.draft().trim();
    const key = this.draftKey();
    if (!text || !this.hostOnline()) return;
    await this.runAction(async (): Promise<void> => {
      if (this.sourceId()) {
        if (!await this.store.queueStepMessage(this.hostId, this.taskId, this.stepId(), text)) return;
      } else await this.store.addTaskNote(this.hostId, this.taskId, text);
      if (this.store.workflowDrafts.get(key)?.trim() === text) {
        this.store.workflowDrafts.delete(key);
        this.draftRevision++;
      }
    });
  }

  private carry(): void {
    const task = this.summary();
    if (!task) return;
    const lines = [returnCopy(this.lang).prompt.replace('{1}', task.title), 'get_task: ' + task.id];
    for (const output of this.taskView()?.deliverables ?? []) {
      lines.push((output.title ?? '') + ' ' + (output.url ?? output.path ?? output.artifactId ?? ''));
    }
    this.onCarry(task.projectPath, lines.join('\n'));
  }

  private stopCopy(): string {
    const run = this.summary();
    if (!run || !this.canReturn()) return workflowCopy(this.lang).cancelTaskConfirm;
    return returnCopy(this.lang).kept.replace('{1}', currentWorkflowStep(run)?.name ?? run.title)
      .replace('{2}', this.sourceTitle());
  }

  @Builder
  private SourceNotice() {
    if (!this.hostOnline()) {
      Text(returnCopy(this.lang).offline.replace('{1}', this.summary()?.hostName ?? ''))
        .fontSize(13).fontColor(this.palette.ink2).padding(10);
    } else if (this.source()?.archivedAt !== undefined) {
      Row({ space: 8 }) {
        Text(returnCopy(this.lang).archived).fontSize(13).layoutWeight(1).fontColor(this.palette.ink2);
        Text(returnCopy(this.lang).restore).fontColor(this.palette.control).padding(8)
          .onClick(async (): Promise<void> => {
            const id = this.sourceId();
            if (await this.store.unarchiveSession(id)) this.onOpenSession(id);
          });
      }.padding(10);
    } else if ((this.missing && !this.source()) || this.taskView()?.hasSourceRecord === false) {
      Column({ space: 5 }) {
        Text(this.missing ? returnCopy(this.lang).deleted : returnCopy(this.lang).missing)
          .fontSize(13).fontColor(this.palette.ink2);
        Text(returnCopy(this.lang).carry).fontColor(this.palette.control).padding(8)
          .onClick((): void => this.carry());
      }.padding(8);
    }
  }

  /** How many worktrees the ended task left on disk. */
  private keptCount(): number {
    return this.isTaskActive() ? 0 : (this.taskView()?.keptWorktrees?.length ?? 0);
  }

  private askRemoveWorktree(kept: TaskKeptWorktree): void {
    const question = taskWorktreeQuestion(this.store, this.hostId, this.taskId, kept,
      this.summary()?.branch ?? '', this.lang);
    question.onRemoved = (text: string): void => {
      if (text.length > 0) this.store.showToast(text);
    };
    askWorktreeRemoval(question);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Top header bar
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onBack());

          if (this.canReturn() && this.summary()) {
            Column() {
              WorkflowTabs({
                title: this.sourceTitle(), task: this.summary()!, palette: this.palette, language: this.lang,
                inWorkflow: true, onChat: (): void => this.onOpenSession(this.sourceId()),
              });
            }.layoutWeight(1);
          } else {
            Column({ space: 1 }) {
              Row({ space: 6 }) {
                if (this.summary()?.needsYou === true) {
                  Column()
                    .width(8)
                    .height(8)
                    .borderRadius(4)
                    .backgroundColor(this.palette.fox);
                } else if (this.summary()?.status === 'running') {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.fox,
                    dotGridSize: 12,
                    reduceMotion: this.store.reduceMotion,
                  });
                } else if (this.summary()?.status === 'done') {
                  YuyuIcon({ icon: 'check-circle', iconSize: 14, tint: this.palette.ok });
                }
                Text(this.taskTitle())
                  .fontSize(15.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              Text(this.taskSubtitle())
                .fontSize(11.5)
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

          }
          if (this.hostOnline() && this.isTaskActive()) {
            Text(returnCopy(this.lang).stop).fontSize(13).fontColor(this.palette.dangerStrong)
              .constraintSize({ maxWidth: 68 }).padding(5).onClick((): void => { this.confirmAction = 'cancel'; });
          }
          if (this.documentsInTask().length > 0 || (this.taskView()?.deliverables?.length ?? 0) > 0) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'doc', iconSize: 17, tint: this.palette.ink2 });
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { this.showDocsSheet = true; });
          }

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink2 });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.subtle)
          .enabled(this.hostOnline())
          .bindMenu(this.TaskOverflowMenu());
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
        .backgroundColor(this.palette.app)
        .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        this.SourceNotice();

        // Segmented Flowchart / Timeline bar
        Row() {
          Row({ space: 3 }) {
            Row({ space: 5 }) {
              YuyuIcon({
                icon: 'flowchart',
                iconSize: 14,
                tint: this.activeTab === 'flowchart' ? this.palette.ink : this.palette.ink3,
              });
              Text(workflowCopy(this.lang).viewFlowchart)
                .fontSize(13)
                .fontWeight(this.activeTab === 'flowchart' ? 600 : 500)
                .fontColor(this.activeTab === 'flowchart' ? this.palette.ink : this.palette.ink3);
            }
            .padding({ left: 14, right: 14, top: 6, bottom: 6 })
            .borderRadius(13)
            .backgroundColor(this.activeTab === 'flowchart' ? this.palette.card : Color.Transparent)
            .onClick((): void => { this.activeTab = 'flowchart'; });

            Row({ space: 5 }) {
              YuyuIcon({
                icon: 'history',
                iconSize: 14,
                tint: this.activeTab === 'timeline' ? this.palette.ink : this.palette.ink3,
              });
              Text(workflowCopy(this.lang).viewTimeline)
                .fontSize(13)
                .fontWeight(this.activeTab === 'timeline' ? 600 : 500)
                .fontColor(this.activeTab === 'timeline' ? this.palette.ink : this.palette.ink3);
            }
            .padding({ left: 14, right: 14, top: 6, bottom: 6 })
            .borderRadius(13)
            .backgroundColor(this.activeTab === 'timeline' ? this.palette.card : Color.Transparent)
            .onClick((): void => { this.activeTab = 'timeline'; });
          }
          .padding(3)
          .height(36)
          .borderRadius(16)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.subtle,
          })
          .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.lineSubtle })
          .clip(true);
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding({ top: 8, bottom: 8 })
        .backgroundColor(this.palette.desk);

        // Main content area
        if (this.loading && this.taskView() === undefined) {
          Column() {
            TurnDots({ phase: 'think', color: this.palette.fox, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else if (this.taskView() === undefined) {
          Column({ space: 12 }) {
            Text(this.hostOnline() ? taskReadFailed(this.lang) : workflowCopy(this.lang).offline)
              .fontSize(15)
              .fontColor(this.palette.ink2);
            if (this.hostOnline()) {
              Button(workflowCopy(this.lang).retry)
                .fontColor(this.palette.control)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => { if (!this.loading && this.hostOnline()) void this.loadTask(); });
            }
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else {
          if (this.activeTab === 'flowchart') {
            TaskFlowchart({
              store: this.store,
              taskView: this.taskView()!,
              hostId: this.hostId,
              hostOnline: this.hostOnline(),
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
              bottomInset: this.bottomAreaClearance(),
              onOpenSession: (sid: string): void => this.onOpenSession(sid),
              onOpenNeed: (need: TaskNeedSummary): void => { this.dockNeed = taskNeedKey(need); },
              onPickStep: (step: WorkflowStep): void => {
                this.pickingStep = step;
              },
            })
            .layoutWeight(1);
          } else {
            TaskTimeline({
              sourceTitle: this.canReturn() ? this.sourceTitle() : '',
              store: this.store,
              taskView: this.taskView()!,
              hostId: this.hostId,
              palette: this.palette,
              lang: this.lang,
              bottomSpace: this.bottomAreaClearance() + 36,
              onOpenSession: (sid: string): void => this.onOpenSession(sid),
              onOpenDocument: (artifactId: string, version: number, title: string, reviewRoundId?: string): void => {
                this.onOpenDocument(this.hostId, this.taskId, artifactId, version, title, reviewRoundId ?? '');
              },
              onOpenLink: this.onOpenLink,
              onRemoveWorktree: (kept: TaskKeptWorktree): void => this.askRemoveWorktree(kept),
            })
            .layoutWeight(1);
          }
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      // The worktrees an ended task left, which opens them
      if (this.activeTab === 'flowchart' && this.keptCount() > 0) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'folder', iconSize: 15, tint: this.palette.ink2 });
          Text(countedWords(this.keptCount(), worktreeStrings(this.lang).taskKeptOne,
            worktreeStrings(this.lang).taskKeptMany))
            .fontSize(14.5)
            .fontColor(this.palette.ink)
            .maxLines(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.ink3 });
        }
        .height(38)
        .padding({ left: 13, right: 10 })
        .borderRadius(19)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        // Above the flowchart's zoom buttons.
        .margin({ bottom: this.bottomAreaClearance() + 64 })
        .onClick((): void => { this.activeTab = 'timeline'; });
      }

      // Bottom TaskDock or Note composer
      if (this.taskView() !== undefined && this.taskView()!.needs.length > 0) {
        Column() {
          TaskDock({
            taskView: this.taskView()!,
            shownNeed: this.dockNeed,
            hostId: this.hostId,
            hostOnline: this.hostOnline(),
            busy: this.actionBusy,
            palette: this.palette,
            lang: this.lang,
            isDark: this.isDark,
            onReview: (roundId: string, approve: boolean, note?: string): Promise<boolean> => {
              return this.runAction(async (): Promise<void> => {
                await this.store.reviewTaskRound(this.hostId, this.taskId, roundId, approve, note);
              });
            },
            onAnswer: (roundId: string, outcome: string, note?: string): Promise<boolean> => {
              return this.runAction(async (): Promise<void> => {
                await this.store.answerTaskStep(this.hostId, this.taskId, roundId, outcome, note);
              });
            },
            onRetryStep: (stepId: string, note?: string): void => {
              void this.runAction(async (): Promise<void> => {
                await this.store.retryTaskStep(this.hostId, this.taskId, stepId, note);
              });
            },
            onCancelTask: (): void => { this.confirmAction = 'cancel'; },
            onOpenSession: (sid: string): void => this.onOpenSession(sid),
            onOpenDocument: (artifactId: string, version: number, title: string, reviewRoundId?: string): void => {
              this.onOpenDocument(this.hostId, this.taskId, artifactId, version, title, reviewRoundId ?? '');
            },
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, bottom: this.bottomInset + 10 });
      } else if (this.isTaskActive() && this.hostOnline()) {
        this.NoteComposerBar();
      }

      // Step pick sheet modal
      if (this.pickingStep !== undefined) {
        StepPickSheet({
          store: this.store,
          hostId: this.hostId,
          stepTitle: this.taskView()?.fullWorkflow !== undefined
            ? workflowStepDisplayName(this.taskView()!.fullWorkflow!, this.pickingStep.id, this.lang)
            : this.pickingStep.name,
          currentPick: this.pickFor(this.pickingStep.id),
          avoidAgentId: this.avoidAgentFor(this.pickingStep),
          allowPinEveryTask: (this.summary()?.workflowId?.length ?? 0) > 0,
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.lang,
          onClose: (): void => { this.pickingStep = undefined; },
          onConfirm: (pick: StepPick | null, pinForEveryTask: boolean): void => {
            const targetStep = this.pickingStep;
            const wfId = this.summary()?.workflowId ?? '';
            this.pickingStep = undefined;
            if (targetStep === undefined) return;
            void this.runAction(async (): Promise<void> => {
              await this.store.pinTaskStep(this.hostId, this.taskId, targetStep.id, pick);
              if (pinForEveryTask && wfId.length > 0) {
                await this.store.pinWorkflowStep(this.hostId, wfId, targetStep.id, pick);
              }
            });
          },
        });
      }

      // Documents & deliverables sheet
      if (this.showDocsSheet) {
        this.DocumentsSheet();
      }

      // Rename modal
      if (this.showRenameModal) {
        this.RenameModal();
      }

      // Cancel / Delete confirmation modal
      if (this.confirmAction.length > 0) {
        this.ConfirmModal();
      }
    }
    .width('100%')
    .height('100%');
  }

  private bottomAreaClearance(): number {
    if (this.taskView() !== undefined && this.taskView()!.needs.length > 0) {
      const noteOnly = (this.taskView()!.fullRounds ?? []).some((round: RoundView): boolean => isNoteOnlyReview(round));
      return this.bottomInset + (noteOnly ? 315 : 185);
    }
    if (this.isTaskActive() && this.hostOnline()) {
      return this.bottomInset + 72;
    }
    return this.bottomInset + 12;
  }

  @Builder
  private NoteComposerBar() {
    Column() {
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width('100%')
          .height('100%')
          .borderRadius(22)
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          });

        Row({ space: 8 }) {
          TextInput({ text: this.draft(), placeholder: this.placeholder() })
            .enabled(!this.sourceId() || !!this.stepId())
            .fontSize(14)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .onChange((val: string): void => {
              this.store.workflowDrafts.set(this.draftKey(), val);
              this.draftRevision++;
            })
            .onSubmit((): void => { void this.sendNote(); });

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'send-up',
              iconSize: 16,
              tint: this.draft().trim().length > 0 ? '#FFFFFF' : this.palette.faint,
            });
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.draft().trim().length > 0 ? this.palette.control : this.palette.subtle)
          .onClick((): void => { void this.sendNote(); });
        }
        .width('100%')
        .padding({ left: 14, right: 8, top: 6, bottom: 6 })
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .height(44)
      .borderRadius(22)
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 10, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
      .clip(true);
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: this.bottomInset + 10 });
  }

  @Builder
  private TaskOverflowMenu() {
    Menu() {
      if (this.summary() !== undefined) {
        MenuItem({ content: this.summary()!.pinnedAt !== undefined ? workflowCopy(this.lang).unpinTask : workflowCopy(this.lang).pinTask })
          .onClick((): void => {
            const pinned = this.summary()?.pinnedAt === undefined;
            void this.runAction(async (): Promise<void> => {
              await this.store.updateTask(this.hostId, this.taskId, { pinned });
            });
          });
        MenuItem({ content: this.summary()!.unread ? workflowCopy(this.lang).markRead : workflowCopy(this.lang).markUnread })
          .onClick((): void => {
            const nextUnread = !this.summary()!.unread;
            void this.runAction(async (): Promise<void> => {
              await this.store.updateTask(this.hostId, this.taskId, { unread: nextUnread });
            });
          });
        MenuItem({ content: workflowCopy(this.lang).renameTask })
          .onClick((): void => {
            this.renameDraft = this.taskTitle();
            this.showRenameModal = true;
          });
        MenuItem({ content: this.summary()!.archivedAt !== undefined ? workflowCopy(this.lang).unarchiveTask : workflowCopy(this.lang).archiveTask })
          .onClick((): void => {
            const archived = this.summary()?.archivedAt === undefined;
            void this.runAction(async (): Promise<void> => {
              await this.store.updateTask(this.hostId, this.taskId, { archived });
            });
          });
        if (this.isTaskActive() && this.hostOnline()) {
          MenuItem({ content: returnCopy(this.lang).stop })
            .contentFontColor(this.palette.warning)
            .onClick((): void => { this.confirmAction = 'cancel'; });
        }
        if (!this.isTaskActive() && this.hostOnline()) {
          MenuItem({ content: workflowCopy(this.lang).deleteTask })
            .contentFontColor(this.palette.danger)
            .onClick((): void => { this.confirmAction = 'delete'; });
        }
      }
    }
  }

  @Builder
  private DocumentsSheet() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showDocsSheet = false; } });

      Column({ space: 12 }) {
        Row() {
          Text(workflowCopy(this.lang).panelDocuments)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Text(workflowCopy(this.lang).close)
            .fontSize(14.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .onClick((): void => { this.showDocsSheet = false; });
        }
        .width('100%');

        Scroll() {
          Column({ space: 12 }) {
            if (this.documentsInTask().length > 0) {
              Column({ space: 0 }) {
                ForEach(
                  this.documentsInTask(),
                  (doc: TaskDocRow, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 40 });
                      Row({ space: 10 }) {
                        YuyuIcon({ icon: 'doc', iconSize: 16, tint: this.palette.control });
                        Column({ space: 2 }) {
                          Text(doc.title)
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                          Text(`v${doc.version}${doc.stepName.length > 0 ? ` · ${doc.stepName}` : ''}`)
                            .fontSize(12)
                            .fontColor(this.palette.ink3);
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);
                        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
                      }
                      .width('100%')
                      .padding(12)
                      .onClick((): void => {
                        this.showDocsSheet = false;
                        this.onOpenDocument(this.hostId, this.taskId, doc.artifactId, doc.version, doc.title, doc.reviewRoundId ?? '');
                      });
                    }
                    .width('100%');
                  },
                  (doc: TaskDocRow): string => `${doc.artifactId}:${doc.version}`,
                );
              }
              .width('100%')
              .borderRadius(12)
              .backgroundColor(this.palette.card)
              .border({ width: 0.75, color: this.palette.lineSubtle });
            }

            if ((this.taskView()?.deliverables?.length ?? 0) > 0) {
              TaskDeliverablesList({
                store: this.store,
                hostId: this.hostId,
                taskId: this.taskId,
                deliverables: this.taskView()!.deliverables!,
                palette: this.palette,
                lang: this.lang,
                onOpenDocument: (artifactId: string, version: number, title: string): void => {
                  this.showDocsSheet = false;
                  this.onOpenDocument(this.hostId, this.taskId, artifactId, version, title, '');
                },
                onOpenLink: this.onOpenLink,
              });
            }
          }
          .width('100%');
        }
        .constraintSize({ maxHeight: 400 })
        .scrollBar(BarState.Off);
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: this.bottomInset + 16 })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.desk);
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private RenameModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showRenameModal = false; } });

      Column({ space: 12 }) {
        Text(workflowCopy(this.lang).renameTask)
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        TextInput({ text: this.renameDraft })
          .fontSize(14.5)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 12, right: 12, top: 9, bottom: 9 })
          .onChange((val: string): void => { this.renameDraft = val; });
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.showRenameModal = false; });

          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).save).fontSize(14).fontWeight(600).fontColor('#FFFFFF');
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.control)
          .onClick((): void => {
            const next = this.renameDraft.trim();
            this.showRenameModal = false;
            if (next.length > 0) {
              void this.runAction(async (): Promise<void> => {
                await this.store.updateTask(this.hostId, this.taskId, { title: next });
              });
            }
          });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private ConfirmModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.confirmAction = ''; } });

      Column({ space: 12 }) {
        Text(this.confirmAction === 'cancel' ? returnCopy(this.lang).confirm : workflowCopy(this.lang).deleteTask)
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(this.confirmAction === 'cancel'
          ? this.stopCopy()
          : workflowCopy(this.lang).deleteTaskConfirm)
          .fontSize(13.5)
          .lineHeight(19)
          .fontColor(this.palette.ink2);
        if (this.confirmAction === 'cancel' && this.canReturn()) {
          Text(returnCopy(this.lang).back).fontColor(this.palette.control).padding(8)
            .onClick((): void => { this.confirmAction = ''; this.onOpenSession(this.sourceId()); });
        }
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.confirmAction = ''; });

          Button({ type: ButtonType.Normal }) {
            Text(this.confirmAction === 'cancel' ? returnCopy(this.lang).stop : workflowCopy(this.lang).deleteTask)
              .fontSize(14)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.danger)
          .onClick((): void => {
            const act = this.confirmAction;
            this.confirmAction = '';
            void this.runAction(async (): Promise<void> => {
              if (act === 'cancel') {
                await this.store.cancelTask(this.hostId, this.taskId);
                if (this.canReturn()) this.onOpenSession(this.sourceId());
              } else {
                await this.store.deleteTask(this.hostId, this.taskId);
                this.onBack();
              }
            });
          });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .height('100%');
  }
}
