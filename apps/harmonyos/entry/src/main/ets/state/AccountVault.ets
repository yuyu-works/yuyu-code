import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { fileIo } from '@kit.CoreFileKit';
import { AccountError, AccountVault, decodeBase64Url, encodeBase64Url, utf8Decode, utf8Encode } from '@yuyu/kit';


export class SecureAccountVault implements AccountVault {
  private path: string = '';
  private scopeDir: string = '';
  private keyAlias: string = 'kettu-account-key-v1';
  private aad: string = 'kettu-account-v1';

  initialize(filesDir: string, scopeKey: string = 'official'): void {
    const clean = scopeKey.trim();
    if (clean.length === 0 || clean === 'official') {
      this.scopeDir = '';
      this.path = `${filesDir}/account-v1.sealed`;
      this.keyAlias = 'kettu-account-key-v1';
      this.aad = 'kettu-account-v1';
      return;
    }
    const safe = clean.replace(/[^a-zA-Z0-9_-]/g, '_');
    this.scopeDir = `${filesDir}/instances/${safe}`;
    this.path = `${this.scopeDir}/account-v1.sealed`;
    this.keyAlias = `yuyu-inst-account-key-${safe}`;
    this.aad = `yuyu-instance-account-v1:${safe}`;
  }

  static purgeScope(filesDir: string, scopeKey: string): void {
    const clean = scopeKey.trim();
    if (filesDir.length === 0 || clean.length === 0 || clean === 'official') {
      return;
    }
    const safe = clean.replace(/[^a-zA-Z0-9_-]/g, '_');
    const sealedPath = `${filesDir}/instances/${safe}/account-v1.sealed`;
    const tempPath = `${sealedPath}.tmp`;
    try {
      if (fileIo.accessSync(sealedPath)) {
        fileIo.unlinkSync(sealedPath);
      }
    } catch {
      // Best-effort cleanup of scoped vault file.
    }
    try {
      if (fileIo.accessSync(tempPath)) {
        fileIo.unlinkSync(tempPath);
      }
    } catch {
      // Best-effort cleanup of temp file.
    }
    try {
      const query: asset.AssetMap = new Map();
      query.set(asset.Tag.ALIAS, utf8Encode(`yuyu-inst-account-key-${safe}`));
      asset.removeSync(query);
    } catch {
      // Ignore NOT_FOUND or unavailable asset store during removal.
    }
  }

  read(): string | null {
    try {
      if (this.path.length === 0) {
        throw new AccountError('storage');
      }
      if (!fileIo.accessSync(this.path)) {
        return null;
      }
      if (fileIo.statSync(this.path).size > 128 * 1024) {
        throw new AccountError('storage');
      }
      const sealed = decodeBase64Url(fileIo.readTextSync(this.path));
      if (sealed === null || sealed.length < 29) {
        throw new AccountError('storage');
      }
      const parameters: cryptoFramework.GcmParamsSpec = {
        algName: 'GcmParamsSpec', iv: { data: sealed.slice(0, 12) },
        aad: { data: utf8Encode(this.aad) }, authTag: { data: sealed.slice(-16) },
      };
      // @SuppressWarnings syscap
      const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
      // @SuppressWarnings syscap
      cipher.initSync(cryptoFramework.CryptoMode.DECRYPT_MODE, this.key(false), parameters);
      // @SuppressWarnings syscap
      return utf8Decode(cipher.doFinalSync({ data: sealed.slice(12, -16) }).data);
    } catch {
      throw new AccountError('storage');
    }
  }

  write(value: string): void {
    try {
      if (this.path.length === 0) {
        throw new AccountError('storage');
      }
      if (this.scopeDir.length > 0) {
        this.ensureScopeDir();
      }
      const nonce = cryptoFramework.createRandom().generateRandomSync(12).data;
      const parameters: cryptoFramework.GcmParamsSpec = {
        algName: 'GcmParamsSpec', iv: { data: nonce },
        aad: { data: utf8Encode(this.aad) }, authTag: { data: new Uint8Array(16) },
      };
      // @SuppressWarnings syscap
      const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
      // @SuppressWarnings syscap
      cipher.initSync(cryptoFramework.CryptoMode.ENCRYPT_MODE, this.key(true), parameters);
      // @SuppressWarnings syscap
      const encrypted = cipher.doFinalSync({ data: utf8Encode(value) }).data;
      const sealed = new Uint8Array(nonce.length + encrypted.length);
      sealed.set(nonce);
      sealed.set(encrypted, nonce.length);
      const encoded = encodeBase64Url(sealed);
      if (encoded.length > 128 * 1024) {
        throw new AccountError('storage');
      }
      const temporary = `${this.path}.tmp`;
      const file = fileIo.openSync(temporary, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        if (fileIo.writeSync(file.fd, encoded) !== encoded.length) {
          throw new AccountError('storage');
        }
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      // A failed write leaves the previous complete encrypted account record intact.
      fileIo.renameSync(temporary, this.path);
    } catch {
      throw new AccountError('storage');
    }
  }

  private ensureScopeDir(): void {
    const segments: string[] = [];
    let current = this.scopeDir;
    while (current.length > 1 && !fileIo.accessSync(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) {
        break;
      }
      current = current.substring(0, slash);
    }
    for (let i = 0; i < segments.length; i++) {
      fileIo.mkdirSync(segments[i]);
    }
  }

  private key(create: boolean): cryptoFramework.SymKey {
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.ALIAS, utf8Encode(this.keyAlias));
    attributes.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    let bytes: Uint8Array;
    try {
      const rows = asset.querySync(attributes);
      if (rows.length === 0) {
        throw new AccountError('storage');
      }
      bytes = rows[0].get(asset.Tag.SECRET) as Uint8Array;
    } catch (error) {
      if (!create || (error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
        throw new AccountError('storage');
      }
      bytes = cryptoFramework.createRandom().generateRandomSync(32).data;
      attributes.delete(asset.Tag.RETURN_TYPE);
      attributes.set(asset.Tag.SECRET, bytes);
      attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
      attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
      attributes.set(asset.Tag.WRAP_TYPE, asset.WrapType.NEVER);
      asset.addSync(attributes);
    }
    if (bytes.length !== 32) {
      throw new AccountError('storage');
    }
    // @SuppressWarnings syscap
    return cryptoFramework.createSymKeyGenerator('AES256').convertKeySync({ data: bytes });
  }
}
