// Where this device keeps its teams: files in the app's own folder, and the keys that open them in the system's key
// store (HUKS). The store makes a key for each team, does the work with it and hands it to nobody, this app included.
// With that key it seals the file `keys`, which holds this device's private keys in the team, the keys of the team and
// the one that seals the file `content`. A copy of the files, such as on another phone, has no key that opens them.

import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { huks } from '@kit.UniversalKeystoreKit';
import { concatBytes, currentCryptoPrimitives, encodeHex, TeamFiles, TeamSafe } from '@yuyu/kit';

const NO_SUCH_FILE: number = 13900002;
const FILE_EXISTS: number = 13900015;

const NONCE_BYTES: number = 12;
const TAG_BYTES: number = 16;
/** How much the key store takes at once. */
const PIECE_BYTES: number = 64 * 1024;

/** The key opens as soon as the device was unlocked once, like the app's files. */
const STORAGE_LEVEL: huks.HuksParam = {
  tag: huks.HuksTag.HUKS_TAG_AUTH_STORAGE_LEVEL,
  value: huks.HuksAuthStorageLevel.HUKS_AUTH_STORAGE_LEVEL_CE,
};

function codeOf(error: Error): number {
  return (error as BusinessError).code;
}

/** Null when there is no such file or folder. */
async function unlessMissing<T>(step: Promise<T>): Promise<T | null> {
  try {
    return await step;
  } catch (error) {
    if (codeOf(error as Error) === NO_SUCH_FILE) {
      return null;
    }
    throw error as Error;
  }
}

/** Files in the folder `root`, which has to be there. */
export class AppTeamFiles implements TeamFiles {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async read(path: string): Promise<Uint8Array | null> {
    const file = await unlessMissing<fileIo.File>(fileIo.open(this.at(path), fileIo.OpenMode.READ_ONLY));
    if (file === null) {
      return null;
    }
    try {
      const bytes = new Uint8Array((await fileIo.stat(file.fd)).size);
      let length = 0;
      while (length < bytes.length) {
        const piece = new ArrayBuffer(bytes.length - length);
        const count = await fileIo.read(file.fd, piece);
        if (count <= 0) {
          throw new Error('A file ended early');
        }
        bytes.set(new Uint8Array(piece, 0, count), length);
        length += count;
      }
      return bytes;
    } finally {
      await fileIo.close(file);
    }
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    const target = this.at(path);
    const temporary = `${target}.tmp`;
    await this.makeFolder(target.substring(0, target.lastIndexOf('/')));
    const mode = fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE;
    const file = await fileIo.open(temporary, mode);
    try {
      let length = 0;
      while (length < bytes.length) {
        const count = await fileIo.write(file.fd, bytes.slice(length).buffer as ArrayBuffer);
        if (count <= 0) {
          throw new Error('A file took nothing');
        }
        length += count;
      }
      await fileIo.fsync(file.fd);
    } finally {
      await fileIo.close(file);
    }
    await this.move(path + '.tmp', path);
  }

  // Both notice commits and whole-directory isolation must be a single rename on this volume.
  async move(from: string, to: string): Promise<void> {
    await fileIo.rename(this.at(from), this.at(to));
  }

  async remove(path: string): Promise<void> {
    const target = this.at(path);
    const found = await unlessMissing<fileIo.Stat>(fileIo.stat(target));
    if (found === null) {
      return;
    }
    if (found.isDirectory()) {
      await fileIo.rmdir(target);
    } else {
      await fileIo.unlink(target);
    }
  }

  async list(path: string): Promise<string[]> {
    return await unlessMissing<string[]>(fileIo.listFile(this.at(path))) ?? [];
  }

  private at(path: string): string {
    return `${this.root}/${path}`;
  }

  private async makeFolder(path: string): Promise<void> {
    if (path.length <= this.root.length || await fileIo.access(path)) {
      return;
    }
    await this.makeFolder(path.substring(0, path.lastIndexOf('/')));
    try {
      await fileIo.mkdir(path);
    } catch (error) {
      if (codeOf(error as Error) !== FILE_EXISTS) {
        throw error as Error;
      }
    }
  }
}

function aesGcm(purpose: number): huks.HuksParam[] {
  return [
    { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_AES },
    { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_AES_KEY_SIZE_256 },
    { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: purpose },
    { tag: huks.HuksTag.HUKS_TAG_PADDING, value: huks.HuksKeyPadding.HUKS_PADDING_NONE },
    { tag: huks.HuksTag.HUKS_TAG_BLOCK_MODE, value: huks.HuksCipherMode.HUKS_MODE_GCM },
    STORAGE_LEVEL,
  ];
}

/** What it seals is the nonce, the ciphertext and the tag. */
export class SystemTeamSafe implements TeamSafe {
  /** The store works for one at a time: it only has a few sessions for an app. */
  private tail: Promise<void> = Promise.resolve();

  async seal(name: string, plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array> {
    if (!(await this.has(name))) {
      const both = huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT | huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT;
      const params = aesGcm(both);
      params.push({ tag: huks.HuksTag.HUKS_TAG_KEY_OVERRIDE, value: false });
      await huks.generateKeyItem(name, { properties: params });
    }
    const nonce = currentCryptoPrimitives().randomBytes(NONCE_BYTES);
    const params = aesGcm(huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT);
    params.push({ tag: huks.HuksTag.HUKS_TAG_NONCE, value: nonce });
    params.push({ tag: huks.HuksTag.HUKS_TAG_ASSOCIATED_DATA, value: bound });
    return concatBytes([nonce, await this.run(name, params, plain)]);
  }

  async open(name: string, sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | null> {
    if (sealed.length < NONCE_BYTES + TAG_BYTES || !(await this.has(name))) {
      return null;
    }
    // The store has one code for a file that is not its own and for its own trouble, which may be over the next time.
    for (let tries = 1; tries <= 2; tries++) {
      try {
        return await this.unseal(name, sealed, bound);
      } catch (error) {
        const isCrypto = codeOf(error as Error) === huks.HuksExceptionErrCode.HUKS_ERR_CODE_CRYPTO_FAIL;
        if (!isCrypto || !(await this.works(name))) {
          throw error as Error;
        }
      }
    }
    return null;
  }

  async forget(name: string): Promise<void> {
    try {
      await huks.deleteKeyItem(name, { properties: [STORAGE_LEVEL] });
    } catch (error) {
      if (codeOf(error as Error) !== huks.HuksExceptionErrCode.HUKS_ERR_CODE_ITEM_NOT_EXIST) {
        throw error as Error;
      }
    }
  }

  private has(name: string): Promise<boolean> {
    return huks.hasKeyItem(name, { properties: [STORAGE_LEVEL] });
  }

  private unseal(name: string, sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array> {
    const params = aesGcm(huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT);
    params.push({ tag: huks.HuksTag.HUKS_TAG_NONCE, value: sealed.slice(0, NONCE_BYTES) });
    params.push({ tag: huks.HuksTag.HUKS_TAG_ASSOCIATED_DATA, value: bound });
    params.push({ tag: huks.HuksTag.HUKS_TAG_AE_TAG, value: sealed.slice(sealed.length - TAG_BYTES) });
    return this.run(name, params, sealed.slice(NONCE_BYTES, sealed.length - TAG_BYTES));
  }

  /** Whether a key opens what it seals. */
  private async works(name: string): Promise<boolean> {
    const text = currentCryptoPrimitives().randomBytes(32);
    const again = await this.unseal(name, await this.seal(name, text, text), text);
    return encodeHex(again) === encodeHex(text);
  }

  private run(name: string, params: huks.HuksParam[], data: Uint8Array): Promise<Uint8Array> {
    const turn = this.tail.then((): Promise<Uint8Array> => this.runNow(name, params, data));
    this.tail = turn.then((): void => {}, (): void => {});
    return turn;
  }

  private async runNow(name: string, params: huks.HuksParam[], data: Uint8Array): Promise<Uint8Array> {
    const session = await huks.initSession(name, { properties: params });
    try {
      const parts: Uint8Array[] = [];
      let from = 0;
      while (data.length - from > PIECE_BYTES) {
        const piece = data.slice(from, from + PIECE_BYTES);
        const done = await huks.updateSession(session.handle, { properties: params, inData: piece });
        parts.push(done.outData as Uint8Array);
        from += PIECE_BYTES;
      }
      const last = await huks.finishSession(session.handle, { properties: params, inData: data.slice(from) });
      parts.push(last.outData as Uint8Array);
      return concatBytes(parts);
    } catch (error) {
      await huks.abortSession(session.handle, { properties: params }).catch((): void => {
        // What failed may have ended it.
      });
      throw error as Error;
    }
  }
}
