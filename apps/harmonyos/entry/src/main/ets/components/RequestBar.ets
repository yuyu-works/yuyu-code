// Global floating Liquid Glass fox-orange-ringed RequestBar mounted above the bottom tab bar
// across every tab root whenever >=1 request awaits input across any paired computer,
// ported 1:1 from Kettu for iOS RequestBar.swift and NeedParts.swift.

import type { BotView, TaskStepSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { NeedItem } from '../state/RequestStore';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import { formatCount } from '../state/CountWords';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { BotAvatarView } from './BotAvatarView';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { AskDot } from './ProjectIconMark';
import { needItemSummary } from './RequestCopy';
import { TaskMark } from './TaskRing';

/** Renders the leading source mark for a NeedItem (Bot origami avatar, TaskMark, or AgentBubble). */
@Component
export struct NeedSourceMark {
  @ObjectLink store: AppStore;
  @Prop item: NeedItem;
  @Prop markSize: number = 30;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop showAskDot: boolean = false;
  @Prop ringColor: string = '';

  private matchedBot(): BotView | undefined {
    if (this.item.botId === undefined) return undefined;
    const homeId = this.item.botHomeHostId ?? this.item.hostId;
    if (!this.store.hasPairedHost(homeId)) return undefined;
    return this.store.botById(homeId, this.item.botId);
  }

  private taskStatesKey(): string {
    const steps: TaskStepSummary[] = this.item.task?.steps ?? [];
    return steps.map((st: TaskStepSummary): string => st.state).join(',');
  }

  private botAvatarUrl(): string {
    const bot = this.matchedBot();
    if (bot === undefined) return '';
    return this.store.botAvatarUrl(bot.hostId, bot.id);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.matchedBot() !== undefined) {
        BotAvatarView({
          avatar: this.matchedBot()!.avatar,
          avatarSize: this.markSize,
          status: 'needs_you',
          fallbackName: this.matchedBot()!.name,
          ground: this.ringColor.length > 0 ? this.ringColor : this.palette.card,
          botHostId: this.matchedBot()!.hostId,
          botId: this.matchedBot()!.id,
          botUpdatedAt: this.matchedBot()!.updatedAt,
          customImageUrl: this.botAvatarUrl(),
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
        });
      } else if (this.item.kind === 'task' && this.item.task !== undefined) {
        TaskMark({
          statesKey: this.taskStatesKey(),
          ended: false,
          bubbleSize: this.markSize,
          bubbleColor: this.palette.subtle,
          okColor: this.palette.ok,
          foxColor: this.palette.attDot,
          amberColor: this.palette.warning,
          dangerColor: this.palette.danger,
          trackColor: this.palette.line,
          offColor: this.palette.subtle,
          reduceMotion: this.store.reduceMotion,
        });
      } else if (this.item.kind === 'routine_run') {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'routines', iconSize: Math.round(this.markSize * 0.56), tint: this.palette.fox });
        }
        .width(this.markSize)
        .height(this.markSize)
        .borderRadius(this.markSize / 2)
        .backgroundColor(this.palette.attTint);
      } else {
        AgentBubble({
          agentId: this.item.session?.agentId ?? (this.item.agentIds[0] ?? ''),
          agentName: this.item.session?.agentName ?? this.item.title,
          isDark: this.isDark,
          bubbleColor: this.palette.subtle,
          ink: this.palette.ink,
          bubbleSize: this.markSize,
        });
      }

      if (this.showAskDot) {
        AskDot({
          dotSize: 9,
          ringColor: this.ringColor.length > 0 ? this.ringColor : this.palette.card,
          palette: this.palette,
          reduceMotion: this.store.reduceMotion,
        })
          .position({ x: this.markSize - 7, y: -2 });
      }
    }
    .width(this.markSize)
    .height(this.markSize);
  }
}

@Component
export struct RequestBar {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenSheet: () => void = () => {};

  aboutToAppear(): void {
    this.store.refreshPendingAsks();
  }

  aboutToDisappear(): void {
    this.store.setRequestBarHeight(0);
  }

  private items(): NeedItem[] {
    return this.store.globalNeedItems();
  }

  private singleOutsideFilter(item: NeedItem): boolean {
    return this.store.selectedHostId !== null && this.store.selectedHostId !== item.hostId;
  }

  private singleDisplayName(item: NeedItem): string {
    if (item.botName !== undefined && item.botName.length > 0) {
      return `${item.botName} · ${item.title}`;
    }
    return item.title;
  }

  private singleSummary(item: NeedItem): string {
    const askState = item.sessionId !== undefined ? this.store.pendingAsksBySession[item.sessionId] : undefined;
    const taskView = item.task !== undefined ? this.store.taskViewFor(item.hostId, item.task.id) : undefined;
    return needItemSummary(item, askState, taskView, this.lang);
  }

  private joinedNames(list: NeedItem[]): string {
    const names: string[] = [];
    const limit = Math.min(list.length, 4);
    for (let i = 0; i < limit; i++) {
      const it = list[i];
      const label = it.botName !== undefined && it.botName.length > 0 ? it.botName : it.title;
      if (label.length > 0 && !names.includes(label)) names.push(label);
    }
    const sep = this.lang === 'zh-CN' ? '、' : ', ';
    return names.join(sep);
  }

  private previewSlice(list: NeedItem[]): NeedItem[] {
    return list.slice(0, 3);
  }

  build() {
    if (this.items().length > 0) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.items().length === 1) {
          Repeat<NeedItem>(this.items()).each((row: RepeatItem<NeedItem>) => {
            Row({ space: 10 }) {
              NeedSourceMark({
                store: this.store,
                item: row.item,
                markSize: 32,
                palette: this.palette,
                isDark: this.isDark,
                showAskDot: true,
                ringColor: this.palette.card,
              });

              Column({ space: 2 }) {
                Row({ space: 6 }) {
                  Text(this.singleDisplayName(row.item))
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);

                  if (this.singleOutsideFilter(row.item)) {
                    Row({ space: 3 }) {
                      HostIcon({
                        platform: row.item.hostPlatform,
                        iconSize: 11,
                        tint: this.palette.ink3,
                      });
                      Text(row.item.hostName)
                        .fontSize(scaledFont(11, this.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1);
                    }
                    .alignItems(VerticalAlign.Center);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                Text(this.singleSummary(row.item))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.att)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%');
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              YuyuIcon({ icon: 'chevron-up', iconSize: 15, tint: this.palette.att });
            }
            .width('100%')
            .padding({ left: 12, right: 14, top: 10, bottom: 10 })
            .alignItems(VerticalAlign.Center);
          }).key((item: NeedItem): string => item.id);
        } else {
          Row({ space: 10 }) {
            // Up to 3 overlapping source marks + fox-orange AskDot
            Stack({ alignContent: Alignment.Start }) {
              ForEach(this.previewSlice(this.items()), (item: NeedItem, idx: number) => {
                Stack({ alignContent: Alignment.Center }) {
                  NeedSourceMark({
                    store: this.store,
                    item,
                    markSize: 28,
                    palette: this.palette,
                    isDark: this.isDark,
                    showAskDot: false,
                    ringColor: this.palette.card,
                  });
                }
                .width(30)
                .height(30)
                .borderRadius(15)
                .border({ width: 1.5, color: this.palette.card })
                .margin({ left: idx * 16 });
              }, (item: NeedItem): string => item.id);

              AskDot({
                dotSize: 9,
                ringColor: this.palette.card,
                palette: this.palette,
                reduceMotion: this.store.reduceMotion,
              })
                .position({ x: (this.previewSlice(this.items()).length - 1) * 16 + 22, y: -1 });
            }
            .width((this.previewSlice(this.items()).length - 1) * 16 + 32)
            .height(30);

            Column({ space: 2 }) {
              Text(formatCount(this.items().length, projectStrings(this.lang).needsYouCount, projectStrings(this.lang).needYouCount))
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .maxLines(1);
              Text(this.joinedNames(this.items()))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            YuyuIcon({ icon: 'chevron-up', iconSize: 15, tint: this.palette.att });
          }
          .width('100%')
          .padding({ left: 12, right: 14, top: 10, bottom: 10 })
          .alignItems(VerticalAlign.Center);
        }
      }
      .width('100%')
      .borderRadius(22)
      .clip(true)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: 1, color: this.palette.attRing })
      .shadow({ radius: 16, color: this.isDark ? '#4D000000' : '#1F000000', offsetY: 5 })
      .onAreaChange((_oldVal: Area, newVal: Area): void => {
        const h = typeof newVal.height === 'number' ? newVal.height : 0;
        this.store.setRequestBarHeight(h + 10);
      })
      .onClick((): void => {
        this.store.refreshPendingAsks();
        this.onOpenSheet();
      });
    } else {
      Column()
        .width(0)
        .height(0)
        .onAppear((): void => {
          this.store.setRequestBarHeight(0);
        });
    }
  }
}
