// Reusable dark pill toast overlay ported 1:1 from Kettu for iOS ToastView.swift.
// Supports an optional leading icon, message text, optional action/Undo button, and auto-dismissal.

import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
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

let toastSeq: number = 1;
let activeToastAction: (() => void) | undefined = undefined;
let activeToastTimer: number = -1;

export function emptyAppToast(): AppToastPayload {
  return EMPTY_TOAST;
}

/** Shows a global dark-pill toast lifted above the bottom bar, with an optional action/Undo button. */
export function showAppToast(
  message: string,
  actionLabel: string = '',
  onAction?: () => void,
  icon: string = '',
  seconds: number = 4,
): void {
  clearTimeout(activeToastTimer);
  const id = ++toastSeq;
  activeToastAction = onAction;
  const payload: AppToastPayload = {
    id,
    message,
    icon,
    actionLabel,
    seconds: Math.max(1.5, seconds),
  };
  AppStorage.setOrCreate<AppToastPayload>(APP_TOAST_KEY, payload);
  activeToastTimer = setTimeout((): void => {
    const current = AppStorage.get<AppToastPayload>(APP_TOAST_KEY);
    if (current !== undefined && current.id === id) {
      dismissAppToast();
    }
  }, Math.round(payload.seconds * 1000));
}

/** Says why the computer refused or failed a request that its page does not wait for. */
export function toastFailure(request: Promise<void>, language: string): void {
  void request.catch((err: Error): void => showAppToast(rpcFailureWords(err, language)));
}

export function runAppToastAction(): void {
  const fn = activeToastAction;
  dismissAppToast();
  if (fn !== undefined) {
    fn();
  }
}

export function dismissAppToast(): void {
  clearTimeout(activeToastTimer);
  activeToastTimer = -1;
  activeToastAction = undefined;
  AppStorage.setOrCreate<AppToastPayload>(APP_TOAST_KEY, EMPTY_TOAST);
}

@Component
export struct ToastOverlay {
  @StorageLink(APP_TOAST_KEY) toast: AppToastPayload = emptyAppToast();
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop bottomOffset: number = 90;

  build() {
    if (this.toast.id > 0 && this.toast.message.length > 0) {
      Row({ space: 9 }) {
        if (this.toast.icon.length > 0) {
          YuyuIcon({ icon: this.toast.icon, iconSize: 17, tint: this.palette.toastInk });
        }
        Text(this.toast.message)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontColor(this.palette.toastInk)
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
        if (this.toast.actionLabel.length > 0) {
          Button(this.toast.actionLabel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(Color.Transparent)
            .constraintSize({ minHeight: 40 })
            .padding({ left: 8, right: 4 })
            .onClick((): void => runAppToastAction());
        }
      }
      .alignItems(VerticalAlign.Center)
      .constraintSize({ minHeight: 44, maxWidth: '88%' })
      .padding({ left: 16, right: this.toast.actionLabel.length > 0 ? 12 : 16, top: 6, bottom: 6 })
      .backgroundColor(this.palette.toast)
      .borderRadius(999)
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
