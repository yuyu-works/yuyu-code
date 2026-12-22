// fileIo-backed CacheFileOps plus the process-wide DeviceCache instance, initialized from
// EntryAbility with the app cache directory. Mirrors what Kettu for iOS keeps in Application
// Support; HarmonyOS cacheDir is the closest equivalent the system may reclaim under pressure.

import { fileIo } from '@kit.CoreFileKit';
import { DeviceCache } from './DeviceCache';
import type { CacheFileOps } from './DeviceCache';

function join(folder: string, name: string): string {
  return folder.endsWith('/') ? folder + name : folder + '/' + name;
}

function exists(path: string): boolean {
  try {
    return fileIo.accessSync(path);
  } catch {
    return false;
  }
}

class HarmonyCacheFiles implements CacheFileOps {
  read(path: string): string | undefined {
    try {
      if (!exists(path)) return undefined;
      return fileIo.readTextSync(path);
    } catch {
      return undefined;
    }
  }

  // mkdirSync(recursive) still throws "File exists" on an existing directory, so create each
  // missing segment on its own.
  private mkdirs(folder: string): void {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !exists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (const segment of segments) fileIo.mkdirSync(segment);
  }

  write(path: string, text: string): void {
    const slash = path.lastIndexOf('/');
    if (slash > 0) this.mkdirs(path.substring(0, slash));
    const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    try {
      fileIo.writeSync(file.fd, text);
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
  }

  remove(path: string, recursive: boolean): void {
    if (!exists(path)) return;
    if (recursive) {
      for (const child of this.list(path)) this.remove(child, true);
    }
    try {
      if (fileIo.statSync(path).isDirectory()) fileIo.rmdirSync(path);
      else fileIo.unlinkSync(path);
    } catch {
      // A cache file that resists deletion is measured again next time.
    }
  }

  list(path: string): string[] {
    if (!exists(path)) return [];
    try {
      const names = fileIo.listFileSync(path) as string[];
      const paths: string[] = [];
      for (const name of names) paths.push(join(path, name));
      return paths;
    } catch {
      return [];
    }
  }

  size(path: string): number {
    if (!exists(path)) return 0;
    try {
      const stat = fileIo.statSync(path);
      if (!stat.isDirectory()) return stat.size;
      let total = 0;
      for (const child of this.list(path)) total += this.size(child);
      return total;
    } catch {
      return 0;
    }
  }
}

let cache: DeviceCache | undefined;
let baseCacheRoot: string = '';
let activeCacheScope: string = 'official';

function normalizeCacheScope(scopeKey: string): string {
  const clean = scopeKey.trim();
  if (clean.length === 0 || clean === 'official') {
    return 'official';
  }
  return clean.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function scopedCacheRoot(): string {
  if (baseCacheRoot.length === 0) {
    return '';
  }
  if (activeCacheScope === 'official') {
    return baseCacheRoot;
  }
  return join(join(baseCacheRoot, 'instances'), activeCacheScope);
}

export function initializeDeviceCache(cacheDir: string, scopeKey: string = 'official'): void {
  baseCacheRoot = cacheDir;
  activeCacheScope = normalizeCacheScope(scopeKey);
  cache = new DeviceCache(join(scopedCacheRoot(), 'host-cache'), new HarmonyCacheFiles());
}

/** Switches the active cache root to a different server instance without touching other instances' files. */
export function setDeviceCacheScope(scopeKey: string): void {
  const nextScope = normalizeCacheScope(scopeKey);
  if (nextScope === activeCacheScope && cache !== undefined) {
    return;
  }
  cache?.flush();
  activeCacheScope = nextScope;
  if (baseCacheRoot.length > 0) {
    cache = new DeviceCache(join(scopedCacheRoot(), 'host-cache'), new HarmonyCacheFiles());
  }
}

export function currentDeviceCacheScope(): string {
  return activeCacheScope;
}

export function purgeInstanceCache(scopeKey: string): void {
  const normalized = normalizeCacheScope(scopeKey);
  if (baseCacheRoot.length === 0 || normalized === 'official') {
    return;
  }
  removeFolder(join(join(baseCacheRoot, 'instances'), normalized));
}

export function deviceCache(): DeviceCache | undefined {
  return cache;
}

// Future artifact-file and link-icon disk caches (Kettu for iOS ArtifactCache / SiteIcons); the
// Storage screen measures and clears these roots even before the caches themselves land.
export function artifactCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'artifact-files') : '';
}

export function linkIconCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'link-icons') : '';
}

export function accountAvatarCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'account-avatars') : '';
}

export function botAvatarCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'bot-avatars') : '';
}

// Measures a folder that may not exist yet.
export function folderSize(path: string): number {
  return new HarmonyCacheFiles().size(path);
}

export function removeFolder(path: string): void {
  new HarmonyCacheFiles().remove(path, true);
}
