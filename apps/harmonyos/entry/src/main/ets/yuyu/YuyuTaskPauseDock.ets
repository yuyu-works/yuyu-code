// Body and action controls for a workflow task paused at its round or duration limit.

import type { TaskNeedPause } from '@yuyu/kit';
import { ANSWER_WAIT_OPACITY } from '../components/AnswerSwitch';
import { TurnDots } from '../components/TurnDots';
import { YuyuIcon } from '../components/YuyuIcon';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { taskPauseExtendLabel, taskPauseNotePlaceholder, taskPausedText } from './YuyuTaskStopText';

@Component
export struct YuyuTaskPauseDock {
  @Prop pause: TaskNeedPause | undefined = undefined;
  @Prop noteText: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop hostOnline: boolean = true;
  @Prop busy: boolean = false;
  @Prop answersWait: boolean = false;
  onNoteChange: (val: string) => void = () => {};
  onButtonsMoved: () => void = () => {};
  onSubmit: () => void = () => {};

  build() {
    Column({ space: 10 }) {
      Text(taskPausedText(this.pause, this.lang))
        .fontSize(12.5)
        .lineHeight(18)
        .fontColor(this.palette.ink2);
      if (this.pause !== undefined) {
        TextInput({ text: this.noteText, placeholder: taskPauseNotePlaceholder(this.lang) })
          .fontSize(13.5)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => this.onNoteChange(val));

        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            if (this.busy) {
              TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
            } else {
              YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.onFill });
            }
            Text(taskPauseExtendLabel(this.pause, this.lang))
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.palette.onFill);
          }
        }
        .constraintSize({ minHeight: 38 })
        .padding({ left: 14, right: 14, top: 8, bottom: 8 })
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.palette.control)
        .enabled(this.hostOnline && !this.busy && !this.answersWait)
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
        .onAreaChange((): void => this.onButtonsMoved())
        .onClick((): void => this.onSubmit());
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
