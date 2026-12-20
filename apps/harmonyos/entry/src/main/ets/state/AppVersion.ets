
import { bundleManager } from '@kit.AbilityKit';

export const FALLBACK_APP_VERSION: string = '0.1.21';
export const FALLBACK_APP_VERSION_CODE: number = 23;

export interface AppBundleVersion {
  versionName: string;
  versionCode: number;
}

let cachedBundleVersion: AppBundleVersion | null = null;

export function readAppBundleVersion(): AppBundleVersion {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
    const name = info.versionName;
    const code = info.versionCode;
    const hasLiveName = name !== undefined && name.length > 0;
    const hasLiveCode = typeof code === 'number' && code > 0;
    const resolved: AppBundleVersion = {
      versionName: hasLiveName ? name : FALLBACK_APP_VERSION,
      versionCode: hasLiveCode ? code : FALLBACK_APP_VERSION_CODE,
    };
    if (hasLiveName) {
      cachedBundleVersion = resolved;
    }
    return resolved;
  } catch {
    return {
      versionName: FALLBACK_APP_VERSION,
      versionCode: FALLBACK_APP_VERSION_CODE,
    };
  }
}

export function getAppBundleVersion(): AppBundleVersion {
  if (cachedBundleVersion !== null) {
    return cachedBundleVersion;
  }
  return readAppBundleVersion();
}

export function getAppVersionName(): string {
  return getAppBundleVersion().versionName;
}

export function getAppVersionCode(): number {
  return getAppBundleVersion().versionCode;
}
