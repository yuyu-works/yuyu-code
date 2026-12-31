// Bot Delete Sheet — 1:1 port of Kettu for iOS BotDeleteSheet.swift (PR #222):
// - Bot identity header (avatar + name + @handle).
// - Deleted / Kept sections with counts and x-circle / check-circle markers.
// - Two Kettu-blue switches: "Keep project work sessions" (default on) and
//   "Export its chats, memory and files first (.zip)" (default on).
// - Bottom Liquid Glass action bar: Cancel + "Export and delete" / "Delete <Bot>".

import { common } from '@kit.AbilityKit';
import { botTotalChatCount } from '@yuyu/kit';
import type { BotView } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatBotCount } from '../state/BotCountText';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings } from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { saveBotExportZip } from './BotV2Parts';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

@Component
export struct BotDeleteSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State keepSessions: boolean = true;
  @State exportFirst: boolean = true;
  @State working: boolean = false;
  @State errorMsg: string = '';

  onDismiss: () => void = () => {};
  onDeleted: () => void = () => {};

  private closed: boolean = false;

  aboutToDisappear(): void {
    this.closed = true;
  }

  private liveBot(): BotView {
    return this.store.botById(this.hostId, this.bot.id) ?? this.bot;
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private deletedItemsCount(): number {
    return this.keepSessions ? 3 : 4;
  }

  private keptItemsCount(): number {
    return this.keepSessions ? 2 : 1;
  }

  private async runDeleteFlow(): Promise<void> {
    if (this.working || !this.store.isHostConnected(this.hostId)) return;
    const hostId = this.hostId;
    const botId = this.bot.id;
    const keepSessions = this.keepSessions;
    const generation = this.store.hostConnectionGeneration(hostId);
    const current = (): boolean => !this.closed && hostId === this.hostId && botId === this.bot.id &&
      keepSessions === this.keepSessions && this.store.hostConnectionGeneration(hostId) === generation &&
      this.store.isHostConnected(hostId) && this.store.botById(hostId, botId) !== undefined;
    this.working = true;
    this.errorMsg = '';
    try {
      if (this.exportFirst) {
        const res = await this.store.exportBot(hostId, botId);
        if (!current()) return;
        const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
        const saved = await saveBotExportZip(ctx, res);
        if (saved.length === 0 || !current()) return;
        this.store.showToast(
          botV2Strings(this.lang).exportedZipToast.replace('{file}', saved),
          '',
          undefined,
          'download',
        );
      }
      if (!current()) return;
      await this.store.deleteBot(hostId, botId, keepSessions);
      if (this.closed || hostId !== this.hostId || botId !== this.bot.id) return;
      this.onDismiss();
      this.onDeleted();
    } catch (error) {
      this.errorMsg = friendlyErrorWords(error, this.lang);
    } finally {
      this.working = false;
    }
  }

  @Builder
  private BulletRow(icon: string, tint: string, text: string) {
    Row({ space: 9 }) {
      YuyuIcon({ icon, iconSize: 14, tint });
      Text(text)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => { if (!this.working) this.onDismiss(); } });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        // Bot identity header
        Row({ space: 12 }) {
          BotAvatarView({
            avatar: this.liveBot().avatar,
            avatarSize: 42,
            fallbackName: this.liveBot().name,
            botHostId: this.hostId,
            botId: this.liveBot().id,
            botUpdatedAt: this.liveBot().updatedAt,
            customImageUrl: this.store.botAvatarUrl(this.hostId, this.liveBot().id),
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
          Column({ space: 2 }) {
            Text(botV2Strings(this.lang).deleteBotTitle.replace('{name}', this.liveBot().name))
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.liveBot().handle.length > 0
              ? `@${this.liveBot().handle} · ${formatBotCount(
                  botTotalChatCount(this.liveBot()),
                  botV2Strings(this.lang).botChatCount,
                  botV2Strings(this.lang).botChatsCount,
                )}`
              : formatBotCount(
                  botTotalChatCount(this.liveBot()),
                  botV2Strings(this.lang).botChatCount,
                  botV2Strings(this.lang).botChatsCount,
                ))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => { if (!this.working) this.onDismiss(); });
        }
        .width('100%')
        .padding({ left: 18, right: 16 })
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 11 }) {
            // Deleted section
            Column({ space: 8 }) {
              Row({ space: 6 }) {
                Text(botV2Strings(this.lang).deletedHeader)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong);
                Text(String(this.deletedItemsCount()))
                  .fontSize(scaledFont(11, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.dangerStrong);
              }
              this.BulletRow('x-circle', this.palette.dangerStrong, botV2Strings(this.lang).deleteItemProfileAndRole);
              this.BulletRow('x-circle', this.palette.dangerStrong, botV2Strings(this.lang).deleteItemMemoryAndSpace);
              this.BulletRow('x-circle', this.palette.dangerStrong, botV2Strings(this.lang).deleteItemEntriesAndWebhooks);
              if (!this.keepSessions) {
                this.BulletRow('x-circle', this.palette.dangerStrong, botV2Strings(this.lang).deleteItemChatsAndWork);
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(13)
            .backgroundColor(this.palette.dangerTint)
            .borderRadius(14);

            // Kept section
            Column({ space: 8 }) {
              Row({ space: 6 }) {
                Text(botV2Strings(this.lang).keptHeader)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ok);
                Text(String(this.keptItemsCount()))
                  .fontSize(scaledFont(11, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ok);
              }
              this.BulletRow('check-circle', this.palette.ok, botV2Strings(this.lang).stayItemProjectFiles);
              if (this.keepSessions) {
                this.BulletRow('check-circle', this.palette.ok, botV2Strings(this.lang).stayItemHistorySessions);
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(13)
            .backgroundColor(this.palette.subtle)
            .borderRadius(14);

            // Two switches: Keep project work sessions + Export first (.zip)
            Column({ space: 0 }) {
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(botV2Strings(this.lang).keepProjectWorkSessions)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(botV2Strings(this.lang).keepHistoricalSessionsBody)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                Toggle({ type: ToggleType.Switch, isOn: this.keepSessions })
                  .selectedColor(this.palette.switchOn)
                  .enabled(!this.working)
                  .onChange((v: boolean): void => { this.keepSessions = v; });
              }
              .width('100%')
              .padding(13);

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 13 });

              Row({ space: 10 }) {
                Text(botV2Strings(this.lang).exportFirstToggleLabel)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);

                Toggle({ type: ToggleType.Switch, isOn: this.exportFirst })
                  .selectedColor(this.palette.switchOn)
                  .enabled(!this.working)
                  .onChange((v: boolean): void => { this.exportFirst = v; });
              }
              .width('100%')
              .padding(13);
            }
            .width('100%')
            .backgroundColor(this.palette.subtle)
            .borderRadius(14);

            if (this.errorMsg.length > 0) {
              Text(this.errorMsg)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 8 });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 420 });

        // Bottom Liquid Glass bar: Cancel + Export and delete / Delete <Bot>
        Row({ space: 10 }) {
          Button(botV2Strings(this.lang).cancel, { type: ButtonType.Normal })
            .layoutWeight(1)
            .height(44)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(14)
            .enabled(!this.working)
            .onClick((): void => this.onDismiss());

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.working) {
                TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
              Text(this.exportFirst
                ? botV2Strings(this.lang).exportAndDeleteAction
                : botV2Strings(this.lang).deleteNamedBotAction.replace('{name}', this.liveBot().name))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor('#FFFFFF')
                .maxLines(1);
            }
          }
          .layoutWeight(1.5)
          .height(44)
          .backgroundColor(this.palette.dangerStrong)
          .borderRadius(14)
          .enabled(!this.working && this.store.isHostConnected(this.hostId))
          .onClick((): void => { void this.runDeleteFlow(); });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 10, bottom: 20 + this.bottomInset })
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({ width: { top: 0.5 }, color: this.glassBorder() });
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
