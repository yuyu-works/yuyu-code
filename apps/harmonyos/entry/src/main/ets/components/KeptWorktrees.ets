// The worktrees an ended workflow left on disk, a row each: its branch, what keeps it there, where
// it is, and Delete.

import { isKeptWorktreeUnchecked } from '@yuyu/kit';
import type { TaskKeptWorktree } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { countedWords, worktreeHoldWords, worktreeStrings } from '../theme/WorktreeStrings';

@Component
export struct KeptWorktrees {
  @Prop kept: TaskKeptWorktree[] = [];
  /** Their computer can be reached. */
  @Prop online: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onRemove: (kept: TaskKeptWorktree) => void = () => {};

  build() {
    Column({ space: 8 }) {
      Text(countedWords(this.kept.length, worktreeStrings(this.lang).taskKeptOne,
        worktreeStrings(this.lang).taskKeptMany))
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .padding({ left: 16 });
      Column() {
        ForEach(this.kept, (worktree: TaskKeptWorktree, index: number) => {
          Row({ space: 12 }) {
            Column({ space: 3 }) {
              Text(worktree.branch)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .ellipsisMode(EllipsisMode.CENTER)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(worktreeHoldWords(worktree.holds, this.lang).join(' · '))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink2);
              Text(worktree.path)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .ellipsisMode(EllipsisMode.CENTER)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            // What could not be read is looked at again first; nothing there can be removed unseen.
            Button(isKeptWorktreeUnchecked(worktree)
              ? worktreeStrings(this.lang).checkAgain : worktreeStrings(this.lang).deleteAction)
              .height(32)
              .padding({ left: 12, right: 12 })
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(isKeptWorktreeUnchecked(worktree) ? this.palette.ink : this.palette.dangerStrong)
              .backgroundColor(isKeptWorktreeUnchecked(worktree) ? this.palette.subtle : this.palette.dangerTint)
              .borderRadius(10)
              .enabled(this.online)
              .onClick((): void => this.onRemove(worktree));
          }
          .width('100%')
          .padding({ left: 16, right: 14, top: 11, bottom: 11 })
          .border({ width: { top: index === 0 ? 0 : 0.5 }, color: this.palette.lineSubtle })
          .alignItems(VerticalAlign.Center);
        }, (worktree: TaskKeptWorktree): string => JSON.stringify(worktree));
      }
      .width('100%')
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .outline({ width: 0.5, color: this.palette.lineSubtle, radius: 20 });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
