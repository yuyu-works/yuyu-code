// Reusable dark pill toast overlay ported 1:1 from Kettu for iOS ToastView.swift.
// Supports an optional leading icon, message text, optional action/Undo button, and auto-dismissal.

import { LengthMetrics } from '@kit.ArkUI';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { friendlyToastErrorWords } from '../state/ErrorWords';
import { YuyuIcon } from './YuyuIcon';

export const APP_TOAST_KEY: string = 'kettu.appToast';

export interface AppToastPayload {
  id: number;
  message: string;
  icon: string;
  actionLabel: string;
  seconds: number;
}

const EMPTY_TOAST: AppToastPayload = {
  id: 0,
  message: '',
  icon: '',
  actionLabel: '',
  seconds: 4,
};

interface OngoingToast {
  payload: AppToastPayload;
  action?: () => void;
}

// A page can own one ongoing activity below the ordinary, timed messages.
// Its owner dismisses it on completion or departure, even while hidden.
let ongoing: OngoingToast | undefined;
let toastSeq: number = 1;
let activeToastAction: (() => void) | undefined = undefined;
let activeToastTimer: number = -1;
let activeToastLanguage: string = 'en';

export function setAppToastLanguage(language: string): void {
  activeToastLanguage = language;
}

export function currentAppToastLanguage(): string {
  return activeToastLanguage;
}

export function emptyAppToast(): AppToastPayload {
  return EMPTY_TOAST;
}

/**
 * Shows a global dark-pill toast lifted above the bottom bar, with an optional action/Undo button.
 * Returns its number, to take this one away with `dismissAppToast`.
 */
export function showAppToast(
  message: string,
  actionLabel: string = '',
  onAction?: () => void,
  icon: string = '',
  seconds: number = 4,
  persistent: boolean = false,
): number {
  const id = ++toastSeq;
  const formatted = message.trim().length > 0 ? friendlyToastErrorWords(message, activeToastLanguage) : '';
  const payload: AppToastPayload = {
    id,
    message: formatted,
    icon,
    actionLabel,
    seconds: Math.max(1.5, seconds),
  };
  if (persistent) {
    ongoing = { payload, action: onAction };
    if (activeToastTimer !== -1) return id;
  } else {
    clearTimeout(activeToastTimer);
    activeToastTimer = setTimeout((): void => dismissAppToast(id), Math.round(payload.seconds * 1000));
  }
  activeToastAction = onAction;
  AppStorage.setOrCreate<AppToastPayload>(APP_TOAST_KEY, payload);
  return id;
}

/** Says why the computer refused or failed a request that its page does not wait for. */
export function toastFailure(request: Promise<void>, language: string): void {
  void request.catch((err: Error): void => { showAppToast(rpcFailureWords(err, language)); });
}

export function runAppToastAction(): void {
  const fn = activeToastAction;
  dismissAppToast();
  if (fn !== undefined) {
    fn();
  }
}

/** Takes the toast away, or only the one numbered `id`: another may have taken its place. */
export function dismissAppToast(id?: number): void {
  const visible = AppStorage.get<AppToastPayload>(APP_TOAST_KEY)?.id;
  if (ongoing && ongoing.payload.id === (id ?? visible)) ongoing = undefined;
  if (id !== undefined && visible !== id) return;
  clearTimeout(activeToastTimer);
  activeToastTimer = -1;
  activeToastAction = ongoing?.action;
  AppStorage.setOrCreate<AppToastPayload>(APP_TOAST_KEY, ongoing?.payload ?? EMPTY_TOAST);
}

@Component
export struct ToastOverlay {
  @StorageLink(APP_TOAST_KEY) toast: AppToastPayload = emptyAppToast();
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop bottomOffset: number = 90;
  @Prop @Watch('onLanguageChanged') language: string = 'en';

  aboutToAppear(): void {
    setAppToastLanguage(this.language);
  }

  private onLanguageChanged(): void {
    setAppToastLanguage(this.language);
  }

  build() {
    if (this.toast.id > 0 && this.toast.message.length > 0) {
      // In a Row a long message pushes the button out of the toast.
      Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(9) } }) {
        if (this.toast.icon.length > 0) {
          YuyuIcon({ icon: this.toast.icon, iconSize: 17, tint: this.palette.toastInk })
            .flexShrink(0);
        }
        Text(this.toast.message)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontColor(this.palette.toastInk)
          .maxLines(6)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({
            maxWidth: this.toast.actionLabel.length > 0
              ? '62%'
              : (this.toast.icon.length > 0 ? '76%' : '84%'),
          })
          .flexShrink(1);
        if (this.toast.actionLabel.length > 0) {
          Button(this.toast.actionLabel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(Color.Transparent)
            .constraintSize({ minHeight: 40 })
            .padding({ left: 8, right: 4 })
            .flexShrink(0)
            .onClick((): void => runAppToastAction());
        }
      }
      .width('auto')
      .constraintSize({ minHeight: 44, maxWidth: '92%' })
      .padding({ left: 16, right: this.toast.actionLabel.length > 0 ? 12 : 18, top: 10, bottom: 10 })
      .backgroundColor(this.palette.toast)
      .borderRadius(22)
      .shadow({ radius: 18, color: '#660A1018', offsetY: 10 })
      .margin({ bottom: this.bottomOffset })
      .onClick((): void => {
        if (this.toast.actionLabel.length === 0) {
          dismissAppToast();
        }
      });
    }
  }
}
