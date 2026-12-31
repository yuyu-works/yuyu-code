// Create / Edit Bot sheet — 1:1 port of Kettu for iOS BotEditorSheet.swift.

import { LengthMetrics } from '@kit.ArkUI';
import {
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  botAvatarCharacterLabel,
  botAvatarDrawnOutfit,
  botAvatarDrawnSet,
  botAvatarSwatchColor,
  defaultBotPalette,
  LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS,
  modelNameOnly,
  namedModelChoices,
  PERMISSION_SCOPE_LEVELS,
  resolveBotAvatarPreset,
  sanitizeBotHandleInput,
  slugifyBotHandle,
  standardBotLimits,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotAvatarPalette,
  BotAvatarPreset,
  BotChanges,
  BotDraft,
  BotLimits,
  BotTargetRef,
  BotView,
  HostSummary,
  ModelWords,
  NamedModelChoice,
  PermissionScopeLevel,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatBotActionFailure } from '../state/BotActionFeedback';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botPermissionSegment, botStrings } from '../theme/BotStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotAvatarView, BotFigureCanvas } from './BotAvatarView';
import { botStarterTemplates } from './BotBadges';
import type { BotStarterTemplate } from './BotBadges';
import { BotProjectsSheet } from './BotProjectsSheet';
import { YuyuButton } from './YuyuControls';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { BotOptionPicker } from './BotGrantLevelPicker';
import type { BotOptionChoice } from './BotGrantLevelPicker';
import { YuyuIcon } from './YuyuIcon';
import { ModelMenuItem, ModelNameLine } from './ComposerParts';

@Component
export struct BotEditorSheet {
  @ObjectLink store: AppStore;
  @Prop initialHostId: string;
  @Prop editingBot: BotView | undefined = undefined;
  @Prop initialTemplateId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State selectedHostId: string = '';
  @State selectedTemplateId: string = 'blank';
  @State preset: BotAvatarPreset = 'fox';
  @State avatarPalette: BotAvatarPalette = 'fox';
  // The stored set and outfit, ids only a newer app draws included: this form picks only the
  // character and keeps them, naming them as a new app always does when it saves.
  @State avatarSet: string = 'geo';
  @State avatarOutfit: string = 'none';
  /** The Bot has a picture, pack or letters not offered here, and no character/color was picked instead. */
  @State keepsAvatar: boolean = false;
  @State nameText: string = '';
  @State handleText: string = '';
  @State handleEditedManually: boolean = false;
  @State descriptionText: string = '';
  @State agentId: string = 'claude-code';
  @State model: string = '';
  @State targets: BotTargetRef[] = [];
  @State permissionLevel: PermissionScopeLevel = 'commands';
  @State webAllowed: boolean = true;
  @State limits: BotLimits = standardBotLimits();
  @State roleMarkdown: string = '';
  @State projectsSheetOpen: boolean = false;
  @State saving: boolean = false;
  @State errorMessage: string = '';
  onClose: () => void = () => {};
  onSaved: (hostId: string, savedBot: BotView) => void = () => {};

  aboutToAppear(): void {
    this.selectedHostId = this.initialHostId;
    if (this.editingBot !== undefined) {
      const bot = this.editingBot;
      this.selectedTemplateId = '';
      if (bot.avatar.kind === 'preset') {
        this.preset = resolveBotAvatarPreset(bot.avatar.preset);
        this.avatarPalette = bot.avatar.palette ?? defaultBotPalette(this.preset);
        this.avatarSet = bot.avatar.set ?? 'geo';
        this.avatarOutfit = bot.avatar.outfit ?? 'none';
      } else {
        this.preset = 'fox';
        this.avatarPalette = 'fox';
        this.keepsAvatar = true;
      }
      this.nameText = bot.name;
      this.handleText = bot.handle;
      this.handleEditedManually = true;
      this.descriptionText = bot.description;
      this.agentId = bot.agentId;
      this.model = bot.model ?? '';
      this.targets = bot.targets.slice();
      this.permissionLevel = bot.scope.level;
      this.webAllowed = bot.scope.web;
      this.limits = {
        maxConcurrent: bot.limits.maxConcurrent,
        maxDaily: bot.limits.maxDaily,
        timeLimitMinutes: bot.limits.timeLimitMinutes,
        maxUnattendedRounds: bot.limits.maxUnattendedRounds,
      };
      this.roleMarkdown = bot.roleMarkdown;
    } else if (this.initialTemplateId.length > 0) {
      const tpl = botStarterTemplates(this.lang).find((t: BotStarterTemplate): boolean => t.id === this.initialTemplateId);
      this.agentId = this.defaultAgentId(this.initialHostId);
      if (tpl !== undefined) this.applyTemplate(tpl);
      else this.applyBlank();
    } else {
      this.agentId = this.defaultAgentId(this.initialHostId);
      this.applyBlank();
    }
    this.ensurePresetCompatibleWithHost(this.targetHostId());
    void this.store.refreshAgentOptions(this.targetHostId());
  }

  private isChosen(preset: BotAvatarPreset): boolean {
    return !this.keepsAvatar && this.preset === preset;
  }

  private isEditing(): boolean {
    return this.editingBot !== undefined;
  }

  private targetHostId(): string {
    return this.isEditing() ? this.initialHostId : (this.selectedHostId || this.initialHostId);
  }

  private targetHostName(): string {
    return this.store.hostById(this.targetHostId())?.name ?? this.targetHostId();
  }

  private availableHosts(): HostSummary[] {
    const connected = this.store.hosts.filter((h: HostSummary): boolean => this.store.isHostConnected(h.id));
    return connected.length > 0 ? connected : this.store.hosts;
  }

  private defaultAgentId(hostId: string): string {
    const agents = this.store.hostAgentsByHost[hostId] ?? [];
    return agents.length > 0 ? agents[0].id : 'claude-code';
  }

  private availableAgents(): LiveAgent[] {
    const agents = this.store.hostAgentsByHost[this.targetHostId()] ?? [];
    if (agents.length > 0) return agents;
    return [{ id: this.agentId, name: this.agentId }];
  }

  private modelChoicesFor(agentId: string): NamedModelChoice[] {
    const hostId = this.targetHostId();
    const choices = this.store.selectableModelChoices(hostId, agentId, agentId === this.agentId ? this.model : undefined);
    return namedModelChoices(choices, this.store.agentAccount(hostId, agentId));
  }

  private harnessModelWords(): ModelWords {
    if (this.model.length > 0) return this.store.modelWordsFor(this.targetHostId(), this.agentId, this.model);
    return modelNameOnly(this.store.agentNameForHost(this.targetHostId(), this.agentId));
  }

  private projectsSummaryLabel(): string {
    if (this.targets.length === 0) return botStrings(this.lang).anyProject;
    return this.lang === 'zh-CN' ? `已选 ${this.targets.length} 项` : `${this.targets.length} selected`;
  }

  private canSubmit(): boolean {
    return this.nameText.trim().length > 0 && !this.saving && this.store.isHostConnected(this.targetHostId());
  }

  private applyTemplate(tpl: BotStarterTemplate): void {
    this.selectedTemplateId = tpl.id;
    this.keepsAvatar = false;
    this.preset = resolveBotAvatarPreset(tpl.avatar.preset);
    this.avatarPalette = tpl.avatar.palette ?? defaultBotPalette(this.preset);
    this.nameText = tpl.name;
    this.handleText = tpl.handle;
    this.handleEditedManually = false;
    this.descriptionText = tpl.description;
    this.permissionLevel = tpl.scope.level;
    this.webAllowed = tpl.scope.web;
    this.limits = {
      maxConcurrent: tpl.limits.maxConcurrent,
      maxDaily: tpl.limits.maxDaily,
      timeLimitMinutes: tpl.limits.timeLimitMinutes,
      maxUnattendedRounds: tpl.limits.maxUnattendedRounds,
    };
    this.roleMarkdown = tpl.roleMarkdown;
  }

  private applyBlank(): void {
    this.selectedTemplateId = 'blank';
    this.preset = 'fox';
    this.avatarPalette = 'fox';
    this.nameText = '';
    this.handleText = '';
    this.handleEditedManually = false;
    this.descriptionText = '';
    this.permissionLevel = 'commands';
    this.webAllowed = true;
    this.limits = standardBotLimits();
    this.roleMarkdown = '';
  }

  private async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    const trimmedName = this.nameText.trim();
    if (trimmedName.length === 0) return;
    const cleanHandle = sanitizeBotHandleInput(this.handleText);
    const resolvedHandle = cleanHandle.length > 0 ? cleanHandle : slugifyBotHandle(trimmedName);
    const trimmedDesc = this.descriptionText.trim();
    const avatar: BotAvatar = this.look(this.preset);
    const hostId = this.targetHostId();

    this.saving = true;
    this.errorMessage = '';
    try {
      let saved: BotView;
      if (this.editingBot !== undefined) {
        const changes: BotChanges = {
          name: trimmedName,
          handle: resolvedHandle,
          description: trimmedDesc,
          avatar: this.keepsAvatar ? undefined : avatar,
          agentId: this.agentId,
          model: this.model.length > 0 ? this.model : undefined,
          clearModel: this.model.length === 0 && (this.editingBot.model?.length ?? 0) > 0,
          targets: this.targets,
          scope: { level: this.permissionLevel, web: this.webAllowed },
          limits: this.limits,
        };
        saved = await this.store.updateBot(hostId, this.editingBot.id, changes);
      } else {
        const draft: BotDraft = {
          name: trimmedName,
          handle: resolvedHandle,
          description: trimmedDesc,
          avatar,
          agentId: this.agentId,
          model: this.model.length > 0 ? this.model : undefined,
          targets: this.targets,
          scope: { level: this.permissionLevel, web: this.webAllowed },
          limits: this.limits,
          roleMarkdown: this.roleMarkdown.length > 0 ? this.roleMarkdown : undefined,
        };
        saved = await this.store.createBot(hostId, draft);
      }
      this.onSaved(hostId, saved);
      this.onClose();
    } catch (error) {
      this.errorMessage = formatBotActionFailure('', error, this.lang);
    } finally {
      this.saving = false;
    }
  }

  private look(preset: BotAvatarPreset): BotAvatar {
    return {
      kind: 'preset',
      preset,
      palette: this.avatarPalette,
      set: this.avatarSet,
      outfit: this.avatarOutfit,
    };
  }

  private availablePresets(): BotAvatarPreset[] {
    return this.store.hostSupportsOrigamiAvatars(this.targetHostId())
      ? BOT_AVATAR_PRESETS
      : LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS;
  }

  private presetRows(): BotAvatarPreset[][] {
    const list = this.availablePresets();
    const rows: BotAvatarPreset[][] = [];
    for (let i = 0; i < list.length; i += 4) {
      rows.push(list.slice(i, i + 4));
    }
    return rows;
  }

  private ensurePresetCompatibleWithHost(hostId: string): void {
    if (!this.store.hostSupportsOrigamiAvatars(hostId) &&
        LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS.indexOf(this.preset) < 0) {
      this.preset = 'fox';
    }
  }

  private hostPickerMenuItems(): ChoiceMenuItem[] {
    const activeId = this.targetHostId();
    return this.availableHosts().map((h: HostSummary): ChoiceMenuItem => ({
      key: `host-${h.id}`,
      label: h.name,
      selected: h.id === activeId,
      action: (): void => {
        if (this.saving || !this.store.isHostConnected(h.id)) return;
        this.selectedHostId = h.id;
        this.ensurePresetCompatibleWithHost(h.id);
        this.agentId = this.defaultAgentId(h.id);
        this.model = '';
        this.targets = [];
        void this.store.refreshAgentOptions(h.id);
      },
    }));
  }

  @Builder
  private HostPickerMenu() {
    ChoiceMenu({ items: this.hostPickerMenuItems(), lang: this.lang });
  }

  @Builder
  private AgentModelMenu() {
    Menu() {
      ForEach(this.availableAgents(), (agent: LiveAgent) => {
        MenuItem(ModelMenuItem('', modelNameOnly(`${agent.name} (${botStrings(this.lang).defaultLabel})`),
          this.agentId === agent.id && this.model.length === 0, this.palette))
          .onClick((): void => {
            this.agentId = agent.id;
            this.model = '';
          });
        ForEach(this.modelChoicesFor(agent.id), (choice: NamedModelChoice) => {
          MenuItem(ModelMenuItem(agent.name, choice.words, this.agentId === agent.id && this.model === choice.value, this.palette))
            .onClick((): void => {
              this.agentId = agent.id;
              this.model = choice.value;
            });
        }, (c: NamedModelChoice): string => `${agent.id}::${c.value}`);
      }, (a: LiveAgent): string => a.id);
    }
  }

  @Builder
  private ProjectsSheetBuilder() {
    BotProjectsSheet({
      store: this.store,
      hostId: this.targetHostId(),
      bot: undefined,
      draftSelected: this.targets,
      allowMention: false,
      palette: this.palette,
      lang: this.lang,
      isDark: this.isDark,
      onClose: (): void => { this.projectsSheetOpen = false; },
      onApplyDraft: (updated: BotTargetRef[]): void => { this.targets = updated; },
    });
  }

  private permissionOptions(): BotOptionChoice[] {
    const out: BotOptionChoice[] = [];
    for (let i = 0; i < PERMISSION_SCOPE_LEVELS.length; i++) {
      const lvl = PERMISSION_SCOPE_LEVELS[i];
      out.push({ key: lvl, label: botPermissionSegment(lvl, this.lang) });
    }
    return out;
  }

  build() {
    Column({ space: 0 }) {
      // Header
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.isEditing() ? botStrings(this.lang).editBot : botStrings(this.lang).newBot)
            .fontSize(scaledFont(18, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.isEditing() ? botStrings(this.lang).editBotNote : botStrings(this.lang).newBotNote)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 10 });

      Scroll() {
        Column({ space: 0 }) {
          // Template selector (create mode only) - Flex wrap so all chips are reliably clickable
          if (!this.isEditing()) {
            Text(botStrings(this.lang).template)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 20, right: 20, top: 4, bottom: 6 })
              .width('100%');

            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(botStarterTemplates(this.lang), (tpl: BotStarterTemplate) => {
                Row({ space: 7 }) {
                  BotAvatarView({
                    avatar: tpl.avatar,
                    avatarSize: 22,
                    fallbackName: tpl.name,
                    palette: this.palette,
                    isDark: this.isDark,
                    quiet: true,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Text(tpl.name)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.selectedTemplateId === tpl.id ? this.palette.primaryInk : this.palette.ink);
                }
                .padding({ left: 6, right: 11 })
                .height(34)
                .backgroundColor(this.selectedTemplateId === tpl.id ? this.palette.controlTint : this.palette.card)
                .borderRadius(12)
                .border({
                  width: this.selectedTemplateId === tpl.id ? 1.5 : 0.5,
                  color: this.selectedTemplateId === tpl.id ? this.palette.control : this.palette.line,
                })
                .margin({ right: 8, bottom: 8 })
                .onClick((): void => this.applyTemplate(tpl));
              }, (t: BotStarterTemplate): string => t.id);

              Row({ space: 6 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.selectedTemplateId === 'blank' ? this.palette.onFill : this.palette.ink3 });
                }
                .width(22)
                .height(22)
                .borderRadius(7)
                .backgroundColor(this.selectedTemplateId === 'blank' ? this.palette.control : this.palette.subtle);

                Text(botStrings(this.lang).blank)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.selectedTemplateId === 'blank' ? this.palette.primaryInk : this.palette.ink);
              }
              .padding({ left: 6, right: 11 })
              .height(34)
              .backgroundColor(this.selectedTemplateId === 'blank' ? this.palette.controlTint : this.palette.card)
              .borderRadius(12)
              .border({
                width: this.selectedTemplateId === 'blank' ? 1.5 : 0.5,
                color: this.selectedTemplateId === 'blank' ? this.palette.control : this.palette.line,
              })
              .margin({ right: 8, bottom: 8 })
              .onClick((): void => this.applyBlank());
            }
            .width('100%')
            .padding({ left: 16, right: 16 });
          }

          // Avatar origami grid (4x3 on v0.1.47+ hosts, 4x2 on legacy hosts) + 8 palette swatches
          Text(botStrings(this.lang).avatar)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 10, bottom: 6 })
            .width('100%');

          Column({ space: 10 }) {
            ForEach(this.presetRows(), (rowItems: BotAvatarPreset[], rowIdx: number) => {
              Row({ space: 8 }) {
                ForEach(rowItems, (item: BotAvatarPreset) => {
                  Column({ space: 4 }) {
                    Stack({ alignContent: Alignment.Center }) {
                      BotFigureCanvas({
                        preset: item,
                        figureSet: botAvatarDrawnSet(this.look(item)),
                        outfit: botAvatarDrawnOutfit(this.look(item)),
                        paletteKey: this.avatarPalette,
                        avatarSize: 0,
                        status: '',
                        isDark: this.isDark,
                        ground: this.palette.card,
                        attDotColor: this.palette.attDot,
                        successColor: this.palette.success,
                        mutedInkColor: this.palette.ink3,
                        showMarks: false,
                        quiet: true,
                        reduceMotion: this.store.reduceMotion,
                      });
                    }
                    .width('100%')
                    .aspectRatio(1)
                    .borderRadius(13)
                    .clip(true)
                    .border({
                      width: this.isChosen(item) ? 2.2 : 0.5,
                      color: this.isChosen(item) ? this.palette.control : this.palette.line,
                    });

                    Text(botAvatarCharacterLabel(botAvatarDrawnSet(this.look(item)), item, this.lang === 'zh-CN'))
                      .fontSize(scaledFont(11, this.store.textSizeIndex))
                      .fontWeight(this.isChosen(item) ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.isChosen(item) ? this.palette.ink : this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Center)
                  .onClick((): void => {
                    this.keepsAvatar = false;
                    this.preset = item;
                  });
                }, (item: BotAvatarPreset): string => item);
              }
              .width('100%');
            }, (r: BotAvatarPreset[], rowIdx: number): string => `${rowIdx}:${r.join(',')}`);

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

            Row() {
              ForEach(BOT_AVATAR_PALETTES, (pal: BotAvatarPalette) => {
                Stack({ alignContent: Alignment.Center }) {
                  Column()
                    .width(22)
                    .height(22)
                    .borderRadius(11)
                    .backgroundColor(botAvatarSwatchColor(pal));
                }
                .width(30)
                .height(30)
                .borderRadius(15)
                .border({
                  width: !this.keepsAvatar && this.avatarPalette === pal ? 2 : 0,
                  color: !this.keepsAvatar && this.avatarPalette === pal ? this.palette.control : Color.Transparent,
                })
                .onClick((): void => {
                  this.keepsAvatar = false;
                  this.avatarPalette = pal;
                });
              }, (pal: BotAvatarPalette): string => pal);
            }
            .width('100%')
            .justifyContent(FlexAlign.SpaceBetween);
          }
          .padding(11)
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          // Identity card
          Text(botStrings(this.lang).identity)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 14, bottom: 6 })
            .width('100%');

          Column({ space: 0 }) {
            Column({ space: 3 }) {
              Text(botStrings(this.lang).nameLabel)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              TextInput({ placeholder: botStrings(this.lang).namePlaceholder, text: this.nameText })
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .padding(0)
                .onChange((val: string): void => {
                  this.nameText = val;
                  if (!this.isEditing() && !this.handleEditedManually) {
                    this.handleText = slugifyBotHandle(val);
                  }
                });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 });

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Column({ space: 3 }) {
              Text(botStrings(this.lang).handleLabel)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Row({ space: 2 }) {
                Text('@')
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                TextInput({ placeholder: 'dev', text: this.handleText })
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .backgroundColor(Color.Transparent)
                  .padding(0)
                  .layoutWeight(1)
                  .onChange((val: string): void => {
                    this.handleText = sanitizeBotHandleInput(val);
                    this.handleEditedManually = true;
                  });
              }
              .width('100%');
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 });

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Column({ space: 3 }) {
              Text(botStrings(this.lang).oneLineRole)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              TextInput({ placeholder: botStrings(this.lang).oneLineRolePlaceholder, text: this.descriptionText })
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .placeholderColor(this.palette.faint)
                .backgroundColor(Color.Transparent)
                .padding(0)
                .onChange((val: string): void => {
                  this.descriptionText = val;
                });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 });
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          // Runtime & scope card
          Text(botStrings(this.lang).runtimeAndScope)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 14, bottom: 6 })
            .width('100%');

          Column({ space: 0 }) {
            // Home computer
            Row({ space: 12 }) {
              Text(botStrings(this.lang).homeComputer)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
              if (!this.isEditing() && this.availableHosts().length > 1) {
                Row({ space: 4 }) {
                  Text(this.targetHostName())
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .textAlign(TextAlign.End)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
                }
                .layoutWeight(1)
                .bindMenu(this.HostPickerMenu);
              } else {
                Text(this.targetHostName())
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.End)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
            }
            .width('100%')
            .constraintSize({ minHeight: 46 })
            .padding({ left: 14, right: 14, top: 11, bottom: 11 });

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            // Harness & model
            Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(8) } }) {
              Text(botStrings(this.lang).harnessAndModel)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .flexGrow(1)
                .flexShrink(0);
              ModelNameLine({
                words: this.harnessModelWords(),
                textSize: scaledFont(14, this.store.textSizeIndex),
                nameColor: this.palette.ink,
                originColor: this.palette.ink3,
              }).flexShrink(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint }).flexShrink(0);
            }
            .width('100%')
            .constraintSize({ minHeight: 46 })
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .bindMenu(this.AgentModelMenu);

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            // Managed projects
            Row({ space: 12 }) {
              Text(botStrings(this.lang).managedProjects)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
              Blank();
              Row({ space: 4 }) {
                Text(this.projectsSummaryLabel())
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
              }
            }
            .width('100%')
            .constraintSize({ minHeight: 46 })
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .onClick((): void => { this.projectsSheetOpen = true; });

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            // Permission ceiling 3-segment control
            Column({ space: 7 }) {
              Text(botStrings(this.lang).permissionCeiling)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              BotOptionPicker({
                options: this.permissionOptions(),
                selectedKey: this.permissionLevel,
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                tray: true,
                radius: 8,
                gap: 4,
                baseFontSize: 13,
                vPadding: 5,
                hPadding: 4,
                minButtonHeight: 32,
                onSelect: (key: string): void => { this.permissionLevel = key as PermissionScopeLevel; },
              });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 11, bottom: 12 });
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          if (this.errorMessage.length > 0) {
            Text(this.errorMessage)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .padding({ left: 20, right: 20, top: 12 })
              .width('100%');
          }
        }
        .padding({ bottom: 24 });
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Divider().color(this.palette.line).strokeWidth(0.5);
      Column() {
        YuyuButton({
          text: this.saving ? '...' : (this.isEditing() ? botStrings(this.lang).saveChanges : botStrings(this.lang).createBot),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          enabledState: this.canSubmit(),
          onTap: (): void => { void this.submit(); },
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .bindSheet($$this.projectsSheetOpen, this.ProjectsSheetBuilder, {
      height: SheetSize.LARGE,
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.desk,
    });
  }
}
