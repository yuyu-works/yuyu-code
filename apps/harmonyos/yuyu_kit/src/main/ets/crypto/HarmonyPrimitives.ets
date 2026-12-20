// HarmonyOS @kit.CryptoArchitectureKit adapter implementing CryptoPrimitives.
// Call registerHarmonyCrypto() once during EntryAbility startup on HarmonyOS devices.

import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { setCryptoPrimitives } from './Primitives';
import { concatBytes } from './BaseEncoding';
import type {
  AesGcmCipher,
  CryptoPrimitives,
  Ed25519KeyPair,
  X25519KeyPair,
} from './Primitives';

// SDK 26.0.1 Beta1 compares version-qualified @syscap tags (such as
// "CryptoFramework.Cipher [since 12]") literally. Phone, tablet, and 2in1
// all declare the underlying API 12 crypto capabilities. Keep the workaround
// on affected SDK calls so new calls still receive capability diagnostics.
const GCM_TAG_LEN = 16;

function privateKeyDer(raw: Uint8Array, algorithm: number): Uint8Array {
  if (raw.length !== 32) throw new Error('A curve25519 private key must be 32 bytes');
  return concatBytes([new Uint8Array([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
    0x03, 0x2b, 0x65, algorithm, 0x04, 0x22, 0x04, 0x20,
  ]), raw]);
}

function publicKeyDer(raw: Uint8Array, algorithm: number): Uint8Array {
  if (raw.length !== 32) throw new Error('A curve25519 public key must be 32 bytes');
  return concatBytes([new Uint8Array([
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, algorithm, 0x03, 0x21, 0x00,
  ]), raw]);
}

class HarmonyAesGcm implements AesGcmCipher {
  private readonly symKey: cryptoFramework.SymKey;

  constructor(symKey: cryptoFramework.SymKey) {
    this.symKey = symKey;
  }

  /** @throws If encryption or key initialization fails. */
  async seal(nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    // @SuppressWarnings syscap
    const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
    const params: cryptoFramework.GcmParamsSpec = {
      iv: { data: nonce },
      aad: { data: aad },
      authTag: { data: new Uint8Array(GCM_TAG_LEN) },
      algName: 'GcmParamsSpec',
    };
    // @SuppressWarnings syscap
    await cipher.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, this.symKey, params);
    // Even an empty update is required for the native GCM implementation to authenticate AAD.
    // @SuppressWarnings syscap
    const part = await cipher.update({ data: plaintext });
    // @SuppressWarnings syscap
    const finalTag = await cipher.doFinal(null);
    const body = part?.data ?? new Uint8Array(0);
    const tag = finalTag?.data ?? new Uint8Array(0);
    const combined = new Uint8Array(body.length + tag.length);
    combined.set(body, 0);
    combined.set(tag, body.length);
    return combined;
  }

  /** @throws If the ciphertext is malformed or authentication fails. */
  async open(nonce: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    if (ciphertext.length < GCM_TAG_LEN) {
      throw new Error('AES-GCM ciphertext is too short');
    }
    const body = ciphertext.subarray(0, ciphertext.length - GCM_TAG_LEN);
    const tag = ciphertext.subarray(ciphertext.length - GCM_TAG_LEN);
    // @SuppressWarnings syscap
    const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
    const params: cryptoFramework.GcmParamsSpec = {
      iv: { data: nonce },
      aad: { data: aad },
      authTag: { data: tag },
      algName: 'GcmParamsSpec',
    };
    // @SuppressWarnings syscap
    await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE, this.symKey, params);
    // @SuppressWarnings syscap
    const part = await cipher.update({ data: body });
    // @SuppressWarnings syscap
    const tail = await cipher.doFinal(null);
    const a = part?.data ?? new Uint8Array(0);
    const b = tail?.data ?? new Uint8Array(0);
    const plain = new Uint8Array(a.length + b.length);
    plain.set(a, 0);
    plain.set(b, a.length);
    return plain;
  }
}

export class HarmonyCryptoPrimitives implements CryptoPrimitives {
  readonly name: string = 'harmony-crypto-kit';

  /** @throws If the random source cannot generate the requested bytes. */
  randomBytes(length: number): Uint8Array {
    // @SuppressWarnings syscap
    const rand = cryptoFramework.createRandom();
    // @SuppressWarnings syscap
    return rand.generateRandomSync(length).data;
  }

  /** @throws If the digest operation fails. */
  async sha256(data: Uint8Array): Promise<Uint8Array> {
    // @SuppressWarnings syscap
    const md = cryptoFramework.createMd('SHA256');
    if (data.length > 0) {
      // @SuppressWarnings syscap
      await md.update({ data });
    }
    // @SuppressWarnings syscap
    return (await md.digest()).data;
  }

  /** @throws If key conversion or the MAC operation fails. */
  async hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    // @SuppressWarnings syscap
    const mac = cryptoFramework.createMac('SHA256');
    // @SuppressWarnings syscap
    const symKeyGen = cryptoFramework.createSymKeyGenerator('HMAC');
    // @SuppressWarnings syscap
    const symKey = await symKeyGen.convertKey({ data: key });
    // @SuppressWarnings syscap
    await mac.init(symKey);
    if (data.length > 0) {
      // @SuppressWarnings syscap
      await mac.update({ data });
    }
    // @SuppressWarnings syscap
    return (await mac.doFinal()).data;
  }

  /** @throws If the supplied AES key cannot be imported. */
  async aesGcm(key: Uint8Array): Promise<AesGcmCipher> {
    // @SuppressWarnings syscap
    const symKeyGen = cryptoFramework.createSymKeyGenerator('AES256');
    // @SuppressWarnings syscap
    const symKey = await symKeyGen.convertKey({ data: key });
    return new HarmonyAesGcm(symKey);
  }

  /** @throws If X25519 key generation or export fails. */
  async generateX25519KeyPair(): Promise<X25519KeyPair> {
    // @SuppressWarnings syscap
    const generator = cryptoFramework.createAsyKeyGenerator('X25519');
    // @SuppressWarnings syscap
    const pair = await generator.generateKeyPair();
    // @SuppressWarnings syscap
    const privBlob = pair.priKey.getEncoded();
    // @SuppressWarnings syscap
    const pubBlob = pair.pubKey.getEncoded();
    return {
      privateKey: privBlob.data.slice(privBlob.data.length - 32),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  /** @throws If X25519 key conversion or export fails. */
  async importX25519KeyPair(privateKey: Uint8Array): Promise<X25519KeyPair> {
    const basePoint = new Uint8Array(32);
    basePoint[0] = 9;
    return {
      privateKey: privateKey.slice(),
      publicKey: await this.x25519(privateKey, basePoint),
    };
  }

  /** @throws If key conversion or shared secret derivation fails. */
  async x25519(privateKey: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array> {
    // @SuppressWarnings syscap
    const generator = cryptoFramework.createAsyKeyGenerator('X25519');
    // @SuppressWarnings syscap
    const localPair = await generator.convertKey(null, { data: privateKeyDer(privateKey, 0x6e) });
    // @SuppressWarnings syscap
    const remotePair = await generator.convertKey({ data: publicKeyDer(publicKey, 0x6e) }, null);
    // @SuppressWarnings syscap
    const agreement = cryptoFramework.createKeyAgreement('X25519');
    // @SuppressWarnings syscap
    const secret = await agreement.generateSecret(localPair.priKey, remotePair.pubKey);
    if (secret.data.every((byte: number): boolean => byte === 0)) {
      throw new Error('X25519 shared secret is all zero');
    }
    return secret.data;
  }

  /** @throws If Ed25519 key generation or export fails. */
  async generateEd25519KeyPair(): Promise<Ed25519KeyPair> {
    // @SuppressWarnings syscap
    const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
    // @SuppressWarnings syscap
    const pair = await generator.generateKeyPair();
    // @SuppressWarnings syscap
    const privBlob = pair.priKey.getEncoded();
    // @SuppressWarnings syscap
    const pubBlob = pair.pubKey.getEncoded();
    return {
      seed: privBlob.data.slice(privBlob.data.length - 32),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  /** @throws If Ed25519 key conversion or export fails. */
  async importEd25519KeyPair(seed: Uint8Array): Promise<Ed25519KeyPair> {
    // @SuppressWarnings syscap
    const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
    // @SuppressWarnings syscap
    const pair = await generator.convertKey(null, { data: privateKeyDer(seed, 0x70) });
    // @SuppressWarnings syscap
    const pubBlob = pair.pubKey.getEncoded();
    return {
      seed: seed.slice(),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  /** @throws If key conversion or signing fails. */
  async ed25519Sign(seed: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    // @SuppressWarnings syscap
    const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
    // @SuppressWarnings syscap
    const pair = await generator.convertKey(null, { data: privateKeyDer(seed, 0x70) });
    // @SuppressWarnings syscap
    const signer = cryptoFramework.createSign('Ed25519');
    // @SuppressWarnings syscap
    await signer.init(pair.priKey);
    // @SuppressWarnings syscap
    return (await signer.sign({ data })).data;
  }

  async ed25519Verify(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
    try {
      // @SuppressWarnings syscap
      const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
      // @SuppressWarnings syscap
      const pair = await generator.convertKey({ data: publicKeyDer(publicKey, 0x70) }, null);
      // @SuppressWarnings syscap
      const verifier = cryptoFramework.createVerify('Ed25519');
      // @SuppressWarnings syscap
      await verifier.init(pair.pubKey);
      // @SuppressWarnings syscap
      return await verifier.verify({ data }, { data: signature });
    } catch {
      return false;
    }
  }
}

export function registerHarmonyCrypto(): void {
  setCryptoPrimitives(new HarmonyCryptoPrimitives());
}
