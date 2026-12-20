import type { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { AccountError } from '@yuyu/kit';
import type { DaemonRequestFiles } from './DaemonRequests';

export class DaemonRequestStore implements DaemonRequestFiles {
  private filesDir: string = '';

  initialize(filesDir: string): void {
    this.filesDir = filesDir;
  }

  private path(scope: string): string {
    if (this.filesDir.length === 0 || !/^[A-Za-z0-9_-]{43}$/.test(scope)) {
      throw new AccountError('storage');
    }
    return this.filesDir + '/daemon-request-' + scope + '.json';
  }

  read(scope: string): string | null {
    const path = this.path(scope);
    try {
      return fileIo.readTextSync(path);
    } catch (error) {
      // Only ENOENT means a first request. Other failures must never rotate the id.
      if ((error as BusinessError).code === 13900002) return null;
      throw new AccountError('storage');
    }
  }

  write(scope: string, text: string): void {
    const path = this.path(scope);
    const temporary = path + '.tmp';
    try {
      const file = fileIo.openSync(temporary,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        // Record fields are ASCII, so the byte and character counts must match.
        if (fileIo.writeSync(file.fd, text) !== text.length) throw new AccountError('storage');
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(temporary, path);
    } catch {
      try { fileIo.unlinkSync(temporary); } catch { /* The temporary file may not exist. */ }
      throw new AccountError('storage');
    }
  }
}
