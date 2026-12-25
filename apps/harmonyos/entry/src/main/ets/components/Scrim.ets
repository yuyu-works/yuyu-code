import { BackStep } from './BackStep';

/** The dimmed layer under a dialog or a sheet drawn over a page: a tap on it and the system's back both close that. */
@Component
export struct Scrim {
  @Prop tint: string = '#55000000';
  onBack: () => void = () => {};

  build() {
    Stack() {
      BackStep({ over: false, onBack: (): void => this.onBack() });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.tint)
    .onClick((): void => this.onBack());
  }
}
