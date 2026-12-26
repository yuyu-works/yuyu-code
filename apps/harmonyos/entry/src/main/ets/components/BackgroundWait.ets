// The mark of a session that replied and waits on its background tasks: three still dots, not the
// moving grid of one that runs.

import { waitingOnBackgroundText } from '@yuyu/kit';
import type { AppLanguage } from '../theme/Strings';
import type { ThemePalette } from '../theme/Palette';

const DOTS: number[] = [0, 1, 2];

@Component
export struct BackgroundDots {
  @Prop palette: ThemePalette;
  @Prop dotSize: number = 3;

  build() {
    Row({ space: this.dotSize * 0.8 }) {
      ForEach(DOTS, () => {
        Circle()
          .width(this.dotSize)
          .height(this.dotSize)
          .fill(this.palette.fox);
      }, (dot: number): string => `${dot}`);
    }
    .alignItems(VerticalAlign.Center);
  }
}

@Component
export struct BackgroundWait {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSize: number = 12.5;
  /** For a row's end, where the title needs the room. */
  @Prop brief: boolean = false;

  build() {
    Text(this.brief && this.language !== 'zh-CN' ? 'Background tasks' : waitingOnBackgroundText(this.language))
      .fontSize(this.textSize)
      .fontColor(this.palette.ink3)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .flexShrink(1);
  }
}
