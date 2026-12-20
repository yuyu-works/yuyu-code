// Platform-agnostic cryptographic primitives for Noise, relay signing, and sealed push envelopes.
// HarmonyOS runtime injects @kit.CryptoArchitectureKit via setCryptoPrimitives();
// Node.js / Web tests use WebCrypto automatically.

import { decodeBase64Url } from './BaseEncoding';

export interface X25519KeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface Ed25519KeyPair {
  seed: Uint8Array;
  publicKey: Uint8Array;
}

export interface AesGcmCipher {
  seal(nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  open(nonce: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
}

export interface CryptoPrimitives {
  readonly name: string;
  randomBytes(length: number): Uint8Array;
  sha256(data: Uint8Array): Promise<Uint8Array>;
  hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  aesGcm(key: Uint8Array): Promise<AesGcmCipher>;
  generateX25519KeyPair(): Promise<X25519KeyPair>;
  importX25519KeyPair(privateKey: Uint8Array): Promise<X25519KeyPair>;
  x25519(privateKey: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array>;
  generateEd25519KeyPair(): Promise<Ed25519KeyPair>;
  importEd25519KeyPair(seed: Uint8Array): Promise<Ed25519KeyPair>;
  ed25519Sign(seed: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  ed25519Verify(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
}

const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
]);

const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function wrapPkcs8(prefix: Uint8Array, rawKey: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(prefix.length + rawKey.length);
  out.set(prefix, 0);
  out.set(rawKey, prefix.length);
  return out.buffer;
}

function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc |= bytes[i];
  }
  return acc === 0;
}

class WebCryptoPrimitives implements CryptoPrimitives {
  readonly name: string = 'webcrypto';

  randomBytes(length: number): Uint8Array {
    const out = new Uint8Array(length);
    globalThis.crypto.getRandomValues(out);
    return out;
  }

  async sha256(data: Uint8Array): Promise<Uint8Array> {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(data));
    return new Uint8Array(digest);
  }

  async hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const hmacKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(key),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await globalThis.crypto.subtle.sign('HMAC', hmacKey, toArrayBuffer(data));
    return new Uint8Array(sig);
  }

  async aesGcm(key: Uint8Array): Promise<AesGcmCipher> {
    const aesKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(key),
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt']
    );
    return {
      async seal(nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
        const result = await globalThis.crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: toArrayBuffer(nonce),
            additionalData: toArrayBuffer(aad),
            tagLength: 128,
          },
          aesKey,
          toArrayBuffer(plaintext)
        );
        return new Uint8Array(result);
      },

      async open(nonce: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
        const result = await globalThis.crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: toArrayBuffer(nonce),
            additionalData: toArrayBuffer(aad),
            tagLength: 128,
          },
          aesKey,
          toArrayBuffer(ciphertext)
        );
        return new Uint8Array(result);
      }
    };
  }

  async generateX25519KeyPair(): Promise<X25519KeyPair> {
    const seed = this.randomBytes(32);
    return this.importX25519KeyPair(seed);
  }

  async importX25519KeyPair(privateKey: Uint8Array): Promise<X25519KeyPair> {
    if (privateKey.length !== 32) {
      throw new RangeError('An X25519 private key must be 32 bytes');
    }
    const pkcs8 = wrapPkcs8(X25519_PKCS8_PREFIX, privateKey);
    const cryptoKey = await globalThis.crypto.subtle.importKey('pkcs8', pkcs8, 'X25519', true, ['deriveBits']);
    const jwk = await globalThis.crypto.subtle.exportKey('jwk', cryptoKey);
    const publicKey = decodeBase64Url(jwk.x ?? '');
    if (!publicKey || publicKey.length !== 32) {
      throw new Error('Failed to derive X25519 public key');
    }
    return {
      privateKey: privateKey.slice(),
      publicKey,
    };
  }

  async x25519(privateKey: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array> {
    if (privateKey.length !== 32 || publicKey.length !== 32) {
      throw new RangeError('X25519 keys must be 32 bytes');
    }
    const priv = await globalThis.crypto.subtle.importKey(
      'pkcs8',
      wrapPkcs8(X25519_PKCS8_PREFIX, privateKey),
      'X25519',
      false,
      ['deriveBits']
    );
    const pub = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(publicKey),
      'X25519',
      false,
      []
    );
    const shared = new Uint8Array(
      await globalThis.crypto.subtle.deriveBits({ name: 'X25519', public: pub }, priv, 256)
    );
    if (isAllZero(shared)) {
      throw new Error('Noise key exchange produced an all-zero shared secret');
    }
    return shared;
  }

  async generateEd25519KeyPair(): Promise<Ed25519KeyPair> {
    const seed = this.randomBytes(32);
    return this.importEd25519KeyPair(seed);
  }

  async importEd25519KeyPair(seed: Uint8Array): Promise<Ed25519KeyPair> {
    if (seed.length !== 32) {
      throw new RangeError('An Ed25519 seed must be 32 bytes');
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'pkcs8',
      wrapPkcs8(ED25519_PKCS8_PREFIX, seed),
      'Ed25519',
      true,
      ['sign']
    );
    const jwk = await globalThis.crypto.subtle.exportKey('jwk', cryptoKey);
    const publicKey = decodeBase64Url(jwk.x ?? '');
    if (!publicKey || publicKey.length !== 32) {
      throw new Error('Failed to derive Ed25519 public key');
    }
    return {
      seed: seed.slice(),
      publicKey,
    };
  }

  async ed25519Sign(seed: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    if (seed.length !== 32) {
      throw new RangeError('An Ed25519 seed must be 32 bytes');
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'pkcs8',
      wrapPkcs8(ED25519_PKCS8_PREFIX, seed),
      'Ed25519',
      false,
      ['sign']
    );
    const sig = await globalThis.crypto.subtle.sign('Ed25519', cryptoKey, toArrayBuffer(data));
    return new Uint8Array(sig);
  }

  async ed25519Verify(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
    if (publicKey.length !== 32 || signature.length !== 64) {
      return false;
    }
    try {
      const cryptoKey = await globalThis.crypto.subtle.importKey(
        'raw',
        toArrayBuffer(publicKey),
        'Ed25519',
        false,
        ['verify']
      );
      return await globalThis.crypto.subtle.verify(
        'Ed25519',
        cryptoKey,
        toArrayBuffer(signature),
        toArrayBuffer(data)
      );
    } catch {
      return false;
    }
  }
}

let activePrimitives: CryptoPrimitives = new WebCryptoPrimitives();

export function currentCryptoPrimitives(): CryptoPrimitives {
  return activePrimitives;
}

export function setCryptoPrimitives(primitives: CryptoPrimitives): CryptoPrimitives {
  const previous = activePrimitives;
  activePrimitives = primitives;
  return previous;
}
