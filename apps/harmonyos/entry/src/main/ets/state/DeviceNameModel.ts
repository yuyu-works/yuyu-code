// Pure ArkTS-strict device name normalization and persistence helpers.
// Keeps custom device names trimmed, length-capped, and clears storage whenever the user
// leaves the name blank or restores it to the factory model name.

export const MAX_DEVICE_NAME_LENGTH: number = 64;

export interface DeviceNameStorage {
  read(): string;
  write(value: string): void;
  remove(): void;
}

/**
 * Resolves the fallback factory name from HarmonyOS device info fields.
 */
export function resolveDefaultDeviceName(marketName?: string | null, productModel?: string | null): string {
  const market = marketName?.trim() ?? '';
  if (market.length > 0) {
    return market;
  }
  const model = productModel?.trim() ?? '';
  if (model.length > 0) {
    return model;
  }
  return 'HarmonyOS';
}

/**
 * Normalizes a custom device name before storing or restoring it.
 * Returns `null` when the input is blank/whitespace or matches `defaultName`, indicating that
 * the app should use the factory default name and remove any custom override from preferences.
 */
export function normalizeChosenDeviceName(
  raw: string | null | undefined,
  defaultName: string,
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim().slice(0, MAX_DEVICE_NAME_LENGTH).trim();
  if (trimmed.length === 0) {
    return null;
  }
  const normalizedDefault = defaultName.trim();
  if (normalizedDefault.length > 0 && trimmed === normalizedDefault) {
    return null;
  }
  return trimmed;
}

/**
 * Returns the effective device name displayed in Settings and presented to paired computers.
 */
export function resolveEffectiveDeviceName(
  chosenName: string | null | undefined,
  defaultName: string,
): string {
  const custom = chosenName?.trim() ?? '';
  if (custom.length > 0) {
    return custom;
  }
  const fallback = defaultName.trim();
  return fallback.length > 0 ? fallback : 'HarmonyOS';
}

/**
 * Loads the persisted custom device name from storage, normalizing against `defaultName`.
 */
export function loadPersistedDeviceName(
  storage: DeviceNameStorage,
  defaultName: string,
): string | null {
  return normalizeChosenDeviceName(storage.read(), defaultName);
}

/**
 * Normalizes and persists `raw` to storage, deleting the preference key when the name is cleared
 * or reset to `defaultName`. Returns the normalized value now active in memory.
 */
export function persistChosenDeviceName(
  storage: DeviceNameStorage,
  raw: string | null | undefined,
  defaultName: string,
): string | null {
  const normalized = normalizeChosenDeviceName(raw, defaultName);
  if (normalized === null) {
    storage.remove();
  } else {
    storage.write(normalized);
  }
  return normalized;
}
