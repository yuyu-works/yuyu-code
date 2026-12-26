// Rich ProjectBotsAtWorkSheet — 1:1 port of Kettu for iOS ProjectBotsAtWorkSheet in ProjectPage.swift:
// Shows each Bot currently working on this project with live avatar, status, session title,
// "View work session" button, and "Open <Bot>" button.

import { botFaceKey } from '@yuyu/kit';
import type { BotHomeHostSnapshot, BotView, SessionSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings, relativeTimeText } from '../theme/BotV2Strings';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

interface ResolvedProjectBotWork {
  session: SessionSummary;
  homeHostId: string;
  bot?: BotView;
  canOpenBot: boolean;
}

@Component
export struct ProjectBotsAtWorkSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop projectName: string;
  @Prop workSessions: SessionSummary[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  onDismiss: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};

  private resolvedWorkItems(): ResolvedProjectBotWork[] {
    let cachedSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
    const getSnapshots = (): ReadonlyArray<BotHomeHostSnapshot> => {
      if (cachedSnapshots === undefined) {
        cachedSnapshots = this.store.botHomeHostSnapshots();
      }
      return cachedSnapshots;
    };
    const items: ResolvedProjectBotWork[] = [];
    for (let i = 0; i < this.workSessions.length; i++) {
      const s = this.workSessions[i];
      const homeHostId = this.store.resolveBotHomeHost(s.hostId, s.bot, getSnapshots);
      const bid = s.bot?.botId;
      const canOpenBot = bid !== undefined && bid.length > 0 && this.store.hasPairedHost(homeHostId);
      const bot = canOpenBot && bid !== undefined ? this.store.botById(homeHostId, bid) : undefined;
      items.push({ session: s, homeHostId, bot, canOpenBot });
    }
    return items;
  }

  private workItemKey(item: ResolvedProjectBotWork): string {
    const botKey = item.bot !== undefined
      ? `${item.bot.id}:${item.bot.updatedAt}:${botFaceKey(item.bot)}:${this.store.botAvatarUrl(item.homeHostId, item.bot.id)}`
      : '';
    return `pbw-${item.session.id}-${item.session.updatedAt}-${item.session.phase}-${item.homeHostId}-${item.canOpenBot ? 1 : 0}-${botKey}`;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 10 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row({ space: 8 }) {
          Column({ space: 1 }) {
            Text(botV2Strings(this.lang).activeBots)
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.projectName)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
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
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        Scroll() {
          Column({ space: 9 }) {
            ForEach(this.resolvedWorkItems(), (item: ResolvedProjectBotWork) => {
              Column({ space: 9 }) {
                Row({ space: 10 }) {
                  if (item.bot !== undefined) {
                    BotAvatarView({
                      avatar: item.bot.avatar,
                      avatarSize: 34,
                      status: item.session.phase === 'needs_you' ? 'needs_you' : 'running',
                      fallbackName: item.bot.name,
                      botHostId: item.homeHostId,
                      botId: item.bot.id,
                      botUpdatedAt: item.bot.updatedAt,
                      customImageUrl: this.store.botAvatarUrl(item.homeHostId, item.bot.id),
                      palette: this.palette,
                      isDark: this.isDark,
                      listItem: true,
                      reduceMotion: this.store.reduceMotion,
                    });
                  } else {
                    YuyuIcon({ icon: 'bot', iconSize: 20, tint: this.palette.ink2 });
                  }

                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(item.bot?.name ?? item.session.bot?.botName ?? 'Bot')
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1);
                      if (item.session.phase === 'running') {
                        TurnDots({ phase: 'chase', color: this.palette.online, dotGridSize: 10, reduceMotion: this.store.reduceMotion });
                      } else if (item.session.phase === 'needs_you') {
                        Text(botV2Strings(this.lang).waitingForYou)
                          .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.att)
                          .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                          .backgroundColor(this.palette.attTint)
                          .borderRadius(999)
                          .maxLines(1);
                      }
                      Blank();
                      Text(relativeTimeText(item.session.updatedAt, this.lang))
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%');

                    Text(item.session.title)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%');

                Row({ space: 8 }) {
                  Button(botV2Strings(this.lang).openWorkSession, { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(36)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(10)
                    .onClick((): void => {
                      this.onDismiss();
                      this.onOpenSession(item.session.id);
                    });

                  if (item.canOpenBot) {
                    Button(
                      botV2Strings(this.lang).openNamedBotAction.replace('{name}', item.bot?.name ?? item.session.bot?.botName ?? 'Bot'),
                      { type: ButtonType.Normal },
                    )
                      .layoutWeight(1)
                      .height(36)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .backgroundColor(this.palette.card)
                      .border({ width: 0.5, color: this.palette.line })
                      .borderRadius(10)
                      .onClick((): void => {
                        const bid = item.session.bot!.botId;
                        const hid = item.homeHostId;
                        this.onDismiss();
                        this.onOpenBot(hid, bid);
                      });
                  }
                }
                .width('100%');
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.subtle)
              .borderRadius(14);
            }, (item: ResolvedProjectBotWork): string => this.workItemKey(item));

            Text(homeNewSessionStrings(this.lang).botWorkReadOnlyNote)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .padding({ left: 4, right: 4, top: 2 });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 440 });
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
