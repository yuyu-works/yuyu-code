// Chronological Timeline view for Workflow Tasks, ported 1:1 from Kettu for iOS
// TaskTimeline.swift. Displays origin conversation jump, collapsible requirement
// card with pace badge, round cards with outcomes & documents, user notes, and
// deliverables summary.

import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { isKeptWorktreeUnchecked, workflowOutcomeName, workflowStepDisplayName } from '@yuyu/kit';
import type {
  RoundView,
  TaskKeptWorktree,
  TaskNeedSummary,
  TaskNote,
  TaskViewSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatCompactDuration,
  formatRelativeTimestamp,
  paceLabel,
  taskStatusLabel,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { countedWords, worktreeHoldWords, worktreeStrings } from '../theme/WorktreeStrings';
import { YuyuIcon } from './YuyuIcon';
import { TaskDeliverablesList } from './TaskDeliverables';
import { TurnDots } from './TurnDots';

@Component
export struct TaskTimeline {
  @Prop sourceTitle: string = '';
  @ObjectLink store: AppStore;
  @Prop taskView: TaskViewSummary;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop bottomSpace: number = 120;
  onOpenSession?: (sessionId: string) => void;
  onOpenDocument?: (artifactId: string, version: number, title: string, reviewRoundId?: string) => void;
  onOpenLink?: (url: string) => void;
  onRemoveWorktree: (kept: TaskKeptWorktree) => void = () => {};

  @State reqExpanded: boolean = false;

  private fullSessionId(raw: string): string {
    return raw.includes('/') ? raw : `${this.hostId}/${raw}`;
  }

  private stepTitleOf(stepId: string): string {
    if (this.taskView.fullWorkflow !== undefined) {
      return workflowStepDisplayName(this.taskView.fullWorkflow, stepId, this.lang);
    }
    const brief = this.taskView.workflow?.steps ?? [];
    for (let i = 0; i < brief.length; i++) {
      if (brief[i].id === stepId) return brief[i].name;
    }
    return stepId;
  }

  private isRoundWorking(r: RoundView): boolean {
    return r.state === 'working' || r.state === 'picking' || r.state === 'starting' || r.state === 'queued';
  }

  private roundStateColor(r: RoundView): string {
    if (this.isRoundWorking(r) || r.state === 'reviewing' || r.state === 'person') return this.palette.fox;
    if (r.state === 'done') return this.palette.ok;
    if (r.state === 'stuck') return this.palette.danger;
    return this.palette.ink3;
  }

  private roundActorLine(r: RoundView): string {
    const parts: string[] = [];
    if (r.by !== undefined) {
      parts.push(this.store.agentDisplayName(this.hostId, r.by.agentId));
      const modelLabel = this.store.formatModelChoiceLabel(this.hostId, r.by.agentId, r.by.model, false);
      if (modelLabel !== null) parts.push(modelLabel);
      const effortLabel = this.store.formatEffortChoiceLabel(
        this.hostId,
        r.by.agentId,
        r.by.model,
        r.by.effort,
      );
      if (effortLabel !== null) parts.push(effortLabel);
    }
    if (r.startedAt !== undefined && r.endedAt !== undefined && r.endedAt > r.startedAt) {
      parts.push(formatCompactDuration(r.endedAt - r.startedAt, this.lang));
    }
    return parts.join(' · ');
  }

  private reviewRoundIdForDoc(round: RoundView): string | undefined {
    const needs: TaskNeedSummary[] = this.taskView.needs;
    for (let i = 0; i < needs.length; i++) {
      const n = needs[i];
      if (n.kind === 'review' && n.roundId === round.id) return n.roundId;
    }
    return undefined;
  }

  /** The worktrees an ended task left on disk. */
  private kept(): TaskKeptWorktree[] {
    return this.taskView.summary.status === 'running' ? [] : (this.taskView.keptWorktrees ?? []);
  }

  /** A row each: its branch, what keeps it there, where it is, and Delete. */
  @Builder
  private KeptWorktrees() {
    Column({ space: 8 }) {
      Text(countedWords(this.kept().length, worktreeStrings(this.lang).taskKeptOne,
        worktreeStrings(this.lang).taskKeptMany))
        .fontSize(12.5)
        .fontWeight(600)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });
      Column() {
        ForEach(this.kept(), (worktree: TaskKeptWorktree, index: number) => {
          Row({ space: 12 }) {
            Column({ space: 3 }) {
              Text(worktree.branch)
                .fontSize(14)
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .ellipsisMode(EllipsisMode.CENTER)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(worktreeHoldWords(worktree.holds, this.lang).join(' · '))
                .fontSize(13)
                .fontColor(this.palette.ink2);
              Text(worktree.path)
                .fontSize(12)
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .ellipsisMode(EllipsisMode.CENTER)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            // What could not be read is looked at again first; nothing there can be removed unseen.
            Button(isKeptWorktreeUnchecked(worktree)
              ? worktreeStrings(this.lang).checkAgain : worktreeStrings(this.lang).deleteAction)
              .height(32)
              .padding({ left: 12, right: 12 })
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(isKeptWorktreeUnchecked(worktree) ? this.palette.ink : this.palette.dangerStrong)
              .backgroundColor(isKeptWorktreeUnchecked(worktree) ? this.palette.subtle : this.palette.dangerTint)
              .borderRadius(10)
              .enabled(this.store.isHostConnected(this.hostId))
              .onClick((): void => this.onRemoveWorktree(worktree));
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 11, bottom: 11 })
          .border({ width: { top: index === 0 ? 0 : 0.5 }, color: this.palette.lineSubtle })
          .alignItems(VerticalAlign.Center);
        }, (worktree: TaskKeptWorktree): string => JSON.stringify(worktree));
      }
      .width('100%')
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.75, color: this.palette.lineSubtle });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.kept().length > 0) {
          this.KeptWorktrees();
        }

        // Origin conversation jump link
        if (this.sourceTitle && this.taskView.from?.sessionId !== undefined && this.taskView.from.sessionId.length > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'chat', iconSize: 15, tint: this.palette.control });
            Text(returnCopy(this.lang).original + " · " + this.sourceTitle)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.control });
          }
          .width('100%')
          .padding({ left: 13, right: 13, top: 10, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => {
            if (this.onOpenSession !== undefined && this.taskView.from?.sessionId !== undefined) {
              this.onOpenSession(this.fullSessionId(this.taskView.from.sessionId));
            }
          });
        }

        // Collapsible Requirement card
        if (this.taskView.text !== undefined && this.taskView.text.trim().length > 0) {
          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Text(workflowCopy(this.lang).requirementTitle)
                .fontSize(12)
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .layoutWeight(1);

              if (this.taskView.pace !== undefined) {
                Text(paceLabel(this.taskView.pace, this.lang))
                  .fontSize(11)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                  .borderRadius(7)
                  .backgroundColor(this.palette.subtle);
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Text(this.taskView.text)
              .fontSize(13.5)
              .lineHeight(19.5)
              .fontColor(this.palette.prose)
              .maxLines(this.reqExpanded ? 60 : 4)
              .textOverflow({ overflow: TextOverflow.Ellipsis });

            if (this.taskView.text.length > 180 || this.taskView.text.includes('\n')) {
              Text(this.reqExpanded ? workflowCopy(this.lang).showLess : workflowCopy(this.lang).showMore)
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .onClick((): void => { this.reqExpanded = !this.reqExpanded; });
            }
          }
          .width('100%')
          .padding(13)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .alignItems(HorizontalAlign.Start);
        }

        // Rounds timeline
        ForEach(
          this.taskView.fullRounds ?? [],
          (round: RoundView) => {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                if (this.isRoundWorking(round)) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.fox,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                } else if (round.state === 'done') {
                  YuyuIcon({ icon: 'check-circle', iconSize: 15, tint: this.palette.ok });
                } else if (round.state === 'stuck') {
                  YuyuIcon({ icon: 'x-circle', iconSize: 15, tint: this.palette.danger });
                } else {
                  Column()
                    .width(9)
                    .height(9)
                    .borderRadius(4.5)
                    .backgroundColor(this.roundStateColor(round));
                }

                Text(this.stepTitleOf(round.stepId))
                  .fontSize(14.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);

                if (round.n > 1) {
                  Text(`#${round.n}`)
                    .fontSize(11)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                    .borderRadius(7)
                    .backgroundColor(this.palette.subtle);
                }

                Text(round.outcome !== undefined
                  ? workflowOutcomeName(this.taskView, round.stepId, round.outcome, this.lang)
                  : taskStatusLabel(round.state, this.lang))
                  .fontSize(11.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.roundStateColor(round));
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              if (this.roundActorLine(round).length > 0) {
                Text(this.roundActorLine(round))
                  .fontSize(12)
                  .fontColor(this.palette.ink3);
              }

              if (round.note !== undefined && round.note.length > 0) {
                Text(round.note)
                  .fontSize(13)
                  .lineHeight(18.5)
                  .fontColor(this.palette.prose)
                  .maxLines(5)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }

              if (round.sentBack !== undefined && round.sentBack.note !== undefined && round.sentBack.note.length > 0) {
                Column({ space: 3 }) {
                  Text(workflowCopy(this.lang).sentBackLabel)
                    .fontSize(11)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  Text(`${workflowCopy(this.lang).youPrefix}: ${round.sentBack.note}`)
                    .fontSize(12.5)
                    .lineHeight(18)
                    .fontColor(this.palette.ink2);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                .borderRadius(9)
                .backgroundColor(this.palette.subtle)
                .border({ width: 0.5, color: this.palette.lineSubtle })
                .alignItems(HorizontalAlign.Start);
              }

              if (round.document !== undefined) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'doc', iconSize: 14, tint: this.palette.control });
                  Text(`${round.document.title} · v${round.document.version}`)
                    .fontSize(12.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                .borderRadius(9)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => {
                  if (this.onOpenDocument !== undefined && round.document !== undefined) {
                    this.onOpenDocument(
                      round.document.artifactId,
                      round.document.version,
                      round.document.title,
                      this.reviewRoundIdForDoc(round),
                    );
                  }
                });
              }

              if (round.sessionId !== undefined && round.sessionId.length > 0) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'sessions', iconSize: 12, tint: this.palette.ink3 });
                  Text(workflowCopy(this.lang).overviewOpenSession)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2);
                }
                .padding({ top: 2 })
                .onClick((): void => {
                  if (this.onOpenSession !== undefined && round.sessionId !== undefined) {
                    this.onOpenSession(this.fullSessionId(round.sessionId));
                  }
                });
              }
            }
            .width('100%')
            .padding(13)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({
              width: this.isRoundWorking(round) ? 1 : 0.75,
              color: this.isRoundWorking(round) ? this.palette.attRing : this.palette.lineSubtle,
            })
            .alignItems(HorizontalAlign.Start)
            .onClick((): void => {
              if (round.sessionId !== undefined && round.sessionId.length > 0 && this.onOpenSession !== undefined) {
                this.onOpenSession(this.fullSessionId(round.sessionId));
              }
            });
          },
          (round: RoundView): string => `${round.id}:${round.state}:${round.endedAt ?? 0}`,
        );

        // User notes ("You: ..." without colored left vertical bar)
        if ((this.taskView.notes ?? []).length > 0) {
          ForEach(
            this.taskView.notes ?? [],
            (note: TaskNote, idx: number) => {
              Column({ space: 4 }) {
                Text(`${workflowCopy(this.lang).youPrefix}: ${note.text}`)
                  .fontSize(13.5)
                  .lineHeight(19)
                  .fontColor(this.palette.ink);
                Text(formatRelativeTimestamp(note.at, this.lang))
                  .fontSize(11)
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.card)
              .border({ width: 0.75, color: this.palette.lineSubtle })
              .alignItems(HorizontalAlign.Start);
            },
            (note: TaskNote, idx: number): string => `${idx}:${note.at}`,
          );
        }

        // Deliverables summary
        if ((this.taskView.deliverables ?? []).length > 0) {
          Column({ space: 8 }) {
            Text(workflowCopy(this.lang).deliverablesTitle)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            TaskDeliverablesList({
              store: this.store,
              hostId: this.hostId,
              taskId: this.taskView.summary.id,
              deliverables: this.taskView.deliverables ?? [],
              palette: this.palette,
              lang: this.lang,
              onOpenDocument: (artifactId: string, version: number, title: string): void => {
                if (this.onOpenDocument !== undefined) {
                  this.onOpenDocument(artifactId, version, title);
                }
              },
              onOpenLink: this.onOpenLink,
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        if (this.sourceTitle && this.taskView.from?.sessionId) {
          Text(returnCopy(this.lang).returnTo.replace('{1}', this.sourceTitle))
            .fontSize(14).fontColor(this.palette.control).padding(12)
            .onClick((): void => {
              const sid = this.taskView.from?.sessionId;
              if (sid && this.onOpenSession) this.onOpenSession(this.fullSessionId(sid));
            });
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: this.bottomSpace })
      .alignItems(HorizontalAlign.Start);
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .backgroundColor(this.palette.desk);
  }
}
