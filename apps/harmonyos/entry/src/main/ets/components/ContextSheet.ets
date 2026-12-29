// Shows context fill & breakdown, skill/MCP estimates, Compact now & auto-compact threshold,
// session MCP servers with actions, live prompt cache countdown, output speed sparkline & stats,
// account plan limits, and session token totals/cost. Parts unsupported by older hosts stay out.

import { displayYuyuServerName, firstTokenAverageMs, generationSpeed, isBooleanOption, modelLine, shownEffortName } from '@yuyu/kit';
import type {
  ConfigChoice, McpLibraryServer, ModelWords, OutputSpeed, OutputSpeedReading, OutputSpeedTotals, PromptCacheDrop, SessionConfig,
  SessionTokenTotals, SessionUsage,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { friendlyErrorWords, friendlyServiceErrorWords } from '../state/ErrorWords';
import type { HostWireEvent } from '../state/LiveSessions';
import { parseMarketWireEvent } from '../state/McpProtocol';
import {
  cacheInfoWholeMinutes, cacheLifetime, cacheNextTickDelayMs, cachePhase, cacheRemainingMs, cacheRemainingShare,
  formatCacheClockTime, formatCacheCountdown, resolvePromptCacheSnapshot,
} from '../state/PromptCacheModel';
import type { CacheExpiry, PromptCacheSnapshot } from '../state/PromptCacheModel';
import {
  contextBreakdownBuffer, contextBreakdownList, contextBreakdownSources, contextBufferStripeColor,
  contextCategoryLabel, contextSourceColor, estimateTokenSum, formatAutoCompactLine, formatContextListItem, formatMcpTokensPerTurn,
  formatSessionCostLabel, formatSessionTokenLine, formatSpeedSeconds, isSubscribedSessionAccount, mcpServerHue,
  parseAutoCompactSettings, parseContextBreakdown, parseContextEstimates, parseModelRequestsOverview,
  parseSessionMcpServers,
} from '../state/SessionInfoModel';
import type {
  AutoCompactSettings, ContextBreakdown, ContextCategory, ContextEstimates, ContextList, ContextListItem,
  ModelRequestsOverview, SessionMcpAction, SessionMcpServer,
} from '../state/SessionInfoModel';
import { usageLimitsResetTime, usageLimitsWindowTitle } from '../state/UsageLimitsFormat';
import { formattedPlanPercent, usageLimitsForAgent, usageLimitsWindows } from '../state/UsageLimitsModel';
import type { UsageLimitsAgent, UsageLimitsCardWindow } from '../state/UsageLimitsModel';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { ContextBar, ContextPie, LimitRing, StripesView, contextPieTint } from './ContextMarks';
import { YuyuIcon } from './YuyuIcon';
import { McpConnectSheet } from './McpImportSheet';
import { McpToolReviewSheet } from './McpToolReviewSheet';
import { SiteIconBadge } from './SiteIconBadge';
import { TurnDots } from './TurnDots';
import { UsageFormat, usageText } from './UsageFormat';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

interface ContextRpcParams {
  sessionId: string;
}

interface AgentRpcParams {
  agentId: string;
}

interface McpServerActionParams {
  sessionId: string;
  serverId: string;
  action: SessionMcpAction;
}

interface AgentReadingView {
  agent: UsageLimitsAgent | null;
  windows: UsageLimitsCardWindow[];
}

interface CacheDetailView {
  text: string;
  warn: boolean;
}

interface McpStateDisplay {
  label: string;
  ink: string;
  tint: string;
}

@Component
export struct ContextSheet {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  /** The words for the model the session runs on; null while unknown. */
  @Prop modelWords: ModelWords | null = null;
  @Prop @Watch('onMetricsChanged') metricsKey: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @State private breakdown: ContextBreakdown | null = null;
  @State private breakdownFailure: string = '';
  @State private readingBreakdown: boolean = false;
  @State private estimates: ContextEstimates | null = null;
  @State private autoCompact: AutoCompactSettings | null = null;
  @State private overview: ModelRequestsOverview | null = null;
  @State private mcpServers: SessionMcpServer[] = [];
  @State private mcpApplying: boolean = false;
  @State private mcpFailure: string = '';
  @State private selectedList: ContextList | null = null;
  @State private reviewServerId: string = '';
  @State private reviewServerName: string = '';
  @State private reviewSheetOpen: boolean = false;
  @State private connectServerId: string = '';
  @State private connectServerName: string = '';
  @State private connectFlow: string = '';
  @State private connectSheetOpen: boolean = false;
  @State private nowMs: number = Date.now();
  private cacheTimer: number = -1;
  private alive: boolean = false;
  private breakdownGen: number = 0;
  private extrasGen: number = 0;
  private mcpGen: number = 0;
  private unsubEvents: HostEventUnsubscribe | null = null;
  onClose: () => void = () => {};
  onCompact: () => void = () => {};
  onOpenUsage: (hostId: string) => void = () => {};
  onManageMcp: (hostId: string) => void = () => {};
  onOpenMcpServer: (hostId: string, serverId: string) => void = () => {};

  aboutToAppear(): void {
    this.alive = true;
    this.nowMs = Date.now();
    this.scheduleCacheTick();
    this.unsubEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (!this.alive || hId !== this.hostId()) return;
      const parsed = parseMarketWireEvent(ev.type, ev.raw);
      if (parsed !== null &&
        (parsed.kind === 'market.mcpToolsChanged' || parsed.kind === 'market.connectionChanged')) {
        void this.loadMcpServers();
      }
    });
    void this.loadBreakdown();
    void this.loadExtras();
    void this.loadMcpServers();
  }

  aboutToDisappear(): void {
    this.alive = false;
    clearTimeout(this.cacheTimer);
    this.cacheTimer = -1;
    if (this.unsubEvents !== null) {
      this.unsubEvents();
      this.unsubEvents = null;
    }
  }

  onMetricsChanged(): void {
    this.nowMs = Date.now();
    this.scheduleCacheTick();
    void this.loadBreakdown();
    void this.loadMcpServers();
  }

  private t(en: string, zh: string): string {
    return usageText(this.strings.language, en, zh);
  }

  private font(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private hostId(): string {
    return this.store.activeSummary?.hostId ?? '';
  }

  private rawSessionId(): string {
    const hostId = this.hostId();
    if (hostId.length > 0 && this.sessionId.startsWith(hostId + '/')) {
      return this.sessionId.substring(hostId.length + 1);
    }
    return this.sessionId;
  }

  private connected(): boolean {
    return this.store.isLive(this.sessionId);
  }

  private isRunning(): boolean {
    const status = this.store.activeThread.status;
    return status === 'running' || status === 'awaiting_permission';
  }

  private agentReading(): AgentReadingView {
    const hostId = this.hostId();
    const agentId = this.store.activeSummary?.agentId ?? '';
    if (!hostId || !agentId) return { agent: null, windows: [] };
    const reading = usageLimitsForAgent(this.store.usageLimitHosts, hostId, agentId);
    return { agent: reading.agent, windows: usageLimitsWindows(reading.limits, this.nowMs) };
  }

  private usage(): SessionUsage | undefined {
    const u = this.store.activeThread.usage;
    if (u !== undefined) return u;
    const pct = this.store.activeThread.contextPercent ?? this.store.activeSummary?.contextPercent ?? 0;
    if (pct > 0) return { used: Math.round(pct), size: 100 };
    return undefined;
  }

  private cacheSnapshot(): PromptCacheSnapshot {
    const reading = this.agentReading();
    return resolvePromptCacheSnapshot(this.store.activeThread, this.store.activeSummary, reading.agent?.account,
      this.store.onPhoneClock(this.hostId(), 0));
  }

  private scheduleCacheTick(): void {
    clearTimeout(this.cacheTimer);
    this.cacheTimer = -1;
    if (!this.alive) return;
    const expiry = this.cacheSnapshot().expiry;
    if (expiry === null) return;
    const wait = cacheNextTickDelayMs(expiry, Date.now());
    if (wait === null) return;
    this.cacheTimer = setTimeout((): void => {
      if (!this.alive) return;
      this.nowMs = Date.now();
      this.scheduleCacheTick();
    }, Math.ceil(wait));
  }

  private async loadBreakdown(): Promise<void> {
    const usage = this.store.activeThread.usage;
    const hostId = this.hostId();
    const rawId = this.rawSessionId();
    if (!hostId || !rawId || !this.connected() || usage === undefined || usage.pending === true || this.isRunning()) {
      return;
    }
    const gen = ++this.breakdownGen;
    this.readingBreakdown = true;
    try {
      const params: ContextRpcParams = { sessionId: rawId };
      const raw = await this.store.requestHost(hostId, 'sessions.context', params);
      if (!this.alive || gen !== this.breakdownGen) return;
      this.breakdown = parseContextBreakdown(raw);
      this.breakdownFailure = '';
    } catch (error) {
      if (!this.alive || gen !== this.breakdownGen) return;
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('unknown_method')) {
        this.breakdown = null;
        this.breakdownFailure = '';
      } else {
        this.breakdown = null;
        this.breakdownFailure = friendlyErrorWords(error, this.strings.language);
      }
    } finally {
      if (this.alive && gen === this.breakdownGen) {
        this.readingBreakdown = false;
      }
    }
  }

  private async loadExtras(): Promise<void> {
    const hostId = this.hostId();
    const rawId = this.rawSessionId();
    const agentId = this.store.activeSummary?.agentId ?? '';
    if (!hostId || !rawId || !this.connected()) return;
    const gen = ++this.extrasGen;
    const sessionParams: ContextRpcParams = { sessionId: rawId };
    const agentParams: AgentRpcParams = { agentId };

    const results: Array<Object | null> = await Promise.all([
      this.store.requestHost(hostId, 'sessions.contextEstimates', sessionParams).catch((): Object | null => null),
      agentId ? this.store.requestHost(hostId, 'agents.autoCompact', agentParams).catch((): Object | null => null) : Promise.resolve(null),
      this.store.requestHost(hostId, 'sessions.modelRequestsOverview', sessionParams).catch((): Object | null => null),
    ]);
    if (!this.alive || gen !== this.extrasGen) return;
    this.estimates = parseContextEstimates(results[0]);
    this.autoCompact = parseAutoCompactSettings(results[1]);
    this.overview = parseModelRequestsOverview(results[2]);
  }

  private async openSignIn(server: SessionMcpServer): Promise<void> {
    const hostId = this.hostId();
    const servers = await this.store.fetchMcpLibraryServers(hostId).catch((): McpLibraryServer[] => []);
    if (!this.alive || this.hostId() !== hostId) return;
    const saved = servers.find((s: McpLibraryServer): boolean => s.id === server.serverId);
    if (!saved?.spec.oauthFlow || saved.spec.type === 'stdio') {
      this.onOpenMcpServer(hostId, server.serverId);
      return;
    }
    this.connectServerId = server.serverId;
    this.connectServerName = this.mcpDisplayName(server, true);
    this.connectFlow = saved.spec.oauthFlow;
    this.connectSheetOpen = true;
  }

  private mcpDisplayName(server: SessionMcpServer, preferTitle: boolean = false): string {
    const raw = preferTitle ? (server.title || server.name) : server.name;
    return displayYuyuServerName(raw, this.strings.language === 'zh-CN');
  }

  private async loadMcpServers(): Promise<void> {
    const hostId = this.hostId();
    const rawId = this.rawSessionId();
    if (!hostId || !rawId || !this.connected()) return;
    const gen = ++this.mcpGen;
    try {
      const params: ContextRpcParams = { sessionId: rawId };
      const raw = await this.store.requestHost(hostId, 'sessions.mcpServers', params);
      if (!this.alive || gen !== this.mcpGen) return;
      this.mcpServers = parseSessionMcpServers(raw);
    } catch {
      // Older hosts without sessions.mcpServers keep the section hidden.
    }
  }

  private async actMcp(server: SessionMcpServer, action: SessionMcpAction): Promise<void> {
    const hostId = this.hostId();
    const rawId = this.rawSessionId();
    if (!hostId || !rawId || !this.connected()) return;
    try {
      const params: McpServerActionParams = { sessionId: rawId, serverId: server.serverId, action };
      await this.store.requestHost(hostId, 'sessions.mcpServer', params);
      if (this.alive) this.mcpFailure = '';
    } catch (error) {
      if (this.alive) {
        const msg = friendlyServiceErrorWords(error, this.strings.language, 'mcp');
        this.mcpFailure = `${this.mcpDisplayName(server)}: ${msg}`;
      }
    }
    await this.loadMcpServers();
  }

  private async applyMcp(): Promise<void> {
    const hostId = this.hostId();
    const rawId = this.rawSessionId();
    if (!hostId || !rawId || !this.connected() || this.mcpApplying) return;
    this.mcpApplying = true;
    try {
      const params: ContextRpcParams = { sessionId: rawId };
      await this.store.requestHost(hostId, 'sessions.applyMcp', params);
      if (this.alive) this.mcpFailure = '';
      await this.loadMcpServers();
    } catch (error) {
      if (this.alive) {
        const msg = friendlyServiceErrorWords(error, this.strings.language, 'mcp');
        this.mcpFailure = this.t(`Could not use the servers now: ${msg}`, `目前无法启用这些服务器：${msg}`);
      }
    } finally {
      if (this.alive) this.mcpApplying = false;
    }
  }

  private headingSubtitle(): string {
    const summary = this.store.activeSummary;
    if (!summary) return '';
    const config = this.store.activeThread.config ?? [];
    const modelOption = config.find((opt: SessionConfig): boolean => opt.category === 'model' && !isBooleanOption(opt));
    const modelChoice = modelOption?.choices.find((c: ConfigChoice): boolean => c.value === modelOption.value);
    const rawModel = typeof modelOption?.value === 'string' && modelOption.value.length > 0 ? modelOption.value : summary.model;
    const modelName = this.modelWords !== null ? modelLine(this.modelWords) : modelChoice?.name
      ?? this.store.formatModelChoiceLabel(summary.hostId, summary.agentId, rawModel)
      ?? rawModel;
    const effortOption = config.find((opt: SessionConfig): boolean => opt.category === 'thought_level' && !isBooleanOption(opt));
    const effortName = effortOption ? (shownEffortName(effortOption) ?? '') : '';
    const modelAndEffort = [modelName, effortName].filter((part: string): boolean => part.length > 0).join(' ');
    const reading = this.agentReading();
    const harnessName = reading.agent?.harnessName ?? summary.agentName;
    const requests = this.overview?.requests !== undefined
      ? this.t(`${this.overview.requests} requests`, `${this.overview.requests} 个请求`) : '';
    return [harnessName, modelAndEffort, requests].filter((part: string): boolean => part.length > 0).join(' · ');
  }

  private modelRawValue(): string | undefined {
    const option = (this.store.activeThread.config ?? []).find((opt: SessionConfig): boolean => opt.category === 'model');
    return typeof option?.value === 'string' && option.value.length > 0 ? option.value : this.store.activeSummary?.model;
  }

  private canCompact(): boolean {
    return (this.store.activeThread.commands ?? []).some((cmd): boolean => cmd.name === 'compact');
  }

  private isSubscribedAccount(): boolean {
    return isSubscribedSessionAccount(this.agentReading().agent);
  }

  private sessionCostLabel(usage: SessionUsage): string {
    return formatSessionCostLabel(
      usage,
      this.isSubscribedAccount(),
      this.overview?.costUsd,
      this.strings.language,
    );
  }

  private formattedCacheRemaining(remainingMs: number): string {
    const mins = cacheInfoWholeMinutes(remainingMs);
    if (mins !== null) return this.t(`${mins} min`, `${mins} 分钟`);
    return formatCacheCountdown(remainingMs);
  }

  private cacheDetail(snapshot: PromptCacheSnapshot): CacheDetailView {
    const expiry = snapshot.expiry;
    const hit = snapshot.hit;
    const drop = snapshot.drop;
    const phase = expiry !== null ? cachePhase(expiry, this.nowMs) : null;
    const expired = phase === 'expired';
    const running = this.isRunning();
    const warn = expired ? !running : !running && (phase === 'ending' || drop !== null);

    if (expiry !== null) {
      if (expired) {
        return {
          text: expiry.estimate ? this.t('Probably expired', '可能已过期') : this.t('Expired', '已过期'),
          warn,
        };
      }
      const remaining = this.formattedCacheRemaining(cacheRemainingMs(expiry, this.nowMs));
      const remLabel = expiry.estimate ? this.t(`About ${remaining} left`, `约剩 ${remaining}`) : this.t(`${remaining} left`, `剩余 ${remaining}`);
      if (hit !== null) {
        return { text: this.t(`${hit.percent}% hit · ${remLabel}`, `${hit.percent}% 命中 · ${remLabel}`), warn };
      }
      if (snapshot.cachedContextTokens > 0) {
        const count = UsageFormat.count(snapshot.cachedContextTokens, this.strings.language);
        return { text: this.t(`${remLabel} · ${count} tokens cached`, `${remLabel} · 已缓存 ${count} token`), warn };
      }
      return { text: remLabel, warn };
    }
    if (hit !== null) {
      return { text: this.t(`${hit.percent}% hit`, `${hit.percent}% 命中`), warn };
    }
    return { text: '', warn: false };
  }

  private cacheRetentionText(expiry: CacheExpiry | null): string {
    if (expiry === null) return this.t('Dynamic lifetime', '动态保留');
    const life = cacheLifetime(expiry);
    if (life === null) return this.t('Dynamic lifetime', '动态保留');
    if (life.unit === 'hours') {
      if (life.estimate) {
        return this.t(life.count === 1 ? 'Lasts about 1 hour' : `Lasts about ${life.count} hours`, `约保留 ${life.count} 小时`);
      }
      return this.t(life.count === 1 ? 'Lasts 1 hour' : `Lasts ${life.count} hours`, `保留 ${life.count} 小时`);
    }
    return life.estimate
      ? this.t(`Lasts about ${life.count} min`, `约保留 ${life.count} 分钟`)
      : this.t(`Lasts ${life.count} min`, `保留 ${life.count} 分钟`);
  }

  private mcpStateInfo(server: SessionMcpServer): McpStateDisplay | null {
    switch (server.state.kind) {
      // color-role: a server that is up, not an agent at work
      case 'running': return { label: this.t('Connected', '已连接'), ink: this.palette.success, tint: this.palette.successTint };
      case 'idle': return { label: this.t('Idle', '空闲'), ink: this.palette.ink3, tint: this.palette.subtle };
      case 'starting': return { label: this.t('Starting…', '正在启动…'), ink: this.palette.ink3, tint: this.palette.subtle };
      case 'needs-sign-in': return { label: this.t('Needs sign-in', '需要登录'), ink: this.palette.warning, tint: this.palette.warningTint };
      case 'by-agent': return { label: this.t('Run by the agent', '由智能体运行'), ink: this.palette.ink3, tint: this.palette.subtle };
      case 'error':
        if (server.state.held === true) {
          return { label: yuyuUiCopy(this.strings.language).mcpKeysHeld, ink: this.palette.warning, tint: this.palette.warningTint };
        }
        return { label: server.state.reason || this.t('Error', '错误'), ink: this.palette.danger, tint: this.palette.dangerTint };
      default: return null;
    }
  }

  private mcpRestText(server: SessionMcpServer): string {
    const parts: string[] = [];
    if (server.state.held === true) {
      parts.push(yuyuUiCopy(this.strings.language).mcpKeysHeldWhere
        .replace('{computer}', this.store.hostById(this.hostId())?.name ?? this.t('the computer', '电脑')));
    }
    if (server.tools !== undefined) {
      parts.push(this.t(`${server.tools} tools`, `${server.tools} 个工具`));
    }
    if (server.tokens !== undefined) {
      const k = formatMcpTokensPerTurn(server.tokens);
      parts.push(this.t(`~${k} tokens / turn`, `每轮约 ${k} token`));
    }
    return parts.map((p: string): string => `· ${p}`).join(' ');
  }

  private dropReasonText(drop: PromptCacheDrop): string {
    const before = Math.min(100, Math.max(0, Math.round(drop.baselineShare * 100)));
    const after = Math.min(100, Math.max(0, Math.round(drop.currentShare * 100)));
    const parts: string[] = [`${before}% → ${after}%`];
    if (drop.reason === 'model_changed') parts.push(this.t('Model changed', '已切换模型'));
    else if (drop.reason === 'compacted') parts.push(this.t('Context compacted', '上下文已压缩'));
    else if (drop.reason === 'expired') parts.push(this.t('Cache expired mid-turn', '本轮中缓存已过期'));
    if (drop.extraCostUsd !== undefined && drop.extraCostUsd >= 0.01) {
      const usd = UsageFormat.usd(drop.extraCostUsd);
      parts.push(this.t(`~${usd} extra at API prices`, `按 API 价格多出约 ${usd}`));
    }
    return parts.join(' · ');
  }

  private speedRate(totals: OutputSpeedTotals): string {
    const rate = totals.ms > 0 ? totals.tokens * 1000 / totals.ms : 0;
    return `${totals.approx > 0 ? '~' : ''}${Math.round(rate)} tok/s`;
  }

  private speedPeak(speed: OutputSpeed): number {
    let top = 1;
    for (const reading of speed.recent) {
      if (reading.rate > top) top = reading.rate;
    }
    return top;
  }

  private speedGenerationRate(): number | undefined {
    const speed = this.store.activeThread.speed;
    return speed !== undefined ? generationSpeed(speed.last) : undefined;
  }

  private speedFirstTokenAverage(): string | undefined {
    const ft = this.store.activeThread.speed?.firstToken;
    const avgMs = firstTokenAverageMs(ft);
    if (ft === undefined || avgMs === undefined) return undefined;
    const seconds = (avgMs / 1000).toFixed(1);
    return this.t(
      `${seconds} s · ${ft.requests} ${ft.requests === 1 ? 'request' : 'requests'}`,
      `${seconds} 秒 · ${ft.requests} 次请求`,
    );
  }

  private maxLimitWindow(windows: UsageLimitsCardWindow[]): UsageLimitsCardWindow | null {
    if (windows.length === 0) return null;
    let best = windows[0];
    for (let i = 1; i < windows.length; i++) {
      if (windows[i].percent > best.percent) best = windows[i];
    }
    return best;
  }

  @Builder
  private Divider() {
    Row()
      .width('100%')
      .height(0.5)
      .backgroundColor(this.palette.lineSubtle);
  }

  @Builder
  private DetailListView() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Button() {
          YuyuIcon({ icon: 'back', iconSize: 18, tint: this.palette.ink });
        }
        .type(ButtonType.Circle)
        .width(32)
        .height(32)
        .backgroundColor(this.palette.subtle)
        .accessibilityText(this.strings.back)
        .onClick(() => { this.selectedList = null; });
        Text(this.selectedList ? contextCategoryLabel(this.selectedList.name, this.strings.language) : '')
          .fontSize(this.font(17))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Button() {
          YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
        }
        .type(ButtonType.Circle)
        .width(32)
        .height(32)
        .backgroundColor(this.palette.subtle)
        .accessibilityText(this.t('Close', '关闭'))
        .onClick(() => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 18, bottom: 12 })
      .alignItems(VerticalAlign.Center);

      this.Divider();

      Scroll() {
        Column({ space: 0 }) {
          ForEach(this.selectedList?.items ?? [], (item: ContextListItem, index: number) => {
            if (index > 0) {
              Row().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle);
            }
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(formatContextListItem(item, this.selectedList?.name ?? '', this.strings.language).name)
                  .fontSize(this.font(13.5))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                if (formatContextListItem(item, this.selectedList?.name ?? '', this.strings.language).detail !== undefined) {
                  Text(formatContextListItem(item, this.selectedList?.name ?? '', this.strings.language).detail ?? '')
                    .fontSize(this.font(12))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
              Text(item.tokens)
                .fontSize(this.font(13))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink3)
                .flexShrink(0);
            }
            .width('100%')
            .padding({ top: 10, bottom: 10 })
            .alignItems(VerticalAlign.Top);
          }, (item: ContextListItem, index: number): string => `${index}:${item.name}:${item.tokens}:${this.strings.language}`);
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 6, bottom: 28 });
      }
      .align(Alignment.Top)
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }

  build() {
    if (this.selectedList !== null) {
      this.DetailListView();
    } else {
      Column({ space: 0 }) {
        // Sheet header: agent mark, "Session info", subtitle, close button.
        Row({ space: 10 }) {
          if (this.store.activeSummary !== undefined) {
            if (agentMarkMedia(this.store.activeSummary.agentId, this.isDark) !== null) {
              Image(agentMarkMedia(this.store.activeSummary.agentId, this.isDark) as Resource)
                .width(22)
                .height(22)
                .objectFit(ImageFit.Contain)
                .margin({ top: 2 });
            } else {
              Stack({ alignContent: Alignment.Center }) {
                Text(this.store.activeSummary.agentName.substring(0, 1).toUpperCase())
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
              }
              .width(22)
              .height(22)
              .borderRadius(11)
              .backgroundColor(this.palette.subtle)
              .margin({ top: 2 });
            }
          }
          Column({ space: 2 }) {
            Text(this.t('Session info', '会话信息'))
              .fontSize(this.font(17))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink);
            if (this.headingSubtitle().length > 0) {
              Text(this.headingSubtitle())
                .fontSize(this.font(12.5))
                .fontColor(this.palette.ink3)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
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
          .accessibilityText(this.t('Close', '关闭'))
          .onClick(() => this.onClose());
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding({ left: 20, right: 20, top: 18, bottom: 12 });

        Scroll() {
          Column({ space: 0 }) {
            // MARK: 1. Context section
            if (this.usage() !== undefined) {
              this.Divider();
              Column({ space: 0 }) {
                Row({ space: 7 }) {
                  ContextPie({
                    share: this.usage()?.pending === true ? 0 :
                      ((this.usage()?.size ?? 0) > 0 ? (this.usage()?.used ?? 0) / (this.usage()?.size ?? 1) : 0),
                    pieSize: 15,
                    palette: this.palette,
                  });
                  Text(this.t('Context', '上下文'))
                    .fontSize(this.font(14.5))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Blank();
                  if (this.usage()?.pending === true) {
                    Text(this.t('Waiting for next reply', '等待下次回复'))
                      .fontSize(this.font(12.5))
                      .fontColor(this.palette.ink3)
                      .maxLines(1);
                  } else {
                    Text() {
                      Span(`${UsageFormat.count(this.usage()?.used ?? 0, this.strings.language)}${this.strings.language === 'zh-CN' ? ' / ' : ' of '}${UsageFormat.count(this.usage()?.size ?? 0, this.strings.language)} · `)
                        .fontColor(this.palette.ink3);
                      Span(`${Math.round(((this.usage()?.size ?? 0) > 0 ? (this.usage()?.used ?? 0) / (this.usage()?.size ?? 1) : 0) * 100)}%`)
                        .fontColor(contextPieTint(
                          (this.usage()?.size ?? 0) > 0 ? (this.usage()?.used ?? 0) / (this.usage()?.size ?? 1) : 0,
                          this.palette));
                    }
                    .fontSize(this.font(12.5))
                    .maxLines(1);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center)
                .padding({ top: 14, bottom: 8 });

                ContextBar({
                  rows: !this.isRunning() && this.breakdown !== null ? contextBreakdownSources(this.breakdown) : [],
                  hasBreakdown: !this.isRunning() && this.breakdown !== null && contextBreakdownSources(this.breakdown).length > 0,
                  buffer: !this.isRunning() && this.breakdown !== null ? contextBreakdownBuffer(this.breakdown) : 0,
                  used: this.usage()?.pending === true ? 0 : (this.usage()?.used ?? 0),
                  capacity: Math.max(1, this.usage()?.size ?? 1),
                  palette: this.palette,
                  isDark: this.isDark,
                })
                  .margin({ top: 2, bottom: 11 });

                if (this.usage()?.pending === true) {
                  Text(this.t(
                    'Waiting for the next model response to measure the compacted context.',
                    '等待模型下次回复以测量压缩后的上下文。'))
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                } else if (!this.isRunning() && this.breakdown !== null && contextBreakdownSources(this.breakdown).length > 0) {
                  Column({ space: 0 }) {
                    ForEach(contextBreakdownSources(this.breakdown), (category: ContextCategory) => {
                      Row({ space: 8 }) {
                        Row()
                          .width(9)
                          .height(9)
                          .borderRadius(2.5)
                          .backgroundColor(contextSourceColor(category.name, this.isDark));
                        Text(contextCategoryLabel(category.name, this.strings.language))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                        if (this.breakdown !== null && contextBreakdownList(this.breakdown, category.name) !== null) {
                          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
                        }
                        Blank();
                        Text(UsageFormat.count(category.tokens, this.strings.language))
                          .fontSize(this.font(14))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                        Text(`${Math.round(((this.usage()?.size ?? 0) > 0 ? category.tokens / (this.usage()?.size ?? 1) : 0) * 100)}%`)
                          .fontSize(this.font(14))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .textAlign(TextAlign.End)
                          .constraintSize({ minWidth: 34 });
                      }
                      .width('100%')
                      .constraintSize({ minHeight: 28 })
                      .alignItems(VerticalAlign.Center)
                      .onClick(() => {
                        if (this.breakdown !== null) {
                          const found = contextBreakdownList(this.breakdown, category.name);
                          if (found !== null) this.selectedList = found;
                        }
                      });
                    }, (category: ContextCategory): string => `${category.name}:${category.tokens}`);

                    if (contextBreakdownBuffer(this.breakdown) > 0) {
                      Row({ space: 8 }) {
                        StripesView({
                          stripeColor: contextBufferStripeColor(this.isDark),
                          stripeWidth: 2,
                          viewWidth: 9,
                          viewHeight: 9,
                          cornerRadius: 2.5,
                        });
                        Text(this.t('Autocompact buffer', '自动压缩预留'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink)
                          .maxLines(1);
                        Blank();
                        Text(UsageFormat.count(contextBreakdownBuffer(this.breakdown), this.strings.language))
                          .fontSize(this.font(14))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                        Text(`${Math.round(((this.usage()?.size ?? 0) > 0 ? contextBreakdownBuffer(this.breakdown) / (this.usage()?.size ?? 1) : 0) * 100)}%`)
                          .fontSize(this.font(14))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .textAlign(TextAlign.End)
                          .constraintSize({ minWidth: 34 });
                      }
                      .width('100%')
                      .constraintSize({ minHeight: 28 })
                      .alignItems(VerticalAlign.Center);
                    }

                    Row({ space: 8 }) {
                      Row()
                        .width(9)
                        .height(9)
                        .borderRadius(2.5)
                        .backgroundColor(this.palette.selected);
                      Text(this.t('Free', '空闲'))
                        .fontSize(this.font(14))
                        .fontColor(this.palette.ink3)
                        .maxLines(1);
                      Blank();
                      Text(UsageFormat.count(
                        Math.max(0, (this.usage()?.size ?? 0) - (this.usage()?.used ?? 0) - contextBreakdownBuffer(this.breakdown)),
                        this.strings.language))
                        .fontSize(this.font(14))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3);
                      Text(`${Math.round(((this.usage()?.size ?? 0) > 0 ? Math.max(0, (this.usage()?.size ?? 0) - (this.usage()?.used ?? 0) - contextBreakdownBuffer(this.breakdown)) / (this.usage()?.size ?? 1) : 0) * 100)}%`)
                        .fontSize(this.font(14))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3)
                        .textAlign(TextAlign.End)
                        .constraintSize({ minWidth: 34 });
                    }
                    .width('100%')
                    .constraintSize({ minHeight: 28 })
                    .alignItems(VerticalAlign.Center);
                  }
                  .width('100%');
                } else if (this.isRunning()) {
                  Text(this.t('What fills the context shows between turns.', '上下文明细在两轮之间显示。'))
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                } else if (this.breakdownFailure.length > 0) {
                  Row({ space: 8 }) {
                    Text(this.t(`Couldn't break the context down: ${this.breakdownFailure}`, `无法获取上下文明细：${this.breakdownFailure}`))
                      .fontSize(this.font(12.5))
                      .fontColor(this.palette.ink2)
                      .layoutWeight(1);
                    Text(this.t('Try again', '重试'))
                      .fontSize(this.font(12.5))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .onClick(() => { void this.loadBreakdown(); });
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);
                } else if (this.readingBreakdown) {
                  Row({ space: 8 }) {
                    TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 14 });
                    Text(this.t('Reading what fills the context…', '正在读取上下文明细…'))
                      .fontSize(this.font(12.5))
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);
                }

                // Estimates (Skills / MCP servers)
                if (estimateTokenSum(this.estimates?.skills) + estimateTokenSum(this.estimates?.mcpServers) > 0) {
                  Column({ space: 2 }) {
                    if (estimateTokenSum(this.estimates?.skills) > 0) {
                      Row({ space: 12 }) {
                        Text(this.t('Skills, estimated', 'Skills (估算)'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink3);
                        Blank();
                        Text(`~${UsageFormat.count(estimateTokenSum(this.estimates?.skills), this.strings.language)}`)
                          .fontSize(this.font(14))
                          .fontWeight(FontWeight.Medium)
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                      }
                      .width('100%')
                      .padding({ top: 3, bottom: 3 });
                    }
                    if (estimateTokenSum(this.estimates?.mcpServers) > 0) {
                      Row({ space: 12 }) {
                        Text(this.t('MCP servers, estimated', 'MCP 服务器 (估算)'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink3);
                        Blank();
                        Text(`~${UsageFormat.count(estimateTokenSum(this.estimates?.mcpServers), this.strings.language)}`)
                          .fontSize(this.font(14))
                          .fontWeight(FontWeight.Medium)
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                      }
                      .width('100%')
                      .padding({ top: 3, bottom: 3 });
                    }
                  }
                  .width('100%')
                  .padding({ top: 6 });
                }

                // Compact now button & auto-compact threshold
                if (this.canCompact() || formatAutoCompactLine(this.autoCompact, this.modelRawValue(), this.strings.language) !== null) {
                  Row({ space: 10 }) {
                    if (this.canCompact()) {
                      Row({ space: 6 }) {
                        YuyuIcon({ icon: 'compact', iconSize: 15, tint: this.palette.ink });
                        Text(this.t('Compact now', '立即压缩'))
                          .fontSize(this.font(13.5))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                      }
                      .height(34)
                      .padding({ left: 12, right: 12 })
                      .borderRadius(10)
                      .border({ width: 0.5, color: this.palette.lineStrong })
                      .backgroundColor(Color.Transparent)
                      .opacity(!this.isRunning() && this.connected() ? 1 : 0.45)
                      .onClick(() => {
                        if (!this.isRunning() && this.connected()) {
                          this.onCompact();
                        }
                      });
                    }
                    if (formatAutoCompactLine(this.autoCompact, this.modelRawValue(), this.strings.language) !== null) {
                      Text(formatAutoCompactLine(this.autoCompact, this.modelRawValue(), this.strings.language) ?? '')
                        .fontSize(this.font(12.5))
                        .fontColor(this.palette.ink3)
                        .layoutWeight(1)
                        .maxLines(2);
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center)
                  .padding({ top: 10 });
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, bottom: 14 });
            }

            // MARK: 2. MCP servers section
            if (this.mcpServers.length > 0 || (this.store.activeThread.mcpChanged?.length ?? 0) > 0) {
              this.Divider();
              Column({ space: 0 }) {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'mcp', iconSize: 15, tint: this.palette.ink2 });
                  Text() {
                    Span(this.t('MCP servers', 'MCP 服务器'))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    if (this.mcpServers.length > 0) {
                      Span(` ${this.mcpServers.length}`)
                        .fontWeight(FontWeight.Regular)
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .fontSize(this.font(14.5));
                  Blank();
                  if (this.hostId().length > 0) {
                    Text(this.t('Manage', '管理'))
                      .fontSize(this.font(13))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .onClick((): void => {
                        const hId = this.hostId();
                        this.onClose();
                        if (hId.length > 0) this.onManageMcp(hId);
                      });
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center)
                .padding({ top: 14, bottom: 8 })
                .bindSheet($$this.connectSheetOpen, this.McpConnectSheetBuilder, {
                  height: SheetSize.MEDIUM,
                  showClose: false,
                  backgroundColor: this.palette.app,
                });

                ForEach(this.mcpServers, (server: SessionMcpServer, index: number) => {
                  if (index > 0) {
                    Row().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle);
                  }
                  Row({ space: 10 }) {
                    Row({ space: 10 }) {
                      if (server.site !== undefined && server.site.length > 0) {
                        SiteIconBadge({
                          url: server.site,
                          iconSize: 24,
                          tint: this.palette.ink3,
                        });
                      } else {
                        Stack({ alignContent: Alignment.Center }) {
                          if (server.name.toLowerCase().includes('github')) {
                            YuyuIcon({ icon: 'github', iconSize: 16, tint: this.palette.ink });
                          } else {
                            YuyuIcon({ icon: 'mcp', iconSize: 14, tint: mcpServerHue(server.serverId) });
                          }
                        }
                        .width(26)
                        .height(26)
                        .borderRadius(7)
                        .backgroundColor(server.name.toLowerCase().includes('github')
                          ? this.palette.subtle
                          : `#24${mcpServerHue(server.serverId).substring(1)}`);
                      }

                      Column({ space: 2 }) {
                        Row({ space: 6 }) {
                          Text(this.mcpDisplayName(server))
                            .fontSize(this.font(14.5))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                          if (server.project) {
                            Text(this.t("This project's", '此项目'))
                              .fontSize(this.font(11))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink3)
                              .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                              .borderRadius(5)
                              .border({ width: 0.5, color: this.palette.lineStrong });
                          }
                        }
                        if (server.off) {
                          Text(this.t('Off for this session', '本次会话已关闭'))
                            .fontSize(this.font(12.5))
                            .fontColor(this.palette.ink3)
                            .maxLines(1);
                        } else if (server.heldChangeCount > 0) {
                          Text(this.t(`${server.heldChangeCount} tools changed, held back`, `${server.heldChangeCount} 个工具已更改，已暂缓`))
                            .fontSize(this.font(11.5))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.warning)
                            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                            .borderRadius(6)
                            .backgroundColor(this.palette.warningTint)
                            .maxLines(1);
                        } else {
                          Row({ space: 6 }) {
                            if (this.mcpStateInfo(server) !== null) {
                              Text(this.mcpStateInfo(server)?.label ?? '')
                                .fontSize(this.font(11.5))
                                .fontWeight(FontWeight.Medium)
                                .fontColor(this.mcpStateInfo(server)?.ink ?? this.palette.ink3)
                                .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
                                .backgroundColor(this.mcpStateInfo(server)?.tint ?? this.palette.subtle)
                                .borderRadius(999)
                                .maxLines(1)
                                .textOverflow({ overflow: TextOverflow.Ellipsis })
                                .constraintSize({ maxWidth: 135 });
                            }
                            if (this.mcpRestText(server).length > 0) {
                              Text(this.mcpRestText(server))
                                .fontSize(this.font(12.5))
                                .fontColor(this.palette.ink3)
                                .maxLines(1)
                                .textOverflow({ overflow: TextOverflow.Ellipsis })
                                .layoutWeight(1);
                            }
                          }
                          .width('100%')
                          .alignItems(VerticalAlign.Center);
                        }
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                    }
                    .layoutWeight(1)
                    .opacity(server.off ? 0.45 : 1);

                    if (server.off) {
                      Button(this.t('Turn on', '开启'))
                        .height(28)
                        .fontSize(this.font(12.5))
                        .fontColor(this.palette.ink)
                        .backgroundColor(this.palette.subtle)
                        .border({ width: 0.5, color: this.palette.lineStrong })
                        .borderRadius(8)
                        .enabled(this.connected())
                        .onClick(() => { void this.actMcp(server, 'on'); });
                    } else if (server.heldChangeCount > 0) {
                      Button(this.t('Review', '审查'))
                        .height(28)
                        .fontSize(this.font(12.5))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.primaryInk)
                        .backgroundColor(this.palette.primaryBg)
                        .borderRadius(8)
                        .enabled(this.connected())
                        .onClick((): void => {
                          this.reviewServerId = server.serverId;
                          this.reviewServerName = this.mcpDisplayName(server, true);
                          this.reviewSheetOpen = true;
                        });
                    } else if (server.state.kind === 'needs-sign-in') {
                      Button(this.t('Sign in', '登录'))
                        .height(28)
                        .fontSize(this.font(12.5))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.primaryInk)
                        .backgroundColor(this.palette.primaryBg)
                        .borderRadius(8)
                        .enabled(this.connected())
                        .onClick((): void => {
                          void this.openSignIn(server);
                        });
                    } else {
                      Button() {
                        YuyuIcon({ icon: 'more', iconSize: 16, tint: this.palette.ink3 });
                      }
                      .width(30)
                      .height(30)
                      .backgroundColor(Color.Transparent)
                      .enabled(this.connected())
                      .accessibilityText(this.t(`More for ${this.mcpDisplayName(server)}`, `${this.mcpDisplayName(server)} 更多操作`))
                      .bindMenu([
                        {
                          value: this.t('Open server page', '打开服务器详情'),
                          enabled: !server.project,
                          action: (): void => {
                            const hId = this.hostId();
                            this.onClose();
                            if (hId.length > 0) this.onOpenMcpServer(hId, server.serverId);
                          },
                        },
                        {
                          value: this.t('Reconnect', '重新连接'),
                          enabled: server.routed,
                          action: (): void => { void this.actMcp(server, 'reconnect'); },
                        },
                        {
                          value: this.t('Turn off for this session', '本次会话关闭'),
                          enabled: server.routed,
                          action: (): void => { void this.actMcp(server, 'off'); },
                        },
                      ]);
                    }
                  }
                  .width('100%')
                  .constraintSize({ minHeight: 52 })
                  .alignItems(VerticalAlign.Center);
                }, (server: SessionMcpServer): string => `${server.serverId}:${server.state.kind}:${server.state.held === true}:${server.off}:${server.tools}:${server.tokens}`);

                if ((this.store.activeThread.mcpChanged?.length ?? 0) > 0) {
                  Row({ space: 9 }) {
                    YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.primaryInk });
                    Column({ space: 2 }) {
                      Text(this.t(
                        `${(this.store.activeThread.mcpChanged ?? []).join(', ')} added or changed since this session started.`,
                        `${(this.store.activeThread.mcpChanged ?? []).join('、')} 在本次会话开始后已添加或更改。`))
                        .fontSize(this.font(13))
                        .fontColor(this.palette.primaryInk);
                      if (this.isRunning()) {
                        Text(this.t('Available once the turn ends', '本轮结束后生效'))
                          .fontSize(this.font(12))
                          // color-role: the ink of the notice it stands in, which offers something new
                          .fontColor(this.palette.primaryInk)
                          .opacity(0.8);
                      }
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);
                    Button(this.mcpApplying ? this.t('Applying…', '启用中…') : this.t('Use now', '立即使用'))
                      .height(30)
                      .fontSize(this.font(12.5))
                      .fontColor(this.palette.primaryInk)
                      .backgroundColor(Color.Transparent)
                      .border({ width: 0.5, color: this.palette.primaryInk })
                      .borderRadius(8)
                      .enabled(!this.mcpApplying && !this.isRunning() && this.connected())
                      .onClick(() => { void this.applyMcp(); });
                  }
                  .width('100%')
                  .padding({ left: 12, right: 9, top: 9, bottom: 9 })
                  .borderRadius(12)
                  .backgroundColor(this.palette.primaryBg)
                  .margin({ top: 8 });
                }

                if (this.mcpFailure.length > 0) {
                  Text(this.mcpFailure)
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.danger)
                    .padding({ top: 8 })
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, bottom: 14 });
            }

            // MARK: 3. Prompt cache section
            if (this.cacheSnapshot().hasAnyData) {
              this.Divider();
              Column({ space: 0 }) {
                Row({ space: 7 }) {
                  YuyuIcon({
                    icon: this.cacheSnapshot().expiry !== null ? 'timer' : 'database',
                    iconSize: 15,
                    tint: this.palette.ink2,
                  });
                  Text(this.t('Prompt cache', '提示词缓存'))
                    .fontSize(this.font(14.5))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Blank();
                  Text(this.cacheDetail(this.cacheSnapshot()).text)
                    .fontSize(this.font(12.5))
                    .fontColor(this.cacheDetail(this.cacheSnapshot()).warn ? this.palette.warning : this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .width('100%')
                .alignItems(VerticalAlign.Center)
                .padding({ top: 14, bottom: 8 });

                Progress({
                  value: this.cacheSnapshot().expiry !== null
                    ? (cachePhase(this.cacheSnapshot().expiry as CacheExpiry, this.nowMs) === 'expired'
                      ? 0 : cacheRemainingShare(this.cacheSnapshot().expiry as CacheExpiry, this.nowMs) * 100)
                    : Math.min(100, Math.max(0, (this.cacheSnapshot().hit?.share ?? 0) * 100)),
                  total: 100,
                  type: ProgressType.Linear,
                })
                  .width('100%')
                  .height(6)
                  .color(this.cacheDetail(this.cacheSnapshot()).warn
                    ? (this.cacheSnapshot().expiry !== null ? this.palette.limitWarn : this.palette.warning)
                    : this.palette.control)
                  .backgroundColor(this.palette.selected)
                  .style({ strokeWidth: 6, enableSmoothEffect: false })
                  .margin({ bottom: 9 });

                // Expired warning or status summary when hit breakdown is also shown
                if (this.cacheSnapshot().expiry !== null &&
                  cachePhase(this.cacheSnapshot().expiry as CacheExpiry, this.nowMs) === 'expired' &&
                  this.cacheSnapshot().cachedContextTokens > 0) {
                  Text(this.cacheSnapshot().expiry?.estimate === true
                    ? this.t(
                      `If it has expired, the next message reads about ${UsageFormat.count(this.cacheSnapshot().cachedContextTokens, this.strings.language)} tokens again at full price.`,
                      `如果已经过期，下一条消息将按原价重新读取约 ${UsageFormat.count(this.cacheSnapshot().cachedContextTokens, this.strings.language)} token。`)
                    : this.t(
                      `The next message reads about ${UsageFormat.count(this.cacheSnapshot().cachedContextTokens, this.strings.language)} tokens again at full price.`,
                      `下一条消息将按原价重新读取约 ${UsageFormat.count(this.cacheSnapshot().cachedContextTokens, this.strings.language)} token。`))
                    .fontSize(this.font(12.5))
                    .fontColor(!this.isRunning() ? this.palette.warning : this.palette.ink2)
                    .margin({ bottom: 6 })
                    .width('100%');
                }

                if (this.cacheSnapshot().drop !== null) {
                  Row({ space: 8 }) {
                    YuyuIcon({
                      icon: this.cacheSnapshot().drop?.reason === 'expired' ? 'timer' : 'database',
                      iconSize: 14,
                      tint: this.palette.warning,
                    });
                    Column({ space: 2 }) {
                      Text(this.t('Prompt cache hit dropped', '提示词缓存命中率下降'))
                        .fontSize(this.font(12.5))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.warning);
                      Text(this.dropReasonText(this.cacheSnapshot().drop as PromptCacheDrop))
                        .fontSize(this.font(12))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink2);
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);
                  }
                  .width('100%')
                  .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                  .borderRadius(12)
                  .backgroundColor(this.palette.warningTint)
                  .border({ width: 0.5, color: this.palette.warning })
                  .margin({ bottom: 8 });
                }

                if (this.cacheSnapshot().hit !== null) {
                  Column({ space: 0 }) {
                    Row({ space: 12 }) {
                      Text(this.cacheSnapshot().hit?.source === 'sessionTotals'
                        ? this.t('Session cache hit', '本会话缓存命中')
                        : this.t('Cache hit', '缓存命中'))
                        .fontSize(this.font(14))
                        .fontColor(this.palette.ink3);
                      Blank();
                      Text(`${this.cacheSnapshot().hit?.percent ?? 0}% (${UsageFormat.count(this.cacheSnapshot().hit?.cacheRead ?? 0, this.strings.language)} / ${UsageFormat.count(this.cacheSnapshot().hit?.totalInput ?? 0, this.strings.language)})`)
                        .fontSize(this.font(14))
                        .fontWeight(FontWeight.Medium)
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink);
                    }
                    .width('100%')
                    .padding({ top: 3, bottom: 3 });

                    Row({ space: 12 }) {
                      Text(this.t('Cache read', '缓存读取'))
                        .fontSize(this.font(14))
                        .fontColor(this.palette.ink3);
                      Blank();
                      Text(UsageFormat.count(this.cacheSnapshot().hit?.cacheRead ?? 0, this.strings.language))
                        .fontSize(this.font(14))
                        .fontWeight(FontWeight.Medium)
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink);
                    }
                    .width('100%')
                    .padding({ top: 3, bottom: 3 });

                    if ((this.cacheSnapshot().hit?.cacheWrite ?? 0) > 0) {
                      Row({ space: 12 }) {
                        Text(this.t('Cache write', '缓存写入'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink3);
                        Blank();
                        Text(UsageFormat.count(this.cacheSnapshot().hit?.cacheWrite ?? 0, this.strings.language))
                          .fontSize(this.font(14))
                          .fontWeight(FontWeight.Medium)
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                      }
                      .width('100%')
                      .padding({ top: 3, bottom: 3 });
                    }

                    Row({ space: 12 }) {
                      Text(this.t('Uncached input', '未缓存输入'))
                        .fontSize(this.font(14))
                        .fontColor(this.palette.ink3);
                      Blank();
                      Text(UsageFormat.count(this.cacheSnapshot().hit?.uncachedInput ?? 0, this.strings.language))
                        .fontSize(this.font(14))
                        .fontWeight(FontWeight.Medium)
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink);
                    }
                    .width('100%')
                    .padding({ top: 3, bottom: 3 });

                    Row({ space: 12 }) {
                      Text(this.t('Retention', '保留时长'))
                        .fontSize(this.font(14))
                        .fontColor(this.palette.ink3);
                      Blank();
                      Text(this.cacheRetentionText(this.cacheSnapshot().expiry))
                        .fontSize(this.font(14))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                    }
                    .width('100%')
                    .padding({ top: 3, bottom: 3 });

                    if ((this.cacheSnapshot().lastRequestAt ?? 0) > 0) {
                      Row({ space: 12 }) {
                        Text(this.t('Last request', '上次请求'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink3);
                        Blank();
                        Text(formatCacheClockTime(this.cacheSnapshot().lastRequestAt as number))
                          .fontSize(this.font(14))
                          .fontWeight(FontWeight.Medium)
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                      }
                      .width('100%')
                      .padding({ top: 3, bottom: 3 });
                    }
                  }
                  .width('100%')
                  .margin({ bottom: 6 });
                }

                if (this.cacheSnapshot().expiry === null) {
                  Text(this.t(
                    "This model's cache lifetime is managed dynamically by the server, with no fixed countdown.",
                    '此模型的缓存保留时间由服务端动态管理，没有固定倒计时。'))
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                } else if (cachePhase(this.cacheSnapshot().expiry as CacheExpiry, this.nowMs) !== 'expired') {
                  Text(this.t(
                    'Reply before it runs out and the cached part costs about a tenth as much.',
                    '在它过期前回复，缓存部分的费用约为原价的十分之一。'))
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, bottom: 14 });
            }

            // MARK: 4. Output speed section
            if (this.store.activeThread.speed !== undefined) {
              this.Divider();
              Column({ space: 8 }) {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'speed', iconSize: 15, tint: this.palette.ink2 });
                  Text(this.t('Output speed', '输出速度'))
                    .fontSize(this.font(14.5))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Blank();
                  Text(this.t('Last 12 requests', '最近 12 次请求'))
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center)
                .padding({ top: 14 });

                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Row({ space: 4 }) {
                      Text(`${this.store.activeThread.speed.last.approx ? '~' : ''}${Math.round(this.store.activeThread.speed.last.ms > 0 ? this.store.activeThread.speed.last.tokens * 1000 / this.store.activeThread.speed.last.ms : 0)}`)
                        .fontSize(this.font(26))
                        .fontWeight(FontWeight.Bold)
                        .fontColor(this.palette.ink);
                      Text('tok/s')
                        .fontSize(this.font(13))
                        .fontColor(this.palette.ink3)
                        .margin({ bottom: 3 });
                    }
                    .alignItems(VerticalAlign.Bottom);
                    Text(this.strings.language === 'zh-CN'
                      ? `${formatSpeedSeconds(this.store.activeThread.speed.last.ms)} 内 ${UsageFormat.count(this.store.activeThread.speed.last.tokens, this.strings.language)} 个 token`
                      : `${UsageFormat.count(this.store.activeThread.speed.last.tokens, this.strings.language)} tokens in ${formatSpeedSeconds(this.store.activeThread.speed.last.ms)}`)
                      .fontSize(this.font(12))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  Row({ space: 3 }) {
                    ForEach(this.store.activeThread.speed.recent, (reading: OutputSpeedReading, index: number) => {
                      Row()
                        .width(8)
                        .height(Math.max(3, 26 * reading.rate / this.speedPeak(this.store.activeThread.speed as OutputSpeed)))
                        .borderRadius(1.5)
                        .backgroundColor(index === (this.store.activeThread.speed?.recent.length ?? 0) - 1
                          ? this.palette.ink : this.palette.lineStrong);
                    }, (reading: OutputSpeedReading, index: number): string => `${index}:${reading.rate}`);
                  }
                  .height(26)
                  .alignItems(VerticalAlign.Bottom)
                  .flexShrink(0);
                }
                .width('100%')
                .alignItems(VerticalAlign.Bottom);

                Row() {
                  if (this.store.activeThread.speed.last.firstTokenMs !== undefined) {
                    Column({ space: 1 }) {
                      Text(formatSpeedSeconds(this.store.activeThread.speed.last.firstTokenMs))
                        .fontSize(this.font(14))
                        .fontWeight(FontWeight.Medium)
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink);
                      Text(this.t('First token', '首个 token'))
                        .fontSize(this.font(12))
                        .fontColor(this.palette.ink3);
                    }
                    .alignItems(HorizontalAlign.Start);
                    Blank();
                  }
                  Column({ space: 1 }) {
                    Text(this.speedRate(this.store.activeThread.speed.turn))
                      .fontSize(this.font(14))
                      .fontWeight(FontWeight.Medium)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink);
                    Text(this.t('This turn', '这一轮'))
                      .fontSize(this.font(12))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start);
                  Blank();
                  Column({ space: 1 }) {
                    Text(this.speedRate(this.store.activeThread.speed.session))
                      .fontSize(this.font(14))
                      .fontWeight(FontWeight.Medium)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink);
                    Text(this.t('This session', '本会话'))
                      .fontSize(this.font(12))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.End);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);

                if (this.speedGenerationRate() !== undefined || this.speedFirstTokenAverage() !== undefined) {
                  Column({ space: 0 }) {
                    if (this.speedGenerationRate() !== undefined) {
                      Row({ space: 12 }) {
                        Text(this.t('Generation only', '只算生成'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink3);
                        Blank();
                        Text(`${Math.round(this.speedGenerationRate() as number)} tok/s`)
                          .fontSize(this.font(14))
                          .fontWeight(FontWeight.Medium)
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                      }
                      .width('100%')
                      .padding({ top: 3, bottom: 3 });
                    }
                    if (this.speedFirstTokenAverage() !== undefined) {
                      Row({ space: 12 }) {
                        Text(this.t('Average first token', '平均等首 token'))
                          .fontSize(this.font(14))
                          .fontColor(this.palette.ink3);
                        Blank();
                        Text(this.speedFirstTokenAverage() as string)
                          .fontSize(this.font(14))
                          .fontWeight(FontWeight.Medium)
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink);
                      }
                      .width('100%')
                      .padding({ top: 3, bottom: 3 });
                    }
                  }
                  .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, bottom: 14 });
            }

            // MARK: 5. Plan limits section
            if (this.agentReading().windows.length > 0) {
              this.Divider();
              Column({ space: 0 }) {
                Row({ space: 7 }) {
                  LimitRing({
                    percent: this.maxLimitWindow(this.agentReading().windows)?.percent ?? 0,
                    level: this.maxLimitWindow(this.agentReading().windows)?.level ?? 'ok',
                    ringSize: 15,
                    showRemaining: this.store.planLimitDisplayMode === 'left',
                    palette: this.palette,
                  });
                  Text(this.t('Plan limits', '套餐限额'))
                    .fontSize(this.font(14.5))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Blank();
                  Text(this.agentReading().agent?.account?.label ?? this.agentReading().agent?.name ?? '')
                    .fontSize(this.font(12.5))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .width('100%')
                .alignItems(VerticalAlign.Center)
                .padding({ top: 14, bottom: 8 });

                Column({ space: 0 }) {
                  ForEach(this.agentReading().windows, (window: UsageLimitsCardWindow, index: number) => {
                    if (index > 0) {
                      Row()
                        .width('100%')
                        .height(0.5)
                        .backgroundColor(this.palette.lineSubtle)
                        .margin({ left: 30 });
                    }
                    Row({ space: 10 }) {
                      LimitRing({
                        percent: window.reached ? 100 : window.percent,
                        level: window.level,
                        ringSize: 20,
                        showRemaining: this.store.planLimitDisplayMode === 'left',
                        palette: this.palette,
                      });
                      Column({ space: 1 }) {
                        Text(usageLimitsWindowTitle(window.limit, this.strings.language).model !== null
                          ? `${usageLimitsWindowTitle(window.limit, this.strings.language).name} · ${usageLimitsWindowTitle(window.limit, this.strings.language).model}`
                          : usageLimitsWindowTitle(window.limit, this.strings.language).name)
                          .fontSize(this.font(14.5))
                          .fontColor(this.palette.ink);
                        if (window.limit.resetsAt !== undefined && window.limit.resetsAt !== null && window.limit.resetsAt > this.nowMs) {
                          Text(this.t(
                            `Resets ${usageLimitsResetTime(window.limit.resetsAt, this.nowMs, this.strings.language)}`,
                            `${usageLimitsResetTime(window.limit.resetsAt, this.nowMs, this.strings.language)} 重置`))
                            .fontSize(this.font(12.5))
                            .fontColor(this.palette.ink3);
                        }
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                      Text(formattedPlanPercent(window.percent, this.store.planLimitDisplayMode, window.reached))
                        .fontSize(this.font(14.5))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(window.level === 'bad' ? this.palette.limitBad : this.palette.ink);
                    }
                    .width('100%')
                    .padding({ top: 6, bottom: 6 })
                    .alignItems(VerticalAlign.Center);
                  }, (window: UsageLimitsCardWindow): string => `${window.limit.window}:${window.percent}:${window.reached}`);
                }
                .width('100%')
                .onClick(() => {
                  const hostId = this.hostId();
                  this.onClose();
                  if (hostId.length > 0) this.onOpenUsage(hostId);
                });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, bottom: 14 });
            }

            // MARK: 6. This session section
            if (this.usage() !== undefined &&
              (this.usage()?.tokens !== undefined || this.sessionCostLabel(this.usage() as SessionUsage).length > 0)) {
              this.Divider();
              Column({ space: 0 }) {
                Row({ space: 7 }) {
                  Text(this.t('This session', '本会话'))
                    .fontSize(this.font(14.5))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (this.sessionCostLabel(this.usage() as SessionUsage).length > 0) {
                    Text(this.sessionCostLabel(this.usage() as SessionUsage))
                      .fontSize(this.font(12.5))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .textAlign(TextAlign.End)
                      .layoutWeight(1);
                  } else {
                    Blank();
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center)
                .padding({ top: 14, bottom: 8 });

                if (this.usage()?.tokens !== undefined) {
                  Text(formatSessionTokenLine(this.usage()?.tokens as SessionTokenTotals, this.strings.language))
                    .fontSize(this.font(12.5))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 20, right: 20, bottom: 20 });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ bottom: 20 });
        }
        .align(Alignment.Top)
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.card)
      .bindSheet($$this.reviewSheetOpen, this.McpReviewSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.app,
      });
    }
  }

  @Builder
  private McpReviewSheetBuilder() {
    McpToolReviewSheet({
      store: this.store,
      hostId: this.hostId(),
      serverId: this.reviewServerId,
      serverName: this.reviewServerName,
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onAccepted: (): void => {
        void this.loadMcpServers();
      },
      onClose: (): void => {
        this.reviewSheetOpen = false;
      },
    });
  }

  @Builder
  private McpConnectSheetBuilder() {
    McpConnectSheet({
      store: this.store,
      hostId: this.hostId(),
      serverId: this.connectServerId,
      serverName: this.connectServerName,
      oauthFlow: this.connectFlow,
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onConnected: (): void => {
        void this.loadMcpServers();
      },
      onClose: (): void => {
        this.connectSheetOpen = false;
      },
    });
  }
}
