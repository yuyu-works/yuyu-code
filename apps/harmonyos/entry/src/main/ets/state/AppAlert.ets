import type { UIContext } from '@kit.ArkUI';
import { securityLock } from './SecurityLockStore';

// Native button events and changes to the active window can arrive in the same turn.
export function showAppAlert(context: UIContext, options: AlertDialogParamWithButtons): void {
  const confirm = options.secondaryButton.action;
  options.secondaryButton.action = (): void => {
    if (!securityLock.snapshot().locked) confirm();
  };
  context.showAlertDialog(options);
}
