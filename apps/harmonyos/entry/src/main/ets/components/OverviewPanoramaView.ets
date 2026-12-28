// Overview View 2 · Panorama:
// 1. 2x2 (phone) or 4-column centered (foldable/tablet) Pulse Metric Grid:
//    Needs review, Running in parallel, Computer cluster load (live via startWatchingHostLoad),
//    and Tightest plan quota ring (UsageLimitsRings)
// 2. Live Work flat list (collapses to 1-line idle bar with New Session CTA when empty)
// 3. Recent Deliveries (last 24h read-only: PR / completed delivery list + horizontal Artifact strip)
// 4. Bots Status & Upcoming Routines (with one-tap Run now; auto-hidden when unconfigured)

import { botFaceKey, hostMemoryPercent, nextScheduleRuns, parseArtifactLink } from '@yuyu/kit';
import type {
  ArtifactSummary,
  BotView,
  HostSummary,
  OverviewDecisionCounts,
  Routine,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { usageLimitsClosest } from '../state/UsageLimitsModel';
import type { UsageLimitsClosest, UsageLimitsPool } from '../state/UsageLimitsModel';
import { usageLimitsPoolSubject, usageLimitsUsedUpText } from '../state/UsageLimitsFormat';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { fmtOverviewCount, fmtShortCountdown, overviewStrings } from '../theme/OverviewStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { BotAvatarView } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import {
  buildPanoramaDeliveries,
  buildPanoramaLiveJobs,
  buildPanoramaRecentArtifacts,
  runningPanoramaLiveJobs,
} from './OverviewReviewTypes';
import type {
  PanoramaDeliveryRow,
  PanoramaLiveJob,
  PanoramaLiveJobKind,
} from './OverviewReviewTypes';
import { TurnDots } from './TurnDots';
import { UsageLimitsRings } from './UsageLimitsRings';

type LiveFilter = 'all' | PanoramaLiveJobKind;

interface HostClusterMetrics {
  total: number;
  online: number;
  offline: number;
  peakCpu: number | null;
  peakMem: number | null;
}

interface UpcomingRoutineRow {
  routine: Routine;
  nextAt: number;
}

function formatElapsedCompact(startedAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

function formatClockTime(epochMs: number): string {
  const d = new Date(epochMs);
  const h = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
  const m = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
  return `${h}:${m}`;
}

@Component
export struct OverviewPanoramaView {
  @ObjectLink store: AppStore;
  @Prop hostScope: string | null = null;
  @Prop reviewCounts: OverviewDecisionCounts = { blocking: 0, delivery: 0, failure: 0, total: 0 };
  @Prop isWide: boolean = false;
  @Prop bottomPadding: number = 28;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onGoToReview: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  /** Asks before a workflow stops. */
  onAskStop: (hostId: string, taskId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;
  onOpenUsage: () => void = () => {};
  onOpenComputers: () => void = () => {};
  onOpenRoutines: () => void = () => {};
  onNewSession: () => void = () => {};
  onOpenLink: (url: string) => void = () => {};

  @State liveFilter: LiveFilter = 'all';
  @State tickNow: number = Date.now();
  @State stoppingJobId: string = '';
  @State runningRoutineId: string = '';

  private watchedHostIds: string[] = [];
  private tickTimer: number = -1;

  aboutToAppear(): void {
    this.syncHostLoadWatches();
    this.store.ensureOverviewUsageLimits();
    this.startTickIfNeeded();
  }

  aboutToDisappear(): void {
    this.clearHostLoadWatches();
    if (this.tickTimer !== -1) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
    }
  }

  private startTickIfNeeded(): void {
    if (this.tickTimer !== -1) return;
    this.tickTimer = setInterval((): void => {
      const jobs = buildPanoramaLiveJobs(this.store, this.hostScope, this.lang);
      if (jobs.some((j: PanoramaLiveJob): boolean => j.state !== 'paused')) {
        this.tickNow = Date.now();
      }
    }, 1000);
  }

  private syncHostLoadWatches(): void {
    this.clearHostLoadWatches();
    for (let i = 0; i < this.store.hosts.length; i++) {
      const h: HostSummary = this.store.hosts[i];
      if (this.hostScope !== null && h.id !== this.hostScope) continue;
      if (this.store.hostOnline(h.id)) {
        this.store.startWatchingHostLoad(h.id);
        this.watchedHostIds.push(h.id);
      }
    }
  }

  private clearHostLoadWatches(): void {
    for (let i = 0; i < this.watchedHostIds.length; i++) {
      this.store.stopWatchingHostLoad(this.watchedHostIds[i]);
    }
    this.watchedHostIds = [];
  }

  private clusterMetrics(): HostClusterMetrics {
    const _rev = this.store.hostLoadRevision;
    void _rev;
    let total = 0;
    let online = 0;
    let peakCpu: number | null = null;
    let peakMem: number | null = null;
    for (let i = 0; i < this.store.hosts.length; i++) {
      const h = this.store.hosts[i];
      if (this.hostScope !== null && h.id !== this.hostScope) continue;
      total++;
      if (!this.store.hostOnline(h.id)) continue;
      online++;
      const live = this.store.hostLoadState(h.id)?.load;
      if (live !== undefined) {
        const cpu = Math.round(live.cpu.percent);
        const mem = Math.round(hostMemoryPercent(live.memory));
        if (peakCpu === null || cpu > peakCpu) peakCpu = cpu;
        if (peakMem === null || mem > peakMem) peakMem = mem;
      } else if (h.cpuPercent !== undefined || h.memoryPercent !== undefined) {
        const cpu = Math.round(h.cpuPercent ?? 0);
        const mem = Math.round(h.memoryPercent ?? 0);
        if (peakCpu === null || cpu > peakCpu) peakCpu = cpu;
        if (peakMem === null || mem > peakMem) peakMem = mem;
      }
    }
    return { total, online, offline: Math.max(0, total - online), peakCpu, peakMem };
  }

  private enabledBots(): BotView[] {
    const out: BotView[] = [];
    for (let i = 0; i < this.store.bots.length; i++) {
      const b = this.store.bots[i];
      if (b.paused) continue;
      if (this.hostScope !== null && b.hostId !== this.hostScope) continue;
      out.push(b);
    }
    return out;
  }

  private upcomingRoutines(nowMs: number): UpcomingRoutineRow[] {
    const out: UpcomingRoutineRow[] = [];
    for (let i = 0; i < this.store.routines.length; i++) {
      const r = this.store.routines[i];
      if (!r.enabled) continue;
      if (this.hostScope !== null && r.hostId !== this.hostScope) continue;
      // Its times are by the computer's clock.
      const hostNow = nowMs - this.store.onPhoneClock(r.hostId, 0);
      let computed: number | undefined = r.nextRunAt !== undefined && r.nextRunAt > hostNow
        ? r.nextRunAt
        : undefined;
      if (computed === undefined && r.trigger.schedule !== undefined) {
        const nextRuns = nextScheduleRuns(r.trigger.schedule, hostNow, 1);
        if (nextRuns.length > 0) {
          computed = nextRuns[0].at;
        }
      }
      if (computed !== undefined && computed > hostNow) {
        // Compare upcoming runs from different computers on one clock.
        out.push({ routine: r, nextAt: this.store.onPhoneClock(r.hostId, computed) });
      }
    }
    out.sort((a: UpcomingRoutineRow, b: UpcomingRoutineRow): number => a.nextAt - b.nextAt);
    return out.length > 5 ? out.slice(0, 5) : out;
  }

  private async stopJob(job: PanoramaLiveJob): Promise<void> {
    if (this.stoppingJobId.length > 0) return;
    if (job.kind === 'workflow' && job.taskId !== undefined) {
      if (this.store.isHostConnected(job.hostId)) this.onAskStop(job.hostId, job.taskId);
      return;
    }
    this.stoppingJobId = job.id;
    try {
      if (job.kind === 'routine' && job.routineRunId !== undefined) {
        await this.store.cancelRoutineRun(job.hostId, job.routineRunId);
      } else if (job.sessionId !== undefined) {
        const res = await this.store.sessionActionResult(job.sessionId, 'cancel');
        if (!res.ok) {
          this.store.showToast(
            formatAppActionFailure('overview_stop_job', res.error, this.lang),
            '',
            undefined,
            'alert',
            4.5,
          );
          return;
        }
      }
      this.store.showToast(overviewStrings(this.lang).toastStopped.replace('{name}', job.title));
    } catch (error) {
      this.store.showToast(
        formatAppActionFailure('overview_stop_job', error as BotActionError, this.lang),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.stoppingJobId = '';
    }
  }

  private async triggerRoutineNow(routine: Routine): Promise<void> {
    if (this.runningRoutineId.length > 0) return;
    this.runningRoutineId = `${routine.hostId}/${routine.id}`;
    try {
      await this.store.runRoutineNow(routine.hostId, routine.id);
      this.store.showToast(overviewStrings(this.lang).toastRoutineStarted.replace('{name}', routine.name || routine.id));
    } catch (error) {
      this.store.showToast(
        formatAppActionFailure('overview_run_routine', error as BotActionError, this.lang),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.runningRoutineId = '';
    }
  }

  private artifactKindLabel(art: ArtifactSummary): string {
    const s = overviewStrings(this.lang);
    if (art.kind === 'document') return s.deliveryKindDoc;
    if (art.kind === 'slides') return s.deliveryKindSlides;
    if (art.kind === 'sheet') return s.deliveryKindSheet;
    if (art.kind === 'canvas') return s.deliveryKindCanvas;
    return s.deliveryKindWeb;
  }

  private liveBreakdownSummary(jobs: PanoramaLiveJob[]): string {
    const s = overviewStrings(this.lang);
    const atWork = runningPanoramaLiveJobs(jobs);
    if (atWork.length === 0) return s.pulseLiveIdle;
    let wf = 0;
    let bot = 0;
    let sess = 0;
    let rt = 0;
    for (let i = 0; i < atWork.length; i++) {
      const k = atWork[i].kind;
      if (k === 'workflow') wf++;
      else if (k === 'bot') bot++;
      else if (k === 'session') sess++;
      else rt++;
    }
    const parts: string[] = [];
    if (wf > 0) parts.push(fmtOverviewCount(s.pulseLiveWorkflow, wf));
    if (bot > 0) parts.push(fmtOverviewCount(s.pulseLiveBot, bot));
    if (sess > 0) parts.push(fmtOverviewCount(s.pulseLiveSession, sess));
    if (rt > 0) parts.push(fmtOverviewCount(s.pulseLiveRoutine, rt));
    return parts.join(s.separator);
  }

  private filterJobs(jobs: PanoramaLiveJob[]): PanoramaLiveJob[] {
    if (this.liveFilter === 'all') return jobs;
    return jobs.filter((j: PanoramaLiveJob): boolean => j.kind === this.liveFilter);
  }

  private hasMultipleJobKinds(jobs: PanoramaLiveJob[]): boolean {
    const seen = new Set<PanoramaLiveJobKind>();
    for (let i = 0; i < jobs.length; i++) {
      seen.add(jobs[i].kind);
      if (seen.size > 1) return true;
    }
    return false;
  }

  build() {
    this.PanoramaBody(
      buildPanoramaLiveJobs(this.store, this.hostScope, this.lang),
      buildPanoramaDeliveries(this.store, this.hostScope, this.tickNow, this.lang),
      buildPanoramaRecentArtifacts(this.store, this.hostScope, this.tickNow),
      this.enabledBots(),
      this.upcomingRoutines(this.tickNow),
      this.clusterMetrics(),
    );
  }

  @Builder
  private PanoramaBody(
    jobs: PanoramaLiveJob[],
    deliveries: PanoramaDeliveryRow[],
    artifacts: ArtifactSummary[],
    bots: BotView[],
    routines: UpcomingRoutineRow[],
    cluster: HostClusterMetrics,
  ) {
    Scroll() {
      Column() {
        Column({ space: 18 }) {
          // 1. Pulse Metric Grid (2x2 phone / 4-column foldable & tablet)
          this.PulseGrid(jobs, cluster);

          // 2. Live Work
          this.LiveWorkSection(jobs);

          // 3. Recent Deliveries (24h read-only)
          this.RecentDeliveriesSection(deliveries, artifacts);

          // 4. Bots & Upcoming Routines (auto-hidden when unconfigured)
          if (bots.length > 0 || routines.length > 0) {
            this.BotsAndRoutinesSection(bots, routines);
          }
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWide ? 960 : 9999 })
        .padding({ left: 16, right: 16, top: 12, bottom: this.bottomPadding })
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
    }
    .align(Alignment.Top)
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  // -------------------------------------------------------------------------
  // Section 1: Pulse Metric Grid
  // -------------------------------------------------------------------------

  @Builder
  private PulseGrid(jobs: PanoramaLiveJob[], cluster: HostClusterMetrics) {
    if (this.isWide) {
      Row({ space: 10 }) {
        Column() { this.PulseReviewCard(); }.layoutWeight(1);
        Column() { this.PulseLiveCard(jobs); }.layoutWeight(1);
        Column() { this.PulseHostsCard(cluster); }.layoutWeight(1);
        Column() { this.PulseQuotaCard(); }.layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);
    } else {
      Column({ space: 10 }) {
        Row({ space: 10 }) {
          Column() { this.PulseReviewCard(); }.layoutWeight(1);
          Column() { this.PulseLiveCard(jobs); }.layoutWeight(1);
        }
        .width('100%');

        Row({ space: 10 }) {
          Column() { this.PulseHostsCard(cluster); }.layoutWeight(1);
          Column() { this.PulseQuotaCard(); }.layoutWeight(1);
        }
        .width('100%');
      }
      .width('100%');
    }
  }

  @Builder
  private PulseReviewCard() {
    Column({ space: 6 }) {
      Text(overviewStrings(this.lang).pulseReview)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .maxLines(1);

      Row({ space: 4 }) {
        Text(`${this.reviewCounts.total}`)
          .fontSize(scaledFont(24, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.reviewCounts.blocking > 0 ? this.palette.attDot : this.palette.ink);
        Text(overviewStrings(this.lang).pulseReviewUnit)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .margin({ bottom: 3 });
      }
      .alignItems(VerticalAlign.Bottom);

      Text(this.reviewCounts.total === 0
        ? overviewStrings(this.lang).pulseReviewClear
        : overviewStrings(this.lang).pulseReviewBreakdown
          .replace('{b}', `${this.reviewCounts.blocking}`)
          .replace('{d}', `${this.reviewCounts.delivery}`)
          .replace('{f}', `${this.reviewCounts.failure}`))
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .width('100%')
    .constraintSize({ minHeight: 96 })
    .padding(12)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween)
    .onClick((): void => this.onGoToReview());
  }

  @Builder
  private PulseLiveCard(jobs: PanoramaLiveJob[]) {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        if (runningPanoramaLiveJobs(jobs).length > 0) {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 10,
            reduceMotion: this.store.reduceMotion,
          });
        }
        Text(overviewStrings(this.lang).pulseLive)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
      .alignItems(VerticalAlign.Center);

      Row({ space: 4 }) {
        Text(`${runningPanoramaLiveJobs(jobs).length}`)
          .fontSize(scaledFont(24, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink);
        Text(overviewStrings(this.lang).pulseLiveUnit)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .margin({ bottom: 3 });
      }
      .alignItems(VerticalAlign.Bottom);

      Text(this.liveBreakdownSummary(jobs))
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .width('100%')
    .constraintSize({ minHeight: 96 })
    .padding(12)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween);
  }

  @Builder
  private PulseHostsCard(cluster: HostClusterMetrics) {
    Column({ space: 6 }) {
      Text(overviewStrings(this.lang).pulseHosts)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .maxLines(1);

      Row({ space: 4 }) {
        Text(`${cluster.online}/${cluster.total}`)
          .fontSize(scaledFont(22, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink);
        Text(overviewStrings(this.lang).pulseHostsOnline)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .margin({ bottom: 2 });
      }
      .alignItems(VerticalAlign.Bottom);

      if (cluster.peakCpu !== null && cluster.peakMem !== null) {
        Text(
          `${overviewStrings(this.lang).pulseCpu.replace('{pct}', `${cluster.peakCpu}`)} · ` +
          `${overviewStrings(this.lang).pulseMem.replace('{pct}', `${cluster.peakMem}`)}`
        )
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      } else if (cluster.offline > 0) {
        Text(fmtOverviewCount(overviewStrings(this.lang).pulseHostsOffline, cluster.offline))
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.warning)
          .maxLines(1);
      } else {
        Text(cluster.total === 0 ? stringsFor(this.lang).homeNoComputers : overviewStrings(this.lang).pulseLoadReading)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 96 })
    .padding(12)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween)
    .onClick((): void => this.onOpenComputers());
  }

  @Builder
  private PulseQuotaCard() {
    this.PulseQuotaBody(
      usageLimitsClosest(
        this.hostScope === null
          ? this.store.usageLimits.cards
          : this.store.usageLimits.cards.filter((c): boolean => c.hostId === this.hostScope),
        this.tickNow,
      ),
    );
  }

  private poolPercent(pool: UsageLimitsPool): string {
    return `${Math.min(100, Math.max(0, Math.round(pool.window.reached ? 100 : pool.window.percent)))}%`;
  }

  private poolColor(pool: UsageLimitsPool): string {
    return pool.window.level === 'bad'
      ? this.palette.dangerStrong
      : (pool.window.level === 'warn' ? this.palette.warning : this.palette.ink);
  }

  /** The line under the rings: what is used up, or when the shown window starts again. */
  private quotaNote(closest: UsageLimitsClosest): string {
    const s = overviewStrings(this.lang);
    if (closest.summary.usedUp) return s.pulseQuotaReached;
    // The rows name the pools, so this line says whose they are.
    if (closest.summary.pools.length > 1) return closest.title;
    const window = closest.summary.pools[0].window;
    if (window.reached) return usageLimitsUsedUpText(closest, this.lang);
    const resetsAt = window.limit.resetsAt;
    return resetsAt !== undefined && resetsAt !== null && resetsAt > this.tickNow
      ? s.pulseQuotaResets.replace('{time}', fmtShortCountdown(resetsAt, this.tickNow, this.lang))
      : s.pulseQuotaGoUsage;
  }

  @Builder
  private PulseQuotaPools(closest: UsageLimitsClosest) {
    Column({ space: 4 }) {
      ForEach(closest.summary.pools, (pool: UsageLimitsPool) => {
        Row({ space: 6 }) {
          UsageLimitsRings({
            windows: [pool.window],
            palette: this.palette,
            ringSize: 16,
            showRemaining: this.store.planLimitDisplayMode === 'left',
            agentId: '',
            agentName: pool.name ?? '',
            isDark: this.isDark,
          });
          Text(pool.name ?? '')
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          Text(this.poolPercent(pool))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.poolColor(pool))
            .maxLines(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }, (pool: UsageLimitsPool): string =>
        `${pool.name}:${pool.window.percent}:${pool.window.reached}:${pool.window.level}`);
    }
    .width('100%');
  }

  @Builder
  private PulseQuotaBody(closest: UsageLimitsClosest | null) {
    Column({ space: 6 }) {
      Text(overviewStrings(this.lang).pulseQuota)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .maxLines(1);

      if (closest !== null) {
        if (closest.summary.pools.length > 1) {
          this.PulseQuotaPools(closest);
        } else {
          Row({ space: 10 }) {
            UsageLimitsRings({
              windows: [closest.summary.pools[0].window],
              palette: this.palette,
              ringSize: 38,
              showRemaining: this.store.planLimitDisplayMode === 'left',
              agentId: '',
              agentName: closest.title,
              isDark: this.isDark,
            });

            Column({ space: 2 }) {
              Text(this.poolPercent(closest.summary.pools[0]))
                .fontSize(scaledFont(19, this.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.poolColor(closest.summary.pools[0]));
              Text(usageLimitsPoolSubject(closest.title, closest.summary.pools[0]))
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }

        Text(this.quotaNote(closest))
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontColor(closest.summary.usedUp ? this.palette.dangerStrong : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      } else {
        Column({ space: 4 }) {
          Text('—')
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.faint);
          Text(overviewStrings(this.lang).pulseQuotaClear)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 96 })
    .padding(12)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween)
    .onClick((): void => this.onOpenUsage());
  }

  // -------------------------------------------------------------------------
  // Section 2: Live Work (collapses to 1-line bar when idle)
  // -------------------------------------------------------------------------

  @Builder
  private LiveWorkSection(jobs: PanoramaLiveJob[]) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(overviewStrings(this.lang).liveTitle)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (jobs.length > 0) {
          Text(`${jobs.length}`)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        Blank();
        if (jobs.length === 0) {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'plus', iconSize: 13, tint: this.palette.control });
            Text(overviewStrings(this.lang).liveNewSession)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => this.onNewSession());
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (jobs.length === 0) {
        // Idle collapses cleanly into a single calm line
        Row({ space: 8 }) {
          Text(overviewStrings(this.lang).liveEmpty)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);
      } else {
        if (this.hasMultipleJobKinds(jobs)) {
          Scroll() {
            Row({ space: 6 }) {
              this.LiveFilterPill('all', overviewStrings(this.lang).liveFilterAll);
              this.LiveFilterPill('workflow', overviewStrings(this.lang).liveFilterWorkflow);
              this.LiveFilterPill('bot', overviewStrings(this.lang).liveFilterBot);
              this.LiveFilterPill('session', overviewStrings(this.lang).liveFilterSession);
              this.LiveFilterPill('routine', overviewStrings(this.lang).liveFilterRoutine);
            }
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%');
        }

        Column({ space: 0 }) {
          ForEach(
            this.filterJobs(jobs),
            (job: PanoramaLiveJob, idx: number) => {
              Column() {
                if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 48 });
                this.LiveJobRow(job);
              }
              .width('100%');
            },
            (job: PanoramaLiveJob): string => `${job.id}:${job.state}:${job.doneSteps}:${job.title}:${job.stepText}`,
          );
        }
        .width('100%')
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle })
        .clip(true);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private LiveFilterPill(kind: LiveFilter, label: string) {
    Text(label)
      .fontSize(scaledFont(12, this.textSizeIndex))
      .fontWeight(this.liveFilter === kind ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.liveFilter === kind ? this.palette.onFill : this.palette.ink2)
      .padding({ left: 11, right: 11, top: 5, bottom: 5 })
      .borderRadius(999)
      .backgroundColor(this.liveFilter === kind ? this.palette.inkFill : this.palette.subtle)
      .onClick((): void => { this.liveFilter = kind; });
  }

  @Builder
  private LiveJobRow(job: PanoramaLiveJob) {
    Row({ space: 10 }) {
      if (job.kind === 'workflow') {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'flowchart', iconSize: 15, tint: this.palette.fox });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.attTint);
      } else if (job.kind === 'routine') {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'routines', iconSize: 15, tint: this.palette.control });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.controlTint);
      } else {
        AgentBubble({
          agentId: job.agentId,
          agentName: job.agentName,
          isDark: this.isDark,
          bubbleColor: this.palette.subtle,
          ink: this.palette.ink,
          bubbleSize: 32,
        });
      }

      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(job.title)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          Text(formatElapsedCompact(job.startedAt, this.tickNow))
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink3);
        }
        .width('100%');

        Row({ space: 6 }) {
          if (job.state === 'running') {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 10,
              reduceMotion: this.store.reduceMotion,
            });
          }

          Text(
            job.totalSteps > 0
              ? `${job.stepText} (${job.doneSteps}/${job.totalSteps})`
              : (job.projectName.length > 0 ? `${job.stepText} · ${job.projectName}` : job.stepText)
          )
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(job.state === 'needs-you' ? this.palette.att : (job.state === 'paused' ? this.palette.warning : this.palette.ink3))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (job.canStop) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'stop', iconSize: 14, tint: this.palette.ink2 });
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.palette.subtle)
        .opacity(this.stoppingJobId === job.id ? 0.5 : 1)
        .onClick((): void => { void this.stopJob(job); });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (job.kind === 'workflow' && job.taskId !== undefined) {
        this.onOpenTask(job.hostId, job.taskId);
      } else if (job.sessionId !== undefined) {
        this.onOpenSession(job.sessionId);
      } else if (job.botId.length > 0 && job.botHostId !== undefined && this.store.hasPairedHost(job.botHostId)) {
        this.onOpenBot(job.botHostId, job.botId);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Section 3: Recent Deliveries (last 24h read-only)
  // -------------------------------------------------------------------------

  @Builder
  private RecentDeliveriesSection(deliveries: PanoramaDeliveryRow[], artifacts: ArtifactSummary[]) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(overviewStrings(this.lang).deliveryTitle)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(overviewStrings(this.lang).deliverySubtitle)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (deliveries.length === 0 && artifacts.length === 0) {
        Row() {
          Text(overviewStrings(this.lang).deliveryEmpty)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle });
      } else {
        if (deliveries.length > 0) {
          Column({ space: 0 }) {
            ForEach(
              deliveries,
              (row: PanoramaDeliveryRow, idx: number) => {
                Column() {
                  if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 42 });
                  this.DeliveryRowItem(row);
                }
                .width('100%');
              },
              (row: PanoramaDeliveryRow): string => JSON.stringify(row),
            );
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .clip(true);
        }

        if (artifacts.length > 0) {
          Scroll() {
            Row({ space: 10 }) {
              ForEach(
                artifacts,
                (art: ArtifactSummary) => {
                  this.RecentArtifactCard(art);
                },
                (art: ArtifactSummary): string => `${art.hostId}/${art.id}:${art.updatedAt}`,
              );
            }
            .padding({ top: 2, bottom: 2 });
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%');
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private DeliveryRowItem(row: PanoramaDeliveryRow) {
    Row({ space: 10 }) {
      YuyuIcon({
        icon: row.state === 'merged' ? 'merge' : (row.kind === 'pr' ? 'pr' : 'check-circle'),
        iconSize: 16,
        tint: row.state === 'merged'
          ? this.palette.violet
          : (row.failing ? this.palette.danger : this.palette.ok),
      });

      Column({ space: 2 }) {
        Row({ space: 6 }) {
          Text(row.title)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (row.numberLabel.length > 0) {
            Text(row.numberLabel)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%');

        Row({ space: 6 }) {
          Text(
            row.state === 'merged'
              ? overviewStrings(this.lang).deliveryPrMerged
              : (row.state === 'draft'
                ? overviewStrings(this.lang).deliveryPrDraft
                : (row.kind === 'pr' ? overviewStrings(this.lang).deliveryPrOpen : row.statsLabel))
          )
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(row.state === 'merged' ? this.palette.violet : (row.failing ? this.palette.danger : this.palette.ok));

          if (row.repoLabel.length > 0) {
            Text(`· ${row.repoLabel}`)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }

          Text(formatClockTime(row.at))
            .fontSize(scaledFont(11, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint);
        }
        .width('100%');
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (row.url !== undefined && row.url.length > 0) {
        if (this.onOpenArtifactLink !== undefined && parseArtifactLink(row.url) !== null) {
          this.onOpenArtifactLink(row.url, row.hostId);
        } else {
          this.onOpenLink(row.url);
        }
      } else if (row.taskId !== undefined) {
        this.onOpenTask(row.hostId, row.taskId);
      } else if (row.sessionId !== undefined) {
        this.onOpenSession(row.sessionId);
      } else if (row.botId !== undefined) {
        this.onOpenBot(row.hostId, row.botId);
      }
    });
  }

  @Builder
  private RecentArtifactCard(art: ArtifactSummary) {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'doc', iconSize: 14, tint: this.palette.control });
        }
        .width(26)
        .height(26)
        .borderRadius(8)
        .backgroundColor(this.palette.controlTint);

        Text(this.artifactKindLabel(art))
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3);
      }
      .alignItems(VerticalAlign.Center);

      Text(art.title)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis });

      Text(formatClockTime(art.updatedAt))
        .fontSize(scaledFont(11, this.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.faint);
    }
    .width(156)
    .constraintSize({ minHeight: 96 })
    .padding(11)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween)
    .onClick((): void => this.onOpenArtifact(art));
  }

  // -------------------------------------------------------------------------
  // Section 4: Bots Status & Upcoming Routines (auto-hidden when empty)
  // -------------------------------------------------------------------------

  @Builder
  private BotsAndRoutinesSection(bots: BotView[], routines: UpcomingRoutineRow[]) {
    Column({ space: 16 }) {
      if (bots.length > 0) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text(overviewStrings(this.lang).botsTitle)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(fmtOverviewCount(overviewStrings(this.lang).botsActiveCount, bots.length))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%');

          Column({ space: 0 }) {
            ForEach(
              bots,
              (bot: BotView, idx: number) => {
                Column() {
                  if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 52 });
                  this.BotStatusRow(bot);
                }
                .width('100%');
              },
              (bot: BotView): string => `${bot.hostId}/${bot.id}:${bot.status}:${bot.activeCount}:${botFaceKey(bot)}`,
            );
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      if (routines.length > 0) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text(overviewStrings(this.lang).routinesTitle)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(fmtOverviewCount(overviewStrings(this.lang).routinesUpcomingCount, routines.length))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
            Blank();
            Text(overviewStrings(this.lang).routinesManage)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .onClick((): void => this.onOpenRoutines());
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Column({ space: 0 }) {
            ForEach(
              routines,
              (entry: UpcomingRoutineRow, idx: number) => {
                Column() {
                  if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                  this.UpcomingRoutineItem(entry);
                }
                .width('100%');
              },
              (entry: UpcomingRoutineRow): string => `${entry.routine.hostId}/${entry.routine.id}:${entry.nextAt}:${entry.routine.name}`,
            );
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%');
  }

  @Builder
  private BotStatusRow(bot: BotView) {
    Row({ space: 10 }) {
      BotAvatarView({
        avatar: bot.avatar,
        customImageUrl: this.store.botAvatarUrl(bot.hostId, bot.id),
        avatarSize: 32,
        status: bot.status,
        fallbackName: bot.name,
        ground: this.palette.card,
        botHostId: bot.hostId,
        botId: bot.id,
        botUpdatedAt: bot.updatedAt,
        palette: this.palette,
        isDark: this.isDark,
        quiet: true,
        reduceMotion: this.store.reduceMotion,
      });

      Column({ space: 2 }) {
        Text(bot.name)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(bot.activeCount > 0
          ? fmtOverviewCount(overviewStrings(this.lang).botsActiveJobs, bot.activeCount)
          : overviewStrings(this.lang).botsStandby)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Text(
        bot.status === 'needs_you'
          ? overviewStrings(this.lang).botsNeedsYou
          : (bot.status === 'running'
            ? overviewStrings(this.lang).botsBusy
            : (bot.status === 'paused' ? overviewStrings(this.lang).botsPaused : overviewStrings(this.lang).botsIdle))
      )
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(
          bot.status === 'needs_you'
            ? this.palette.attDot
            : (bot.status === 'running' ? this.palette.control : this.palette.ink3)
        )
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(999)
        .backgroundColor(
          bot.status === 'needs_you'
            ? this.palette.attTint
            : (bot.status === 'running' ? this.palette.controlTint : this.palette.subtle)
        );
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onOpenBot(bot.hostId, bot.id));
  }

  @Builder
  private UpcomingRoutineItem(entry: UpcomingRoutineRow) {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(entry.routine.name.length > 0 ? entry.routine.name : entry.routine.id)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        Row({ space: 6 }) {
          YuyuIcon({ icon: 'clock', iconSize: 12, tint: this.palette.ink3 });
          Text(
            `${formatClockTime(entry.nextAt)} · ` +
            overviewStrings(this.lang).routinesInTime.replace('{time}', fmtShortCountdown(entry.nextAt, this.tickNow, this.lang))
          )
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
        .alignItems(VerticalAlign.Center);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Row({ space: 4 }) {
        YuyuIcon({ icon: 'play', iconSize: 12, tint: this.palette.control });
        Text(overviewStrings(this.lang).routinesRunNow)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control);
      }
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .borderRadius(999)
      .backgroundColor(this.palette.controlTint)
      .opacity(this.runningRoutineId === `${entry.routine.hostId}/${entry.routine.id}` ? 0.5 : 1)
      .onClick((): void => { void this.triggerRoutineNow(entry.routine); });
    }
    .width('100%')
    .padding({ left: 14, right: 12, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center);
  }
}
