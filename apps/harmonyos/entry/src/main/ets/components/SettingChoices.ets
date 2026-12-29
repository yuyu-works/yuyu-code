// One setting of a computer with a few values to pick from. The one marked is what the computer holds, so a pick it
// refuses leaves the mark where it was and shows the reason.

import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { showAppToast } from './ToastOverlay';

export interface SettingChoice {
  value: string;
  label: string;
}

@Component
export struct SettingChoices {
  @Prop choices: SettingChoice[] = [];
  @Prop value: string = '';
  @Prop palette: ThemePalette;
  @Prop textStep: number = 2;
  /** Saves a pick, when it is one to save. */
  onPick: (value: string) => Promise<void> | void = (): void => {};
  @State private saving: boolean = false;

  private async pick(value: string): Promise<void> {
    if (this.saving || value === this.value) return;
    this.saving = true;
    try {
      await this.onPick(value);
    } catch (error) {
      showAppToast((error as Error).message, '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  build() {
    Flex({ wrap: FlexWrap.Wrap }) {
      ForEach(this.choices, (choice: SettingChoice) => {
        Button(choice.label)
          .constraintSize({ minHeight: 32 }).padding({ left: 12, right: 12, top: 5, bottom: 5 }).borderRadius(16)
          .margin({ right: 6, bottom: 6 })
          .fontSize(scaledFont(13, this.textStep))
          .fontColor(this.value === choice.value ? this.palette.onFill : this.palette.ink2)
          .backgroundColor(this.value === choice.value ? this.palette.control : this.palette.subtle)
          .enabled(!this.saving)
          .onClick((): void => { void this.pick(choice.value); });
      }, (choice: SettingChoice): string => `${choice.value}:${choice.label}`);
    }
    .width('100%');
  }
}
