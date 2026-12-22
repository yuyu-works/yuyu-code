// Slow-connection banner and compact tray pill shown when an awaited host action is
// delayed by a slow link (mirrors Desktop slow-line-pill.tsx, iOS SessionBar/BotChatView,
// and Android SessionTopBar/BotChatScreen).

import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { ConnectionMark } from './ConnectionMark';
import { TurnDots } from './TurnDots';

@Component
export struct SlowConnectionBanner {
  @Prop notice: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;

  build() {
    if (this.notice.length > 0) {
      Row({ space: 8 }) {
        ConnectionMark({ signal: 'reconnecting', palette: this.palette, dotSize: 7 });
        Text(this.notice)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.warning)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        TurnDots({
          phase: 'chase',
          color: this.palette.warning,
          dotGridSize: 12,
          reduceMotion: this.reduceMotion,
        });
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 7, bottom: 7 })
      .backgroundColor(this.palette.warningTint)
      .borderRadius(12)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(VerticalAlign.Center);
    }
  }
}

@Component
export struct SlowConnectionPill {
  @Prop label: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    if (this.label.length > 0) {
      Row({ space: 5 }) {
        ConnectionMark({ signal: 'reconnecting', palette: this.palette, dotSize: 6 });
        Text(this.label)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.warning)
          .maxLines(1);
      }
      .alignItems(VerticalAlign.Center)
      .flexShrink(0);
    }
  }
}
