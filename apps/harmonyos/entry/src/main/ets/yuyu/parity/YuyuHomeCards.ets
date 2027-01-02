import { workflowStepAt } from '@yuyu/kit';
import type { BotAvatar, BotChannelView, ProjectIcon, TaskSummary } from '@yuyu/kit';
import { AgentBubble, agentMarkMedia } from '../../components/AgentMark';
import { BotAvatarView } from '../../components/BotAvatarView';
import { BotPluginIconTile } from '../../components/BotBadges';
import { ProjectIconMark } from '../../components/ProjectIconMark';
import { TurnDots } from '../../components/TurnDots';
import { WorkflowLineText, WorkflowTile, WorkflowUnfold } from '../../components/WorkflowCardParts';
import { WorkflowMovedNotice, WorkflowRecordPill } from '../../components/WorkflowRecord';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont, systemScaleStepIndex } from '../../theme/Typography';
import { fill, returnCopy } from '../YuyuWorkflowReturnText';
import { workflowLineText, workflowRingStates, workflowRowLine } from '../YuyuWorkflowWords';
import type { WorkflowLine } from '../YuyuWorkflowWords';
import type { HomeRun } from './YuyuHomeModel';

export const HOME_CARD_RADIUS: number = 18;

export type HomeCardState = 'read' | 'new' | 'run' | 'wait' | 'error';

export interface HomeFace {
  hostId: string;
  botId: string;
  name: string;
  avatar: BotAvatar;
  updatedAt?: number;
  imageUrl?: string;
}

export interface HomeCardCounts {
  running?: string;
  waiting?: string;
  rest?: string;
}

/** How much is left of the mark and the name in a row whose computer is out of reach. */
const AWAY_LEFT = 0.66;

export interface HomeCardData {
  title: string;
  subtitle: string;
  counts?: HomeCardCounts;
  detail?: string;
  run?: HomeRun;
  agentId?: string;
  agentName?: string;
  channel?: BotChannelView;
  badge?: HomeFace;
  face?: HomeFace;
  marks?: string[];
  /** A workflow's ring in place of an agent's mark. */
  states?: string;
  ended?: boolean;
  /** Takes the place of the subtitle and the detail. */
  line?: WorkflowLine;
  /** The switch that unfolds a workflow's steps, in words; the line says how far it is without one. */
  unfold?: string;
  state?: HomeCardState;
  waiting?: number;
  unread?: boolean;
  /** Its computer is out of reach. */
  away?: boolean;
  tag?: string;
  expanded?: boolean;
  stacked?: boolean;
  toggleLabel?: string;
  shortened?: boolean;
  accessibilityLabel?: string;
}

export interface HomeHeadingData {
  /** How many workflows were stopped or gave their result back. */
  record?: number;
  /** Said once where stopped workflows went. */
  moved?: string[];
  kind: 'host' | 'bot' | 'project' | 'pinned' | 'section';
  title: string;
  detail?: string;
  running?: number;
  waiting?: number;
  total?: string;
  runningText?: string;
  waitingText?: string;
  face?: HomeFace;
  agentId?: string;
  icon?: ProjectIcon;
  noProject?: boolean;
  offline?: boolean;
  reconnecting?: boolean;
  collapsed?: boolean;
  joinAbove?: boolean;
  joinBelow?: boolean;
  addLabel?: string;
  accessibilityLabel?: string;
}

/** Turns a card into a workflow's: its ring, how it stands, and how far it is, which unfolds its steps. */
export function workflowCard(data: HomeCardData, task: TaskSummary, away: string | undefined, ended: string,
  unfolds: boolean, language: string): void {
  const line = workflowRowLine(task, away, ended, language);
  data.states = workflowRingStates(task, away !== undefined);
  data.ended = task.status === 'cancelled' || task.status === 'dropped';
  data.line = line;
  data.unfold = unfolds && line.place ? fill(returnCopy(language).stepOf, 'at', String(workflowStepAt(task)),
    'total', String(task.steps.length)) : undefined;
  if (task.status !== 'running' || away !== undefined) {
    data.waiting = 0;
    data.state = data.unread ? 'new' : 'read';
  }
}

export function homeCardLine(data: HomeCardData): string {
  return data.line ? workflowLineText(data.line) :
    [data.subtitle, data.detail ?? '', data.run?.text ?? '', data.run?.progress ?? '']
      .filter((part: string): boolean => !!part).join(' · ');
}

// The largest type step (1.32x) keeps the total inline and can wrap.
function countLines(textSizeIndex: number): number {
  return textSizeIndex >= 6 ? 2 : 1;
}

interface SplitCountArgs {
  running?: string;
  waiting?: string;
  total?: string;
  palette: ThemePalette;
  textSizeIndex: number;
  batch: boolean;
  chevron: string;
}

// Priority layout can hide a whole group before shrinking it. Reserve the
// chevron and its margin inside the row before measuring the activity text.
@Builder
function SplitCounts($$: SplitCountArgs) {
  Text() {
    if ($$.running) {
      Span($$.running).fontColor($$.palette.ink).fontWeight($$.batch ? FontWeight.Medium : FontWeight.Regular);
    }
    if ($$.waiting) {
      if ($$.running) {
        Span(' · ').fontColor($$.palette.ink3);
      }
      Span($$.waiting).fontColor($$.palette.att);
    }
  }.fontSize(scaledFont($$.batch ? 13.5 : 14, $$.textSizeIndex))
    .lineHeight(scaledFont(18, $$.textSizeIndex) + 'fp')
    .constraintSize({ maxWidth: $$.batch ? 'calc(100% - 17vp)' : 'calc(100% - 18vp)' })
    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1).displayPriority(2);
  Text(' · ' + $$.total).fontSize(scaledFont($$.batch ? 13.5 : 14, $$.textSizeIndex))
    .lineHeight(scaledFont(18, $$.textSizeIndex) + 'fp').fontColor($$.palette.ink3)
    .maxLines(1).displayPriority(1);
  YuyuIcon({ icon: $$.chevron, iconSize: 13, tint: $$.palette.ink3 })
    .margin({ left: $$.batch ? 4 : 5 }).flexShrink(0).displayPriority(2);
}

@Component
struct HomeAvatar {
  @Prop face: HomeFace;
  @Prop markSize: number = 42;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;

  build() {
    BotAvatarView({
      avatar: this.face.avatar, avatarSize: this.markSize, fallbackName: this.face.name,
      botHostId: this.face.hostId, botId: this.face.botId, botUpdatedAt: this.face.updatedAt ?? 0,
      customImageUrl: this.face.imageUrl ?? '', palette: this.palette, isDark: this.isDark,
      ground: this.palette.card, listItem: true, reduceMotion: this.reduceMotion,
    });
  }
}

@Component
export struct YuyuHomeSmallMark {
  @Prop agentId: string = '';
  @Prop markSize: number = 15;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  build() {
    if (agentMarkMedia(this.agentId, this.isDark) !== null) {
      Image(agentMarkMedia(this.agentId, this.isDark) as Resource)
        .width(this.markSize).height(this.markSize).objectFit(ImageFit.Contain);
    } else {
      Text(this.agentId.slice(0, 1).toUpperCase() || '?').fontSize(this.markSize * 0.8)
        .fontColor(this.palette.ink2).textAlign(TextAlign.Center).width(this.markSize).height(this.markSize);
    }
  }
}

@Component
export struct YuyuHomeMark {
  @Prop data: HomeCardData;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;

  @Builder
  private MarkPair(start: number) {
    Row({ space: 4 }) {
      ForEach((this.data.marks ?? []).slice(start, start + 2), (id: string) => {
        YuyuHomeSmallMark({ agentId: id, palette: this.palette, isDark: this.isDark });
      }, (id: string, index: number): string => index + ':' + id)
    }.width(34).height(15)
      .justifyContent(this.data.marks?.length === 1 ? FlexAlign.Center : FlexAlign.Start);
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      if (this.data.states !== undefined) {
        WorkflowTile({ side: 40, markSize: 23, states: this.data.states, ended: this.data.ended ?? false,
          palette: this.palette, isDark: this.isDark, reduceMotion: this.reduceMotion });
      } else if (this.data.face) {
        HomeAvatar({ face: this.data.face, markSize: 40, palette: this.palette,
          isDark: this.isDark, reduceMotion: this.reduceMotion });
      } else if (this.data.marks?.length) {
        Column({ space: 4 }) {
          this.MarkPair(0);
          if (this.data.marks.length > 2) {
            this.MarkPair(2);
          }
        }.width(40).height(40).justifyContent(FlexAlign.Center)
          .borderRadius(12).backgroundColor(this.palette.subtle);
      } else {
        Stack() {
          AgentBubble({ agentId: this.data.agentId ?? '', agentName: this.data.agentName ?? this.data.agentId ?? '',
            bubbleSize: 40, isDark: this.isDark, ink: this.palette.ink, bubbleColor: this.palette.subtle });
        }.width(40).height(40).borderRadius(12).backgroundColor(this.palette.subtle);
      }
      if (this.data.channel || this.data.badge) {
        Stack() {
          if (this.data.channel) {
            BotPluginIconTile({ channel: this.data.channel, tileSize: 18, radius: 9, palette: this.palette,
              lang: this.language, isDark: this.isDark });
          } else if (this.data.badge) {
            HomeAvatar({ face: this.data.badge, markSize: 18, palette: this.palette,
              isDark: this.isDark, reduceMotion: this.reduceMotion });
          }
        }.padding(1.5).backgroundColor(this.palette.card).borderRadius(this.data.channel ? 11 : 7)
          .offset({ x: 6, y: 6 });
      }
    }.width(40).height(40);
  }
}

@Component
export struct YuyuHomeStatus {
  @Prop state: HomeCardState = 'read';
  @Prop waiting: number = 0;
  @Prop palette: ThemePalette;
  @Prop reduceMotion: boolean = false;

  build() {
    Stack() {
      if (this.state === 'wait' || this.waiting > 0) {
        Text(String(Math.max(1, this.waiting))).fontSize(12.5).fontWeight(600)
          .fontColor(Color.White).textAlign(TextAlign.Center).padding({ left: 4, right: 4 })
          .constraintSize({ minWidth: 20, minHeight: 20 }).borderRadius(10).backgroundColor(this.palette.attDot);
      } else if (this.state === 'run') {
        TurnDots({ color: this.palette.fox, dotGridSize: 16, reduceMotion: this.reduceMotion });
      } else if (this.state === 'new') {
        Circle().width(9).height(9).fill(this.palette.control);
      }
    }.constraintSize({ minWidth: 20, minHeight: 20 });
  }
}

@Component
export struct YuyuHomeShorten {
  @Prop label: string = '';
  @Prop shortened: boolean = false;
  @Prop standalone: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  build() {
    Row({ space: 9 }) {
      if (this.standalone) {
        Text(this.label).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3);
      }
      Stack() {
        YuyuIcon({ icon: this.shortened ? 'chevron-down' : 'chevron-up', iconSize: 14, tint: this.palette.ink2 });
      }.width(30).height(30).borderRadius(15).backgroundColor(this.standalone ? this.palette.card : this.palette.subtle);
    }.justifyContent(this.standalone ? FlexAlign.End : FlexAlign.Center)
      .constraintSize({ minHeight: 44 }).width(this.standalone ? '100%' : 44)
      .padding({ right: this.standalone ? 11 : 0 }).accessibilityText(this.label)
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onTap());
  }
}

// The caller supplies the 12 vp screen inset and the gap between rows.
// A stack includes both exposed edges in its measured height.
@Component
export struct YuyuHomeCard {
  @Prop data: HomeCardData;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop dragEnabled: boolean = false;
  @BuilderParam childrenContent?: () => void;
  onTap: () => void = () => {};
  onTag: () => void = () => {};
  onToggle: () => void = () => {};
  onLongPress: () => void = () => {};
  onReorderTouchDown: () => void = () => {};
  onReorderHold: (event: GestureEvent) => void = () => {};
  onReorderHoldEnd: () => void = () => {};
  onReorderStart: (event: GestureEvent) => void = () => {};
  onReorderMove: (event: GestureEvent) => void = () => {};
  onReorderEnd: (event: GestureEvent) => void = () => {};
  onReorderCancel: () => void = () => {};

  private spokenLabel(): string {
    if (this.data.accessibilityLabel) return this.data.accessibilityLabel;
    const counts = this.data.counts;
    if (counts) {
      return [this.data.title, counts.running ?? '', counts.waiting ?? '', counts.rest ?? '']
        .filter((part: string): boolean => !!part).join(' · ');
    }
    return this.data.title + ' ' + homeCardLine(this.data);
  }

  private subtitleColor(): string {
    if (this.data.state === 'wait') return this.palette.att;
    if (this.data.state === 'error') return this.palette.danger;
    return this.data.state === 'run' || this.data.stacked ? this.palette.ink : this.palette.ink3;
  }

  private separateWaitingAction(): boolean {
    return (this.language === 'en' || this.textSizeIndex > 2) && this.data.state === 'wait' && !!this.data.tag &&
      !!this.data.subtitle && !this.data.counts && !this.data.line;
  }

  private isBatch(): boolean {
    return !!(this.data.stacked && this.data.face && this.data.counts);
  }

  private separateTotal(): boolean {
    const counts = this.data.counts;
    return this.isBatch() && countLines(this.textSizeIndex) === 1 &&
      !!(counts?.rest && (counts.running || counts.waiting));
  }

  private detailLines(): number {
    if (this.isBatch()) return countLines(this.textSizeIndex);
    if (!this.data.run) return this.textSizeIndex > 2 ? 3 : 1;
    // Following system text size leaves the app at the neutral step.
    const size = this.textSizeIndex === 2 ? systemScaleStepIndex() : this.textSizeIndex;
    return size <= 2 ? 1 : size < 6 ? 2 : 3;
  }

  @Builder
  private Tag() {
    Row() {
      Text(this.data.tag ?? '').fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink2)
        .flexShrink(1);
      YuyuIcon({ icon: this.data.expanded ? 'chevron-down' : 'chevron-right',
        iconSize: 12, tint: this.palette.ink3 });
    }.padding({ left: 8, right: 5 })
      .constraintSize({ minHeight: 20, maxWidth: this.data.state === 'run' || this.separateWaitingAction() ? '100%' : '65%' })
      .borderRadius(10).backgroundColor(this.palette.subtle)
      .responseRegion({ x: -4, y: -12, width: '110%', height: 44 })
      .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.data.tag ?? '')
      .onClick((): void => this.onTag());
  }

  @Builder
  private Copy() {
    Column({ space: 2 }) {
      Text(this.data.title).fontSize(scaledFont(16, this.textSizeIndex))
        .lineHeight(scaledFont(21, this.textSizeIndex) + 'fp').fontColor(this.palette.ink)
        .fontWeight(this.data.stacked ? FontWeight.Bold :
          this.data.unread || this.data.state === 'new' ? 600 : FontWeight.Normal)
        .maxLines(this.textSizeIndex > 2 ? 3 : 1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .opacity(this.data.away ? AWAY_LEFT : 1);
      if (this.separateWaitingAction()) {
        Text(this.data.subtitle).fontSize(scaledFont(13.5, this.textSizeIndex))
          .lineHeight(scaledFont(18, this.textSizeIndex) + 'fp').fontColor(this.palette.att).width('100%');
      }
      Row({ space: this.isBatch() || this.data.unfold ? 0 : 4 }) {
        if (this.data.line) {
          WorkflowLineText({ line: this.data.line!, lines: this.textSizeIndex > 2 ? 3 : 1, placed: !this.data.unfold,
            palette: this.palette, textSizeIndex: this.textSizeIndex })
            .flexShrink(1);
        } else if (this.separateTotal()) {
          SplitCounts({ running: this.data.counts?.running, waiting: this.data.counts?.waiting,
            total: this.data.counts?.rest, palette: this.palette, textSizeIndex: this.textSizeIndex,
            batch: true, chevron: this.data.expanded ? 'chevron-down' : 'chevron-right' });
        } else if (!this.separateWaitingAction() || !!this.data.detail) {
          Text() {
            if (this.data.counts) {
              if (this.data.counts.running) {
                Span(this.data.counts.running).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
              }
              if (this.data.counts.waiting) {
                if (this.data.counts.running) {
                  Span(' · ').fontColor(this.palette.ink3);
                }
                Span(this.data.counts.waiting).fontColor(this.palette.att);
              }
              if (this.data.counts.rest) {
                Span((this.data.counts.running || this.data.counts.waiting ? ' · ' : '') + this.data.counts.rest)
                  .fontColor(this.palette.ink3);
              }
            } else if (this.separateWaitingAction()) {
              Span(this.data.detail ?? '').fontColor(this.palette.ink3);
            } else {
              Span(this.data.subtitle).fontColor(this.subtitleColor());
              if (this.data.detail) {
                Span((this.data.subtitle ? ' · ' : '') + this.data.detail).fontColor(this.palette.ink3);
              }
              if (this.data.run?.preview) {
                Span(' · ' + this.data.run.preview).fontColor(this.palette.ink3);
              }
            }
          }.fontSize(scaledFont(13.5, this.textSizeIndex)).lineHeight(scaledFont(18, this.textSizeIndex) + 'fp')
            .maxLines(this.detailLines())
            .constraintSize({ minHeight: this.data.run ? scaledFont(18, this.textSizeIndex) * this.detailLines() + 'fp' : 0 })
            .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
          if (this.data.run?.progress) {
            Text('· ' + this.data.run.progress).fontSize(scaledFont(13.5, this.textSizeIndex))
              .lineHeight(scaledFont(18, this.textSizeIndex) + 'fp').fontColor(this.palette.ink3)
              .maxLines(1).flexShrink(0);
          }
          if (this.data.stacked) {
            YuyuIcon({ icon: this.isBatch() && this.data.expanded ? 'chevron-down' : 'chevron-right',
              iconSize: 13, tint: this.palette.ink3 })
              .margin({ left: this.isBatch() ? 4 : 0 });
          }
        }
        if (this.data.unfold) {
          WorkflowUnfold({ place: this.data.line?.place ?? '', label: this.data.unfold ?? '',
            open: this.data.expanded ?? false, palette: this.palette, textSizeIndex: this.textSizeIndex,
            onTap: (): void => this.onTag() });
        } else if (this.data.tag && this.data.state !== 'run') {
          this.Tag();
        }
      }.width('100%');
      if (this.data.tag && !this.data.unfold && this.data.state === 'run') {
        this.Tag();
      }
    }.alignItems(HorizontalAlign.Start).layoutWeight(1).margin({ left: 12, right: 6 });
  }

  @Builder
  private Edge(inset: number, bottom: number, opacity: number) {
    Row().height(26).width('calc(100% - ' + (2 * inset) + 'vp)').borderRadius(16).backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line }).opacity(opacity)
      .margin({ bottom: bottom });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.data.stacked && !this.data.expanded) {
        this.Edge(20, 0, 0.55);
        this.Edge(10, 6, 0.85);
      }
      Column() {
        if (this.dragEnabled) {
          Row() {
            YuyuHomeMark({ data: this.data, palette: this.palette, language: this.language,
              isDark: this.isDark, reduceMotion: this.reduceMotion })
              .opacity(this.data.away ? AWAY_LEFT : 1);
            this.Copy();
            if (this.data.toggleLabel) {
              YuyuHomeShorten({ label: this.data.toggleLabel, shortened: this.data.shortened ?? false,
                palette: this.palette, standalone: false, onTap: (): void => this.onToggle() });
            } else {
              YuyuHomeStatus({ state: this.data.state ?? (this.data.unread ? 'new' : 'read'),
                waiting: this.data.waiting ?? 0, palette: this.palette, reduceMotion: this.reduceMotion });
            }
          }.width('100%').constraintSize({ minHeight: 66 })
            .padding({ left: 13, right: this.data.toggleLabel ? 4 : 16, top: 8, bottom: 8 })
            .accessibilityText(this.spokenLabel()).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onTouch((event: TouchEvent): void => {
              if (event.type === TouchType.Down) this.onReorderTouchDown();
            })
            .onClick((): void => this.onTap())
            .priorityGesture(
              GestureGroup(GestureMode.Sequence,
                LongPressGesture({ repeat: false, duration: 400 })
                  .onAction((event: GestureEvent): void => this.onReorderHold(event))
                  .onActionEnd((): void => this.onReorderHoldEnd()),
                PanGesture({ fingers: 1, distance: 5 })
                  .onActionStart((event: GestureEvent): void => this.onReorderStart(event))
                  .onActionUpdate((event: GestureEvent): void => this.onReorderMove(event))
                  .onActionEnd((event: GestureEvent): void => this.onReorderEnd(event))
                  .onActionCancel((): void => this.onReorderCancel()),
              ).onCancel((): void => this.onReorderCancel()),
            )
            .gesture(LongPressGesture({ repeat: false, duration: 600 }).onAction((): void => this.onLongPress()));
        } else {
          Row() {
            YuyuHomeMark({ data: this.data, palette: this.palette, language: this.language,
              isDark: this.isDark, reduceMotion: this.reduceMotion })
              .opacity(this.data.away ? AWAY_LEFT : 1);
            this.Copy();
            if (this.data.toggleLabel) {
              YuyuHomeShorten({ label: this.data.toggleLabel, shortened: this.data.shortened ?? false,
                palette: this.palette, standalone: false, onTap: (): void => this.onToggle() });
            } else {
              YuyuHomeStatus({ state: this.data.state ?? (this.data.unread ? 'new' : 'read'),
                waiting: this.data.waiting ?? 0, palette: this.palette, reduceMotion: this.reduceMotion });
            }
          }.width('100%').constraintSize({ minHeight: 66 })
            .padding({ left: 13, right: this.data.toggleLabel ? 4 : 16, top: 8, bottom: 8 })
            .accessibilityText(this.spokenLabel()).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.onTap())
            .gesture(LongPressGesture({ repeat: false, duration: 400 }).onAction((): void => this.onLongPress()));
        }
        if (this.data.expanded && this.childrenContent) {
          this.childrenContent();
        }
      }.width('100%').borderRadius(HOME_CARD_RADIUS).backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.lineSubtle })
        .margin({ bottom: this.data.stacked && !this.data.expanded ? 12 : 0 });
    }.width('100%');
  }
}

@Component
export struct YuyuHomeHeading {
  @Prop data: HomeHeadingData;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop clearBackground: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop dragEnabled: boolean = false;
  onTap: () => void = () => {};
  onAdd: () => void = () => {};
  onRecord: () => void = () => {};
  onReadMoved: () => void = () => {};
  onLongPress: () => void = () => {};
  onReorderTouchDown: () => void = () => {};
  onReorderHold: (event: GestureEvent) => void = () => {};
  onReorderHoldEnd: () => void = () => {};
  onReorderStart: (event: GestureEvent) => void = () => {};
  onReorderMove: (event: GestureEvent) => void = () => {};
  onReorderEnd: (event: GestureEvent) => void = () => {};
  onReorderCancel: () => void = () => {};

  private card(): boolean {
    return !!this.data.collapsed && (this.data.kind === 'bot' || this.data.kind === 'project');
  }

  private heightForKind(): number {
    if (this.data.kind === 'host') return 50;
    if (this.data.kind === 'bot') return this.card() ? 66 : 62;
    if (this.data.kind === 'project') return this.card() ? 54 : 52;
    return 44;
  }

  @Builder
  private Chevron() {
    YuyuIcon({ icon: this.data.collapsed ? 'chevron-right' : 'chevron-down', iconSize: 13, tint: this.palette.ink3 });
  }

  @Builder
  private Activity() {
    if ((this.data.waiting ?? 0) > 0) {
      YuyuHomeStatus({ state: 'wait', waiting: this.data.waiting ?? 0, palette: this.palette });
    }
    if ((this.data.running ?? 0) > 0) {
      Row({ space: 5 }) {
        TurnDots({ color: this.palette.fox, dotGridSize: 14, reduceMotion: this.reduceMotion });
        Text(String(this.data.running)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2);
      }
    }
  }

  @Builder
  private DeviceName() {
    if (this.data.detail) {
      Text(this.data.detail).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3)
        .maxLines(this.textSizeIndex > 2 ? 3 : 1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
    }
  }

  private separateTotal(): boolean {
    return countLines(this.textSizeIndex) === 1 &&
      !!(this.data.total && (this.data.runningText || this.data.waitingText));
  }

  @Builder
  private Bot() {
    if (this.data.face) {
      HomeAvatar({ face: this.data.face, palette: this.palette, isDark: this.isDark, reduceMotion: this.reduceMotion });
    }
    Column({ space: 2 }) {
      Row({ space: 6 }) {
        Text(this.data.title).fontSize(scaledFont(17, this.textSizeIndex)).fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink).maxLines(this.textSizeIndex > 2 ? 2 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
        if (this.data.agentId) {
          YuyuHomeSmallMark({ agentId: this.data.agentId, palette: this.palette, isDark: this.isDark });
        }
        this.DeviceName();
      }
      Row() {
        if (this.separateTotal()) {
          SplitCounts({ running: this.data.runningText, waiting: this.data.waitingText, total: this.data.total,
            palette: this.palette, textSizeIndex: this.textSizeIndex, batch: false,
            chevron: this.data.collapsed ? 'chevron-right' : 'chevron-down' });
        } else {
          Text() {
            if (this.data.runningText) {
              Span(this.data.runningText).fontColor(this.palette.ink);
            }
            if (this.data.waitingText) {
              if (this.data.runningText) {
                Span(' · ').fontColor(this.palette.ink3);
              }
              Span(this.data.waitingText).fontColor(this.palette.att);
            }
            if (this.data.total) {
              Span((this.data.runningText || this.data.waitingText ? ' · ' : '') + this.data.total)
                .fontColor(this.palette.ink3);
            }
          }.fontSize(scaledFont(14, this.textSizeIndex)).maxLines(countLines(this.textSizeIndex))
            .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
          YuyuIcon({ icon: this.data.collapsed ? 'chevron-right' : 'chevron-down', iconSize: 13, tint: this.palette.ink3 })
            .margin({ left: 5 });
        }
      }.width('100%').justifyContent(FlexAlign.Start);
    }.alignItems(HorizontalAlign.Start).layoutWeight(1).margin({ left: 3 });
  }

  @Builder
  private Title() {
    if (this.data.kind === 'pinned') {
      YuyuIcon({ icon: 'pin', iconSize: 18, tint: this.palette.ink });
    } else if (this.data.kind === 'project') {
      Stack() {
        ProjectIconMark({ icon: this.data.icon, markSize: 30, palette: this.palette,
          fallbackKind: this.data.noProject ? 'dashed' : 'folder' });
      }.width(42);
    }
    Row({ space: 6 }) {
      if (this.data.kind === 'project') {
        Text(this.data.title).fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(this.card() ? FontWeight.Medium : FontWeight.Bold).fontColor(this.palette.ink)
          .maxLines(this.textSizeIndex > 2 ? 3 : 1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
        if (this.data.total) {
          Text(this.data.total).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        this.DeviceName();
      } else {
        Text(this.data.title).fontSize(scaledFont(this.data.kind === 'host' ? 22 : 17, this.textSizeIndex))
          .fontWeight(FontWeight.Bold).fontColor(this.palette.ink)
          .maxLines(this.textSizeIndex > 2 ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
        if (this.data.detail) {
          Text(this.data.detail).fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.data.reconnecting ? this.palette.warning : this.palette.ink3)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(0)
            .constraintSize({ maxWidth: '60%' });
        }
      }
      if (this.data.kind === 'host' || this.data.kind === 'project') {
        this.Chevron();
      }
    }.layoutWeight(1).margin({ left: this.data.kind === 'project' ? 3 : 0 });
    this.Activity();
  }

  build() {
    Column() {
      if (this.card() && this.data.joinAbove) {
        Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 65 });
      }
      Row() {
        if (this.dragEnabled) {
          Row({ space: 8 }) {
            if (this.data.kind === 'bot') {
              this.Bot();
            } else {
              this.Title();
            }
          }.layoutWeight(1).constraintSize({ minHeight: this.heightForKind() })
            .padding({ top: 5, bottom: 5 })
            .accessibilityText(this.data.accessibilityLabel ?? this.data.title)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onTouch((event: TouchEvent): void => {
              if (event.type === TouchType.Down) this.onReorderTouchDown();
            })
            .onClick((): void => this.onTap())
            .priorityGesture(
              GestureGroup(GestureMode.Sequence,
                LongPressGesture({ repeat: false, duration: 400 })
                  .onAction((event: GestureEvent): void => this.onReorderHold(event))
                  .onActionEnd((): void => this.onReorderHoldEnd()),
                PanGesture({ fingers: 1, distance: 5 })
                  .onActionStart((event: GestureEvent): void => this.onReorderStart(event))
                  .onActionUpdate((event: GestureEvent): void => this.onReorderMove(event))
                  .onActionEnd((event: GestureEvent): void => this.onReorderEnd(event))
                  .onActionCancel((): void => this.onReorderCancel()),
              ).onCancel((): void => this.onReorderCancel()),
            )
            .gesture(LongPressGesture({ repeat: false, duration: 600 }).onAction((): void => this.onLongPress()));
        } else {
          Row({ space: 8 }) {
            if (this.data.kind === 'bot') {
              this.Bot();
            } else {
              this.Title();
            }
          }.layoutWeight(1).constraintSize({ minHeight: this.heightForKind() })
            .padding({ top: 5, bottom: 5 })
            .accessibilityText(this.data.accessibilityLabel ?? this.data.title)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.onTap())
            .gesture(LongPressGesture({ repeat: false, duration: 400 }).onAction((): void => this.onLongPress()));
        }
        if (this.data.record) {
          WorkflowRecordPill({ count: this.data.record ?? 0, palette: this.palette, language: this.language,
            textSizeIndex: this.textSizeIndex, onTap: (): void => this.onRecord() })
            .margin({ left: 4, right: this.data.addLabel && !this.data.offline ? 6 : 0 });
        }
        if (this.data.addLabel && !this.data.offline) {
          Stack() {
            YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.ink3 });
          }.width(44).height(44).accessibilityText(this.data.addLabel)
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onAdd());
        }
      }.width('100%').padding({ left: 12, right: this.data.addLabel ? 4 : 16 })
        .opacity(this.data.offline ? 0.56 : 1);
      if (this.data.moved?.length) {
        WorkflowMovedNotice({ lines: this.data.moved ?? [], palette: this.palette, language: this.language,
          textSizeIndex: this.textSizeIndex, onRead: (): void => this.onReadMoved() })
          .margin({ bottom: 8 });
      }
    }.width('100%')
      .backgroundColor(this.card() ? this.palette.card : (this.clearBackground ? Color.Transparent : this.palette.desk))
      .borderRadius(this.card() ? {
        topLeft: this.data.joinAbove ? 0 : HOME_CARD_RADIUS, topRight: this.data.joinAbove ? 0 : HOME_CARD_RADIUS,
        bottomLeft: this.data.joinBelow ? 0 : HOME_CARD_RADIUS, bottomRight: this.data.joinBelow ? 0 : HOME_CARD_RADIUS,
      } : 0);
  }
}
