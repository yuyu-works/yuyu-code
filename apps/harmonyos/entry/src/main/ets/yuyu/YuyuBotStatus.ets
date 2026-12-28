// The state badge of a Bot's work, which tells work a restart interrupted from work that asks something (#408).
// Kept under entry/src/main/ets/yuyu/ because upstream's badge only knows the status.

import { interruptedRoutineId, isBotRequestInterrupted } from '@yuyu/kit';
import type { BotRequest, BotRequestStatus } from '@yuyu/kit';
import {
  botV2Strings,
  notDoneDockSummaryText,
  notDoneMetaLineText,
  notDoneSingleSubtitleText,
  requestStatusBadge,
} from '../theme/BotV2Strings';
import type { BotStatusBadgeSpec } from '../theme/BotV2Strings';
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
    return { text: personalAgentCopy(lang).statusInterrupted, ink: palette.att, tint: palette.attTint };
  }
  if (status === 'failed' && interruptedRoutineId(request)) {
    return { text: personalAgentCopy(lang).statusInterrupted, ink: palette.ink2, tint: palette.subtle };
  }
  return requestStatusBadge(status, palette, lang);
}
