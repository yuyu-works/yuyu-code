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

// The host applies the same threshold to fallback patches. Full text may still
// contain minified lines, where creating a Span per token is prohibitively expensive.
const MAX_HIGHLIGHT_CHARS = 4000;

interface DiffGap {
  id: string;
  row: number;
  start: number;
  count: number;
  leading: boolean;
}

interface GitDiffRow {
  key: string;
  line?: DiffLine;
  gap?: DiffGap;
}

interface CodeLineArgs {
  line: DiffLine;
  key: string;
  gutter: number;
}

// Store just the holes in the list. An expansion adjusts their positions without
// scanning the file again or allocating one UI row per line.
export class GitDiffRows implements IDataSource {
  private listeners: Set<DataChangeListener> = new Set();
  private lines: DiffLine[] = [];
  private gaps: DiffGap[] = [];
  private revealed: Map<string, number>;
  private revision: number = 0;
  private count: number = 0;
  gutter: number = 0;

  constructor(revealed: Map<string, number>) {
    this.revealed = revealed;
  }

  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.add(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners.delete(listener); }
  totalCount(): number { return this.count; }

  replace(file: string, lines: DiffLine[]): void {
    this.lines = lines;
    this.revision++;
    this.gutter = diffLineNumColumnWidth(lines);
    this.gaps = [];
    let i = 0;
    while (i < lines.length) {
      if (lines[i].kind !== 'context' || lines[i].noNewline) {
        i++;
        continue;
      }
      const from = i;
      while (i < lines.length && lines[i].kind === 'context' && !lines[i].noNewline) i++;
      const leading = from === 0 || lines[from - 1].kind === 'hunk';
      const trailing = i === lines.length || lines[i].kind === 'hunk';
      const start = from + (leading ? 0 : 3);
      const end = i - (trailing ? 0 : 3);
      if (end <= start) continue;
      const id = `${file}:${lines[start].oldLine}:${lines[start].newLine}`;
      const shown = this.revealed.get(id) ?? 0;
      if (end - start > shown) {
        this.gaps.push({ id, row: 0, start: leading ? start : start + shown, count: end - start - shown, leading });
      }
    }
    this.reindex();
  }

  private reindex(): void {
    let skipped = 0;
    for (let i = 0; i < this.gaps.length; i++) {
      const gap = this.gaps[i];
      gap.row = gap.start - skipped;
      skipped += gap.count - 1;
    }
    this.count = this.lines.length - skipped;
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
  }

  reveal(gap: DiffGap): void {
    const at = this.gaps.indexOf(gap);
    if (at < 0) return;
    const take = Math.min(gap.count, DIFF_BATCH_LINES);
    this.revealed.set(gap.id, (this.revealed.get(gap.id) ?? 0) + take);
    gap.count -= take;
    if (!gap.leading) gap.start += take;
    if (gap.count === 0) this.gaps.splice(at, 1);
    this.reindex();
  }

  getData(index: number): GitDiffRow {
    let low = 0;
    let high = this.gaps.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.gaps[middle].row < index) low = middle + 1;
      else high = middle;
    }
    if (low < this.gaps.length && this.gaps[low].row === index) {
      const gap = this.gaps[low];
      return { key: `${this.revision}:gap:${gap.start}:${gap.count}`, gap };
    }
    const prior = this.gaps[low - 1];
    const pos = low === 0 ? index : prior.start + prior.count + index - prior.row - 1;
    return { key: `${this.revision}:line:${pos}`, line: this.lines[pos] };
  }
}

@Component
export struct DiffBlock {
  gitRows?: GitDiffRows = undefined;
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
    if (this.gitRows) return;
    const signature = diffContentSignature(this.diff);
    this.lastDiffSignature = signature;
    this.diffRenderKey = signature;
    this.syncDiffCache(true);
  }

  private onDiffChanged(): void {
    if (this.gitRows) return;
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

  private gapLabel(count: number): string {
    const words = yuyuUiCopy(this.language);
    if (count === 1) return words.diffRevealOne;
    if (count <= DIFF_BATCH_LINES) return words.diffReveal.replace('{n}', String(count));
    return words.diffRevealBatch.replace('{n}', String(DIFF_BATCH_LINES)).replace('{left}', String(count));
  }

  private showMoreLabel(remaining: number): string {
    const words = yuyuUiCopy(this.language);
    if (remaining === 1) return words.diffShowMoreOneLine;
    return words.diffShowMoreLines.replace('{n}', String(remaining));
  }

  @Builder
  private CodeLine($$: CodeLineArgs) {
    Column({ space: 0 }) {
      Row({ space: 6 }) {
        if ($$.gutter > 0 && $$.line.kind !== 'hunk') {
          Text($$.line.oldLine !== undefined ? `${$$.line.oldLine}` : '')
            .fontSize(scaledFont(10.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.End)
            .width($$.gutter);
          Text($$.line.newLine !== undefined ? `${$$.line.newLine}` : '')
            .fontSize(scaledFont(10.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.End)
            .width($$.gutter);
        }

        Text(this.prefixChar($$.line.kind))
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(
            $$.line.kind === 'add'
              ? this.palette.added
              : $$.line.kind === 'remove'
                ? this.palette.removed
                : this.palette.faint
          )
          .width(12);

        if ($$.line.kind === 'hunk') {
          Text($$.line.text)
            .fontSize(scaledFont(11, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.threadMuted)
            .layoutWeight(this.gitRows ? 1 : 0);
        } else if (this.gitRows && $$.line.text.length > MAX_HIGHLIGHT_CHARS) {
          Text($$.line.text)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        } else {
          Text() {
            ForEach(tokenizeCodeLine($$.line.text), (tok: SyntaxToken) => {
              Span(tok.text)
                .fontColor(this.tokenColor(tok.kind))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY);
            }, (_tok: SyntaxToken, tokIdx: number) => `${$$.key}-${tokIdx}`);
          }.layoutWeight(this.gitRows ? 1 : 0);
        }
      }
      .width('100%')
      .padding({ left: 8, right: 10, top: 2, bottom: 2 })
      .backgroundColor(this.lineBackground($$.line.kind));

      if ($$.line.noNewline === true) {
        Row() {
          Text('\\ No newline at end of file')
            .fontSize(scaledFont(10.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint);
        }
        .width('100%')
        .padding({
          left: $$.gutter > 0 ? ($$.gutter * 2 + 38) : 26,
          right: 10,
          top: 1,
          bottom: 2,
        })
        .backgroundColor(this.lineBackground($$.line.kind));
      }
    }
    .alignItems(HorizontalAlign.Start);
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

      if (this.gitRows !== undefined) {
        List() {
          LazyForEach(this.gitRows, (row: GitDiffRow) => {
            ListItem() {
              if (row.gap !== undefined) {
                Text(this.gapLabel(row.gap.count))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.control)
                  .textAlign(TextAlign.Center)
                  .width('100%').padding(10).backgroundColor(this.palette.subtle)
                  .onClick((): void => {
                    if (row.gap) this.gitRows?.reveal(row.gap);
                  });
              } else if (row.line !== undefined) {
                this.CodeLine({ line: row.line, key: row.key, gutter: this.gitRows?.gutter ?? 0 });
              }
            }
          }, (row: GitDiffRow): string => row.key);
        }.width('100%').layoutWeight(1).cachedCount(3);
      } else {
        Scroll() {
          Column({ space: 0 }) {
            ForEach(this.cachedBatch.visible, (line: DiffLine, idx: number) => {
              this.CodeLine({ line: line, key: String(idx), gutter: this.cachedLineNumWidth });
            }, (_line: DiffLine, idx: number) => `${this.diffRenderKey}-${idx}`);
          }
          .alignItems(HorizontalAlign.Start);
        }
        .scrollable(ScrollDirection.Horizontal)
        .width('100%');

        if (this.cachedBatch.remaining > 0) {
          Row() {
            Text(this.showMoreLabel(this.cachedBatch.remaining))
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
    }
    .width('100%')
    .backgroundColor(this.palette.codeBlock)
    .borderRadius(12)
    .border({ width: 1, color: this.palette.lineSubtle })
    .clip(true);
  }
}
