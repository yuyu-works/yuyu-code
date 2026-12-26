// The state badge of a Bot's work, which tells work a restart interrupted from work that asks something (#408).
// Kept under entry/src/main/ets/yuyu/ because upstream's badge only knows the status.

import { interruptedRoutineId, isBotRequestInterrupted } from '@yuyu/kit';
import type { BotRequest, BotRequestStatus } from '@yuyu/kit';
import { requestStatusBadge } from '../theme/BotV2Strings';
import type { BotStatusBadgeSpec } from '../theme/BotV2Strings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { personalAgentCopy } from './YuyuPersonalAgentText';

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
