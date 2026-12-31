// The sound of each kind of notification on this device, under Settings > Notifications.

import { LengthMetrics } from '@kit.ArkUI';
import { NOTIFICATION_SOUND_CHOICES, NOTIFICATION_SOUND_SCENARIOS, notificationSoundPlan } from '@yuyu/kit';
import type { NotificationSoundChoice, NotificationSoundPlan, NotificationSoundScenario } from '@yuyu/kit';
import { notificationController } from '../state/NotificationController';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { themeSoundPlayer } from '../theme/ThemeSoundPlayer';
import { scaledFont } from '../theme/Typography';
import { notificationAccessWords, soundChoiceText, soundPreviewText, soundScenarioText } from '../yuyu/YuyuSoundText';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct NotificationSoundRows {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  /** Counts the choices made here, so the rows show them. */
  @State changes: number = 0;

  @Prop allowReset: boolean = false;
  guard: () => () => boolean = () => (): boolean => false;
  @State private confirming: boolean = false;
  @State private failure: 'none' | 'expired' | 'failed' = 'none';
  private current: () => boolean = (): boolean => false;

  aboutToDisappear(): void {
    this.confirming = false;
    this.current = (): boolean => false;
  }

  private custom(): boolean {
    return this.changes >= 0 && NOTIFICATION_SOUND_SCENARIOS.some(s => notificationController.soundChoice(s) !== 'auto');
  }

  private restore(): void {
    if (!this.allowReset || !this.confirming) return;
    this.confirming = false;
    if (!this.current()) {
      this.failure = 'expired';
      return;
    }
    this.failure = notificationController.resetSoundChoices() ? 'none' : 'failed';
    this.changes++;
  }

  private plan(scenario: NotificationSoundScenario): NotificationSoundPlan {
    return notificationSoundPlan(notificationController.soundChoice(scenario), themeSoundPlayer.hasSound(scenario));
  }

  /** Only a tone this app can play itself has a preview. */
  private canPreview(scenario: NotificationSoundScenario): boolean {
    const plan = this.plan(scenario);
    return this.changes >= 0 && plan.source !== 'system' && !plan.silent;
  }

  private chosenText(scenario: NotificationSoundScenario): string {
    return this.changes >= 0
      ? soundChoiceText(notificationController.soundChoice(scenario), themeSoundPlayer.hasSound(scenario), this.language)
      : '';
  }

  private choose(scenario: NotificationSoundScenario, choice: NotificationSoundChoice): void {
    this.confirming = false;
    this.failure = 'none';
    notificationController.setSoundChoice(scenario, choice);
    this.changes++;
    notificationController.previewSound(scenario);
  }

  private menu(scenario: NotificationSoundScenario): MenuElement[] {
    const themed = themeSoundPlayer.hasSound(scenario);
    // Without a theme's sound the first choice is the system's own, so that is not listed twice.
    return NOTIFICATION_SOUND_CHOICES
      .filter((choice: NotificationSoundChoice): boolean => themed || choice !== 'system')
      .map((choice: NotificationSoundChoice): MenuElement => {
        const item: MenuElement = {
          value: soundChoiceText(choice, themed, this.language),
          action: (): void => this.choose(scenario, choice),
        };
        return item;
      });
  }

  private icon(scenario: NotificationSoundScenario): string {
    switch (scenario) {
      case 'approval': return 'hand';
      case 'turnEnded': return 'check-circle';
      case 'error': return 'alert';
      case 'bot': return 'bot';
      default: return 'routines';
    }
  }

  build() {
    Column() {
      ForEach(Array.from(NOTIFICATION_SOUND_SCENARIOS), (scenario: NotificationSoundScenario, index: number) => {
        if (index > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 50 });
        }
        Row({ space: 12 }) {
          Stack() {
            YuyuIcon({ icon: this.icon(scenario), iconSize: 20, tint: this.palette.iconInk });
          }
          .width(24);
          Flex({ wrap: this.textSizeIndex > 2 ? FlexWrap.Wrap : FlexWrap.NoWrap,
            justifyContent: FlexAlign.End, alignItems: ItemAlign.Center,
            space: { main: LengthMetrics.vp(12), cross: LengthMetrics.vp(6) } }) {
            // Reserve room for the title in the same units as its font. Move both controls together.
            Column({ space: 2 }) {
              Text(soundScenarioText(scenario, this.language).title)
                .fontSize(scaledFont(16, this.textSizeIndex))
                .fontColor(this.palette.ink);
              Text(soundScenarioText(scenario, this.language).note)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .width(`${scaledFont(this.language === 'en' ? 116 : 96, this.textSizeIndex)}fp`)
            .constraintSize({ maxWidth: '100%' })
            .flexGrow(1)
            .flexShrink(this.textSizeIndex > 2 ? 0 : 1);
            Row({ space: 12 }) {
              Row({ space: 4 }) {
                Text(this.chosenText(scenario))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
                YuyuIcon({ icon: 'chevron-down', iconSize: 13, tint: this.palette.ink3 });
              }
              .constraintSize({ minHeight: 32 })
              .bindMenu(this.menu(scenario));
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({
                  icon: 'play', iconSize: 13, tint: this.canPreview(scenario) ? this.palette.ink2 : this.palette.faint,
                });
              }
              .width(32)
              .height(32)
              .borderRadius(16)
              .backgroundColor(this.palette.subtle)
              .enabled(this.canPreview(scenario))
              .accessibilityText(soundPreviewText(soundScenarioText(scenario, this.language).title, this.language))
              .onClick((): void => notificationController.previewSound(scenario));
            }
            .flexShrink(0);
          }
          .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .alignItems(VerticalAlign.Center);
      }, (scenario: NotificationSoundScenario): string => scenario);
      if (this.allowReset && this.custom()) {
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5)
        if (this.confirming) {
          Text(notificationAccessWords(this.language).resetQuestion)
            .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink)
            .padding({ top: 12, left: 14, right: 14 })
          Row({ space: 10 }) {
            Button(notificationAccessWords(this.language).cancel)
              .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
              .onClick((): void => { this.confirming = false; })
            Button(notificationAccessWords(this.language).confirm)
              .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
              .onClick((): void => this.restore())
          }.padding(10)
        } else {
          Button(notificationAccessWords(this.language).reset)
            .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.control)
            .backgroundColor(Color.Transparent).constraintSize({ minHeight: 44 })
            .onClick((): void => {
              this.current = this.guard();
              this.confirming = this.current();
              this.failure = this.confirming ? 'none' : 'expired';
            })
        }
        if (this.failure === 'expired') {
          Text(this.language === 'zh-CN' ? '本次确认已失效，请重新确认。' :
            'This confirmation expired. Please confirm again.').fontColor(this.palette.dangerStrong)
        } else if (this.failure === 'failed') {
          Text(notificationAccessWords(this.language).resetFailed).fontColor(this.palette.dangerStrong)
        }
      }
    }
    .width('100%');
  }
}
