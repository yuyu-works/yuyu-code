// Pairing with a computer of the same Kettu account without a code, as the hosts define it:
// the relay lists the account's computers, the device runs Noise IK with the discovery
// prologue to the listed key, and both sides show a six-digit code built from a
// commit-then-reveal exchange. The device's user confirms the code matches, which catches a
// relay that listed a key of its own; the computer's owner adds the device, which shows
// they control it and want it.

import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import { NoiseHandshake } from '../crypto/Noise';
import type { X25519KeyPair } from '../crypto/Primitives';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { EncryptedChannel } from './Channel';
import type { ChannelCompression, ChannelMessage } from './Channel';
import type { DiscoveryPairGroup, DiscoveryTranscript, GroupTranscriptInput } from './Discovery';
import { DISCOVER_PROLOGUE, groupCodeOf, pairCode, pairCommit } from './Discovery';
import { isOwnRelayDiscoveredHost } from './AccountDevices';
import type { AccountHost, AccountHostRelay } from './AccountDevices';
import { HostClosedError, dialRelays, RelayDialCancelledError, RelayDialCredentials, waitForRelayToken } from './RelayDial';
import type { RelayAttempt, RelayCredentialCheck, RelayEndpoint } from './RelayDial';
import { parseHostWelcome } from './HostConnection';
import { isRelayHostId, parseHttpOrigin, RELAY_STAGGER_MS, RELAY_URL, trustedRelay } from './Relay';
import { isValidPin, pinnedTarget } from './RelayPin';
import type { PairedHost } from './HostConnection';
import type { HelloMessage, OwnRelayEndpoint } from './ProtocolTypes';
import { CancelController } from '../transport/Transport';
import { dialOwnRelay } from '../transport/OwnRelayAccess';
import type { OwnRelayAccess } from '../transport/OwnRelayAccess';
import type { CancelSignal, FrameTransport, TransportDialer } from '../transport/Transport';
import { isForbiddenOwnRelayHost } from '../yuyu/YuyuBrand';

export function createPairGroup(ids: string[]): DiscoveryPairGroup | undefined {
  if (ids.length < 2 || ids.length > 16 || !ids.every(isRelayHostId) ||
    new Set<string>(ids).size !== ids.length) return undefined;
  return { id: encodeBase64Url(currentCryptoPrimitives().randomBytes(16)), hosts: ids.slice().sort() };
}

export async function outgoingGroupCode(group: DiscoveryPairGroup, parts: GroupTranscriptInput[]): Promise<string | null> {
  if (parts.length !== group.hosts.length || new Set<string>(parts.map(part => part.relayId)).size !== parts.length) {
    return null;
  }
  return groupCodeOf(parts, group.hosts);
}

/** Why pairing with a computer of the account ended without it. */
export type AccountPairingFailure =
  | 'signed_out'
  | 'wrong_account'
  | 'host_offline'
  | 'unreachable'
  | 'confirmation_incomplete'
  | 'rejected'
  | 'busy'
  | 'cooling_down'
  | 'update_client'
  | 'update_host'
  | 'other_account'
  /** The pairing could not be stored on this device. */
  | 'storage'
  | 'void';

export type AccountPairingStep =
  | { kind: 'connecting' }
  /** The code both screens show; `matched` once this device's user said so. */
  | { kind: 'compare'; code: string; matched: boolean; transcript?: DiscoveryTranscript }
  | { kind: 'added'; host: PairedHost }
  | { kind: 'failed'; failure: AccountPairingFailure };

/** What the computer's closing reason means for this pairing, as the hosts word it. */
export function accountClosingFailure(reason: string): AccountPairingFailure {
  switch (reason) {
    case 'rejected': return 'rejected';
    case 'busy': return 'busy';
    case 'cooling_down': return 'cooling_down';
    case 'update_client': return 'update_client';
    case 'update_host': return 'update_host';
    case 'other_account': return 'other_account';
    case 'remote_off':
    case 'stopping':
    case 'unavailable':
      return 'host_offline';
    default:
      return 'void';
  }
}

/** The connection failed before the handshake; `failure` says why. */
export class AccountPairingUnreached extends Error {
  readonly failure: AccountPairingFailure;

  constructor(failure: AccountPairingFailure) {
    super('Account pairing never reached the host');
    this.failure = failure;
  }
}

/** Opens a connection to the computer, resolving the relay origin it went through. */
export type AccountPairingConnect = (signal: CancelSignal) => Promise<{ transport: FrameTransport; origin: string }>;

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** The host's nonce from its answer to the commit; null for anything else. */
export function parsePairNonce(value: unknown): Uint8Array | null {
  const rec = objectOf(value);
  if (rec === null || rec['type'] !== 'pair-nonce') {
    return null;
  }
  const nonce = rec['nonce'];
  if (typeof nonce !== 'string') {
    return null;
  }
  const decoded = decodeBase64Url(nonce);
  return decoded !== null && decoded.length === 32 ? decoded : null;
}

/**
 * One pairing with a computer of the account: the relay joins this device to it, the
 * discovery handshake and the code's exchange follow, then the hello; the user says whether
 * the codes match and the computer's owner adds the device, after which the computer is
 * handed back as a paired host and the connection closes.
 */
export class AccountPairing {
  private readonly group?: DiscoveryPairGroup;
  private readonly host: AccountHost;
  private readonly deviceKey: X25519KeyPair;
  private readonly hello: () => HelloMessage;
  private readonly connect: AccountPairingConnect;
  private readonly controller = new CancelController();
  private readonly onStep: (step: AccountPairingStep) => void;
  private readonly compression?: ChannelCompression;
  private transport: FrameTransport | null = null;
  private channel: EncryptedChannel | null = null;
  private channelInflight: Promise<void> | null = null;
  private code: string | null = null;
  private matched: boolean = false;
  private done: boolean = false;
  private lastClosing: string | null = null;

  constructor(
    host: AccountHost,
    deviceKey: X25519KeyPair,
    hello: () => HelloMessage,
    connect: AccountPairingConnect,
    onStep: (step: AccountPairingStep) => void,
    group?: DiscoveryPairGroup,
    compression?: ChannelCompression,
  ) {
    if (group !== undefined) {
      if (!group.hosts.includes(host.relayId) || isOwnRelayDiscoveredHost(host)) throw new Error('Invalid group');
      this.group = { id: group.id, hosts: group.hosts.slice() };
    }
    this.host = host;
    this.deviceKey = deviceKey;
    this.hello = hello;
    this.connect = connect;
    this.onStep = onStep;
    this.compression = compression;
  }

  private step(step: AccountPairingStep): void {
    this.onStep(step);
  }

  /** Starts the pairing; resolves when it settles, one way or the other. */
  async run(): Promise<void> {
    this.step({ kind: 'connecting' });
    let opened: { transport: FrameTransport; origin: string };
    try {
      opened = await this.connect(this.controller.signal);
    } catch (error) {
      if (error instanceof AccountPairingUnreached) {
        return this.fail(error.failure);
      }
      return this.fail('unreachable');
    }
    if (this.done) {
      opened.transport.close();
      return;
    }
    const transport = opened.transport;
    this.transport = transport;
    if (transport.relayCurrent?.() === false) return this.fail('unreachable');
    const reader = new PairingFrameReader(transport);
    try {
      const remoteKey = decodeBase64Url(this.host.publicKey);
      if (remoteKey === null || remoteKey.length !== 32) {
        return this.fail('void');
      }
      const handshake = await NoiseHandshake.create({
        pattern: 'IK', role: 'initiator', staticKey: this.deviceKey,
        remoteStaticKey: remoteKey, prologue: DISCOVER_PROLOGUE,
      });
      await transport.send(await handshake.writeMessage());
      let reply: Uint8Array;
      try {
        reply = await reader.receive();
      } catch {
        // A computer that drops the handshake no longer lets devices find it, or is signed out.
        return this.fail('host_offline');
      }
      if (this.done) {
        return;
      }
      await handshake.readMessage(reply);
      const hash = handshake.handshakeHash;
      const channel = new EncryptedChannel(await handshake.split(), {
        write: async (frame: Uint8Array): Promise<void> => {
          try {
            await transport.send(frame);
          } catch (error) {
            throw error instanceof PairingTransportClosed
              ? error
              : new PairingTransportClosed(error instanceof Error ? error.message : String(error));
          }
        },
        message: (message: ChannelMessage): void => {
          // A computer that ends the request says why first, then closes the connection;
          // the reason is recorded as it decrypts so the close cannot race it away.
          if (message.kind === 'json') {
            const value = objectOf(message.value);
            if (value !== null && value['type'] === 'closing' && typeof value['reason'] === 'string') {
              this.lastClosing = value['reason'] as string;
            }
          }
          reader.deliver(message);
        },
        end: (error: Error): void => reader.end(error),
      }, { compression: this.compression });
      this.channel = channel;
      // Raw frames go into the channel from here on; its messages queue for `next()`.
      void (async (): Promise<void> => {
        try {
          while (!this.done) {
            const frame = await reader.receive();
            const receiving = channel.receive(frame);
            this.channelInflight = receiving;
            await receiving;
            if (this.channelInflight === receiving) {
              this.channelInflight = null;
            }
          }
        } catch {
          // A close or a channel failure already surfaced through reader.next().
        }
      })();
      const nonce = currentCryptoPrimitives().randomBytes(32);
      const commit = await pairCommit(nonce);
      if (this.done) return;
      await channel.send({ kind: 'json', value: { type: 'pair-commit', commit, group: this.group } });
      let hostNonce: Uint8Array | null = null;
      while (hostNonce === null) {
        const message = await reader.next();
        if (this.done) {
          return;
        }
        if (message.kind !== 'json') {
          continue;
        }
        const value = objectOf(message.value);
        if (value !== null && value['type'] === 'closing') {
          // A computer that ends the request says why first, then closes the connection.
          this.lastClosing = typeof value['reason'] === 'string' ? value['reason'] as string : null;
          continue;
        }
        const parsed = parsePairNonce(message.value);
        if (parsed === null) {
          return this.fail('void');
        }
        hostNonce = parsed;
      }
      await channel.send({ kind: 'json', value: { type: 'pair-reveal', nonce: encodeBase64Url(nonce) } });
      const code = await pairCode(hash, hostNonce, nonce);
      if (this.done) return;
      await channel.send({ kind: 'json', value: this.hello() });
      if (this.done) {
        return;
      }
      if (transport.relayCurrent?.() === false) return this.fail('unreachable');
      this.code = code;
      const transcript: DiscoveryTranscript = {
        hash: encodeBase64Url(hash), hostNonce: encodeBase64Url(hostNonce), deviceNonce: encodeBase64Url(nonce),
      };
      this.step({ kind: 'compare', code, matched: false, transcript });
      while (!this.done) {
        const message = await reader.next();
        if (this.done) {
          return;
        }
        if (message.kind !== 'json') {
          continue;
        }
        const value = objectOf(message.value);
        if (value !== null && value['type'] === 'closing') {
          this.lastClosing = typeof value['reason'] === 'string' ? value['reason'] as string : null;
          continue;
        }
        if (value?.['type'] !== 'welcome') continue;
        if (!this.matched || this.lastClosing !== null || transport.relayCurrent?.() === false) {
          return this.fail('confirmation_incomplete');
        }
        let endpoint: PairedHost;
        if (isOwnRelayDiscoveredHost(this.host)) {
          let ownPin: string | undefined = undefined;
          if (this.host.relayEndpoints !== undefined && opened.origin.startsWith('https:')) {
            for (let i = 0; i < this.host.relayEndpoints.length; i++) {
              const ep = this.host.relayEndpoints[i];
              if (ep.url === opened.origin && ep.pin !== undefined && isValidPin(ep.pin)) {
                ownPin = ep.pin;
                break;
              }
            }
          }
          const ownEndpoint: OwnRelayEndpoint = ownPin !== undefined
            ? { url: opened.origin, pin: ownPin }
            : { url: opened.origin };
          endpoint = {
            id: this.host.publicKey,
            hostKey: this.host.publicKey,
            name: this.host.name,
            platform: this.host.platform,
            version: '',
            route: 'relay',
            addresses: [],
            relay: { id: this.host.relayId, urls: [], own: ownEndpoint },
            lastRelay: opened.origin,
            lastRelayOwn: true,
          };
        } else {
          const officialUrls = this.host.relays.filter((url: string): boolean => trustedRelay(url, RELAY_URL));
          if (officialUrls.length === 0) {
            officialUrls.push(RELAY_URL);
          }
          endpoint = {
            id: this.host.publicKey, hostKey: this.host.publicKey, name: this.host.name,
            platform: this.host.platform, version: '', route: 'relay', addresses: [],
            relay: { id: this.host.relayId, urls: officialUrls }, lastRelay: opened.origin,
            lastRelayOwn: false,
          };
        }
        const paired = parseHostWelcome(message.value, endpoint);
        if (paired.relay?.id !== this.host.relayId) return this.fail('confirmation_incomplete');
        return this.added(paired);
      }
    } catch (error) {
      if (this.done) {
        return;
      }
      // A closing frame may still be decrypting when the close lands; wait it out so its
      // reason decides the failure instead of the bare close.
      if (this.channelInflight !== null) {
        await this.channelInflight.catch((): void => {});
      }
      // A host can end an expired confirmation without a closing reason.
      if (this.lastClosing !== null) {
        this.fail(accountClosingFailure(this.lastClosing));
      } else {
        this.fail(this.code !== null && error instanceof PairingTransportClosed ? 'confirmation_incomplete' : 'void');
      }
    } finally {
      reader.end(new Error('Pairing ended'));
    }
  }

  /** Whether this device's user saw the same code as the computer; false ends the pairing. */
  async confirm(match: boolean): Promise<void> {
    if (this.done) {
      return;
    }
    if (!match) {
      this.fail('void');
      return;
    }
    if (this.code === null || this.matched || this.channel === null) {
      return;
    }
    if (this.transport?.relayCurrent?.() === false) return this.fail('unreachable');
    this.matched = true;
    try {
      await this.channel.send({ kind: 'json', value: { type: 'pair-confirm' } });
      if (!this.done) this.step({ kind: 'compare', code: this.code, matched: true });
    } catch {
      this.fail('confirmation_incomplete');
    }
  }

  /** The sheet closed: a pairing the computer has not added ends, and its request with it. */
  cancel(): void {
    this.finish();
  }

  private added(paired: PairedHost): void {
    this.finish({ kind: 'added', host: paired });
  }

  private fail(failure: AccountPairingFailure): void {
    this.finish({ kind: 'failed', failure });
  }

  private finish(step?: AccountPairingStep): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.controller.abort();
    this.transport?.close();
    if (step !== undefined) this.step(step);
  }
}

class PairingTransportClosed extends Error {}

/** Buffers channel messages so the state machine can await them one at a time. */
class PairingFrameReader {
  private queue: ChannelMessage[] = [];
  private error: Error | null = null;
  private resolve: ((message: ChannelMessage) => void) | null = null;
  private reject: ((error: Error) => void) | null = null;
  private transportResolve: ((frame: Uint8Array) => void) | null = null;
  private transportReject: ((error: Error) => void) | null = null;
  private frames: Uint8Array[] = [];

  constructor(transport: FrameTransport) {
    transport.onClose((code: number): void => {
      this.end(new PairingTransportClosed(`Connection closed (${code})`));
    });
    transport.onFrame((frame: Uint8Array): void => {
      if (this.error !== null) {
        return;
      }
      if (this.transportResolve !== null) {
        const resolve = this.transportResolve;
        this.transportResolve = null;
        this.transportReject = null;
        resolve(frame);
      } else {
        this.frames.push(frame);
      }
    });
  }

  /** The next raw frame, for the handshake; channel messages take over after it. */
  async receive(): Promise<Uint8Array> {
    if (this.error !== null) {
      throw this.error;
    }
    const queued = this.frames.shift();
    if (queued !== undefined) {
      return queued;
    }
    return new Promise<Uint8Array>((resolve, reject): void => {
      this.transportResolve = resolve;
      this.transportReject = reject;
    });
  }

  deliver(message: ChannelMessage): void {
    // Messages keep queueing past a close: a host that ends the request says why first,
    // then closes, and the reason must survive the close.
    if (this.resolve !== null) {
      const resolve = this.resolve;
      this.resolve = null;
      this.reject = null;
      resolve(message);
    } else {
      this.queue.push(message);
    }
  }

  async next(): Promise<ChannelMessage> {
    const queued = this.queue.shift();
    if (queued !== undefined) {
      return queued;
    }
    if (this.error !== null) {
      throw this.error;
    }
    return new Promise<ChannelMessage>((resolve, reject): void => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }

  end(error: Error): void {
    if (this.error !== null) {
      return;
    }
    this.error = error;
    this.frames = [];
    const transportReject = this.transportReject;
    this.transportReject = null;
    this.transportResolve = null;
    transportReject?.(error);
    // A pending read of channel messages drains what is queued before failing.
    if (this.queue.length === 0) {
      const reject = this.reject;
      this.reject = null;
      this.resolve = null;
      reject?.(error);
    }
  }
}

export interface DialOwnRelayHostOptions {
  ownRelayAccess?: OwnRelayAccess;
  timeout?: number;
  stagger?: number;
  signal?: CancelSignal;
}

export interface DialAccountHostOptions extends DialOwnRelayHostOptions {
  isSignedIn?: () => boolean;
  relayCredentialCheck: (token: string) => RelayCredentialCheck;
  /** Asks the account for a relay token; `refused` forces a fresh one for the retry. */
  getRelayToken?: (refused: string) => Promise<string | null>;
  getMainRelayToken?: (refused: string) => Promise<string | null>;
  /** Official SPKI pins from a verified region list, never from untrusted host metadata. */
  getRelayPin?: (origin: string) => string | null;
  /** Reports each relay attempt outcome to the region service. */
  onRelayAttempted?: (origin: string, attempt: RelayAttempt) => void;
}

const PAIRING_LOOPBACK_IPV4_RE = /^127\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/;

function isOwnPairingLoopback(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '[::1]' || lower === '::1' || PAIRING_LOOPBACK_IPV4_RE.test(lower);
}

function isOfficialDomainOrigin(origin: string, hostname: string): boolean {
  if (trustedRelay(origin, RELAY_URL)) {
    return true;
  }
  return isForbiddenOwnRelayHost(hostname);
}

export async function dialOwnRelayHost(
  host: AccountHost,
  dialer: TransportDialer,
  options: DialOwnRelayHostOptions = {}
): Promise<{ transport: FrameTransport; origin: string }> {
  const timeout = options.timeout ?? 15000;
  const stagger = options.stagger ?? RELAY_STAGGER_MS;
  const endpoints: RelayEndpoint[] = [];
  const sourceNodes: AccountHostRelay[] = host.relayEndpoints !== undefined && host.relayEndpoints.length > 0
    ? host.relayEndpoints
    : host.relays.map((url: string): AccountHostRelay => ({ url, own: true }));
  for (let i = 0; i < sourceNodes.length; i++) {
    const node = sourceNodes[i];
    const parsed = parseHttpOrigin(node.url);
    if (parsed === null) {
      continue;
    }
    if (isOfficialDomainOrigin(parsed.origin, parsed.hostname)) {
      continue;
    }
    if (parsed.protocol === 'http:' && !isOwnPairingLoopback(parsed.hostname)) {
      continue;
    }
    if (endpoints.some((ep: RelayEndpoint): boolean => ep.origin === parsed.origin)) {
      continue;
    }
    if (node.pin !== undefined && node.pin.length > 0) {
      if (parsed.protocol !== 'https:' || !isValidPin(node.pin) || pinnedTarget(parsed.origin) === null) {
        continue;
      }
      endpoints.push({ origin: parsed.origin, pin: node.pin, sendsToken: false });
    } else {
      endpoints.push({ origin: parsed.origin, pin: null, sendsToken: false });
    }
  }
  if (endpoints.length === 0) {
    throw new AccountPairingUnreached('unreachable');
  }
  const result = await dialRelays({
    endpoints,
    timeoutMs: timeout,
    staggerMs: stagger,
    signal: options.signal,
    open: (endpoint: RelayEndpoint, signal: CancelSignal): Promise<FrameTransport> =>
      dialOwnRelay(options.ownRelayAccess, dialer, endpoint.origin, host.relayId, undefined, endpoint.pin ?? undefined, {
        timeoutMs: timeout,
        signal,
      }),
  });
  if (result.kind === 'joined') {
    return { transport: result.transport, origin: result.relay };
  }
  if (result.kind === 'offline') {
    throw new AccountPairingUnreached('host_offline');
  }
  throw new AccountPairingUnreached('unreachable');
}

/**
 * Joins through the relays that listed the computer, in order with a stagger, racing the
 * first that joins; a token a relay refused as forbidden gets one more try with a fresh one.
 * Throws `AccountPairingUnreached` with the failure it maps to.
 */
export async function dialAccountHost(
  host: AccountHost,
  dialer: TransportDialer,
  options: DialAccountHostOptions
): Promise<{ transport: FrameTransport; origin: string }> {
  if (isOwnRelayDiscoveredHost(host)) {
    return dialOwnRelayHost(host, dialer, options);
  }
  const timeout = options.timeout ?? 15000;
  const stagger = options.stagger ?? RELAY_STAGGER_MS;
  const endpoints: RelayEndpoint[] = [];
  const sourceNodes: AccountHostRelay[] = host.relayEndpoints !== undefined && host.relayEndpoints.length > 0
    ? host.relayEndpoints
    : host.relays.map((url: string): AccountHostRelay => ({ url }));
  for (let i = 0; i < sourceNodes.length; i++) {
    const node = sourceNodes[i];
    const origin = node.url;
    if (endpoints.some((ep: RelayEndpoint): boolean => ep.origin === origin)) {
      continue;
    }
    if (trustedRelay(origin, RELAY_URL)) {
      endpoints.push({ origin, pin: null, sendsToken: true });
    } else if (options.getRelayPin !== undefined) {
      const verifiedPin = options.getRelayPin(origin);
      if (verifiedPin !== null && (node.pin === undefined || node.pin === verifiedPin)) {
        endpoints.push({ origin, pin: verifiedPin, sendsToken: true });
      }
    } else if (node.pin !== undefined && isValidPin(node.pin) && pinnedTarget(origin) !== null) {
      endpoints.push({ origin, pin: node.pin, sendsToken: true });
    }
  }
  if (endpoints.length === 0) throw new AccountPairingUnreached('unreachable');
  const getToken = endpoints.every((ep: RelayEndpoint): boolean => ep.origin === RELAY_URL)
    ? options.getMainRelayToken ?? options.getRelayToken : options.getRelayToken;
  const deadline = Date.now() + timeout;
  const remaining = (): number => Math.max(0, deadline - Date.now());
  const credential = async (refused: string): Promise<string> => {
    if (options.signal?.aborted) throw new AccountPairingUnreached('unreachable');
    const value = getToken ? await waitForRelayToken(getToken(refused), remaining(), options.signal) : null;
    if (remaining() === 0 || options.signal?.aborted) throw new AccountPairingUnreached('unreachable');
    if (value === null) {
      throw new AccountPairingUnreached(options.isSignedIn?.() ? 'unreachable' : 'signed_out');
    }
    return value;
  };
  const token = await credential('');
  let rejectedToken = token;
  const attempt = async (usedToken: string): Promise<{ transport: FrameTransport; origin: string }> => {
    const grants = new RelayDialCredentials(usedToken, options.relayCredentialCheck?.(usedToken));
    const result = await dialRelays({
      endpoints,
      timeoutMs: remaining(),
      staggerMs: stagger,
      signal: options.signal,
      credentialRefused: (target: RelayEndpoint): void => {
        grants.refuse(target);
        rejectedToken = grants.rejected ?? usedToken;
      },
      open: (endpoint: RelayEndpoint, signal: CancelSignal): Promise<FrameTransport> => {
        const canSend = (): boolean => grants.value(endpoint) !== null &&
          (!endpoint.pin || !options.getRelayPin || options.getRelayPin(endpoint.origin) === endpoint.pin);
        if (!canSend()) throw new RelayDialCancelledError();
        return dialer.dialRelay(endpoint.origin, host.relayId, usedToken, undefined, undefined, {
          timeoutMs: remaining(),
          signal,
          canSend,
          credential: (): string | null => grants.value(endpoint),
          officialPin: endpoint.pin ?? undefined,
        });
      },
      attempted: options.onRelayAttempted,
    });
    if (result.kind === 'joined') {
      return { transport: result.transport, origin: result.relay };
    }
    if (result.kind === 'forbidden') {
      throw new AccountPairingUnreached('wrong_account');
    }
    if (result.kind === 'unauthorized') {
      throw new AccountPairingUnreached('signed_out');
    }
    if (result.kind === 'offline') {
      throw new AccountPairingUnreached('host_offline');
    }
    throw new AccountPairingUnreached('unreachable');
  };
  let firstFailure: AccountPairingFailure;
  try {
    return await attempt(token);
  } catch (error) {
    if (!(error instanceof AccountPairingUnreached) ||
      (error.failure !== 'wrong_account' && error.failure !== 'signed_out')) {
      throw error;
    }
    firstFailure = error.failure;
  }
  // Every relay refused the token (4401 unauthorized or 4403 forbidden): one retry with a fresh one.
  const fresh = await credential(rejectedToken);
  if (fresh === rejectedToken) {
    throw new AccountPairingUnreached(firstFailure);
  }
  return attempt(fresh);
}
