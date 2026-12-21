// Self-update model for Yuyu Code for HarmonyOS: SemVer 2.0.0 comparison, official manifest
// (`latest.json`) and GitHub Releases API parsing, URL trust verification, cooldown gating,
// and state transitions. Pure ArkTS-strict TypeScript (no any/unknown, no Node/DOM globals).

import {
  YUYU_DOWNLOAD_REDIRECT_HOSTS,
  YUYU_DOWNLOADS_HOST,
  YUYU_REPOSITORY,
  YUYU_REPOSITORY_URL,
} from '../yuyu/YuyuBrand';

export const HARMONY_UPDATE_MANIFEST_URL: string = `https://${YUYU_DOWNLOADS_HOST}/harmonyos/latest.json`;
export const HARMONY_GITHUB_LATEST_RELEASE_API_URL: string =
  `https://api.github.com/repos/${YUYU_REPOSITORY}/releases/latest`;
export const HARMONY_GITHUB_RELEASES_URL: string = `${YUYU_REPOSITORY_URL}/releases`;
export const DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS: number = 6 * 60 * 60 * 1000;

export type HarmonyReleaseSource = 'manifest' | 'github';

export type HarmonyUpdateStatus = 'idle' | 'checking' | 'upToDate' | 'available' | 'error';

export type HarmonyUpdateErrorKind = 'none' | 'network' | 'http' | 'rateLimited' | 'invalidResponse';

export interface HarmonyReleaseInfo {
  version: string;
  tag: string;
  publishedAtMs: number;
  downloadUrl: string;
  releaseUrl: string;
  sizeBytes: number;
  sha256: string | null;
  notes: string | null;
  source: HarmonyReleaseSource;
}

export interface HarmonyUpdateSnapshot {
  status: HarmonyUpdateStatus;
  currentVersion: string;
  manual: boolean;
  checkedAtMs: number;
  release: HarmonyReleaseInfo | null;
  errorKind: HarmonyUpdateErrorKind;
  errorDetail: string;
  rev: number;
}

export interface UpdateHttpResponse {
  status: number;
  body: string;
}

export interface UpdateHttpFetcher {
  get(url: string, headers: Record<string, string>): Promise<UpdateHttpResponse>;
}

export interface HarmonyUpdateCheckOutcome {
  ok: boolean;
  release: HarmonyReleaseInfo | null;
  errorKind: HarmonyUpdateErrorKind;
  errorDetail: string;
}

export interface SemVerParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_REGEX: RegExp =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const DIGITS_ONLY_REGEX: RegExp = /^\d+$/;
const SHA256_REGEX: RegExp = /^[0-9a-fA-F]{64}$/;
const BOLD_REGEX: RegExp = /\*\*([^*]+)\*\*/g;
const TRUSTED_DOWNLOAD_HOST: string = YUYU_DOWNLOADS_HOST;
const TRUSTED_GITHUB_HOST: string = 'github.com';
const TRUSTED_GITHUB_PATH_PREFIX: string = `/${YUYU_REPOSITORY.toLowerCase()}/`;

export function emptyHarmonyUpdateSnapshot(currentVersion: string): HarmonyUpdateSnapshot {
  return {
    status: 'idle',
    currentVersion: stripLeadingV(currentVersion),
    manual: false,
    checkedAtMs: 0,
    release: null,
    errorKind: 'none',
    errorDetail: '',
    rev: 0,
  };
}

function stripLeadingV(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 1 && (trimmed.startsWith('v') || trimmed.startsWith('V'))) {
    return trimmed.slice(1);
  }
  return trimmed;
}

/**
 * Parses a SemVer 2.0.0 version string (with optional leading `v`).
 * Rejects malformed inputs and non-finite numeric components.
 */
export function parseSemVer(raw: string): SemVerParts | null {
  const match = SEMVER_REGEX.exec(raw.trim());
  if (match === null) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const preRaw = match[4];
  const prerelease: string[] = preRaw !== undefined && preRaw.length > 0 ? preRaw.split('.') : [];
  return { major, minor, patch, prerelease };
}

/** Returns true when `raw` is a valid SemVer 2.0.0 string (with optional leading `v`). */
export function isValidSemVer(raw: string): boolean {
  return parseSemVer(raw) !== null;
}

/**
 * Compares two SemVer 2.0.0 version strings per specification section 11:
 * returns > 0 if `a > b`, 0 if equal (ignoring build metadata), and < 0 if `a < b`.
 */
export function compareSemVer(a: string, b: string): number {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (pa === null || pb === null) {
    if (a === b) return 0;
    return a > b ? 1 : -1;
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre) return 1;
  if (!bHasPre) return -1;

  const limit = Math.min(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < limit; i++) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === idB) continue;
    const numA = DIGITS_ONLY_REGEX.test(idA);
    const numB = DIGITS_ONLY_REGEX.test(idB);
    if (numA && numB) {
      const nA = Number(idA);
      const nB = Number(idB);
      if (nA !== nB) return nA > nB ? 1 : -1;
      continue;
    }
    if (numA !== numB) {
      // SemVer 2.0.0 §11.4.3: numeric identifiers always have lower precedence than non-numeric.
      return numA ? -1 : 1;
    }
    return idA > idB ? 1 : -1;
  }
  if (pa.prerelease.length !== pb.prerelease.length) {
    return pa.prerelease.length > pb.prerelease.length ? 1 : -1;
  }
  return 0;
}

/** Returns true iff both versions are valid SemVer and `remoteVersion` is strictly newer. */
export function isNewerVersion(remoteVersion: string, currentVersion: string): boolean {
  if (!isValidSemVer(remoteVersion) || !isValidSemVer(currentVersion)) {
    return false;
  }
  return compareSemVer(remoteVersion, currentVersion) > 0;
}

/**
 * Validates that an update download or release page URL uses HTTPS and points to a trusted
 * Yuyu Code HarmonyOS distribution origin (`yuyu-code-download.anzhiyu.com` or `github.com/yuyu-works/yuyu-code/...`).
 */
export function isTrustedHarmonyUpdateUrl(rawUrl: string, allowAnyHttpsHost: boolean = false): boolean {
  const url = rawUrl.trim();
  if (url.length === 0 || url.length > 2048) {
    return false;
  }
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return false;
    }
  }
  const lower = url.toLowerCase();
  if (!lower.startsWith('https://')) {
    return false;
  }
  const afterScheme = url.slice(8);
  const slashIdx = afterScheme.indexOf('/');
  const queryIdx = afterScheme.indexOf('?');
  const hashIdx = afterScheme.indexOf('#');
  let authorityEnd = afterScheme.length;
  if (slashIdx >= 0 && slashIdx < authorityEnd) authorityEnd = slashIdx;
  if (queryIdx >= 0 && queryIdx < authorityEnd) authorityEnd = queryIdx;
  if (hashIdx >= 0 && hashIdx < authorityEnd) authorityEnd = hashIdx;

  const authority = afterScheme.slice(0, authorityEnd);
  if (authority.length === 0 || authority.includes('@')) {
    return false;
  }
  const colonIdx = authority.indexOf(':');
  const host = (colonIdx >= 0 ? authority.slice(0, colonIdx) : authority).toLowerCase();
  if (host.length === 0) {
    return false;
  }
  if (allowAnyHttpsHost) {
    return true;
  }
  if (host === TRUSTED_DOWNLOAD_HOST) {
    return true;
  }
  if (host === TRUSTED_GITHUB_HOST) {
    const pathPart = slashIdx >= 0 ? afterScheme.slice(slashIdx).toLowerCase() : '';
    return pathPart.startsWith(TRUSTED_GITHUB_PATH_PREFIX);
  }
  for (let i = 0; i < YUYU_DOWNLOAD_REDIRECT_HOSTS.length; i++) {
    const redirectHost = YUYU_DOWNLOAD_REDIRECT_HOSTS[i];
    if (redirectHost !== TRUSTED_GITHUB_HOST && host === redirectHost) {
      return true;
    }
  }
  return false;
}

/** Constructs the client User-Agent header for update metadata requests. */
export function buildHarmonyUpdateUserAgent(version: string, abi: string = 'arm64-v8a'): string {
  const cleanVersion = stripLeadingV(version);
  const resolvedVersion = cleanVersion.length > 0 ? cleanVersion : '0.0.0';
  const normalizedAbi = abi.toLowerCase().replace(/-/g, '_').replace(/[^a-z0-9_]/g, '').slice(0, 16);
  const resolvedAbi = normalizedAbi.length > 0 ? normalizedAbi : 'arm64_v8a';
  return `Yuyu-Code/${resolvedVersion} (harmonyos; ${resolvedAbi})`;
}

function asRecord(value: Object | null | undefined): Record<string, Object> | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, Object>;
}

function readStringField(obj: Record<string, Object>, key: string): string | null {
  const value = obj[key];
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readBooleanField(obj: Record<string, Object>, key: string): boolean {
  const value = obj[key];
  return value === true;
}

function readNonNegativeNumberField(obj: Record<string, Object>, key: string): number {
  const value = obj[key];
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return 0;
}

function parseTimestampMs(value: Object | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return 0;
}

function parseSha256Value(raw: string | null): string | null | undefined {
  if (raw === null) {
    return null;
  }
  const cleaned = raw.toLowerCase().startsWith('sha256:') ? raw.slice(7).trim() : raw.trim();
  if (!SHA256_REGEX.test(cleaned)) {
    return undefined;
  }
  return cleaned.toLowerCase();
}

function defaultReleaseUrlForTag(tag: string): string {
  return `${HARMONY_GITHUB_RELEASES_URL}/tag/${encodeURIComponent(tag)}`;
}

/**
 * Strictly parses the official HarmonyOS update manifest (`https://yuyu-code-download.anzhiyu.com/harmonyos/latest.json`).
 * Returns `null` when the JSON is malformed, the version is invalid SemVer, the download URL is
 * untrusted, or an optional SHA-256 digest is invalid.
 */
export function parseHarmonyManifestJson(
  jsonText: string,
  allowAnyHttpsHost: boolean = false,
): HarmonyReleaseInfo | null {
  let parsed: Object;
  try {
    parsed = JSON.parse(jsonText) as Object;
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (root === null) {
    return null;
  }

  const rawVersion = readStringField(root, 'version');
  if (rawVersion === null) {
    return null;
  }
  const version = stripLeadingV(rawVersion);
  if (!isValidSemVer(version)) {
    return null;
  }

  const tag = readStringField(root, 'tag') ?? `v${version}`;
  const rawUrl = readStringField(root, 'url') ?? readStringField(root, 'downloadUrl');
  if (rawUrl === null || !isTrustedHarmonyUpdateUrl(rawUrl, allowAnyHttpsHost)) {
    return null;
  }

  const rawReleaseUrl = readStringField(root, 'releaseUrl') ?? readStringField(root, 'htmlUrl');
  let releaseUrl = defaultReleaseUrlForTag(tag);
  if (rawReleaseUrl !== null) {
    if (!isTrustedHarmonyUpdateUrl(rawReleaseUrl, allowAnyHttpsHost)) {
      return null;
    }
    releaseUrl = rawReleaseUrl;
  }

  const sha256Raw = readStringField(root, 'sha256');
  const sha256Parsed = parseSha256Value(sha256Raw);
  if (sha256Parsed === undefined) {
    return null;
  }

  const publishedAtMs = parseTimestampMs(root['publishedAt'] ?? root['published_at']);
  const sizeBytes = readNonNegativeNumberField(root, 'size') || readNonNegativeNumberField(root, 'sizeBytes');
  const notes = readStringField(root, 'notes') ?? readStringField(root, 'body');

  return {
    version,
    tag,
    publishedAtMs,
    downloadUrl: rawUrl,
    releaseUrl,
    sizeBytes,
    sha256: sha256Parsed,
    notes,
    source: 'manifest',
  };
}

interface ParsedHapAsset {
  name: string;
  url: string;
  sizeBytes: number;
  sha256: string | null;
}

function selectBestHapAsset(assetsRaw: Object | undefined, allowAnyHttpsHost: boolean): ParsedHapAsset | null {
  if (!Array.isArray(assetsRaw)) {
    return null;
  }
  const candidates: ParsedHapAsset[] = [];
  for (let i = 0; i < assetsRaw.length; i++) {
    const entry = asRecord(assetsRaw[i] as Object);
    if (entry === null) continue;
    const name = readStringField(entry, 'name');
    const url = readStringField(entry, 'browser_download_url');
    if (name === null || url === null) continue;
    if (!name.toLowerCase().endsWith('.hap')) continue;
    if (!isTrustedHarmonyUpdateUrl(url, allowAnyHttpsHost)) continue;
    const sizeBytes = readNonNegativeNumberField(entry, 'size');
    const digestRaw = readStringField(entry, 'digest');
    const digestParsed = parseSha256Value(digestRaw);
    candidates.push({
      name,
      url,
      sizeBytes,
      sha256: digestParsed === undefined ? null : digestParsed,
    });
  }
  if (candidates.length === 0) {
    return null;
  }
  // Prefer a signed HAP over an unsigned developer build if both are attached.
  for (let i = 0; i < candidates.length; i++) {
    if (!candidates[i].name.toLowerCase().includes('unsigned')) {
      return candidates[i];
    }
  }
  return candidates[0];
}

/**
 * Strictly parses a GitHub Releases API `/releases/latest` payload for `yuyu-works/yuyu-code`.
 * Extracts `tag_name`, `body`, `html_url`, and the preferred `.hap` asset download link.
 */
export function parseHarmonyGitHubReleaseJson(
  jsonText: string,
  allowAnyHttpsHost: boolean = false,
): HarmonyReleaseInfo | null {
  let parsed: Object;
  try {
    parsed = JSON.parse(jsonText) as Object;
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (root === null) {
    return null;
  }
  if (readBooleanField(root, 'draft') || readBooleanField(root, 'prerelease')) {
    return null;
  }

  const tag = readStringField(root, 'tag_name');
  if (tag === null) {
    return null;
  }
  const version = stripLeadingV(tag);
  if (!isValidSemVer(version)) {
    return null;
  }

  const rawHtmlUrl = readStringField(root, 'html_url');
  const releaseUrl = rawHtmlUrl !== null && isTrustedHarmonyUpdateUrl(rawHtmlUrl, allowAnyHttpsHost)
    ? rawHtmlUrl
    : defaultReleaseUrlForTag(tag);

  const publishedAtMs = parseTimestampMs(root['published_at']);
  const notes = readStringField(root, 'body') ?? readStringField(root, 'notes');
  const hapAsset = selectBestHapAsset(root['assets'], allowAnyHttpsHost);
  // The shared repository also publishes releases for other platforms.
  if (hapAsset === null) return null;

  return {
    version,
    tag,
    publishedAtMs,
    downloadUrl: hapAsset.url,
    releaseUrl,
    sizeBytes: hapAsset.sizeBytes,
    sha256: hapAsset.sha256,
    notes,
    source: 'github',
  };
}

function extractLanguageSection(markdown: string, chinese: boolean): string {
  const lines = markdown.split(/\r?\n/);
  let zhHeaderIndex = -1;
  let enHeaderIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i].trim().toLowerCase();
    if (!lower.startsWith('## ')) continue;
    if (zhHeaderIndex < 0 && (lower.includes('中文') || lower.includes('chinese'))) {
      zhHeaderIndex = i;
    } else if (enHeaderIndex < 0 && lower.includes('english')) {
      enHeaderIndex = i;
    }
  }
  if (zhHeaderIndex < 0 && enHeaderIndex < 0) {
    return markdown;
  }
  if (chinese && zhHeaderIndex >= 0) {
    const end = enHeaderIndex > zhHeaderIndex ? enHeaderIndex : lines.length;
    return lines.slice(zhHeaderIndex + 1, end).join('\n');
  }
  if (!chinese && enHeaderIndex >= 0) {
    const end = zhHeaderIndex > enHeaderIndex ? zhHeaderIndex : lines.length;
    return lines.slice(enHeaderIndex + 1, end).join('\n');
  }
  return markdown;
}

/**
 * Extracts concise, human-readable highlight lines from release notes markdown for the requested UI
 * language, stripping markdown headings, bullet prefixes, bold markers, and inline code ticks.
 */
export function extractReleaseSummary(
  notes: string | null,
  chinese: boolean,
  maxLines: number = 3,
): string[] {
  if (notes === null || notes.trim().length === 0 || maxLines <= 0) {
    return [];
  }
  const section = extractLanguageSection(notes.trim(), chinese);
  const rawLines = section.split(/\r?\n/);
  const cleaned: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i].trim();
    if (line.length === 0 || line.startsWith('#') || line.startsWith('<!--') || line.startsWith('**Full Changelog**')) {
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ') || line.startsWith('• ')) {
      line = line.slice(2).trim();
    }
    line = line.replace(BOLD_REGEX, '$1').replace(/`/g, '').trim();
    if (line.length === 0) {
      continue;
    }
    cleaned.push(line);
  }
  if (cleaned.length > 1) {
    const filtered: string[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      if (!cleaned[i].toLowerCase().startsWith('unsigned developer build.')) {
        filtered.push(cleaned[i]);
      }
    }
    if (filtered.length > 0) {
      return filtered.slice(0, maxLines);
    }
  }
  return cleaned.slice(0, maxLines);
}

/**
 * Returns true when an automatic update check should run given the previous check timestamp and
 * cooldown window. Handles first-run (`lastCheckedAtMs <= 0`) and clock rollbacks safely.
 */
export function shouldRunAutoUpdateCheck(
  lastCheckedAtMs: number,
  nowMs: number,
  cooldownMs: number = DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS,
): boolean {
  if (!Number.isFinite(lastCheckedAtMs) || lastCheckedAtMs <= 0) {
    return true;
  }
  if (!Number.isFinite(nowMs) || nowMs < lastCheckedAtMs) {
    return true;
  }
  const effectiveCooldown = cooldownMs > 0 ? cooldownMs : 0;
  return nowMs - lastCheckedAtMs >= effectiveCooldown;
}

function errorMessageOf(err: Object | null | undefined): string {
  if (err === null || err === undefined) {
    return 'Network request failed';
  }
  if (typeof err === 'string') {
    return err.trim().length > 0 ? err.trim() : 'Network request failed';
  }
  const rec = asRecord(err);
  if (rec !== null) {
    const msg = readStringField(rec, 'message');
    if (msg !== null) {
      return msg;
    }
    const code = rec['code'];
    if (typeof code === 'number' && Number.isFinite(code)) {
      return `Error ${code}`;
    }
  }
  return 'Network request failed';
}

/**
 * Queries the official HarmonyOS update manifest (`yuyu-code-download.anzhiyu.com/harmonyos/latest.json`) first
 * and falls back gracefully to `api.github.com/repos/yuyu-works/yuyu-code/releases/latest` when the
 * manifest returns 404, is unreachable, or fails to parse.
 */
export async function checkHarmonyAppUpdate(
  fetcher: UpdateHttpFetcher,
  currentVersion: string,
  abi: string = 'arm64-v8a',
  manifestUrl: string = HARMONY_UPDATE_MANIFEST_URL,
  githubApiUrl: string = HARMONY_GITHUB_LATEST_RELEASE_API_URL,
  allowAnyHttpsHost: boolean = false,
): Promise<HarmonyUpdateCheckOutcome> {
  const userAgent = buildHarmonyUpdateUserAgent(currentVersion, abi);
  const manifestHeaders: Record<string, string> = {
    'Accept': 'application/json',
    'Cache-Control': 'no-cache',
    'User-Agent': userAgent,
  };

  let primaryErrorKind: HarmonyUpdateErrorKind = 'network';
  let primaryErrorDetail: string = '';

  try {
    const manifestResp = await fetcher.get(manifestUrl, manifestHeaders);
    if (manifestResp.status >= 200 && manifestResp.status < 300) {
      const release = parseHarmonyManifestJson(manifestResp.body, allowAnyHttpsHost);
      if (release !== null) {
        return {
          ok: true,
          release,
          errorKind: 'none',
          errorDetail: '',
        };
      }
      primaryErrorKind = 'invalidResponse';
      primaryErrorDetail = 'Invalid manifest metadata';
    } else if (manifestResp.status === 403 || manifestResp.status === 429) {
      primaryErrorKind = 'rateLimited';
      primaryErrorDetail = `HTTP ${manifestResp.status}`;
    } else {
      primaryErrorKind = 'http';
      primaryErrorDetail = `HTTP ${manifestResp.status}`;
    }
  } catch (err) {
    primaryErrorKind = 'network';
    primaryErrorDetail = errorMessageOf(err as Object);
  }

  // Manifest was 404, unreachable, or invalid: fall back to the yuyu-works/yuyu-code GitHub release.
  const githubHeaders: Record<string, string> = {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Cache-Control': 'no-cache',
    'User-Agent': userAgent,
  };

  try {
    const ghResp = await fetcher.get(githubApiUrl, githubHeaders);
    if (ghResp.status >= 200 && ghResp.status < 300) {
      const release = parseHarmonyGitHubReleaseJson(ghResp.body, allowAnyHttpsHost);
      if (release !== null) {
        return {
          ok: true,
          release,
          errorKind: 'none',
          errorDetail: '',
        };
      }
      return {
        ok: false,
        release: null,
        errorKind: 'invalidResponse',
        errorDetail: 'Invalid release metadata',
      };
    }
    if (ghResp.status === 403 || ghResp.status === 429) {
      return {
        ok: false,
        release: null,
        errorKind: 'rateLimited',
        errorDetail: `HTTP ${ghResp.status}`,
      };
    }
    return {
      ok: false,
      release: null,
      errorKind: 'http',
      errorDetail: `HTTP ${ghResp.status}`,
    };
  } catch (err) {
    const ghDetail = errorMessageOf(err as Object);
    return {
      ok: false,
      release: null,
      errorKind: primaryErrorKind === 'invalidResponse' ? 'network' : 'network',
      errorDetail: ghDetail.length > 0 ? ghDetail : primaryErrorDetail,
    };
  }
}

/**
 * Resolves the next immutable `HarmonyUpdateSnapshot` from a completed update check outcome.
 * Only reports `upToDate` when a valid release version was retrieved and verified not newer than
 * `currentVersion`. Silent background check failures (`surfaceError = false`) preserve any known
 * available release or remain `idle` instead of showing unsolicited error banners.
 */
export function resolveHarmonyUpdateSnapshot(
  currentVersion: string,
  outcome: HarmonyUpdateCheckOutcome,
  manual: boolean,
  nowMs: number,
  previous: HarmonyUpdateSnapshot,
  surfaceError: boolean,
): HarmonyUpdateSnapshot {
  const normalizedCurrent = stripLeadingV(currentVersion);
  const nextRev = previous.rev + 1;

  if (outcome.ok && outcome.release !== null) {
    if (isNewerVersion(outcome.release.version, normalizedCurrent)) {
      return {
        status: 'available',
        currentVersion: normalizedCurrent,
        manual,
        checkedAtMs: nowMs,
        release: outcome.release,
        errorKind: 'none',
        errorDetail: '',
        rev: nextRev,
      };
    }
    return {
      status: 'upToDate',
      currentVersion: normalizedCurrent,
      manual,
      checkedAtMs: nowMs,
      release: null,
      errorKind: 'none',
      errorDetail: '',
      rev: nextRev,
    };
  }

  if (manual || surfaceError) {
    return {
      status: 'error',
      currentVersion: normalizedCurrent,
      manual,
      checkedAtMs: previous.checkedAtMs,
      release: previous.release,
      errorKind: outcome.errorKind === 'none' ? 'network' : outcome.errorKind,
      errorDetail: outcome.errorDetail,
      rev: nextRev,
    };
  }

  // Silent background check failed: keep any previously discovered update or return to idle.
  if (previous.release !== null && isNewerVersion(previous.release.version, normalizedCurrent)) {
    return {
      status: 'available',
      currentVersion: normalizedCurrent,
      manual: false,
      checkedAtMs: previous.checkedAtMs,
      release: previous.release,
      errorKind: 'none',
      errorDetail: '',
      rev: nextRev,
    };
  }
  return {
    status: 'idle',
    currentVersion: normalizedCurrent,
    manual: false,
    checkedAtMs: previous.checkedAtMs,
    release: null,
    errorKind: 'none',
    errorDetail: '',
    rev: nextRev,
  };
}
