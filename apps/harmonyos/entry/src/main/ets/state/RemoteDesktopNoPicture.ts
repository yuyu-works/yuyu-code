import type { DesktopEvent, RemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DisplayInterruption } from './DesktopCaptureClock';

export function desktopSetup(status: DesktopEvent): 'unsupported' | 'install' | 'enable' | 'permission' | undefined {
  if (status.supported !== true) return 'unsupported';
  if (status.installed !== true) return 'install';
  if (status.enabled !== true) return 'enable';
  if (status.permissionsReady !== true) return 'permission';
  return undefined;
}

export function desktopWakePress(event?: RemoteDesktopInputEvent): boolean {
  return event?.kind === 'key' && event.code === 'ShiftLeft' && event.action === 'press' && !event.modifiers?.length;
}

// A queued picture cancels the startup resume. Only a real draw ends the wait after unlock.
export class DesktopPictureDeadline {
  private startupRevision = 0;
  private startup?: ReturnType<typeof setTimeout>;
  private timeout?: ReturnType<typeof setTimeout>;
  private retries: ReturnType<typeof setTimeout>[] = [];
  requestAfterUnlock?: () => void;
  permissionCheck?: DisplayInterruption;

  clearStartup(): void {
    this.startupRevision++;
    clearTimeout(this.startup);
    this.startup = undefined;
  }

  scheduleStartup(resume?: () => void): void {
    this.clearStartup();
    if (!resume || this.requestAfterUnlock) return;
    const revision = this.startupRevision;
    this.startup = setTimeout(() => {
      if (revision !== this.startupRevision) return;
      this.startup = undefined;
      resume();
    }, 2000);
  }

  start(ms: number, expired: () => void, retry?: () => void): void {
    this.timeout = setTimeout(expired, ms);
    if (retry) {
      // A late display confirmation restarts the requests for that screen, never the deadline.
      this.requestAfterUnlock = (): void => {
        this.scheduleRetries(retry);
        retry();
      };
      this.requestAfterUnlock();
    }
  }

  waitForPermissionPicture(check: DisplayInterruption, locked: boolean, retry: () => void, expired: () => void): void {
    this.stop();
    this.permissionCheck = check;
    if (locked) return;
    this.start(15000, expired);
    this.scheduleRetries(retry);
  }

  private scheduleRetries(retry: () => void): void {
    this.retries.forEach(timer => clearTimeout(timer));
    this.retries = [setTimeout(retry, 1500), setTimeout(retry, 4000)];
  }

  stop(): void {
    this.permissionCheck = undefined;
    this.requestAfterUnlock = undefined;
    clearTimeout(this.timeout);
    this.retries.forEach(timer => clearTimeout(timer));
    this.retries = [];
  }
}

// Only a matching recovery can dismiss a notice. An older host may send an unfamiliar code.
export function desktopNoticeAfter(shown: string, code: string, opening: boolean): string {
  switch (code) {
    case 'encoder_fallback': return shown || code;
    case 'display_waiting': return opening && (!shown || shown === 'encoder_fallback') ? code : shown;
    case 'display_ready': return shown === 'display_waiting' || shown === 'capture_failed' ? '' : shown;
    case 'screen_unlocked': return shown === 'screen_locked' || shown === 'display_asleep' ? '' : shown;
    case 'screen_saver_cleared': return shown.startsWith('screen_saver_') ? '' : shown;
    case 'uipi_cleared': return shown === 'uipi_blocked' ? '' : shown;
    case 'permission_lost': case 'no_active_display': case 'display_asleep': case 'capture_failed':
    case 'screen_saver_protected': case 'screen_saver_view_only': case 'screen_saver_active':
    case 'screen_locked': case 'uipi_blocked': return code;
    default: return shown;
  }
}
