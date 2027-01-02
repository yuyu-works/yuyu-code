// Blocking requests stay separate from the per-computer sender threads.
import { TEAM_INSTANCES } from '@yuyu/kit';
import type { HostSummary, InboxSenderThread, TeamDeskState } from '@yuyu/kit';
import { GlassButton } from '../../components/GlassParts';
import {
  buildUnifiedReviewItems, hostDisplayNameOf, inboxBotSenderName, inboxMessageReviewKey, reviewItemRevision,
  reviewItemSubtitle, reviewItemTagLabel, reviewItemTitle, reviewItemTone,
} from '../../components/OverviewReviewTypes';
import type { UnifiedReviewItem } from '../../components/OverviewReviewTypes';
import { TeamWaitingCard } from '../../components/TeamOverviewParts';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { TEAM_STATE_KEY } from '../../state/TeamState';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import { formatRelativeTimestamp } from '../../theme/WorkflowStrings';
import { overviewStrings } from '../../theme/OverviewStrings';
import type { ThemePalette } from '../../theme/Palette';
import { projectStrings } from '../../theme/ProjectStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { teamOverviewRows } from '../YuyuTeamViewText';
import type { TeamOverviewRow } from '../YuyuTeamViewText';
import { homeWaitingCount } from '../YuyuWaitingText';
import { inboxRowDetail, inboxThreadRevision, needKey, needView, sameNeedView } from './YuyuNeedModel';
import type { NeedHost, NeedNotice, NeedRead, NeedReview, NeedView } from './YuyuNeedModel';
import { needWords } from './YuyuNeedText';

@Component
export struct YuyuNeedPage {
  @ObjectLink @Watch('update') store: AppStore;
  @StorageLink(TEAM_STATE_KEY) @Watch('update') teamState: TeamDeskState | null = null;
  @Prop @Watch('update') readings: NeedRead[] = [];
  @Prop @Watch('dismissMenu') actionGeneration: number = 0;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop @Watch('visibilityChanged') pageVisible: boolean = true;
  @Prop palette: ThemePalette;
  @Prop isWide: boolean = false;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop selectedHost: string = '';
  @Prop selectedItem: string = '';
  onRefresh: () => void = () => {};
  onRetry: (hostId: string) => void = () => {};
  onOpenTeam: (teamId: string, requestId: string) => void = () => {};
  onOpen: (row: NeedReview) => void = () => {};
  onMarkAllRead: (ids: string[]) => void = () => {};
  onThreadAction: (thread: InboxSenderThread, action: string) => void = () => {};

  @State private view: NeedView = needView({
    hosts: [], hostsUnread: true, readings: [], teams: [], reviews: [], done: [], pending: {},
  });
  @State private menuKey: string = '';
  private dirty: boolean = false;

  aboutToAppear(): void {
    this.update();
  }

  private dismissMenu(): void {
    this.menuKey = '';
  }

  private visibilityChanged(): void {
    if (this.pageVisible && this.dirty) this.update();
  }

  private hostsUnread(): boolean {
    return this.store.hostsUnread || this.store.unreadableHostIds.length > 0;
  }

  private review(item: UnifiedReviewItem): NeedReview {
    const need = item.needItem;
    const detail = [reviewItemSubtitle(item, true), formatRelativeTimestamp(item.askedAt, this.language)];
    return {
      hostId: item.hostId, key: item.key, kind: item.kind, title: reviewItemTitle(item, this.language),
      detail: detail.filter(s => !!s).join(' · '), at: item.askedAt, need,
      revision: reviewItemRevision(item, this.language), unread: false, status: reviewItemTagLabel(item, this.language),
      danger: reviewItemTone(item) === 'danger',
    };
  }

  private message(thread: InboxSenderThread): NeedReview {
    const latest = inboxRowDetail(thread) ?? thread.latest;
    const w = needWords(this.language);
    const unread = thread.allItems.some(m => m.unread);
    const sender = inboxBotSenderName(this.store, thread.hostId, latest, thread.sender) ||
      latest.taskTitle || latest.agentName || latest.agentId || '';
    const name = hostDisplayNameOf(this.store, thread.hostId);
    const time = formatRelativeTimestamp(latest.done?.at ?? latest.createdAt, this.language);
    const status = thread.isMuted ? w.muted : (thread.hasWaitingHandOff ? w.waiting : (unread ? w.unread : ''));
    return {
      hostId: thread.hostId, key: inboxMessageReviewKey(thread.hostId, latest.id), kind: 'message',
      title: latest.title, detail: [sender, name, time].filter(s => !!s).join(' · '),
      at: latest.createdAt, revision: inboxThreadRevision(thread), unread, thread,
      messageId: latest.id, status, danger: !thread.isMuted && latest.kind === 'failed' && latest.unread,
    };
  }

  private read(): NeedView {
    const reviews = buildUnifiedReviewItems(this.store, null).map(item => this.review(item));
    for (const thread of this.store.inboxThreads()) reviews.push(this.message(thread));
    return needView({
      hosts: this.store.hosts.map((host: HostSummary): NeedHost => ({
        id: host.id, name: host.name, online: this.store.isHostConnected(host.id),
        loaded: this.store.agentInboxState.loadedHosts[host.id] === true,
      })),
      readings: this.readings, hostsUnread: this.hostsUnread(),
      teams: (TEAM_INSTANCES || this.teamState?.hosted) ? teamOverviewRows(this.teamState, this.language) : [],
      pending: this.store.pendingAsksBySession, reviews, done: this.store.overviewResolvedRecords,
    });
  }

  private update(): void {
    if (!this.pageVisible) {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    const next = this.read();
    if (!sameNeedView(this.view, next)) this.view = next;
  }

  private note(row: NeedNotice): string {
    const s = projectStrings(this.language);
    const label = row.state === 'offline' ? s.offline :
      (row.state === 'reading' ? s.readingDots : needWords(this.language).failed);
    return row.host.name + ' · ' + label;
  }

  private title(): string {
    const n = this.view.waiting.length + this.view.teams.length;
    return n > 0 ? homeWaitingCount(this.language, n) : needWords(this.language).inbox;
  }

  private selected(row: NeedReview): boolean {
    if (!this.isWide || this.selectedHost !== row.hostId) return false;
    return row.key === this.selectedItem || row.thread?.allItems.some(item =>
      inboxMessageReviewKey(row.hostId, item.id) === this.selectedItem) === true;
  }

  private spoken(row: NeedReview): string {
    const unread = needWords(this.language).unread;
    const state = row.unread && row.status !== unread ? unread : '';
    return [row.title, row.detail, row.status ?? '', state].filter(value => !!value).join(', ');
  }

  private act(thread: InboxSenderThread, action: string): void {
    this.dismissMenu();
    this.onThreadAction(thread, action);
  }

  private markVisible(ids: string[]): () => void {
    const shown = ids.slice();
    return (): void => this.onMarkAllRead(shown);
  }

  @Builder
  private Action(label: string, action: () => void) {
    Text(label).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink).padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .constraintSize({ minHeight: BarSize.button }).margin({ right: 6, bottom: 4 })
      .backgroundColor(this.palette.subtle).borderRadius(12)
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(action);
  }

  @Builder
  private Actions(thread: InboxSenderThread, unread: boolean) {
    Flex({ wrap: FlexWrap.Wrap }) {
      this.Action(unread ? needWords(this.language).markRead : needWords(this.language).markUnread,
        (): void => this.act(thread, unread ? 'read' : 'unread'));
      if (thread.supportsSenderActions) {
        this.Action(thread.isMuted ? needWords(this.language).unmute : needWords(this.language).mute,
          (): void => this.act(thread, thread.isMuted ? 'unmute' : 'mute'));
        this.Action(needWords(this.language).remove, (): void => this.act(thread, 'remove'));
      }
    }
    .width('100%');
  }

  @Builder
  private Line(row: NeedReview) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 5 }) {
          if (row.status) {
            Text(row.status).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.ink)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 }).borderRadius(8)
              .backgroundColor(row.danger ? this.palette.dangerTint : this.palette.controlTint);
          }
          Text(row.title).fontSize(scaledFont(TypeSize.row, this.textSizeIndex)).fontColor(this.palette.ink)
            .fontWeight(row.unread ? FontWeight.Bold : FontWeight.Medium).wordBreak(WordBreak.BREAK_WORD)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(row.detail).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink2);
        }
        .alignItems(HorizontalAlign.Start).layoutWeight(1).accessibilityGroup(true)
        .constraintSize({ minHeight: BarSize.button }).accessibilitySelected(this.selected(row))
        .accessibilityText(this.spoken(row))
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onOpen(row));
        if (row.thread && this.store.isHostConnected(row.hostId)) {
          GlassButton({ icon: 'more', label: stringsFor(this.language).ovMore, palette: this.palette,
            isDark: this.isDark, onTap: (): void => {
              this.menuKey = this.menuKey === needKey(row) ? '' : needKey(row);
            } });
        } else {
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }
      }
      .width('100%');
      if (row.thread && this.menuKey === needKey(row) && this.store.isHostConnected(row.hostId)) {
        this.Actions(row.thread, row.unread);
      }
    }
    .width('100%').padding(BarSize.edge).alignItems(HorizontalAlign.Start)
    .backgroundColor(this.selected(row) ? this.palette.controlTint : this.palette.card)
    .borderRadius(DrawerSize.groupRadius);
  }

  @Builder
  private Sections() {
    if (this.view.teams.length || this.view.waiting.length) {
      Text(needWords(this.language).waiting).fontSize(scaledFont(TypeSize.title, this.textSizeIndex))
        .fontColor(this.palette.ink2).fontWeight(FontWeight.Medium);
      ForEach(this.view.teams, (row: TeamOverviewRow) => {
        TeamWaitingCard({ row: row, palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
          onOpen: (): void => this.onOpenTeam(row.teamId, row.requestId) });
      }, (row: TeamOverviewRow): string => `${row.teamId}\u0001${row.requestId}\u0001${row.kind}\u0001${row.isMine ? '1' : '0'}\u0001${row.askedAt}\u0001${row.person.length}:${row.person}\u0001${row.title.length}:${row.title}\u0001${row.detail}`);
      ForEach(this.view.waiting, (row: NeedReview) => {
        this.Line(row);
      }, (row: NeedReview): string => `${needKey(row)}\u0001${row.revision}\u0001${row.detail}`);
    }
    if (this.view.messages.length) {
      Text(needWords(this.language).reminders).fontSize(scaledFont(TypeSize.title, this.textSizeIndex))
        .fontColor(this.palette.ink2).fontWeight(FontWeight.Medium).margin({ top: 6 });
      ForEach(this.view.messages, (row: NeedReview) => {
        this.Line(row);
      }, (row: NeedReview): string => `${needKey(row)}\u0001${row.revision}\u0001${row.detail}\u0001${this.actionGeneration}`);
    }
  }

  build() {
    Scroll() {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          Text(this.title()).maxFontSize(scaledFont(TypeSize.title, this.textSizeIndex))
            .minFontSize(Math.min(16, scaledFont(TypeSize.title, this.textSizeIndex))).maxLines(2)
            .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).fontColor(this.palette.ink)
            .fontWeight(FontWeight.Bold).layoutWeight(1);
          GlassButton({ icon: 'refresh', label: overviewStrings(this.language).menuRefresh, palette: this.palette,
            isDark: this.isDark, onTap: this.onRefresh });
        }
        .width('100%');
        if (this.view.unreadHosts.length > 0) {
          Text(projectStrings(this.language).markAllAsRead)
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink)
            .padding(10).backgroundColor(this.palette.controlTint).borderRadius(12)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .constraintSize({ minHeight: BarSize.button }).onClick(this.markVisible(this.view.unreadHosts));
        }
        if (this.hostsUnread()) {
          Text(needWords(this.language).failed).fontColor(this.palette.ink2)
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
        }
        ForEach(this.view.notes, (note: NeedNotice) => {
          Text(this.note(note)).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
            .fontColor(this.palette.ink2).padding(10).backgroundColor(this.palette.subtle).borderRadius(12)
            .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
            .accessibilityRole(note.state === 'failed' ? AccessibilityRoleType.BUTTON : AccessibilityRoleType.TEXT)
            .enabled(note.state === 'failed').onClick((): void => this.onRetry(note.host.id));
        }, (note: NeedNotice): string => `${note.host.id}\u0001${this.note(note)}`);
        if (this.view.empty) {
          Column({ space: 10 }) {
            YuyuIcon({ icon: 'check', iconSize: 32, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants');
            Text(needWords(this.language).empty).fontColor(this.palette.ink).textAlign(TextAlign.Center)
              .fontWeight(FontWeight.Medium).fontSize(scaledFont(TypeSize.title, this.textSizeIndex));
            Text(needWords(this.language).explanation).fontColor(this.palette.ink2).textAlign(TextAlign.Center)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
          }
          .width('100%').padding(24).margin({ top: BarSize.top });
        } else {
          ForEach([this.language], (language: string) => {
            this.Sections();
          }, (language: string): string => language);
        }
      }
      .width('100%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
      .padding({ top: this.topInset, bottom: this.bottomInset + 40, left: BarSize.edge, right: BarSize.edge });
    }
    .width('100%').height('100%').scrollBar(BarState.Off).align(Alignment.Top)
    .backgroundColor(this.palette.desk);
  }
}
