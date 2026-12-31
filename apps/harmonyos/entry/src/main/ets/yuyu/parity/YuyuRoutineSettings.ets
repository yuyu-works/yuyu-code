import { ROUTINE_TIME_LIMITS, routineRunAgent } from '@yuyu/kit';
import type { Routine, RoutineRunAgent } from '@yuyu/kit';
import { optionValue } from '../../components/RoutineForm';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import {
  hasRoutineFullAccess, hasStandaloneRoutineFullAccess, standaloneRoutinePermissionMode, supportsRoutineFullAccess,
} from '../../state/RoutineProtocol';
import type { ThemePalette } from '../../theme/Palette';
import { formatTimeLimitMinutes, routineCopy } from '../../theme/RoutineStrings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { routinePermissionModeLabel, yuyuRoutineText } from '../YuyuRoutineText';
import { routineAgentLabel, routineLargeText, RoutineCardAvatar, RoutineCardSwitch } from './YuyuRoutineCardParts';
import { levelTitle } from './YuyuRoutineLevelSheet';
import { scheduleLine } from './YuyuRoutineTimeSheet';

interface SettingsWords {
  where: string;
  permissions: string;
  network: string;
  limit: string;
  fixed: string;
  limits: string;
}

const zhSettings: SettingsWords = {
  where: '由谁运行', permissions: '允许做的事', network: '联网', limit: '时限',
  fixed: '定时任务属于它所在的电脑，所以电脑不能更改。',
  limits: '除此之外的事，运行时都会先问你。到时限就停止，等你批准的时间也算在内。',
};
const enSettings: SettingsWords = {
  where: 'Runs with', permissions: 'Allowed actions', network: 'Web access', limit: 'Time limit',
  fixed: 'This routine belongs to its computer and can’t be moved.',
  limits: 'Anything else needs your approval. The run stops at the time limit, including time spent waiting for approval.',
};

export function projectTitle(rt: Routine, store: AppStore): string {
  if (!rt.projectPath) return '';
  return store.hostProjectsByHost[rt.hostId]?.find(project => project.path === rt.projectPath)?.name ||
    rt.projectPath.split(/[\\/]/).filter(part => part.length > 0).pop() || rt.projectPath;
}

export function resolvedRoutineRunAgent(store: AppStore, rt: Routine): RoutineRunAgent | undefined {
  if (!rt.botId) return undefined;
  const bot = store.botById(rt.hostId, rt.botId);
  if (!bot) return undefined;
  const targetAgent = rt.inheritBotAgent === true ? bot.agentId : rt.agentId;
  const start = store.agentOptionsByHost[rt.hostId]?.find(opt => opt.agentId === targetAgent);
  return routineRunAgent(bot.agentId, bot.model, bot.effort, rt.agentId, rt.options, rt.inheritBotAgent, start);
}

// Keep the native Toggle as the only accessibility action. The backing target covers its margins.
@Component
export struct DetailSwitch {
  @Prop palette: ThemePalette;
  @Prop label: string = '';
  @Prop value: boolean = false;
  @Prop usable: boolean = false;
  @Prop version: number = 0;
  onToggle: (value: boolean) => void = () => {};

  build() {
    Stack() {
      Row().height(48).width(52).accessibilityLevel('no').enabled(this.usable)
        .onClick((): void => { if (this.usable) this.onToggle(!this.value); });
      ForEach([this.version], (revision: number) => {
        RoutineCardSwitch({ palette: this.palette, on: this.value, usable: this.usable, label: this.label,
          onToggle: (value: boolean): void => { if (this.usable) this.onToggle(value); } });
      }, (revision: number): string => String(revision));
    }.width(52).height(48);
  }
}

@Component
export struct YuyuRoutineSettings {
  @ObjectLink store: AppStore;
  @Prop rt: Routine;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop hour24: boolean = true;
  @Prop hostName: string = '';
  @Prop online: boolean = false;
  @Prop busy: boolean = false;
  @Prop switchVersion: number = 0;
  @Prop webValue: boolean = false;
  @Prop prompt: string = '';
  @Prop promptPending: boolean = false;
  onEdit: (key: string) => void = () => {};
  onWeb: (web: boolean) => void = () => {};
  onLimit: (minutes: number) => void = () => {};

  private words(): SettingsWords {
    return this.lang === 'zh-CN' ? zhSettings : enSettings;
  }

  private font(n: number): number {
    return scaledFont(n, this.store.textSizeIndex);
  }

  private bot(): string {
    return this.rt.botId ? this.store.botById(this.rt.hostId, this.rt.botId)?.name || 'Bot' : '';
  }

  private botScope(): boolean {
    return !!this.rt.botId && !supportsRoutineFullAccess(this.rt, this.store.hostWelcomeFeatures(this.rt.hostId));
  }

  private ownRunner(): boolean {
    const run = resolvedRoutineRunAgent(this.store, this.rt);
    return run !== undefined && !run.followsBot;
  }

  private model(): string {
    const r = this.rt;
    const run = resolvedRoutineRunAgent(this.store, r);
    const own = run !== undefined && !run.followsBot;
    const agentId = own ? run.agentId : r.agentId;
    const opts = own ? run.options : r.options;
    const start = this.store.agentOptionsByHost[r.hostId]?.find(opt => opt.agentId === agentId);
    const key = start?.config.find(option => option.category === 'model')?.id ?? 'model';
    const bot = !own && r.botId ? this.store.botById(r.hostId, r.botId) : undefined;
    const value = bot?.model || optionValue(opts, key);
    const title = value ? this.store.formatModelChoiceLabel(r.hostId, agentId, value) || value :
      routineCopy(this.lang).fieldDefault;
    const effort = this.store.selectableEffortOption(r.hostId, agentId, value || undefined);
    const picked = bot?.effort || (effort ? optionValue(opts, effort.id) : '');
    if (!picked) return title;
    return title + ' · ' + (this.store.formatEffortChoiceLabel(r.hostId, agentId, value, picked) || picked);
  }

  private title(key: string): string {
    const c = routineCopy(this.lang);
    if (key === 'time') return c.schedTime;
    if (key === 'bot') return 'Bot';
    if (key === 'agent') return this.rt.botId && !this.ownRunner() ? 'Bot' : c.fieldAgent;
    if (key === 'model') return c.fieldModel;
    if (key === 'project') return c.fieldProject;
    if (key === 'computer') return c.fieldComputer;
    return c.sectionPermissions;
  }

  private value(key: string): string {
    const r = this.rt;
    if (key === 'time') return scheduleLine(r.trigger.schedule, this.lang, this.hour24, r.hostTimeZone);
    if (key === 'bot') return this.bot();
    if (key === 'agent') return this.ownRunner() ? routineAgentLabel(this.store, r, this.lang) :
      (this.bot() || routineAgentLabel(this.store, r, this.lang));
    if (key === 'model') return this.model();
    if (key === 'project') return projectTitle(r, this.store) || routineCopy(this.lang).fieldNoProject;
    if (key === 'computer') return this.hostName;
    if (this.botScope()) return this.lang === 'zh-CN' ? this.bot() + ' 能做的事' : this.bot() + ' permissions';
    const preset = standaloneRoutinePermissionMode(r);
    const presetLabel = routinePermissionModeLabel(preset, this.lang);
    if (presetLabel !== undefined) return presetLabel;
    return levelTitle(r.unknownScope ? '' : hasRoutineFullAccess(r) ? 'full' : r.scope.level, this.lang);
  }

  private edit(key: string): void {
    if (!this.online || this.busy || key === 'computer') return;
    const bot = key === 'bot' || (key === 'level' && this.botScope()) ||
      (!!this.rt.botId && !this.ownRunner() && (key === 'model' || key === 'agent'));
    this.onEdit(bot ? 'bot' : key);
  }

  @Builder
  private Heading(where: boolean) {
    Text(where ? this.words().where : this.words().permissions).fontColor(this.palette.ink2)
      .fontSize(this.font(15)).fontWeight(600).margin({ left: 8, top: 20, bottom: 8 });
  }

  @Builder
  private Item(key: string, icon: string) {
    Row({ space: 10 }) {
      if (key === 'bot' || key === 'agent') {
        RoutineCardAvatar({ store: this.store, palette: this.palette, hostId: this.rt.hostId, agentId: this.rt.agentId,
          botId: key === 'bot' || !this.ownRunner() ? (this.rt.botId ?? '') : '', faceSize: 20, isDark: this.isDark,
          reduceMotion: this.store.reduceMotion });
      } else {
        YuyuIcon({ icon: icon, iconSize: 20, tint: this.palette.ink2 });
      }
      if (routineLargeText(this.store.textSizeIndex)) {
        Column({ space: 4 }) {
          Text(this.title(key)).fontSize(this.font(16)).fontColor(this.palette.ink);
          Text(this.value(key)).fontSize(this.font(16)).fontColor(this.palette.ink2);
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      } else {
        Text(this.title(key)).fontSize(this.font(16)).fontColor(this.palette.ink);
        Text(this.value(key)).layoutWeight(1).textAlign(TextAlign.End).fontSize(this.font(16)).fontColor(this.palette.ink3);
      }
      if (key !== 'computer') {
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
      }
    }.padding({ left: 16, right: 16, top: 8, bottom: 8 }).width('100%').constraintSize({ minHeight: 52 })
    .accessibilityGroup(true).enabled(this.online && !this.busy && key !== 'computer')
    .onClick((): void => this.edit(key));
  }

  @Builder
  private Limits() {
    Menu() {
      ForEach(ROUTINE_TIME_LIMITS, (minutes: number) => {
        MenuItem({ content: formatTimeLimitMinutes(minutes, this.lang) })
          .selected(minutes === this.rt.timeLimitMinutes).selectIcon(true)
          .onClick((): void => { if (this.online && !this.busy) this.onLimit(minutes); });
      });
    }
  }

  @Builder
  private Line() {
    Divider().color(this.palette.lineSubtle).margin({ left: 46 });
  }

  build() {
    Column() {
      Column() {
        this.Item('time', 'clock');
      }.width('100%').backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(22);
      this.Heading(true);
      Column() {
        if (this.ownRunner()) {
          this.Item('bot', 'bot');
          this.Line();
        }
        this.Item('agent', 'bot');
        this.Line();
        this.Item('model', 'sliders');
        this.Line();
        this.Item('project', 'folder');
        this.Line();
        this.Item('computer', 'laptop');
      }.width('100%').backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(22);
      Text(this.words().fixed).fontSize(this.font(13)).fontColor(this.palette.ink3).margin({ left: 8, right: 8, top: 8 });
      this.Heading(false);
      Column() {
        this.Item('level', 'shield');
        this.Line();
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'globe', iconSize: 20, tint: this.palette.ink2 });
          Text(this.words().network).fontSize(this.font(16)).fontColor(this.palette.ink).layoutWeight(1);
          DetailSwitch({ palette: this.palette, label: this.words().network, value: this.webValue,
            usable: this.online && !this.busy && !this.rt.unknownScope, version: this.switchVersion, onToggle: this.onWeb });
        }.padding({ left: 16, right: 14 }).width('100%').constraintSize({ minHeight: 52 });
        this.Line();
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'timer', iconSize: 20, tint: this.palette.ink2 });
          Text(this.words().limit).fontSize(this.font(16)).fontColor(this.palette.ink);
          Text(formatTimeLimitMinutes(this.rt.timeLimitMinutes, this.lang)).fontSize(this.font(16))
            .fontColor(this.palette.ink3).layoutWeight(1).textAlign(TextAlign.End);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
        }.width('100%').padding({ left: 16, right: 16 }).constraintSize({ minHeight: 52 })
        .enabled(this.online && !this.busy).accessibilityGroup(true)
        .bindMenu(this.Limits(), { placement: Placement.BottomRight, enableArrow: false });
      }.width('100%').backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(22);
      if (hasStandaloneRoutineFullAccess(this.rt)) {
        Text(yuyuRoutineText(this.lang).fullAccessWarning).fontSize(this.font(13))
          .fontColor(this.palette.dangerStrong).margin({ left: 8, right: 8, top: 8 });
        Text(routineCopy(this.lang).sectionLimits).fontSize(this.font(13))
          .fontColor(this.palette.ink3).margin({ left: 8, right: 8, top: 4 });
      } else {
        Text(this.words().limits).fontSize(this.font(13)).fontColor(this.palette.ink3).margin({ left: 8, right: 8, top: 8 });
      }
      Text(routineCopy(this.lang).sectionPrompt).fontSize(this.font(15)).fontWeight(600).fontColor(this.palette.ink2)
        .margin({ top: 20, bottom: 8, left: 8 });
      Row({ space: 10 }) {
        Column({ space: 4 }) {
          Text(this.prompt.slice(0, 512)).fontSize(this.font(15.5)).lineHeight(this.font(23))
            .fontColor(this.palette.ink).maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.promptPending) {
            Text(this.lang === 'zh-CN' ? '未保存' : 'Unsaved').fontSize(this.font(13)).fontColor(this.palette.danger);
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
      }.width('100%').constraintSize({ minHeight: 52 }).padding(16).backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(22)
      .enabled(this.online && !this.busy).onClick((): void => this.edit('prompt'));
      Text(routineCopy(this.lang).promptFootnote).fontSize(this.font(13)).fontColor(this.palette.ink3).margin({ left: 8, top: 8 });
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ top: 16 });
  }
}
