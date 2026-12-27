import type { HostSummary, OverviewDoneDayGroup, OverviewTab, TeamDeskState } from '@yuyu/kit';
import { GlassButton } from '../../components/GlassParts';
import {
  buildOverviewResolvedEntries, buildPanoramaLiveJobs, buildUnifiedReviewItems,
  reviewItemRevision, reviewItemSubtitle, reviewItemTagLabel, reviewItemTitle,
} from '../../components/OverviewReviewTypes';
import type {
  OverviewResolvedEntry, PanoramaLiveJob, UnifiedReviewItem,
} from '../../components/OverviewReviewTypes';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { needItemSummary } from '../../components/RequestCopy';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import type { NeedItem } from '../../state/RequestStore';
import { TEAM_STATE_KEY } from '../../state/TeamState';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import { fmtOverviewDayHeading, overviewStrings } from '../../theme/OverviewStrings';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { partsWords } from '../YuyuParityText';
import { teamHandledRows, teamOverviewRows, yuyuTeamCopy } from '../YuyuTeamViewText';
import type { TeamOverviewRow } from '../YuyuTeamViewText';
import { homeWaitingCount } from '../YuyuWaitingText';
import { batchIdentity, needKey, needView, sameBatch } from './YuyuNeedModel';
import type {
  NeedDone, NeedHost, NeedJob, NeedLine, NeedNotice, NeedRead, NeedReview, NeedView,
} from './YuyuNeedModel';
import { needWords } from './YuyuNeedText';

export type LegacyOverview = OverviewTab | 'sources' | 'runs';

@Component
export struct YuyuNeedPage {
  @ObjectLink @Watch('update') store: AppStore;
  @StorageLink(TEAM_STATE_KEY) @Watch('update') teamState: TeamDeskState | null = null;
  @Prop @Watch('update') readings: NeedRead[] = [];
  @Prop @Watch('dismissMenu') actionGeneration: number = 0;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isWide: boolean = false;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop reduceMotion: boolean = false;
  @BuilderParam requestCard?: (item: NeedItem) => void;

  onLeave: () => void = () => {};
  onRefresh: () => void = () => {};
  onRetry: (hostId: string) => void = () => {};
  onOpenTeam: (teamId: string, requestId: string) => void = () => {};
  // RequestSheet.initialItemId takes the complete NeedItem id, including the session.
  onOpenRequest: (hostId: string, requestId: string) => void = () => {};
  onBatch: (items: NeedItem[], allow: boolean) => void = () => {};
  onMarkAllRead: (hostIds: string[]) => void = () => {};
  onOpenMessage: (hostId: string, messageId: string) => void = () => {};
  onOpenDelivery: (hostId: string, reviewKey: string) => void = () => {};
  onOpenJob: (hostId: string, jobId: string) => void = () => {};
  onOpenDone: (hostId: string, entryKey: string) => void = () => {};
  onOpenLegacy: (target: LegacyOverview) => void = () => {};

  @State private view: NeedView = needView({
    hosts: [], hostsUnread: true, readings: [], teams: [], reviews: [], jobs: [], done: [], pending: {},
  }, 0);
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };

  aboutToAppear(): void {
    this.update();
  }

  private hostsUnread(): boolean {
    return this.store.hostsUnread || this.store.unreadableHostIds.length > 0;
  }

  private review(item: UnifiedReviewItem): NeedReview {
    const subtitle = reviewItemSubtitle(item, true);
    const tag = reviewItemTagLabel(item, this.language);
    return {
      hostId: item.hostId, key: item.key, kind: item.kind, title: reviewItemTitle(item, this.language),
      detail: subtitle ? tag + ' · ' + subtitle : tag, at: item.askedAt, need: item.needItem,
      revision: reviewItemRevision(item, this.language),
      batchEligible: item.batchEligible, unread: item.unread, messageId: item.inboxItem?.id,
    };
  }

  private job(item: PanoramaLiveJob): NeedJob {
    return {
      hostId: item.hostId, key: item.id, state: item.state, title: item.title,
      detail: [item.hostName, item.projectName, item.stepText].filter((s: string): boolean => !!s).join(' · '),
    };
  }

  private done(item: OverviewResolvedEntry): NeedDone {
    return {
      hostId: item.hostId, key: item.key, kind: item.kind, at: item.at, title: item.title,
      detail: item.teamRow?.detail ?? [item.hostName, item.projectName, item.outcomeLabel]
        .filter((s: string): boolean => !!s).join(' · '),
    };
  }

  private read(): NeedView {
    const now = Date.now();
    const language = this.language;
    const teams = teamOverviewRows(this.teamState, language);
    const handled = teamHandledRows(this.teamState, language);
    // This inbox is global, independently of the computer selected on Home.
    return needView({
      hosts: this.store.hosts.map((host: HostSummary): NeedHost => ({
        id: host.id, name: host.name, online: this.store.isHostConnected(host.id),
        loaded: this.store.agentInboxState.loadedHosts[host.id] === true,
      })),
      readings: this.readings, hostsUnread: this.hostsUnread(), teams, pending: this.store.pendingAsksBySession,
      reviews: buildUnifiedReviewItems(this.store, null, now)
        .map((item: UnifiedReviewItem): NeedReview => this.review(item)),
      jobs: buildPanoramaLiveJobs(this.store, null, language)
        .map((item: PanoramaLiveJob): NeedJob => this.job(item)),
      done: buildOverviewResolvedEntries(this.store, null, language, handled)
        .map((item: OverviewResolvedEntry): NeedDone => this.done(item)),
    }, now);
  }

  private update(): void {
    const next = this.read();
    if (JSON.stringify(next) !== JSON.stringify(this.view)) this.view = next;
  }

  private lineKey(row: NeedLine, state: string = ''): string {
    return JSON.stringify([needKey(row), row.title, row.detail, state]);
  }

  // The outer ForEach retains its first day object. Look up the current children
  // so updating one result does not remount its entire day.
  private dayItems(key: string): NeedDone[] {
    return this.view.days.find((day: OverviewDoneDayGroup<NeedDone>): boolean => day.key === key)?.items ?? [];
  }

  private dismissMenu(): void {
    this.menuOpen = false;
  }

  private requestBatch(keys: string[], allow: boolean, generation: number): void {
    if (generation !== this.actionGeneration) return;
    const current = this.read().batch;
    if (sameBatch(keys, current)) this.onBatch(current, allow);
    else this.update();
  }

  private menu(): PopEntry[] {
    const s = overviewStrings(this.language);
    const w = needWords(this.language);
    const entries: PopEntry[] = [];
    const generation = this.actionGeneration;
    if (this.view.batch.length > 1) {
      const keys = this.view.batch.map(batchIdentity);
      const count = String(keys.length);
      entries.push(PopEntry.row(w.allow.replace('{n}', count), 'check', (): void => this.requestBatch(keys, true, generation)));
      entries.push(PopEntry.row(w.deny.replace('{n}', count), 'close', (): void => this.requestBatch(keys, false, generation)));
    }
    if (this.view.unreadHosts.length) {
      const shown = this.view.unreadHosts.slice();
      entries.push(PopEntry.row(projectStrings(this.language).markAllAsRead, 'check-double', (): void => {
        if (generation !== this.actionGeneration) return;
        const hosts = this.read().unreadHosts.filter(id => shown.includes(id));
        if (hosts.length) this.onMarkAllRead(hosts);
      }));
    }
    if (entries.length) entries.push(PopEntry.line());
    entries.push(PopEntry.row(s.tabReview, 'list', (): void => this.onOpenLegacy('review')));
    entries.push(PopEntry.row(s.tabPanorama, 'overview', (): void => this.onOpenLegacy('panorama')));
    entries.push(PopEntry.row(s.tabResolved, 'history', (): void => this.onOpenLegacy('done')));
    entries.push(PopEntry.row(w.sources, 'filter', (): void => this.onOpenLegacy('sources')));
    entries.push(PopEntry.row(w.runs, 'play', (): void => this.onOpenLegacy('runs')));
    return entries;
  }

  private showMenu(): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('need-stage');
    const button = utils.getRectangleById('need-more');
    if (!stage.size.width || !stage.size.height || !button.size.width || !button.size.height) return;
    this.anchor = {
      id: 'need-more', x: ui.px2vp(button.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height),
      prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  private openReview(row: NeedReview): void {
    if (row.kind === 'message' && row.messageId) this.onOpenMessage(row.hostId, row.messageId);
    else if (row.kind === 'bot_delivery') this.onOpenDelivery(row.hostId, row.key);
    else if (row.need) this.onOpenRequest(row.hostId, row.need.id);
  }

  private note(row: NeedNotice): string {
    const s = projectStrings(this.language);
    const label = row.state === 'offline' ? s.offline :
      (row.state === 'reading' ? s.readingDots : needWords(this.language).failed);
    return row.host.name + ' · ' + label;
  }

  private title(): string {
    const n = this.view.waiting.length + this.view.teams.length;
    if (this.isWide && n > 0) return homeWaitingCount(this.language, n);
    return overviewStrings(this.language).title;
  }

  @Builder
  private Top() {
    Row({ space: BarSize.gap }) {
      GlassButton({ icon: 'back', label: stringsFor(this.language).back, palette: this.palette,
        isDark: this.isDark, onTap: this.onLeave });
      Text(this.title()).fontSize(scaledFont(TypeSize.tabTitle, this.textSizeIndex))
        .fontWeight(FontWeight.Bold).fontColor(this.palette.ink).layoutWeight(1);
      GlassButton({ icon: 'refresh', label: overviewStrings(this.language).menuRefresh, palette: this.palette,
        isDark: this.isDark, onTap: this.onRefresh });
      GlassButton({ icon: 'more', label: stringsFor(this.language).ovMore, palette: this.palette,
        isDark: this.isDark, onTap: (): void => this.showMenu() }).id('need-more');
    }
    .width('100%').constraintSize({ minHeight: BarSize.top });
  }

  @Builder
  private Heading(label: string) {
    Text(label).fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink2).margin({ left: 6, top: 6 });
  }

  @Builder
  private Line(icon: string, title: string, detail: string, unread: boolean, tap: () => void) {
    Row({ space: 12 }) {
      YuyuIcon({ icon: icon, iconSize: 20, tint: this.palette.ink2 });
      Column({ space: 4 }) {
        Text(title).fontSize(scaledFont(TypeSize.row, this.textSizeIndex)).fontColor(this.palette.ink)
          .fontWeight(unread ? FontWeight.Bold : FontWeight.Medium);
        if (detail) {
          Text(detail).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        if (unread) {
          Text(needWords(this.language).unread).fontColor(this.palette.ink2)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).padding(5)
            .backgroundColor(this.palette.controlTint).borderRadius(8);
        }
      }
      .alignItems(HorizontalAlign.Start).layoutWeight(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
    }
    .width('100%').padding(BarSize.edge).constraintSize({ minHeight: BarSize.button })
    .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText(title + ' ' + detail + (unread ? ' ' + needWords(this.language).unread : ''))
    .onClick(tap);
  }

  @Builder
  private RequestPreview(item: NeedItem) {
    Column({ space: 6 }) {
      Text(item.title).fontSize(scaledFont(TypeSize.row, this.textSizeIndex)).fontColor(this.palette.ink);
      Text(needItemSummary(item, item.sessionId ? this.store.pendingAsksBySession[item.sessionId] : undefined,
        item.task ? this.store.taskViewFor(item.hostId, item.task.id) : undefined, this.language))
        .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink2);
      Text(item.hostName).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.ink3);
    }
    .width('100%').padding(BarSize.edge).alignItems(HorizontalAlign.Start);
  }

  @Builder
  private Reviews(messages: boolean) {
    ForEach(messages ? this.view.messages : this.view.waiting, (row: NeedReview) => {
      if (this.isWide && row.need) {
        Column() {
          if (this.requestCard) {
            this.requestCard(row.need);
          } else {
            this.RequestPreview(row.need);
          }
        }
        .width('100%').constraintSize({ minHeight: BarSize.button })
        .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
        .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(row.title + ' ' + row.detail)
        .onClick((): void => this.openReview(row));
      } else {
        this.Line(row.kind === 'message' ? 'chat' : 'bell', row.title, row.detail, row.unread,
          (): void => this.openReview(row));
      }
    }, (row: NeedReview): string => JSON.stringify([
      needKey(row), row.kind, row.revision, row.unread, row.messageId, row.need?.title,
    ]));
  }

  @Builder
  private Jobs(paused: boolean) {
    ForEach(paused ? this.view.paused : this.view.running, (row: NeedJob) => {
      this.Line(row.state === 'running' ? 'play' : 'pause', row.title, row.detail, false,
        (): void => this.onOpenJob(row.hostId, row.key));
    }, (row: NeedJob): string => this.lineKey(row, row.state));
  }

  @Builder
  private Sections() {
    if (this.view.teams.length) {
      this.Heading(yuyuTeamCopy(this.language).overviewGroup);
      ForEach(this.view.teams, (row: TeamOverviewRow) => {
        this.Line('users', row.title, row.detail, false, (): void => this.onOpenTeam(row.teamId, row.requestId));
      }, (row: TeamOverviewRow): string => JSON.stringify([row.teamId, row.requestId, row.title, row.detail]));
    }
    if (this.view.waiting.length) {
      this.Heading(projectStrings(this.language).needsYouTitle);
      this.Reviews(false);
    }
    if (this.view.messages.length) {
      this.Heading(needWords(this.language).look);
      this.Reviews(true);
    }
    if (this.view.running.length) {
      this.Heading(sessionStrings(this.language).working);
      this.Jobs(false);
    }
    if (this.view.paused.length) {
      this.Heading(overviewStrings(this.language).liveStatusPaused);
      this.Jobs(true);
    }
    ForEach(this.view.days, (day: OverviewDoneDayGroup<NeedDone>) => {
      this.Heading(fmtOverviewDayHeading(day.kind, day.dayStartMs, this.language));
      ForEach(this.dayItems(day.key), (row: NeedDone) => {
        this.Line('check', row.title, row.detail, false, (): void => this.onOpenDone(row.hostId, row.key));
      }, (row: NeedDone): string => this.lineKey(row));
    }, (day: OverviewDoneDayGroup<NeedDone>): string => day.key);
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Scroll() {
        Column({ space: 10 }) {
          this.Top();
          if (this.hostsUnread()) {
            Text(needWords(this.language).failed).fontColor(this.palette.ink2)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
          }
          ForEach(this.view.notes, (note: NeedNotice) => {
            Text(this.note(note)).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
              .fontColor(this.palette.ink2).padding(10).backgroundColor(this.palette.controlTint).borderRadius(12)
              .enabled(note.state === 'failed').onClick((): void => this.onRetry(note.host.id));
          }, (note: NeedNotice): string => JSON.stringify([note.host.id, this.note(note)]));
          if (this.view.empty) {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'check', iconSize: 32, tint: this.palette.ink2 });
              Text(needWords(this.language).empty).fontColor(this.palette.ink).textAlign(TextAlign.Center)
                .fontWeight(FontWeight.Medium).fontSize(scaledFont(TypeSize.title, this.textSizeIndex));
              Text(needWords(this.language).explanation).fontColor(this.palette.ink3).textAlign(TextAlign.Center)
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
      .width('100%').height('100%').scrollBar(BarState.Off).align(Alignment.Top);
      PopMenu({
        anchor: this.anchor, entries: (): PopEntry[] => this.menu(), palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex, closeLabel: partsWords(this.language).closeMenu, reduceMotion: this.reduceMotion,
        open: this.menuOpen, onClose: (): void => { this.menuOpen = false; },
      });
    }
    .id('need-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
    .onSizeChange((): void => { this.menuOpen = false; });
  }
}
