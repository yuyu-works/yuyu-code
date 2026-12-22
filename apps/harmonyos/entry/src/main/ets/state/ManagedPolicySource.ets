// Read-only enterprise managed policy loader for HarmonyOS.
// Reads ONLY immutable system/MDM bundle metadata packaged at install time (never locally
// writable app preferences, filesDir, or environment overrides). Distinguishes unmanaged
// installs, valid managed policies, and unreadable/corrupted managed configurations (fail-closed).

import { bundleManager } from '@kit.AbilityKit';
import { LocalManagedPolicyOverride, parseManagedDevicePolicyJson } from '@yuyu/kit';

export type ManagedPolicyLoadKind = 'unmanaged' | 'valid' | 'corrupted';

export interface ManagedPolicyLoadResult {
  kind: ManagedPolicyLoadKind;
  policy: LocalManagedPolicyOverride | null;
  reason: string;
}

const MANAGED_POLICY_METADATA_KEY: string = 'yuyu.managed_policy';

export function unmanagedPolicyResult(): ManagedPolicyLoadResult {
  return { kind: 'unmanaged', policy: null, reason: '' };
}

export function validManagedPolicyResult(policy: LocalManagedPolicyOverride): ManagedPolicyLoadResult {
  return { kind: 'valid', policy, reason: '' };
}

export function corruptedManagedPolicyResult(reason: string): ManagedPolicyLoadResult {
  return { kind: 'corrupted', policy: null, reason };
}

/**
 * Parses a raw read-only managed policy string into a tri-state load result:
 * - null / absent -> unmanaged
 * - valid JSON matching schema -> valid
 * - empty-but-present or malformed -> corrupted (fail-closed)
 */
export function resolveManagedPolicyRaw(raw: string | null | undefined): ManagedPolicyLoadResult {
  if (raw === undefined || raw === null) {
    return unmanagedPolicyResult();
  }
  const trimmed = raw.trim();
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
 * Never reads from writable app storage or environment variables.
 */
export function readManagedDevicePolicy(): ManagedPolicyLoadResult {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_METADATA |
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
    );
    const metaArray = info?.appInfo?.metadataArray;
    if (metaArray === undefined || metaArray === null) {
      return unmanagedPolicyResult();
    }
    for (let i = 0; i < metaArray.length; i++) {
      const modMeta = metaArray[i];
      const items = modMeta?.metadata;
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
    // Standard consumer builds without MDM metadata query support remain unmanaged.
    return unmanagedPolicyResult();
  }
}
