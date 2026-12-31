// Pure ArkTS three-part numeric version parsing and comparison helpers.
// Kept dependency-free so lower-level models (BotModelsV2, InstanceModels, ModelPickerNoModels)
// can share `isHostVersionKnownOlderThan` without creating module initialization cycles.

export const STABLE_VERSION_RE: RegExp = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

/** Parses three-part numeric stable version `major.minor.patch`. */
export function parseStableVersionParts(raw: string): number[] | null {
  const clean = raw.trim().replace(/^v/i, '');
  const hyphen = clean.indexOf('-');
  const plus = clean.indexOf('+');
  let cut = clean.length;
  if (hyphen >= 0 && hyphen < cut) cut = hyphen;
  if (plus >= 0 && plus < cut) cut = plus;
  const base = clean.slice(0, cut);
  const match = STABLE_VERSION_RE.exec(base);
  if (match === null) {
    return null;
  }
  return [parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10)];
}

/** Compares two three-part numeric versions: < 0 if a < b, 0 if equal, > 0 if a > b. */
export function compareStableVersion(a: string, b: string): number {
  const pa = parseStableVersionParts(a);
  const pb = parseStableVersionParts(b);
  if (pa === null || pb === null) {
    return a === b ? 0 : (a < b ? -1 : 1);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return 0;
}

/**
 * True only when `hostVersion` is a known non-zero semver strictly older than `floor`.
 * Unknown, empty, malformed, and `0.0.0` dev versions return false.
 */
export function isHostVersionKnownOlderThan(hostVersion: string | undefined, floor: string): boolean {
  if (typeof hostVersion !== 'string') return false;
  const parts = parseStableVersionParts(hostVersion);
  if (parts === null) return false;
  if (parts[0] === 0 && parts[1] === 0 && parts[2] === 0) return false;
  return compareStableVersion(hostVersion, floor) < 0;
}
