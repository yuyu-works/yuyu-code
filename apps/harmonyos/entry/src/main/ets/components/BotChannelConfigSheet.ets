// External Bot Channel configuration sheet — 1:1 port of Kettu for iOS BotChannelConfigSheet.swift.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  botBindingFor,
  botChannelTitle,
  formatBotHowToAsk,
  wordedText,
} from '@yuyu/kit';
import type {
  BotChannelBinding,
  BotChannelBindingPatch,
  BotChannelConfigPatch,
  BotChannelView,
  BotView,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  botChannelStateText,
  botPlural,
  botReplyModeText,
  botStrings,
} from '../theme/BotStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotPluginIconTile } from './BotBadges';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { YuyuIcon } from './YuyuIcon';
import { SettingSwitch } from './SettingSwitch';
import { TurnDots } from './TurnDots';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct BotChannelConfigSheet {
  @ObjectLink store: AppStore;
  @Prop channel: BotChannelView;
  @Prop bot: BotView | undefined = undefined;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State busy: boolean = false;
  @State testing: boolean = false;
  @State testOk: boolean = false;
  @State testMessage: string = '';
  @State pairingBusy: boolean = false;
  @State copiedPair: boolean = false;
  @State copiedSummon: boolean = false;
  @State addingScope: boolean = false;
  @State newScopeText: string = '';
  @State errorMessage: string = '';
  @State nowMs: number = Date.now();
  private tickTimer: number = -1;
  onClose: () => void = () => {};
  onOpenHostPlugins?: (hostId: string) => void;

  aboutToAppear(): void {
    this.tickTimer = setInterval((): void => {
      this.nowMs = Date.now();
    }, 1000);
  }

  aboutToDisappear(): void {
    clearInterval(this.tickTimer);
  }

  private liveChannel(): BotChannelView {
    return this.store.botChannels.find((c: BotChannelView): boolean =>
      c.hostId === this.channel.hostId && c.channelKey === this.channel.channelKey) ?? this.channel;
  }

  private hostBots(): BotView[] {
    return this.store.bots.filter((b: BotView): boolean => b.hostId === this.channel.hostId);
  }

  private targetBot(): BotView | undefined {
    if (this.bot !== undefined) {
      if (this.bot.hostId !== this.channel.hostId) return undefined;
      return this.store.botById(this.channel.hostId, this.bot.id);
    }
    const defId = this.liveChannel().config.defaultBotId;
    if (defId !== null && defId !== undefined && defId.length > 0) {
      return this.store.botById(this.channel.hostId, defId);
    }
    return this.hostBots()[0];
  }

  private currentBinding(): BotChannelBinding {
    const tb = this.targetBot();
    if (tb === undefined) return { enabled: false };
    return botBindingFor(tb, this.liveChannel().channelKey) ?? { enabled: false };
  }

  private hostName(): string {
    return this.store.hostById(this.channel.hostId)?.name ?? this.channel.hostId;
  }

  private hostConnected(): boolean {
    return this.store.isHostConnected(this.channel.hostId);
  }

  private defaultBotLabel(): string {
    const id = this.liveChannel().config.defaultBotId;
    if (id === null || id === undefined || id.length === 0) return botStrings(this.lang).none;
    return this.store.botById(this.channel.hostId, id)?.name ?? id;
  }

  private stateWord(ch: BotChannelView): string {
    if (ch.missingRequiredSettings.length > 0) return botStrings(this.lang).needsSetup;
    return botChannelStateText(ch.state, this.lang);
  }

  private stateColor(ch: BotChannelView): string {
    if (ch.missingRequiredSettings.length > 0) return this.palette.warning;
    switch (ch.state) {
      case 'connected': return this.palette.success;
      case 'connecting':
      case 'reconnecting': return this.palette.warning;
      case 'error': return this.palette.danger;
      default: return this.palette.ink3;
    }
  }

  private formattedSummon(ch: BotChannelView): string {
    if (ch.howToAsk.trim().length === 0) return '';
    return formatBotHowToAsk(ch.howToAsk, this.targetBot()?.handle ?? 'dev');
  }

  private remainingTimer(expiresAt: number): string {
    const diffSec = Math.max(0, Math.floor((this.store.onPhoneClock(this.channel.hostId, expiresAt) - this.nowMs) / 1000));
    if (diffSec <= 0) return '';
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  private copyText(text: string, which: 'pair' | 'summon'): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard.getSystemPasteboard().setData(data);
    } catch { /* ignore */ }
    if (which === 'pair') {
      this.copiedPair = true;
      setTimeout((): void => { this.copiedPair = false; }, 1500);
    } else {
      this.copiedSummon = true;
      setTimeout((): void => { this.copiedSummon = false; }, 1500);
    }
  }

  private async configure(patch: BotChannelConfigPatch): Promise<boolean> {
    if (!this.hostConnected() || this.busy) return false;
    this.busy = true;
    this.errorMessage = '';
    try {
      await this.store.configureBotChannel(this.channel.hostId, this.liveChannel().channelKey, patch);
      return true;
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async bind(botId: string, patch: BotChannelBindingPatch): Promise<boolean> {
    if (!this.hostConnected() || this.busy || this.targetBot()?.id !== botId) return false;
    this.busy = true;
    this.errorMessage = '';
    try {
      await this.store.bindBotChannel(this.channel.hostId, botId, this.liveChannel().channelKey, patch);
      return true;
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async runTest(): Promise<void> {
    if (!this.hostConnected() || this.testing) return;
    this.testing = true;
    this.errorMessage = '';
    try {
      const res = await this.store.testBotChannel(this.channel.hostId, this.liveChannel().channelKey);
      if (res.ok) {
        this.testOk = true;
        this.testMessage = (res.label !== undefined && res.label.length > 0)
          ? res.label : botStrings(this.lang).connectionVerified;
      } else {
        this.testOk = false;
        const reason = friendlyErrorWords(res.error ?? '', this.lang, botStrings(this.lang).connectionTestFailed);
        this.testMessage = wordedText(res.errorMessage, reason, this.lang);
      }
    } catch (error) {
      this.testOk = false;
      this.testMessage = friendlyErrorWords(error, this.lang, botStrings(this.lang).connectionTestFailed);
    } finally {
      this.testing = false;
    }
  }

  private async startPairing(): Promise<void> {
    if (!this.hostConnected() || this.pairingBusy) return;
    this.pairingBusy = true;
    this.errorMessage = '';
    try {
      await this.store.startBotChannelPairing(this.channel.hostId, this.liveChannel().channelKey);
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
    } finally {
      this.pairingBusy = false;
    }
  }

  private commitScope(botId: string, current: string[]): void {
    const trimmed = this.newScopeText.trim();
    if (trimmed.length === 0) return;
    this.newScopeText = '';
    this.addingScope = false;
    if (current.includes(trimmed)) return;
    void this.bind(botId, { scope: current.concat([trimmed]) });
  }

  private defaultBotMenuItems(): ChoiceMenuItem[] {
    const curDefault = this.liveChannel().config.defaultBotId;
    const items: ChoiceMenuItem[] = [{
      key: 'default-bot-none',
      label: botStrings(this.lang).none,
      selected: curDefault === null || curDefault === undefined,
      action: (): void => { void this.configure({ hasDefaultBotId: true, defaultBotId: null }); },
    }];
    const bots = this.hostBots();
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      items.push({
        key: `default-bot-${b.id}`,
        label: b.name,
        selected: curDefault === b.id,
        action: (): void => { void this.configure({ hasDefaultBotId: true, defaultBotId: b.id }); },
      });
    }
    return items;
  }

  @Builder
  private DefaultBotMenu() {
    ChoiceMenu({ items: this.defaultBotMenuItems(), lang: this.lang });
  }

  private replyModeMenuItems(): ChoiceMenuItem[] {
    const modes = this.liveChannel().capabilities.replyModes ?? [];
    const active = this.currentBinding().replyMode ?? (modes[0] ?? '');
    return modes.map((mode: string): ChoiceMenuItem => ({
      key: `reply-mode-${mode}`,
      label: botReplyModeText(mode, this.lang),
      selected: active === mode,
      action: (): void => {
        const tb = this.targetBot();
        if (tb !== undefined) void this.bind(tb.id, { replyMode: mode });
      },
    }));
  }

  @Builder
  private ReplyModeMenu() {
    ChoiceMenu({ items: this.replyModeMenuItems(), lang: this.lang });
  }

  build() {
    Column({ space: 0 }) {
      // Header
      Row({ space: 11 }) {
        BotPluginIconTile({
          channel: this.liveChannel(),
          tileSize: 40,
          radius: 11,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
        });

        Column({ space: 2 }) {
          Text(botChannelTitle(this.liveChannel(), this.lang))
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Row({ space: 5 }) {
            Text(this.stateWord(this.liveChannel()))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.stateColor(this.liveChannel()));
            Text('·').fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            Text(this.hostName())
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.liveChannel().capabilities.pairing === true && this.liveChannel().config.ownerIds.length > 0) {
              Text('·').fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              Text(this.lang === 'zh-CN'
                ? `已配对 ${this.liveChannel().config.ownerIds.length} 位主人`
                : `${botPlural(this.liveChannel().config.ownerIds.length, 'owner', 'owners', this.lang)} paired`)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .alignItems(VerticalAlign.Center);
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
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      Scroll() {
        Column({ space: 0 }) {
          // Missing settings notice
          if (this.liveChannel().missingRequiredSettings.length > 0) {
            Column({ space: 9 }) {
              Row({ space: 9 }) {
                YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.warning });
                Column({ space: 2 }) {
                  Text(botStrings(this.lang).needsSetupOn.replace('{host}', this.hostName()))
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(botStrings(this.lang).configurePluginSettings
                    .replace('{fields}', this.liveChannel().missingRequiredSettings.join(', '))
                    .replace('{host}', this.hostName()))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);

              if (this.onOpenHostPlugins !== undefined && this.liveChannel().hostId.length > 0) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'plug', iconSize: 13.5, tint: this.palette.control });
                  Text(botStrings(this.lang).openPluginSettings)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control });
                }
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .borderRadius(9)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => {
                  const targetHost = this.liveChannel().hostId;
                  this.onClose();
                  if (this.onOpenHostPlugins !== undefined) {
                    this.onOpenHostPlugins(targetHost);
                  }
                });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .backgroundColor(this.palette.card)
            .borderRadius(16)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16, bottom: 12 });
          }

          // Settings card
          Column({ space: 0 }) {
            Row({ space: 12 }) {
              Text(botStrings(this.lang).enableChannel)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .opacity(this.hostConnected() ? 1 : 0.45);
              Blank();
              SettingSwitch({
                on: this.liveChannel().config.enabled,
                usable: this.hostConnected() && !this.busy,
                onColor: this.palette.switchOn,
                track: this.palette.track,
                onSet: (isOn: boolean): Promise<boolean> => this.configure({ enabled: isOn }),
              });
            }
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .padding({ left: 14, right: 14, top: 10, bottom: 10 });

            if (this.bot !== undefined) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              Row({ space: 12 }) {
                Text(botStrings(this.lang).activeFor.replace('{name}', this.targetBot()?.name ?? this.bot.name))
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
                  .opacity(this.hostConnected() ? 1 : 0.45);
                SettingSwitch({
                  on: this.currentBinding().enabled,
                  usable: this.hostConnected() && !this.busy,
                  onColor: this.palette.switchOn,
                  track: this.palette.track,
                  onSet: (isOn: boolean): Promise<boolean> => this.bind(this.bot!.id, { enabled: isOn }),
                });
              }
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .padding({ left: 14, right: 14, top: 10, bottom: 10 });
            }

            if (this.hostBots().length > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              Row({ space: 12 }) {
                Text(botStrings(this.lang).defaultBot)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink);
                Row({ space: 4 }) {
                  Text(this.defaultBotLabel())
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .textAlign(TextAlign.End)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
                }
                .layoutWeight(1)
                .enabled(this.hostConnected() && !this.busy)
                .bindMenu(this.DefaultBotMenu);
              }
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .opacity(this.hostConnected() ? 1 : 0.45);
            }

            if ((this.liveChannel().capabilities.replyModes?.length ?? 0) > 0 && this.targetBot() !== undefined) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              Row({ space: 12 }) {
                Text(botStrings(this.lang).replyMode)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink);
                Blank();
                Row({ space: 4 }) {
                  Text(botReplyModeText(
                    this.currentBinding().replyMode ?? (this.liveChannel().capabilities.replyModes?.[0] ?? ''),
                    this.lang,
                  ))
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
                }
                .enabled(this.hostConnected() && !this.busy)
                .bindMenu(this.ReplyModeMenu);
              }
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .opacity(this.hostConnected() ? 1 : 0.45);
            }

            if (this.liveChannel().capabilities.group !== false) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              Row({ space: 12 }) {
                Text(botStrings(this.lang).allowGroupMentions)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .opacity(this.hostConnected() ? 1 : 0.45);
                Blank();
                SettingSwitch({
                  on: this.liveChannel().config.allowGroupMention,
                  usable: this.hostConnected() && !this.busy,
                  onColor: this.palette.switchOn,
                  track: this.palette.track,
                  onSet: (isOn: boolean): Promise<boolean> => this.configure({ allowGroupMention: isOn }),
                });
              }
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .padding({ left: 14, right: 14, top: 10, bottom: 10 });
            }
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          // Owner pairing section
          if (this.liveChannel().capabilities.pairing === true) {
            Row() {
              Text(botStrings(this.lang).ownerPairing)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Blank();
              if (this.liveChannel().pairingCode !== undefined &&
                  this.remainingTimer(this.liveChannel().pairingCode!.expiresAt).length > 0) {
                Text(`${botStrings(this.lang).expiresIn} ${this.remainingTimer(this.liveChannel().pairingCode!.expiresAt)}`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
            }
            .width('100%')
            .padding({ left: 20, right: 20, top: 16, bottom: 6 });

            Row({ space: 10 }) {
              if (this.liveChannel().pairingCode !== undefined) {
                Column({ space: 2 }) {
                  Text(`/pair ${this.liveChannel().pairingCode!.code}`)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(botStrings(this.lang).sendInDmToPair)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                Row({ space: 4 }) {
                  YuyuIcon({ icon: this.copiedPair ? 'check' : 'copy', iconSize: 13, tint: this.palette.primaryInk });
                  Text(this.copiedPair ? botStrings(this.lang).copied : botStrings(this.lang).copy)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
                .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(9)
                .onClick((): void => this.copyText(`/pair ${this.liveChannel().pairingCode!.code}`, 'pair'));
              } else {
                Column({ space: 2 }) {
                  Text(botStrings(this.lang).noActivePairingCode)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(botStrings(this.lang).generatePairingCodeHint)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                Text(botStrings(this.lang).generate)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .padding({ left: 12, right: 12, top: 7, bottom: 7 })
                  .backgroundColor(this.palette.primaryBg)
                  .borderRadius(9)
                  .opacity(this.hostConnected() && !this.pairingBusy ? 1 : 0.45)
                  .onClick((): void => {
                    if (this.hostConnected() && !this.pairingBusy) void this.startPairing();
                  });
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .backgroundColor(this.palette.card)
            .borderRadius(16)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          }

          // How to summon
          if (this.formattedSummon(this.liveChannel()).length > 0) {
            Text(botStrings(this.lang).howToSummon)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 20, right: 20, top: 16, bottom: 6 })
              .width('100%');

            Row({ space: 10 }) {
              Text(this.formattedSummon(this.liveChannel()))
                .fontFamily(MONO_FONT_FAMILY)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(2)
                .layoutWeight(1);
              Row({ space: 4 }) {
                YuyuIcon({ icon: this.copiedSummon ? 'check' : 'copy', iconSize: 13, tint: this.palette.ink2 });
                Text(this.copiedSummon ? botStrings(this.lang).copied : botStrings(this.lang).copy)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);
              }
              .padding({ left: 10, right: 10, top: 7, bottom: 7 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(9)
              .onClick((): void => this.copyText(this.formattedSummon(this.liveChannel()), 'summon'));
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .backgroundColor(this.palette.card)
            .borderRadius(16)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          }

          // Allowed scopes
          if (this.liveChannel().capabilities.scopes === true && this.targetBot() !== undefined) {
            Row() {
              Text(botStrings(this.lang).allowedScopes)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Blank();
              Text(botStrings(this.lang).optionalFilter)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.faint);
            }
            .width('100%')
            .padding({ left: 20, right: 20, top: 16, bottom: 6 });

            Column({ space: 10 }) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.currentBinding().scope ?? [], (sc: string) => {
                  Row({ space: 5 }) {
                    Text(sc)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .maxLines(1);
                    YuyuIcon({ icon: 'close', iconSize: 10, tint: this.palette.ink3 });
                  }
                  .padding({ left: 9, right: 9 })
                  .height(28)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(7)
                  .margin({ right: 6, bottom: 6 })
                  .enabled(this.hostConnected() && !this.busy)
                  .opacity(this.hostConnected() && !this.busy ? 1 : 0.45)
                  .onClick((): void => {
                    const tb = this.targetBot();
                    if (tb !== undefined && this.hostConnected() && !this.busy) {
                      const updated = (this.currentBinding().scope ?? []).filter((x: string): boolean => x !== sc);
                      void this.bind(tb.id, { scope: updated });
                    }
                  });
                }, (sc: string): string => sc);

                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 11, tint: this.palette.ink3 });
                  Text(botStrings(this.lang).addScope)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                }
                .padding({ left: 9, right: 9 })
                .height(28)
                .borderRadius(7)
                .border({ width: 1, color: this.palette.lineStrong })
                .margin({ bottom: 6 })
                .enabled(this.hostConnected() && !this.busy)
                .opacity(this.hostConnected() && !this.busy ? 1 : 0.45)
                .onClick((): void => {
                  if (this.hostConnected() && !this.busy) this.addingScope = !this.addingScope;
                });
              }
              .width('100%');

              if (this.addingScope) {
                Row({ space: 8 }) {
                  TextInput({ placeholder: yuyuUiCopy(this.lang).scopePlaceholder, text: this.newScopeText })
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(9)
                    .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                    .layoutWeight(1)
                    .onChange((v: string): void => { this.newScopeText = v; })
                    .onSubmit((): void => {
                      const tb = this.targetBot();
                      if (tb !== undefined) this.commitScope(tb.id, this.currentBinding().scope ?? []);
                    });
                  Text(botStrings(this.lang).add)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(9)
                    .opacity(this.newScopeText.trim().length > 0 && !this.busy ? 1 : 0.45)
                    .onClick((): void => {
                      const tb = this.targetBot();
                      if (tb !== undefined && this.newScopeText.trim().length > 0 && !this.busy) {
                        this.commitScope(tb.id, this.currentBinding().scope ?? []);
                      }
                    });
                }
                .width('100%');
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          }

          if (this.testMessage.length > 0) {
            Row({ space: 6 }) {
              YuyuIcon({
                icon: this.testOk ? 'check-circle' : 'x-circle',
                iconSize: 14,
                tint: this.testOk ? this.palette.ok : this.palette.dangerStrong,
              });
              Text(this.testMessage)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.testOk ? this.palette.success : this.palette.danger)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 20, right: 20, top: 12 });
          }

          if (this.errorMessage.length > 0) {
            Text(this.errorMessage)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .padding({ left: 20, right: 20, top: 10 })
              .width('100%');
          }

          // Bottom action buttons
          Row({ space: 8 }) {
            Row({ space: 6 }) {
              if (this.testing) {
                TurnDots({ phase: 'fetch', color: this.palette.ink, dotGridSize: 14 });
              } else {
                YuyuIcon({ icon: 'bolt', iconSize: 15, tint: this.palette.ink });
              }
              Text(botStrings(this.lang).testConnection)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .layoutWeight(1)
            .height(42)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.5, color: this.palette.line })
            .opacity(this.hostConnected() && !this.testing ? 1 : 0.45)
            .onClick((): void => {
              if (this.hostConnected() && !this.testing) void this.runTest();
            });

            if (this.liveChannel().capabilities.pairing === true) {
              Row({ space: 6 }) {
                if (this.pairingBusy) {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 14 });
                } else {
                  YuyuIcon({ icon: 'key', iconSize: 15, tint: this.palette.ink2 });
                }
                Text(botStrings(this.lang).newPairCode)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);
              }
              .layoutWeight(1)
              .height(42)
              .justifyContent(FlexAlign.Center)
              .backgroundColor(this.palette.subtle)
              .borderRadius(12)
              .opacity(this.hostConnected() && !this.pairingBusy ? 1 : 0.45)
              .onClick((): void => {
                if (this.hostConnected() && !this.pairingBusy) void this.startPairing();
              });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 16 });
        }
        .padding({ bottom: 28 });
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
