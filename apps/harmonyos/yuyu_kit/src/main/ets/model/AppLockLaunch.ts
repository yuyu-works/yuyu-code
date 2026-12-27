export type StoredAppLock = boolean | 'missing' | 'failed';

export interface AppLockLaunch {
  enabled: boolean;
  locked: boolean;
  readFailed: boolean;
}

// A failed read gets a retry screen before the device credential fallback.
// Keep privacy active for the whole session, even after a successful fallback.
export function appLockLaunch(saved: StoredAppLock, noDeviceAuth: boolean): AppLockLaunch {
  if (saved === 'failed') return { enabled: true, locked: true, readFailed: true };
  const enabled = saved === true;
  return { enabled, locked: enabled && !noDeviceAuth, readFailed: false };
}
