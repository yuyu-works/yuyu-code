// MCP & Project Settings detail dock bodies (1:1 port of Kettu for iOS McpDocks.swift)
// plus shared MCP target-word formatter for McpChangeCard and RequestDock.

import { projectMcpIsWhole } from '@yuyu/kit';
import type {
  McpChangeEntry,
  McpChangeSwitch,
  McpChangeTarget,
  ProjectMcpEntry,
  ProjectMcpItem,
  ProjectMcpServer,
} from '@yuyu/kit';
import { mcpStrings } from '../theme/McpStrings';
import type { ThemePalette } from '../theme/Palette';
import { requestStrings } from '../theme/RequestStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';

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
          Text(this.entry.server.target)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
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
            Text(this.entry.server.values.map((v): string => v.name).join(', '))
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
        ForEach(this.entry.items.slice(0, 4), (sw: McpChangeSwitch, idx: number) => {
          Row({ space: 6 }) {
            Text(sw.title)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            if (mcpTargetWords(sw.target, this.lang).length > 0) {
              Text(mcpTargetWords(sw.target, this.lang))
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
        }, (_sw: McpChangeSwitch, idx: number): string => `dock-mcp-${idx}`);

        if (this.entry.items.length > 4) {
          Text(`+${this.entry.items.length - 4}`)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .alignSelf(ItemAlign.Start);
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
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Column({ space: 6 }) {
      if ((this.entry.files?.length ?? 0) > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach((this.entry.files ?? []).slice(0, 4), (file: string) => {
            Text(file)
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

      if (this.entry.servers.length > 0) {
        ForEach(this.entry.servers.slice(0, 3), (srv: ProjectMcpServer) => {
          Row({ space: 6 }) {
            Text(srv.name)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1);
            if (srv.target.length > 0) {
              Text(srv.target)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
          }
          .width('100%');
        }, (srv: ProjectMcpServer): string => `${srv.name}:${srv.target}`);
      }

      if (projectMcpIsWhole(this.entry) && (this.entry.items?.length ?? 0) > 0) {
        ForEach((this.entry.items ?? []).slice(0, 3), (item: ProjectMcpItem, idx: number) => {
          Row({ space: 6 }) {
            Text(item.kind)
              .fontSize(scaledFont(10.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 5, right: 5, top: 1, bottom: 1 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(5);
            Text(item.target)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%');
        }, (_item: ProjectMcpItem, idx: number): string => `dock-pmi-${idx}`);
      }
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .backgroundColor(this.palette.card)
    .borderRadius(11)
    .border({ width: 0.5, color: this.palette.lineSubtle });
  }
}
