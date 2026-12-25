// MCP & Project Settings detail dock bodies (1:1 port of Kettu for iOS McpDocks.swift)
// plus shared MCP target-word formatter for McpChangeCard and RequestDock.

import { entryCommandText, folderTrustBodyText, MCP_CHANGE_DOCK_LIMIT, visibleText } from '@yuyu/kit';
import type {
  McpChangeEntry,
  McpChangeSwitch,
  McpChangeTarget,
  ProjectMcpEntry,
  ThreadEntry,
} from '@yuyu/kit';
import { mcpStrings } from '../theme/McpStrings';
import type { ThemePalette } from '../theme/Palette';
import { requestStrings } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { ExpandableCode } from './PermissionTargetBox';

/** Formats a switch target scope into localized human words (matching iOS `McpTargetWords`). */
export function mcpTargetWords(target: McpChangeTarget, lang: AppLanguage): string {
  const s = mcpStrings(lang);
  if (target.kind === 'agent') {
    return s.targetAgent.replace('{name}', target.agentId ?? 'agent');
  }
  if (target.kind === 'project') {
    const raw = target.path ?? '';
    const idx = raw.lastIndexOf('/');
    const base = idx >= 0 && idx < raw.length - 1 ? raw.slice(idx + 1) : raw;
    return s.targetProject.replace('{name}', base.length > 0 ? base : 'project');
  }
  if (target.kind === 'tool') {
    return s.targetTool.replace('{name}', target.tool ?? 'tool');
  }
  return '';
}

/** Compact summary body shown inside RequestDock when an `mcp_change` waits for answer. */
@Component
export struct McpChangeDock {
  @Prop entry: McpChangeEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop open: boolean = false;
  onOpenChange: (open: boolean) => void = () => {};

  build() {
    Column({ space: 6 }) {
      if (this.entry.action === 'add' && this.entry.server !== undefined) {
        Row({ space: 8 }) {
          Text(this.entry.server.type === 'http'
            ? requestStrings(this.lang).mcpRemoteLabel
            : requestStrings(this.lang).mcpCommandLabel)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width(62);
          Scroll() {
            ExpandableCode({
              content: this.entry.server.target,
              open: this.open,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
              onOpenChange: (open: boolean): void => this.onOpenChange(open),
            });
          }
          .layoutWeight(1)
          .constraintSize({ maxHeight: 200 })
          .align(Alignment.Top)
          .scrollBar(BarState.Auto);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);

        if (this.entry.server.oauth === true) {
          Text(requestStrings(this.lang).mcpAuthOAuth)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.control)
            .width('100%');
        }

        if (this.entry.server.values.length > 0) {
          Row({ space: 8 }) {
            Text(requestStrings(this.lang).mcpEnvLabel)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width(62);
            Text(visibleText(this.entry.server.values.map((v): string => v.name).join(', ')))
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%');
        }
      } else if (this.entry.items.length > 0) {
        Scroll() {
          Column({ space: 6 }) {
            ForEach(this.entry.items.slice(0, this.open ? this.entry.items.length : MCP_CHANGE_DOCK_LIMIT),
              (sw: McpChangeSwitch, idx: number) => {
                Row({ space: 6 }) {
                  Text(visibleText(sw.title))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  if (mcpTargetWords(sw.target, this.lang).length > 0) {
                    Text(visibleText(mcpTargetWords(sw.target, this.lang)))
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1);
                  }
                  Text(`${sw.from ? 'ON' : 'OFF'} → ${sw.to ? 'ON' : 'OFF'}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(sw.to ? this.palette.ok : this.palette.ink2);
                }
                .width('100%');
              }, (sw: McpChangeSwitch, idx: number): string => `dock-mcp-${idx}-${JSON.stringify(sw)}`);
          }
          .width('100%');
        }
        .width('100%')
        .constraintSize({ maxHeight: 200 })
        .scrollBar(BarState.Auto);

        if (this.entry.items.length > MCP_CHANGE_DOCK_LIMIT) {
          Text(this.open
            ? sessionStrings(this.lang).showLess
            : yuyuUiCopy(this.lang).showAllCount.replace('{n}', String(this.entry.items.length)))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ top: 2, bottom: 2 })
            .alignSelf(ItemAlign.Start)
            .onClick((): void => this.onOpenChange(!this.open));
        }
      }
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .backgroundColor(this.palette.card)
    .borderRadius(11)
    .border({ width: 0.5, color: this.palette.lineSubtle });
  }
}

/** Compact summary body shown inside RequestDock when a `project_mcp` waits for answer. */
@Component
export struct ProjectSettingsDock {
  @Prop entry: ProjectMcpEntry;
  @Prop agentName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop open: boolean = false;
  onOpenChange: (open: boolean) => void = () => {};

  /** Every server and setting a line each, the same text the buttons are decided by. */
  private commandText(): string {
    const entry: ThreadEntry = { id: this.entry.id, kind: 'project_mcp', createdAt: 0, projectMcp: this.entry };
    return entryCommandText(entry);
  }

  build() {
    Column({ space: 6 }) {
      if (this.entry.folderTrust === true) {
        Text(folderTrustBodyText(this.agentName, this.lang))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
      }
      if ((this.entry.files?.length ?? 0) > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach((this.entry.files ?? []).slice(0, 4), (file: string) => {
            Text(visibleText(file))
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink2)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .margin({ right: 5, bottom: 4 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(6);
          }, (file: string): string => file);
        }
        .width('100%');
      }

      if (this.commandText().length > 0) {
        Scroll() {
          ExpandableCode({
            content: this.commandText(),
            open: this.open,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onOpenChange: (open: boolean): void => this.onOpenChange(open),
          });
        }
        .width('100%')
        .constraintSize({ maxHeight: 200 })
        .align(Alignment.Top)
        .scrollBar(BarState.Auto);
      }
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .backgroundColor(this.palette.card)
    .borderRadius(11)
    .border({ width: 0.5, color: this.palette.lineSubtle });
  }
}
