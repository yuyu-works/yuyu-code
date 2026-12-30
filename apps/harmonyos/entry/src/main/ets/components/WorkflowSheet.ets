// Workflow starter sheet and "Who does each step" preview card for NewSession,
// ported 1:1 from Kettu for iOS WorkflowSheet.swift and TaskSteps.swift.

import {
  workflowEntryShownDescription,
  workflowEntryShownName,
  workflowStepDisplayName,
} from '@yuyu/kit';
import type {
  StepPick,
  WorkflowEntry,
  WorkflowPace,
  WorkflowStep,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { appStoreFallbackError } from '../state/LanguagePreferenceSync';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  paceLabel,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { YuyuIcon } from './YuyuIcon';
import { Scrim } from './Scrim';
import { sessionStrings } from '../theme/SessionStrings';
import { noStartableWorkflows } from '../yuyu/YuyuSessionText';

const PACE_OPTIONS: WorkflowPace[] = ['quick', 'balanced', 'thorough'];

@Component
export struct WorkflowSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop selectedWorkflowId: string = '';
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onClose: () => void = () => {};
  onPickChat: () => void = () => {};
  onPickWorkflow: (workflow: WorkflowEntry) => boolean = () => false;
  onOpenLibrary?: () => void;

  private availableWorkflows(): WorkflowEntry[] {
    return this.store.hostOnline(this.hostId) ? this.store.startableWorkflows(this.hostId) : [];
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onClose() });

      Column({ space: 12 }) {
        Row() {
          Text(workflowCopy(this.lang).workflowPickerTitle)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (this.onOpenLibrary !== undefined) {
            Text(workflowCopy(this.lang).workflowPickerLibrary)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .onClick((): void => {
                this.onClose();
                if (this.onOpenLibrary !== undefined) this.onOpenLibrary();
              });
          }
        }
        .width('100%');

        Scroll() {
          Column({ space: 8 }) {
            // Regular chat session option
            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'chat', iconSize: 17, tint: this.palette.iconInk });
              }
              .width(34)
              .height(34)
              .borderRadius(10)
              .backgroundColor(this.palette.subtle);

              Column({ space: 2 }) {
                Text(workflowCopy(this.lang).workflowPickerChat)
                  .fontSize(14.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink);
                Text(workflowCopy(this.lang).workflowPickerChatDetail)
                  .fontSize(12)
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (this.selectedWorkflowId.length === 0) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
              }
            }
            .width('100%')
            .padding(12)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({
              width: this.selectedWorkflowId.length === 0 ? 1 : 0.75,
              color: this.selectedWorkflowId.length === 0 ? this.palette.control : this.palette.lineSubtle,
            })
            .onClick((): void => {
              this.onPickChat();
              this.onClose();
            });

            if (!this.store.hostOnline(this.hostId)) {
              Text(sessionStrings(this.lang).remoteHostOffline).fontColor(this.palette.ink3);
            } else if (this.store.workflowsLoadedByHost[this.hostId] === false || this.store.workflowsErrorByHost[this.hostId]) {
              Text(this.store.workflowsErrorByHost[this.hostId] ?? appStoreFallbackError('load_workflows', this.lang))
                .fontColor(this.palette.ink2);
              Button(workflowCopy(this.lang).retry)
                .onClick((): void => { void this.store.refreshWorkflows(this.hostId); });
            } else if (!this.store.workflowsLoadedByHost[this.hostId]) {
              Text(sessionStrings(this.lang).loading).fontColor(this.palette.ink3);
            } else if (this.availableWorkflows().length === 0) {
              Text(noStartableWorkflows(this.lang)).fontColor(this.palette.ink3);
            }

            ForEach(
              this.availableWorkflows(),
              (wf: WorkflowEntry) => {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'flowchart', iconSize: 17, tint: this.palette.ink2 });
                  }
                  .width(34)
                  .height(34)
                  .borderRadius(10)
                  .backgroundColor(this.palette.subtle);

                  Column({ space: 2 }) {
                    Text(workflowEntryShownName(wf, this.lang))
                      .fontSize(14.5)
                      .fontWeight(600)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if ((workflowEntryShownDescription(wf, this.lang) ?? '').length > 0) {
                      Text(workflowEntryShownDescription(wf, this.lang) ?? '')
                        .fontSize(12)
                        .fontColor(this.palette.ink3)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  if (this.selectedWorkflowId === wf.id) {
                    YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                  }
                }
                .width('100%')
                .padding(12)
                .borderRadius(14)
                .backgroundColor(this.palette.card)
                .border({
                  width: this.selectedWorkflowId === wf.id ? 1 : 0.75,
                  color: this.selectedWorkflowId === wf.id ? this.palette.control : this.palette.lineSubtle,
                })
                .onClick((): void => {
                  if (wf.hostId === this.hostId && this.store.hostOnline(this.hostId) && this.onPickWorkflow(wf)) {
                    this.onClose();
                  }
                });
              },
              (wf: WorkflowEntry): string => JSON.stringify([wf.hostId, wf.id]),
            );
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
}

/** Preview card rendered in NewSessionPage when a Workflow is selected (replaces empty hero). */
@Component
export struct TaskStepsCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop workflow: WorkflowEntry;
  @Prop pace: WorkflowPace = 'balanced';
  @Prop pins: Record<string, StepPick> = {};
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onChangePace?: (pace: WorkflowPace) => void;
  onTapStep?: (step: WorkflowStep) => void;
  onClearWorkflow?: () => void;

  private steps(): WorkflowStep[] {
    return this.workflow.workflow?.steps ?? [];
  }

  private effectivePick(step: WorkflowStep): StepPick | undefined {
    return this.pins[step.id] ?? this.workflow.pins[step.id];
  }

  private actorLabel(step: WorkflowStep): string {
    if (step.by === 'you') return this.lang === 'zh-CN' ? '由你处理' : 'You';
    const pick = this.effectivePick(step);
    if (pick === undefined) return workflowCopy(this.lang).taskStepsAuto;
    const name = this.store.agentDisplayName(this.hostId, pick.agentId);
    const modelLabel = this.store.formatModelChoiceLabel(this.hostId, pick.agentId, pick.model, false);
    const effortLabel = this.store.formatEffortChoiceLabel(this.hostId, pick.agentId, pick.model, pick.effort);
    const parts: string[] = [name];
    if (modelLabel !== null) parts.push(modelLabel);
    if (effortLabel !== null) parts.push(effortLabel);
    return parts.join(' · ');
  }

  build() {
    Column({ space: 12 }) {
      // Workflow header + dismiss
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'flowchart', iconSize: 17, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(9)
        .backgroundColor(this.palette.subtle);

        Column({ space: 2 }) {
          Text(workflowEntryShownName(this.workflow, this.lang))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if ((workflowEntryShownDescription(this.workflow, this.lang) ?? '').length > 0) {
            Text(workflowEntryShownDescription(this.workflow, this.lang) ?? '')
              .fontSize(12)
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (this.onClearWorkflow !== undefined) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(workflowCopy(this.lang).close)
          .onClick((): void => {
            if (this.onClearWorkflow !== undefined) this.onClearWorkflow();
          });
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      // Pace segmented selector
      Row({ space: 4 }) {
        ForEach(
          PACE_OPTIONS,
          (p: WorkflowPace) => {
            Text(paceLabel(p, this.lang))
              .fontSize(12.5)
              .fontWeight(this.pace === p ? 600 : 500)
              .fontColor(this.pace === p ? this.palette.ink : this.palette.ink3)
              .textAlign(TextAlign.Center)
              .padding({ top: 6, bottom: 6 })
              .borderRadius(8)
              .backgroundColor(this.pace === p ? this.palette.card : Color.Transparent)
              .layoutWeight(1)
              .onClick((): void => {
                if (this.onChangePace !== undefined) this.onChangePace(p);
              });
          },
          (p: WorkflowPace): string => p,
        );
      }
      .width('100%')
      .padding(3)
      .borderRadius(11)
      .backgroundColor(this.palette.subtle);

      // Who does each step
      Column({ space: 6 }) {
        Text(workflowCopy(this.lang).taskStepsHeading)
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.palette.ink3);

        Column({ space: 0 }) {
          ForEach(
            this.steps(),
            (step: WorkflowStep, idx: number) => {
              Column() {
                if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 32 });
                Row({ space: 8 }) {
                  Text(String(idx + 1))
                    .fontSize(11.5)
                    .fontWeight(600)
                    .fontColor(this.palette.ink3)
                    .width(18)
                    .textAlign(TextAlign.Center);
                  Text(this.workflow.workflow !== undefined
                    ? workflowStepDisplayName(this.workflow.workflow, step.id, this.lang)
                    : step.name)
                    .fontSize(13.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  Text(this.actorLabel(step))
                    .fontSize(12.5)
                    .fontColor(this.effectivePick(step) !== undefined ? this.palette.control : this.palette.ink3)
                    .maxLines(2)
                    .textAlign(TextAlign.End)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .constraintSize({ maxWidth: '60%' });
                  if (step.by !== 'you') {
                    YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
                  }
                }
                .width('100%')
                .padding({ left: 8, right: 10, top: 9, bottom: 9 })
                .alignItems(VerticalAlign.Center)
                .onClick((): void => {
                  if (step.by !== 'you' && this.onTapStep !== undefined) {
                    this.onTapStep(step);
                  }
                });
              }
              .width('100%');
            },
            (step: WorkflowStep): string => `${step.id}:${this.effectivePick(step)?.agentId ?? ''}:${this.effectivePick(step)?.model ?? ''}`,
          );
        }
        .width('100%')
        .borderRadius(12)
        .backgroundColor(this.palette.subtle)
        .clip(true);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start);
  }
}
