// Shared parts of the composer's floating menu cards, ported from Kettu for iOS
// (MenuCard.swift, ComposerParts.swift, ComposerTray.swift): the folder marks, the tray item,
// menu rows and rules, a model's line and menu row, the segmented control and the agent online mark.

import { LengthMetrics, LengthMetricsUnit } from '@kit.ArkUI';
import { fitModelLine, modelLine, originText } from '@yuyu/kit';
import type { ModelLinePart, ModelLineSlot, ModelWords } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';

interface LinePart {
  part: ModelLinePart;
  text: string;
  color: string;
  weight: FontWeight;
  /** A dot between this part and the next, which stays when the part is cut. */
  dot: boolean;
}

const PART_GAP: number = 4;
/** The letters a part that is cut keeps before the ellipsis. */
const PART_LEAST: number = 3;

/** The parts of a model's line, each a text and the dot after it, in the widths `fitModelLine` gives. */
@Component
struct FittedLine {
  @Prop parts: LinePart[] = [];
  @Prop textSize: number = 14;

  private leastWidth(part: LinePart | undefined): number {
    if (part === undefined) return 0;
    const ui = this.getUIContext();
    const size = ui.getMeasureUtils().measureTextSize({
      textContent: `${part.text.slice(0, PART_LEAST)}…`, fontSize: this.textSize, fontWeight: part.weight, maxLines: 1,
    });
    return ui.px2vp(Number(size.width)) + 1;
  }

  onMeasureSize(_self: GeometryInfo, children: Array<Measurable>, constraint: ConstraintSizeOptions): SizeResult {
    const measure = (child: number, width: number): SizeResult =>
      children[child].measure({ minWidth: 0, maxWidth: width, minHeight: 0, maxHeight: constraint.maxHeight });
    const whole = 10000;
    const texts: number[] = [];
    const dots: number[] = [];
    for (let at = 0; at < children.length; at += 2) {
      texts.push(measure(at, whole).width);
      const dot = this.parts[at / 2]?.dot === true ? measure(at + 1, whole).width : 0;
      dots.push(dot > 0 ? dot + PART_GAP : 0);
    }
    const slots = texts.map((width: number, at: number): ModelLineSlot =>
      ({ part: this.parts[at]?.part ?? 'name', width: width + dots[at], least: this.leastWidth(this.parts[at]) + dots[at] }));
    const room = typeof constraint.maxWidth === 'number' ? constraint.maxWidth : whole;
    const fitted = fitModelLine(slots, room, PART_GAP);
    let width = 0;
    let height = 0;
    for (let at = 0; at < fitted.length; at++) {
      if (fitted[at] <= 0) {
        measure(at * 2, 0);
        measure(at * 2 + 1, 0);
        continue;
      }
      // A text measured to the width it was measured at is cut when that was rounded.
      const free = fitted[at] >= slots[at].width ? texts[at] + 1 : fitted[at] - dots[at];
      const size = measure(at * 2, Math.max(0, free));
      const dot = measure(at * 2 + 1, dots[at] > 0 ? dots[at] : 0);
      if (size.width <= 0) continue;
      width += size.width + (dot.width > 0 ? PART_GAP + dot.width : 0) + (width > 0 ? PART_GAP : 0);
      height = Math.max(height, size.height);
    }
    return { width: Math.min(width, room), height };
  }

  onPlaceChildren(self: GeometryInfo, children: Array<Layoutable>, _constraint: ConstraintSizeOptions): void {
    let x = 0;
    for (const child of children) {
      child.layout({ x, y: (self.height - child.measureResult.height) / 2 });
      if (child.measureResult.width > 0) x += child.measureResult.width + PART_GAP;
    }
  }

  build() {
    ForEach(this.parts, (part: LinePart) => {
      this.Part(part, part.text);
      this.Part(part, part.dot ? '·' : '');
    }, (part: LinePart): string =>
      `${part.part}:${part.text}:${part.color}:${part.weight}:${part.dot}:${this.textSize}`);
  }

  @Builder
  private Part(part: LinePart, text: string) {
    Text(text)
      .fontSize(this.textSize)
      .fontWeight(part.weight)
      .fontColor(part.color)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis });
  }
}

/**
 * A model on one line: `source · upstream` muted before its name, an agent before them and a note,
 * such as the effort, after them. In a narrow space the source is cut first and then left out, next
 * goes the note, then the upstream is cut, and the name last.
 */
@Component
export struct ModelNameLine {
  @Prop words: ModelWords;
  @Prop agentName: string = '';
  @Prop note: string = '';
  @Prop textSize: number = 14;
  @Prop nameWeight: FontWeight = FontWeight.Normal;
  @Prop nameColor: string = '';
  @Prop originColor: string = '';
  /** A dot before the name and the note too, where their color does not set them apart. */
  @Prop dotted: boolean = false;

  private lineParts(): LinePart[] {
    const parts: LinePart[] = [];
    const add = (part: ModelLinePart, text: string, color: string, weight: FontWeight, dot: boolean): void => {
      if (text.length > 0) parts.push({ part, text, color, weight, dot });
    };
    const named = this.words.name.length > 0;
    add('agent', this.agentName, this.nameColor, this.nameWeight, named);
    add('source', this.words.source, this.originColor, FontWeight.Normal, this.dotted || this.words.upstream.length > 0);
    add('upstream', this.words.upstream, this.originColor, FontWeight.Normal, this.dotted);
    add('name', this.words.name, this.nameColor, this.nameWeight, this.dotted && this.note.length > 0);
    add('note', this.note, this.originColor, FontWeight.Normal, false);
    return parts;
  }

  build() {
    Row() {
      FittedLine({ parts: this.lineParts(), textSize: this.textSize });
    }
    .accessibilityGroup(true)
    .accessibilityText([this.agentName, modelLine(this.words), this.note]
      .filter((part: string): boolean => part.length > 0).join(' · '));
  }
}

/** A model's row in a system menu: its name, where it comes from under it, and a tick at the end. */
@Component
struct ModelMenuRow {
  @Prop agentName: string = '';
  @Prop words: ModelWords;
  @Prop selected: boolean = false;
  @Prop palette: ThemePalette;

  private line(origin: string): string {
    return [this.agentName, origin, this.words.name].filter((part: string): boolean => part.length > 0).join(' · ');
  }

  build() {
    Flex({ alignItems: ItemAlign.Center, justifyContent: FlexAlign.SpaceBetween, space: { main: LengthMetrics.vp(12) } }) {
      Column({ space: 1 }) {
        Text(this.line(''))
          .fontSize(16)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (originText(this.words).length > 0) {
          Text(originText(this.words))
            .fontSize(12.5)
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .flexShrink(1);
      if (this.selected) {
        YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control }).flexShrink(0);
      }
    }
    .constraintSize({ minWidth: 200, maxWidth: 340, minHeight: 48 })
    .padding({ left: 16, right: 14, top: 7, bottom: 7 })
    .accessibilityGroup(true)
    .accessibilityText(this.line(originText(this.words)))
    .accessibilitySelected(this.selected);
  }
}

@Builder
export function ModelMenuItem(agentName: string, words: ModelWords, selected: boolean, palette: ThemePalette) {
  ModelMenuRow({ agentName, words, selected, palette });
}

/** A project's folder in the system's two blues, with a white git-branch mark for repos. */
@Component
export struct ProjectFolderMark {
  @Prop markSize: number = 15;
  @Prop repo: boolean = false;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // The folder's tab in the deeper blue, its body in the lighter one.
      Column()
        .width(this.markSize * 0.42)
        .height(this.markSize * 0.24)
        .borderRadius({ topLeft: this.markSize * 0.1, topRight: this.markSize * 0.1 })
        .backgroundColor('#1A8CF0')
        .alignSelf(ItemAlign.Start)
        .offset({ x: -this.markSize * 0.2, y: 0 });
      Column()
        .width(this.markSize)
        .height(this.markSize * 0.72)
        .borderRadius(this.markSize * 0.16)
        .backgroundColor('#45B6FF')
        .offset({ y: this.markSize * 0.2 });
      if (this.repo) {
        YuyuIcon({ icon: 'branch', iconSize: this.markSize * 0.5, tint: '#FFFFFF' })
          .offset({ y: this.markSize * 0.14 });
      }
    }
    .width(this.markSize)
    .height(this.markSize)
    .clip(true);
  }
}

/** The folder icon's outline drawn dashed, for No project in the project menu. */
@Component
export struct DashedFolder {
  @Prop markSize: number = 18;
  @Prop tint: string = '#636363';
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  private draw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const sizePx = this.getUIContext().vp2px(this.markSize);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);
    const scale = sizePx / 24;
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([2.2, 2.2]);
    ctx.strokeStyle = this.tint;
    ctx.lineWidth = 1.15;
    ctx.stroke(new Path2D(
      'M8 7H16.75C18.8567 7 19.91 7 20.6667 7.50559C20.9943 7.72447 21.2755 8.00572 21.4944 8.33329C22 9.08996 22 10.1433 22 12.25C22 15.7612 22 17.5167 21.1573 18.7779C20.7926 19.3238 20.3238 19.7926 19.7779 20.1573C18.5167 21 16.7612 21 13.25 21H12C7.28595 21 4.92893 21 3.46447 19.5355C2 18.0711 2 15.714 2 11V7.94427C2 6.1278 2 5.21956 2.38032 4.53806C2.65142 4.05227 3.05227 3.65142 3.53806 3.38032C4.21956 3 5.1278 3 6.94427 3C8.10802 3 8.6899 3 9.19926 3.19101C10.3622 3.62712 10.8418 4.68358 11.3666 5.73313L12 7'));
  }

  build() {
    Canvas(this.ctx)
      .width(this.markSize)
      .height(this.markSize)
      .onReady(() => {
        this.ready = true;
        this.draw();
      });
  }
}

/** An agent's mark with a green dot while its computer is online. */
@Component
export struct OnlineMark {
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop markSize: number = 16;
  @Prop online: boolean = true;
  @Prop isDark: boolean = false;
  @Prop cardColor: string = '#FFFFFF';

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Stack({ alignContent: Alignment.Center }) {
        if (agentMarkMedia(this.agentId, this.isDark) !== null) {
          Image(agentMarkMedia(this.agentId, this.isDark) as Resource)
            .width(this.markSize)
            .height(this.markSize)
            .objectFit(ImageFit.Contain);
        } else {
          Text((this.agentName.length > 0 ? this.agentName : this.agentId).substring(0, 1).toUpperCase())
            .fontSize(this.markSize * 0.52)
            .fontWeight(FontWeight.Medium)
            .fontColor('#5C5C5C');
        }
      }
      .width(this.markSize)
      .height(this.markSize);
      if (this.online) {
        Circle()
          .width(this.markSize / 3)
          .height(this.markSize / 3)
          .fill('#2FB26A')
          .stroke(this.cardColor)
          .strokeWidth(1.5)
          .offset({ x: 2, y: 2 });
      }
    }
    .width(this.markSize)
    .height(this.markSize);
  }
}

/** An item of the tray's row: an icon and a name, with a chevron when it opens a menu. */
@Component
export struct TrayItem {
  @Prop title: string = '';
  @Prop icon: string = '';
  @Prop iconSize: number = 13;
  @Prop picks: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop enabledState: boolean = true;
  onTap: () => void = () => {};

  build() {
    Row({ space: 6 }) {
      if (this.icon.length > 0) {
        YuyuIcon({ icon: this.icon, iconSize: this.iconSize, tint: this.palette.ink3 });
      }
      Row({ space: 3 }) {
        Text(this.title)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.picks) {
          YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.faint });
        }
      }
    }
    .opacity(this.enabledState ? 1 : 0.45)
    .onClick(() => {
      if (this.enabledState) this.onTap();
    });
  }
}

/** The hairline between two groups of a menu card, edge to edge. */
@Component
export struct MenuRule {
  @Prop palette: ThemePalette;
  @Prop horizontal: number = 12;

  build() {
    Row()
      .width('100%')
      .height(0.5)
      .backgroundColor(this.palette.line)
      .margin({ left: this.horizontal, right: this.horizontal, top: 6, bottom: 6 });
  }
}

/**
 * The kit's segmented control (`.seg`): a gray track with the chosen segment lifted on it,
 * small as the model menu's effort dial, or a round 40 high for the views of a page.
 */
@Component
export struct YuyuSegmented {
  @Prop options: string[] = [];
  @Prop names: string[] = [];
  @Prop selection: string = '';
  @Prop palette: ThemePalette;
  @Prop dimmed: boolean = false;
  /** When `dimmed` is true, this single stop stays interactive (e.g. re-tapping the running value to cancel a pending switch). */
  @Prop enabledValue: string = '';
  @Prop round: boolean = false;
  @Prop textSizeIndex: number = 2;
  onPick: (value: string) => void = () => {};

  private isStopDisabled(value: string): boolean {
    return this.dimmed && (this.enabledValue.length === 0 || value !== this.enabledValue);
  }

  build() {
    Row() {
      ForEach(this.options, (value: string, index: number) => {
        Row() {
          Text(index < this.names.length ? this.names[index] : value)
            .fontSize(this.round ? scaledFont(15, this.textSizeIndex) : 13)
            .fontWeight(this.round && this.selection === value ? 600 : FontWeight.Medium)
            .fontColor(this.selection === value ? this.palette.ink : this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .height(this.round ? 34 : 28)
        .justifyContent(FlexAlign.Center)
        .borderRadius(this.round ? 17 : 9)
        .padding({ left: 4, right: 4 })
        .backgroundColor(this.selection === value ? this.palette.raised : Color.Transparent)
        .shadow(this.selection === value ? { radius: this.round ? 4 : 1, color: '#19000000', offsetY: 1 } : { radius: 0 })
        .opacity(this.isStopDisabled(value) ? 0.45 : 1)
        .enabled(!this.isStopDisabled(value))
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilitySelected(this.selection === value)
        .onClick(() => {
          if (!this.isStopDisabled(value)) this.onPick(value);
        });
      }, (value: string): string => value);
    }
    .width('100%')
    .padding(this.round ? 3 : 2)
    .borderRadius(this.round ? 20 : 11)
    .backgroundColor(this.round ? this.palette.selected : this.palette.subtle);
  }
}
