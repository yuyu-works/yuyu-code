// The parts a workflow and the conversation it came from are drawn with: its ring on a tile, the
// head of a card with a label at its end, and the buttons under it.

import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import type { WorkflowLine } from '../yuyu/YuyuWorkflowWords';
import { agentMarkMedia } from './AgentMark';
import { TaskRing } from './TaskRing';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

/** A workflow's ring in a square of `box`, with the air around it an icon of that size has. */
@Component
export struct WorkflowRing {
  @Prop states: string = '';
  @Prop ended: boolean = false;
  @Prop box: number = 19;
  @Prop palette: ThemePalette;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;

  private line(): number {
    return this.box * (this.box <= 16 ? 0.125 : this.box >= 30 ? 0.1 : 0.1125);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      TaskRing({
        statesKey: this.states,
        ended: this.ended,
        ringSize: this.box * 0.75 + this.line(),
        strokeWidth: this.line(),
        okColor: this.palette.ok,
        foxColor: this.palette.fox,
        waitsColor: this.palette.attDot,
        dangerColor: this.palette.dangerStrong,
        trackColor: this.palette.ringTrack,
        offColor: this.palette.ringTrack,
        reduceMotion: this.reduceMotion || this.still,
      });
    }
    .width(this.box)
    .height(this.box)
    .accessibilityLevel('no');
  }
}

/** Who does a step: an agent's own mark, a person, or the sparkles of an agent picked for it. */
@Component
export struct WorkflowWhoMark {
  /** An agent's id, `you` or `auto`; empty while that is not known. */
  @Prop who: string = '';
  @Prop markSize: number = 17;
  /** Gray, for a step that has not started or a half that is not open. */
  @Prop faded: boolean = false;
  /** How much of a gray mark is left. */
  @Prop fadedTo: number = 0.45;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  build() {
    // A filter is as see-through as its node and those above it: the mark fades inside the gray.
    Stack() {
      Stack({ alignContent: Alignment.Center }) {
        if (this.who === 'you') {
          YuyuIcon({ icon: 'user', iconSize: this.markSize, tint: this.palette.iconInk });
        } else if (this.who === 'auto') {
          YuyuIcon({ icon: 'sparkles', iconSize: this.markSize, tint: this.palette.violet });
        } else if (this.who.length > 0 && agentMarkMedia(this.who, this.isDark) !== null) {
          Image(agentMarkMedia(this.who, this.isDark) as Resource).width('100%').height('100%').objectFit(ImageFit.Contain);
        } else if (this.who.length > 0) {
          Text(this.who.substring(0, 1).toUpperCase())
            .fontSize(this.markSize * 0.75).maxFontScale(1).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2);
        }
      }
      .width('100%')
      .height('100%')
      .opacity(this.faded ? this.fadedTo : 1);
    }
    .width(this.markSize)
    .height(this.markSize)
    .grayscale(this.faded ? 1 : 0)
    .accessibilityLevel('no');
  }
}

/** The square a mark stands on: gray on a card, white on dotted paper and, as a page's own, on the gray ground. */
@Component
export struct WorkflowTile {
  @Prop side: number = 32;
  @Prop raised: boolean = false;
  /** An icon, or who does a step; a ring without either. */
  @Prop icon: string = '';
  @Prop who: string = '';
  @Prop states: string = '';
  @Prop ended: boolean = false;
  @Prop markSize: number = 19;
  @Prop tint: string = '';
  @Prop faded: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;

  private round(): number {
    return this.side === 40 ? 12 : Math.round(this.side * 0.27);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.icon.length > 0) {
        YuyuIcon({
          icon: this.icon, iconSize: this.markSize, tint: this.tint.length > 0 ? this.tint : this.palette.iconInk,
        });
      } else if (this.who.length > 0) {
        WorkflowWhoMark({
          who: this.who, markSize: this.markSize, faded: this.faded, palette: this.palette, isDark: this.isDark,
        });
      } else {
        WorkflowRing({
          states: this.states, ended: this.ended, box: this.markSize, palette: this.palette,
          reduceMotion: this.reduceMotion,
        });
      }
    }
    .width(this.side)
    .height(this.side)
    .borderRadius(this.round())
    .backgroundColor(this.raised ? this.palette.card : this.palette.subtle)
    .outline({
      width: this.raised ? 0.5 : 0, color: this.side > 40 ? this.palette.lineSubtle : this.palette.line, radius: this.round(),
    })
    .accessibilityLevel('no');
  }
}

/** The second line of a row, with the word in front of it in its own ink. */
@Component
export struct WorkflowLineText {
  @Prop line: WorkflowLine;
  @Prop textSize: number = 13.5;
  @Prop lines: number = 1;
  /** Off where the row has a switch that says how far it is. */
  @Prop placed: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  private ink(): string {
    if (this.line.tone === 'att') return this.palette.att;
    return this.line.tone === 'danger' ? this.palette.danger : this.palette.ink;
  }

  private rest(): string {
    const place = this.placed ? this.line.place ?? '' : '';
    return [this.line.rest, place].filter((part: string): boolean => part.length > 0).join(' · ');
  }

  build() {
    Text() {
      if (this.line.lead.length > 0) {
        Span(this.line.lead).fontColor(this.ink()).fontWeight(FontWeight.Medium);
      }
      if (this.rest().length > 0) {
        Span((this.line.lead.length > 0 ? ' · ' : '') + this.rest()).fontColor(this.palette.ink3);
      }
    }
    .fontSize(scaledFont(this.textSize, this.textSizeIndex))
    .lineHeight(scaledFont(this.textSize + 4.5, this.textSizeIndex))
    .fontFeature("'tnum' 1")
    .maxLines(this.lines)
    .textOverflow({ overflow: TextOverflow.Ellipsis });
  }
}

/** How far a workflow is, which unfolds its steps under its row. */
@Component
export struct WorkflowUnfold {
  @Prop place: string = '';
  @Prop open: boolean = false;
  /** The place in words, read out. */
  @Prop label: string = '';
  @Prop textSize: number = 13.5;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  build() {
    Row({ space: 3 }) {
      Text(' · ' + this.place)
        .fontSize(scaledFont(this.textSize, this.textSizeIndex))
        .lineHeight(scaledFont(this.textSize + 4.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .fontFeature("'tnum' 1")
        .maxLines(1);
      YuyuIcon({ icon: this.open ? 'chevron-down' : 'chevron-right', iconSize: 12, tint: this.palette.ink3 });
    }
    .padding({ right: 12 })
    .flexShrink(0)
    .responseRegion({ x: 0, y: -14, width: '100%', height: 46 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityGroup(true)
    .accessibilityText(this.label)
    .onClick((): void => this.onTap());
  }
}

/** What the label at the end of a card's head says: where a workflow is, or what it waits for. */
export interface WorkflowLabel {
  lead: string;
  place: string;
  tone: 'plain' | 'att' | 'danger';
  dots: boolean;
}

@Component
export struct WorkflowPill {
  @Prop label: WorkflowLabel;
  /** Nothing stands beside it that needs room as well. */
  @Prop alone: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;

  private ink(): string {
    if (this.label.tone === 'att') return this.palette.att;
    return this.label.tone === 'danger' ? this.palette.danger : this.palette.ink2;
  }

  build() {
    Row({ space: 6 }) {
      if (this.label.dots) {
        TurnDots({
          phase: 'chase', color: this.palette.fox, dotGridSize: 12, reduceMotion: this.reduceMotion || this.still,
        });
      }
      Row({ space: 4 }) {
        if (this.label.lead.length > 0) {
          Text(this.label.lead)
            .fontSize(scaledFont(13, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.ink())
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
        }
        Text(this.label.place)
          .fontSize(scaledFont(13, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.ink())
          .fontFeature("'tnum' 1").maxLines(1);
      }.flexShrink(1);
    }
    .constraintSize({ minHeight: 26, maxWidth: this.alone ? '100%' : '45%' })
    .padding({ left: 9, right: 9 })
    .borderRadius(9)
    .backgroundColor(this.palette.subtle);
  }
}

/** A card's head: its mark, what it is over a line about it, and a label or a button at the end. */
@Component
export struct WorkflowCardHead {
  @Prop icon: string = '';
  @Prop states: string = '';
  @Prop ended: boolean = false;
  @Prop title: string = '';
  @Prop detail: string = '';
  /** How many the detail may take. */
  @Prop lines: number = 1;
  @Prop label: WorkflowLabel | undefined = undefined;
  /** What the button at the corner is for, read out; none without it. */
  @Prop more: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onMore: () => void = () => {};

  private large(): boolean {
    return this.textSizeIndex > 4;
  }

  @Builder
  private Label() {
    WorkflowPill({
      label: this.label!, alone: this.large(), palette: this.palette, textSizeIndex: this.textSizeIndex,
      reduceMotion: this.reduceMotion,
    });
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        WorkflowTile({
          icon: this.icon, states: this.states, ended: this.ended, markSize: this.icon.length > 0 ? 18 : 19,
          tint: this.palette.ink, palette: this.palette, reduceMotion: this.reduceMotion,
        });
        Column({ space: 1 }) {
          Text(this.title)
            .fontSize(scaledFont(16, this.textSizeIndex)).lineHeight(scaledFont(20, this.textSizeIndex))
            .fontWeight(600).fontColor(this.palette.ink)
            .maxLines(this.large() ? 3 : 2).textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.detail.length > 0) {
            Text(this.detail)
              .fontSize(scaledFont(13.5, this.textSizeIndex)).lineHeight(scaledFont(18, this.textSizeIndex))
              .fontColor(this.palette.ink3).fontFeature("'tnum' 1")
              .maxLines(this.large() ? 3 : this.lines).textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
        if (this.label !== undefined && !this.large()) {
          this.Label();
        }
        if (this.more.length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink3 });
          }
          .width(30)
          .height(30)
          .responseRegion({ x: -7, y: -7, width: 44, height: 44 })
          .accessibilityText(this.more)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onMore());
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);
      // Large words leave no room for it beside them.
      if (this.label !== undefined && this.large()) {
        this.Label();
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

/** A button of a card: pale blue for what goes on, white for the rest. */
@Component
export struct WorkflowButton {
  @Prop label: string = '';
  @Prop primary: boolean = false;
  /** Round ends and 36 high, as on a notice. */
  @Prop round: boolean = false;
  /** It is under way, which its label says beside the dots. */
  @Prop busy: boolean = false;
  @Prop usable: boolean = true;
  @Prop fill: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  @State private pressed: boolean = false;
  onTap: () => void = () => {};

  private tall(): number {
    return this.round ? 36 : 38;
  }

  build() {
    Row({ space: 7 }) {
      if (this.busy) {
        TurnDots({
          phase: 'chase', color: this.primary ? this.palette.primaryInk : this.palette.ink, dotGridSize: 14,
          reduceMotion: this.reduceMotion || this.still,
        });
      }
      Text(this.label)
        .maxFontSize(scaledFont(this.round ? 15 : 15.5, this.textSizeIndex))
        .minFontSize(12)
        .fontWeight(this.primary ? 600 : FontWeight.Medium)
        .fontColor(this.primary ? this.palette.primaryInk : this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);
    }
    .width(this.fill ? '100%' : 'auto')
    .constraintSize({ minHeight: this.tall() })
    .padding({ left: this.fill ? 10 : 16, right: this.fill ? 10 : 16 })
    .justifyContent(FlexAlign.Center)
    .borderRadius(this.round ? this.tall() / 2 : 12)
    .backgroundColor(this.primary ? this.palette.primaryBg : this.palette.card)
    .border({ width: this.primary ? 0 : 0.5, color: this.palette.line })
    .opacity(!this.usable ? 0.45 : this.pressed ? 0.6 : 1)
    .enabled(this.usable && !this.busy)
    .responseRegion({ x: 0, y: (this.tall() - 44) / 2, width: '100%', height: 44 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityGroup(true)
    .accessibilityText(this.label)
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) this.pressed = true;
      else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
    })
    .onClick((): void => this.onTap());
  }
}

/** Words alone as a button, a line high with the reach of a full one. */
@Component
export struct WorkflowTextButton {
  @Prop label: string = '';
  /** In the quiet ink, for what is not the way on. */
  @Prop quiet: boolean = false;
  @Prop opens: boolean = false;
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @State private pressed: boolean = false;
  onTap: () => void = () => {};

  build() {
    Row({ space: 4 }) {
      Text(this.label)
        .fontSize(scaledFont(15.5, this.textSizeIndex)).fontWeight(FontWeight.Medium)
        .fontColor(this.quiet ? this.palette.ink2 : this.palette.primaryInk)
        .maxLines(1);
      if (this.opens) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.quiet ? this.palette.ink2 : this.palette.primaryInk });
      }
    }
    .constraintSize({ minHeight: 38 })
    .opacity(!this.usable ? 0.45 : this.pressed ? 0.55 : 1)
    .enabled(this.usable)
    .responseRegion({ x: -4, y: -3, width: '110%', height: 44 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityGroup(true)
    .accessibilityText(this.label)
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) this.pressed = true;
      else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
    })
    .onClick((): void => this.onTap());
  }
}
