import { image } from '@kit.ImageKit';
import { text } from '@kit.ArkGraphics2D';
import { SYSTEM_FONT_SCALE_KEY, SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import { LIGHT_PALETTE } from '../theme/Palette';
import type { ThreadRefPress } from './ThreadRefViews';
import { TurnDots } from './TurnDots';

// ImageSpan supplies the size and margins. All running marks can share one clear pixel.
let placeholder: image.PixelMap | undefined;

export function runningMarkPlaceholder(): image.PixelMap {
  if (placeholder === undefined) {
    placeholder = image.createPixelMapSync(new ArrayBuffer(4), {
      size: { width: 1, height: 1 },
      pixelFormat: image.PixelMapFormat.RGBA_8888,
      alphaType: image.AlphaType.PREMUL,
    });
  }
  return placeholder;
}

interface MarkPosition {
  x: number;
  y: number;
}

/** Only a text with running references needs a layer above its selectable spans. */
@Component
export struct RunningThreadRefs {
  press?: ThreadRefPress;
  @Prop color: string = LIGHT_PALETTE.fox;
  @Prop sizeFp: number = 15;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private systemReduceMotion: boolean = false;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) private systemFontScale: number = 1;
  @BuilderParam content: () => void = this.emptyContent;
  @State private marks: MarkPosition[] = [];

  @Builder
  private emptyContent() {}

  private side(): number {
    const ui = this.getUIContext();
    return ui.px2vp(ui.fp2px(this.sizeFp));
  }

  private placeMarks(): void {
    if (this.press === undefined) {
      this.marks = [];
      return;
    }
    const layout = this.press.controller.getLayoutManager();
    const ui = this.getUIContext();
    const marks: MarkPosition[] = [];
    for (const range of this.press.ranges()) {
      if (range.mark !== 'running') continue;
      const box = layout.getRectsForRange({ start: range.start, end: range.start + 1 },
        text.RectWidthStyle.TIGHT, text.RectHeightStyle.TIGHT)[0];
      if (box === undefined) continue;
      // ImageSpan has margins above and to the right. Its bottom left stays on the image.
      marks.push({ x: ui.px2vp(box.rect.left), y: ui.px2vp(box.rect.bottom) - this.side() });
    }
    this.marks = marks;
  }

  build() {
    // Recreate the layout hook even when the new font fits in the old bounds.
    ForEach([this.systemFontScale], (_scale: number) => {
      Stack({ alignContent: Alignment.TopStart }) {
        this.content();
        ForEach(this.marks, (mark: MarkPosition) => {
          TurnDots({
            phase: 'chase',
            color: this.color,
            dotGridSize: this.side(),
            reduceMotion: this.reduceMotion || this.systemReduceMotion,
          })
            .position({ x: mark.x, y: mark.y })
            .hitTestBehavior(HitTestMode.BLOCK_DESCENDANTS)
            .accessibilityLevel('no-hide-descendants');
        });
      }
      .onSizeChange((): void => this.placeMarks());
    });
  }
}
