// A switch for a setting a computer keeps. It moves at once, and goes back with the reason when the
// computer refuses: ArkUI's own Toggle stays where the finger left it, whatever the computer said.

import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { toastFailure } from './ToastOverlay';

@Component
export struct HostSwitch {
  @Prop @Watch('follow') on: boolean = false;
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  /** Its color while on, when that is not the usual one. */
  @Prop tint: string = '';
  /** What a screen reader calls it. */
  @Prop label: string = '';
  /** What the computer says now, read after its answer: `on` only follows on the next frame. */
  current: () => boolean = (): boolean => this.on;
  change: (on: boolean) => Promise<void> = async (): Promise<void> => {};
  @State shown: boolean = false;
  private waiting: number = 0;

  aboutToAppear(): void {
    this.shown = this.on;
  }

  private follow(): void {
    if (this.waiting === 0) this.shown = this.on;
  }

  private async send(on: boolean): Promise<void> {
    this.waiting++;
    try {
      await this.change(on);
    } finally {
      this.waiting--;
      if (this.waiting === 0) this.shown = this.current();
    }
  }

  build() {
    Toggle({ type: ToggleType.Switch, isOn: this.shown })
      .selectedColor(this.tint.length > 0 ? this.tint : this.palette.switchOn)
      .enabled(this.usable)
      .accessibilityText(this.label)
      .onChange((on: boolean): void => {
        // Also called when the switch goes back by itself.
        if (on === this.shown) return;
        this.shown = on;
        toastFailure(this.send(on), this.language);
      });
  }
}
