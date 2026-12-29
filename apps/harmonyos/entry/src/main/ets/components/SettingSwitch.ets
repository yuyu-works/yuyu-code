// A switch whose flip is saved by its owner. The flip shows at once; when saving it fails, it goes back to what is
// really on and the reason is shown. Moving with the data never counts as a flip.

import { friendlyErrorWords } from '../state/ErrorWords';
import { SwitchHold } from '../state/SwitchHold';
import { currentAppToastLanguage, showAppToast } from './ToastOverlay';

/** What saving a flip gives back: nothing when it is done or asked about elsewhere, `false` when it failed. */
export type SwitchSaving = void | Promise<boolean> | Promise<Object | undefined | void>;

/** Long enough for the switch to be drawn as flipped, so that drawing it back moves it. */
const ASIDE_MS: number = 120;
/** How long the data may take to follow a save that went through. */
const FOLLOW_MS: number = 1200;

@Component
export struct SettingSwitch {
  /** What is really on, read from the state itself: what a `@Builder` was given stays as it was. */
  @Prop @Watch('follow') on: boolean = false;
  @Prop usable: boolean = true;
  @Prop onColor: string = '';
  @Prop track: string = '';
  @Prop language: string = '';
  /** Saves a flip. A rejected promise is shown to the person here. */
  onSet: (next: boolean) => SwitchSaving = (): void => {};
  @State private shown: boolean = false;
  @State private saving: boolean = false;
  private hold: SwitchHold = new SwitchHold();
  private releaseTimer: number = -1;

  aboutToAppear(): void {
    this.shown = this.on;
  }

  aboutToDisappear(): void {
    if (this.releaseTimer !== -1) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = -1;
    }
  }

  follow(): void {
    this.hold.follow(this.on);
    this.shown = this.hold.shows(this.on);
  }

  private flip(next: boolean): void {
    if (this.saving) return;
    const round = this.hold.flip(next, this.on);
    if (round === 0) return;
    this.shown = next;
    const saving = this.onSet(next);
    if (!(saving instanceof Promise)) {
      this.letGo(round, ASIDE_MS, false);
      return;
    }
    this.saving = true;
    saving.then((saved: boolean | Object | undefined | void): void => {
      const failed = saved === false;
      this.letGo(round, failed ? ASIDE_MS : FOLLOW_MS, failed);
    }).catch((error: Error): void => {
      const lang = this.language.length > 0 ? this.language : currentAppToastLanguage();
      showAppToast(friendlyErrorWords(error, lang), '', undefined, 'alert');
      this.letGo(round, ASIDE_MS, true);
    });
  }

  private letGo(round: number, delay: number, unlockAfterDelay: boolean): void {
    if (!unlockAfterDelay) this.saving = false;
    if (this.releaseTimer !== -1) clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout((): void => {
      this.releaseTimer = -1;
      this.hold.over(round);
      this.shown = this.hold.shows(this.on);
      if (unlockAfterDelay) this.saving = false;
    }, delay);
  }

  build() {
    Toggle({ type: ToggleType.Switch, isOn: this.shown })
      .selectedColor(this.onColor)
      .switchPointColor('#FFFFFF')
      .enabled(this.usable && !this.saving)
      .onChange((next: boolean): void => this.flip(next));
  }
}
