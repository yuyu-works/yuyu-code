// Desktop-ordered Home project rows and Edit-order rows,
// ported 1:1 from Kettu for iOS HomeProjects.swift and RunLine.swift.

import { homeNodeTitle } from '@yuyu/kit';
import type { HomeNode, HomeProjectLine, HomeProjectRowModel, TaskStepSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { ProjectTile } from './ProjectIconMark';
import { TaskRing } from './TaskRing';
import { TurnDots } from './TurnDots';

function formatProjectClock(epochMs: number, strings: YuyuStrings): string {
  if (epochMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return strings.homeNow;
  if (diffSec < 3600) return strings.homeMinutes.replace('%d', String(Math.floor(diffSec / 60)));
  const d = new Date(epochMs);
  if (diffSec < 86400) {
    const h = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
    const m = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
    return `${h}:${m}`;
  }
  if (diffSec < 7 * 86400) return strings.homeDays.replace('%d', String(Math.floor(diffSec / 86400)));
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** Stable 2-line project row shown on the Home screen. */
@Component
export struct HomeProjectRow {
  @ObjectLink store: AppStore;
  @Prop item: HomeProjectRowModel;
  @Prop several: boolean = false;
  @Prop showHostPill: boolean = true;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onOpen: () => void = () => {};
  onNewSession: () => void = () => {};
  onMarkAllRead: () => void = () => {};
  onOpenPanel: (panel: 'files' | 'changes' | 'artifacts') => void = () => {};
  onCustomizeIcon: () => void = () => {};
  onRemoveProject: () => void = () => {};

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private isNoProject(): boolean {
    return this.item.project === undefined;
  }

  private isRepo(): boolean {
    const p = this.item.project;
    if (p === undefined) return false;
    return p.isRepository === true || (p.repositories !== undefined && p.repositories.length > 0);
  }

  private displayName(): string {
    return this.item.project !== undefined ? this.item.project.name : projectStrings(this.lang()).noProject;
  }

  private hostPlatform(): string {
    return this.store.hostById(this.item.hostId)?.platform ?? 'linux';
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.item.hostId);
  }

  private hostConnecting(): boolean {
    const sig = this.store.hostById(this.item.hostId)?.signal;
    return sig === 'connecting' || sig === 'reconnecting';
  }

  private waitingCount(): number {
    return this.item.line.kind === 'waiting' ? this.item.line.nodes.length : 0;
  }

  private runningCount(): number {
    return this.item.line.kind === 'running' ? this.item.line.nodes.length : 0;
  }

  private firstNodeTitle(nodes: HomeNode[]): string {
    if (nodes.length === 0) return '';
    return homeNodeTitle(nodes[0]);
  }

  private secondLineMode(): 'connecting' | 'offline' | 'waiting' | 'running' | 'stopped' | 'unread' | 'latest' | 'empty' {
    if (!this.hostOnline() && this.item.nodes.length === 0) {
      return this.hostConnecting() ? 'connecting' : 'offline';
    }
    return this.item.line.kind;
  }

  private secondLineText(): string {
    const ps = projectStrings(this.lang());
    const mode = this.secondLineMode();
    const line: HomeProjectLine = this.item.line;
    switch (mode) {
      case 'connecting':
        return ps.connectingHostLine.replace('{host}', this.item.hostName);
      case 'offline':
        return ps.hostIsOffline.replace('{host}', this.item.hostName);
      case 'waiting': {
        const title = this.firstNodeTitle(line.nodes);
        return line.nodes.length > 1
          ? ps.waitingMulti.replace('{n}', String(line.nodes.length)).replace('{title}', title)
          : ps.waitingSingle.replace('{title}', title);
      }
      case 'running': {
        if (line.nodes.length > 1) {
          const sep = this.lang() === 'zh-CN' ? '、' : ', ';
          const titles = line.nodes.slice(0, 3).map((n: HomeNode): string => homeNodeTitle(n)).join(sep);
          return ps.runningMulti.replace('{n}', String(line.nodes.length)).replace('{titles}', titles);
        }
        const rs = this.item.runningSession;
        if (rs?.plan !== undefined && rs.plan.total > 0) {
          const step = `${rs.plan.done}/${rs.plan.total}`;
          const text = rs.plan.current?.text ?? '';
          return text.length > 0 ? `${step} · ${text}` : `${step} · ${rs.title}`;
        }
        return this.firstNodeTitle(line.nodes);
      }
      case 'stopped': {
        const title = line.stoppedSummary?.title ?? this.firstNodeTitle(line.nodes);
        if (line.stoppedKind === 'limit') {
          const label = line.stoppedSummary?.lastTurn?.limit?.label ?? line.stoppedSummary?.agentName ?? '';
          return ps.limitRow.replace('{label}', label);
        }
        return ps.failedRow.replace('{title}', title);
      }
      case 'unread': {
        const count = this.item.unreadSessions.length + this.item.unreadTasks.length;
        const title = this.firstNodeTitle(line.nodes);
        return count > 1
          ? ps.unreadMulti.replace('{n}', String(count)).replace('{title}', title)
          : title;
      }
      case 'latest':
        return this.firstNodeTitle(line.nodes);
      default:
        return ps.noSessionsYet;
    }
  }

  private secondLineColor(): string {
    const mode = this.secondLineMode();
    if (mode === 'waiting') return this.palette.att;
    if (mode === 'stopped') return this.palette.dangerStrong;
    if (mode === 'unread') return this.palette.ink;
    return this.palette.ink3;
  }

  private runningIsTask(): boolean {
    return this.item.line.kind === 'running' && this.item.line.nodes.length > 0 && this.item.line.nodes[0].kind === 'task';
  }

  private runningAgentId(): string {
    if (this.item.runningSession !== undefined) return this.item.runningSession.agentId;
    if (this.item.line.nodes.length > 0 && this.item.line.nodes[0].session !== undefined) {
      return this.item.line.nodes[0].session!.agentId;
    }
    return '';
  }

  private taskStatesKey(): string {
    const node = this.item.line.nodes.find((n: HomeNode): boolean => n.kind === 'task');
    const steps: TaskStepSummary[] = node?.task?.steps ?? [];
    if (steps.length === 0) return 'running';
    return steps.map((st: TaskStepSummary): string => st.state).join(',');
  }

  @Builder
  private ContextMenu() {
    Menu() {
      MenuItem({ content: projectStrings(this.lang()).newSession })
        .onClick((): void => this.onNewSession());
      if (this.item.hasUnread) {
        MenuItem({ content: projectStrings(this.lang()).markAllAsRead })
          .onClick((): void => this.onMarkAllRead());
      }
      if (this.item.project !== undefined) {
        MenuItemGroup() {
          MenuItem({ content: projectStrings(this.lang()).files })
            .onClick((): void => this.onOpenPanel('files'));
          MenuItem({ content: projectStrings(this.lang()).changes })
            .onClick((): void => this.onOpenPanel('changes'));
          MenuItem({ content: projectStrings(this.lang()).artifacts })
            .onClick((): void => this.onOpenPanel('artifacts'));
        }
        MenuItemGroup() {
          MenuItem({ content: projectStrings(this.lang()).customizeIconAction })
            .onClick((): void => this.onCustomizeIcon());
          MenuItem({ content: projectStrings(this.lang()).removeProjectEllipsis })
            .onClick((): void => this.onRemoveProject());
        }
      }
    }
  }

  build() {
    Row({ space: 12 }) {
      ProjectTile({
        icon: this.item.project?.icon,
        isNoProject: this.isNoProject(),
        repo: this.isRepo(),
        tileSize: 38,
        waits: this.waitingCount() > 0,
        running: this.runningCount() > 0,
        groundColor: this.palette.card,
        palette: this.palette,
        reduceMotion: this.store.reduceMotion,
      });

      Column({ space: 3 }) {
        // Line 1: Project name + relative clock
        Row({ space: 8 }) {
          Text(this.displayName())
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .fontWeight(this.waitingCount() > 0 || this.item.hasUnread ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.item.updatedAt > 0) {
            Text(formatProjectClock(this.item.updatedAt, this.strings))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(1);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Row({ space: 8 }) {
          Row({ space: 5 }) {
            if (this.secondLineMode() === 'connecting') {
              TurnDots({
                phase: 'chase',
                color: this.palette.ink3,
                dotGridSize: 10,
                reduceMotion: this.store.reduceMotion,
              });
            } else if (this.secondLineMode() === 'offline') {
              YuyuIcon({ icon: 'wifi-off', iconSize: 12, tint: this.palette.ink3 });
            } else if (this.secondLineMode() === 'running') {
              if (this.runningIsTask()) {
                TaskRing({
                  statesKey: this.taskStatesKey(),
                  ended: false,
                  ringSize: 13,
                  strokeWidth: 2,
                  okColor: this.palette.ok,
                  foxColor: this.palette.attDot,
                  amberColor: this.palette.warning,
                  dangerColor: this.palette.danger,
                  trackColor: this.palette.line,
                  offColor: this.palette.subtle,
                  reduceMotion: this.store.reduceMotion,
                });
              } else if (this.runningAgentId().length > 0 && agentMarkMedia(this.runningAgentId(), this.isDark) !== null) {
                Image(agentMarkMedia(this.runningAgentId(), this.isDark) as Resource)
                  .width(13)
                  .height(13)
                  .objectFit(ImageFit.Contain);
              } else {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.online,
                  dotGridSize: 10,
                  reduceMotion: this.store.reduceMotion,
                });
              }
            } else if (this.secondLineMode() === 'stopped') {
              YuyuIcon({ icon: 'alert', iconSize: 12, tint: this.palette.dangerStrong });
            } else if (this.secondLineMode() === 'unread') {
              Column()
                .width(6)
                .height(6)
                .borderRadius(3)
                .backgroundColor(this.palette.control);
            }

            Text(this.secondLineText())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(this.secondLineMode() === 'waiting' || this.secondLineMode() === 'unread'
                ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.secondLineColor())
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .alignItems(VerticalAlign.Center)
          .layoutWeight(1)
          .flexShrink(1);

          if (this.showHostPill) {
            Row({ space: 3.5 }) {
              HostIcon({
                platform: this.hostPlatform(),
                iconSize: 11,
                tint: this.palette.faint,
              });
              Text(this.item.hostName)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .maxLines(1)
                .constraintSize({ maxWidth: 108 })
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(VerticalAlign.Center)
            .flexShrink(0);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 11, bottom: 11 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.waitingCount() > 0 ? this.palette.attRing : this.palette.line })
    .opacity(this.item.project?.missing === true ? 0.6 : 1)
    .onClick((): void => this.onOpen())
    .bindContextMenu(this.ContextMenu, ResponseType.LongPress);
  }
}

@Component
export struct HomeProjectEditRow {
  @Prop item: HomeProjectRowModel;
  @Prop hostOnline: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private isNoProject(): boolean {
    return this.item.project === undefined;
  }

  private canReorder(): boolean {
    return this.item.project !== undefined && this.hostOnline && this.item.project.movable === true;
  }

  private isRepo(): boolean {
    const p = this.item.project;
    if (p === undefined) return false;
    return p.isRepository === true || (p.repositories !== undefined && p.repositories.length > 0);
  }

  private hintText(): string {
    const ps = projectStrings(this.lang);
    if (this.isNoProject()) return ps.alwaysFirst;
    if (!this.hostOnline) return ps.offlineCantReorder;
    if (this.item.project?.movable !== true) return ps.updateToReorder;
    return '';
  }

  build() {
    Row({ space: 12 }) {
      ProjectTile({
        icon: this.item.project?.icon,
        isNoProject: this.isNoProject(),
        repo: this.isRepo(),
        tileSize: 34,
        groundColor: this.palette.card,
        palette: this.palette,
      });

      Column({ space: 2 }) {
        Text(this.item.project !== undefined ? this.item.project.name : projectStrings(this.lang).noProject)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.hintText().length > 0) {
          Text(this.hintText())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.canReorder()) {
        YuyuIcon({ icon: 'drag', iconSize: 16, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .opacity(this.canReorder() || this.isNoProject() ? 1 : 0.65)
    .alignItems(VerticalAlign.Center);
  }
}
