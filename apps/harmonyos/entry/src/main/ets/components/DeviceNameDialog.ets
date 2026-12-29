import type { AppStore } from '../state/AppStore';
import { resolveEffectiveDeviceName } from '../state/DeviceNameModel';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont, YuyuType } from '../theme/Typography';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { Scrim } from './Scrim';

@Component
export struct DeviceNameDialog {
  @ObjectLink store: AppStore;
  @Prop strings: YuyuStrings;
  @Prop palette: ThemePalette;
  current?: () => boolean;
  onClose: () => void = () => {};
  onSaved: () => void = () => {};
  @State private deviceNameDraft: string = '';
  @State private expired: boolean = false;
  private lastSave: number = 0;

  aboutToAppear(): void {
    this.deviceNameDraft = resolveEffectiveDeviceName(this.store.chosenDeviceName, this.store.defaultDeviceName());
  }

  private save(): void {
    if (this.current && !this.current()) {
      this.expired = true;
      return;
    }
    if (Date.now() - this.lastSave < 400) return;
    this.lastSave = Date.now();
    try {
      this.store.setChosenDeviceName(this.deviceNameDraft);
    } catch {
      this.store.showToast(yuyuUiCopy(this.strings.language).saveFailed, '', undefined, 'alert');
      return;
    }
    this.onClose();
    this.onSaved();
  }

  build() {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          this.onClose();
        } });
      Column({ space: 10 }) {
        Text(this.strings.deviceNameDialogTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
        Text(this.strings.deviceNameDialogHint)
          .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
          .lineHeight(scaledFont(YuyuType.facts.lineHeight, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
        TextInput({ placeholder: this.store.defaultDeviceName(), text: this.deviceNameDraft })
          .width('100%')
          .height(44)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .border({ width: 0.5, color: this.palette.line })
          .padding({ left: 12, right: 12 })
          .maxLength(64)
          .margin({ top: 4 })
          .onChange((val: string) => {
            this.deviceNameDraft = val;
          });
        if (this.expired) {
          Text(this.strings.language === 'zh-CN' ? '本次改名已失效，请取消后重新打开。' :
            'This edit expired. Cancel and reopen the name dialog.')
            .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong)
            .width('100%');
        }
        Row() {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 16, right: 16, top: 10, bottom: 10 })
            .onClick(() => {
              this.onClose();
            });
          Text(this.strings.actionSave)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 16, right: 4, top: 10, bottom: 10 })
            .onClick(() => {
              this.save();
            });
        }
        .width('100%')
        .margin({ top: 8 });
      }
      .width('86%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 20, right: 20, top: 20, bottom: 12 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {
        // Swallow taps so they never reach the scrim dismiss layer.
      });
    }
    .width('100%')
    .height('100%');
  }
}
