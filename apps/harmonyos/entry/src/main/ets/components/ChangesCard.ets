// Per-turn edited files summary card with expandable compact inline diffs,
// ported 1:1 from Kettu for iOS ChangesCard.swift.

import { computeCompactLineDiff } from '@yuyu/kit';
import type { CompactDiffHunk, CompactDiffResult, DiffLine, FileChange } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

interface CompactLineView {
  kind: string;
  text: string;
}

interface FileDiffRow {
  path: string;
  fileName: string;
  folder: string;
  added: number;
  removed: number;
  lines: CompactLineView[];
}

function splitPathParts(path: string): string[] {
  const slash = path.lastIndexOf('/');
  if (slash < 0) return [path, ''];
  return [path.slice(slash + 1), path.slice(0, slash)];
}

function buildFileRows(changes: FileChange[]): FileDiffRow[] {
  const rows: FileDiffRow[] = [];
  for (let i = 0; i < changes.length; i++) {
    const file = changes[i];
    let added = 0;
    let removed = 0;
    const allLines: CompactLineView[] = [];
    for (let e = 0; e < file.edits.length; e++) {
      const edit = file.edits[e];
      const computed: CompactDiffResult = computeCompactLineDiff(edit.oldText, edit.newText, 2);
      added += computed.insertions;
      removed += computed.deletions;
      for (let h = 0; h < computed.hunks.length; h++) {
        const hunk: CompactDiffHunk = computed.hunks[h];
        if (allLines.length > 0 && hunk.lines.length > 0) {
          allLines.push({ kind: 'gap', text: '···' });
        }
        for (let l = 0; l < hunk.lines.length; l++) {
          const line: DiffLine = hunk.lines[l];
          allLines.push({ kind: line.kind, text: line.text });
        }
      }
    }
    const parts = splitPathParts(file.path);
    rows.push({
      path: file.path,
      fileName: parts[0],
      folder: parts[1],
      added: added > 0 ? added : file.added,
      removed: removed > 0 ? removed : file.removed,
      lines: allLines.slice(0, 120),
    });
  }
  rows.sort((a: FileDiffRow, b: FileDiffRow): number => {
    const da = a.added + a.removed;
    const db = b.added + b.removed;
    if (da !== db) return db - da;
    return a.path.localeCompare(b.path);
  });
  return rows;
}

@Component
export struct ChangesCard {
  @Prop changes: FileChange[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State expandedPaths: string[] = [];
  @State showAll: boolean = false;

  private rows(): FileDiffRow[] {
    return buildFileRows(this.changes);
  }

  private isExpanded(path: string): boolean {
    return this.expandedPaths.includes(path);
  }

  private togglePath(path: string): void {
    if (this.expandedPaths.includes(path)) {
      this.expandedPaths = this.expandedPaths.filter((p: string): boolean => p !== path);
    } else {
      this.expandedPaths = this.expandedPaths.concat(path);
    }
  }

  private totals(list: FileDiffRow[]): number[] {
    let added = 0;
    let removed = 0;
    for (let i = 0; i < list.length; i++) {
      added += list[i].added;
      removed += list[i].removed;
    }
    return [added, removed];
  }

  private headerLabel(count: number): string {
    const copy = sessionStrings(this.language);
    return count === 1 ? copy.changesOneFile : copy.changesManyFiles.replace('{count}', String(count));
  }

  private lineBarColor(kind: string): string {
    if (kind === 'add') return this.palette.added;
    if (kind === 'remove') return this.palette.removed;
    return 'transparent';
  }

  private lineBgColor(kind: string): string {
    if (kind === 'add') return this.palette.diffAdd;
    if (kind === 'remove') return this.palette.diffDel;
    return 'transparent';
  }

  private lineTextColor(kind: string): string {
    if (kind === 'gap') return this.palette.faint;
    if (kind === 'context') return this.palette.ink3;
    return this.palette.ink;
  }

  @Builder
  private CompactDiffView(lines: CompactLineView[]) {
    Scroll() {
      Column({ space: 0 }) {
        ForEach(lines, (line: CompactLineView, idx: number) => {
          Row({ space: 6 }) {
            Row()
              .width(2.5)
              .height(18)
              .backgroundColor(this.lineBarColor(line.kind));
            Text(line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : line.kind === 'gap' ? ' ' : ' ')
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(line.kind === 'add' ? this.palette.added :
                line.kind === 'remove' ? this.palette.removed : this.palette.faint)
              .width(10);
            Text(line.text.length > 0 ? line.text : ' ')
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.lineTextColor(line.kind))
              .maxLines(1);
          }
          .padding({ right: 10, top: 1, bottom: 1 })
          .backgroundColor(this.lineBgColor(line.kind))
          .constraintSize({ minWidth: '100%' });
        }, (line: CompactLineView, idx: number): string => `${idx}:${line.kind}:${line.text.length}`);
      }
      .alignItems(HorizontalAlign.Start);
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%')
    .padding({ top: 4, bottom: 6 })
    .backgroundColor(this.palette.codeBlock);
  }

  build() {
    if (this.changes.length > 0) {
      Column({ space: 0 }) {
        // Card header
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'file-edit', iconSize: 15, tint: this.palette.ink3 });
          Text(this.headerLabel(this.rows().length))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (this.totals(this.rows())[0] > 0) {
            Text(`+${this.totals(this.rows())[0]}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.added);
          }
          if (this.totals(this.rows())[1] > 0) {
            Text(`−${this.totals(this.rows())[1]}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.removed);
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 9 });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

        // File rows (top 3 by default, expandable to all)
        ForEach(
          this.showAll ? this.rows() : this.rows().slice(0, 3),
          (file: FileDiffRow, index: number) => {
            if (index > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 12 });
            }
            Column({ space: 0 }) {
              Row({ space: 6 }) {
                YuyuIcon({
                  icon: this.isExpanded(file.path) ? 'chevron-down' : 'chevron-right',
                  iconSize: 12,
                  tint: this.palette.faint,
                });
                Column({ space: 1 }) {
                  Text(file.fileName)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  if (file.folder.length > 0) {
                    Text(file.folder)
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.faint)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                if (file.added > 0) {
                  Text(`+${file.added}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.added);
                }
                if (file.removed > 0) {
                  Text(`−${file.removed}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.removed);
                }
              }
              .width('100%')
              .padding({ left: 10, right: 12, top: 8, bottom: 8 })
              .onClick((): void => {
                this.togglePath(file.path);
              });

              if (this.isExpanded(file.path) && file.lines.length > 0) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                this.CompactDiffView(file.lines);
              }
            }
            .width('100%');
          },
          (file: FileDiffRow): string => `${file.path}:${file.added}:${file.removed}:${this.isExpanded(file.path)}`,
        );

        if (this.rows().length > 3) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          Row() {
            Text(this.showAll
              ? sessionStrings(this.language).changesShowLess
              : sessionStrings(this.language).changesShowMore.replace('{count}', String(this.rows().length - 3)))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.control);
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 8, bottom: 9 })
          .onClick((): void => {
            this.showAll = !this.showAll;
          });
        }
      }
      .width('100%')
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .clip(true);
    }
  }
}
