// Routine change approval cards, dock body, and settled single-line summary
// for `routine_change` thread entries (iOS PR #95).
// Ported 1:1 from Kettu for iOS RoutineChangeCards.swift:
// - RoutineChangeCard: inline settled line or pending approval card
// - RoutineChangeDock: docked approval card inside RequestDock with before→after
//   strikethrough diffs, expandable prompt preview, full-access danger badge,
//   delete session-count footer, and Confirm / Decline actions.

import {
  permissionScopesEqual,
  schedulesEqual,
} from '@yuyu/kit';
import type {
  RoutineChangeCardFields,
  RoutineChangeDecision,
  RoutineChangeEntry,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatRoutineSchedule,
  formatTimeLimitMinutes,
  routineChangeActionHeading,
  routineChangeConfirmLabel,
  routineChangeSettledLabel,
  routineCopy,
  routineDeleteSessionsNote,
  routinePermissionLabel,
} from '../theme/RoutineStrings';
import { YuyuIcon } from './YuyuIcon';
import { RequestWaitingFooter } from './RequestCardParts';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

interface RoutineDiffRow {
  key: string;
  label: string;
  before?: string;
  after: string;
  danger?: boolean;
}

function isFullAccessRoutine(fields: RoutineChangeCardFields): boolean {
  return fields.permissionMode === 'full-access' || fields.permissionMode === 'full' || fields.permissionMode === 'bypassPermissions';
}

function projectTailName(path: string | undefined, noProjectLabel: string): string {
  if (path === undefined || path.trim().length === 0) return noProjectLabel;
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts.length > 0 && parts[parts.length - 1].length > 0 ? parts[parts.length - 1] : trimmed;
}

function buildRoutineDiffRows(
  entry: RoutineChangeEntry,
  hostId: string,
  store: AppStore,
  lang: AppLanguage,
): RoutineDiffRow[] {
  const c = routineCopy(lang);
  const after = entry.routine;
  const before = entry.before;
  const rows: RoutineDiffRow[] = [];

  if (entry.action === 'delete' || entry.action === 'run') {
    rows.push({
      key: 'name',
      label: c.fieldName,
      after: after.name.length > 0 ? after.name : (entry.routineId ?? '—'),
    });
    rows.push({
      key: 'schedule',
      label: c.fieldSchedule,
      after: formatRoutineSchedule(after.schedule, lang),
    });
    if (after.projectPath !== undefined && after.projectPath.length > 0) {
      rows.push({
        key: 'project',
        label: c.fieldProject,
        after: projectTailName(after.projectPath, c.fieldNoProject),
      });
    }
    return rows;
  }

  const isUpdate = entry.action === 'update' && before !== undefined;

  // Name
  if (!isUpdate || before.name !== after.name) {
    rows.push({
      key: 'name',
      label: c.fieldName,
      before: isUpdate ? before.name : undefined,
      after: after.name,
    });
  }

  // Schedule
  if (!isUpdate || !schedulesEqual(before.schedule, after.schedule)) {
    rows.push({
      key: 'schedule',
      label: c.fieldSchedule,
      before: isUpdate ? formatRoutineSchedule(before.schedule, lang) : undefined,
      after: formatRoutineSchedule(after.schedule, lang),
    });
  }

  // Agent & model
  const afterAgent = formatAgentWithModel(hostId, after.agentId, after.model, after.effort, store);
  const beforeAgent = before !== undefined
    ? formatAgentWithModel(hostId, before.agentId, before.model, before.effort, store)
    : '';
  if (!isUpdate || beforeAgent !== afterAgent) {
    rows.push({
      key: 'agent',
      label: c.fieldAgent,
      before: isUpdate ? beforeAgent : undefined,
      after: afterAgent,
    });
  }

  // Project
  const afterProject = projectTailName(after.projectPath, c.fieldNoProject);
  const beforeProject = before !== undefined ? projectTailName(before.projectPath, c.fieldNoProject) : '';
  if (!isUpdate || beforeProject !== afterProject) {
    rows.push({
      key: 'project',
      label: c.fieldProject,
      before: isUpdate ? beforeProject : undefined,
      after: afterProject,
    });
  }

  // Permissions / scope
  const afterPerm = routinePermissionLabel(after.scope, after.permissionMode, lang);
  const beforePerm = before !== undefined ? routinePermissionLabel(before.scope, before.permissionMode, lang) : '';
  const permChanged = !isUpdate || !permissionScopesEqual(before.scope, after.scope) ||
    (before.permissionMode ?? '') !== (after.permissionMode ?? '');
  if (permChanged) {
    rows.push({
      key: 'scope',
      label: c.fieldScope,
      before: isUpdate ? beforePerm : undefined,
      after: afterPerm,
      danger: isFullAccessRoutine(after),
    });
  }

  // Time limit
  if (!isUpdate || before.timeLimitMinutes !== after.timeLimitMinutes) {
    rows.push({
      key: 'limit',
      label: c.fieldTimeLimit,
      before: isUpdate ? formatTimeLimitMinutes(before.timeLimitMinutes, lang) : undefined,
      after: formatTimeLimitMinutes(after.timeLimitMinutes, lang),
    });
  }

  // Enabled state (on update)
  if (isUpdate && before.enabled !== after.enabled) {
    rows.push({
      key: 'enabled',
      label: c.fieldEnabled,
      before: before.enabled ? c.sectionOn : c.sectionOff,
      after: after.enabled ? c.sectionOn : c.sectionOff,
    });
  }

  // Sub-sessions flag if present
  if (after.allowSubsessions !== undefined && (!isUpdate || before.allowSubsessions !== after.allowSubsessions)) {
    rows.push({
      key: 'subsessions',
      label: c.rcAllowSubsessions,
      before: isUpdate && before.allowSubsessions !== undefined
        ? (before.allowSubsessions ? c.rcYes : c.rcNo)
        : undefined,
      after: after.allowSubsessions ? c.rcYes : c.rcNo,
    });
  }

  return rows;
}

function formatAgentWithModel(
  hostId: string,
  agentId: string,
  model: string | undefined,
  effort: string | undefined,
  store: AppStore,
): string {
  const parts: string[] = [store.agentDisplayName(hostId, agentId)];
  const modelLabel = store.formatModelChoiceLabel(hostId, agentId, model);
  if (modelLabel !== null) parts.push(modelLabel);
  const effortLabel = store.formatEffortChoiceLabel(hostId, agentId, model, effort);
  if (effortLabel !== null) parts.push(effortLabel);
  return parts.join(' · ');
}

/** Single-line settled display shown in the thread once a routine_change request is resolved. */
@Component
export struct RoutineChangeLine {
  @Prop entry: RoutineChangeEntry;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onOpenRoutine?: (hostId: string, routineId: string) => void;

  private canOpenRoutine(): boolean {
    if (this.entry.action === 'delete') return false;
    const outcome = this.entry.outcome;
    if (outcome === undefined) return false;
    if (outcome.kind === 'done' && outcome.routineId !== undefined && outcome.routineId.length > 0) return true;
    return this.entry.routineId !== undefined && this.entry.routineId.length > 0 && outcome.kind === 'done';
  }

  private targetRoutineId(): string {
    const outcome = this.entry.outcome;
    if (outcome !== undefined && outcome.kind === 'done' && outcome.routineId !== undefined && outcome.routineId.length > 0) {
      return outcome.routineId;
    }
    return this.entry.routineId ?? '';
  }

  private iconName(): string {
    const outcome = this.entry.outcome;
    if (outcome === undefined) return 'routines';
    if (outcome.kind === 'done') return 'check-circle';
    if (outcome.kind === 'failed') return 'alert-circle';
    return 'minus-circle';
  }

  private iconTint(): string {
    const outcome = this.entry.outcome;
    if (outcome === undefined) return this.palette.fox;
    if (outcome.kind === 'done') return this.palette.ok;
    if (outcome.kind === 'failed') return this.palette.danger;
    return this.palette.ink3;
  }

  build() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: this.iconName(), iconSize: 14, tint: this.iconTint() });
      Text(routineChangeSettledLabel(this.entry, this.lang))
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.threadText);
      if (this.entry.routine.name.length > 0) {
        Text(`· ${this.entry.routine.name}`)
          .fontSize(13)
          .fontColor(this.palette.threadMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
      } else {
        Column().layoutWeight(1);
      }
      if (this.canOpenRoutine() && this.onOpenRoutine !== undefined) {
        Text(routineCopy(this.lang).viewInRoutines)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .borderRadius(10)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => {
            if (this.onOpenRoutine !== undefined) {
              this.onOpenRoutine(this.hostId, this.targetRoutineId());
            }
          });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 9, bottom: 9 })
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .alignItems(VerticalAlign.Center);
  }
}

/** Shared body rendering field diffs, prompt preview, full-access notice, and footer note. */
@Component
export struct RoutineChangeBody {
  @ObjectLink store: AppStore;
  @Prop entry: RoutineChangeEntry;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State promptExpanded: boolean = false;

  private showPrompt(): boolean {
    if (this.entry.action === 'delete' || this.entry.action === 'run') return false;
    if (this.entry.action === 'update' && this.entry.before !== undefined) {
      return this.entry.before.prompt !== this.entry.routine.prompt;
    }
    return this.entry.routine.prompt.trim().length > 0;
  }

  build() {
    Column({ space: 8 }) {
      if (isFullAccessRoutine(this.entry.routine) && this.entry.action !== 'delete') {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'shield', iconSize: 14, tint: this.palette.danger });
          Text(routineCopy(this.lang).rcFullAccessNotice)
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.danger)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .borderRadius(9)
        .backgroundColor(this.palette.dangerTint)
        .border({ width: 0.75, color: this.palette.dangerBorder })
        .alignItems(VerticalAlign.Center);
      }

      Column({ space: 6 }) {
        ForEach(
          buildRoutineDiffRows(this.entry, this.hostId, this.store, this.lang),
          (row: RoutineDiffRow) => {
            Row({ space: 10 }) {
              Text(row.label)
                .fontSize(12)
                .fontColor(this.palette.ink3)
                .width(74);
              Column({ space: 2 }) {
                if (row.before !== undefined && row.before.length > 0) {
                  Text(row.before)
                    .fontSize(12)
                    .fontColor(this.palette.ink3)
                    .decoration({ type: TextDecorationType.LineThrough, color: this.palette.ink3 })
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                Text(row.after)
                  .fontSize(13)
                  .fontWeight(row.danger === true ? 600 : 500)
                  .fontColor(row.danger === true ? this.palette.danger : this.palette.ink)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
          },
          (row: RoutineDiffRow): string => `${row.key}:${row.after}`,
        );
      }
      .width('100%');

      if (this.showPrompt()) {
        Column({ space: 4 }) {
          Text(routineCopy(this.lang).rcPromptLabel)
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          Text(this.entry.routine.prompt)
            .fontSize(12.5)
            .lineHeight(18)
            .fontColor(this.palette.prose)
            .maxLines(this.promptExpanded ? 40 : 3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.entry.routine.prompt.length > 140 || this.entry.routine.prompt.includes('\n')) {
            Text(this.promptExpanded ? routineCopy(this.lang).rcPromptShowLess : routineCopy(this.lang).rcPromptShowMore)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .onClick((): void => {
                this.promptExpanded = !this.promptExpanded;
              });
          }
        }
        .width('100%')
        .padding(10)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle)
        .alignItems(HorizontalAlign.Start);
      }

      if (this.entry.action === 'delete') {
        Text(routineDeleteSessionsNote(this.entry.sessions ?? 0, this.lang))
          .fontSize(12)
          .fontColor(this.palette.ink3);
      } else if (this.entry.action === 'run') {
        Text(routineCopy(this.lang).rcRunNote)
          .fontSize(12)
          .fontColor(this.palette.ink3);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

/** Inline thread card for `routine_change` entries (renders compact settled line or approval card). */
@Component
export struct RoutineChangeCard {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop hostId: string = '';
  @Prop entry: RoutineChangeEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop answersInDock: boolean = false;
  @State errorText: string = '';
  @State private pendingRev: number = 0;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onOpenRoutine?: (hostId: string, routineId: string) => void;

  aboutToDisappear(): void {
    this.pending.dispose();
  }

  private isBusy(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isGroupPending('routine');
  }

  private isKeySpinning(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private submit(decision: RoutineChangeDecision): void {
    if (this.isBusy()) return;
    this.errorText = '';
    void this.pending.run(
      decision,
      async (): Promise<void> => {
        await this.store.answerRoutineChange(this.sessionId, this.entry.id, decision);
      },
      {
        groupKey: 'routine',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.errorText = msg;
          showAppToast(msg, '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private confirmButtonColor(): string {
    if (this.entry.action === 'delete' || isFullAccessRoutine(this.entry.routine)) {
      return this.palette.danger;
    }
    return this.palette.control;
  }

  build() {
    if (this.entry.outcome !== undefined) {
      RoutineChangeLine({
        entry: this.entry,
        hostId: this.hostId,
        palette: this.palette,
        lang: this.lang,
        onOpenRoutine: this.onOpenRoutine,
      });
    } else {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({
            icon: this.entry.action === 'delete' ? 'trash' : 'routines',
            iconSize: 16,
            tint: this.entry.action === 'delete' ? this.palette.danger : this.palette.fox,
          });
          Text(routineChangeActionHeading(this.entry.action, this.lang))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (isFullAccessRoutine(this.entry.routine) && this.entry.action !== 'delete') {
            Text(routineCopy(this.lang).rcFullAccessBadge)
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.danger)
              .padding({ left: 7, right: 7, top: 3, bottom: 3 })
              .borderRadius(8)
              .backgroundColor(this.palette.dangerTint);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        RoutineChangeBody({
          store: this.store,
          entry: this.entry,
          hostId: this.hostId,
          palette: this.palette,
          lang: this.lang,
        });

        if (this.errorText.length > 0) {
          Text(this.errorText)
            .fontSize(12)
            .fontColor(this.palette.danger);
        }

        if (!this.answersInDock) {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isKeySpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(routineCopy(this.lang).rcDecline)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
              }
            }
            .height(36)
            .layoutWeight(1)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .enabled(!this.isBusy())
            .opacity(!this.isBusy() || this.isKeySpinning('decline') ? 1 : 0.55)
            .onClick((): void => this.submit('decline'));

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isKeySpinning('confirm')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(routineChangeConfirmLabel(this.entry.action, this.lang))
                  .fontSize(13)
                  .fontWeight(600)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .height(36)
            .layoutWeight(1.4)
            .borderRadius(10)
            .backgroundColor(this.confirmButtonColor())
            .enabled(!this.isBusy())
            .opacity(!this.isBusy() || this.isKeySpinning('confirm') ? 1 : 0.55)
            .onClick((): void => this.submit('confirm'));
          }
          .width('100%');
        } else {
          RequestWaitingFooter({
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
      }
      .width('100%')
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({
        width: 1,
        color: this.entry.action === 'delete' || isFullAccessRoutine(this.entry.routine)
          ? this.palette.dangerBorder
          : this.palette.attRing,
      })
      .alignItems(HorizontalAlign.Start);
    }
  }
}

/** Docked variant rendered inside RequestDock when a routine_change request is at the front of the queue. */
@Component
export struct RoutineChangeDock {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop hostId: string = '';
  @Prop entry: RoutineChangeEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop busy: boolean = false;
  onDecision?: (decision: RoutineChangeDecision) => void;

  private confirmButtonColor(): string {
    if (this.entry.action === 'delete' || isFullAccessRoutine(this.entry.routine)) {
      return this.palette.danger;
    }
    return this.palette.control;
  }

  build() {
    Column({ space: 10 }) {
      RoutineChangeBody({
        store: this.store,
        entry: this.entry,
        hostId: this.hostId,
        palette: this.palette,
        lang: this.lang,
      });

      Row({ space: 8 }) {
        Button({ type: ButtonType.Normal }) {
          Text(routineCopy(this.lang).rcDecline)
            .fontSize(13.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        .height(38)
        .layoutWeight(1)
        .borderRadius(11)
        .backgroundColor(this.palette.subtle)
        .enabled(!this.busy)
        .onClick((): void => {
          if (this.onDecision !== undefined) this.onDecision('decline');
        });

        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            if (this.busy) {
              TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
            }
            Text(routineChangeConfirmLabel(this.entry.action, this.lang))
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.palette.primaryInk);
          }
        }
        .height(38)
        .layoutWeight(1.5)
        .borderRadius(11)
        .backgroundColor(this.confirmButtonColor())
        .enabled(!this.busy)
        .onClick((): void => {
          if (this.onDecision !== undefined) this.onDecision('confirm');
        });
      }
      .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
