// Full searchable & filterable Bot Work Record page —
// 1:1 port of Kettu for iOS BotWorkRecordView in BotSpaceAndRecordViews.swift.
// Groups retried attempts via groupBotRequestAttempts and opens BotTaskDetailSheet with earlier attempts.

import {
  groupBotRequestAttempts,
  groupDoneBotRequestsByChat,
  groupDoneBotRequestsByDay,
} from '@yuyu/kit';
import type {
  BotDoneChatSection,
  BotDoneDaySection,
  BotGroupedAttempts,
  BotRequest,
  BotResolvedChatInfo,
  BotView,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatBotCount } from '../state/BotCountText';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import {
  botV2Strings,
  doneDayTitleText,
  relativeTimeText,
  requestEndTs,
  resolveDoneChatOrigin,
} from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotSourceBadge } from '../components/BotBadges';
import { BotTaskDetailSheet } from '../components/BotTasksView';
import { BotDetailEmptyStage } from '../components/BotV2Parts';
import { YuyuIcon } from '../components/YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { botWorkMetaText, botWorkStatusBadge } from '../yuyu/YuyuBotStatus';
import { BackArrow } from '../components/BackStep';

type RecordSourceFilter = 'all' | 'you' | 'channel' | 'webhook' | 'routine' | 'handoff';
type RecordResultFilter = 'all' | 'delivered' | 'not_done' | 'active';
type RecordGroupMode = 'day' | 'chat';

@Component
export struct BotWorkRecordPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;

  @State query: string = '';
  @State sourceFilter: RecordSourceFilter = 'all';
  @State resultFilter: RecordResultFilter = 'all';
  @State groupMode: RecordGroupMode = 'day';
  @State inspectingRequest: BotRequest | null = null;

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private liveBot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private grouped(): BotGroupedAttempts {
    return groupBotRequestAttempts(this.store.requestsForBot(this.hostId, this.botId));
  }

  private matchesFilters(req: BotRequest): boolean {
    if (this.sourceFilter === 'you') {
      if (req.source.kind !== 'main' && req.source.kind !== 'ui' && req.source.kind !== 'mention') return false;
    } else if (this.sourceFilter === 'channel') {
      if (req.source.kind !== 'channel') return false;
    } else if (this.sourceFilter === 'webhook') {
      if (req.source.kind !== 'webhook') return false;
    } else if (this.sourceFilter === 'routine') {
      if (req.source.kind !== 'routine') return false;
    } else if (this.sourceFilter === 'handoff') {
      if (req.source.kind !== 'handoff') return false;
    }

    if (this.resultFilter === 'delivered') {
      if (req.status !== 'delivered') return false;
    } else if (this.resultFilter === 'not_done') {
      if (req.status !== 'failed' && req.status !== 'cancelled' && req.status !== 'expired' &&
        req.status !== 'approval_timeout') return false;
    } else if (this.resultFilter === 'active') {
      if (req.status !== 'running' && req.status !== 'queued' && req.status !== 'received' &&
        req.status !== 'waiting_user' && req.status !== 'waiting_host') return false;
    }

    const q = this.query.trim().toLowerCase();
    if (q.length === 0) return true;
    return req.title.toLowerCase().includes(q) ||
      req.projectName.toLowerCase().includes(q) ||
      req.targetHostName.toLowerCase().includes(q) ||
      req.prompt.toLowerCase().includes(q) ||
      (req.summary ?? '').toLowerCase().includes(q);
  }

  private filteredRows(): BotRequest[] {
    return this.grouped().rows.filter((r: BotRequest): boolean => this.matchesFilters(r));
  }

  private daySections(): BotDoneDaySection[] {
    return groupDoneBotRequestsByDay(this.filteredRows());
  }

  private chatSections(): BotDoneChatSection[] {
    const bot = this.liveBot();
    if (bot === undefined) return [];
    return groupDoneBotRequestsByChat(this.filteredRows(), (req: BotRequest): BotResolvedChatInfo => {
      return resolveDoneChatOrigin(
        req,
        bot,
        (sid: string): string | undefined => this.store.findSession(`${this.hostId}/${sid}`)?.title,
        this.lang(),
      );
    });
  }

  private earlierFor(req: BotRequest): BotRequest[] {
    return this.grouped().earlier[req.id] ?? [];
  }

  @Builder
  private WorkRowCard(req: BotRequest) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Row({ space: 6 }) {
          if (req.source.kind !== 'main' && req.source.kind !== 'ui') {
            BotSourceBadge({
              kind: req.source.kind,
              label: req.source.channelShortLabel ?? req.source.channelTitle ?? '',
              compact: true,
              palette: this.palette,
              lang: this.lang(),
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Text(req.title.length > 0 ? req.title : req.projectName)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%');

        Row({ space: 6 }) {
          Text(botWorkMetaText([req.projectName, req.targetHostName, relativeTimeText(requestEndTs(req), this.lang())]))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.earlierFor(req).length > 0) {
            Text(formatBotCount(
              this.earlierFor(req).length,
              botV2Strings(this.lang()).retryCount,
              botV2Strings(this.lang()).retriesCount,
            ))
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%');
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Text(botWorkStatusBadge(req.status, this.palette, this.lang(), req).text)
        .fontSize(scaledFont(10.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(botWorkStatusBadge(req.status, this.palette, this.lang(), req).ink)
        .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
        .backgroundColor(botWorkStatusBadge(req.status, this.palette, this.lang(), req).tint)
        .borderRadius(999);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line })
    .onClick((): void => { this.inspectingRequest = req; });
  }

  @Builder
  private SourceChip(val: RecordSourceFilter, label: string) {
    Text(label)
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .fontWeight(this.sourceFilter === val ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(this.sourceFilter === val ? this.palette.primaryInk : this.palette.ink2)
      .padding({ left: 10, right: 10, top: 5, bottom: 5 })
      .backgroundColor(this.sourceFilter === val ? this.palette.primaryBg : this.palette.card)
      .borderRadius(999)
      .border({ width: 0.5, color: this.sourceFilter === val ? this.palette.primaryBg : this.palette.line })
      .onClick((): void => { this.sourceFilter = val; });
  }

  @Builder
  private ResultChip(val: RecordResultFilter, label: string) {
    Text(label)
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .fontWeight(this.resultFilter === val ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(this.resultFilter === val ? this.palette.ink : this.palette.ink3)
      .padding({ left: 9, right: 9, top: 4, bottom: 4 })
      .backgroundColor(this.resultFilter === val ? this.palette.card : Color.Transparent)
      .borderRadius(8)
      .onClick((): void => { this.resultFilter = val; });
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

          Column({ space: 1 }) {
            Text(botV2Strings(this.lang()).workRecord)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.liveBot() !== undefined) {
              Text(this.liveBot()?.name ?? '')
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 });

        // Search & filter bar
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
            TextInput({
              text: this.query,
              placeholder: botV2Strings(this.lang()).searchWorkRecord,
            })
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(Color.Transparent)
              .layoutWeight(1)
              .constraintSize({ minHeight: 38 })
              .padding({ top: 6, bottom: 6 })
              .onChange((val: string): void => { this.query = val; });
            if (this.query.length > 0) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
              }
              .width(24)
              .height(24)
              .responseRegion({ x: -12, y: -12, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(botV2Strings(this.lang()).close)
              .onClick((): void => { this.query = ''; });
            }
          }
          .width('100%')
          .padding({ left: 12, right: 10, top: 4, bottom: 4 })
          .backgroundColor(this.palette.card)
          .borderRadius(12)
          .border({ width: 0.5, color: this.palette.line });

          Scroll() {
            Row({ space: 6 }) {
              this.SourceChip('all', botV2Strings(this.lang()).filterAll);
              this.SourceChip('you', botV2Strings(this.lang()).sourceYou);
              this.SourceChip('channel', botV2Strings(this.lang()).sourceChannel);
              this.SourceChip('webhook', botV2Strings(this.lang()).sourceWebhook);
              this.SourceChip('routine', botV2Strings(this.lang()).sourceRoutine);
              this.SourceChip('handoff', botV2Strings(this.lang()).sourceHandoff);
            }
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%');

          Row({ space: 8 }) {
            Row({ space: 3 }) {
              this.ResultChip('all', botV2Strings(this.lang()).filterAll);
              this.ResultChip('active', botV2Strings(this.lang()).filterActive);
              this.ResultChip('delivered', botV2Strings(this.lang()).filterDone);
              this.ResultChip('not_done', botV2Strings(this.lang()).filterNotDone);
            }
            .padding(3)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10);

            Blank();

            Row({ space: 2 }) {
              Text(botV2Strings(this.lang()).byDay)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(this.groupMode === 'day' ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.groupMode === 'day' ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(this.groupMode === 'day' ? this.palette.card : Color.Transparent)
                .borderRadius(8)
                .onClick((): void => { this.groupMode = 'day'; });
              Text(botV2Strings(this.lang()).byChat)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(this.groupMode === 'chat' ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.groupMode === 'chat' ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(this.groupMode === 'chat' ? this.palette.card : Color.Transparent)
                .borderRadius(8)
                .onClick((): void => { this.groupMode = 'chat'; });
            }
            .padding(2.5)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .padding({ left: 14, right: 14, bottom: 8 });

        List({ space: 8 }) {
          if (this.filteredRows().length === 0) {
            ListItem() {
              BotDetailEmptyStage({
                icon: 'doc',
                title: botV2Strings(this.lang()).noMatchingWork,
                description: botV2Strings(this.lang()).noMatchingWorkBody,
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
          } else if (this.groupMode === 'chat' && this.liveBot() !== undefined) {
            ForEach(this.chatSections(), (sec: BotDoneChatSection) => {
              ListItem() {
                Column({ space: 6 }) {
                  Text(sec.title)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4, top: 6 })
                    .width('100%');
                  ForEach(sec.requests, (req: BotRequest) => {
                    this.WorkRowCard(req);
                  }, (req: BotRequest): string => `wrc-${req.id}-${req.updatedAt}`);
                }
                .width('100%');
              }
            }, (sec: BotDoneChatSection): string => `wrs-c-${sec.id}-${sec.requests.length}`);
          } else {
            ForEach(this.daySections(), (sec: BotDoneDaySection) => {
              ListItem() {
                Column({ space: 6 }) {
                  Text(doneDayTitleText(sec.dayStartMs, this.lang()))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4, top: 6 })
                    .width('100%');
                  ForEach(sec.requests, (req: BotRequest) => {
                    this.WorkRowCard(req);
                  }, (req: BotRequest): string => `wrd-${req.id}-${req.updatedAt}`);
                }
                .width('100%');
              }
            }, (sec: BotDoneDaySection): string => `wrs-d-${sec.dayStartMs}-${sec.requests.length}`);
          }

          ListItem() {
            Column().height(24 + this.bottomInset);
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

      if (this.inspectingRequest !== null) {
        BotTaskDetailSheet({
          store: this.store,
          hostId: this.hostId,
          request: this.inspectingRequest,
          earlierAttempts: this.earlierFor(this.inspectingRequest),
          online: this.store.isHostConnected(this.hostId),
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.inspectingRequest = null; },
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, this.hostId);
          },
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
