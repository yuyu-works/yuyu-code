// Shared MCP Tool-Diff Review sheet (1:1 port of Kettu for iOS McpToolReview.swift + g10-market hi-fi).
// Used from McpServerPage, SearchMarketplace, and ContextSheet (Session MCP section).
// Preselects added/changed tools without risk tags while leaving risky tools unchecked for explicit review.

import {
  mcpToolDiffDescriptionLines,
  mcpToolDiffParameterLines,
  preselectSafeChangedTools,
} from '@yuyu/kit';
import type {
  McpDiffLine,
  McpServerInsight,
  McpToolDiff,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { mcpStrings, McpStrings } from '../theme/McpStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct McpToolReviewSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop serverId: string = '';
  @Prop serverName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private loading: boolean = true;
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  @State private diffs: McpToolDiff[] = [];
  @State private selectedNames: string[] = [];
  @State private tagsByTool: Record<string, string[]> = {};
  onAccepted: (acceptedNames: string[]) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    void this.loadDiffs();
  }

  private ms(): McpStrings {
    return mcpStrings(this.lang);
  }

  private async loadDiffs(): Promise<void> {
    if (this.hostId.length === 0 || this.serverId.length === 0) {
      this.loading = false;
      return;
    }
    this.loading = true;
    this.errorText = '';
    try {
      const results = await Promise.all([
        this.store.fetchMcpToolDiff(this.hostId, this.serverId),
        this.store.fetchMcpInsights(this.hostId, this.serverId).catch((): McpServerInsight[] => []),
      ]);
      const list = results[0];
      const insights = results[1];
      const tagsMap: Record<string, string[]> = {};
      const insight = insights.find((i: McpServerInsight): boolean => i.serverId === this.serverId) ?? insights[0];
      if (insight !== undefined && insight.tools !== null) {
        for (let i = 0; i < insight.tools.length; i++) {
          const tool = insight.tools[i];
          tagsMap[tool.name] = tool.tags.slice();
        }
      }
      // Only added/changed tools are actionable; removed tools are informational.
      // Safe tools without risk tags are preselected; tools with risk tags start unchecked.
      this.tagsByTool = tagsMap;
      this.diffs = list;
      this.selectedNames = preselectSafeChangedTools(list, tagsMap);
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.lang);
    } finally {
      this.loading = false;
    }
  }

  private selectableNames(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.diffs.length; i++) {
      if (this.diffs[i].kind !== 'removed') out.push(this.diffs[i].name);
    }
    return out;
  }

  private isSelected(name: string): boolean {
    return this.selectedNames.indexOf(name) >= 0;
  }

  private toggleTool(name: string): void {
    const idx = this.selectedNames.indexOf(name);
    const next = this.selectedNames.slice();
    if (idx >= 0) next.splice(idx, 1);
    else next.push(name);
    this.selectedNames = next;
  }

  private selectAll(): void {
    this.selectedNames = this.selectableNames();
  }

  private clearAll(): void {
    this.selectedNames = [];
  }

  private async acceptSelected(): Promise<void> {
    if (this.submitting || this.selectedNames.length === 0) return;
    this.submitting = true;
    this.errorText = '';
    try {
      const chosen = this.selectedNames.slice();
      await this.store.acceptMcpTools(this.hostId, this.serverId, chosen);
      this.onAccepted(chosen);
      this.onClose();
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.lang);
    } finally {
      this.submitting = false;
    }
  }

  @Builder
  private DiffBlock(label: string, lines: McpDiffLine[]) {
    if (lines.length > 0) {
      Column({ space: 4 }) {
        Text(label)
          .fontSize(scaledFont(10.5, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink3)
          .letterSpacing(0.6);
        Column({ space: 2 }) {
          ForEach(lines, (line: McpDiffLine, idx: number) => {
            Row({ space: 6 }) {
              Text(line.added ? '+' : '−')
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(600)
                .fontColor(line.added ? this.palette.success : this.palette.danger);
              Text(line.text)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(line.added ? this.palette.success : this.palette.danger)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .padding({ left: 8, right: 8, top: 4, bottom: 4 })
            .borderRadius(6)
            .backgroundColor(line.added ? this.palette.successTint : this.palette.dangerTint);
          }, (line: McpDiffLine, idx: number): string => `${idx}:${line.added}:${line.text}`);
        }
        .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  private tagsForTool(name: string): string[] {
    return this.tagsByTool[name] ?? [];
  }

  private toolTagLabel(tag: string): string {
    const norm = tag.trim().toLowerCase();
    if (norm === 'read-only' || norm === 'readonly') return this.ms().toolTagReadOnly;
    if (norm === 'deletes' || norm === 'delete' || norm === 'destructive') return this.ms().toolTagDeletes;
    return this.ms().toolTagChanges;
  }

  private isDeleteTag(tag: string): boolean {
    const norm = tag.trim().toLowerCase();
    return norm === 'deletes' || norm === 'delete' || norm === 'destructive';
  }

  private isReadOnlyTag(tag: string): boolean {
    const norm = tag.trim().toLowerCase();
    return norm === 'read-only' || norm === 'readonly';
  }

  @Builder
  private DiffCard(diff: McpToolDiff) {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        if (diff.kind !== 'removed') {
          Stack({ alignContent: Alignment.Center }) {
            if (this.isSelected(diff.name)) {
              YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill });
            }
          }
          .width(20)
          .height(20)
          .borderRadius(6)
          .backgroundColor(this.isSelected(diff.name) ? this.palette.control : Color.Transparent)
          .border({
            width: this.isSelected(diff.name) ? 0 : 1.5,
            color: this.isSelected(diff.name) ? this.palette.control : this.palette.lineStrong,
          });
        }

        Column({ space: 5 }) {
          Text(diff.name)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(600)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .maxLines(2);

          Flex({ wrap: FlexWrap.Wrap }) {
            Text(diff.kind === 'added'
              ? this.ms().toolAddedBadge
              : (diff.kind === 'removed' ? this.ms().toolRemovedBadge : this.ms().toolChangedBadge))
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(diff.kind === 'added'
                ? this.palette.control
                : (diff.kind === 'removed' ? this.palette.ink2 : this.palette.warning))
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(6)
              .backgroundColor(diff.kind === 'added'
                ? this.palette.controlTint
                : (diff.kind === 'removed' ? this.palette.subtle : this.palette.warningTint))
              .margin({ right: 5, bottom: 4 });

            ForEach(this.tagsForTool(diff.name), (tag: string, idx: number) => {
              Text(this.toolTagLabel(tag))
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.isDeleteTag(tag)
                  ? this.palette.danger
                  : (this.isReadOnlyTag(tag) ? this.palette.ink2 : this.palette.warning))
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .borderRadius(6)
                .backgroundColor(this.isDeleteTag(tag)
                  ? this.palette.dangerTint
                  : (this.isReadOnlyTag(tag) ? this.palette.subtle : this.palette.warningTint))
                .margin({ right: 5, bottom: 4 });
            }, (tag: string, idx: number): string => `${diff.name}-tag-${tag}-${idx}`);
          }
          .width('100%');
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      if (diff.kind === 'removed') {
        Text(this.ms().toolRemovedNote)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      } else {
        this.DiffBlock(this.ms().sectionDescription, mcpToolDiffDescriptionLines(diff));
        this.DiffBlock(this.ms().sectionParameters, mcpToolDiffParameterLines(diff));
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({
      width: this.isSelected(diff.name) ? 1 : 0.5,
      color: this.isSelected(diff.name) ? this.palette.control : this.palette.line,
    })
    .onClick((): void => {
      if (diff.kind !== 'removed') this.toggleTool(diff.name);
    });
  }

  build() {
    Column({ space: 0 }) {
      // Header
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.ms().toolReviewTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink);
          if (this.serverName.length > 0) {
            Text(this.serverName)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (!this.loading && this.selectableNames().length > 0) {
          Text(this.selectedNames.length === this.selectableNames().length
            ? this.ms().clearSelection
            : this.ms().selectAll)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .onClick((): void => {
              if (this.selectedNames.length === this.selectableNames().length) this.clearAll();
              else this.selectAll();
            });
        }
      }
      .width('100%')
      .padding({ left: 18, right: 18, top: 16, bottom: 10 });

      Text(this.ms().toolReviewPreselectHint)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .lineHeight(18)
        .width('100%')
        .padding({ left: 18, right: 18, bottom: 12 });

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 10 });
      }

      if (this.loading) {
        Column({ space: 10 }) {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      } else if (this.diffs.length === 0) {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 28, tint: this.palette.success });
          Text(this.ms().toolReviewEmpty)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .padding({ left: 24, right: 24 });
      } else {
        List({ space: 10 }) {
          ForEach(this.diffs, (diff: McpToolDiff) => {
            ListItem() {
              this.DiffCard(diff);
            }
          }, (diff: McpToolDiff): string => `${diff.name}:${diff.kind}:${this.isSelected(diff.name)}`);
        }
        .width('100%')
        .layoutWeight(1)
        .padding({ left: 16, right: 16, top: 4, bottom: 16 });
      }

      Divider().color(this.palette.line).strokeWidth(0.5);

      Row({ space: 10 }) {
        Button(this.ms().keepAllHeld)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .enabled(!this.submitting)
          .onClick((): void => this.onClose());

        Button(this.submitting
          ? this.ms().accepting
          : this.ms().acceptSelected.replace('{n}', String(this.selectedNames.length)))
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(!this.submitting && this.selectedNames.length > 0 ? this.palette.onFill : '#FFFFFF')
          .backgroundColor(!this.submitting && this.selectedNames.length > 0 ? this.palette.control : this.palette.disabled)
          .borderRadius(12)
          .enabled(!this.submitting && this.selectedNames.length > 0)
          .onClick((): void => { void this.acceptSelected(); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
