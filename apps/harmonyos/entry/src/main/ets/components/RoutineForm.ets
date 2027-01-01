// Shared form sections for NewRoutinePage and RoutinePage, ported 1:1 from
// Kettu for iOS RoutineForm.swift:
// - RoutineWhereRows (Computer, Project with custom ProjectIconMark, Agent, Model, Effort
//   respecting AgentStartOptions.noLevels)
// - RoutineScopeRows (Read / Edit / Run commands + Web access toggle)
// - RoutineTimeLimitRow (time limit presets)

import {
  isDefaultChoice,
  isBooleanOption,
  routineRunAgent,
  providerEffortOptionId,
  modelLine,
  modelNameOnly,
  originText,
  showingConfigOptions,
} from '@yuyu/kit';
import type {
  ConfigChoice,
  HostSummary,
  ModelWords,
  NamedModelChoice,
  PermissionScope,
  PermissionScopeLevel,
  Project,
  RoutineOption,
  SessionConfig,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { AgentStartOptions } from '../state/BotProtocol';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { stringsFor } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import {
  formatTimeLimitMinutes,
  routineCopy,
  routineScopeDetail,
  routineScopeTitle,
} from '../theme/RoutineStrings';
import { routinePermissionModeLabel, yuyuRoutineText } from '../yuyu/YuyuRoutineText';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconMark } from './ProjectIconMark';
import { ModelNameLine } from './ComposerParts';
import { TurnDots } from './TurnDots';

export interface RoutineWhereSelection {
  hostId: string;
  projectPath: string | null;
  agentId: string;
  options: RoutineOption[];
  runnerPicked?: boolean;
}

const TIME_LIMIT_PRESETS: number[] = [15, 30, 60, 120, 240];
const SCOPE_LEVELS: PermissionScopeLevel[] = ['read', 'edit', 'commands'];

export function optionValue(options: RoutineOption[], id: string): string {
  for (let i = 0; i < options.length; i++) {
    if (options[i].id === id) return String(options[i].value);
  }
  return '';
}

export function withRoutineOption(options: RoutineOption[], id: string, value: string | null): RoutineOption[] {
  const next: RoutineOption[] = [];
  for (let i = 0; i < options.length; i++) {
    if (options[i].id !== id) next.push(options[i]);
  }
  if (value !== null && value.length > 0) {
    next.push({ id, value });
  }
  return next;
}

function findStartOptions(store: AppStore, hostId: string, agentId: string): AgentStartOptions | undefined {
  const list = store.agentOptionsByHost[hostId] ?? [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].agentId === agentId) return list[i];
  }
  return undefined;
}

function collectThoughtLevelIds(
  entry: AgentStartOptions | undefined,
  agentId: string,
  extraId?: string,
): Set<string> {
  const ids = new Set<string>();
  if (entry !== undefined) {
    for (let i = 0; i < entry.config.length; i++) {
      if (entry.config[i].category === 'thought_level') ids.add(entry.config[i].id);
    }
    if (entry.levels !== undefined) {
      const keys = Object.keys(entry.levels);
      for (let i = 0; i < keys.length; i++) {
        const opt = entry.levels[keys[i]];
        if (opt !== undefined && opt.category === 'thought_level') ids.add(opt.id);
      }
    }
  }
  const providerEffId = providerEffortOptionId(agentId);
  if (providerEffId !== null) ids.add(providerEffId);
  if (extraId !== undefined && extraId.length > 0) ids.add(extraId);
  return ids;
}

function resolveShownConfigs(store: AppStore, hostId: string, agentId: string, options: RoutineOption[]): SessionConfig[] {
  const entry = findStartOptions(store, hostId, agentId);
  if (entry === undefined) return [];
  const picks = new Map<string, string | boolean>();
  for (let i = 0; i < options.length; i++) {
    picks.set(options[i].id, options[i].value);
  }
  const shown = showingConfigOptions(entry.config, picks, entry.levels ?? {}, entry.noLevels ?? []);
  const modelCfg = shown.find((c: SessionConfig): boolean => c.category === 'model');
  const pickedModel = modelCfg !== undefined ? optionValue(options, modelCfg.id) : '';
  const activeModel =
    pickedModel.length > 0
      ? pickedModel
      : (modelCfg !== undefined && typeof modelCfg.value === 'string' ? modelCfg.value : undefined);
  const effortOpt = store.selectableEffortOption(hostId, agentId, activeModel);
  const out: SessionConfig[] = [];
  for (let i = 0; i < shown.length; i++) {
    if (shown[i].category !== 'thought_level') {
      out.push(shown[i]);
    }
  }
  if (effortOpt !== undefined && effortOpt.choices.length > 0) {
    const modelIdx = out.findIndex((c: SessionConfig): boolean => c.category === 'model');
    if (modelIdx >= 0) {
      out.splice(modelIdx + 1, 0, effortOpt);
    } else {
      out.push(effortOpt);
    }
  }
  return out;
}

@Component
export struct RoutineWhereRows {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop allowHostChange: boolean = false;
  @Prop projectPath: string | null = null;
  @Prop agentId: string = '';
  @Prop noAgents: boolean = false;
  @Prop agentsLoadStatus: 'idle' | 'retrying' | 'failed' = 'idle';
  onRetryAgents?: () => void;
  @Prop options: RoutineOption[] = [];
  @Prop botName: string = '';
  @Prop botId: string = '';
  @Prop botGone: boolean = false;
  @Prop @Watch('onDisabledChanged') disabled: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onChange?: (sel: RoutineWhereSelection) => void;

  @State expandedPicker: string = '';

  private onlineHosts(): HostSummary[] {
    return this.store.hosts.filter((h: HostSummary): boolean => h.signal === 'connected');
  }

  private canSwitchHost(): boolean {
    return this.allowHostChange && this.onlineHosts().some((host: HostSummary): boolean => host.id !== this.hostId);
  }

  private changeComputer(host: HostSummary): void {
    this.expandedPicker = '';
    if (host.id === this.hostId || !this.onlineHosts().some((h: HostSummary): boolean => h.id === host.id)) return;
    const agents = this.store.hostAgentsByHost[host.id] ?? [];
    const bot = this.botName && this.botId ? this.store.botById(this.hostId, this.botId) : undefined;
    const preferred = bot?.agentId ?? this.agentId;
    const agent = agents.some((a: LiveAgent): boolean => a.id === preferred) ? preferred :
      (agents[0]?.id ?? preferred);
    const projects = this.store.hostProjectsByHost[host.id] ?? [];
    const project = projects.some((p: Project): boolean => p.path === this.projectPath) ? this.projectPath : null;
    const options = agent === preferred && !this.botName ? this.compatibleOptions(host.id, agent) : [];
    this.emit(host.id, project, agent, options);
  }

  private compatibleOptions(host: string, agent: string): RoutineOption[] {
    if (!this.options.length) return [];
    const entry = findStartOptions(this.store, host, agent);
    if (!entry) return [];
    const model = entry.config.find((cfg: SessionConfig): boolean => cfg.category === 'model');
    const choices = this.store.selectableModelChoices(host, agent);
    const supported = this.options.filter((opt: RoutineOption): boolean =>
      opt.id !== model?.id || choices.some((ch: ConfigChoice): boolean => ch.value === opt.value));
    const shown = resolveShownConfigs(this.store, host, agent, supported);
    return supported.filter((opt: RoutineOption): boolean => {
      const cfg = shown.find((item: SessionConfig): boolean => item.id === opt.id);
      if (!cfg) return false;
      if (cfg.category === 'model') return true;
      if (isBooleanOption(cfg)) return typeof opt.value === 'boolean' || opt.value === 'default';
      return cfg.choices.some((ch: ConfigChoice): boolean => ch.value === opt.value);
    });
  }

  private currentHostName(): string {
    const found = this.store.hosts.find((h: HostSummary): boolean => h.id === this.hostId);
    return found !== undefined ? found.name : this.hostId;
  }

  private projects(): Project[] {
    return this.store.hostProjectsByHost[this.hostId] ?? [];
  }

  private selectedProject(): Project | undefined {
    if (this.projectPath === null || this.projectPath.length === 0) return undefined;
    return this.projects().find((p: Project): boolean => p.path === this.projectPath);
  }

  private agents(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.hostId] ?? [];
  }

  // Resolve only for display. Writing these values would pin the Bot's current settings.
  private preview(options: RoutineOption[] = this.options): RoutineOption[] {
    const bot = this.botId ? this.store.botById(this.hostId, this.botId) : undefined;
    if (!bot) return options;
    return routineRunAgent(bot.agentId, bot.model, bot.effort, this.agentId, options, false,
      findStartOptions(this.store, this.hostId, this.agentId)).options;
  }

  private modelChoicesFor(cfg: SessionConfig): ConfigChoice[] {
    return this.store.selectableModelChoices(
      this.hostId,
      this.agentId,
      optionValue(this.preview(), cfg.id),
    );
  }

  /** What is listed below the row that stands for the agent's own Default. */
  private choicesBelowDefault(cfg: SessionConfig): ConfigChoice[] {
    return cfg.category === 'model'
      ? this.modelChoicesFor(cfg)
      : cfg.choices.filter((ch: ConfigChoice): boolean => !isDefaultChoice(ch));
  }

  /** The value picked for the option, empty for the agent's own Default however it was kept. */
  private pickedValue(cfg: SessionConfig): string {
    const value = optionValue(this.options, cfg.id);
    return cfg.category !== 'model' && value.toLowerCase() === 'default' ? '' : value;
  }

  private modelConfig(): SessionConfig | undefined {
    const list = resolveShownConfigs(this.store, this.hostId, this.agentId, this.preview());
    const cfg = list.find((c: SessionConfig): boolean => c.category === 'model');
    if (cfg === undefined) return undefined;
    return this.modelChoicesFor(cfg).length > 0 ? cfg : undefined;
  }

  private effortConfig(): SessionConfig | undefined {
    const list = resolveShownConfigs(this.store, this.hostId, this.agentId, this.preview());
    return list.find((cfg: SessionConfig): boolean => cfg.category === 'thought_level' && cfg.choices.length > 0);
  }

  private pickedModelWords(): ModelWords {
    const picked = optionValue(this.preview(), this.modelConfig()?.id ?? '');
    if (picked.length === 0) return modelNameOnly(routineCopy(this.lang).fieldDefault);
    return this.store.modelWordsFor(this.hostId, this.agentId, picked);
  }

  /** The rows of a list of choices; only a model has an origin. */
  private choiceWords(cfg: SessionConfig): NamedModelChoice[] {
    return this.choicesBelowDefault(cfg).map((ch: ConfigChoice): NamedModelChoice => {
      const words = cfg.category === 'model'
        ? this.store.modelWordsFor(this.hostId, this.agentId, ch.value)
        : modelNameOnly(ch.name);
      const row: NamedModelChoice = { value: ch.value, words };
      return row;
    });
  }

  private choiceLabel(cfg: SessionConfig, rawVal: string): string {
    if (rawVal.length === 0) return routineCopy(this.lang).fieldDefault;
    if (cfg.category === 'model') {
      return this.store.formatModelChoiceLabel(this.hostId, this.agentId, rawVal) ?? rawVal;
    }
    if (cfg.category === 'thought_level') {
      const modelCfg = this.modelConfig();
      const modelVal = modelCfg !== undefined ? optionValue(this.preview(), modelCfg.id) : '';
      return this.store.formatEffortChoiceLabel(this.hostId, this.agentId, modelVal, rawVal) ?? rawVal;
    }
    const found = cfg.choices.find((ch: ConfigChoice): boolean => ch.value === rawVal);
    return found !== undefined ? found.name : rawVal;
  }

  onDisabledChanged(): void {
    if (this.disabled && this.expandedPicker.length > 0) {
      this.expandedPicker = '';
    }
  }

  private emit(
    nextHost: string, nextProj: string | null, nextAgent: string, nextOpts: RoutineOption[], runnerPicked?: boolean,
  ): void {
    if (this.disabled) return;
    if (this.onChange !== undefined) {
      const selection: RoutineWhereSelection = {
        hostId: nextHost,
        projectPath: nextProj,
        agentId: nextAgent,
        options: nextOpts,
      };
      if (runnerPicked) selection.runnerPicked = true;
      this.onChange(selection);
    }
  }

  private togglePicker(name: string): void {
    if (this.disabled) return;
    this.expandedPicker = this.expandedPicker === name ? '' : name;
  }

  build() {
    Column({ space: 0 }) {
      if (this.canSwitchHost()) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.ink3 });
          Text(routineCopy(this.lang).fieldComputer)
            .fontSize(14)
            .fontColor(this.palette.ink);
          Column().layoutWeight(1);
          Text(this.currentHostName())
            .fontSize(14)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          YuyuIcon({
            icon: this.expandedPicker === 'host' ? 'chevron-up' : 'chevron-down',
            iconSize: 14,
            tint: this.palette.faint,
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .onClick((): void => this.togglePicker('host'));

        if (this.expandedPicker === 'host') {
          Column({ space: 2 }) {
            ForEach(
              this.onlineHosts(),
              (host: HostSummary) => {
                Row({ space: 10 }) {
                  Text(host.name)
                    .fontSize(13.5)
                    .fontWeight(host.id === this.hostId ? 600 : 400)
                    .fontColor(host.id === this.hostId ? this.palette.control : this.palette.ink)
                    .layoutWeight(1);
                  if (host.id === this.hostId) {
                    YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                  }
                }
                .width('100%')
                .padding({ left: 40, right: 14, top: 9, bottom: 9 })
                .onClick((): void => this.changeComputer(host));
              },
              (host: HostSummary): string => host.id,
            );
          }
          .width('100%')
          .backgroundColor(this.palette.subtle);
        }

        Divider().color(this.palette.lineSubtle).margin({ left: 40 });
      }

      // Project row (with custom ProjectIconMark)
      Row({ space: 10 }) {
        ProjectIconMark({
          icon: this.selectedProject()?.icon,
          markSize: 16,
          fallbackKind: this.projectPath === null ? 'dashed' : 'folder',
          repo: this.selectedProject()?.isRepository === true,
          palette: this.palette,
        });
        Text(routineCopy(this.lang).fieldProject)
          .fontSize(14)
          .fontColor(this.palette.ink);
        Column().layoutWeight(1);
        Text(this.selectedProject()?.name ?? (this.projectPath ?? routineCopy(this.lang).fieldNoProject))
          .fontSize(14)
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        YuyuIcon({
          icon: this.expandedPicker === 'project' ? 'chevron-up' : 'chevron-down',
          iconSize: 14,
          tint: this.palette.faint,
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .onClick((): void => this.togglePicker('project'));

      if (this.expandedPicker === 'project') {
        Column({ space: 2 }) {
          Row({ space: 10 }) {
            ProjectIconMark({
              icon: undefined,
              markSize: 15,
              fallbackKind: 'dashed',
              palette: this.palette,
            });
            Text(routineCopy(this.lang).fieldNoProject)
              .fontSize(13.5)
              .fontWeight(this.projectPath === null ? 600 : 400)
              .fontColor(this.projectPath === null ? this.palette.control : this.palette.ink)
              .layoutWeight(1);
            if (this.projectPath === null) {
              YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
            }
          }
          .width('100%')
          .padding({ left: 40, right: 14, top: 9, bottom: 9 })
          .onClick((): void => {
            this.expandedPicker = '';
            this.emit(this.hostId, null, this.agentId, this.options);
          });

          ForEach(
            this.projects(),
            (proj: Project) => {
              Row({ space: 10 }) {
                ProjectIconMark({
                  icon: proj.icon,
                  markSize: 15,
                  fallbackKind: 'folder',
                  repo: proj.isRepository === true,
                  palette: this.palette,
                });
                Text(proj.name)
                  .fontSize(13.5)
                  .fontWeight(this.projectPath === proj.path ? 600 : 400)
                  .fontColor(this.projectPath === proj.path ? this.palette.control : this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                if (this.projectPath === proj.path) {
                  YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                }
              }
              .width('100%')
              .padding({ left: 40, right: 14, top: 9, bottom: 9 })
              .onClick((): void => {
                this.expandedPicker = '';
                this.emit(this.hostId, proj.path, this.agentId, this.options);
              });
            },
            (proj: Project): string => proj.path,
          );
        }
        .width('100%')
        .backgroundColor(this.palette.subtle);
      }

      Divider().color(this.palette.lineSubtle).margin({ left: 40 });

      // Agent row
      Row({ space: 10 }) {
        YuyuIcon({ icon: 'sparkles', iconSize: 16, tint: this.palette.ink3 });
        Text(routineCopy(this.lang).fieldAgent)
          .fontSize(14)
          .fontColor(this.palette.ink);
        Text(this.noAgents ? '' : this.botName || this.store.agentDisplayName(this.hostId, this.agentId))
          .fontSize(14)
          .fontColor(this.palette.ink2)
          .layoutWeight(1)
          .textAlign(TextAlign.End)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        YuyuIcon({
          icon: this.expandedPicker === 'agent' ? 'chevron-up' : 'chevron-down',
          iconSize: 14,
          tint: this.palette.faint,
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .onClick((): void => this.togglePicker('agent'));

      if (this.noAgents || this.botGone) {
        Text(this.noAgents ? stringsFor(this.lang).noAgents : yuyuRoutineText(this.lang).deletedBotCopy)
          .fontSize(13)
          .fontColor(this.palette.ink2)
          .padding({ left: 14, right: 14, bottom: 10 });
      }

      if (this.agentsLoadStatus !== 'idle') {
        Row({ space: 10 }) {
          Text(yuyuRoutineText(this.lang).agentsLoadFailed)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
          if (this.agentsLoadStatus === 'retrying') {
            Row({ space: 6 }) {
              TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12 });
            }
            .constraintSize({ minWidth: 48, minHeight: 48 })
            .justifyContent(FlexAlign.End)
            .alignItems(VerticalAlign.Center)
            .accessibilityGroup(true)
            .accessibilityText(yuyuRoutineText(this.lang).agentsRetrying)
            .enabled(false);
          } else {
            Text(stringsFor(this.lang).retry)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.disabled ? this.palette.disabled : this.palette.control)
              .constraintSize({ minWidth: 48, minHeight: 48 })
              .textAlign(TextAlign.End)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .enabled(!this.disabled && this.onRetryAgents !== undefined)
              .onClick((): void => {
                if (!this.disabled && this.onRetryAgents !== undefined) {
                  this.onRetryAgents();
                }
              });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, bottom: 10 })
        .alignItems(VerticalAlign.Center);
      }

      if (this.expandedPicker === 'agent') {
        Column({ space: 2 }) {
          ForEach(
            this.agents(),
            (ag: LiveAgent) => {
              Row({ space: 10 }) {
                Text(ag.name)
                  .fontSize(13.5)
                  .fontWeight(this.botName.length === 0 && ag.id === this.agentId ? 600 : 400)
                  .fontColor(this.botName.length === 0 && ag.id === this.agentId ? this.palette.control : this.palette.ink)
                  .layoutWeight(1);
                if (this.botName.length === 0 && ag.id === this.agentId) {
                  YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                }
              }
              .width('100%')
              .padding({ left: 40, right: 14, top: 9, bottom: 9 })
              .onClick((): void => {
                this.expandedPicker = '';
                this.emit(this.hostId, this.projectPath, ag.id, [], true);
              });
            },
            (ag: LiveAgent): string => ag.id,
          );
        }
        .width('100%')
        .backgroundColor(this.palette.subtle);
      }

      // Model row (when agent exposes model choices)
      if (!this.noAgents && this.botName.length === 0 && this.modelConfig() !== undefined) {
        Divider().color(this.palette.lineSubtle).margin({ left: 40 });
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'sliders', iconSize: 16, tint: this.palette.ink3 });
          Text(routineCopy(this.lang).fieldModel)
            .fontSize(14)
            .fontColor(this.palette.ink);
          Column().layoutWeight(1);
          ModelNameLine({
            words: this.pickedModelWords(),
            textSize: 14,
            nameColor: this.palette.ink2,
            originColor: this.palette.ink3,
          }).constraintSize({ maxWidth: '66%' });
          YuyuIcon({
            icon: this.expandedPicker === 'model' ? 'chevron-up' : 'chevron-down',
            iconSize: 14,
            tint: this.palette.faint,
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .onClick((): void => this.togglePicker('model'));

        if (this.expandedPicker === 'model') {
          this.ConfigChoiceList(this.modelConfig()!, true);
        }
      }

      // Effort row (automatically hidden when active model is in noLevels!)
      if (!this.noAgents && this.botName.length === 0 && this.effortConfig() !== undefined) {
        Divider().color(this.palette.lineSubtle).margin({ left: 40 });
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'brain', iconSize: 16, tint: this.palette.ink3 });
          Text(routineCopy(this.lang).fieldEffort)
            .fontSize(14)
            .fontColor(this.palette.ink);
          Column().layoutWeight(1);
          Text(this.choiceLabel(this.effortConfig()!, optionValue(this.preview(), this.effortConfig()!.id)))
            .fontSize(14)
            .fontColor(this.palette.ink2)
            .maxLines(1);
          YuyuIcon({
            icon: this.expandedPicker === 'effort' ? 'chevron-up' : 'chevron-down',
            iconSize: 14,
            tint: this.palette.faint,
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .onClick((): void => this.togglePicker('effort'));

        if (this.expandedPicker === 'effort') {
          this.ConfigChoiceList(this.effortConfig()!, false);
        }
      }
    }
    .width('100%')
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .clip(true);
  }

  @Builder
  private ConfigChoiceList(cfg: SessionConfig, clearsIncompatibleEffort: boolean) {
    Column({ space: 2 }) {
      Row({ space: 10 }) {
        Text(routineCopy(this.lang).fieldDefault)
          .fontSize(13.5)
          .fontWeight(this.pickedValue(cfg).length === 0 ? 600 : 400)
          .fontColor(this.pickedValue(cfg).length === 0 ? this.palette.control : this.palette.ink)
          .layoutWeight(1);
        if (this.pickedValue(cfg).length === 0) {
          YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
        }
      }
      .width('100%')
      .padding({ left: 40, right: 14, top: 9, bottom: 9 })
      .onClick((): void => {
        let nextOpts = withRoutineOption(this.options, cfg.id, null);
        if (clearsIncompatibleEffort) {
          const startEntry = findStartOptions(this.store, this.hostId, this.agentId);
          const origModelCfg = startEntry?.config.find(
            (c: SessionConfig): boolean => c.category === 'model',
          );
          const defaultModel = optionValue(this.preview(nextOpts), cfg.id) ||
            (typeof origModelCfg?.value === 'string' ? origModelCfg.value : undefined);
          const nextEffort = this.store.selectableEffortOption(this.hostId, this.agentId, defaultModel);
          const thoughtIds = collectThoughtLevelIds(startEntry, this.agentId, this.effortConfig()?.id);
          nextOpts = nextOpts.filter((opt: RoutineOption): boolean => {
            if (!thoughtIds.has(opt.id)) return true;
            return (
              nextEffort !== undefined &&
              opt.id === nextEffort.id &&
              nextEffort.choices.some((item: ConfigChoice): boolean => item.value === String(opt.value))
            );
          });
        } else if (cfg.category === 'thought_level') {
          const startEntry = findStartOptions(this.store, this.hostId, this.agentId);
          const thoughtIds = collectThoughtLevelIds(startEntry, this.agentId, cfg.id);
          nextOpts = nextOpts.filter((opt: RoutineOption): boolean => !thoughtIds.has(opt.id));
        }
        this.expandedPicker = '';
        this.emit(this.hostId, this.projectPath, this.agentId, nextOpts, true);
      });

      ForEach(
        this.choiceWords(cfg),
        (ch: NamedModelChoice) => {
          Row({ space: 10 }) {
            Text(ch.words.name)
              .fontSize(13.5)
              .fontWeight(this.pickedValue(cfg) === ch.value ? 600 : 400)
              .fontColor(this.pickedValue(cfg) === ch.value ? this.palette.control : this.palette.ink)
              .layoutWeight(1);
            if (originText(ch.words).length > 0) {
              Text(originText(ch.words))
                .fontSize(12)
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '45%' });
            }
            if (this.pickedValue(cfg) === ch.value) {
              YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
            }
          }
          .width('100%')
          .padding({ left: 40, right: 14, top: 9, bottom: 9 })
          .accessibilityGroup(true)
          .accessibilityText(modelLine(ch.words))
          .accessibilitySelected(this.pickedValue(cfg) === ch.value)
          .onClick((): void => {
            let nextOpts = withRoutineOption(this.options, cfg.id, ch.value);
            if (clearsIncompatibleEffort) {
              const startEntry = findStartOptions(this.store, this.hostId, this.agentId);
              const nextEffort = this.store.selectableEffortOption(this.hostId, this.agentId, ch.value);
              const thoughtIds = collectThoughtLevelIds(startEntry, this.agentId, this.effortConfig()?.id);
              nextOpts = nextOpts.filter((opt: RoutineOption): boolean => {
                if (!thoughtIds.has(opt.id)) return true;
                return (
                  nextEffort !== undefined &&
                  opt.id === nextEffort.id &&
                  nextEffort.choices.some((item: ConfigChoice): boolean => item.value === String(opt.value))
                );
              });
            } else if (cfg.category === 'thought_level') {
              const startEntry = findStartOptions(this.store, this.hostId, this.agentId);
              const thoughtIds = collectThoughtLevelIds(startEntry, this.agentId, cfg.id);
              nextOpts = nextOpts.filter((opt: RoutineOption): boolean => !thoughtIds.has(opt.id));
              nextOpts.push({ id: cfg.id, value: ch.value });
            }
            this.expandedPicker = '';
            this.emit(this.hostId, this.projectPath, this.agentId, nextOpts, true);
          });
        },
        (ch: NamedModelChoice): string => `${ch.value}:${modelLine(ch.words)}`,
      );
    }
    .width('100%')
    .backgroundColor(this.palette.subtle);
  }
}

@Component
export struct RoutineScopeRows {
  @Prop scope: PermissionScope;
  @Prop showFullAccess: boolean = false;
  @Prop fullAccess: boolean = false;
  @Prop permissionMode: string = '';
  onRequestFullAccess?: () => void;
  @Prop disabled: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onChange?: (next: PermissionScope, revoke?: boolean, clearPreset?: boolean) => void;

  private preset(): string {
    return this.permissionMode.trim();
  }

  private pickLevel(level: PermissionScopeLevel): void {
    if (this.disabled) return;
    if (this.onChange !== undefined) {
      this.onChange({ level, web: this.scope.web }, this.showFullAccess, this.preset().length > 0);
    }
  }

  private setWeb(web: boolean): void {
    if (this.disabled || web === this.scope.web) return;
    if (this.onChange !== undefined) {
      this.onChange({ level: this.scope.level, web });
    }
  }

  build() {
    Column({ space: 0 }) {
      ForEach(
        SCOPE_LEVELS,
        (lvl: PermissionScopeLevel, idx: number) => {
          Column() {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).margin({ left: 14 });
            }
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(routineScopeTitle(lvl, this.lang))
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(routineScopeDetail(lvl, this.lang))
                  .fontSize(12)
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (this.scope.level === lvl && !this.fullAccess && this.preset().length === 0) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .alignItems(VerticalAlign.Center)
            .onClick((): void => this.pickLevel(lvl));
          }
          .width('100%');
        },
        (lvl: PermissionScopeLevel): string => lvl,
      );

      if (this.showFullAccess && this.scope.level === 'commands') {
        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(yuyuRoutineText(this.lang).fullAccess)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(yuyuRoutineText(this.lang).fullAccessDetail)
              .fontSize(12)
              .fontColor(this.palette.ink3);
            if (this.fullAccess) {
              Text(yuyuRoutineText(this.lang).fullAccessWarning)
                .fontSize(12)
                .fontColor(this.palette.dangerStrong);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          if (this.fullAccess) {
            YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          if (!this.disabled && !this.fullAccess && this.onRequestFullAccess !== undefined) {
            this.onRequestFullAccess();
          }
        });
      }

      if (this.preset().length > 0) {
        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(routinePermissionModeLabel(this.preset(), this.lang) ?? this.preset())
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.preset() === 'full-access') {
              Text(yuyuRoutineText(this.lang).fullAccessWarning)
                .fontSize(12)
                .fontColor(this.palette.dangerStrong);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .alignItems(VerticalAlign.Center);
      }

      Divider().color(this.palette.lineSubtle).margin({ left: 14 });

      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(routineCopy(this.lang).fieldWebAccess)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(routineCopy(this.lang).fieldWebAccessHint)
            .fontSize(12)
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Toggle({ type: ToggleType.Switch, isOn: this.scope.web })
          .selectedColor(this.palette.switchOn)
          .enabled(!this.disabled)
          .onChange((isOn: boolean): void => this.setWeb(isOn));
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 11, bottom: 11 })
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .clip(true);
  }
}

@Component
export struct RoutineTimeLimitRow {
  @Prop minutes: number = 60;
  @Prop disabled: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onChange?: (minutes: number) => void;

  build() {
    Row({ space: 6 }) {
      ForEach(
        TIME_LIMIT_PRESETS,
        (preset: number) => {
          Text(formatTimeLimitMinutes(preset, this.lang))
            .fontSize(12.5)
            .fontWeight(this.minutes === preset ? 600 : 500)
            .fontColor(this.minutes === preset ? this.palette.onFill : this.palette.ink2)
            .textAlign(TextAlign.Center)
            .padding({ top: 8, bottom: 8, left: 4, right: 4 })
            .borderRadius(10)
            .backgroundColor(this.minutes === preset ? this.palette.control : this.palette.card)
            .border({ width: 0.75, color: this.minutes === preset ? this.palette.control : this.palette.lineSubtle })
            .layoutWeight(1)
            .onClick((): void => {
              if (!this.disabled && this.onChange !== undefined) {
                this.onChange(preset);
              }
            });
        },
        (preset: number): string => String(preset),
      );
    }
    .width('100%');
  }
}
