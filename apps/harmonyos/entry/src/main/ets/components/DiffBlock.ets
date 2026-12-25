// Syntax-highlighted unified code diff card ported from Kettu for iOS.

import type { DiffFile, DiffLine, DiffLineBatch, SyntaxToken } from '@yuyu/kit';
import {
  DIFF_BATCH_LINES,
  diffContentSignature,
  diffLineNumColumnWidth,
  sliceDiffLineBatch,
  tokenizeCodeLine,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct DiffBlock {
  @Prop @Watch('onDiffChanged') diff: DiffFile;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Require @Prop language: AppLanguage;
  @State private visibleLimit: number = DIFF_BATCH_LINES;
  @State private cachedLineNumWidth: number = 0;
  @State private cachedBatch: DiffLineBatch = { visible: [], remaining: 0, total: 0 };
  @State private diffRenderKey: string = '';
  private lastDiffSignature: string = '';

  private syncDiffCache(resetLimit: boolean): void {
    if (resetLimit) {
      this.visibleLimit = DIFF_BATCH_LINES;
    }
    this.cachedLineNumWidth = diffLineNumColumnWidth(this.diff.lines);
    this.cachedBatch = sliceDiffLineBatch(this.diff.lines, this.visibleLimit);
  }

  aboutToAppear(): void {
    const signature = diffContentSignature(this.diff);
    this.lastDiffSignature = signature;
    this.diffRenderKey = signature;
    this.syncDiffCache(true);
  }

  private onDiffChanged(): void {
    const signature = diffContentSignature(this.diff);
    if (signature !== this.lastDiffSignature) {
      this.lastDiffSignature = signature;
      this.diffRenderKey = signature;
      this.syncDiffCache(true);
    }
  }

  private showMoreLines(): void {
    this.visibleLimit += DIFF_BATCH_LINES;
    this.cachedBatch = sliceDiffLineBatch(this.diff.lines, this.visibleLimit);
  }

  private lineBackground(kind: string): string {
    if (kind === 'add') {
      return this.palette.diffAdd;
    }
    if (kind === 'remove') {
      return this.palette.diffDel;
    }
    if (kind === 'hunk') {
      return this.palette.subtle;
    }
    return 'transparent';
  }

  private prefixChar(kind: string): string {
    if (kind === 'add') {
      return '+';
    }
    if (kind === 'remove') {
      return '-';
    }
    if (kind === 'hunk') {
      return '';
    }
    return ' ';
  }

  private tokenColor(kind: string): string {
    if (kind === 'keyword') {
      return this.palette.syntaxKeyword;
    }
    if (kind === 'string') {
      return this.palette.syntaxString;
    }
    if (kind === 'number') {
      return this.palette.syntaxNumber;
    }
    if (kind === 'function') {
      return this.palette.syntaxFunction;
    }
    if (kind === 'type') {
      return this.palette.syntaxType;
    }
    if (kind === 'comment') {
      return this.palette.syntaxComment;
    }
    return this.palette.ink;
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(this.diff.path)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Text(`+${this.diff.added}`)
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontColor(this.palette.added);
        Text(`-${this.diff.removed}`)
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontColor(this.palette.removed);
      }
      .width('100%')
      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .border({ width: { bottom: 1 }, color: this.palette.lineSubtle });

      Scroll() {
        Column({ space: 0 }) {
          ForEach(this.cachedBatch.visible, (line: DiffLine, idx: number) => {
            Column({ space: 0 }) {
              Row({ space: 6 }) {
                if (this.cachedLineNumWidth > 0 && line.kind !== 'hunk') {
                  Text(line.oldLine !== undefined ? `${line.oldLine}` : '')
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.faint)
                    .textAlign(TextAlign.End)
                    .width(this.cachedLineNumWidth);
                  Text(line.newLine !== undefined ? `${line.newLine}` : '')
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.faint)
                    .textAlign(TextAlign.End)
                    .width(this.cachedLineNumWidth);
                }

                Text(this.prefixChar(line.kind))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(
                    line.kind === 'add'
                      ? this.palette.added
                      : line.kind === 'remove'
                        ? this.palette.removed
                        : this.palette.faint
                  )
                  .width(12);

                if (line.kind === 'hunk') {
                  Text(line.text)
                    .fontSize(scaledFont(11, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.threadMuted);
                } else {
                  Text() {
                    ForEach(tokenizeCodeLine(line.text), (tok: SyntaxToken) => {
                      Span(tok.text)
                        .fontColor(this.tokenColor(tok.kind))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY);
                    }, (_tok: SyntaxToken, tokIdx: number) => `${idx}-${tokIdx}`);
                  }
                }
              }
              .width('100%')
              .padding({ left: 8, right: 10, top: 2, bottom: 2 })
              .backgroundColor(this.lineBackground(line.kind));

              if (line.noNewline === true) {
                Row() {
                  Text('\\ No newline at end of file')
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.faint);
                }
                .width('100%')
                .padding({
                  left: this.cachedLineNumWidth > 0 ? (this.cachedLineNumWidth * 2 + 38) : 26,
                  right: 10,
                  top: 1,
                  bottom: 2,
                })
                .backgroundColor(this.lineBackground(line.kind));
              }
            }
            .alignItems(HorizontalAlign.Start);
          }, (_line: DiffLine, idx: number) => `${this.diffRenderKey}-${idx}`);
        }
        .alignItems(HorizontalAlign.Start);
      }
      .scrollable(ScrollDirection.Horizontal)
      .width('100%');

      if (this.cachedBatch.remaining > 0) {
        Row() {
          Text(
            yuyuUiCopy(this.language).diffShowMoreLines.replace(
              '{n}',
              String(this.cachedBatch.remaining),
            ),
          )
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.control)
            .fontWeight(FontWeight.Medium);
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding({ top: 9, bottom: 9 })
        .backgroundColor(this.palette.subtle)
        .border({ width: { top: 1 }, color: this.palette.lineSubtle })
        .onClick((): void => {
          this.showMoreLines();
        });
      }
    }
    .width('100%')
    .backgroundColor(this.palette.codeBlock)
    .borderRadius(12)
    .border({ width: 1, color: this.palette.lineSubtle })
    .clip(true);
  }
}
