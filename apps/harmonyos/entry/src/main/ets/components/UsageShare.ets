import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { utf8Encode } from '@yuyu/kit';
import { shareLocalDeliverables } from './ArtifactExportHelper';
import type { UsageFile } from './UsageExport';

export async function shareUsage(context: common.UIAbilityContext, data: UsageFile): Promise<boolean> {
  const folder = context.cacheDir + '/usage-' + util.generateRandomUUID();
  const path = folder + '/' + data.name;
  let created = false;
  let handedOff = false;
  try {
    await fileIo.mkdir(folder);
    created = true;
    const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
    try {
      const bytes = utf8Encode(data.text);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      if (await fileIo.write(file.fd, buffer) !== bytes.byteLength) return false;
      await fileIo.fsync(file.fd);
    } finally {
      await fileIo.close(file);
    }
    handedOff = await shareLocalDeliverables(context, [{ path, name: data.name }]);
    return handedOff;
  } catch {
    return false;
  } finally {
    // The panel can return before the recipient opens the URI. Leave handed-off files to the system cache.
    if (created && !handedOff) {
      try { await fileIo.unlink(path); } catch { /* No file was written. */ }
      try { await fileIo.rmdir(folder); } catch { /* Best effort. */ }
    }
  }
}
