import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { fileIo } from '@kit.CoreFileKit';
import type { RelayVault } from '@yuyu/kit';
import { AccountError, AccountVault, decodeBase64Url, encodeBase64Url, SessionSecret, SessionVault, utf8Decode, utf8Encode } from '@yuyu/kit';

function safeScope(scopeKey: string): string {
  return scopeKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * The secrets of the sign-in to one company server that renews it. Asset Store keeps them encrypted, gives them to no
 * other app and, as asked for here, never to another device.
 */
export class SecureSessionVault implements SessionVault {
  readonly scope: string;

  constructor(scopeKey: string) {
    this.scope = scopeKey.trim();
  }

  read(secret: SessionSecret): string | null {
    const query = this.query(secret);
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows = asset.querySync(query);
      if (rows.length > 0) {
        return utf8Decode(rows[0].get(asset.Tag.SECRET) as Uint8Array);
      }
    } catch (error) {
      if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) {
        return null;
      }
    }
    throw new AccountError('storage');
  }

  write(secret: SessionSecret, value: string): void {
    const attributes = this.query(secret);
    attributes.set(asset.Tag.SECRET, utf8Encode(value));
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    attributes.set(asset.Tag.WRAP_TYPE, asset.WrapType.NEVER);
    attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    try {
      asset.addSync(attributes);
    } catch {
      throw new AccountError('storage');
    }
  }

  remove(secret: SessionSecret): void {
    try {
      asset.removeSync(this.query(secret));
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
        throw new AccountError('storage');
      }
    }
  }

  private query(secret: SessionSecret): asset.AssetMap {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, utf8Encode(`yuyu-inst-${secret === 'session' ? 'session' : 'sign-in'}-${safeScope(this.scope)}`));
    return query;
  }
}

export class SecureAccountVault implements AccountVault {
  /** A disposable, device-only cache. The sign-in binding is authenticated, never written. */
  static relayVault(cacheDir: string): RelayVault {
    const path = `${cacheDir}/relay-v1.sealed`;
    const alias = 'yuyu-relay-key-v1';
    const invalid = path + '.invalid';
    const scope = (binding: string): string => {
      const md = cryptoFramework.createMd('SHA256');
      md.updateSync({ data: utf8Encode(binding) });
      return encodeBase64Url(md.digestSync().data) + '/';
    };
    const bound = (binding: string): SecureAccountVault => {
      const record = new SecureAccountVault();
      record.path = path;
      record.keyAlias = alias;
      record.aad = 'yuyu-relay-v1:' + binding;
      return record;
    };
    return {
      read: (binding: string): string | null => bound(binding).read(),
      readInvalidation: (binding: string): string | null => {
        if (!fileIo.accessSync(invalid)) return null;
        const prefix = scope(binding);
        const marker = fileIo.readTextSync(invalid);
        return marker.startsWith(prefix) ? marker.slice(prefix.length) : null;
      },
      writeInvalidation: (binding: string, marker: string | null): void => {
        if (!marker) {
          if (fileIo.accessSync(invalid)) fileIo.unlinkSync(invalid);
          return;
        }
        // Only fingerprints go here. The marker must work even when Asset Store is locked.
        const encoded = scope(binding) + marker;
        const temp = invalid + '.tmp';
        const file = fileIo.openSync(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
        try {
          if (fileIo.writeSync(file.fd, encoded) !== encoded.length) throw new AccountError('storage');
          fileIo.fsyncSync(file.fd);
        } finally {
          fileIo.closeSync(file);
        }
        fileIo.renameSync(temp, invalid);
      },
      write: (binding: string, value: string): void => bound(binding).write(value),
      remove: (): void => {
        // Destroy the key independently: an undeletable file must not revive a refused token.
        const query: asset.AssetMap = new Map();
        query.set(asset.Tag.ALIAS, utf8Encode(alias));
        let removedKey = false;
        try {
          asset.removeSync(query);
          removedKey = true;
        } catch {
          // Still remove the sealed files if Asset Store is unavailable.
        }
        for (const file of [path, path + '.tmp']) {
          try {
            if (fileIo.accessSync(file)) fileIo.unlinkSync(file);
          } catch {
            if (!removedKey && file === path) throw new AccountError('storage');
          }
        }
      },
    };
  }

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
    const safe = safeScope(clean);
    this.scopeDir = `${filesDir}/instances/${safe}`;
    this.path = `${this.scopeDir}/account-v1.sealed`;
    this.keyAlias = `yuyu-inst-account-key-${safe}`;
    this.aad = `yuyu-instance-account-v1:${safe}`;
  }

  static purgeScope(filesDir: string, scopeKey: string): void {
    const clean = scopeKey.trim();
    if (clean === 'official') return;
    if (filesDir.length === 0 || !/^inst_[0-9a-f]{24}$/.test(clean)) throw new AccountError('storage');
    const safe = safeScope(clean);
    const sealedPath = `${filesDir}/instances/${safe}/account-v1.sealed`;
    let incomplete = false;
    // No recursive removal here. Other files in the server directory can belong to the user.
    for (const path of [sealedPath, sealedPath + '.tmp']) {
      try {
        if (fileIo.accessSync(path)) fileIo.unlinkSync(path);
      } catch {
        incomplete = true;
      }
    }
    try {
      const query: asset.AssetMap = new Map();
      query.set(asset.Tag.ALIAS, utf8Encode(`yuyu-inst-account-key-${safe}`));
      asset.removeSync(query);
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) incomplete = true;
    }
    const secrets: SessionSecret[] = ['session', 'signIn'];
    for (let i = 0; i < secrets.length; i++) {
      try {
        new SecureSessionVault(clean).remove(secrets[i]);
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw new AccountError('storage');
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
