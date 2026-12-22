// Global swipeable RequestSheet modal pager allowing every pending request across all computers
// to be answered in-place without leaving the current screen.

import {
  extractLastAgentMessage,
  inboxFilterMatches,
  inboxNeedCategoryOf,
} from '@yuyu/kit';
import type {
  DecisionEntry,
  ElicitationFormValue,
  GenUiStateMap,
  InboxNeedFilter,
  OpenRequest,
  QuestionAnswer,
  TaskViewSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { NeedItem, PendingSessionAskState } from '../state/RequestStore';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import { requestStrings } from '../theme/RequestStrings';
import { routineCopy } from '../theme/RoutineStrings';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BotChannelReplyCard, BotDeliveryCard, BotWorkRequestCard } from './BotThreadCardsV2';
import { DecisionCompareSheet } from './DecisionCards';
import { ElicitationCard } from './ElicitationCards';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { QuestionCard } from './QuestionCard';
import { NeedSourceMark } from './RequestBar';
import { needItemSummary } from './RequestCopy';
import { RequestDock } from './RequestDock';
import { TurnDots } from './TurnDots';
import { GenUiCard } from './WorkflowGenUiCards';

function formatShortRelativeClock(ts: number, lang: AppLanguage): string {
  if (ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return lang === 'zh-CN' ? '刚刚' : 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return lang === 'zh-CN' ? `${mins} 分钟前` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return lang === 'zh-CN' ? `${hrs} 小时前` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return lang === 'zh-CN' ? `${days} 天前` : `${days}d`;
}

@Component
export struct RequestSheet {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop initialItemId: string = '';
  @Prop scopeHostId: string | null = null;
  @Prop inboxFilter: InboxNeedFilter = 'all';
  @State activeIndex: number = 0;
  /** The item on screen, if any. It stays until the reader moves on, so no other takes its place under a finger. */
  @State shown: NeedItem[] = [];
  @State justSaidExpanded: boolean = false;
  @State compareDecision: DecisionEntry | null = null;
  @State compareInitialOptionId: string = '';
  @State compareHostId: string = '';
  @State compareSessionId: string = '';
  onDismiss: () => void = () => {};
  onOpenItem: (item: NeedItem) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;

  aboutToAppear(): void {
    this.store.refreshPendingAsks();
    const list = this.items();
    if (this.initialItemId.length > 0) {
      const found = list.findIndex((it: NeedItem): boolean => it.id === this.initialItemId);
      if (found >= 0) {
        this.activeIndex = found;
      }
    }
    this.show(this.activeIndex);
  }

  private items(): NeedItem[] {
    const raw = this.scopeHostId !== null
      ? this.store.globalNeedItems([this.scopeHostId])
      : this.store.globalNeedItems();
    if (this.inboxFilter === 'all') return raw;
    return raw.filter((item: NeedItem): boolean =>
      inboxFilterMatches(inboxNeedCategoryOf(item.request, item.session?.needsYouReason), this.inboxFilter));
  }

  private safeIndex(): number {
    const list = this.items();
    if (list.length === 0) return 0;
    const id = this.shown.length > 0 ? this.shown[0].id : '';
    // A session is listed by its requests once they are read.
    const found = list.findIndex((it: NeedItem): boolean => it.id === id || it.id.startsWith(`${id}::`));
    return found >= 0 ? found : Math.max(0, Math.min(this.activeIndex, list.length - 1));
  }

  private current(): NeedItem | undefined {
    return this.items().length > 0 ? this.shown[0] : undefined;
  }

  private show(index: number): void {
    this.activeIndex = index;
    this.shown = this.items().slice(index, index + 1);
    this.justSaidExpanded = false;
    this.ensureJustSaidLoaded();
  }

  private step(delta: number): void {
    const len = this.items().length;
    if (len <= 1) return;
    this.show((this.safeIndex() + delta + len) % len);
  }

  private askStateFor(item: NeedItem): PendingSessionAskState | undefined {
    if (item.sessionId === undefined) return undefined;
    return this.store.pendingAsksBySession[item.sessionId];
  }

  private taskViewFor(item: NeedItem): TaskViewSummary | undefined {
    if (item.task === undefined) return undefined;
    return this.store.taskViewFor(item.hostId, item.task.id);
  }

  private activeRequestOf(item: NeedItem): OpenRequest | undefined {
    if (item.request !== undefined) return item.request;
    const state = this.askStateFor(item);
    if (state !== undefined && state.requests.length > 0) {
      return state.requests[0];
    }
    return undefined;
  }

  private lastAgentMessageFor(item: NeedItem): string {
    if (item.sessionId === undefined) return '';
    const thread = this.store.threads[item.sessionId];
    const outputs = this.store.sessionOutputsFor(item.hostId, item.sessionId);
    return extractLastAgentMessage(thread?.entries, outputs?.reply);
  }

  private ensureJustSaidLoaded(): void {
    const item = this.current();
    if (item === undefined || item.sessionId === undefined || !item.hostOnline) return;
    const req = this.activeRequestOf(item);
    if (req === undefined || req.kind !== 'permission') return;
    if (this.lastAgentMessageFor(item).length > 0) return;
    void this.store.refreshSessionOutputs(item.hostId, item.sessionId, item.session?.updatedAt ?? item.askedAt);
  }

  private justSaidFadeStart(): string {
    return '#00' + this.palette.subtle.substring(1);
  }

  private handleAnswered(item: NeedItem): void {
    const index = this.safeIndex();
    const req = this.activeRequestOf(item);
    if (item.sessionId !== undefined) {
      this.store.markRequestAnsweredOptimistically(item.sessionId, req?.id);
    }
    const remaining = this.items().length;
    if (remaining === 0) {
      this.onDismiss();
    } else {
      this.show(Math.min(index, remaining - 1));
    }
  }

  private jumpLabel(item: NeedItem): string {
    const ps = projectStrings(this.lang);
    if (item.kind === 'bot_work' && item.botName !== undefined && item.botName.length > 0) {
      return ps.openBotName.replace('{name}', item.botName);
    }
    if (item.kind === 'task') {
      return ps.openTask;
    }
    if (item.kind === 'routine_run') {
      return routineCopy(this.lang).openRun;
    }
    return ps.openSession;
  }

  private headerSubtitle(item: NeedItem): string {
    const parts: string[] = [];
    if (item.projectName.length > 0) parts.push(item.projectName);
    if (item.parentTitle !== undefined && item.parentTitle.length > 0) parts.push(item.parentTitle);
    parts.push(item.hostName);
    const clock = formatShortRelativeClock(item.askedAt, this.lang);
    if (clock.length > 0) parts.push(clock);
    return parts.join(' · ');
  }

  @Builder
  private JustSaidBlock(message: string) {
    Column({ space: 4 }) {
      Text(requestStrings(this.lang).itJustSaid)
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);

      Stack({ alignContent: Alignment.Bottom }) {
        Text(message)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .lineHeight(scaledFont(18.5, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(this.justSaidExpanded ? 500 : 3)
          .textOverflow({ overflow: TextOverflow.Clip })
          .width('100%');

        if (!this.justSaidExpanded) {
          Column()
            .width('100%')
            .height(22)
            .hitTestBehavior(HitTestMode.None)
            .linearGradient({
              angle: 180,
              colors: [
                [this.justSaidFadeStart(), 0],
                [this.palette.subtle, 1],
              ],
            });
        }
      }
      .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 9, bottom: 9 })
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .border({ width: 0.5, color: this.palette.lineSubtle })
    .margin({ bottom: 10 })
    .onClick((): void => {
      this.justSaidExpanded = !this.justSaidExpanded;
    });
  }

  @Builder
  private ResolvedRequestBody(item: NeedItem, req: OpenRequest) {
    Column({ space: 0 }) {
      if (!req.answeredInline && item.sessionId !== undefined) {
        RequestDock({
          store: this.store,
          sessionId: item.sessionId,
          hostId: item.hostId,
          hostName: item.hostName,
          agentName: item.session?.agentName ?? '',
          folder: item.folder,
          requests: [req],
          online: item.hostOnline,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          hideReplyInstead: true,
          inSheet: true,
          onAnswered: (): void => this.handleAnswered(item),
          onOpenDecisionCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
            this.compareDecision = decEntry;
            this.compareInitialOptionId = selectedOptionId;
            this.compareHostId = item.hostId;
            this.compareSessionId = item.sessionId ?? '';
          },
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) {
              this.onDismiss();
              this.onOpenArtifactLink(rawUrl, item.hostId);
            }
          },
        });
      } else if (req.kind === 'questions' && req.entry?.question !== undefined && item.sessionId !== undefined) {
        QuestionCard({
          question: req.entry.question,
          agentId: item.session?.agentId ?? '',
          agentName: item.session?.agentName ?? '',
          palette: this.palette,
          strings: stringsFor(this.lang),
          textSizeIndex: this.textSizeIndex,
          online: item.hostOnline,
          isDark: this.isDark,
          onSubmit: async (requestId: string, answers: QuestionAnswer[]): Promise<void> => {
            await this.store.submitQuestion(item.sessionId!, requestId, answers);
            this.handleAnswered(item);
          },
        });
      } else if (req.kind === 'mcp_ask' && req.entry?.permission !== undefined && item.sessionId !== undefined) {
        ElicitationCard({
          request: req.entry.permission,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          online: item.hostOnline,
          isDark: this.isDark,
          onSubmitForm: async (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> => {
            await this.store.submitElicitationForm(item.sessionId!, requestId, values);
            this.handleAnswered(item);
          },
          onRespondOption: async (requestId: string, optionId: string): Promise<void> => {
            await this.store.resolvePermission(item.sessionId!, requestId, optionId);
            this.handleAnswered(item);
          },
        });
      } else if (req.kind === 'bot_channel_reply' && req.entry?.botChannelReply !== undefined) {
        BotChannelReplyCard({
          store: this.store,
          hostId: item.hostId,
          entry: req.entry.botChannelReply,
          online: item.hostOnline,
          palette: this.palette,
          lang: this.lang,
          onAnswered: (): void => this.handleAnswered(item),
        });
      } else if (req.kind === 'bot_work_request' && req.entry?.botWorkRequest !== undefined &&
        item.sessionId !== undefined) {
        BotWorkRequestCard({
          store: this.store,
          hostId: item.hostId,
          sessionId: item.sessionId,
          entry: req.entry.botWorkRequest,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => {
            this.onDismiss();
            this.onOpenSession(fid);
          },
          onAnswered: (): void => this.handleAnswered(item),
        });
      } else if (req.kind === 'bot_delivery' && req.entry?.botDelivery !== undefined) {
        BotDeliveryCard({
          store: this.store,
          hostId: item.hostId,
          entry: req.entry.botDelivery,
          online: item.hostOnline,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => {
            this.onDismiss();
            this.onOpenSession(fid);
          },
          onAnswered: (): void => this.handleAnswered(item),
        });
      } else if (req.kind === 'genui' && req.entry?.genUi !== undefined && item.sessionId !== undefined) {
        GenUiCard({
          entry: req.entry.genUi,
          online: item.hostOnline,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onSaveState: (entryId: string, state: GenUiStateMap): Promise<void> =>
            this.store.genUiSaveState(item.sessionId!, entryId, state),
          onSubmitAction: async (
            entryId: string,
            action: string,
            state: GenUiStateMap,
            label?: string,
            summary?: string,
          ): Promise<void> => {
            await this.store.genUiSubmit(item.sessionId!, entryId, action, state, label, summary);
            this.handleAnswered(item);
          },
          onDismiss: async (entryId: string): Promise<void> => {
            await this.store.genUiDismiss(item.sessionId!, entryId);
            this.handleAnswered(item);
          },
          onPromote: (entryId: string): Promise<string | undefined> =>
            this.store.genUiPromote(item.sessionId!, entryId),
        });
      } else {
        Column({ space: 8 }) {
          Text(needItemSummary(item, this.askStateFor(item), undefined, this.lang))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%')
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.subtle);
        }
        .width('100%');
      }
    }
    .width('100%');
  }

  @Builder
  private NeedBody(item: NeedItem) {
    if (!item.hostOnline) {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'wifi-off', iconSize: 16, tint: this.palette.warning });
          Text(projectStrings(this.lang).requestOfflineHost.replace('{host}', item.hostName))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.subtle);
      }
      .width('100%');
    } else if (item.kind === 'task' && item.task !== undefined) {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'flowchart', iconSize: 16, tint: this.palette.att });
          Text(needItemSummary(item, undefined, this.taskViewFor(item), this.lang))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.subtle);
      }
      .width('100%');
    } else if (this.activeRequestOf(item) !== undefined) {
      Column({ space: 0 }) {
        if (this.activeRequestOf(item)!.kind === 'permission' && this.lastAgentMessageFor(item).length > 0) {
          this.JustSaidBlock(this.lastAgentMessageFor(item));
        }
        this.ResolvedRequestBody(item, this.activeRequestOf(item)!);
      }
      .width('100%');
    } else if (this.askStateFor(item)?.loading === true) {
      Row({ space: 10 }) {
        TurnDots({
          phase: 'chase',
          color: this.palette.attDot,
          dotGridSize: 14,
          reduceMotion: this.store.reduceMotion,
        });
        Text(projectStrings(this.lang).readingRequest)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink2);
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .padding({ top: 24, bottom: 24 });
    } else {
      Column({ space: 8 }) {
        Text(needItemSummary(item, this.askStateFor(item), undefined, this.lang))
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.palette.subtle);
        if (item.sessionId !== undefined && this.askStateFor(item)?.failure !== undefined) {
          Button(projectStrings(this.lang).retry, { type: ButtonType.Normal })
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .height(36)
            .onClick((): void => {
              this.store.refreshPendingAsks([item.sessionId!]);
            });
        }
      }
      .width('100%');
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => this.onDismiss());

      if (this.current() === undefined) {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'check', iconSize: 22, tint: this.palette.ok });
          Text(projectStrings(this.lang).allClear)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        .width('100%')
        .padding({ top: 28, bottom: 36 + this.bottomInset })
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .onAppear((): void => {
          setTimeout((): void => this.onDismiss(), 450);
        });
      } else {
        Column({ space: 0 }) {
          // Handle bar
          Column()
            .width(36)
            .height(4)
            .borderRadius(2)
            .backgroundColor(this.palette.faint)
            .margin({ top: 10, bottom: 10 });

          // Top bar: "Needs you", 1/N pager controls, close button
          Row({ space: 8 }) {
            Text(projectStrings(this.lang).needsYouTitle)
              .fontSize(scaledFont(17, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);

            if (this.items().length > 1) {
              Row({ space: 6 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'chevron-left', iconSize: 13, tint: this.palette.ink2 });
                }
                .width(28)
                .height(28)
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => this.step(-1));

                Text(`${this.safeIndex() + 1} / ${this.items().length}`)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);

                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.ink2 });
                }
                .width(28)
                .height(28)
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => this.step(1));
              }
              .alignItems(VerticalAlign.Center);
            }

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.onDismiss());
          }
          .width('100%')
          .padding({ left: 18, right: 16, bottom: 12 })
          .alignItems(VerticalAlign.Center);

          // NeedHead: source mark, title, project/host/clock subtitle
          Row({ space: 10 }) {
            NeedSourceMark({
              store: this.store,
              item: this.current()!,
              markSize: 34,
              palette: this.palette,
              isDark: this.isDark,
              showAskDot: true,
              ringColor: this.palette.card,
            });
            Column({ space: 2 }) {
              Text(this.current()!.title)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Row({ space: 5 }) {
                HostIcon({
                  platform: this.current()!.hostPlatform,
                  iconSize: 11,
                  tint: this.palette.ink3,
                });
                Text(this.headerSubtitle(this.current()!))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 14 })
          .alignItems(VerticalAlign.Center);

          // Scrollable interactive body
          Scroll() {
            Column() {
              // A builder keeps what it was first given, so each request gets a body of its own.
              ForEach(this.shown, (item: NeedItem) => {
                this.NeedBody(item);
              }, (item: NeedItem): string => `${item.id}\n${this.activeRequestOf(item)?.id ?? ''}`);
            }
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 12 });
          }
          .scrollBar(BarState.Off)
          .constraintSize({ maxHeight: 460 })
          .width('100%');

          // Footer jump action: "Open session" / "Open <Bot>" / "Open task"
          Row() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                Text(this.jumpLabel(this.current()!))
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink2 });
              }
              .alignItems(VerticalAlign.Center);
            }
            .width('100%')
            .height(44)
            .borderRadius(14)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              const target = this.current()!;
              this.onDismiss();
              this.onOpenItem(target);
            });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: 24 + this.bottomInset })
          .border({ width: { top: 0.5 }, color: this.palette.line });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line })
        .shadow({ radius: 28, color: '#33000000', offsetY: -6 })
        .gesture(
          PanGesture({ direction: PanDirection.Horizontal, distance: 32 })
            .onActionEnd((event: GestureEvent): void => {
              if (this.items().length <= 1) return;
              if (event.offsetX < -32) this.step(1);
              else if (event.offsetX > 32) this.step(-1);
            }),
        );
      }

      if (this.compareDecision !== null) {
        DecisionCompareSheet({
          store: this.store,
          hostId: this.compareHostId,
          fullSessionId: this.compareSessionId,
          entry: this.compareDecision,
          initialOptionId: this.compareInitialOptionId,
          online: this.current()?.hostOnline ?? true,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onDismiss: (): void => {
            this.compareDecision = null;
          },
          onAnswered: (): void => {
            const cur = this.current();
            this.compareDecision = null;
            if (cur !== undefined) {
              this.handleAnswered(cur);
            }
          },
        });
      }
    }
    .width('100%')
    .height('100%');
  }
}
