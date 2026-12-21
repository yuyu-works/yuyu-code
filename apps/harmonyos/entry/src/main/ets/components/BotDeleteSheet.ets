// Bot Delete Sheet — 1:1 port of Kettu for iOS BotDeleteSheet.swift (PR #222):
// - Bot identity header (avatar + name + @handle).
// - Deleted / Kept sections with counts and x-circle / check-circle markers.
// - Two Kettu-blue switches: "Keep project work sessions" (default on) and
//   "Export its chats, memory and files first (.zip)" (default on).
// - Bottom Liquid Glass action bar: Cancel + "Export and delete" / "Delete <Bot>".

import { common } from '@kit.AbilityKit';
import { allBotChats } from '@yuyu/kit';
import type { BotView } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings } from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { saveBotExportZip } from './BotV2Parts';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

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
    if (this.working) return;
    this.working = true;
    this.errorMsg = '';
    try {
      if (this.exportFirst) {
        const res = await this.store.exportBot(this.hostId, this.bot.id);
        const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
        const saved = await saveBotExportZip(ctx, res);
        if (saved.length > 0) {
          this.store.showToast(
            botV2Strings(this.lang).exportedZipToast.replace('{file}', res.fileName),
            '',
            undefined,
            'download',
          );
        }
      }
      await this.store.deleteBot(this.hostId, this.bot.id, this.keepSessions);
      this.onDismiss();
      this.onDeleted();
    } catch (error) {
      this.errorMsg = (error as Error).message;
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
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => { if (!this.working) this.onDismiss(); });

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
            avatar: this.bot.avatar,
            avatarSize: 42,
            fallbackName: this.bot.name,
            botHostId: this.hostId,
            botId: this.bot.id,
            botUpdatedAt: this.bot.updatedAt,
            customImageUrl: this.store.botAvatars[`${this.hostId}/${this.bot.id}`] ?? '',
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
          Column({ space: 2 }) {
            Text(botV2Strings(this.lang).deleteBotTitle.replace('{name}', this.bot.name))
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.bot.handle.length > 0
              ? `@${this.bot.handle} · ${allBotChats(this.bot).length} ${botV2Strings(this.lang).yourChatsSection}`
              : `${allBotChats(this.bot).length} ${botV2Strings(this.lang).yourChatsSection}`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1);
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
                : botV2Strings(this.lang).deleteNamedBotAction.replace('{name}', this.bot.name))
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
          .enabled(!this.working)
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
