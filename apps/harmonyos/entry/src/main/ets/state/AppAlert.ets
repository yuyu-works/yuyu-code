import type { UIContext } from '@kit.ArkUI';
import { backSteps } from './BackSteps';
import { securityLock } from './SecurityLockStore';

// Native button events can outlive the page, or arrive after a complete lock and unlock.
// Rebuild the question from live data, never reuse a button from the previous dialog.
export function showAppAlert(
  context: UIContext,
  options: AlertDialogParamWithButtons,
  current: () => boolean,
  askAgain: () => void,
): void {
  const count = securityLock.lockCount;
  const confirm = options.secondaryButton.action;
  const cancel = options.cancel ?? options.primaryButton.action;
  let finished = false;
  const dismiss = (): void => {
    if (finished) return;
    finished = true;
    cancel();
  };
  // The native alert follows the system theme even when the app uses a different one.
  options.primaryButton.fontColor = undefined;
  options.primaryButton.action = dismiss;
  options.cancel = dismiss;
  options.secondaryButton.action = (): void => {
    if (finished) return;
    if (securityLock.snapshot().locked || !current()) {
      dismiss();
      return;
    }
    finished = true;
    if (count !== securityLock.lockCount) {
      askAgain();
      return;
    }
    confirm();
  };
  try {
    backSteps.notifyCover();
    context.showAlertDialog(options);
  } catch {
    dismiss();
  }
}
