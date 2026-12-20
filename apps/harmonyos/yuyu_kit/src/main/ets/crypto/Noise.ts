// Noise Protocol Framework (rev. 34) handshakes for Kettu:
// - Noise_IK_25519_AESGCM_SHA256 for paired devices
// - Noise_IKpsk1_25519_AESGCM_SHA256 for pairing with a pre-shared secret

import { concatBytes, utf8Encode } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type {
  AesGcmCipher,
  CryptoPrimitives,
  X25519KeyPair,
} from './Primitives';

const DHLEN = 32;
const HASHLEN = 32;
const TAGLEN = 16;

export const MAX_NOISE_MESSAGE = 65535;
export const NOISE_PROLOGUE: Uint8Array = utf8Encode('kettu-channel/1');

export type NoisePattern = 'IK' | 'IKpsk1';
export type NoiseRole = 'initiator' | 'responder';

export interface NoiseHandshakeOptions {
  pattern: NoisePattern;
  role: NoiseRole;
  staticKey: X25519KeyPair;
  remoteStaticKey?: Uint8Array;
  psk?: Uint8Array;
  prologue?: Uint8Array;
  ephemeral?: X25519KeyPair;
  accept?: (publicKey: Uint8Array) => boolean | Promise<boolean>;
}

export interface TransportCiphers {
  send: CipherState;
  receive: CipherState;
}

type NoiseToken = 'e' | 's' | 'ee' | 'es' | 'se' | 'ss' | 'psk';

const IK_MESSAGES: NoiseToken[][] = [
  ['e', 'es', 's', 'ss'],
  ['e', 'ee', 'se'],
];

const IKPSK1_MESSAGES: NoiseToken[][] = [
  ['e', 'es', 's', 'ss', 'psk'],
  ['e', 'ee', 'se'],
];

const EMPTY = new Uint8Array(0);
const MAX_NONCE = 9007199254740991; // Number.MAX_SAFE_INTEGER
const REKEY_NONCE = new Uint8Array([0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255]);

async function hkdfNoise(
  primitives: CryptoPrimitives,
  chainingKey: Uint8Array,
  input: Uint8Array,
  outputs: number
): Promise<Uint8Array[]> {
  const tempKey = await primitives.hmacSha256(chainingKey, input);
  const out: Uint8Array[] = [];
  let previous: Uint8Array = EMPTY;
  for (let i = 1; i <= outputs; i++) {
    const suffix = new Uint8Array([i]);
    const next = await primitives.hmacSha256(tempKey, concatBytes([previous, suffix]));
    out.push(next);
    previous = next;
  }
  return out;
}

/** AES-256-GCM cipher state with Noise's 32 zero-bit + 64-bit big-endian counter nonce. */
export class CipherState {
  private cipherPromise: Promise<AesGcmCipher> | null;
  private nonce: number = 0;
  private readonly primitives: CryptoPrimitives;

  constructor(key: Uint8Array | null = null, primitives: CryptoPrimitives = currentCryptoPrimitives()) {
    this.primitives = primitives;
    this.cipherPromise = key !== null ? primitives.aesGcm(key) : null;
  }

  get hasKey(): boolean {
    return this.cipherPromise !== null;
  }

  async encrypt(plaintext: Uint8Array, ad: Uint8Array = EMPTY): Promise<Uint8Array> {
    if (this.cipherPromise === null) {
      return plaintext.slice();
    }
    if (plaintext.length + TAGLEN > MAX_NOISE_MESSAGE) {
      throw new Error('Noise message is too long');
    }
    const pending = this.cipherPromise;
    const iv = this.nextNonce();
    const cipher = await pending;
    return cipher.seal(iv, plaintext, ad);
  }

  async decrypt(ciphertext: Uint8Array, ad: Uint8Array = EMPTY): Promise<Uint8Array> {
    if (this.cipherPromise === null) {
      return ciphertext.slice();
    }
    if (ciphertext.length > MAX_NOISE_MESSAGE) {
      throw new Error('Noise message is too long');
    }
    const pending = this.cipherPromise;
    const iv = this.nextNonce();
    const cipher = await pending;
    try {
      return await cipher.open(iv, ciphertext, ad);
    } catch {
      throw new Error('Noise message failed to decrypt');
    }
  }

  rekey(): Promise<void> {
    const currentPromise = this.cipherPromise;
    if (currentPromise === null) {
      throw new Error('A cipher without a key cannot rekey');
    }
    const nextPromise = currentPromise.then(async (current: AesGcmCipher): Promise<AesGcmCipher> => {
      const zeros = new Uint8Array(32);
      const out = await current.seal(REKEY_NONCE, zeros, EMPTY);
      return this.primitives.aesGcm(out.subarray(0, 32));
    });
    this.cipherPromise = nextPromise;
    return nextPromise.then(() => undefined);
  }

  private nextNonce(): Uint8Array {
    if (this.nonce >= MAX_NONCE) {
      throw new Error('Noise nonce is exhausted');
    }
    const iv = new Uint8Array(12);
    const view = new DataView(iv.buffer);
    const high = Math.floor(this.nonce / 4294967296);
    const low = this.nonce % 4294967296;
    view.setUint32(4, high, false);
    view.setUint32(8, low, false);
    this.nonce++;
    return iv;
  }
}

class SymmetricState {
  private cipher: CipherState;
  private readonly primitives: CryptoPrimitives;
  private chainingKey: Uint8Array;
  private hash: Uint8Array;

  private constructor(primitives: CryptoPrimitives, chainingKey: Uint8Array, hash: Uint8Array) {
    this.primitives = primitives;
    this.chainingKey = chainingKey;
    this.hash = hash;
    this.cipher = new CipherState(null, primitives);
  }

  static async create(primitives: CryptoPrimitives, protocolName: string): Promise<SymmetricState> {
    const nameBytes = utf8Encode(protocolName);
    let hash: Uint8Array;
    if (nameBytes.length <= HASHLEN) {
      hash = new Uint8Array(HASHLEN);
      hash.set(nameBytes, 0);
    } else {
      hash = await primitives.sha256(nameBytes);
    }
    return new SymmetricState(primitives, hash, hash);
  }

  get hasKey(): boolean {
    return this.cipher.hasKey;
  }

  get handshakeHash(): Uint8Array {
    return this.hash;
  }

  async mixKey(input: Uint8Array): Promise<void> {
    const outputs = await hkdfNoise(this.primitives, this.chainingKey, input, 2);
    this.chainingKey = outputs[0];
    this.cipher = new CipherState(outputs[1], this.primitives);
  }

  async mixHash(data: Uint8Array): Promise<void> {
    this.hash = await this.primitives.sha256(concatBytes([this.hash, data]));
  }

  async mixKeyAndHash(input: Uint8Array): Promise<void> {
    const outputs = await hkdfNoise(this.primitives, this.chainingKey, input, 3);
    this.chainingKey = outputs[0];
    await this.mixHash(outputs[1]);
    this.cipher = new CipherState(outputs[2], this.primitives);
  }

  async encryptAndHash(plaintext: Uint8Array): Promise<Uint8Array> {
    const ciphertext = await this.cipher.encrypt(plaintext, this.hash);
    await this.mixHash(ciphertext);
    return ciphertext;
  }

  async decryptAndHash(ciphertext: Uint8Array): Promise<Uint8Array> {
    const plaintext = await this.cipher.decrypt(ciphertext, this.hash);
    await this.mixHash(ciphertext);
    return plaintext;
  }

  async split(): Promise<CipherState[]> {
    const outputs = await hkdfNoise(this.primitives, this.chainingKey, EMPTY, 2);
    return [
      new CipherState(outputs[0], this.primitives),
      new CipherState(outputs[1], this.primitives),
    ];
  }
}

export class NoiseHandshake {
  private readonly options: NoiseHandshakeOptions;
  private readonly primitives: CryptoPrimitives;
  private readonly symmetric: SymmetricState;
  private readonly messages: NoiseToken[][];
  private readonly psk: Uint8Array | null;
  private ephemeral: X25519KeyPair | null = null;
  private remoteEphemeral: Uint8Array | null = null;
  private remoteStatic: Uint8Array | null;
  private index: number = 0;
  private failed: boolean = false;
  private didSplit: boolean = false;

  private constructor(
    options: NoiseHandshakeOptions,
    primitives: CryptoPrimitives,
    symmetric: SymmetricState
  ) {
    this.options = options;
    this.primitives = primitives;
    this.symmetric = symmetric;
    this.messages = options.pattern === 'IKpsk1' ? IKPSK1_MESSAGES : IK_MESSAGES;
    this.psk = options.psk !== undefined ? options.psk : null;
    this.remoteStatic =
      options.role === 'initiator' && options.remoteStaticKey !== undefined
        ? options.remoteStaticKey.slice()
        : null;
  }

  static async create(options: NoiseHandshakeOptions): Promise<NoiseHandshake> {
    const needsPsk = options.pattern === 'IKpsk1';
    if (needsPsk !== (options.psk !== undefined)) {
      throw new Error(`Noise ${options.pattern} ${needsPsk ? 'requires' : 'takes no'} pre-shared key`);
    }
    if (options.psk !== undefined && options.psk.length !== 32) {
      throw new Error('A pre-shared key must be 32 bytes');
    }
    if (options.staticKey.publicKey.length !== DHLEN) {
      throw new Error('A static public key must be 32 bytes');
    }
    if (options.role === 'initiator') {
      if (options.remoteStaticKey === undefined || options.remoteStaticKey.length !== DHLEN) {
        throw new Error('Initiator requires a 32-byte remote static public key');
      }
    }
    const primitives = currentCryptoPrimitives();
    const symmetric = await SymmetricState.create(
      primitives,
      `Noise_${options.pattern}_25519_AESGCM_SHA256`
    );
    await symmetric.mixHash(options.prologue !== undefined ? options.prologue : NOISE_PROLOGUE);
    const responderStatic =
      options.role === 'initiator'
        ? (options.remoteStaticKey as Uint8Array)
        : options.staticKey.publicKey;
    await symmetric.mixHash(responderStatic);
    return new NoiseHandshake(options, primitives, symmetric);
  }

  get finished(): boolean {
    return this.index === this.messages.length;
  }

  get remoteStaticKey(): Uint8Array | null {
    return this.remoteStatic;
  }

  get handshakeHash(): Uint8Array {
    if (!this.finished) {
      throw new Error('Noise handshake is not finished');
    }
    return this.symmetric.handshakeHash;
  }

  writeMessage(payload: Uint8Array = EMPTY): Promise<Uint8Array> {
    return this.step(true, async (): Promise<Uint8Array> => {
      const parts: Uint8Array[] = [];
      const pattern = this.messages[this.index];
      for (let i = 0; i < pattern.length; i++) {
        const token = pattern[i];
        if (token === 'e') {
          this.ephemeral =
            this.options.ephemeral !== undefined
              ? this.options.ephemeral
              : await this.primitives.generateX25519KeyPair();
          parts.push(this.ephemeral.publicKey);
          await this.mixEphemeral(this.ephemeral.publicKey);
        } else if (token === 's') {
          parts.push(await this.symmetric.encryptAndHash(this.options.staticKey.publicKey));
        } else {
          await this.mixToken(token);
        }
      }
      parts.push(await this.symmetric.encryptAndHash(payload));
      const message = concatBytes(parts);
      if (message.length > MAX_NOISE_MESSAGE) {
        throw new Error('Noise message is too long');
      }
      return message;
    });
  }

  readMessage(message: Uint8Array): Promise<Uint8Array> {
    return this.step(false, async (): Promise<Uint8Array> => {
      if (message.length > MAX_NOISE_MESSAGE) {
        throw new Error('Noise message is too long');
      }
      let offset = 0;
      const take = (length: number): Uint8Array => {
        if (offset + length > message.length) {
          throw new Error('Noise message is too short');
        }
        const slice = message.slice(offset, offset + length);
        offset += length;
        return slice;
      };
      const pattern = this.messages[this.index];
      for (let i = 0; i < pattern.length; i++) {
        const token = pattern[i];
        if (token === 'e') {
          this.remoteEphemeral = take(DHLEN);
          await this.mixEphemeral(this.remoteEphemeral);
        } else if (token === 's') {
          const length = this.symmetric.hasKey ? DHLEN + TAGLEN : DHLEN;
          const remoteStatic = await this.symmetric.decryptAndHash(take(length));
          if (this.options.role === 'responder' && this.options.accept !== undefined) {
            const allowed = await this.options.accept(remoteStatic);
            if (!allowed) {
              throw new Error('Noise static key was refused');
            }
          }
          this.remoteStatic = remoteStatic;
        } else {
          await this.mixToken(token);
        }
      }
      return this.symmetric.decryptAndHash(message.subarray(offset));
    });
  }

  async split(): Promise<TransportCiphers> {
    if (!this.finished || this.failed) {
      throw new Error('Noise handshake is not finished');
    }
    if (this.didSplit) {
      throw new Error('Noise handshake is already split');
    }
    this.didSplit = true;
    const ciphers = await this.symmetric.split();
    if (this.options.role === 'initiator') {
      return { send: ciphers[0], receive: ciphers[1] };
    }
    return { send: ciphers[1], receive: ciphers[0] };
  }

  private async step(writing: boolean, run: () => Promise<Uint8Array>): Promise<Uint8Array> {
    if (this.failed) {
      throw new Error('Noise handshake has failed');
    }
    if (this.finished) {
      throw new Error('Noise handshake is finished');
    }
    const initiatorTurn = this.index % 2 === 0;
    const isMyTurn = initiatorTurn === (this.options.role === 'initiator');
    if (writing !== isMyTurn) {
      throw new Error(`Noise handshake is waiting to ${writing ? 'read' : 'write'} a message`);
    }
    this.failed = true;
    const out = await run();
    this.failed = false;
    this.index++;
    return out;
  }

  private async mixEphemeral(publicKey: Uint8Array): Promise<void> {
    await this.symmetric.mixHash(publicKey);
    if (this.psk !== null) {
      await this.symmetric.mixKey(publicKey);
    }
  }

  private async mixToken(token: NoiseToken): Promise<void> {
    if (token === 'psk') {
      if (this.psk === null) {
        throw new Error('Noise PSK token missing pre-shared key');
      }
      await this.symmetric.mixKeyAndHash(this.psk);
      return;
    }
    const initiator = this.options.role === 'initiator';
    const mine = initiator ? token.charAt(0) : token.charAt(1);
    const theirs = initiator ? token.charAt(1) : token.charAt(0);
    const local = mine === 'e' ? this.ephemeral : this.options.staticKey;
    const remote = theirs === 'e' ? this.remoteEphemeral : this.remoteStatic;
    if (local === null || remote === null) {
      throw new Error(`Noise token ${token} is missing a key`);
    }
    const shared = await this.primitives.x25519(local.privateKey, remote);
    await this.symmetric.mixKey(shared);
  }
}
