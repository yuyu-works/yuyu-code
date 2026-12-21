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
let cacheRoot: string = '';

export function initializeDeviceCache(cacheDir: string): void {
  cacheRoot = cacheDir;
  cache = new DeviceCache(join(cacheDir, 'host-cache'), new HarmonyCacheFiles());
}

export function deviceCache(): DeviceCache | undefined {
  return cache;
}

// Future artifact-file and link-icon disk caches (Kettu for iOS ArtifactCache / SiteIcons); the
// Storage screen measures and clears these roots even before the caches themselves land.
export function artifactCacheRoot(): string {
  return join(cacheRoot, 'artifact-files');
}

export function linkIconCacheRoot(): string {
  return join(cacheRoot, 'link-icons');
}

export function accountAvatarCacheRoot(): string {
  return cacheRoot.length > 0 ? join(cacheRoot, 'account-avatars') : '';
}

export function botAvatarCacheRoot(): string {
  return cacheRoot.length > 0 ? join(cacheRoot, 'bot-avatars') : '';
}

// Measures a folder that may not exist yet.
export function folderSize(path: string): number {
  return new HarmonyCacheFiles().size(path);
}

export function removeFolder(path: string): void {
  new HarmonyCacheFiles().remove(path, true);
}
