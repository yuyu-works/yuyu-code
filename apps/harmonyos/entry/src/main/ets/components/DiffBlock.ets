// Syntax-highlighted unified code diff card ported from Kettu for iOS.

import type { DiffFile, DiffLine, SyntaxToken } from '@yuyu/kit';
import { tokenizeCodeLine } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';

@Component
export struct DiffBlock {
  @Prop diff: DiffFile;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  private lineBackground(kind: string): string {
    if (kind === 'add') {
      return this.palette.diffAdd;
    }
    if (kind === 'remove') {
      return this.palette.diffDel;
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
          ForEach(this.diff.lines, (line: DiffLine, idx: number) => {
            Row({ space: 6 }) {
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
          }, (_line: DiffLine, idx: number) => `${this.diff.path}-${idx}`);
        }
        .alignItems(HorizontalAlign.Start);
      }
      .scrollable(ScrollDirection.Horizontal)
      .width('100%');
    }
    .width('100%')
    .backgroundColor(this.palette.codeBlock)
    .borderRadius(12)
    .border({ width: 1, color: this.palette.lineSubtle })
    .clip(true);
  }
}
