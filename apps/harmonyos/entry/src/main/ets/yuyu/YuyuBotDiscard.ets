// Asks before a Bot's change is thrown away, since the computer deletes its worktree right then (#1221).
// Kept under entry/src/main/ets/yuyu/ because upstream sends the discard on the first tap.

import { showAppAlert } from '../state/AppAlert';
import { UIContext } from '@kit.ArkUI';
import { botV2Strings } from '../theme/BotV2Strings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { yuyuUiCopy } from './YuyuUiCopy';

export function confirmBotDiscard(
  context: UIContext,
  palette: ThemePalette,
  lang: AppLanguage,
  discard: () => void,
  current: () => boolean = (): boolean => true,
): void {
  const s = botV2Strings(lang);
  const own = yuyuUiCopy(lang);
  showAppAlert(context, {
    title: own.discardChangeTitle,
    message: own.discardChangeBody,
    primaryButton: { value: s.cancel, action: (): void => {} },
    secondaryButton: { value: s.discard, fontColor: palette.dangerStrong, action: (): void => discard() },
  }, current, (): void => confirmBotDiscard(context, palette, lang, discard, current));
}
