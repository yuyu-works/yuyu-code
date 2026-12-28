// The state badge of a Bot's work, which tells work a restart interrupted from work that asks something (#408), and
// the colors of its access levels. Kept under entry/src/main/ets/yuyu/ because upstream's badge only knows the status,
// and its table of words, which every sync takes as it is, has colors that docs/colors.md gives another meaning.

import { interruptedRoutineId, isBotRequestInterrupted } from '@yuyu/kit';
import type { BotGrantLevel, BotRequest, BotRequestStatus, BotSshGrantLevel } from '@yuyu/kit';
import {
  botV2Strings,
  grantLevelTone,
  notDoneDockSummaryText,
  notDoneMetaLineText,
  notDoneSingleSubtitleText,
  requestStatusBadge,
  sshLevelTone,
} from '../theme/BotV2Strings';
import type { BotStatusBadgeSpec, BotTone } from '../theme/BotV2Strings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { personalAgentCopy } from './YuyuPersonalAgentText';

export function botWorkMetaText(parts: string[]): string {
  return parts.filter((part: string): boolean => part.trim().length > 0).join(' · ');
}

export function botRunAgainText(lang: AppLanguage): string {
  return lang === 'zh-CN' ? '再运行' : 'Run again';
}

export function botNotDoneMetaLine(req: BotRequest, lang: AppLanguage): string {
  return interruptedRoutineId(req) ? personalAgentCopy(lang).statusInterrupted : notDoneMetaLineText(req, lang);
}

export function botNotDoneSubtitle(req: BotRequest, lang: AppLanguage): string {
  return interruptedRoutineId(req) ? personalAgentCopy(lang).statusInterrupted : notDoneSingleSubtitleText(req, lang);
}

export interface BotNotDoneInfo {
  warning: boolean;
  title: string;
  summary: string;
}

export function botNotDoneInfo(items: BotRequest[], lang: AppLanguage): BotNotDoneInfo {
  const others = items.filter((req: BotRequest): boolean => !interruptedRoutineId(req));
  const count = items.length - others.length;
  const interrupted = lang === 'zh-CN' ? `${count} 项已中断` : `${count} interrupted`;
  if (others.length === 0) return { warning: false, title: interrupted, summary: '' };
  const summary = notDoneDockSummaryText(others, lang);
  return {
    warning: true,
    title: botV2Strings(lang).notDoneTitle.replace('{n}', String(others.length)),
    summary: count > 0 ? `${summary} · ${interrupted}` : summary,
  };
}

export function botWorkStatusBadge(
  status: BotRequestStatus,
  palette: ThemePalette,
  lang: AppLanguage,
  request: BotRequest | undefined,
): BotStatusBadgeSpec {
  if (status === 'waiting_user' && isBotRequestInterrupted(request)) {
    return { text: personalAgentCopy(lang).statusInterrupted, ink: palette.warning, tint: palette.warningTint };
  }
  if (status === 'failed' && interruptedRoutineId(request)) {
    return { text: personalAgentCopy(lang).statusInterrupted, ink: palette.ink2, tint: palette.subtle };
  }
  const badge = requestStatusBadge(status, palette, lang);
  if (status === 'running') return { text: badge.text, ink: palette.att, tint: palette.attTint };
  if (status === 'approval_timeout') {
    return { text: badge.text, ink: palette.warning, tint: palette.warningTint };
  }
  return badge;
}

/** Wide access is a warning, which waits for no one. */
export function botGrantTone(level: BotGrantLevel, palette: ThemePalette): BotTone {
  if (level === 'full') return { ink: palette.warning, tint: palette.warningTint };
  return grantLevelTone(level, palette);
}

export function botSshTone(level: BotSshGrantLevel, palette: ThemePalette): BotTone {
  if (level === 'exec') return { ink: palette.warning, tint: palette.warningTint };
  return sshLevelTone(level, palette);
}
