// Rich ProjectBotsAtWorkSheet — 1:1 port of Kettu for iOS ProjectBotsAtWorkSheet in ProjectPage.swift:
// Shows each Bot currently working on this project with live avatar, status, session title,
// "View work session" button, and "Open <Bot>" button.

import type { BotView, SessionSummary } from '@yuyu/kit';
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

  private resolveBot(session: SessionSummary): BotView | undefined {
    const botId = session.bot?.botId;
    if (botId === undefined || botId.length === 0) return undefined;
    const homeHostId = (session.bot?.homeHostId !== undefined && session.bot.homeHostId.length > 0)
      ? session.bot.homeHostId : session.hostId;
    return this.store.botById(homeHostId, botId) ??
      this.store.bots.find((b: BotView): boolean => b.id === botId);
  }

  private resolveHomeHostId(session: SessionSummary): string {
    const h = session.bot?.homeHostId;
    return (h !== undefined && h.length > 0) ? h : session.hostId;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => this.onDismiss());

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
            ForEach(this.workSessions, (s: SessionSummary) => {
              Column({ space: 9 }) {
                Row({ space: 10 }) {
                  if (this.resolveBot(s) !== undefined) {
                    BotAvatarView({
                      avatar: this.resolveBot(s)!.avatar,
                      avatarSize: 34,
                      status: s.phase === 'needs_you' ? 'needs_you' : 'running',
                      fallbackName: this.resolveBot(s)!.name,
                      botHostId: this.resolveHomeHostId(s),
                      botId: this.resolveBot(s)!.id,
                      botUpdatedAt: this.resolveBot(s)!.updatedAt,
                      customImageUrl: this.store.botAvatars[`${this.resolveHomeHostId(s)}/${this.resolveBot(s)!.id}`] ?? '',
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
                      Text(this.resolveBot(s)?.name ?? s.bot?.botName ?? 'Bot')
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1);
                      if (s.phase === 'running') {
                        TurnDots({ phase: 'chase', color: this.palette.online, dotGridSize: 10, reduceMotion: this.store.reduceMotion });
                      } else if (s.phase === 'needs_you') {
                        Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.attDot);
                      }
                      Blank();
                      Text(relativeTimeText(s.updatedAt, this.lang))
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%');

                    Text(s.title)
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
                      this.onOpenSession(s.id);
                    });

                  if (s.bot?.botId !== undefined && s.bot.botId.length > 0) {
                    Button(
                      botV2Strings(this.lang).openNamedBotAction.replace('{name}', this.resolveBot(s)?.name ?? s.bot.botName ?? 'Bot'),
                      { type: ButtonType.Normal },
                    )
                      .layoutWeight(1)
                      .height(36)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .backgroundColor(this.palette.card)
                      .borderRadius(10)
                      .border({ width: 0.5, color: this.palette.line })
                      .onClick((): void => {
                        const bid = s.bot!.botId;
                        const hid = this.resolveHomeHostId(s);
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
            }, (s: SessionSummary): string => `pbw-${s.id}-${s.updatedAt}`);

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
