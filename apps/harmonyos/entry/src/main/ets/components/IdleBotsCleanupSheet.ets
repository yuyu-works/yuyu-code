// 30-day Idle Bots Cleanup Sheet — 1:1 port of Kettu for iOS IdleBotsCleanupSheet in HomeBotsSection.swift:
// Lets the user dismiss (remind in 30 days via store.dismissIdleBots), Pause, Open, or Delete idle Bots.

import { showAppAlert } from '../state/AppAlert';
import { botLastWorkTimestamp } from '@yuyu/kit';
import type { BotView } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  botActionFailedLead,
  idleBotsKeepBatchLeads,
} from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings, relativeTimeText } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import { ToastOverlay } from './ToastOverlay';

@Component
export struct IdleBotsCleanupSheet {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop idleBots: BotView[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State busyId: string = '';
  @State busyAll: boolean = false;

  onDismiss: () => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};

  aboutToDisappear(): void {
    this.closed = true;
  }

  private hasAnyOnlineBot(): boolean {
    return this.idleBots.some((b: BotView): boolean => this.store.isHostConnected(b.hostId));
  }

  private async dismissAll(): Promise<void> {
    if (this.busyAll || this.busyId.length > 0 || !this.hasAnyOnlineBot()) return;
    const byHost = new Map<string, string[]>();
    for (let i = 0; i < this.idleBots.length; i++) {
      const b = this.idleBots[i];
      const arr = byHost.get(b.hostId) ?? [];
      arr.push(b.id);
      byHost.set(b.hostId, arr);
    }
    const entries = Array.from(byHost.entries());
    const leads = idleBotsKeepBatchLeads(this.lang);
    this.busyAll = true;
    try {
      const outcome = await this.store.runBotBatchAction(
        'bot:idle:dismissAll',
        entries,
        leads[0],
        leads[1],
        this.lang,
        async (entry: [string, string[]]): Promise<void> => {
          await this.store.dismissIdleBots(entry[0], entry[1]);
        },
        (entry: [string, string[]]): number => entry[1].length,
      );
      if (!this.closed && !outcome.skipped && outcome.failed === 0) {
        this.onDismiss();
      }
    } finally {
      this.busyAll = false;
    }
  }

  private async dismissOne(bot: BotView): Promise<void> {
    if (this.busyId.length > 0 || this.busyAll || !this.store.isHostConnected(bot.hostId)) return;
    this.busyId = bot.id;
    try {
      await this.store.runBotAction(
        `bot:idle:keep:${bot.hostId}/${bot.id}`,
        botActionFailedLead('bot_keep_idle', this.lang),
        this.lang,
        async (): Promise<void> => {
          await this.store.dismissIdleBots(bot.hostId, [bot.id]);
        },
      );
    } finally {
      this.busyId = '';
    }
  }

  private async pauseOne(bot: BotView): Promise<void> {
    if (this.busyId.length > 0 || this.busyAll || !this.store.isHostConnected(bot.hostId)) return;
    this.busyId = bot.id;
    try {
      const paused = await this.store.toggleBotPausedAction(bot.hostId, bot.id, true, this.lang);
      if (paused) {
        await this.store.runBotAction(
          `bot:idle:keep:${bot.hostId}/${bot.id}`,
          botActionFailedLead('bot_keep_idle', this.lang),
          this.lang,
          async (): Promise<void> => {
            await this.store.dismissIdleBots(bot.hostId, [bot.id]);
          },
        );
      }
    } finally {
      this.busyId = '';
    }
  }

  private async deleteOne(bot: BotView): Promise<void> {
    if (this.busyId.length > 0 || this.busyAll || !this.store.isHostConnected(bot.hostId)) return;
    this.busyId = bot.id;
    try {
      await this.store.runBotAction(
        `bot:idle:delete:${bot.hostId}/${bot.id}`,
        botActionFailedLead('bot_delete', this.lang),
        this.lang,
        async (): Promise<void> => {
          await this.store.deleteBot(bot.hostId, bot.id, true);
        },
      );
    } finally {
      this.busyId = '';
    }
  }

  private confirmDeleteOne(bot: BotView): void {
    if (this.busyId.length > 0 || this.busyAll || !this.store.isHostConnected(bot.hostId)) return;
    const s = botV2Strings(this.lang);
    const hostId = bot.hostId;
    const id = bot.id;
    const current = (): BotView | undefined => this.idleBots.find((b: BotView): boolean => b.hostId === hostId && b.id === id);
    showAppAlert(this.getUIContext(), {
      title: s.deleteBotTitle.replace('{name}', bot.name),
      message: s.idleDeleteConfirmBody,
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.deletePermanently,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          const next = current();
          if (!this.closed && next !== undefined && next.name === bot.name) void this.deleteOne(next);
        },
      },
    }, (): boolean => !this.closed && current() !== undefined,
      (): void => {
        const next = current();
        if (next !== undefined) this.confirmDeleteOne(next);
      });
  }

  private idleSubtitle(bot: BotView): string {
    const hostName = this.store.hostById(bot.hostId)?.name ?? bot.hostId;
    const last = botLastWorkTimestamp(bot);
    if (last !== undefined && last > 0) {
      return `${hostName} · ${botV2Strings(this.lang).lastUsedPrefix} ${relativeTimeText(last, this.lang)}`;
    }
    return `${hostName} · ${botV2Strings(this.lang).neverDispatchedLabel}`;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(botV2Strings(this.lang).cleanUpIdleBots)
          .fontSize(scaledFont(16.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        if (this.idleBots.length > 0) {
          Text(botV2Strings(this.lang).keepAllAction)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .enabled(this.hasAnyOnlineBot() && !this.busyAll && this.busyId.length === 0)
            .opacity(this.hasAnyOnlineBot() && !this.busyAll && this.busyId.length === 0 ? 1 : 0.45)
            .onClick((): void => { void this.dismissAll(); });
        }
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onDismiss());
      }
      .width('100%')
      .padding({ left: 18, right: 16, top: 8 });

      Text(botV2Strings(this.lang).idleCleanupBody)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .padding({ left: 18, right: 18 })
        .width('100%');

      Scroll() {
        Column({ space: 8 }) {
          ForEach(this.idleBots, (bot: BotView) => {
            Column({ space: 9 }) {
              Row({ space: 10 }) {
                BotAvatarView({
                  avatar: bot.avatar,
                  avatarSize: 34,
                  status: bot.status,
                  fallbackName: bot.name,
                  botHostId: bot.hostId,
                  botId: bot.id,
                  botUpdatedAt: bot.updatedAt,
                  customImageUrl: this.store.botAvatarUrl(bot.hostId, bot.id),
                  palette: this.palette,
                  isDark: this.isDark,
                  quiet: true,
                  reduceMotion: this.store.reduceMotion,
                });
                Column({ space: 2 }) {
                  Text(bot.name)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1);
                  Text(this.idleSubtitle(bot))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .onClick((): void => {
                this.onDismiss();
                this.onOpenBot(bot.hostId, bot.id);
              });

              Row({ space: 8 }) {
                Button(botV2Strings(this.lang).keepAction, { type: ButtonType.Normal })
                  .layoutWeight(1)
                  .height(34)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .borderRadius(9)
                  .enabled(this.store.isHostConnected(bot.hostId) && this.busyId.length === 0 && !this.busyAll)
                  .onClick((): void => { void this.dismissOne(bot); });

                if (!bot.paused) {
                  Button(botV2Strings(this.lang).pauseAction, { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(34)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .borderRadius(9)
                    .enabled(this.store.isHostConnected(bot.hostId) && this.busyId.length === 0 && !this.busyAll)
                    .onClick((): void => { void this.pauseOne(bot); });
                }

                Button(botV2Strings(this.lang).deleteAction, { type: ButtonType.Normal })
                  .layoutWeight(1)
                  .height(34)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .backgroundColor(this.palette.dangerTint)
                  .borderRadius(9)
                  .enabled(this.store.isHostConnected(bot.hostId) && this.busyId.length === 0 && !this.busyAll)
                  .onClick((): void => this.confirmDeleteOne(bot));
              }
              .width('100%');
            }
            .width('100%')
            .padding(12)
            .backgroundColor(this.palette.subtle)
            .borderRadius(14);
          }, (b: BotView): string => `idle-${b.hostId}-${b.id}`);
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 26 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);

      ToastOverlay({
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        bottomOffset: 24,
        language: this.lang,
      });
    }
    .width('100%')
    .height('100%');
  }
}
