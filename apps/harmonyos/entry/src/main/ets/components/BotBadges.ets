// Bot badges, micro-tags, plugin icon tile, request status pill, starter templates,
// and shared display formatters — 1:1 port of Kettu for iOS BotBadges.swift.

import {
  botChannelBadgeLabel,
  botChannelTitle,
  botTargetDisplayName,
  isBotRequestInterrupted,
  isBotRequestWorking,
  standardBotLimits,
  wordedText,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotChannelView,
  BotContactSubtitle,
  BotLimits,
  BotRequest,
  BotRequestSourceKind,
  BotRequestStatus,
  BotSessionRef,
  BotView,
  ConfigChoice,
  PermissionScope,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { AgentStartOptions } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botPlural, botRequestStatusLabel, botStrings } from '../theme/BotStrings';
import { botV2Strings } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { YuyuIcon } from './YuyuIcon';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';

export interface BotToneStyle {
  ink: string;
  tint: string;
}

const LIGHT_TONES: BotToneStyle[] = [
  { ink: '#4338CA', tint: '#EEF2FF' },
  { ink: '#0369A1', tint: '#E0F2FE' },
  { ink: '#0F766E', tint: '#CCFBF1' },
  { ink: '#9A3412', tint: '#FFEDD5' },
  { ink: '#6D28D9', tint: '#EDE9FE' },
  { ink: '#15803D', tint: '#DCFCE7' },
];

const DARK_TONES: BotToneStyle[] = [
  { ink: '#A5B4FC', tint: '#1E2247' },
  { ink: '#7DD3FC', tint: '#163142' },
  { ink: '#5EEAD4', tint: '#133534' },
  { ink: '#FDBA74', tint: '#3A2416' },
  { ink: '#C4B5FD', tint: '#2B2046' },
  { ink: '#86EFAC', tint: '#153421' },
];

export function botChannelToneStyle(key: string, palette: ThemePalette, isDark: boolean): BotToneStyle {
  const normalized = key.trim().toLowerCase();
  if (normalized.length === 0) return { ink: palette.info, tint: palette.infoTint };
  let hash = 5381;
  for (let i = 0; i < normalized.length; i++) {
    hash = ((hash * 33) ^ normalized.charCodeAt(i)) >>> 0;
  }
  const styles = isDark ? DARK_TONES : LIGHT_TONES;
  return styles[hash % styles.length];
}

export function botChannelStatusTone(ch: BotChannelView, palette: ThemePalette): BotToneStyle {
  if (ch.missingRequiredSettings.length > 0) return { ink: palette.warning, tint: palette.warningTint };
  switch (ch.state) {
    case 'connected': return { ink: palette.success, tint: palette.successTint };
    case 'connecting':
    case 'reconnecting': return { ink: palette.warning, tint: palette.warningTint };
    case 'error': return { ink: palette.danger, tint: palette.dangerTint };
    default: return { ink: palette.ink3, tint: palette.subtle };
  }
}

export interface BotStarterTemplate {
  id: string;
  name: string;
  handle: string;
  description: string;
  avatar: BotAvatar;
  scope: PermissionScope;
  limits: BotLimits;
  roleMarkdown: string;
}

export function botStarterTemplates(lang: AppLanguage): BotStarterTemplate[] {
  const zh = lang === 'zh-CN';
  return [
    {
      id: 'dev-manager',
      name: zh ? '开发协调官' : 'Dev Manager',
      handle: 'dev',
      description: zh ? '派发功能开发、缺陷修复与发布任务' : 'Dispatches features, bug fixes & release tasks',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      scope: { level: 'commands', web: true },
      limits: standardBotLimits(),
      roleMarkdown: '# Dev Manager\n- Break incoming requests into focused project sessions and report concise progress.\n- Keep drafts, checklists, and summaries inside your Bot workspace.\n- Pause for user approval before destructive changes or releases.',
    },
    {
      id: 'pr-reviewer',
      name: zh ? 'PR 审查官' : 'PR Reviewer',
      handle: 'reviewer',
      description: zh ? '只读审查代码变更，关注安全、并发与边界问题' : 'Reviews diffs for security, races & edge cases',
      avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
      scope: { level: 'read', web: false },
      limits: standardBotLimits(),
      roleMarkdown: '# PR Reviewer\n- Inspect pull requests strictly in read-only mode.\n- Prioritize correctness, concurrency hazards, security risks, and missing tests.\n- Return crisp, actionable review notes with exact file paths.',
    },
    {
      id: 'ci-oncall',
      name: zh ? 'CI 值守' : 'CI On-Call',
      handle: 'oncall',
      description: zh ? '监控失败构建并准备最小修复方案' : 'Monitors failed builds & prepares minimal fixes',
      avatar: { kind: 'preset', preset: 'penguin', palette: 'amber' },
      scope: { level: 'edit', web: true },
      limits: standardBotLimits(),
      roleMarkdown: '# CI On-Call\n- Triage failing builds and flaky tests across managed repositories.\n- Isolate root causes and propose minimal, verified fixes without unrelated refactors.',
    },
  ];
}

export interface BotStarterSuggestion {
  icon: string;
  text: string;
}

export function botStarterSuggestions(
  bot: BotView,
  hostName: string,
  channels: BotChannelView[],
  lang: AppLanguage,
): BotStarterSuggestion[] {
  const zh = lang === 'zh-CN';
  const firstProject = bot.targets.length > 0 ? botTargetDisplayName(bot.targets[0]) : '';
  const firstChannel = channels.length > 0 ? botChannelTitle(channels[0], lang) : '';
  const first = firstProject.length > 0
    ? (zh ? `梳理 ${firstProject} 的未关闭问题和最近改动` : `Triage open issues and recent changes in ${firstProject}`)
    : (zh ? `汇总 ${hostName} 上正在进行的任务` : `Summarize active work across ${hostName}`);
  const second = firstProject.length > 0
    ? (zh ? `在 ${hostName} 上运行 ${firstProject} 测试并汇报结果` : `Run tests on ${firstProject} on ${hostName} & report`)
    : (zh ? `检查 ${hostName} 上所有项目的构建健康状态` : `Check build health across my projects on ${hostName}`);
  const third = firstChannel.length > 0
    ? (zh ? `总结今天来自 ${firstChannel} 的任务` : `Summarize today's ${firstChannel} tasks`)
    : (zh ? '检查待办项并给出下一步建议' : 'Review what is pending and suggest next steps');
  return [
    { icon: 'sparkles', text: first },
    { icon: 'bolt', text: second },
    { icon: 'plug', text: third },
  ];
}

export function botContactSubtitle(bot: BotView, requests: BotRequest[], lang: AppLanguage): BotContactSubtitle {
  const s = botStrings(lang);
  const sorted = requests
    .filter((r: BotRequest): boolean => r.archivedAt === undefined)
    .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);

  const waiting = sorted.find((r: BotRequest): boolean => r.status === 'waiting_user');
  if (waiting !== undefined) {
    const detail = waiting.projectName.length === 0 ? waiting.title : `${waiting.projectName} · ${waiting.title}`;
    const prefix = isBotRequestInterrupted(waiting) ? personalAgentCopy(lang).statusInterrupted : s.needsApproval;
    return { prefix, text: detail, attention: true };
  }
  const running = sorted.find((r: BotRequest): boolean => isBotRequestWorking(r.status));
  if (running !== undefined) {
    const detail = running.projectName.length === 0 ? running.title : `${running.projectName} · ${running.title}`;
    return { prefix: lang === 'zh-CN' ? '运行中' : 'Working', text: detail, attention: false };
  }
  const pending = sorted.find((r: BotRequest): boolean => r.status === 'waiting_host');
  if (pending !== undefined) {
    const detail = pending.targetHostName.length === 0 ? pending.title : `${pending.targetHostName} · ${pending.title}`;
    return { prefix: s.waitingHost, text: detail, attention: false };
  }
  const latest = sorted[0];
  if (latest !== undefined) {
    if (latest.summary !== undefined && latest.summary.length > 0) {
      return { prefix: null, text: latest.summary, attention: false };
    }
    if (latest.status === 'failed' && latest.error !== undefined && latest.error.length > 0) {
      return { prefix: s.failed, text: wordedText(latest.errorMessage, latest.error, lang), attention: true };
    }
    if (latest.title.length > 0) {
      return { prefix: null, text: latest.title, attention: false };
    }
  }
  if (bot.paused) return { prefix: null, text: s.paused, attention: false };
  if (bot.description.length > 0) return { prefix: null, text: bot.description, attention: false };
  if (bot.handle.length > 0) return { prefix: null, text: `@${bot.handle}`, attention: false };
  return { prefix: null, text: s.ready, attention: false };
}

export function botProjectsChipLabel(bot: BotView, lang: AppLanguage): string {
  const s = botStrings(lang);
  if (bot.authorizedHosts !== undefined) {
    if (bot.authorizedHosts.length === 0) return s.zeroComputers;
    if (bot.authorizedHosts.length === 1 && bot.authorizedHosts[0].hostId === null &&
        bot.authorizedHosts[0].projectMode === 'all_projects') {
      return s.thisComputer;
    }
    if (bot.authorizedHosts.some((h): boolean => h.projectMode === 'all_projects')) {
      return botPlural(bot.authorizedHosts.length, 'computer', 'computers', lang, '台电脑');
    }
    let totalProjects = 0;
    for (const h of bot.authorizedHosts) totalProjects += h.projects.length;
    return botPlural(totalProjects, 'project', 'projects', lang, '个项目');
  }
  if (bot.targetMode === 'local') return s.thisComputer;
  if (bot.targetMode === 'selected' && bot.targets.length === 0) return s.zeroProjects;
  if (bot.targets.length === 0) return s.anyProject;
  return botPlural(bot.targets.length, 'project', 'projects', lang, '个项目');
}

export interface BotHeaderSubtitleInfo {
  text: string;
  attention: boolean;
}

export function botHeaderSubtitle(
  bot: BotView,
  hostName: string,
  waitingCount: number,
  lang: AppLanguage,
): BotHeaderSubtitleInfo {
  const s = botStrings(lang);
  if (bot.paused) {
    return { text: `${s.paused} · ${hostName}`, attention: false };
  }
  if (waitingCount > 0) {
    return { text: `${waitingCount} ${s.waitingForApproval} · ${hostName}`, attention: true };
  }
  if (bot.activeCount > 0) {
    const activeWord = lang === 'zh-CN' ? '个进行中' : 'active';
    return { text: `${bot.activeCount} ${activeWord} · ${hostName}`, attention: false };
  }
  return { text: `${hostName} · ${botProjectsChipLabel(bot, lang)}`, attention: false };
}

/** Extracts a concise single-sentence description from ROLE.md or bot.description for A·V headers. */
export function botRoleFirstSentence(bot: BotView): string {
  const desc = bot.description.trim();
  if (desc.length > 0) return desc;
  const raw = bot.roleMarkdown.trim();
  if (raw.length === 0) return '';
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (line.length === 0) continue;
    if (line.startsWith('#')) continue;
    if (line.startsWith('- ') || line.startsWith('* ')) {
      line = line.substring(2).trim();
    }
    if (line.length === 0) continue;
    // Strip simple markdown emphasis/code ticks
    const clean = line.replace(/[`*_]/g, '').trim();
    if (clean.length === 0) continue;
    const stopIdx = clean.search(/[.!?。！？](\s|$)/);
    if (stopIdx > 0 && stopIdx < 140) {
      return clean.substring(0, stopIdx + 1);
    }
    return clean.length > 140 ? `${clean.substring(0, 139)}…` : clean;
  }
  return '';
}

export function botHasDeliveryRules(roleMarkdown: string): boolean {
  const lower = roleMarkdown.toLowerCase();
  return /^#+\s*(delivery|交付)/m.test(lower) || lower.includes('delivery rules') || roleMarkdown.includes('交付规则');
}

export type BotStatusKind = 'offline' | 'paused' | 'waiting' | 'working' | 'idle';

export interface BotAVStatusInfo {
  kind: BotStatusKind;
  text: string;
}

export function botStatusSubtitle(
  bot: BotView,
  hostName: string,
  online: boolean,
  waitingCount: number,
  activeCount: number,
  lang: AppLanguage,
): BotAVStatusInfo {
  const s = botV2Strings(lang);
  if (!online) {
    return { kind: 'offline', text: `${s.statusOffline} · ${hostName}` };
  }
  if (bot.paused) {
    return { kind: 'paused', text: `${s.statusPaused} · ${hostName}` };
  }
  if (waitingCount > 0) {
    return {
      kind: 'waiting',
      text: `${s.statusWaitingOn.replace('{n}', String(waitingCount))} · ${hostName}`,
    };
  }
  if (activeCount > 0 || bot.status === 'running') {
    const n = Math.max(1, activeCount);
    return {
      kind: 'working',
      text: `${s.statusWorkingOn.replace('{n}', String(n))} · ${hostName}`,
    };
  }
  return { kind: 'idle', text: `${s.statusIdle} · ${hostName}` };
}

export function botModelDisplayName(bot: BotView, store: AppStore, hostId: string): string {
  if (bot.model !== undefined && bot.model.length > 0) {
    const opt = (store.agentOptionsByHost[hostId] ?? [])
      .find((o: AgentStartOptions): boolean => o.agentId === bot.agentId);
    const choice = opt?.config.find((c): boolean => c.category === 'model')
      ?.choices.find((c: ConfigChoice): boolean => c.value === bot.model);
    return choice !== undefined ? choice.name : bot.model;
  }
  return store.agentNameForHost(hostId, bot.agentId);
}

@Component
export struct BotSourceBadge {
  @Prop kind: BotRequestSourceKind;
  @Prop label: string = '';
  @Prop compact: boolean = false;
  /** A longer name is cut off here, so it cannot widen the card it is on. */
  @Prop widest: number = 180;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;

  private resolvedText(): string {
    const clean = this.label.trim();
    if (clean.length > 0) return clean;
    const s = botStrings(this.lang);
    switch (this.kind) {
      case 'channel': return s.channelFallback;
      case 'routine': return 'RT';
      case 'handoff': return s.handoffFallback;
      case 'mention': return s.mentionFallback;
      case 'main': return s.chatFallback;
      default: return this.kind.length > 0 ? this.kind : s.channelFallback;
    }
  }

  private tone(): BotToneStyle {
    if (this.kind === 'routine') return { ink: this.palette.warning, tint: this.palette.warningTint };
    if (this.kind === 'handoff' || this.kind === 'mention' || this.kind === 'main') {
      return { ink: this.palette.info, tint: this.palette.infoTint };
    }
    return botChannelToneStyle(this.resolvedText(), this.palette, this.isDark);
  }

  build() {
    Text(this.resolvedText())
      .fontSize(scaledFont(this.compact ? 10 : 10.5, this.textSizeIndex))
      .fontWeight(FontWeight.Bold)
      .fontColor(this.tone().ink)
      .padding({ left: this.compact ? 5 : 5.5, right: this.compact ? 5 : 5.5 })
      .constraintSize({ minHeight: this.compact ? 18 : 20, maxWidth: this.widest })
      .backgroundColor(this.tone().tint)
      .borderRadius(4.5)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis });
  }
}

@Component
export struct BotChannelMicroTag {
  @Prop channel: BotChannelView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private statusTone(): BotToneStyle {
    return botChannelStatusTone(this.channel, this.palette);
  }

  build() {
    Text(botChannelBadgeLabel(this.channel, this.lang))
      .fontSize(scaledFont(10, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.statusTone().ink)
      .padding({ left: 6, right: 6 })
      .height(18)
      .backgroundColor(this.statusTone().tint)
      .borderRadius(5)
      .constraintSize({ maxWidth: 120 })
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis });
  }
}

@Component
export struct BotMiniTag {
  @Prop text: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Text(this.text)
      .fontSize(scaledFont(10, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink2)
      .constraintSize({ maxWidth: 180 })
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .padding({ left: 5.5, right: 5.5 })
      .height(18)
      .backgroundColor(this.palette.subtle)
      .borderRadius(5);
  }
}

@Component
export struct BotPluginIconTile {
  @Prop channel: BotChannelView;
  @Prop tileSize: number = 34;
  @Prop radius: number = 9;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  private iconUri(): string {
    const raw = this.channel.pluginIcon?.trim() ?? '';
    if (raw.startsWith('data:image/')) return raw;
    if (raw.length > 32 && /^[A-Za-z0-9+/=]+$/.test(raw)) {
      return `data:image/png;base64,${raw}`;
    }
    return '';
  }

  private shortLetters(): string {
    return botChannelBadgeLabel(this.channel, this.lang).slice(0, 2).toUpperCase();
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.iconUri().length > 0) {
        Image(this.iconUri())
          .width(this.tileSize)
          .height(this.tileSize)
          .objectFit(ImageFit.Cover);
      } else if (this.shortLetters().length > 0) {
        Text(this.shortLetters())
          .fontSize(this.tileSize * 0.36)
          .fontWeight(FontWeight.Bold)
          .fontColor(botChannelToneStyle(this.channel.channelKey, this.palette, this.isDark).ink)
          .maxLines(1);
      } else {
        YuyuIcon({
          icon: 'plug',
          iconSize: this.tileSize * 0.46,
          tint: botChannelToneStyle(this.channel.channelKey, this.palette, this.isDark).ink,
        });
      }
    }
    .width(this.tileSize)
    .height(this.tileSize)
    .borderRadius(this.radius)
    .clip(true)
    .backgroundColor(botChannelToneStyle(this.channel.channelKey, this.palette, this.isDark).tint)
    .border({ width: 0.5, color: this.palette.line });
  }
}

@Component
export struct BotRequestStatusPill {
  @Prop status: BotRequestStatus;
  /** A restart interrupted the work, so there is nothing to approve. */
  @Prop interrupted: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private fg(): string {
    switch (this.status) {
      case 'waiting_user': return this.palette.att;
      case 'running':
      case 'received':
      case 'queued': return this.palette.primaryInk;
      case 'waiting_host': return this.palette.warning;
      case 'delivered': return this.palette.success;
      case 'failed': return this.palette.danger;
      default: return this.palette.ink3;
    }
  }

  private bg(): string {
    switch (this.status) {
      case 'waiting_user': return this.palette.attTint;
      case 'running':
      case 'received':
      case 'queued': return this.palette.primaryBg;
      case 'waiting_host': return this.palette.warningTint;
      case 'delivered': return this.palette.successTint;
      case 'failed': return this.palette.dangerTint;
      default: return this.palette.subtle;
    }
  }

  build() {
    Text(this.interrupted ? personalAgentCopy(this.lang).statusInterrupted : botRequestStatusLabel(this.status, this.lang))
      .fontSize(scaledFont(11, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.fg())
      .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
      .backgroundColor(this.bg())
      .borderRadius(999)
      .maxLines(1);
  }
}

@Component
export struct BotOriginBadge {
  @Prop botRef: BotSessionRef;
  @Prop bot: BotView | undefined = undefined;
  @Prop sourceLabel: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;

  private displayHandle(): string {
    if (this.botRef.botHandle && this.botRef.botHandle.length > 0) return `@${this.botRef.botHandle}`;
    if (this.botRef.botName && this.botRef.botName.length > 0) return this.botRef.botName;
    if (this.bot !== undefined) return this.bot.handle.length > 0 ? `@${this.bot.handle}` : this.bot.name;
    return botStrings(this.lang).bot;
  }

  build() {
    Row({ space: 4 }) {
      if (this.bot !== undefined) {
        BotAvatarView({
          avatar: this.bot.avatar,
          avatarSize: 15,
          fallbackName: this.bot.name,
          botHostId: this.bot.hostId,
          botId: this.bot.id,
          botUpdatedAt: this.bot.updatedAt,
          palette: this.palette,
          isDark: this.isDark,
        });
      } else {
        YuyuIcon({ icon: 'bot', iconSize: 11, tint: this.palette.ink3 });
      }
      Text(this.displayHandle())
        .fontSize(scaledFont(11, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink2)
        .maxLines(1);
    }
    .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(6);
  }
}
