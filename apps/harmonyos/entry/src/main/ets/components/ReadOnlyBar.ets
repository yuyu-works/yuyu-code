// In the composer's place where a conversation is only there to read: why, and the way back.

import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { glassEdge, glassOptions } from './GlassParts';
import { WorkflowButton } from './WorkflowCardParts';

@Component
export struct ReadOnlyBar {
  @StorageProp(BOTTOM_INSET_KEY) private bottomInset: number = 0;
  @Prop message: string = '';
  @Prop action: string = '';
  @Prop busy: boolean = false;
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  onTap: () => void = () => {};

  build() {
    Row({ space: 12 }) {
      Text(this.message)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .lineHeight(scaledFont(20, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
      WorkflowButton({
        label: this.action, primary: true, fill: false, busy: this.busy, usable: this.usable, palette: this.palette,
        textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion, onTap: (): void => this.onTap(),
      });
    }
    .constraintSize({ minHeight: 62 })
    .padding({ left: 18, right: 10, top: 8, bottom: 8 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(22)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
    .border(glassEdge(this.palette, this.isDark))
    .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#16000000', offsetY: 4 })
    .margin({ left: 12, right: 12, top: 4, bottom: Math.max(12, this.bottomInset + 2) });
  }
}
