// The live status mark, the long press and the details of a session or Bot request named in a reply.

import { drawing } from '@kit.ArkGraphics2D';
import { text } from '@kit.ArkGraphics2D';
import { pasteboard } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import { threadRefMark } from '@yuyu/kit';
import type { ThreadRefMark, ThreadRefRange, ThreadRefRecord, ThreadRefTarget } from '@yuyu/kit';
import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { ThreadRefDirectory } from '../state/ThreadRefDirectory';
import { botStrings } from '../theme/BotStrings';
import { YUYU_ICON_PATHS } from '../theme/YuyuIconData';
import type { IconPathData } from '../theme/YuyuIconData';
import type { ThemePalette } from '../theme/Palette';
import { SESSION_ICON_PATHS } from '../theme/SessionIconData';
import type { AppLanguage } from '../theme/Strings';
import { threadRefStrings } from '../theme/ThreadRefStrings';
import { scaledFont, themeCodeFontFamily } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';

// MARK: - Status mark

const MARK_CACHE_LIMIT = 64;
const markImages: Map<string, image.PixelMap> = new Map();

function markColor(mark: ThreadRefMark, palette: ThemePalette): string {
  switch (mark) {
    case 'waiting': return palette.attDot;
    case 'background': return palette.fox;
    case 'interrupted': return palette.warning;
    case 'failed': return palette.dangerStrong;
    default: return palette.ink3;
  }
}

/** `#RRGGBB` or `#AARRGGBB` as the ARGB number the drawing kit takes. */
function argbOf(hex: string): number {
  const digits = hex.replace('#', '');
  const value = parseInt(digits, 16);
  return digits.length > 6 ? value : 0xFF000000 + value;
}

function drawIcon(canvas: drawing.Canvas, paths: IconPathData[], color: number, side: number): void {
  canvas.save();
  canvas.scale(side / 24, side / 24);
  for (const part of paths) {
    const path = new drawing.Path();
    if (!path.buildFromSvgString(part.d)) continue;
    const pen = new drawing.Pen();
    pen.setAntiAlias(true);
    pen.setColor(color);
    // A little heavier than in a button, so it reads at the size of a letter.
    pen.setStrokeWidth(part.strokeWidth * 1.3);
    pen.setCapStyle(drawing.CapStyle.ROUND_CAP);
    pen.setJoinStyle(drawing.JoinStyle.ROUND_JOIN);
    canvas.attachPen(pen);
    canvas.drawPath(path);
    canvas.detachPen();
  }
  canvas.restore();
}

function drawMark(canvas: drawing.Canvas, mark: ThreadRefMark, color: number, side: number): void {
  if (mark === 'background') {
    const brush = new drawing.Brush();
    brush.setAntiAlias(true);
    brush.setColor(color);
    canvas.attachBrush(brush);
    for (let i = 0; i < 3; i++) canvas.drawCircle(side * (0.15 + i * 0.35), side / 2, side * 0.125);
    canvas.detachBrush();
    return;
  }
  const icon = mark === 'failed' ? 'alert'
    : mark === 'interrupted' ? 'alert-circle'
    : mark === 'waiting' ? 'hand'
    : mark === 'queued' ? 'clock'
    : mark === 'done' ? 'check'
    : 'minus';
  drawIcon(canvas, YUYU_ICON_PATHS.get(icon) ?? SESSION_ICON_PATHS.get(icon) ?? [], color, side);
}

/** The seven static marks share cached images across text and details. */
export function threadRefMarkImage(mark: ThreadRefMark, sidePx: number, palette: ThemePalette): image.PixelMap {
  const side = Math.max(1, Math.round(sidePx));
  const color = markColor(mark, palette);
  const key = `${mark}:${side}:${color}`;
  const known = markImages.get(key);
  if (known !== undefined) return known;
  const pixels = image.createPixelMapSync({
    size: { width: side, height: side },
    pixelFormat: image.PixelMapFormat.RGBA_8888,
    alphaType: image.AlphaType.PREMUL,
    editable: true,
  });
  drawMark(new drawing.Canvas(pixels), mark, argbOf(color), side);
  if (markImages.size >= MARK_CACHE_LIMIT) markImages.clear();
  markImages.set(key, pixels);
  return pixels;
}

// MARK: - Long press

// Shorter than the system's own long press, which starts a selection.
const PRESS_MS = 400;

/**
 * Shows a reference's details when it is held. Spans take no long press, so the text does and
 * tells by the place of the finger; anywhere else the text selects as it always does.
 */
export class ThreadRefPress implements GestureModifier {
  readonly controller: TextController = new TextController();
  ranges: () => ThreadRefRange[] = () => [];
  toPx: (vp: number) => number = (vp: number): number => vp;
  onDetails: (target: ThreadRefTarget) => void = () => {};
  private pressed: ThreadRefTarget | null = null;

  applyGesture(event: UIGestureEvent): void {
    event.addGesture(
      new LongPressGestureHandler({ repeat: false, duration: PRESS_MS })
        .onAction((): void => {
          if (this.pressed !== null) this.onDetails(this.pressed);
        }),
      GesturePriority.PRIORITY,
    );
  }

  judge(info: GestureInfo, event: BaseGestureEvent): GestureJudgeResult {
    if (info.type !== GestureControl.GestureType.LONG_PRESS_GESTURE) return GestureJudgeResult.CONTINUE;
    const finger = event.fingerList[0];
    const target = finger === undefined ? null : this.targetAt(this.toPx(finger.localX), this.toPx(finger.localY));
    if (info.isSystemGesture) return target === null ? GestureJudgeResult.CONTINUE : GestureJudgeResult.REJECT;
    this.pressed = target;
    return target === null ? GestureJudgeResult.REJECT : GestureJudgeResult.CONTINUE;
  }

  private targetAt(x: number, y: number): ThreadRefTarget | null {
    const layout = this.controller.getLayoutManager();
    for (const range of this.ranges()) {
      const boxes = layout.getRectsForRange(
        { start: range.start, end: range.end }, text.RectWidthStyle.TIGHT, text.RectHeightStyle.MAX);
      for (const box of boxes) {
        if (x >= box.rect.left && x <= box.rect.right && y >= box.rect.top && y <= box.rect.bottom) return range.target;
      }
    }
    return null;
  }
}

/** For a text without references: no gesture of its own. */
class NoPress implements GestureModifier {
  applyGesture(_event: UIGestureEvent): void {}
}

export const NO_THREAD_REF_PRESS: GestureModifier = new NoPress();

// MARK: - Details

/** What a long press on a reference shows: all that its line leaves out. */
@Component
export struct ThreadRefDetailsSheet {
  @ObjectLink store: AppStore;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private systemReduceMotion: boolean = false;
  @Prop target: ThreadRefTarget;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  directory?: ThreadRefDirectory;
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  private record(): ThreadRefRecord | null {
    // Read here so that the sheet follows the lists while it is up.
    this.directory?.syncLists(this.store, this.threadHostId(), this.language);
    return this.directory?.find(this.target) ?? null;
  }

  private threadHostId(): string {
    return (this.store.activeSessionId ?? '').split('/')[0];
  }

  private mark(): ThreadRefMark {
    const record = this.record();
    return record === null ? 'idle' : threadRefMark(record);
  }

  private title(): string {
    const record = this.record();
    return record === null ? threadRefStrings(this.language).noLongerListed : (this.directory?.titleOf(record) ?? '');
  }

  private statusLine(): string {
    const record = this.record();
    if (record === null || this.directory === undefined) return '';
    const s = threadRefStrings(this.language);
    const parts: string[] = [this.directory.statusOf(record)];
    if (this.directory.isArchived(record)) parts.push(s.archived);
    if (!this.directory.isOnline(record)) parts.push(s.computerOffline);
    return parts.join(' · ');
  }

  private placeLine(): string {
    const record = this.record();
    if (record === null || this.directory === undefined) return '';
    const session = record.session;
    const request = record.request;
    let project = '';
    if (session?.scratch === true) project = threadRefStrings(this.language).noProject;
    else if (session === undefined && request?.workspace === true) project = botStrings(this.language).botWorkspace;
    else {
      const path = session?.projectPath ?? request?.projectPath ?? '';
      project = this.store.projectFor(record.hostId, path)?.name ?? session?.projectName ?? request?.projectName ?? '';
    }
    const botId = request?.botId ?? session?.bot?.botId ?? '';
    let botHost = '';
    if (request !== undefined) {
      botHost = this.store.hasPairedHost(request.hostId) ? request.hostId : '';
    } else if (session?.bot !== undefined) {
      const resolved = this.store.resolveBotHomeHost(record.hostId, session.bot);
      botHost = this.store.hasPairedHost(resolved) ? resolved : '';
    }
    const bot = botId.length > 0
      ? ((botHost.length > 0 ? this.store.botById(botHost, botId)?.name : undefined) ?? session?.bot?.botName ?? '')
      : '';
    return [project, bot, this.directory.hostNameOf(record)]
      .filter((part: string): boolean => part.length > 0).join(' · ');
  }

  private agentId(): string {
    const record = this.record();
    return record?.session?.agentId ?? record?.request?.agentId ?? '';
  }

  private agentLine(): string {
    const record = this.record();
    if (record === null) return '';
    const agentId = this.agentId();
    const modelId = record.session?.model || record.request?.model || '';
    const model = this.store.formatModelChoiceLabel(record.hostId, agentId, modelId) ?? modelId;
    const origin = modelId.length > 0 ? this.store.modelWordsFor(record.hostId, agentId, modelId) : undefined;
    const modelText = origin !== undefined && (origin.upstream.length > 0 || origin.source.length > 0)
      ? this.store.modelLineFor(record.hostId, agentId, modelId) : model;
    return [this.store.agentNameForHost(record.hostId, agentId), modelText]
      .filter((part: string): boolean => part.length > 0).join(' · ');
  }

  private copyId(): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.target.id);
      void pasteboard.getSystemPasteboard().setData(data).then((): void => {
        showAppToast(threadRefStrings(this.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
    this.onClose();
  }

  private fontOf(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  build() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.record() !== null) {
          Row({ space: 7 }) {
            if (this.mark() === 'running') {
              TurnDots({
                phase: 'chase',
                color: this.palette.fox,
                dotGridSize: this.getUIContext().px2vp(this.getUIContext().fp2px(this.fontOf(14))),
                reduceMotion: this.store.reduceMotion || this.systemReduceMotion,
              })
                .accessibilityLevel('no-hide-descendants');
            } else {
              Image(threadRefMarkImage(this.mark(), this.getUIContext().fp2px(this.fontOf(14)), this.palette))
                .width(`${this.fontOf(14)}fp`)
                .height(`${this.fontOf(14)}fp`)
                .draggable(false)
                .accessibilityLevel('no');
            }
            Text(this.statusLine())
              .fontSize(this.fontOf(13))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }

        Text(this.title())
          .fontSize(this.fontOf(17))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .width('100%');

        if (this.placeLine().length > 0) {
          Text(this.placeLine())
            .fontSize(this.fontOf(13))
            .fontColor(this.palette.ink2)
            .width('100%');
        }

        if (this.agentLine().length > 0) {
          Row({ space: 7 }) {
            if (agentMarkMedia(this.agentId(), this.isDark) !== null) {
              Image(agentMarkMedia(this.agentId(), this.isDark) as Resource)
                .width(`${this.fontOf(14)}fp`)
                .height(`${this.fontOf(14)}fp`)
                .objectFit(ImageFit.Contain)
                .draggable(false)
                .accessibilityLevel('no');
            }
            Text(this.agentLine())
              .fontSize(this.fontOf(13))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }

        Row({ space: 8 }) {
          Text(this.target.id)
            .fontSize(this.fontOf(12))
            .fontFamily(themeCodeFontFamily())
            .fontColor(this.palette.ink3)
            .wordBreak(WordBreak.BREAK_ALL)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'copy', iconSize: 16, tint: this.palette.ink3 });
          }
          .width(40)
          .height(40)
          .accessibilityGroup(true)
          .accessibilityText(threadRefStrings(this.language).copyId)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.copyId());
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.record() !== null) {
          Button(threadRefStrings(this.language).open)
            .width('100%')
            .fontSize(this.fontOf(15))
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.inkFill)
            .constraintSize({ minHeight: 44 })
            .onClick((): void => this.onOpen());
        }
      }
      .width('100%')
      .padding({ left: 22, right: 22, top: 26, bottom: 28 })
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.None);
  }
}
