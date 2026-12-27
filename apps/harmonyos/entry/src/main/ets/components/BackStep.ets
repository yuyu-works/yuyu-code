// What makes something a step of going back (state/BackSteps) for as long as it is on screen.

import { backSteps } from '../state/BackSteps';
import { YuyuIcon } from './YuyuIcon';

/** For something that opens over a page without a `Scrim`, which is a step already. */
@Component
export struct BackStep {
  /** Whether it lies over the pages, not inside one. */
  over: boolean = true;
  covers: boolean = true;
  onBack: () => void = () => {};
  private step: number = 0;

  aboutToAppear(): void {
    this.step = backSteps.open((): void => this.onBack(), this.over, this.covers);
  }

  aboutToDisappear(): void {
    backSteps.close(this.step);
  }

  build() {
    Column().width(0).height(0);
  }
}

/** For native sheets and shell overlays that handle back themselves. Read the owner directly
 * as well as watching the rendered value, since completion can arrive before the next render. */
@Component
export struct PanelCover {
  @Prop @Watch('changed') covered: boolean = false;
  current: () => boolean = (): boolean => this.covered;
  private remove?: () => void;

  aboutToAppear(): void {
    this.remove = backSteps.registerPanel(this.current);
    this.changed();
  }

  changed(): void {
    if (this.covered) backSteps.notifyCover();
  }

  aboutToDisappear(): void {
    this.remove?.();
  }

  build() {
    Column().width(0).height(0);
  }
}

/** The arrow of a page that draws its own bar. The system's back does what a tap on it does. */
@Component
export struct BackArrow {
  @Prop icon: string = 'back';
  @Prop iconSize: number = 18;
  @Prop tint: string = '#1F1F1F';
  onBack: () => void = () => {};
  private step: number = 0;

  aboutToAppear(): void {
    this.step = backSteps.open((): void => this.onBack());
  }

  aboutToDisappear(): void {
    backSteps.close(this.step);
  }

  build() {
    YuyuIcon({ icon: this.icon, iconSize: this.iconSize, tint: this.tint });
  }
}
