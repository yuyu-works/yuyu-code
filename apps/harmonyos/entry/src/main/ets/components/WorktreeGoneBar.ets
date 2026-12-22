// Bottom bar replacing ComposerBar once a session's worktree and branch were removed (#418),
// aligned with iOS WorktreeGoneBar.swift.

import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import {
  archiveActionText,
  worktreeGoneCannotContinueText,
  worktreeGoneCanRetryText,
} from '../yuyu/YuyuSessionRecoveryText';
import { YuyuIcon } from './YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct WorktreeGoneBar {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop canRetryInNewWorktree: boolean = false;
  @Prop canArchive: boolean = true;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onArchive: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'branch', iconSize: 16, tint: this.palette.ink3 });
      Text(this.canRetryInNewWorktree
        ? worktreeGoneCanRetryText(this.lang)
        : worktreeGoneCannotContinueText(this.lang))
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);

      if (this.canArchive) {
        Button({ type: ButtonType.Normal }) {
          Text(archiveActionText(this.lang))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        .height(34)
        .padding({ left: 12, right: 12 })
        .borderRadius(11)
        .backgroundColor(this.palette.subtle)
        .enabled(this.online)
        .opacity(this.online ? 1 : 0.45)
        .onClick((): void => this.onArchive());
      }
    }
    .width('100%')
    .padding({ left: 14, right: 12, top: 11, bottom: 11 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(20)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#16000000', offsetY: 4 })
    .margin({ left: 12, right: 12, bottom: 12 + this.bottomInset });
  }
}
