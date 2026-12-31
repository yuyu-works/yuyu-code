import { harnessIdOf, routineRunAgentId } from '@yuyu/kit';
import { withAlpha } from '../../theme/PullColors';
import type { Routine } from '@yuyu/kit';
import { formatRoutineSchedule } from '../../theme/RoutineStrings';
import { AgentBubble } from '../../components/AgentMark';
import { BotAvatarView } from '../../components/BotAvatarView';
import { SoftSwitch } from '../../components/SoftSwitch';
import { TurnDots } from '../../components/TurnDots';
import type { AppStore } from '../../state/AppStore';
import { overviewStrings } from '../../theme/OverviewStrings';
import type { ThemePalette } from '../../theme/Palette';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont, systemScaleStepIndex } from '../../theme/Typography';
import { RoutineCardSize, routineCardWords, routineFresh } from './YuyuRoutineCards';

export function routineAgentLabel(store: AppStore, routine: Routine, language: AppLanguage): string {
  const agentId = routineRunAgentId(routine, routine.botId ? store.botById(routine.hostId, routine.botId) : undefined);
  const name = store.agentDisplayName(routine.hostId, agentId).trim();
  if (name && name !== agentId) return name;
  return language === 'zh-CN' ? stringsFor(language).agent : 'the agent';
}

export function routineLargeText(index: number): boolean {
  return index >= 5 || systemScaleStepIndex() >= 5;
}

@Component
export struct RoutineCardAvatar {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop hostId: string = '';
  @Prop botId: string = '';
  @Prop agentId: string = '';
  @Prop faceSize: number = RoutineCardSize.face;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;

  private ground(): string {
    const harness = harnessIdOf(this.agentId);
    if (harness === 'claude-code') return withAlpha(this.palette.att, 0.1);
    if (harness === 'codex') return withAlpha(this.palette.violet, 0.12);
    return this.palette.subtle;
  }

  build() {
    Stack() {
      if (this.botId && this.store.botById(this.hostId, this.botId)) {
        BotAvatarView({
          botHostId: this.hostId, botId: this.botId, avatarSize: this.faceSize, palette: this.palette,
          avatar: this.store.botById(this.hostId, this.botId)!.avatar,
          fallbackName: this.store.botById(this.hostId, this.botId)!.name,
          customImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
          botUpdatedAt: this.store.botById(this.hostId, this.botId)!.updatedAt,
          ground: this.palette.card, isDark: this.isDark, reduceMotion: this.reduceMotion, status: '',
        });
      } else {
        Row().width(this.faceSize).height(this.faceSize).backgroundColor(this.ground());
        AgentBubble({ agentId: this.agentId, agentName: this.agentId, isDark: this.isDark,
          bubbleColor: withAlpha(this.palette.card, 0), ink: this.palette.ink, bubbleSize: this.faceSize });
      }
    }.width(this.faceSize).height(this.faceSize).borderRadius(this.faceSize * 0.28)
    .backgroundColor(this.botId && this.store.botById(this.hostId, this.botId) ? this.palette.controlTint : this.palette.card)
    .clip(true).accessibilityLevel('no');
  }
}

@Component
export struct RoutineCardLine {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop fresh: number = 0;
  @Prop line: string = '';
  @Prop warning: boolean = false;

  build() {
    Row({ space: 6 }) {
      if (this.fresh > 0) {
        Text(routineFresh(this.fresh, this.language)).fontWeight(600).fontColor(this.palette.control)
          .fontSize(scaledFont(RoutineCardSize.line, this.textSizeIndex)).maxLines(1);
      }
      Text(this.line).layoutWeight(1).fontColor(this.warning ? this.palette.warning : this.palette.ink3)
        .fontSize(scaledFont(RoutineCardSize.line, this.textSizeIndex))
        .maxLines(routineLargeText(this.textSizeIndex) ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
    }.width('100%');
  }
}

@Component
export struct RoutineCardSide {
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop clock: string = '';
  @Prop detail: string = '';
  @Prop working: boolean = false;
  @Prop warning: boolean = false;
  @Prop leading: boolean = false;

  @Builder
  private SideContent() {
    if (this.working) {
      TurnDots({ color: this.palette.fox, dotGridSize: 16, reduceMotion: this.reduceMotion });
    } else if (this.clock) {
      Text(this.clock).fontSize(scaledFont(RoutineCardSize.clock, this.textSizeIndex))
        .fontWeight(600).fontColor(this.palette.ink).fontFeature("'tnum' 1");
    }
    if (this.detail) {
      Text(this.detail).fontSize(scaledFont(RoutineCardSize.detail, this.textSizeIndex))
        .fontColor(this.working ? this.palette.att : (this.warning ? this.palette.warning : this.palette.ink3))
        .maxLines(this.leading && !this.working ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
    }
  }

  build() {
    if (this.leading && this.working) {
      Row({ space: 6 }) {
        this.SideContent();
      }
    } else {
      Column({ space: 3 }) {
        this.SideContent();
      }.alignItems(this.leading ? HorizontalAlign.Start : HorizontalAlign.End);
    }
  }
}

@Component
export struct RoutineCardSwitch {
  @Prop palette: ThemePalette;
  @Prop label: string = '';
  @Prop on: boolean = false;
  @Prop usable: boolean = true;
  onToggle: (enabled: boolean) => void = () => {};

  build() {
    Toggle({ type: ToggleType.Switch, isOn: this.on })
      .contentModifier(new SoftSwitch(this.palette.switchOn, this.palette.track))
      .accessibilityText(this.label).enabled(this.usable)
      .onChange((value: boolean): void => { if (this.usable && this.on !== value) this.onToggle(value); });
  }
}

@Component
export struct RoutineCardButtons {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop kind: string = 'open';
  @Prop agent: string = '';
  @Prop busy: boolean = false;
  @Prop canRun: boolean = true;
  @Prop openRunLabel: string = '';
  @Prop stacked: boolean = false;
  onAnswer: (allow: boolean) => void = () => {};
  onReview: () => void = () => {};
  onRun: () => void = () => {};
  onFix: () => void = () => {};

  private title(primary: boolean): string {
    const words = routineCardWords(this.language);
    if (this.kind === 'failed') return primary ? words.fix.replace('{agent}', this.agent) : this.openRunLabel || words.again;
    if (this.kind !== 'answer') return words.review;
    return primary ? overviewStrings(this.language).detailAllowOnce : overviewStrings(this.language).detailDeny;
  }

  private press(primary: boolean): void {
    if (this.busy) return;
    if (this.kind === 'answer') this.onAnswer(primary);
    else if (this.kind !== 'failed') this.onReview();
    else if (primary) this.onFix();
    else if (this.openRunLabel) this.onReview();
    else if (this.canRun) this.onRun();
  }

  @Builder
  private Action(primary: boolean, paired: boolean) {
    Button({ type: ButtonType.Normal }) {
      Text(this.title(primary)).fontWeight(600).fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(primary ? this.palette.onFill : this.palette.ink).textAlign(TextAlign.Center);
    }
    .layoutWeight(paired ? 1 : 0).width(paired ? '50%' : '100%').constraintSize({ minHeight: this.openRunLabel ? 44 : 38 })
    .padding({ left: 8, right: 8, top: 6, bottom: 6 })
    .backgroundColor(primary ? this.palette.control : this.palette.card)
    .border({ width: primary ? 0 : 0.5, color: this.palette.line }).borderRadius(24)
    .responseRegion({ x: 0, y: -3, width: '100%', height: '116%' })
    .enabled(!this.busy && (primary || this.kind !== 'failed' || !!this.openRunLabel || this.canRun))
    .onClick((): void => this.press(primary));
  }

  build() {
    if (this.kind === 'open') {
      this.Action(false, false);
    } else if (this.stacked || routineLargeText(this.textSizeIndex)) {
      Column({ space: 10 }) {
        this.Action(false, false);
        this.Action(true, false);
      }.width('100%');
    } else {
      Row({ space: 10 }) {
        this.Action(false, true);
        this.Action(true, true);
      }.width('100%');
    }
  }
}

export function routineCadence(r: Routine, language: AppLanguage): string {
  const schedule = r.trigger.schedule;
  if (schedule.kind === 'once') return routineCardWords(language).once;
  const label = formatRoutineSchedule(schedule, language);
  if (schedule.kind !== 'weekly') return label;
  const days = label.replace(/ (at )?\d{1,2}:\d{2}$/, '');
  return language === 'zh-CN' && days.startsWith('周') && days !== '周末' ? '每' + days : days;
}
