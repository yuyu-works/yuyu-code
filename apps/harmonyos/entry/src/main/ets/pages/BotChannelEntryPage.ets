// 1:1 & Shared Channel Entry detail page + BotChannelConnectSheet —
// 1:1 port of Kettu for iOS BotChannelEntryPage in BotEntriesAndWebhookPages.swift:
// - 1:1 Connection status, identity, conflict banner, Connect/Edit credentials sheet (dynamic PluginSetting fields),
//   Test connection, Disconnect.
// - Owner Pairing: 6-digit /pair code + copy + Paired owners list with Unbind.
// - Groups: Asking (Join / Decline) + Joined (swipe Remove).
// - Behavior: Enabled toggle, Reply mode, Reply length, Group ceiling (BotGrantLevel),
//   Default project picker, and Routing scopes (bindBotChannel).

import {
  botExternalGrantLevels,
  sameBotChannelProject,
  botBindingFor,
  botChannelConnectionFor,
  botChannelConnectionHelp,
  botChannelConnectionNoun,
  botChannelEffectiveMode,
  botChannelTitle,
  pluginSettingDescription,
  pluginSettingIsSecret,
  pluginSettingOptionTitle,
  pluginSettingTitle,
  wordedText,
} from '@yuyu/kit';
import type {
  BotChannelBinding,
  BotChannelBindingPatch,
  BotChannelConnectionView,
  BotChannelGroupView,
  BotChannelOwner,
  BotChannelProject,
  BotChannelView,
  BotGrantLevel,
  BotHostProject,
  BotHostTarget,
  BotPairingCode,
  BotView,
  PluginSetting,
  PluginSettingOption,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import {
  botV2Strings,
  grantLevelTitle,
  relativeTimeText,
} from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotPluginIconTile } from '../components/BotBadges';
import { copyPlainText } from '../components/BotV2Parts';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

@Component
export struct BotChannelEntryPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop channelKey: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};

  @State connectSheetOpen: boolean = false;
  @State fieldValues: Record<string, string> = {};
  @State busy: boolean = false;
  @State testing: boolean = false;
  @State testResultText: string = '';
  @State testResultOk: boolean = false;
  @State activePairingCode: BotPairingCode | null = null;
  @State connectError: string = '';

  aboutToAppear(): void {
    void this.store.refreshBotTargets(this.hostId);
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private bot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private channel(): BotChannelView | undefined {
    return this.store.botChannels.find((c: BotChannelView): boolean =>
      c.hostId === this.hostId && c.channelKey === this.channelKey);
  }

  private connection(): BotChannelConnectionView | undefined {
    const ch = this.channel();
    if (ch === undefined) return undefined;
    return botChannelConnectionFor(ch, this.botId);
  }

  private connectionStatusLabel(): string {
    const state = this.connection()?.state;
    const lang = this.lang();
    if (state === 'connected') return botV2Strings(lang).channelConnectedStatus;
    if (state === 'connecting' || state === 'reconnecting') {
      return botStrings(lang).stateConnecting;
    }
    if (state === 'error') {
      return botStrings(lang).stateError;
    }
    return botV2Strings(lang).channelNotConnectedStatus;
  }

  private connectionStatusInk(): string {
    const state = this.connection()?.state;
    if (state === 'connected') return this.palette.success;
    if (state === 'error') return this.palette.dangerStrong;
    if (state === 'connecting' || state === 'reconnecting') return this.palette.warning;
    return this.palette.ink3;
  }

  private connectionStatusTint(): string {
    const state = this.connection()?.state;
    if (state === 'connected') return this.palette.successTint;
    if (state === 'error') return this.palette.dangerTint;
    if (state === 'connecting' || state === 'reconnecting') return this.palette.warningTint;
    return this.palette.subtle;
  }

  private connectionTitle(): string {
    const label = this.connection()?.identity?.label?.trim() ?? '';
    return label.length > 0 ? label : this.connectionStatusLabel();
  }

  private binding(): BotChannelBinding | undefined {
    const b = this.bot();
    if (b === undefined) return undefined;
    return botBindingFor(b, this.channelKey);
  }

  private isOneToOne(): boolean {
    const ch = this.channel();
    return ch !== undefined && botChannelEffectiveMode(ch) === 'connections';
  }

  private openConnectSheet(): void {
    const ch = this.channel();
    const conn = this.connection();
    const next: Record<string, string> = {};
    if (ch?.connection !== undefined) {
      for (let i = 0; i < ch.connection.fields.length; i++) {
        const key = ch.connection.fields[i].key;
        next[key] = conn?.fields[key] ?? '';
      }
    }
    this.fieldValues = next;
    this.connectError = '';
    this.connectSheetOpen = true;
  }

  private setFieldValue(key: string, val: string): void {
    const next: Record<string, string> = {};
    const keys = Object.keys(this.fieldValues);
    for (let i = 0; i < keys.length; i++) {
      next[keys[i]] = this.fieldValues[keys[i]];
    }
    next[key] = val;
    this.fieldValues = next;
  }

  private async submitConnect(): Promise<void> {
    if (!this.online() || this.busy) return;
    this.busy = true;
    this.connectError = '';
    try {
      await this.store.connectBotChannel(this.hostId, this.botId, this.channelKey, this.fieldValues);
      this.connectSheetOpen = false;
      this.store.showToast(botV2Strings(this.lang()).channelConnectedToast, '', undefined, 'check-circle');
    } catch (error) {
      this.connectError = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async runDisconnect(): Promise<void> {
    if (!this.online() || this.busy) return;
    this.busy = true;
    try {
      await this.store.disconnectBotChannel(this.hostId, this.botId, this.channelKey);
      this.store.showToast(botV2Strings(this.lang()).channelDisconnectedToast, '', undefined, 'unlink');
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.busy = false;
    }
  }

  private async runTest(): Promise<void> {
    if (!this.online() || this.testing) return;
    this.testing = true;
    this.testResultText = '';
    try {
      const res = await this.store.testBotChannel(this.hostId, this.channelKey, this.isOneToOne() ? this.botId : undefined);
      this.testResultOk = res.ok;
      this.testResultText = res.ok
        ? (res.label !== undefined && res.label.length > 0 ? res.label : botV2Strings(this.lang()).connectionTestOk)
        : wordedText(res.errorMessage, res.error ?? botV2Strings(this.lang()).connectionTestFailed, this.lang());
    } catch (error) {
      this.testResultOk = false;
      this.testResultText = (error as Error).message;
    } finally {
      this.testing = false;
    }
  }

  private async startPairing(): Promise<void> {
    if (!this.online() || this.busy) return;
    this.busy = true;
    try {
      this.activePairingCode = await this.store.startBotChannelPairing(
        this.hostId,
        this.channelKey,
        this.isOneToOne() ? this.botId : undefined,
      );
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.busy = false;
    }
  }

  private async patchBinding(patch: BotChannelBindingPatch): Promise<void> {
    if (!this.online()) return;
    try {
      await this.store.bindBotChannel(this.hostId, this.botId, this.channelKey, patch);
    } catch (error) {
      this.store.showToast((error as Error).message, '', undefined, 'alert');
    }
  }

  private allProjectChoices(): BotChannelProject[] {
    const out: BotChannelProject[] = [];
    const targets: BotHostTarget[] = this.store.botTargetsByHost[this.hostId] ?? [];
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      for (let j = 0; j < t.projects.length; j++) {
        const p: BotHostProject = t.projects[j];
        out.push({ hostId: t.isSelf ? null : t.hostId, path: p.path, name: `${p.name} (${t.name})` });
      }
    }
    return out;
  }

  private effectivePairingCode(): BotPairingCode | undefined {
    if (this.activePairingCode !== null) return this.activePairingCode;
    return this.connection()?.pairingCode ?? this.channel()?.pairingCode;
  }

  private askingGroups(): BotChannelGroupView[] {
    return (this.connection()?.groups ?? []).filter((g: BotChannelGroupView): boolean => g.state === 'asking');
  }

  private joinedGroups(): BotChannelGroupView[] {
    return (this.connection()?.groups ?? []).filter((g: BotChannelGroupView): boolean => g.state === 'joined');
  }

  @Builder
  private GroupSwipeRemove(g: BotChannelGroupView) {
    Row() {
      Button(botV2Strings(this.lang()).removeAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.dangerStrong)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => {
          void this.store.removeBotChannelGroup(this.hostId, this.botId, this.channelKey, g.chatId).catch(() => {});
        });
    }
    .padding({ left: 8 })
    .height('100%');
  }

  @Builder
  private ProjectPickerMenu() {
    Menu() {
      MenuItem({ content: (this.binding()?.project === undefined ? '✓ ' : '') + botV2Strings(this.lang()).noDefaultProject })
        .onClick((): void => { void this.patchBinding({ hasProject: true, project: null }); });
      ForEach(this.allProjectChoices(), (proj: BotChannelProject) => {
        MenuItem({
          content: (sameBotChannelProject(this.binding()?.project, proj) ? '✓ ' : '') + proj.name,
        })
          .onClick((): void => { void this.patchBinding({ hasProject: true, project: proj }); });
      }, (p: BotChannelProject): string => `cp-${p.hostId ?? 'self'}-${p.path}`);
    }
  }

  @Builder
  private ConnectSheet() {
    if (this.connectSheetOpen && this.channel()?.connection !== undefined) {
      Stack({ alignContent: Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => { if (!this.busy) this.connectSheetOpen = false; } });

        Column({ space: 12 }) {
          Column()
            .width(36)
            .height(4)
            .borderRadius(2)
            .backgroundColor(this.palette.faint)
            .margin({ top: 10 });

          Row() {
            Text(botChannelConnectionNoun(this.channel()!.connection!, this.lang()) ??
              botChannelTitle(this.channel()!, this.lang()))
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { if (!this.busy) this.connectSheetOpen = false; });
          }
          .width('100%')
          .padding({ left: 18, right: 16 });

          Scroll() {
            Column({ space: 12 }) {
              if (botChannelConnectionHelp(this.channel()!.connection!, this.lang()) !== null) {
                Text(botChannelConnectionHelp(this.channel()!.connection!, this.lang())!)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .width('100%');
              }

              ForEach(this.channel()!.connection!.fields, (field: PluginSetting) => {
                Column({ space: 4 }) {
                  Text(pluginSettingTitle(field, this.lang()) + (field.required === true ? ' *' : ''))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);

                  if (field.options !== undefined && field.options.length > 0) {
                    Row({ space: 6 }) {
                      ForEach(field.options, (opt: PluginSettingOption) => {
                        Text(pluginSettingOptionTitle(opt, this.lang()))
                          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                          .fontColor((this.fieldValues[field.key] ?? '') === opt.value
                            ? this.palette.primaryInk : this.palette.ink2)
                          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                          .backgroundColor((this.fieldValues[field.key] ?? '') === opt.value
                            ? this.palette.primaryBg : this.palette.subtle)
                          .borderRadius(9)
                          .onClick((): void => this.setFieldValue(field.key, opt.value));
                      }, (opt: PluginSettingOption): string => `${field.key}-${opt.value}`);
                    }
                    .width('100%');
                  } else {
                    TextInput({
                      text: this.fieldValues[field.key] ?? '',
                      placeholder: this.connection()?.set.includes(field.key) === true
                        ? '••••••••'
                        : (field.defaultText ?? ''),
                    })
                      .placeholderColor(this.palette.faint)
                      .type(pluginSettingIsSecret(field) ? InputType.Password : InputType.Normal)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .backgroundColor(this.palette.subtle)
                      .borderRadius(11)
                      .height(42)
                      .onChange((val: string): void => this.setFieldValue(field.key, val));
                  }

                  if (pluginSettingDescription(field, this.lang()) !== null) {
                    Text(pluginSettingDescription(field, this.lang())!)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }, (field: PluginSetting): string => field.key);

              if (this.connectError.length > 0) {
                Text(this.connectError)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .width('100%');
              }

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.busy) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang()).connectAction)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
              .width('100%')
              .height(44)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(13)
              .enabled(!this.busy && this.online())
              .onClick((): void => { void this.submitConnect(); });
            }
            .width('100%')
            .padding({ left: 18, right: 18, bottom: 26 + this.bottomInset });
          }
          .scrollBar(BarState.Off)
          .constraintSize({ maxHeight: 480 });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .height('100%');
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Top bar
        Row({ space: 10 }) {
          Button() {
            BackArrow({ iconSize: 19, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .type(ButtonType.Circle)
          .width(38)
          .height(38)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => this.onBack());

          if (this.channel() !== undefined) {
            BotPluginIconTile({
              channel: this.channel()!,
              tileSize: 28,
              radius: 8,
              palette: this.palette,
              lang: this.lang(),
              isDark: this.isDark,
            });
          }

          Column({ space: 1 }) {
            Text(this.channel() !== undefined ? botChannelTitle(this.channel()!, this.lang()) : this.channelKey)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1);
            if (this.bot() !== undefined) {
              Text(this.bot()!.name)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 })
        .alignItems(VerticalAlign.Center);

        List({ space: 10 }) {
          // Connection card (for 1:1 channels)
          if (this.isOneToOne() && this.channel() !== undefined) {
            ListItem() {
              Column({ space: 10 }) {
                Row({ space: 8 }) {
                  Column({ space: 2 }) {
                    Text(this.connectionTitle())
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    if (this.connection()?.detail !== undefined && this.connection()!.detail!.length > 0) {
                      Text(this.connection()!.detail!)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                  Text(this.connectionStatusLabel())
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.connectionStatusInk())
                    .padding({ left: 7.5, right: 7.5, top: 2, bottom: 2 })
                    .backgroundColor(this.connectionStatusTint())
                    .borderRadius(999)
                    .maxLines(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                if (this.connection()?.conflict === true) {
                  Row({ space: 7 }) {
                    YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
                    Text(botV2Strings(this.lang()).channelConflictWarning)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.warning)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding(9)
                  .backgroundColor(this.palette.warningTint)
                  .borderRadius(10);
                }

                if (this.testResultText.length > 0) {
                  Text(this.testResultText)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.testResultOk ? this.palette.ok : this.palette.danger)
                    .width('100%');
                }

                Row({ space: 8 }) {
                  Button(
                    this.connection() !== undefined
                      ? botV2Strings(this.lang()).editCredentialsAction
                      : botV2Strings(this.lang()).connectAction,
                    { type: ButtonType.Normal },
                  )
                    .layoutWeight(1)
                    .height(38)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(10)
                    .enabled(this.online() && !this.busy)
                    .onClick((): void => this.openConnectSheet());

                  if (this.connection() !== undefined) {
                    Button(this.testing ? '...' : botV2Strings(this.lang()).testAction, { type: ButtonType.Normal })
                      .height(38)
                      .padding({ left: 14, right: 14 })
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .backgroundColor(this.palette.subtle)
                      .borderRadius(10)
                      .enabled(this.online() && !this.testing)
                      .onClick((): void => { void this.runTest(); });

                    Button(botV2Strings(this.lang()).disconnectAction, { type: ButtonType.Normal })
                      .height(38)
                      .padding({ left: 12, right: 12 })
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.dangerStrong)
                      .backgroundColor(this.palette.dangerTint)
                      .borderRadius(10)
                      .enabled(this.online() && !this.busy)
                      .onClick((): void => { void this.runDisconnect(); });
                  }
                }
                .width('100%');
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.card)
              .borderRadius(15)
              .border({ width: 0.5, color: this.palette.line });
            }
          }

          // Owner Pairing card
          if (this.channel()?.capabilities.pairing === true && (!this.isOneToOne() || this.connection() !== undefined)) {
            ListItem() {
              Column({ space: 10 }) {
                Row() {
                  Text(botV2Strings(this.lang()).pairedOwnersHeader)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  Text(botV2Strings(this.lang()).generatePairCode)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .onClick((): void => { void this.startPairing(); });
                }
                .width('100%');

                if (this.effectivePairingCode() !== undefined) {
                  Row({ space: 10 }) {
                    Text(`/pair ${this.effectivePairingCode()!.code}`)
                      .fontSize(scaledFont(16, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Bold)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                    Text(botV2Strings(this.lang()).copyAction)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .onClick((): void => {
                        copyPlainText(`/pair ${this.effectivePairingCode()!.code}`);
                        this.store.showToast(botV2Strings(this.lang()).copiedAction, '', undefined, 'copy');
                      });
                  }
                  .width('100%')
                  .padding(11)
                  .backgroundColor(this.palette.controlTint)
                  .borderRadius(11);
                }

                if ((this.connection()?.owners ?? []).length > 0) {
                  ForEach(this.connection()!.owners, (owner: BotChannelOwner) => {
                    Row({ space: 8 }) {
                      YuyuIcon({ icon: 'user', iconSize: 14, tint: this.palette.ink2 });
                      Column({ space: 1 }) {
                        Text(owner.label.length > 0 ? owner.label : owner.id)
                          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink);
                        Text(relativeTimeText(owner.pairedAt, this.lang()))
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start);

                      Text(botV2Strings(this.lang()).unbindAction)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.dangerStrong)
                        .onClick((): void => {
                          void this.store.unbindBotChannelOwner(this.hostId, this.botId, this.channelKey, owner.id).catch(() => {});
                        });
                    }
                    .width('100%')
                    .padding({ top: 4, bottom: 4 });
                  }, (o: BotChannelOwner): string => `ow-${o.id}`);
                }

                Text(botV2Strings(this.lang()).pairedOwnersFooter)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.card)
              .borderRadius(15)
              .border({ width: 0.5, color: this.palette.line });
            }
          }

          // Groups: Asking
          if (this.askingGroups().length > 0) {
            ListItem() {
              Text(`${botV2Strings(this.lang()).groupsAskingHeader} (${this.askingGroups().length})`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .padding({ left: 4 });
            }
            ForEach(this.askingGroups(), (g: BotChannelGroupView) => {
              ListItem() {
                Column({ space: 8 }) {
                  Text(g.title)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .width('100%');
                  if (g.ask !== undefined) {
                    Text(`${g.ask.senderLabel}: ${g.ask.text}`)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .maxLines(3)
                      .width('100%');
                  }
                  Row({ space: 8 }) {
                    Button(botV2Strings(this.lang()).declineAction, { type: ButtonType.Normal })
                      .layoutWeight(1)
                      .height(36)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.dangerStrong)
                      .backgroundColor(this.palette.dangerTint)
                      .borderRadius(10)
                      .onClick((): void => {
                        void this.store.answerBotChannelGroup(this.hostId, this.botId, this.channelKey, g.chatId, false).catch(() => {});
                      });
                    Button(botV2Strings(this.lang()).joinGroupAction, { type: ButtonType.Normal })
                      .layoutWeight(1)
                      .height(36)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.primaryInk)
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(10)
                      .onClick((): void => {
                        void this.store.answerBotChannelGroup(this.hostId, this.botId, this.channelKey, g.chatId, true).catch(() => {});
                      });
                  }
                  .width('100%');
                }
                .width('100%')
                .padding(13)
                .backgroundColor(this.palette.card)
                .borderRadius(14)
                .border({ width: 1, color: this.palette.attRing });
              }
            }, (g: BotChannelGroupView): string => `ag-${g.chatId}`);
          }

          // Groups: Joined
          if (this.joinedGroups().length > 0) {
            ListItem() {
              Text(`${botV2Strings(this.lang()).groupsJoinedHeader} (${this.joinedGroups().length})`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });
            }
            ForEach(this.joinedGroups(), (g: BotChannelGroupView) => {
              ListItem() {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'users', iconSize: 15, tint: this.palette.ink2 });
                  Text(g.title)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding(13)
                .backgroundColor(this.palette.card)
                .borderRadius(14)
                .border({ width: 0.5, color: this.palette.line });
              }
              .swipeAction({
                end: { builder: (): void => { this.GroupSwipeRemove(g); } },
              });
            }, (g: BotChannelGroupView): string => `jg-${g.chatId}`);
          }

          // Channel behavior settings (bindBotChannel)
          ListItem() {
            Column({ space: 0 }) {
              Row() {
                Text(botV2Strings(this.lang()).enableForBot)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Toggle({ type: ToggleType.Switch, isOn: this.binding()?.enabled === true })
                  .selectedColor(this.palette.switchOn)
                  .enabled(this.online())
                  .onChange((val: boolean): void => { void this.patchBinding({ enabled: val }); });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 11, bottom: 11 });

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              // Group ceiling picker
              Column({ space: 8 }) {
                Text(botV2Strings(this.lang()).groupCeilingLabel)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .width('100%');
                Row({ space: 6 }) {
                  ForEach(botExternalGrantLevels(this.binding()?.maxLevel), (lvl: BotGrantLevel) => {
                    Text(grantLevelTitle(lvl, this.lang()))
                      .layoutWeight(1)
                      .textAlign(TextAlign.Center)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontWeight((this.binding()?.maxLevel ?? 'read') === lvl ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor((this.binding()?.maxLevel ?? 'read') === lvl ? this.palette.primaryInk : this.palette.ink2)
                      .padding({ top: 6, bottom: 6 })
                      .backgroundColor((this.binding()?.maxLevel ?? 'read') === lvl ? this.palette.primaryBg : this.palette.subtle)
                      .borderRadius(9)
                      .onClick((): void => { if (lvl !== 'full') { void this.patchBinding({ maxLevel: lvl }); } });
                  }, (lvl: BotGrantLevel): string => `cl-${lvl}`);
                }
                .width('100%');
              }
              .width('100%')
              .padding(14);

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              // Reply mode
              Column({ space: 8 }) {
                Text(botV2Strings(this.lang()).replyModeLabel)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .width('100%');
                Row({ space: 6 }) {
                  ForEach(['auto', 'review', 'silent'] as string[], (mode: string) => {
                    Text(mode === 'auto'
                      ? botV2Strings(this.lang()).replyModeAuto
                      : (mode === 'review' ? botV2Strings(this.lang()).replyModeReview : botV2Strings(this.lang()).replyModeSilent))
                      .layoutWeight(1)
                      .textAlign(TextAlign.Center)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontWeight((this.binding()?.replyMode ?? 'auto') === mode ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor((this.binding()?.replyMode ?? 'auto') === mode ? this.palette.primaryInk : this.palette.ink2)
                      .padding({ top: 6, bottom: 6 })
                      .backgroundColor((this.binding()?.replyMode ?? 'auto') === mode ? this.palette.primaryBg : this.palette.subtle)
                      .borderRadius(9)
                      .onClick((): void => { void this.patchBinding({ replyMode: mode }); });
                  }, (mode: string): string => `rm-${mode}`);
                }
                .width('100%');
              }
              .width('100%')
              .padding(14);

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              // Reply length (A short summary / In full)
              Column({ space: 8 }) {
                Text(botV2Strings(this.lang()).replyLengthLabel)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .width('100%');
                Row({ space: 6 }) {
                  ForEach(['summary', 'full'] as string[], (len: string) => {
                    Text(len === 'full'
                      ? botV2Strings(this.lang()).replyLengthFull
                      : botV2Strings(this.lang()).replyLengthSummary)
                      .layoutWeight(1)
                      .textAlign(TextAlign.Center)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontWeight((this.binding()?.replyLength ?? 'summary') === len ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor((this.binding()?.replyLength ?? 'summary') === len ? this.palette.primaryInk : this.palette.ink2)
                      .padding({ top: 6, bottom: 6 })
                      .backgroundColor((this.binding()?.replyLength ?? 'summary') === len ? this.palette.primaryBg : this.palette.subtle)
                      .borderRadius(9)
                      .onClick((): void => { void this.patchBinding({ replyLength: len }); });
                  }, (len: string): string => `rl-${len}`);
                }
                .width('100%');
              }
              .width('100%')
              .padding(14);

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              // Default project
              Row({ space: 8 }) {
                Text(botV2Strings(this.lang()).defaultProjectLabel)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Text(this.binding()?.project?.name ?? botV2Strings(this.lang()).noDefaultProject)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .bindMenu(this.ProjectPickerMenu);
            }
            .width('100%')
            .backgroundColor(this.palette.card)
            .borderRadius(15)
            .border({ width: 0.5, color: this.palette.line });
          }

          ListItem() {
            Column().height(28 + this.bottomInset);
          }
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 14, right: 14 })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .height('100%');

      this.ConnectSheet();
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
