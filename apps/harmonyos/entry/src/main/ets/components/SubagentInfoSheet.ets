// Read-only Session info sheet for a sub-agent, matching Kettu for iOS (`SubagentInfoSheet` in
// `SubagentBar.swift`):
// - Agent mark (with account dot) + "Session info" + model/effort & request count
// - Computer, Project, and Branch (falling back to parent's branch), read-only
// - Context bar + Used / Remaining (omitted before first reply)
// - Prompt cache remaining (only while running and expiry is reported)
// - Output speed + 12-request sparkline (omitted when unreported)
// No Compact, MCP, plan limits, or edit controls.

import { effectiveContextSize, rawSessionIdOf } from '@yuyu/kit';
import type {
  OutputSpeed,
  OutputSpeedReading,
  RanModel,
  SessionSummary,
  SessionThread,
  SessionUsage,
  SubagentRawModel,
} from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import {
  cacheInfoWholeMinutes,
  cacheNextTickDelayMs,
  cachePhase,
  cacheRemainingMs,
  formatCacheCountdown,
  resolvePromptCacheSnapshot,
} from '../state/PromptCacheModel';
import type { CacheExpiry, PromptCacheSnapshot } from '../state/PromptCacheModel';
import { formatSpeedSeconds, parseModelRequestsOverview } from '../state/SessionInfoModel';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import { usageLimitsForAgent } from '../state/UsageLimitsModel';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { ContextBar, contextPieTint } from './ContextMarks';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconMark } from './ProjectIconMark';
import {
  SubagentLeadingMark,
  SubagentLineView,
  isLargeTextScale,
} from './SubagentRows';
import { UsageFormat, usageText } from './UsageFormat';

interface RequestsOverviewParams {
  sessionId: string;
}

@Component
export struct SubagentInfoSheet {
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @ObjectLink store: AppStore;
  @Prop @Watch('sessionChanged') sessionId: string = '';
  @Prop session: SessionSummary | undefined = undefined;
  @Prop @Watch('onThreadChanged') thread: SessionThread = { sessionId: '', entries: [], queuedMessages: [] };
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop swarmMember: SwarmSidebarMember | undefined = undefined;
  onClose: () => void = () => {};

  @State private requestsCount: number = 0;
  @State private nowMs: number = Date.now();
  private cacheTimer: number = -1;
  private alive: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.nowMs = Date.now();
    const above = this.store.sessionAboveSubagent(this.sessionId);
    if (above.length > 0) {
      this.store.ensureParentModelMenus(above);
    }
    this.scheduleCacheTick();
    void this.loadRequestsCount();
  }

  aboutToDisappear(): void {
    this.alive = false;
    clearTimeout(this.cacheTimer);
    this.cacheTimer = -1;
  }

  onThreadChanged(): void {
    if (!this.alive) return;
    this.nowMs = Date.now();
    this.scheduleCacheTick();
  }

  private t(en: string, zh: string): string {
    return usageText(this.strings.language, en, zh);
  }

  private font(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private hostId(): string {
    const slash = this.sessionId.indexOf('/');
    return slash > 0 ? this.sessionId.substring(0, slash) : (this.session?.hostId ?? '');
  }

  private agentId(): string {
    return this.thread.agentId || this.session?.agentId || '';
  }

  private agentName(): string {
    const hId = this.hostId();
    const aId = this.agentId();
    if (this.session !== undefined && this.session.agentName.length > 0) return this.session.agentName;
    return this.store.agentNameForHost(hId, aId);
  }

  private isRunning(): boolean {
    const status = this.thread.status;
    if (status === 'running' || status === 'starting' || status === 'awaiting_permission') return true;
    if (status === undefined && this.session !== undefined) {
      return this.session.phase === 'running' || this.session.phase === 'needs_you';
    }
    return false;
  }

  private ranModel(): RanModel | null {
    const raw: SubagentRawModel | undefined = (this.thread.subagentModel !== undefined ||
      this.thread.subagentEffort !== undefined ||
      this.thread.subagentSwarmModel !== undefined)
      ? {
        model: this.thread.subagentModel,
        effort: this.thread.subagentEffort,
        swarmMemberModel: this.thread.subagentSwarmModel,
      }
      : this.store.subagentDetailOf(this.sessionId)?.rawModel;
    return this.store.subagentRanModelOf(this.sessionId, raw);
  }

  private requestsLabel(): string {
    if (this.requestsCount <= 0) return '';
    const copy = sessionStrings(this.strings.language);
    return this.requestsCount === 1
      ? copy.infoRequestsOne
      : copy.infoRequestsMany.replace('{count}', String(this.requestsCount));
  }

  private hostName(): string {
    const hId = this.hostId();
    return this.store.hostById(hId)?.name ?? this.session?.hostName ?? hId;
  }

  private hostPlatform(): string {
    return this.store.hostById(this.hostId())?.platform ?? 'macos';
  }

  private projectPath(): string {
    if (this.session?.scratch === true) return '';
    return this.session?.projectPath || this.thread.projectPath || '';
  }

  private projectName(): string {
    if (this.session?.scratch === true) return '';
    if (this.session !== undefined && this.session.projectName.length > 0) return this.session.projectName;
    const p = this.projectPath();
    if (p.length === 0) return '';
    const trimmed = p.replace(/[\\/]+$/, '');
    const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    return sep >= 0 ? trimmed.slice(sep + 1) : trimmed;
  }

  private branchName(): string {
    const own = this.session?.branch?.trim() ?? '';
    if (own.length > 0) return own;
    const above = this.store.sessionAboveSubagent(this.sessionId);
    if (above.length > 0) {
      return this.store.findSession(above)?.branch?.trim() ?? '';
    }
    return '';
  }

  private usage(): SessionUsage | undefined {
    const u = this.thread.usage;
    if (u !== undefined && effectiveContextSize(u) > 0 && u.used > 0 && u.pending !== true) return u;
    return undefined;
  }

  private usageCapacity(): number {
    return effectiveContextSize(this.usage());
  }

  private cacheSnapshot(): PromptCacheSnapshot | null {
    if (!this.isRunning()) return null;
    const hId = this.hostId();
    const aId = this.agentId();
    const reading = hId.length > 0 && aId.length > 0
      ? usageLimitsForAgent(this.store.usageLimitHosts, hId, aId)
      : null;
    const snap = resolvePromptCacheSnapshot(
      this.thread,
      this.session,
      reading?.agent?.account,
      this.store.onPhoneClock(hId, 0),
    );
    if (snap.expiry === null) return null;
    if (cachePhase(snap.expiry, this.nowMs) === 'expired') return null;
    return snap;
  }

  private cacheSummary(snap: PromptCacheSnapshot): string {
    const expiry = snap.expiry as CacheExpiry;
    const remainingMs = cacheRemainingMs(expiry, this.nowMs);
    const mins = cacheInfoWholeMinutes(remainingMs);
    const rem = mins !== null
      ? this.t(`${mins} min`, `${mins} 分钟`)
      : formatCacheCountdown(remainingMs);
    const remLabel = expiry.estimate
      ? this.t(`About ${rem} left`, `约剩 ${rem}`)
      : this.t(`${rem} left`, `剩余 ${rem}`);
    if (snap.cachedContextTokens > 0) {
      const count = UsageFormat.count(snap.cachedContextTokens, this.strings.language);
      return this.t(`${remLabel} · ${count} tokens cached`, `${remLabel} · 已缓存 ${count} tokens`);
    }
    return remLabel;
  }

  private scheduleCacheTick(): void {
    clearTimeout(this.cacheTimer);
    this.cacheTimer = -1;
    if (!this.alive) return;
    const snap = this.cacheSnapshot();
    if (snap === null || snap.expiry === null) return;
    const wait = cacheNextTickDelayMs(snap.expiry, Date.now());
    if (wait === null) return;
    this.cacheTimer = setTimeout((): void => {
      if (!this.alive) return;
      this.nowMs = Date.now();
      this.scheduleCacheTick();
    }, Math.ceil(wait));
  }

  private sessionChanged(): void {
    this.requestsCount = 0;
    if (this.alive) void this.loadRequestsCount();
  }

  private async loadRequestsCount(): Promise<void> {
    const sessionId = this.sessionId;
    const hId = this.hostId();
    const rawId = rawSessionIdOf(this.sessionId);
    if (hId.length === 0 || rawId.length === 0 || !sessionId.startsWith(hId + '/') || !this.store.isLive(sessionId)) return;
    try {
      const params: RequestsOverviewParams = { sessionId: rawId };
      const raw = await this.store.requestHost(hId, 'sessions.modelRequestsOverview', params);
      if (!this.alive || this.sessionId !== sessionId || this.hostId() !== hId) return;
      const parsed = parseModelRequestsOverview(raw);
      if (parsed?.requests !== undefined && parsed.requests > 0) {
        this.requestsCount = parsed.requests;
      }
    } catch {
      // Omit request count when unavailable.
    }
  }

  private speedPeak(speed: OutputSpeed): number {
    let top = 1;
    for (let i = 0; i < speed.recent.length; i++) {
      if (speed.recent[i].rate > top) top = speed.recent[i].rate;
    }
    return top;
  }

  private formatTokenInt(tokens: number): string {
    const rounded = Math.round(tokens);
    if (rounded >= 10000) return UsageFormat.count(rounded, this.strings.language);
    return rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  @Builder
  private Divider() {
    Row()
      .width('100%')
      .height(0.5)
      .backgroundColor(this.palette.lineSubtle);
  }

  @Builder
  private ContextBreakdownRow(label: string, tokens: number, share: number, dotColor: string) {
    Row({ space: 8 }) {
      Column()
        .width(8)
        .height(8)
        .borderRadius(4)
        .backgroundColor(dotColor);
      Text(label)
        .fontSize(this.font(14.5))
        .fontColor(this.palette.ink)
        .maxLines(1);
      Blank();
      Text(UsageFormat.count(tokens, this.strings.language))
        .fontSize(this.font(14))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink3);
      Text(`${Math.round(Math.min(1, Math.max(0, share)) * 100)}%`)
        .fontSize(this.font(14))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .textAlign(TextAlign.End)
        .constraintSize({ minWidth: 42 });
    }
    .width('100%')
    .constraintSize({ minHeight: 28 })
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(`${label} ${UsageFormat.count(tokens, this.strings.language)} ${Math.round(Math.min(1, Math.max(0, share)) * 100)}%`);
  }

  build() {
    Column({ space: 0 }) {
      // Header: Agent mark + "Session info" + Model/Effort · N requests + close
      Row({ space: 12 }) {
        if (this.agentId().length > 0 || this.swarmMember !== undefined) {
          Column() {
            SubagentLeadingMark({
              agentId: this.agentId(),
              agentName: this.agentName(),
              accountColor: this.store.agentDotColor(this.hostId(), this.agentId()),
              isDark: this.isDark,
              ink: this.palette.ink,
              markSize: 26,
              markWidth: 28,
              inBubble: false,
              dotRingColor: this.palette.card,
              swarmMember: this.swarmMember,
            });
          }
          .padding({ top: 3 });
        }

        Column({ space: 2 }) {
          Text(sessionStrings(this.strings.language).sessionInfo)
            .fontSize(this.font(17.5))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink);

          if (this.ranModel() !== null || this.requestsLabel().length > 0) {
            SubagentLineView({
              modelWords: this.ranModel()?.words ?? null,
              effort: this.ranModel()?.effort ?? '',
              facts: this.requestsLabel().length > 0 ? [this.requestsLabel()] : [],
              textSize: this.font(13),
              inkColor: this.palette.ink2,
              quietColor: this.palette.ink3,
              wraps: isLargeTextScale(this.store.textSizeIndex, this.systemFontScale),
              reserveHeight: false,
            });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Button() {
          YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
        }
        .type(ButtonType.Circle)
        .width(32)
        .height(32)
        .backgroundColor(this.palette.subtle)
        .accessibilityText(sessionStrings(this.strings.language).closeLabel)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .padding({ left: 20, right: 20, top: 20, bottom: 12 });

      Scroll() {
        Column({ space: 0 }) {
          // Read-only place rows: Computer / Project / Branch
          Column({ space: 9 }) {
            if (this.hostName().length > 0) {
              Row({ space: 10 }) {
                Text(sessionStrings(this.strings.language).infoComputer)
                  .fontSize(this.font(13.5))
                  .fontColor(this.palette.ink3)
                  .constraintSize({ minWidth: 60 });
                Row({ space: 7 }) {
                  HostIcon({
                    platform: this.hostPlatform(),
                    iconSize: 15,
                    tint: this.palette.ink2,
                  });
                  Text(this.hostName())
                    .fontSize(this.font(14.5))
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .layoutWeight(1)
                .alignItems(VerticalAlign.Center);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }

            if (this.projectName().length > 0) {
              Row({ space: 10 }) {
                Text(sessionStrings(this.strings.language).infoProject)
                  .fontSize(this.font(13.5))
                  .fontColor(this.palette.ink3)
                  .constraintSize({ minWidth: 60 });
                Row({ space: 7 }) {
                  ProjectIconMark({
                    icon: this.store.projectIconFor(this.hostId(), this.projectPath()),
                    markSize: 15,
                    fallbackKind: 'folder',
                    repo: this.store.projectIsRepo(this.hostId(), this.projectPath()),
                    defaultIconTint: this.palette.control,
                    palette: this.palette,
                  });
                  Text(this.projectName())
                    .fontSize(this.font(14.5))
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .layoutWeight(1)
                .alignItems(VerticalAlign.Center);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }

            if (this.branchName().length > 0) {
              Row({ space: 10 }) {
                Text(sessionStrings(this.strings.language).infoBranch)
                  .fontSize(this.font(13.5))
                  .fontColor(this.palette.ink3)
                  .constraintSize({ minWidth: 60 });
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'branch', iconSize: 14, tint: this.palette.ink2 });
                  Text(this.branchName())
                    .fontSize(this.font(14.5))
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .layoutWeight(1)
                .alignItems(VerticalAlign.Center);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 20, right: 20, top: 4, bottom: 16 });

          // Context section (omitted before first reply)
          if (this.usage() !== undefined) {
            this.Divider();
            Column({ space: 6 }) {
              Row({ space: 8 }) {
                Text(this.t('Context', '上下文'))
                  .fontSize(this.font(15))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Blank();
                Text(`${UsageFormat.count(this.usage()!.used, this.strings.language)} / ${UsageFormat.count(this.usageCapacity(), this.strings.language)}`)
                  .fontSize(this.font(13))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink3)
                  .maxLines(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              ContextBar({
                rows: [],
                hasBreakdown: false,
                buffer: 0,
                used: this.usage()!.used,
                capacity: Math.max(1, this.usageCapacity()),
                palette: this.palette,
                isDark: this.isDark,
              })
                .margin({ top: 4, bottom: 4 });

              this.ContextBreakdownRow(
                sessionStrings(this.strings.language).infoUsed,
                this.usage()!.used,
                Math.min(1, this.usage()!.used / Math.max(1, this.usageCapacity())),
                contextPieTint(Math.min(1, this.usage()!.used / Math.max(1, this.usageCapacity())), this.palette),
              );
              this.ContextBreakdownRow(
                sessionStrings(this.strings.language).infoRemaining,
                Math.max(0, this.usageCapacity() - this.usage()!.used),
                1 - Math.min(1, this.usage()!.used / Math.max(1, this.usageCapacity())),
                this.palette.selected,
              );
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 20, right: 20, top: 14, bottom: 14 });
          }

          // Prompt cache section (only while running with a live expiry)
          if (this.cacheSnapshot() !== null) {
            this.Divider();
            if (isLargeTextScale(this.store.textSizeIndex, this.systemFontScale)) {
              Column({ space: 4 }) {
                Text(this.t('Prompt cache', '提示词缓存'))
                  .fontSize(this.font(15))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.cacheSummary(this.cacheSnapshot()!))
                  .fontSize(this.font(13))
                  .fontColor(cachePhase(this.cacheSnapshot()!.expiry as CacheExpiry, this.nowMs) === 'ending'
                    ? this.palette.warning : this.palette.ink3)
                  .maxLines(3);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, top: 14, bottom: 14 });
            } else {
              Row({ space: 10 }) {
                Text(this.t('Prompt cache', '提示词缓存'))
                  .fontSize(this.font(15))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .flexShrink(0);
                Text(this.cacheSummary(this.cacheSnapshot()!))
                  .fontSize(this.font(13))
                  .fontColor(cachePhase(this.cacheSnapshot()!.expiry as CacheExpiry, this.nowMs) === 'ending'
                    ? this.palette.warning : this.palette.ink3)
                  .textAlign(TextAlign.End)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
              .padding({ left: 20, right: 20, top: 14, bottom: 14 });
            }
          }

          // Output speed section (omitted when unreported)
          if (this.thread.speed !== undefined) {
            this.Divider();
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                Text(this.t('Output speed', '输出速度'))
                  .fontSize(this.font(15))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Blank();
                Text(this.t('Last 12 requests', '最近 12 次请求'))
                  .fontSize(this.font(13))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Row({ space: 4 }) {
                    Text(`${this.thread.speed.last.approx ? '~' : ''}${Math.round(this.thread.speed.last.ms > 0 ? this.thread.speed.last.tokens * 1000 / this.thread.speed.last.ms : 0)}`)
                      .fontSize(this.font(26))
                      .fontWeight(FontWeight.Bold)
                      .fontColor(this.palette.ink);
                    Text('tok/s')
                      .fontSize(this.font(13.5))
                      .fontColor(this.palette.ink3)
                      .margin({ bottom: 3 });
                  }
                  .alignItems(VerticalAlign.Bottom);

                  Text(this.strings.language === 'zh-CN'
                    ? `${this.formatTokenInt(this.thread.speed.last.tokens)} tokens，用了 ${formatSpeedSeconds(this.thread.speed.last.ms)}`
                    : `${this.formatTokenInt(this.thread.speed.last.tokens)} tokens in ${formatSpeedSeconds(this.thread.speed.last.ms)}`)
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                Row({ space: 3 }) {
                  ForEach(this.thread.speed.recent, (reading: OutputSpeedReading, index: number) => {
                    Row()
                      .width(8)
                      .height(Math.max(3, 28 * reading.rate / this.speedPeak(this.thread.speed as OutputSpeed)))
                      .borderRadius(2)
                      .backgroundColor(index === (this.thread.speed?.recent.length ?? 0) - 1
                        ? this.palette.ink : this.palette.lineStrong);
                  }, (reading: OutputSpeedReading, index: number): string => `${index}:${reading.rate}`);
                }
                .height(28)
                .alignItems(VerticalAlign.Bottom)
                .flexShrink(0);
              }
              .width('100%')
              .alignItems(VerticalAlign.Bottom);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 20, right: 20, top: 14, bottom: 20 });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: 16 });
      }
      .align(Alignment.Top)
      .width('100%')
      .constraintSize({ maxHeight: 540 })
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .backgroundColor(this.palette.card);
  }
}
