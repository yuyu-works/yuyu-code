// Read-only enterprise managed policy loader for HarmonyOS.
// Reads ONLY immutable system/MDM bundle metadata packaged at install time (never locally
// writable app preferences, filesDir, or environment overrides). Distinguishes unmanaged
// installs, valid managed policies, and unreadable/corrupted managed configurations (fail-closed).

import { bundleManager } from '@kit.AbilityKit';
import { ManagedDevicePolicy, parseManagedDevicePolicyJson } from '@yuyu/kit';

export type ManagedPolicyLoadKind = 'unmanaged' | 'valid' | 'corrupted';

export interface ManagedPolicyLoadResult {
  kind: ManagedPolicyLoadKind;
  policy: ManagedDevicePolicy | null;
  reason: string;
}

const MANAGED_POLICY_METADATA_KEY: string = 'yuyu.managed_policy';

export function unmanagedPolicyResult(): ManagedPolicyLoadResult {
  return { kind: 'unmanaged', policy: null, reason: '' };
}

export function validManagedPolicyResult(policy: ManagedDevicePolicy): ManagedPolicyLoadResult {
  return { kind: 'valid', policy, reason: '' };
}

export function corruptedManagedPolicyResult(reason: string): ManagedPolicyLoadResult {
  return { kind: 'corrupted', policy: null, reason };
}

/** Resolves the settings entry found in the bundle. An entry without a readable value is damaged, not absent. */
export function resolveManagedPolicyRaw(raw: string | null | undefined): ManagedPolicyLoadResult {
  const trimmed = raw === undefined || raw === null ? '' : raw.trim();
  if (trimmed.length === 0) {
    return corruptedManagedPolicyResult('empty_managed_policy');
  }
  const parsed = parseManagedDevicePolicyJson(trimmed);
  if (parsed === null) {
    return corruptedManagedPolicyResult('invalid_managed_policy');
  }
  return validManagedPolicyResult(parsed);
}

/**
 * Reads read-only enterprise managed policy metadata from the signed application bundle.
 * Never reads from writable app storage or environment variables. Only a bundle that was read and carries
 * no settings entry is unmanaged: a read that fails says nothing about what the company set.
 */
export function readManagedDevicePolicy(): ManagedPolicyLoadResult {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_METADATA |
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
    );
    if (info?.appInfo === undefined || info.appInfo === null) {
      return corruptedManagedPolicyResult('bundle_info_unavailable');
    }
    const metaArray = info.appInfo.metadataArray;
    if (metaArray === undefined || metaArray === null) {
      return unmanagedPolicyResult();
    }
    for (let i = 0; i < metaArray.length; i++) {
      const items = metaArray[i]?.metadata;
      if (items === undefined || items === null) {
        continue;
      }
      for (let j = 0; j < items.length; j++) {
        const entry = items[j];
        if (entry !== undefined && entry.name === MANAGED_POLICY_METADATA_KEY) {
          return resolveManagedPolicyRaw(entry.value);
        }
      }
    }
    return unmanagedPolicyResult();
  } catch {
    return corruptedManagedPolicyResult('bundle_info_unavailable');
  }
}
