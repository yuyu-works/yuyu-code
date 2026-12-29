// The line that floats over a workflow at work, to tell its step something.

import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { glassEdge, glassOptions } from './GlassParts';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct WorkflowNoteBar {
  @Prop text: string = '';
  @Prop placeholder: string = '';
  /** Whom it reaches, for someone who does not see the page around it. */
  @Prop hint: string = '';
  @Prop busy: boolean = false;
  @Prop returnToSend: boolean = false;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  onWriting: (focused: boolean) => void = () => {};
  onEdit: (text: string) => void = () => {};
  onSend: () => void = () => {};

  private ready(): boolean {
    return !this.busy && this.text.trim().length > 0;
  }

  /** Puts a single line in the middle, which the field itself would not. */
  private aboveWords(): number {
    return Math.max(12, (54 - scaledFont(16.5, this.textSizeIndex) * 1.17) / 2);
  }

  build() {
    Column() {
      Row({ space: 10 }) {
        TextArea({ text: this.text, placeholder: this.placeholder })
          .fontSize(scaledFont(16.5, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .placeholderFont({ size: scaledFont(16.5, this.textSizeIndex) })
          .backgroundColor(Color.Transparent)
          .borderRadius(0)
          .padding({ left: 0, right: 0, top: this.aboveWords(), bottom: this.aboveWords() })
          .constraintSize({ minHeight: 54, maxHeight: 150 })
          .layoutWeight(1)
          .enterKeyType(this.returnToSend ? EnterKeyType.Send : EnterKeyType.NEW_LINE)
          .accessibilityDescription(this.hint)
          .onFocus((): void => this.onWriting(true))
          .onBlur((): void => this.onWriting(false))
          .onChange((text: string): void => this.onEdit(text))
          .onSubmit((): void => {
            if (this.returnToSend && this.ready()) this.onSend();
          });
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'send-up', iconSize: 18, tint: this.ready() ? this.palette.onFill : this.palette.faint });
        }
        .width(36)
        .height(36)
        .borderRadius(18)
        .backgroundColor(this.ready() ? this.palette.control : this.palette.subtle)
        .margin({ bottom: 9 })
        .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
        .enabled(this.ready())
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(returnCopy(this.lang).sendNote)
        .onClick((): void => this.onSend());
      }
      .width('100%')
      .alignItems(VerticalAlign.Bottom)
      .padding({ left: 20, right: 9 })
      .borderRadius(27)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
      .border(glassEdge(this.palette, this.isDark))
      .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#16000000', offsetY: 4 });
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 26, bottom: Math.max(12, this.bottomInset + 2) })
    // The page around it still scrolls and takes taps.
    .hitTestBehavior(HitTestMode.Transparent);
  }
}
