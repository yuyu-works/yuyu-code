
import { LengthMetricsUnit } from '@kit.ArkUI';
import { HOME_TREE_ROWS_SHOWN, homeNodeTitle, homeNodeUnseen } from '@yuyu/kit';
import type { HomeNode, HomeProjectRowModel, SessionSummary, TaskStepSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconMark } from './ProjectIconMark';
import { SwarmSidebarMemberRows } from './SwarmMarks';
import { BackgroundWait } from './BackgroundWait';
import { TaskRing } from './TaskRing';
import { TurnDots } from './TurnDots';

function formatTreeSessionRelative(epochMs: number, nowMs: number, strings: YuyuStrings): string {
  if (epochMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - epochMs) / 1000));
  if (diffSec < 60) return strings.homeNow;
  if (diffSec < 3600) return strings.homeMinutes.replace('%d', String(Math.floor(diffSec / 60)));
  if (diffSec < 86400) return strings.homeHoursAgo.replace('%d', String(Math.floor(diffSec / 3600)));
  if (diffSec < 7 * 86400) return strings.homeDays.replace('%d', String(Math.floor(diffSec / 86400)));
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function treeNodeStopKind(node: HomeNode): 'limit' | 'failed' | undefined {
  const s: SessionSummary | undefined = node.session;
  if (s !== undefined) {
    const reason = s.lastTurn?.reason ?? s.lastTurnReason;
    if (reason === 'limit') return 'limit';
    if (reason === 'failed' || s.phase === 'error' || s.status === 'failed') return 'failed';
  }
  if (node.failed) return 'failed';
  return undefined;
}

function taskStepsStateKey(steps: TaskStepSummary[]): string {
  if (steps.length === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    parts.push(steps[i].state);
  }
  return parts.join(',');
}

@Component
struct TreePlanMiniRing {
  @Prop @Watch('redraw') done: number = 0;
  @Prop @Watch('redraw') total: number = 1;
  @Prop @Watch('redraw') ringSize: number = 13;
  @Prop @Watch('redraw') trackColor: string = '#17000000';
  @Prop @Watch('redraw') progressColor: string = '#0060E2';

  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const sizePx = this.getUIContext().vp2px(this.ringSize);
    const strokePx = this.getUIContext().vp2px(2);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);

    const center = sizePx / 2;
    const radius = Math.max(1, center - strokePx / 2);
    ctx.lineWidth = strokePx;
    ctx.lineCap = 'round';

    ctx.strokeStyle = this.trackColor;
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2, false);
    ctx.stroke();

    const safeTotal = this.total > 0 ? this.total : 1;
    const ratio = Math.max(0, Math.min(1, this.done / safeTotal));
    if (ratio > 0) {
      const startAngle = -Math.PI / 2;
      const endAngle = startAngle + Math.PI * 2 * ratio;
      ctx.strokeStyle = this.progressColor;
      ctx.beginPath();
      ctx.arc(center, center, radius, startAngle, endAngle, false);
      ctx.stroke();
    }
  }

  build() {
    Canvas(this.ctx)
      .width(this.ringSize)
      .height(this.ringSize)
      .onReady((): void => {
        this.ready = true;
        this.redraw();
      })
      .accessibilityLevel('no');
  }
}

@Component
struct TreeHostCapsule {
  @Prop hostPlatform: string = 'linux';
  @Prop hostName: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 3 }) {
      HostIcon({
        platform: this.hostPlatform,
        iconSize: 10,
        tint: this.palette.ink3,
      });
      Text(this.hostName)
        .fontSize(scaledFont(11, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 94 });
    }
    .padding({ left: 6, right: 6, top: 2, bottom: 2 })
    .borderRadius(999)
    .backgroundColor(this.palette.subtle)
    .alignItems(VerticalAlign.Center)
    .flexShrink(0);
  }
}

@Component
export struct HomeTreeProjectRow {
  @ObjectLink store: AppStore;
  @Prop item: HomeProjectRowModel;
  @Prop expanded: boolean = false;
  @Prop showHostPill: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  onToggle: () => void = () => {};
  onOpenProject: () => void = () => {};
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

  private isEmpty(): boolean {
    return this.item.nodes.length === 0;
  }

  private isRepo(): boolean {
    const p = this.item.project;
    if (p === undefined) return false;
    return p.isRepository === true || (p.repositories !== undefined && p.repositories.length > 0);
  }

  private displayName(): string {
    return this.item.project !== undefined
      ? this.item.project.name
      : projectStrings(this.lang()).noProject;
  }

  private hostPlatform(): string {
    return this.store.hostById(this.item.hostId)?.platform ?? 'linux';
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.item.hostId);
  }

  private collapsedWaitingCount(): number {
    let total = 0;
    for (let i = 0; i < this.item.nodes.length; i++) {
      const n = this.item.nodes[i];
      if (n.needsYou) {
        total += n.requests > 1 ? n.requests : 1;
      }
    }
    return total;
  }

  private collapsedRunningCount(): number {
    let total = 0;
    for (let i = 0; i < this.item.nodes.length; i++) {
      const n = this.item.nodes[i];
      if (!n.needsYou && (n.running || n.group === 'running')) {
        total++;
      }
    }
    return total;
  }

  private rowOpacity(): number {
    if (!this.hostOnline()) return 0.5;
    if (this.item.project?.missing === true) return 0.6;
    return 1;
  }

  @Builder
  private ProjectContextMenu() {
    Menu() {
      MenuItem({ content: this.strings.homeTreeOpenProject })
        .contentFontColor(this.palette.ink)
        .onClick((): void => this.onOpenProject());

      MenuItem({ content: projectStrings(this.lang()).newSession })
        .contentFontColor(this.palette.ink)
        .onClick((): void => this.onNewSession());

      if (this.item.hasUnread) {
        MenuItem({ content: projectStrings(this.lang()).markAllAsRead })
          .contentFontColor(this.palette.ink)
          .onClick((): void => this.onMarkAllRead());
      }

      if (this.item.project !== undefined) {
        MenuItemGroup() {
          MenuItem({ content: projectStrings(this.lang()).files })
            .contentFontColor(this.palette.ink)
            .onClick((): void => this.onOpenPanel('files'));
          MenuItem({ content: projectStrings(this.lang()).changes })
            .contentFontColor(this.palette.ink)
            .onClick((): void => this.onOpenPanel('changes'));
          MenuItem({ content: projectStrings(this.lang()).artifacts })
            .contentFontColor(this.palette.ink)
            .onClick((): void => this.onOpenPanel('artifacts'));
        }
        MenuItemGroup() {
          MenuItem({ content: projectStrings(this.lang()).customizeIconAction })
            .contentFontColor(this.palette.ink)
            .onClick((): void => this.onCustomizeIcon());
          MenuItem({ content: projectStrings(this.lang()).removeProjectEllipsis })
            .contentFontColor(this.palette.dangerStrong)
            .onClick((): void => this.onRemoveProject());
        }
      }
    }
  }

  build() {
    Row({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        ProjectIconMark({
          icon: this.isNoProject() ? undefined : this.item.project?.icon,
          markSize: 20,
          fallbackKind: this.isNoProject() ? 'dashed' : 'folder',
          repo: this.isRepo(),
          defaultIconTint: this.isNoProject() ? this.palette.ink3 : this.palette.ink2,
          palette: this.palette,
        });
      }
      .width(20)
      .height(20)
      .flexShrink(0);

      Text(this.displayName())
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontWeight(!this.expanded && this.item.hasUnread ? 600 : FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);

      if (!this.isEmpty()) {
        YuyuIcon({
          icon: this.expanded ? 'chevron-down' : 'chevron-right',
          iconSize: 13,
          tint: this.palette.faint,
        })
          .margin({ left: -4 })
          .flexShrink(0);
      }

      Blank()
        .layoutWeight(1)
        .constraintSize({ minWidth: 8 });

      Row({ space: 6 }) {
        if (this.isEmpty()) {
          Text(this.strings.homeTreeEmpty)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .maxLines(1);
        } else if (!this.expanded) {
          if (this.collapsedWaitingCount() > 0 && this.collapsedRunningCount() > 0) {
            Row({ space: 5 }) {
              Text(this.strings.homeWaitingCount.replace('{n}', String(this.collapsedWaitingCount())))
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                .backgroundColor(this.palette.attTint)
                .borderRadius(999)
                .maxLines(1);
              Text('·')
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .maxLines(1);
              TurnDots({
                phase: 'chase',
                color: this.hostOnline() ? this.palette.fox : this.palette.faint,
                dotGridSize: 11,
                reduceMotion: !this.hostOnline() || this.store.reduceMotion,
              });
              Text(String(this.collapsedRunningCount()))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .maxLines(1);
            }
            .alignItems(VerticalAlign.Center);
          } else if (this.collapsedWaitingCount() > 0) {
            Text(this.strings.homeWaitingCount.replace('{n}', String(this.collapsedWaitingCount())))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.att)
              .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
              .backgroundColor(this.palette.attTint)
              .borderRadius(999)
              .maxLines(1);
          } else if (this.collapsedRunningCount() > 0) {
            Row({ space: 4 }) {
              TurnDots({
                phase: 'chase',
                color: this.hostOnline() ? this.palette.fox : this.palette.faint,
                dotGridSize: 11,
                reduceMotion: !this.hostOnline() || this.store.reduceMotion,
              });
              Text(String(this.collapsedRunningCount()))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .alignItems(VerticalAlign.Center);
          } else if (this.item.hasUnread) {
            Text(String(this.item.nodes.length))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
              .backgroundColor(this.palette.controlTint)
              .borderRadius(999)
              .maxLines(1);
          } else {
            Text(String(this.item.nodes.length))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(1);
          }
        }

        if (this.showHostPill) {
          TreeHostCapsule({
            hostPlatform: this.hostPlatform(),
            hostName: this.item.hostName,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
      }
      .alignItems(VerticalAlign.Center)
      .flexShrink(0);
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 20, right: 20, top: 6, bottom: 6 })
    .alignItems(VerticalAlign.Center)
    .opacity(this.rowOpacity())
    .backgroundColor(Color.Transparent)
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
    })
    .accessibilityText(
      this.isEmpty()
        ? `${this.displayName()}, ${this.strings.homeTreeEmpty}`
        : `${this.displayName()}, ${
          this.expanded ? this.strings.homeDoubleTapCollapse : this.strings.homeDoubleTapExpand
        }`,
    )
    .onClick((): void => {
      if (this.isEmpty()) {
        this.onOpenProject();
      } else {
        this.onToggle();
      }
    })
    .bindContextMenu(this.ProjectContextMenu, ResponseType.LongPress);
  }
}

@Component
export struct HomeTreeSessionRow {
  @ObjectLink store: AppStore;
  @Prop node: HomeNode;
  @Prop hostOnline: boolean = true;
  @Prop nowMs: number = 0;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onTogglePin: () => void = () => {};
  onToggleUnread: () => void = () => {};
  onArchive: () => void = () => {};
  onDelete: () => void = () => {};

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private title(): string {
    return homeNodeTitle(this.node);
  }

  private isUnread(): boolean {
    return homeNodeUnseen(this.node);
  }

  private isRunning(): boolean {
    return !this.node.needsYou && (this.node.running || this.node.group === 'running');
  }

  private relativeTime(): string {
    const now = this.nowMs > 0 ? this.nowMs : Date.now();
    return formatTreeSessionRelative(this.node.updatedAt, now, this.strings);
  }

  private sessionAgentInitial(): string {
    const s = this.node.session;
    const raw = s !== undefined ? (s.agentName.length > 0 ? s.agentName : s.agentId) : '?';
    return raw.length > 0 ? raw.substring(0, 1).toUpperCase() : '?';
  }

  private isTaskNode(): boolean {
    return this.node.kind === 'task' && this.node.task !== undefined;
  }

  private taskStepsKey(): string {
    const t = this.node.task;
    return t !== undefined ? taskStepsStateKey(t.steps) : '';
  }

  private taskEnded(): boolean {
    const t = this.node.task;
    return t !== undefined && (t.status === 'dropped' || t.status === 'cancelled');
  }

  private sessionAgentMedia(): Resource | null {
    const s = this.node.session;
    if (s === undefined) return null;
    return agentMarkMedia(s.agentId, this.isDark);
  }

  private hasPlanProgress(): boolean {
    const plan = this.node.session?.plan;
    return plan !== undefined && plan.total > 0;
  }

  private planDone(): number {
    return this.node.session?.plan?.done ?? 0;
  }

  private planTotal(): number {
    return this.node.session?.plan?.total ?? 1;
  }

  private isSelectedSession(): boolean {
    const s = this.node.session;
    return s !== undefined && this.store.activeSessionId === s.id;
  }

  private swarmMembers(): SwarmSidebarMember[] {
    const s = this.node.session;
    if (s === undefined || this.store.swarmRevision < 0) return [];
    return this.store.swarmSidebarMembersFor(s.id);
  }

  @Builder
  private SessionContextMenu() {
    Menu() {
      MenuItem({
        content: this.node.pinnedAt !== undefined
          ? this.strings.homeSessionUnpin
          : this.strings.homeSessionPin,
      })
        .contentFontColor(this.palette.ink)
        .onClick((): void => this.onTogglePin());

      MenuItem({
        content: this.isUnread()
          ? projectStrings(this.lang()).markAsRead
          : this.strings.homeSessionMarkUnread,
      })
        .contentFontColor(this.palette.ink)
        .onClick((): void => this.onToggleUnread());

      MenuItem({ content: this.strings.homeSessionArchive })
        .contentFontColor(this.palette.ink)
        .onClick((): void => this.onArchive());

      MenuItem({ content: projectStrings(this.lang()).deleteAction })
        .contentFontColor(this.palette.dangerStrong)
        .onClick((): void => this.onDelete());
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.isTaskNode()) {
          TaskRing({
            statesKey: this.taskStepsKey(),
            ended: this.taskEnded(),
            ringSize: 18,
            strokeWidth: 2.2,
            okColor: this.palette.ok,
            foxColor: this.palette.fox,
            amberColor: this.palette.limitWarn,
            dangerColor: this.palette.dangerStrong,
            trackColor: this.palette.ringTrack,
            offColor: this.palette.lineSubtle,
            reduceMotion: !this.hostOnline || this.store.reduceMotion,
          });
        } else if (this.sessionAgentMedia() !== null) {
          Image(this.sessionAgentMedia() as Resource)
            .width(18)
            .height(18)
            .objectFit(ImageFit.Contain);
        } else {
          Stack({ alignContent: Alignment.Center }) {
            Text(this.sessionAgentInitial())
              .fontSize(10.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
          .width(18)
          .height(18)
          .borderRadius(9)
          .backgroundColor(this.palette.subtle);
        }
      }
      .width(20)
      .height(20)
      .flexShrink(0);

      Row({ space: 5 }) {
        Text(this.title())
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(this.isUnread() ? 600 : FontWeight.Normal)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);

        if (this.node.pinnedAt !== undefined) {
          YuyuIcon({ icon: 'pin', iconSize: 11, tint: this.palette.faint })
            .flexShrink(0);
        }
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center);

      Row({ space: 6 }) {
        if (this.node.children.length > 0) {
          Row({ space: 2.5 }) {
            YuyuIcon({ icon: 'subsession', iconSize: 11, tint: this.palette.faint });
            Text(String(this.node.children.length))
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .maxLines(1);
          }
          .height(18)
          .padding({ left: 5, right: 5 })
          .borderRadius(6)
          .backgroundColor(this.palette.subtle)
          .alignItems(VerticalAlign.Center);
        }

        if (this.node.needsYou) {
          Text(this.strings.homeTreeWaiting)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.att)
            .maxLines(1);
        } else if (this.isRunning()) {
          if (this.hasPlanProgress()) {
            Row({ space: 3.5 }) {
              TreePlanMiniRing({
                done: this.planDone(),
                total: this.planTotal(),
                ringSize: 13,
                trackColor: this.palette.ringTrack,
                progressColor: this.palette.control,
              });
              Text(`${this.planDone()}/${this.planTotal()}`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .alignItems(VerticalAlign.Center);
          }
          TurnDots({
            phase: 'chase',
            color: this.hostOnline ? this.palette.fox : this.palette.faint,
            dotGridSize: 13,
            reduceMotion: !this.hostOnline || this.store.reduceMotion,
          });
        } else if (treeNodeStopKind(this.node) !== undefined) {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'alert', iconSize: 12, tint: this.palette.dangerStrong });
            Text(treeNodeStopKind(this.node) === 'limit'
              ? this.strings.homeTreeLimit
              : this.strings.homeTreeFailed)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .maxLines(1);
          }
          .alignItems(VerticalAlign.Center);
        } else if (this.node.session?.phase === 'background') {
          BackgroundWait({
            palette: this.palette,
            language: this.lang(),
            textSize: scaledFont(12.5, this.store.textSizeIndex),
            brief: true,
          });
          if (this.isUnread()) {
            Column()
              .width(6.5)
              .height(6.5)
              .borderRadius(3.25)
              .backgroundColor(this.palette.control);
          }
        } else if (this.isUnread()) {
          Row({ space: 5 }) {
            Column()
              .width(6.5)
              .height(6.5)
              .borderRadius(3.25)
              .backgroundColor(this.palette.control);
            if (this.relativeTime().length > 0) {
              Text(this.relativeTime())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .alignItems(VerticalAlign.Center);
        } else if (this.relativeTime().length > 0) {
          Text(this.relativeTime())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .maxLines(1);
        }
      }
      .alignItems(VerticalAlign.Center)
      .flexShrink(0);
    }
    .width('100%')
    .id(`home-tree-node-${this.node.id}`)
    .constraintSize({ minHeight: 40 })
    .padding({ left: 50, right: 20, top: 6, bottom: 6 })
    .alignItems(VerticalAlign.Center)
    .opacity(this.hostOnline ? 1 : 0.5)
    .backgroundColor(this.isSelectedSession() ? this.palette.selected : Color.Transparent)
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
    })
      .onClick((): void => {
        const task = this.node.task;
        const session = this.node.session;
        if (this.node.kind === 'task' && task !== undefined) {
          this.onOpenTask(this.node.hostId, task.id);
        } else if (session !== undefined) {
          this.onOpenSession(session.id);
        }
      })
      .bindContextMenu(this.SessionContextMenu, ResponseType.LongPress);

      if (this.node.session !== undefined && this.swarmMembers().length > 0) {
        SwarmSidebarMemberRows({
          members: this.swarmMembers(),
          indentLeft: 76,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          reduceMotion: !this.hostOnline || this.store.reduceMotion,
          activeSessionId: this.store.activeSessionId ?? '',
          onTapMember: (member: SwarmSidebarMember): void => {
            if (member.sessionId !== null && member.sessionId.indexOf('/') > 0) {
              this.onOpenSession(member.sessionId);
            } else if (this.node.session !== undefined) {
              this.store.setSwarmFocus(this.node.session.id, member.name);
              this.onOpenSession(this.node.session.id);
            }
          },
        });
      }
    }
    .width('100%');
  }
}

@Component
export struct HomeTreeProjectFooterRow {
  @Prop totalCount: number = 0;
  @Prop hostOnline: boolean = true;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onNewSession: () => void = () => {};
  onOpenProject: () => void = () => {};

  private trailingLabel(): string {
    if (this.totalCount > HOME_TREE_ROWS_SHOWN) {
      return this.strings.homeTreeAllCount.replace('{n}', String(this.totalCount));
    }
    return this.strings.homeTreeOpenProject;
  }

  build() {
    Row({ space: 10 }) {
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.faint });
        }
        .width(20)
        .height(20)
        .flexShrink(0);

        Text(projectStrings(this.strings.language).newSession)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .height(34)
      .alignItems(VerticalAlign.Center)
      .opacity(this.hostOnline ? 1 : 0.45)
      .enabled(this.hostOnline)
      .padding({ right: 8 })
      .borderRadius(8)
      .stateStyles({
        pressed: {
          .backgroundColor(this.palette.hover)
        },
      })
      .onClick((): void => this.onNewSession());

      Blank().layoutWeight(1);

      Row({ space: 3 }) {
        Text(this.trailingLabel())
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .maxLines(1);
        YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
      }
      .height(34)
      .alignItems(VerticalAlign.Center)
      .padding({ left: 8 })
      .borderRadius(8)
      .stateStyles({
        pressed: {
          .backgroundColor(this.palette.hover)
        },
      })
      .onClick((): void => this.onOpenProject());
    }
    .width('100%')
    .constraintSize({ minHeight: 34 })
    .padding({ left: 50, right: 20, top: 0, bottom: 4 })
    .alignItems(VerticalAlign.Center);
  }
}
