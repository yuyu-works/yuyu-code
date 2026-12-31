// Cross-platform remote folder browsing path helpers, shortcuts, and breadcrumbs,
// ported 1:1 from Kettu for iOS (HostFolderPath.swift, iOS PR #35).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread).

export type HostFolderPlatform = 'macOS' | 'windows' | 'linux';

export const DRIVES_SENTINEL: string = 'drives:';

export interface HostFolderCrumb {
  id: string;
  name: string;
  path: string;
  isDrivesPlace: boolean;
}

export type HostFolderShortcutKind = 'home' | 'volumes' | 'root' | 'drives' | 'drive';

export interface HostFolderShortcut {
  id: string;
  path: string;
  kind: HostFolderShortcutKind;
  driveLabel?: string;
}

export function detectHostFolderPlatform(system?: string, samplePath?: string): HostFolderPlatform {
  if (system !== undefined && system.length > 0) {
    const lower = system.toLowerCase();
    if (lower.includes('windows') || lower.includes('win32')) return 'windows';
    if (lower.includes('mac') || lower.includes('darwin')) return 'macOS';
    if (lower.includes('linux')) return 'linux';
  }
  if (samplePath !== undefined && samplePath.length > 0) {
    if (samplePath.includes('\\') || /^[A-Za-z]:/.test(samplePath)) return 'windows';
  }
  return 'linux';
}

export function isDrivesSentinel(path: string): boolean {
  return path === DRIVES_SENTINEL;
}

export function isWindowsDrivePath(folder: string): boolean {
  return /^[A-Za-z]:/.test(folder);
}

export function hostFolderSeparator(path: string, platform?: HostFolderPlatform): string {
  if (path.includes('\\') && !path.includes('/')) return '\\';
  if (isWindowsDrivePath(path)) return '\\';
  if (path.includes('/')) return '/';
  return platform === 'windows' ? '\\' : '/';
}

export function hostFolderHomeListing(platform: HostFolderPlatform): string {
  return platform === 'windows' ? '~\\' : '~/';
}

export function hostFolderListing(folder: string, platform: HostFolderPlatform): string {
  const sep = hostFolderSeparator(folder, platform);
  if (folder.endsWith(sep) || (platform === 'windows' && folder.endsWith('/'))) {
    return folder;
  }
  return folder + sep;
}

export function hostFolderJoin(folder: string, name: string): string {
  const sep = hostFolderSeparator(folder);
  return folder.endsWith(sep) ? folder + name : folder + sep + name;
}

export function hostFolderRoot(folder: string, platform: HostFolderPlatform): string {
  if (platform !== 'windows' && !isWindowsDrivePath(folder) && !folder.startsWith('\\\\')) {
    return '/';
  }
  const driveMatch = folder.match(/^[A-Za-z]:[\\/]?/);
  if (driveMatch !== null) {
    return `${driveMatch[0].slice(0, 2)}\\`;
  }
  const uncMatch = folder.match(/^\\\\[^\\/]+[\\/][^\\/]+[\\/]?/);
  if (uncMatch !== null) {
    const matched = uncMatch[0];
    if (matched.endsWith('\\') || matched.endsWith('/')) {
      return matched.slice(0, matched.length - 1) + '\\';
    }
    return matched + '\\';
  }
  return '\\';
}

export function hostFolderCrumbs(
  folder: string,
  platform: HostFolderPlatform,
  supportsDrives: boolean = false,
): HostFolderCrumb[] {
  const drivesCrumb: HostFolderCrumb = {
    id: DRIVES_SENTINEL,
    name: '',
    path: DRIVES_SENTINEL,
    isDrivesPlace: true,
  };
  if (isDrivesSentinel(folder)) {
    return [drivesCrumb];
  }
  if (folder.startsWith('~')) {
    return [{ id: folder, name: folder, path: folder, isDrivesPlace: false }];
  }
  const rootPath = hostFolderRoot(folder, platform);
  const isWin = platform === 'windows' || isWindowsDrivePath(folder) || folder.startsWith('\\\\');
  const remainder = folder.slice(Math.min(rootPath.length, folder.length));
  const rawParts = isWin ? remainder.split(/[\\/]/) : remainder.split('/');

  const list: HostFolderCrumb[] = [];
  if (supportsDrives && isWin && isWindowsDrivePath(folder)) {
    list.push(drivesCrumb);
  }
  list.push({ id: rootPath, name: rootPath, path: rootPath, isDrivesPlace: false });

  let current = rootPath;
  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    if (part.length === 0) continue;
    current = hostFolderJoin(current, part);
    list.push({ id: current, name: part, path: current, isDrivesPlace: false });
  }
  return list;
}

export function hostFolderParent(
  folder: string,
  platform: HostFolderPlatform,
  supportsDrives: boolean = false,
): string | undefined {
  const trail = hostFolderCrumbs(folder, platform, supportsDrives);
  return trail.length > 1 ? trail[trail.length - 2].path : undefined;
}

export function hostFolderShortcuts(
  platform: HostFolderPlatform,
  homePath: string | undefined,
  currentFolder: string,
  drives: string[] | undefined,
  supportsDrives: boolean,
): HostFolderShortcut[] {
  const homeTarget = homePath !== undefined && homePath.length > 0 ? homePath : hostFolderHomeListing(platform);
  const out: HostFolderShortcut[] = [{ id: homeTarget, path: homeTarget, kind: 'home' }];

  if (platform === 'macOS') {
    out.push({ id: '/Volumes', path: '/Volumes', kind: 'volumes' });
    out.push({ id: '/', path: '/', kind: 'root' });
  } else if (platform === 'linux') {
    out.push({ id: '/', path: '/', kind: 'root' });
  } else {
    if (supportsDrives) {
      out.push({ id: DRIVES_SENTINEL, path: DRIVES_SENTINEL, kind: 'drives' });
      if (drives !== undefined) {
        for (let i = 0; i < drives.length; i++) {
          const drive = drives[i];
          out.push({ id: drive, path: drive, kind: 'drive', driveLabel: drive });
        }
      }
    } else {
      const sample = isWindowsDrivePath(currentFolder) ? currentFolder : (homePath ?? '');
      if (isWindowsDrivePath(sample)) {
        const driveRoot = hostFolderRoot(sample, 'windows');
        out.push({ id: driveRoot, path: driveRoot, kind: 'drive', driveLabel: driveRoot });
      }
    }
  }
  return out;
}

export function isMountedVolumePath(path: string, platform: HostFolderPlatform): boolean {
  if (platform !== 'macOS') return false;
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, path.length - 1) : path;
  return trimmed === '/Volumes' || trimmed.startsWith('/Volumes/');
}

export function normalizeHostFolderForComparison(path: string, platform: HostFolderPlatform): string {
  if (isDrivesSentinel(path)) return path;
  if (path.startsWith('~')) return '~';
  const rootPath = hostFolderRoot(path, platform);
  if (path === rootPath) {
    return platform === 'windows' ? rootPath.toUpperCase() : rootPath;
  }
  const sep = hostFolderSeparator(path, platform);
  let trimmed = path;
  while (trimmed.length > rootPath.length && trimmed.endsWith(sep)) {
    trimmed = trimmed.slice(0, trimmed.length - 1);
  }
  return platform === 'windows' ? trimmed.toLowerCase() : trimmed;
}

export function isValidNewFolderName(raw: string): boolean {
  return isValidHostEntryName(raw) && !raw.includes('..') && /[^\s.]/.test(raw);
}

export function isValidHostEntryName(raw: string): boolean {
  const name = raw.trim();
  if (name.length === 0 || name === '.' || name === '..') {
    return false;
  }
  return !name.includes('/') && !name.includes('\\') && !name.includes('\u0000');
}
