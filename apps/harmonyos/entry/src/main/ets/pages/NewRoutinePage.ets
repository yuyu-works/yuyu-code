// Create new routine screen, ported 1:1 from Kettu for iOS NewRoutinePage.swift.
// Supports blank start, example template prefill, or duplicating an existing routine.

import {
  buildDuplicateRoutineDraft,
  previewSchedule,
  resolveNewRoutineSubmitDraft,
  routineZone,
  scheduleTimeZoneOf,
  STANDARD_PERMISSION_SCOPE,
  withScheduleTimeZone,
} from '@yuyu/kit';
import type {
  HostSummary,
  PermissionScope,
  Routine,
  RoutineDraft,
  RoutineExample,
  RoutineOption,
  RoutineSchedule,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent } from '../state/LiveSessions';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { routineCopy } from '../theme/RoutineStrings';
import { RoutineScopeRows, RoutineTimeLimitRow, RoutineWhereRows } from '../components/RoutineForm';
import type { RoutineWhereSelection } from '../components/RoutineForm';
import { ScheduleEditor } from '../components/ScheduleEditor';
import { TurnDots } from '../components/TurnDots';
import { zoneOffset } from '../yuyu/parity/YuyuRoutineTimeSheet';

interface RoutineAgentChoice {
  id: string;
  options: RoutineOption[];
  state: 'ready' | 'waiting' | 'empty';
}

@Component
export struct NewRoutinePage {
  @ObjectLink store: AppStore;
  @Prop template: RoutineExample | undefined = undefined;
  @Prop duplicateFrom: Routine | undefined = undefined;
  @Prop initialHostId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onClose: () => void = () => {};
  onCreated: (routine: Routine) => void = () => {};

  @State name: string = '';
  @State prompt: string = '';
  @State hostId: string = '';
  @State projectPath: string | null = null;
  @State agentId: string = '';
  @State options: RoutineOption[] = [];
  @State schedule: RoutineSchedule = { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' };
  @State scope: PermissionScope = {
    level: STANDARD_PERMISSION_SCOPE.level,
    web: STANDARD_PERMISSION_SCOPE.web,
  };
  @State timeLimitMinutes: number = 60;
  @State saving: boolean = false;
  @State errorText: string = '';
  @State agentChanged: boolean = false;
  private copiedDraft?: RoutineDraft;
  private copiedHostId?: string;
  private scopeChanged: boolean = false;

  aboutToAppear(): void {
    const online = this.store.hosts.filter((h: HostSummary): boolean => h.signal === 'connected');
    const preferredHost = this.duplicateFrom?.hostId
      ?? (this.initialHostId || undefined)
      ?? (this.store.selectedHostId !== null && this.store.isHostConnected(this.store.selectedHostId)
        ? this.store.selectedHostId
        : (online.length > 0 ? online[0].id : (this.store.hosts.length > 0 ? this.store.hosts[0].id : '')));
    this.hostId = preferredHost;

    const defaultAgent = this.store.hostAgentsByHost[this.hostId]?.[0]?.id ?? '';

    if (this.duplicateFrom !== undefined) {
      const src = this.duplicateFrom;
      const copyDraft = buildDuplicateRoutineDraft(src, this.lang === 'zh-CN' ? '副本' : 'copy');
      this.copiedDraft = copyDraft;
      this.copiedHostId = src.hostId;
      this.name = copyDraft.name;
      this.prompt = copyDraft.prompt;
      this.projectPath = copyDraft.projectPath;
      this.agentId = copyDraft.agentId.length > 0 ? copyDraft.agentId : defaultAgent;
      this.options = copyDraft.options.slice();
      this.schedule = copyDraft.schedule;
      this.scope = { level: copyDraft.scope.level, web: copyDraft.scope.web };
      this.timeLimitMinutes = copyDraft.timeLimitMinutes;
    } else if (this.template !== undefined) {
      this.name = this.template.name;
      this.prompt = this.template.prompt;
      this.agentId = defaultAgent;
      this.schedule = this.template.schedule;
      this.scope = { level: this.template.scope.level, web: this.template.scope.web };
    } else {
      this.agentId = defaultAgent;
    }
  }

  private botGone(): boolean {
    const id = this.copiedDraft?.botId;
    return !!id && this.copiedHostId === this.hostId &&
      this.store.hasCurrentBotList(this.hostId) && !this.store.botById(this.hostId, id);
  }

  private followingBotName(): string {
    const draft = this.copiedDraft;
    if (!draft?.botId || draft.inheritBotAgent !== true || this.agentChanged ||
      this.hostId !== this.copiedHostId || this.botGone()) {
      return '';
    }
    return this.store.botById(this.hostId, draft.botId)?.name.trim() || 'Bot';
  }

  /** The clock the routine will run by: a copy keeps the zone it was given, others go by the computer. */
  private zone(): string {
    const own = this.copiedDraft === undefined ? undefined : scheduleTimeZoneOf(this.copiedDraft.schedule);
    return routineZone(withScheduleTimeZone(this.schedule, own), this.store.routineZoneByHost[this.hostId]);
  }

  private selectedAgent(): RoutineAgentChoice {
    // A disconnected computer's cached menu cannot invalidate the user's choice.
    const agents = this.store.isHostConnected(this.hostId) ? this.store.hostAgentsByHost[this.hostId] : undefined;
    if (this.followingBotName() || agents?.some((agent: LiveAgent): boolean => agent.id === this.agentId)) {
      return { id: this.agentId, options: this.options, state: 'ready' };
    }
    if (!agents?.length) {
      return { id: this.agentId, options: this.options, state: agents === undefined ? 'waiting' : 'empty' };
    }
    return { id: agents[0].id, options: [], state: 'ready' };
  }

  private canSubmit(): boolean {
    if (this.saving) return false;
    if (this.hostId.length === 0 || !this.store.isHostConnected(this.hostId)) return false;
    if (this.selectedAgent().state !== 'ready' || this.prompt.trim().length === 0) return false;
    if (previewSchedule(this.schedule, Date.now(), zoneOffset(this.zone())).problem !== undefined) return false;
    return true;
  }

  private async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.saving = true;
    this.errorText = '';
    try {
      const agent = this.selectedAgent();
      const draft: RoutineDraft = resolveNewRoutineSubmitDraft(
        this.copiedDraft,
        this.copiedHostId,
        this.hostId,
        this.name,
        this.prompt,
        agent.id,
        this.projectPath,
        agent.options,
        this.schedule,
        this.scope,
        this.timeLimitMinutes,
        this.agentChanged,
        this.scopeChanged,
        this.botGone(),
      );
      const created = await this.store.createRoutine(this.hostId, draft);
      this.onCreated(created);
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
      this.saving = false;
    }
  }

  build() {
    Column() {
      // Header bar
      Row({ space: 6 }) {
        Text(routineCopy(this.lang).cancel)
          .fontSize(15)
          .fontColor(this.palette.ink2)
          .constraintSize({ minWidth: 48, minHeight: 48 })
          .padding({ left: 4, right: 4 })
          .textAlign(TextAlign.Start)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onClose());

        Text(routineCopy(this.lang).newRoutineTitle)
          .fontSize(16.5)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        Row({ space: 6 }) {
          if (this.saving) {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12 });
          }
          Text(this.saving ? routineCopy(this.lang).creating : routineCopy(this.lang).create)
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.canSubmit() ? this.palette.control : this.palette.disabled);
        }
        .constraintSize({ minWidth: 48, minHeight: 48 })
        .padding({ left: 4, right: 4 })
        .justifyContent(FlexAlign.End)
        .alignItems(VerticalAlign.Center)
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .enabled(this.canSubmit())
        .onClick((): void => { void this.submit(); });
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: this.topInset + 4, bottom: 4 })
      .backgroundColor(this.palette.app)
      .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
      .alignItems(VerticalAlign.Center);

      Scroll() {
        Column({ space: 16 }) {
          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(12.5)
              .fontColor(this.palette.danger)
              .padding(10)
              .width('100%')
              .borderRadius(10)
              .backgroundColor(this.palette.dangerTint);
          }

          // Name & Prompt
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionBasics)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            Column({ space: 0 }) {
              TextInput({ text: this.name, placeholder: routineCopy(this.lang).nameOptionalPlaceholder })
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .onChange((val: string): void => { this.name = val; });

              Divider().color(this.palette.lineSubtle).margin({ left: 14 });

              TextArea({ text: this.prompt, placeholder: routineCopy(this.lang).fieldPromptPlaceholder })
                .fontSize(14)
                .lineHeight(20)
                .fontColor(this.palette.prose)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .constraintSize({ minHeight: 96 })
                .padding({ left: 14, right: 14, top: 10, bottom: 12 })
                .onChange((val: string): void => { this.prompt = val; });
            }
            .width('100%')
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.lineSubtle });

            Text(routineCopy(this.lang).newPromptFootnote)
              .fontSize(11.5)
              .fontColor(this.palette.ink3)
              .padding({ left: 4, right: 4 });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Schedule editor
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionSchedule)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            ScheduleEditor({
              schedule: this.schedule,
              zone: this.zone(),
              palette: this.palette,
              lang: this.lang,
              onChange: (next: RoutineSchedule): void => { this.schedule = next; },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Where it runs
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionWhere)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            RoutineWhereRows({
              store: this.store,
              hostId: this.hostId,
              allowHostChange: true,
              projectPath: this.projectPath,
              agentId: this.selectedAgent().id,
              options: this.selectedAgent().options,
              noAgents: this.selectedAgent().state === 'empty',
              botName: this.followingBotName(),
              botId: this.hostId === this.copiedHostId ? this.copiedDraft?.botId ?? '' : '',
              botGone: this.botGone(),
              palette: this.palette,
              lang: this.lang,
              onChange: (sel: RoutineWhereSelection): void => {
                if (sel.runnerPicked) this.agentChanged = true;
                this.hostId = sel.hostId;
                this.projectPath = sel.projectPath;
                this.agentId = sel.agentId;
                this.options = sel.options;
              },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Permissions
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionPermissions)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            RoutineScopeRows({
              scope: this.scope,
              palette: this.palette,
              lang: this.lang,
              onChange: (nextScope: PermissionScope): void => {
                this.scope = nextScope;
                this.scopeChanged = true;
              },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Time limit
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionLimits)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            RoutineTimeLimitRow({
              minutes: this.timeLimitMinutes,
              palette: this.palette,
              lang: this.lang,
              onChange: (mins: number): void => { this.timeLimitMinutes = mins; },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .width('100%')
        .constraintSize({ maxWidth: 760 })
        .padding({ left: 16, right: 16, top: 14, bottom: this.bottomInset + 32 })
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
