// HarmonyOS @kit.NetworkKit WebSocket and length-prefixed TCP transport adapters.

import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { connection, http, socket, webSocket } from '@kit.NetworkKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import { HostClosedError } from '../protocol/RelayDial';
import type { RdGrant } from '../protocol/RdCatalog';
import { sameRdRoute, validRdGrant } from '../protocol/RdCatalog';
import { connectMessage, connectSocketPath, isRelayDrainMessage, isRelayHostId, MAX_RELAY_MESSAGE, parseRelayInfo, RELAY_URL, relayInfoPath, relayRefusal, relaySocketUrl, trustedRelay } from '../protocol/Relay';
import { buildPinnedGetRequest, buildPinnedHttpRequest, certificateMatchesPin, decodeChunkedBody, isValidPin, isWebSocketUpgrade, literalAddress, parsePinnedHttpHead, parsePinnedHttpResponseHead, pinnedTarget, PinnedTarget } from '../protocol/RelayPin';
import { certificateMatchesHostname, evaluateCertificateValidity, inspectCertificateDer, verifyObservedCertificateAgainstTrust } from '../yuyu/CertificateVerification';
import type { CertificateRuntimeMatchFail, ParsedCertificate, TrustedCertificateRecord } from '../yuyu/CertificateVerification';
import { INSTANCE_DISCOVERY_PATH, parseInstanceDiscovery } from '../yuyu/InstanceModels';
import type { DiscoveryParseError, DiscoveryParseFail, DiscoveryParseOk, InstanceDiscoveryDocument } from '../yuyu/InstanceModels';
import { concatBytes, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { CancelSignal, DirectDialOptions, FrameTransport, RdDialOptions, RdTransport, RelayDialOptions, TransportDialer } from './Transport';

async function socketAddress(host: string, port: number): Promise<socket.NetAddress> {
  if (literalAddress(host)) {
    const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    return { address, port, family: address.includes(':') ? 2 : 1 };
  }
  const addresses = await connection.getAddressesByName(host);
  if (!addresses || addresses.length === 0) throw new Error('No address for host');
  const first = addresses[0];
  return { address: first.address, port, family: first.family ?? (first.address.includes(':') ? 2 : 1) };
}

abstract class BufferedTransport implements FrameTransport {
  private frames: Uint8Array[] = [];
  private queuedBytes: number = 0;
  private frameHandler: ((frame: Uint8Array) => void) | null = null;
  private closeHandler: ((code: number, reason: string) => void) | null = null;
  private closedCode: number | null = null;

  abstract send(frame: Uint8Array): Promise<void>;
  abstract close(code?: number, reason?: string): void;

  onFrame(handler: (frame: Uint8Array) => void): void {
    this.frameHandler = handler;
    const frames = this.frames;
    this.frames = [];
    this.queuedBytes = 0;
    for (const frame of frames) handler(frame);
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.closeHandler = handler;
    if (this.closedCode !== null) handler(this.closedCode, 'closed');
  }

  protected received(frame: Uint8Array): void {
    if (this.closedCode !== null) return;
    if (frame.length === 0 || frame.length > 65535) {
      this.ended(1009);
      this.close();
    } else if (this.frameHandler !== null) {
      this.frameHandler(frame);
    } else {
      this.queuedBytes += frame.length;
      if (this.queuedBytes > 1024 * 1024 || this.frames.length >= 128) {
        this.ended(1009);
        this.close();
        return;
      }
      this.frames.push(frame);
    }
  }

  protected ended(code: number): void {
    if (this.closedCode !== null) return;
    this.closedCode = code;
    this.frames = [];
    this.queuedBytes = 0;
    this.closeHandler?.(code, 'closed');
  }
}

/**
 * A TLS byte stream to a certificate-pinned relay node: connects with system validation off
 * (the node is at a bare IP with a self-signed certificate, so no CA can vouch for it), then
 * verifies the leaf certificate's SPKI against the pin the signed region list carries before a
 * byte of payload is sent — the pin is the only trust anchor, as in Kettu for iOS RelayPin.
 */
class PinnedSocket {
  private readonly tls: socket.TLSSocket = socket.constructTLSSocketInstance();
  private released: boolean = false;
  private listenersAttached: boolean = false;
  private queue: Uint8Array = new Uint8Array(0);
  private readers: ((chunk: Uint8Array) => void)[] = [];
  private closed: boolean = false;
  private failure: Error | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  /** The caller owns the socket even while DNS, bind or a read is pending. */
  async withDeadline<T>(timeoutMs: number, operation: () => Promise<T>, signal?: CancelSignal): Promise<T> {
    if (signal?.aborted) {
      this.close();
      throw new Error('pinned relay cancelled');
    }
    let timer: number = -1;
    let rejectCancel: ((error: Error) => void) | null = null;
    const abort = new Promise<T>((_resolve, reject): void => {
      rejectCancel = reject;
      timer = setTimeout((): void => {
        reject(new Error('pinned relay timed out'));
        this.close();
      }, timeoutMs);
    });
    const unsub: (() => void) | null = signal !== undefined
      ? signal.onCancel((): void => {
          this.close();
          if (rejectCancel !== null) {
            rejectCancel(new Error('pinned relay cancelled'));
          }
        })
      : null;
    try {
      return await Promise.race([operation(), abort]);
    } finally {
      clearTimeout(timer);
      if (unsub !== null) {
        unsub();
      }
    }
  }

  async connect(target: PinnedTarget, pin: string, timeoutMs: number): Promise<void> {
    const tls = this.tls;
    try {
      const address = await socketAddress(target.host, target.port);
      if (this.closed) throw new Error('pinned TLS closed');
      const ipv6 = address.family === 2;
      await tls.bind({ address: ipv6 ? '::' : '0.0.0.0', family: ipv6 ? 2 : 1, port: 0 });
      if (this.closed) throw new Error('pinned TLS closed');
      // bind creates the native socket that owns these listeners.
      this.listenersAttached = true;
      tls.on('message', (info: socket.SocketMessageInfo): void => {
        if (info?.message !== undefined) {
          this.push(new Uint8Array(info.message));
        }
      });
      tls.on('close', (): void => {
        this.die(null);
      });
      tls.on('error', (err: BusinessError): void => {
        hilog.warn(0x0000, 'YuyuCode', 'pinned TLS error %{public}d %{public}s', err?.code ?? -1, err?.message ?? '');
        this.die(new Error('pinned TLS failed'));
      });
      const connectOptions: socket.TLSConnectOptions = {
        address,
        secureOptions: { protocols: [socket.Protocol.TLSv12, socket.Protocol.TLSv13] },
        ALPNProtocols: ['http/1.1'],
        // System validation is off deliberately: the node is at a bare IP with a self-signed
        // certificate, so the SPKI pin checked right after connecting is the only trust anchor.
        skipRemoteValidation: true,
        timeout: timeoutMs,
      };
      await tls.connect(connectOptions);
      if (this.closed) throw new Error('pinned TLS closed');
      // The TLS layer answered no certificate or the wrong one: nothing was sent yet, so
      // closing here leaks nothing but a TCP connection.
      const raw = await tls.getRemoteCertificate();
      if (this.closed) throw new Error('pinned TLS closed');
      if (!await certificateMatchesPin(raw.data, pin)) {
        throw new Error('pinned relay certificate mismatch');
      }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('pinned relay connect failed');
      const detail = error as BusinessError;
      hilog.info(0x0000, 'YuyuCode', 'pinned connect to %{public}s failed: %{public}d %{public}s',
        target.host, detail?.code ?? -1, failure.message);
      throw failure;
    }
  }

  /** Connects over TLS without sending HTTP payload and returns the peer leaf DER certificate. */
  async connectForInspection(target: PinnedTarget, timeoutMs: number): Promise<Uint8Array> {
    const tls = this.tls;
    const address = await socketAddress(target.host, target.port);
    if (this.closed) throw new Error('pinned TLS closed');
    const ipv6 = address.family === 2;
    await tls.bind({ address: ipv6 ? '::' : '0.0.0.0', family: ipv6 ? 2 : 1, port: 0 });
    if (this.closed) throw new Error('pinned TLS closed');
    this.listenersAttached = true;
    tls.on('message', (info: socket.SocketMessageInfo): void => {
      if (info?.message !== undefined) {
        this.push(new Uint8Array(info.message));
      }
    });
    tls.on('close', (): void => {
      this.die(null);
    });
    tls.on('error', (err: BusinessError): void => {
      hilog.warn(0x0000, 'YuyuCode', 'instance TLS error %{public}d %{public}s', err?.code ?? -1, err?.message ?? '');
      this.die(new Error('instance TLS failed'));
    });
    const connectOptions: socket.TLSConnectOptions = {
      address,
      secureOptions: { protocols: [socket.Protocol.TLSv12, socket.Protocol.TLSv13] },
      ALPNProtocols: ['http/1.1'],
      skipRemoteValidation: true,
      timeout: timeoutMs,
    };
    await tls.connect(connectOptions);
    if (this.closed) throw new Error('pinned TLS closed');
    const raw = await tls.getRemoteCertificate();
    if (this.closed) throw new Error('pinned TLS closed');
    return raw.data.slice();
  }

  private push(chunk: Uint8Array): void {
    if (this.readers.length > 0) {
      const reader = this.readers.shift() as (chunk: Uint8Array) => void;
      reader(chunk);
      return;
    }
    if (this.queue.length + chunk.length > 1024 * 1024) {
      this.close();
      return;
    }
    this.queue = concatBytes([this.queue, chunk]);
  }

  private die(error: Error | null): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.failure = error ?? new Error('pinned TLS closed');
    const readers = this.readers;
    this.readers = [];
    for (const reader of readers) {
      reader(new Uint8Array(0));
    }
  }

  /** Reads more bytes, coalescing queued data; zero bytes back means the stream ended. */
  read(): Promise<Uint8Array> {
    if (this.queue.length > 0) {
      const chunk = this.queue;
      this.queue = new Uint8Array(0);
      return Promise.resolve(chunk);
    }
    if (this.closed) {
      return Promise.resolve(new Uint8Array(0));
    }
    return new Promise<Uint8Array>((resolve) => {
      this.readers.push(resolve);
    });
  }

  write(bytes: Uint8Array, beforeWrite?: () => void): Promise<void> {
    const next = this.writeChain.then(async (): Promise<void> => {
      if (this.closed) {
        throw this.failure ?? new Error('pinned TLS closed');
      }
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      // A desktop grant can be withdrawn while earlier TLS writes drain.
      beforeWrite?.();
      await this.tls.send(buffer);
    });
    this.writeChain = next.catch((): void => {});
    return next;
  }

  private detachListeners(): void {
    if (!this.listenersAttached) {
      return;
    }
    this.listenersAttached = false;
    try {
      this.tls.off('message');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.tls.off('close');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.tls.off('error');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
  }

  close(): void {
    if (this.released) {
      return;
    }
    this.released = true;
    this.die(null);
    this.detachListeners();
    try {
      this.tls.close((err: BusinessError): void => {
        if (err) {
          hilog.warn(0x0000, 'YuyuCode', 'pinned TLS close failed (code %{public}d)', err.code ?? -1);
        }
      });
    } catch (error) {
      const detail = error as BusinessError;
      hilog.warn(0x0000, 'YuyuCode', 'pinned TLS close threw (code %{public}d)', detail?.code ?? -1);
    }
  }
}

/** A `GET` of `path` over one pinned TLS stream; the answer's status, consuming its body. */
async function pinnedExchange(stream: PinnedSocket, target: PinnedTarget, path: string): Promise<number> {
  const text = `GET ${path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nConnection: keep-alive\r\n\r\n`;
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i);
  }
  await stream.write(out);
  let buffer = new Uint8Array(0);
  for (;;) {
    const head = parsePinnedHttpHead(buffer);
    if (head !== null) {
      if (head.bodyStart > 16 * 1024 || head.bodyLength > 64 * 1024) {
        throw new Error('pinned relay answer too large');
      }
      while (buffer.length < head.bodyStart + head.bodyLength) {
        const more = await stream.read();
        if (more.length === 0) {
          throw new Error('pinned relay closed mid-response');
        }
        buffer = concatBytes([buffer, more]);
      }
      return head.status;
    }
    if (buffer.length > 16 * 1024) {
      throw new Error('pinned relay answer unreadable');
    }
    const more = await stream.read();
    if (more.length === 0) {
      throw new Error('pinned relay closed mid-response');
    }
    buffer = concatBytes([buffer, more]);
  }
}

export interface PinnedHttpResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}

export type PinnedCertificateFailureReason =
  | 'invalid_certificate'
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'certificate_changed';

export class PinnedCertificateError extends Error {
  readonly reason: PinnedCertificateFailureReason;
  readonly observed: ParsedCertificate | null;

  constructor(reason: PinnedCertificateFailureReason, observed: ParsedCertificate | null) {
    super('Pinned certificate verification failed');
    this.reason = reason;
    this.observed = observed;
  }
}

export type InstanceProbeError =
  | 'invalid_origin'
  | 'network'
  | 'invalid_certificate'
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'redirect_refused'
  | 'http_error'
  | DiscoveryParseError;

export interface InstanceProbeResult {
  ok: boolean;
  error: InstanceProbeError | '';
  httpStatus: number;
  certificate: ParsedCertificate | null;
  trustedBySystem: boolean;
  discovery: InstanceDiscoveryDocument | null;
}

async function readHttpResponseFromStream(stream: PinnedSocket): Promise<PinnedHttpResponse> {
  let buffer = new Uint8Array(0);
  for (;;) {
    const head = parsePinnedHttpResponseHead(buffer);
    if (head !== null) {
      if (head.bodyStart > 16 * 1024) {
        throw new Error('pinned relay header too large');
      }
      if (head.chunked) {
        for (;;) {
          const bodyBytes = decodeChunkedBody(buffer.subarray(head.bodyStart), 64 * 1024);
          if (bodyBytes !== null) {
            return { status: head.status, body: utf8Decode(bodyBytes), headers: head.headers };
          }
          if (buffer.length - head.bodyStart > 128 * 1024) {
            throw new Error('pinned relay chunked body too large');
          }
          const more = await stream.read();
          if (more.length === 0) {
            throw new Error('pinned relay closed mid-chunked-response');
          }
          buffer = concatBytes([buffer, more]);
        }
      }
      if (head.contentLength !== null) {
        if (head.contentLength > 64 * 1024) {
          throw new Error('pinned relay answer too large');
        }
        while (buffer.length < head.bodyStart + head.contentLength) {
          const more = await stream.read();
          if (more.length === 0) {
            throw new Error('pinned relay closed mid-response');
          }
          buffer = concatBytes([buffer, more]);
        }
        const bodyBytes = buffer.subarray(head.bodyStart, head.bodyStart + head.contentLength);
        return { status: head.status, body: utf8Decode(bodyBytes), headers: head.headers };
      }
      for (;;) {
        if (buffer.length - head.bodyStart > 64 * 1024) {
          throw new Error('pinned relay answer too large');
        }
        const more = await stream.read();
        if (more.length === 0) {
          return { status: head.status, body: utf8Decode(buffer.subarray(head.bodyStart)), headers: head.headers };
        }
        buffer = concatBytes([buffer, more]);
      }
    }
    if (buffer.length > 16 * 1024) {
      throw new Error('pinned relay answer unreadable');
    }
    const more = await stream.read();
    if (more.length === 0) {
      throw new Error('pinned relay closed before headers');
    }
    buffer = concatBytes([buffer, more]);
  }
}

/**
 * Unauthenticated company server probe:
 * 1) Inspects leaf X.509 DER certificate over TLS before sending any HTTP bytes.
 * 2) Hard-rejects invalid DER, hostname mismatch, expired, or not-yet-valid certificates without
 *    sending any HTTP request.
 * 3) Checks system CA trust via @kit.NetworkKit http (remoteValidation: 'system', maxRedirects: 0).
 * 4) If self-signed / private CA, fetches GET /api/v1/instance over the same inspected TLS socket.
 * 5) Strictly validates the same-origin discovery document; never sends credentials or follows redirects.
 */
export async function probeInstanceServer(
  origin: string,
  timeoutMs: number = 12000,
): Promise<InstanceProbeResult> {
  const target = pinnedTarget(origin);
  if (target === null) {
    return { ok: false, error: 'invalid_origin', httpStatus: 0, certificate: null, trustedBySystem: false, discovery: null };
  }
  const stream = new PinnedSocket();
  let cert: ParsedCertificate | null = null;
  try {
    return await stream.withDeadline(timeoutMs, async (): Promise<InstanceProbeResult> => {
      let der: Uint8Array;
      try {
        der = await stream.connectForInspection(target, timeoutMs);
      } catch {
        return { ok: false, error: 'network', httpStatus: 0, certificate: null, trustedBySystem: false, discovery: null };
      }
      cert = await inspectCertificateDer(der);
      if (cert === null) {
        return { ok: false, error: 'invalid_certificate', httpStatus: 0, certificate: null, trustedBySystem: false, discovery: null };
      }
      const nowMs = Date.now();
      if (!certificateMatchesHostname(cert, target.host)) {
        return { ok: false, error: 'hostname_mismatch', httpStatus: 0, certificate: cert, trustedBySystem: false, discovery: null };
      }
      const validity = evaluateCertificateValidity(cert, nowMs);
      if (validity !== 'valid') {
        return { ok: false, error: validity, httpStatus: 0, certificate: cert, trustedBySystem: false, discovery: null };
      }

      // Check whether the system/company CA store already validates this origin (no credentials, no redirects).
      let trustedBySystem = false;
      let status = 0;
      let body = '';
      const acceptHeaders: Record<string, string> = { 'Accept': 'application/json' };
      const sysReq = http.createHttp();
      try {
        const sysOptions: http.HttpRequestOptions = {
          method: http.RequestMethod.GET,
          header: acceptHeaders,
          expectDataType: http.HttpDataType.STRING,
          usingCache: false,
          maxRedirects: 0,
          maxLimit: 64 * 1024,
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
          remoteValidation: 'system',
          sniHostName: target.host,
        };
        const sysResp = await sysReq.request(origin + INSTANCE_DISCOVERY_PATH, sysOptions);
        trustedBySystem = true;
        status = sysResp.responseCode;
        body = typeof sysResp.result === 'string' ? sysResp.result : '';
      } catch {
        trustedBySystem = false;
      } finally {
        sysReq.destroy();
      }

      if (!trustedBySystem) {
        const reqBytes = buildPinnedHttpRequest(target, 'GET', INSTANCE_DISCOVERY_PATH, acceptHeaders);
        await stream.write(reqBytes);
        const resp = await readHttpResponseFromStream(stream);
        status = resp.status;
        body = resp.body;
      }

      if (status >= 300 && status < 400) {
        return { ok: false, error: 'redirect_refused', httpStatus: status, certificate: cert, trustedBySystem, discovery: null };
      }
      if (status !== 200) {
        return { ok: false, error: 'http_error', httpStatus: status, certificate: cert, trustedBySystem, discovery: null };
      }
      const parsed = parseInstanceDiscovery(body, origin);
      if (parsed.ok === false) {
        const fail = parsed as DiscoveryParseFail;
        return { ok: false, error: fail.error, httpStatus: status, certificate: cert, trustedBySystem, discovery: null };
      }
      const okDoc = parsed as DiscoveryParseOk;
      return {
        ok: true,
        error: '',
        httpStatus: status,
        certificate: cert,
        trustedBySystem,
        discovery: okDoc.document,
      };
    });
  } catch {
    return { ok: false, error: 'network', httpStatus: 0, certificate: cert, trustedBySystem: false, discovery: null };
  } finally {
    stream.close();
  }
}

/**
 * Executes an HTTPS request (GET/POST/DELETE) to a verified company server:
 * verifies leaf SHA-256 fingerprint, SPKI pin, hostname, and validity on the TLS connection
 * BEFORE writing a single byte of headers or credentials. Throws PinnedCertificateError on any
 * certificate change, hostname mismatch, or expiry. Never follows redirects.
 */
export async function pinnedInstanceHttpRequest(
  origin: string,
  trusted: TrustedCertificateRecord,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string = '',
  timeoutMs: number = 15000,
  lockedCertificateSha256: string | null = null,
): Promise<PinnedHttpResponse> {
  const target = pinnedTarget(origin);
  if (target === null) {
    throw new Error('invalid pinned instance origin');
  }
  const bodyBytes = body.length > 0 ? utf8Encode(body) : new Uint8Array(0);
  const requestBytes = buildPinnedHttpRequest(target, method, path, headers, bodyBytes);
  const stream = new PinnedSocket();
  try {
    return await stream.withDeadline(timeoutMs, async (): Promise<PinnedHttpResponse> => {
      const der = await stream.connectForInspection(target, timeoutMs);
      const observed = await inspectCertificateDer(der);
      if (observed === null) {
        throw new PinnedCertificateError('invalid_certificate', null);
      }
      const check = verifyObservedCertificateAgainstTrust(
        observed,
        trusted,
        target.host,
        Date.now(),
        lockedCertificateSha256,
      );
      if (check.ok === false) {
        const fail = check as CertificateRuntimeMatchFail;
        throw new PinnedCertificateError(fail.reason, observed);
      }
      await stream.write(requestBytes);
      return await readHttpResponseFromStream(stream);
    });
  } finally {
    stream.close();
  }
}

/**
 * One-shot `GET` of `path` over a certificate-pinned HTTPS TLS stream (used for regional
 * bare-IP discovery `/v1/hosts` and `/v1/regions` mirror fallback). Verifies SPKI pin before
 * sending any request bytes and never follows redirects.
 */
export async function pinnedHttpGet(
  origin: string,
  path: string,
  pin: string,
  headers?: Record<string, string>,
  timeoutMs: number = 10000,
  signal?: CancelSignal
): Promise<PinnedHttpResponse | null> {
  const target = pinnedTarget(origin);
  if (target === null || !isValidPin(pin)) {
    return null;
  }
  let requestBytes: Uint8Array;
  try {
    requestBytes = buildPinnedGetRequest(target, path, headers);
  } catch {
    return null;
  }
  const stream = new PinnedSocket();
  try {
    return await stream.withDeadline(timeoutMs, async (): Promise<PinnedHttpResponse | null> => {
      await stream.connect(target, pin, timeoutMs);
      await stream.write(requestBytes);
      let buffer = new Uint8Array(0);
      for (;;) {
        const head = parsePinnedHttpResponseHead(buffer);
        if (head !== null) {
          if (head.bodyStart > 16 * 1024) {
            throw new Error('pinned relay header too large');
          }
          if (head.chunked) {
            for (;;) {
              const bodyBytes = decodeChunkedBody(buffer.subarray(head.bodyStart), 64 * 1024);
              if (bodyBytes !== null) {
                return { status: head.status, body: utf8Decode(bodyBytes), headers: head.headers };
              }
              if (buffer.length - head.bodyStart > 128 * 1024) {
                throw new Error('pinned relay chunked body too large');
              }
              const more = await stream.read();
              if (more.length === 0) {
                throw new Error('pinned relay closed mid-chunked-response');
              }
              buffer = concatBytes([buffer, more]);
            }
          }
          if (head.contentLength !== null) {
            if (head.contentLength > 64 * 1024) {
              throw new Error('pinned relay answer too large');
            }
            while (buffer.length < head.bodyStart + head.contentLength) {
              const more = await stream.read();
              if (more.length === 0) {
                throw new Error('pinned relay closed mid-response');
              }
              buffer = concatBytes([buffer, more]);
            }
            const bodyBytes = buffer.subarray(head.bodyStart, head.bodyStart + head.contentLength);
            return { status: head.status, body: utf8Decode(bodyBytes), headers: head.headers };
          }
          for (;;) {
            if (buffer.length - head.bodyStart > 64 * 1024) {
              throw new Error('pinned relay answer too large');
            }
            const more = await stream.read();
            if (more.length === 0) {
              return { status: head.status, body: utf8Decode(buffer.subarray(head.bodyStart)), headers: head.headers };
            }
            buffer = concatBytes([buffer, more]);
          }
        }
        if (buffer.length > 16 * 1024) {
          throw new Error('pinned relay answer unreadable');
        }
        const more = await stream.read();
        if (more.length === 0) {
          throw new Error('pinned relay closed before headers');
        }
        buffer = concatBytes([buffer, more]);
      }
    }, signal);
  } catch {
    return null;
  } finally {
    stream.close();
  }
}

/**
 * Two consecutive `GET /v1/ping` over one pinned TLS connection, the first warming it up:
 * the round trip of the second in milliseconds, or null when anything failed. Mirrors the
 * iOS RelayPin.ping cadence.
 */
export async function pinnedPing(
  origin: string,
  pin: string,
  timeoutMs: number,
  signal?: CancelSignal
): Promise<number | null> {
  const target = pinnedTarget(origin);
  if (target === null) {
    return null;
  }
  const stream = new PinnedSocket();
  try {
    return await stream.withDeadline(timeoutMs, async (): Promise<number | null> => {
      await stream.connect(target, pin, timeoutMs);
      const warm = await pinnedExchange(stream, target, '/v1/ping');
      if (warm < 200 || warm >= 300) {
        return null;
      }
      const started = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
      const timed = await pinnedExchange(stream, target, '/v1/ping');
      if (timed < 200 || timed >= 300) {
        return null;
      }
      return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP) - started;
    }, signal);
  } catch {
    return null;
  } finally {
    stream.close();
  }
}

/** One WebSocket frame over the wire, opcodes of RFC 6455. */
interface WireFrame {
  opcode: number;
  final: boolean;
  payload: Uint8Array;
}

const WS_CONT = 0x0;
const WS_TEXT = 0x1;
const WS_BINARY = 0x2;
const WS_CLOSE = 0x8;
const WS_PING = 0x9;
const WS_PONG = 0xa;

interface SplitFrame {
  frame: WireFrame;
  rest: Uint8Array;
}

function readFrame(bytes: Uint8Array): SplitFrame | null {
  if (bytes.length < 2) {
    return null;
  }
  const final = (bytes[0] & 0x80) !== 0;
  const opcode = bytes[0] & 0x0f;
  if ((bytes[0] & 0x70) !== 0 || (bytes[1] & 0x80) !== 0) throw new Error('invalid relay frame');
  let length = bytes[1] & 0x7f;
  let offset = 2;
  if (opcode >= WS_CLOSE && (!final || length > 125)) throw new Error('invalid relay control frame');
  if (length === 126) {
    if (bytes.length < 4) return null;
    length = (bytes[2] << 8) | bytes[3];
    offset = 4;
  } else if (length === 127) {
    if (bytes.length < 10) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, 10);
    if (view.getUint32(2) !== 0) throw new Error('relay frame too large');
    length = view.getUint32(6);
    offset = 10;
  }
  if (length > MAX_RELAY_MESSAGE) throw new Error('relay frame too large');
  if (bytes.length < offset + length) return null;
  const payload = bytes.slice(offset, offset + length);
  return { frame: { opcode, final, payload }, rest: bytes.slice(offset + length) };
}

async function writeFrame(stream: PinnedSocket, opcode: number, payload: Uint8Array,
  beforeWrite?: () => void): Promise<void> {
  // Clients must mask every frame.
  const mask = currentCryptoPrimitives().randomBytes(4);
  const header: number[] = [0x80 | opcode];
  if (payload.length < 126) {
    header.push(0x80 | payload.length);
  } else if (payload.length <= 0xffff) {
    header.push(0x80 | 126, (payload.length >>> 8) & 0xff, payload.length & 0xff);
  } else {
    header.push(0x80 | 127,
      0, 0, 0, 0,
      (payload.length >>> 24) & 0xff, (payload.length >>> 16) & 0xff,
      (payload.length >>> 8) & 0xff, payload.length & 0xff);
  }
  const head = new Uint8Array(header.length + 4);
  for (let i = 0; i < header.length; i++) {
    head[i] = header[i];
  }
  head.set(mask, header.length);
  const body = new Uint8Array(payload.length);
  for (let i = 0; i < payload.length; i++) {
    body[i] = payload[i] ^ mask[i % 4];
  }
  await stream.write(concatBytes([head, body]), beforeWrite);
}

class RdRelayClosed extends Error {
  readonly code: number;

  constructor(code: number) {
    super('Desktop relay closed');
    this.code = code;
  }
}

interface RdGrantMessage {
  type: string;
  token: string;
}

interface RdSession {
  grant: RdGrant;
  options: RdDialOptions;
  origin: string;
  pin: string;
}

function checkRdAccess(session: RdSession, grant: RdGrant): void {
  if (session.options.signal.aborted || grant.node.origin !== session.origin || grant.node.pin !== session.pin ||
      grant.expiresAtMs <= Date.now() || !session.options.current(grant)) {
    throw new Error('Desktop relay permission expired');
  }
}

function supportsRd(response: PinnedHttpResponse | null): boolean {
  if (response === null || response.status !== 200 || utf8Encode(response.body).length > 16384) return false;
  try {
    const info = JSON.parse(response.body) as Record<string, Object>;
    return Array.isArray(info['regions']) && parseRelayInfo(info)?.features.includes('rd-relay-v1') === true;
  } catch {
    return false;
  }
}

/**
 * The relay WebSocket over a pinned TLS stream: a client handshake, binary Noise frames and
 * the relay's JSON control text. Fragmented messages are reassembled; close codes map to the
 * same refusal reasons the Network Kit transport reports.
 */
class PinnedRelayTransport extends BufferedTransport implements RdTransport {
  private readonly stream: PinnedSocket;
  private readonly target: PinnedTarget;
  private drainHandler: ((origin: string) => void) | null = null;
  private origin: string = '';
  private upgraded: boolean = false;
  private closed: boolean = false;
  private desktop?: RdSession;
  private unwatch?: () => void;
  private expiry: number = -1;
  private renewing: boolean = false;

  private constructor(stream: PinnedSocket, target: PinnedTarget) {
    super();
    this.stream = stream;
    this.target = target;
  }

  static async join(
    relayOrigin: string,
    hostId: string,
    pin: string,
    token: string | null,
    onDrain?: (origin: string) => void,
    options?: RelayDialOptions,
    desktop?: RdSession
  ): Promise<PinnedRelayTransport> {
    const target = pinnedTarget(relayOrigin);
    if (target === null) {
      throw new Error('pinned relay origin unreadable');
    }
    const timeoutMs = options?.timeoutMs ?? 10000;
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new Error('pinned relay cancelled');
    }
    const stream = new PinnedSocket();
    try {
      return await stream.withDeadline(timeoutMs, async (): Promise<PinnedRelayTransport> => {
        await stream.connect(target, pin, timeoutMs);
        const transport = new PinnedRelayTransport(stream, target);
        transport.origin = relayOrigin;
        transport.desktop = desktop;
        transport.drainHandler = onDrain !== undefined ? onDrain : null;
        await transport.handshake(desktop ? '/v1/rd/hosts/' + hostId + '/connect' : connectSocketPath(hostId));
        transport.upgraded = true;
        await transport.awaitJoin(token);
        if (desktop) {
          checkRdAccess(desktop, desktop.grant);
          transport.watchExpiry(desktop.grant);
          transport.unwatch = desktop.options.signal.onCancel((): void => transport.stopDesktop());
        }
        void transport.pump().catch((): void => {
          transport.ended(1006);
          transport.close();
        });
        return transport;
      }, signal);
    } catch (error) {
      stream.close();
      throw error instanceof Error ? error : new Error('pinned relay join failed');
    }
  }

  private async handshake(path: string): Promise<void> {
    const base64 = new util.Base64Helper();
    const key = base64.encodeToStringSync(currentCryptoPrimitives().randomBytes(16));
    const digest = cryptoFramework.createMd('SHA1');
    await digest.update({ data: utf8Encode(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11') });
    const accept = base64.encodeToStringSync((await digest.digest()).data);
    const request = `GET ${path} HTTP/1.1\r\nHost: ${this.target.hostHeader}\r\nUpgrade: websocket\r\n` +
      `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`;
    const out = new Uint8Array(request.length);
    for (let i = 0; i < request.length; i++) {
      out[i] = request.charCodeAt(i);
    }
    await this.stream.write(out);
    let buffer = new Uint8Array(0);
    for (;;) {
      const head = parsePinnedHttpHead(buffer);
      if (head !== null) {
        if (head.status !== 101) {
          if (head.status === 401 || head.status === 403) throw new HostClosedError('forbidden');
          if (head.status === 404) throw new HostClosedError('offline');
          if (head.status === 429) throw new HostClosedError('too_many');
          throw new Error(`pinned relay upgrade failed (${head.status})`);
        }
        if (head.bodyStart > 16 * 1024 || !isWebSocketUpgrade(buffer.subarray(0, head.bodyStart), accept)) {
          throw new Error('invalid relay WebSocket upgrade');
        }
        this.leftover = buffer.slice(head.bodyStart);
        return;
      }
      if (buffer.length > 16 * 1024) {
        throw new Error('pinned relay handshake unreadable');
      }
      const more = await this.stream.read();
      if (more.length === 0) {
        throw new Error('pinned relay closed during handshake');
      }
      buffer = concatBytes([buffer, more]);
    }
  }

  private leftover: Uint8Array = new Uint8Array(0);

  private stopDesktop(): void {
    this.ended(1006);
    this.close();
  }

  private watchExpiry(grant: RdGrant): void {
    clearTimeout(this.expiry);
    this.expiry = setTimeout((): void => this.stopDesktop(), grant.expiresAtMs - Date.now());
  }

  private async writeGrant(session: RdSession, type: string, grant: RdGrant): Promise<void> {
    const message: RdGrantMessage = { type, token: grant.token };
    const body = utf8Encode(JSON.stringify(message));
    await writeFrame(this.stream, WS_TEXT, body, (): void => {
      checkRdAccess(session, grant);
      if (message.token !== grant.token || session.grant.expiresAtMs <= Date.now() || !validRdGrant(grant, Date.now()) ||
          !sameRdRoute(session.grant, grant)) throw new Error('Invalid desktop relay grant');
    });
  }

  async renew(grant: RdGrant): Promise<void> {
    const session = this.desktop;
    if (!session || this.closed || this.renewing || grant.token === session.grant.token ||
        grant.expiresAtMs <= session.grant.expiresAtMs) throw new Error('Invalid desktop relay renewal');
    this.renewing = true;
    try {
      const timeout = Math.min(session.options.timeoutMs, session.grant.expiresAtMs - Date.now());
      await this.stream.withDeadline(timeout, (): Promise<void> => this.writeGrant(session, 'token', grant),
        session.options.signal);
      checkRdAccess(session, grant);
      if (this.closed || session.grant.expiresAtMs <= Date.now()) throw new Error('Desktop relay closed');
      session.grant = grant;
      this.watchExpiry(grant);
    } catch (error) {
      this.stopDesktop();
      throw error instanceof Error ? error : new Error('Desktop relay renewal failed');
    } finally {
      this.renewing = false;
    }
  }

  private async awaitJoin(token: string | null): Promise<void> {
    if (this.desktop) {
      await this.writeGrant(this.desktop, 'connect', this.desktop.grant);
    } else {
      await writeFrame(this.stream, WS_TEXT, utf8Encode(JSON.stringify(connectMessage(token))));
    }
    for (;;) {
      const message = await this.nextMessage();
      if (message.opcode === WS_TEXT) {
        try {
          const control = JSON.parse(utf8Decode(message.payload)) as Record<string, Object>;
          if (control['type'] === 'joined') return;
        } catch {
          // Never surface the relay's raw response in parser errors.
        }
      }
      // Ordinary relays may send other messages before the join acknowledgement.
      if (this.desktop) throw new Error('Desktop relay did not accept the viewer');
    }
  }

  private async pump(): Promise<void> {
    for (;;) {
      const message = await this.nextMessage();
      if (this.closed) return;
      if (this.desktop) checkRdAccess(this.desktop, this.desktop.grant);
      if (message.opcode === WS_BINARY) this.received(message.payload);
      else if (isRelayDrainMessage(utf8Decode(message.payload))) {
        if (this.desktop) throw new Error('Desktop relay draining');
        this.drainHandler?.(this.origin);
      }
    }
  }

  /** Control frames may interrupt a fragmented message, including the relay's join reply. */
  private async nextMessage(): Promise<WireFrame> {
    let opcode = WS_CONT;
    let length = 0;
    const fragments: Uint8Array[] = [];
    for (;;) {
      const parsed = readFrame(this.leftover);
      if (parsed === null) {
        const more = await this.stream.read();
        if (more.length === 0) {
          if (this.upgraded) throw new HostClosedError('offline');
          throw new Error('pinned relay closed');
        }
        this.leftover = concatBytes([this.leftover, more]);
        continue;
      }
      this.leftover = parsed.rest;
      const frame = parsed.frame;
      if (frame.opcode === WS_CLOSE) {
        const code = frame.payload.length >= 2 ? (frame.payload[0] << 8) | frame.payload[1] : 1005;
        this.ended(code);
        if (this.desktop) throw new RdRelayClosed(code);
        await writeFrame(this.stream, WS_CLOSE, frame.payload).catch((): void => {});
        throw new HostClosedError(relayRefusal(code) ?? 'offline');
      }
      if (frame.opcode === WS_PING) {
        await writeFrame(this.stream, WS_PONG, frame.payload);
        continue;
      }
      if (frame.opcode === WS_PONG) continue;
      if (opcode === WS_CONT && (frame.opcode === WS_TEXT || frame.opcode === WS_BINARY)) {
        opcode = frame.opcode;
      } else if (opcode === WS_CONT || frame.opcode !== WS_CONT) {
        throw new Error('unexpected relay fragment');
      }
      length += frame.payload.length;
      if (length > MAX_RELAY_MESSAGE) throw new Error('relay message too large');
      if (frame.final && fragments.length === 0) return { opcode, final: true, payload: frame.payload };
      if (frame.payload.length > 0) fragments.push(frame.payload);
      if (frame.final) return { opcode, final: true, payload: concatBytes(fragments) };
    }
  }

  async send(frame: Uint8Array): Promise<void> {
    if (this.closed) {
      throw new Error('Pinned relay closed');
    }
    if (frame.length === 0 || frame.length > 65535) {
      throw new Error('Invalid Noise frame size');
    }
    const session = this.desktop;
    await writeFrame(this.stream, WS_BINARY, frame, session ? (): void => checkRdAccess(session, session.grant) : undefined);
  }

  close(code?: number, _reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    clearTimeout(this.expiry);
    this.unwatch?.();
    this.unwatch = undefined;
    try {
      const payload = new Uint8Array(2);
      payload[0] = ((code ?? 1000) >>> 8) & 0xff;
      payload[1] = (code ?? 1000) & 0xff;
      void writeFrame(this.stream, WS_CLOSE, payload).catch((): void => {});
    } catch {
      // Closing a broken stream needs no frame.
    }
    this.stream.close();
  }
}

class HarmonyRelayTransport extends BufferedTransport {
  private readonly ws: webSocket.WebSocket = webSocket.createWebSocket();
  private drainHandler: ((origin: string) => void) | null = null;
  private origin: string = '';
  private opened: boolean = false;
  private closed: boolean = false;
  private socketClosed: boolean = false;
  private listenersAttached: boolean = false;

  join(
    relayOrigin: string,
    hostId: string,
    token: string | null,
    onDrain?: (origin: string) => void,
    options?: RelayDialOptions
  ): Promise<FrameTransport> {
    const signal = options?.signal;
    if (signal?.aborted) {
      this.closed = true;
      return Promise.reject(new Error('Relay dial cancelled'));
    }
    const timeoutMs = options?.timeoutMs ?? 10000;
    const ws = this.ws;
    const url = relaySocketUrl(relayOrigin, connectSocketPath(hostId));
    this.origin = relayOrigin;
    this.drainHandler = onDrain !== undefined ? onDrain : null;
    return new Promise<FrameTransport>((resolve, reject) => {
      let settled = false;
      let opened = false;
      let errorTimer: number = -1;
      let unsubCancel: (() => void) | null = null;
      const cleanup = (): void => {
        clearTimeout(timer);
        if (errorTimer !== -1) {
          clearTimeout(errorTimer);
          errorTimer = -1;
        }
        if (unsubCancel !== null) {
          unsubCancel();
          unsubCancel = null;
        }
      };
      const fail = (message: string, code?: number, answered: boolean = false): void => {
        if (settled) return;
        settled = true;
        cleanup();
        this.close();
        // A relay that closed after opening without a refusal code answered, but said nothing of the host.
        const refusal = code !== undefined ? relayRefusal(code) : null;
        if (refusal !== null) {
          reject(new HostClosedError(refusal));
        } else if (answered) {
          reject(new HostClosedError('offline'));
        } else {
          reject(new Error(message));
        }
      };
      const timer = setTimeout((): void => fail('Relay join timed out'), timeoutMs);
      if (signal !== undefined) {
        unsubCancel = signal.onCancel((): void => fail('Relay dial cancelled'));
      }
      this.listenersAttached = true;
      ws.on('open', (err: BusinessError): void => {
        if (err) {
          if (!settled) {
            this.ended(1006);
            fail('Relay connection failed');
          }
          return;
        }
        if (this.closed) {
          this.opened = true;
          this.closeNative(1000, '');
          return;
        }
        opened = true;
        this.opened = true;
        const safeToken = trustedRelay(relayOrigin, RELAY_URL) ? token : null;
        try {
          ws.send(JSON.stringify(connectMessage(safeToken))).then((sent: boolean): void => {
            if (!sent) fail('Relay connect message failed', undefined, true);
          }).catch((): void => fail('Relay connect message failed', undefined, true));
        } catch {
          fail('Relay connect message failed', undefined, true);
        }
      });
      // A second Network Kit listener for the same event can replace the first on device.
      ws.on('message', (err: BusinessError, data: string | ArrayBuffer): void => {
        if (err || this.closed) {
          return;
        }
        if (data instanceof ArrayBuffer) {
          if (settled) this.received(new Uint8Array(data));
        } else if (typeof data === 'string') {
          if (settled) {
            // Text frames after joining are the relay's own; only drain carries meaning.
            if (isRelayDrainMessage(data)) {
              this.drainHandler?.(this.origin);
            }
            return;
          }
          try {
            const parsed = JSON.parse(data) as Record<string, Object>;
            if (parsed['type'] === 'joined') {
              this.opened = true;
              settled = true;
              cleanup();
              resolve(this);
            }
          } catch {
            // Ignore non-JSON control text prior to joined.
          }
        }
      });
      ws.on('error', (): void => {
        if (this.closed) {
          return;
        }
        if (settled) {
          this.ended(1006);
          return;
        }
        if (!opened) {
          this.ended(1006);
          fail('Relay connection failed');
          return;
        }
        // Defer briefly after open so a paired close event carrying 4403/4404/4429 is not lost.
        if (errorTimer === -1) {
          errorTimer = setTimeout((): void => {
            errorTimer = -1;
            this.ended(1006);
            fail('Relay connection failed', undefined, true);
          }, 50);
        }
      });
      ws.on('close', (_err: BusinessError, res: webSocket.CloseResult): void => {
        if (errorTimer !== -1) {
          clearTimeout(errorTimer);
          errorTimer = -1;
        }
        this.socketClosed = true;
        this.detachListeners();
        // NetworkKit AsyncCallback<CloseResult> may deliver undefined res when _err is non-null.
        const code: number = res?.code ?? 1006;
        this.ended(code);
        fail(`Relay closed before join (${code})`, code, opened);
      });
      try {
        ws.connect(url).then((connected: boolean): void => {
          if (!connected) fail('Relay connection failed');
        }).catch((): void => fail('Relay connection failed'));
      } catch {
        fail('Relay connection failed');
      }
    });
  }

  /** @throws If Network Kit cannot send the frame. */
  async send(frame: Uint8Array): Promise<void> {
    if (this.closed || this.socketClosed) throw new Error('WebSocket closed');
    if (frame.length === 0 || frame.length > 65535) throw new Error('Invalid Noise frame size');
    const buffer = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength);
    if (!await this.ws.send(buffer)) throw new Error('WebSocket send failed');
  }

  private detachListeners(): void {
    if (!this.listenersAttached) {
      return;
    }
    this.listenersAttached = false;
    try {
      this.ws.off('open');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.ws.off('message');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.ws.off('error');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.ws.off('close');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
  }

  private closeNative(code: number, reason: string): void {
    if (this.socketClosed) {
      return;
    }
    this.socketClosed = true;
    try {
      this.ws.close({ code, reason }, (err: BusinessError): void => {
        if (err) {
          hilog.warn(0x0000, 'YuyuCode', 'WebSocket close failed (code %{public}d)', err.code ?? -1);
        }
      });
    } catch (error) {
      const detail = error as BusinessError;
      hilog.warn(0x0000, 'YuyuCode', 'WebSocket close threw (code %{public}d)', detail?.code ?? -1);
    }
  }

  close(code?: number, reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const shouldCloseNative = this.opened && !this.socketClosed;
    this.detachListeners();
    if (!shouldCloseNative) {
      return;
    }
    this.closeNative(code ?? 1000, reason ?? '');
  }
}

class HarmonyDirectTcpTransport extends BufferedTransport {
  private readonly tcp: socket.TCPSocket;
  private buffer: Uint8Array = new Uint8Array(0);
  private bound: boolean = false;
  private closed: boolean = false;
  private nativeClosed: boolean = false;
  private listenersAttached: boolean = false;

  constructor(tcp: socket.TCPSocket) {
    super();
    this.tcp = tcp;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Registers socket listeners only after bind creates the native socket handle. */
  attachAfterBind(): boolean {
    this.bound = true;
    if (this.closed) {
      this.closeNative();
      return false;
    }
    this.listenersAttached = true;
    this.tcp.on('message', (info: socket.SocketMessageInfo): void => {
      if (this.closed || info?.message === undefined) {
        return;
      }
      this.appendBytes(new Uint8Array(info.message));
    });
    this.tcp.on('close', (): void => {
      if (this.closed) {
        return;
      }
      this.ended(1000);
    });
    this.tcp.on('error', (err: BusinessError): void => {
      if (this.closed) {
        return;
      }
      hilog.warn(0x0000, 'YuyuCode', 'TCP error %{public}d %{public}s', err?.code ?? -1, err?.message ?? '');
      this.ended(1006);
    });
    return true;
  }

  /** @throws If Network Kit cannot send the frame. */
  async send(frame: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('TCP socket closed');
    if (frame.length === 0 || frame.length > 65535) throw new Error('Invalid Noise frame size');
    // Direct TCP uses a 2-byte big-endian length prefix per Noise message.
    const framed = new Uint8Array(2 + frame.length);
    framed[0] = (frame.length >>> 8) & 0xff;
    framed[1] = frame.length & 0xff;
    framed.set(frame, 2);
    await this.tcp.send({ data: framed.buffer });
  }

  private detachListeners(): void {
    if (!this.listenersAttached) {
      return;
    }
    this.listenersAttached = false;
    try {
      this.tcp.off('message');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.tcp.off('close');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
    try {
      this.tcp.off('error');
    } catch {
      // Ignore teardown errors if the native socket is already gone.
    }
  }

  private closeNative(): void {
    if (this.nativeClosed) {
      return;
    }
    this.nativeClosed = true;
    try {
      this.tcp.close((err: BusinessError): void => {
        if (err) {
          hilog.warn(0x0000, 'YuyuCode', 'TCP close failed (code %{public}d)', err.code ?? -1);
        }
      });
    } catch (error) {
      const detail = error as BusinessError;
      hilog.warn(0x0000, 'YuyuCode', 'TCP close threw (code %{public}d)', detail?.code ?? -1);
    }
  }

  close(_code?: number, _reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.detachListeners();
    if (this.bound) {
      this.closeNative();
    }
  }

  private appendBytes(chunk: Uint8Array): void {
    const next = new Uint8Array(this.buffer.length + chunk.length);
    next.set(this.buffer, 0);
    next.set(chunk, this.buffer.length);
    this.buffer = next;
    while (this.buffer.length >= 2) {
      const len = (this.buffer[0] << 8) | this.buffer[1];
      if (this.buffer.length < 2 + len) {
        break;
      }
      const frame = this.buffer.slice(2, 2 + len);
      this.buffer = this.buffer.slice(2 + len);
      this.received(frame);
    }
  }
}

export class HarmonyTransportDialer implements TransportDialer {
  /** Resolves the SPKI pin of a certificate-pinned relay origin, from the verified region list. */
  pinOf: ((origin: string) => string | null) | null = null;

  async dialRdRelay(hostId: string, grant: RdGrant, options: RdDialOptions): Promise<RdTransport> {
    const node = grant.node;
    const session: RdSession = { grant, options, origin: node.origin, pin: node.pin };
    const target = pinnedTarget(node.origin);
    const ordinary = pinnedTarget(node.ordinary);
    if (!isRelayHostId(hostId) || !validRdGrant(grant, Date.now()) || !target || !ordinary ||
        !literalAddress(target.host) || target.host !== ordinary.host || target.port === ordinary.port ||
        target.port < 1024) throw new Error('Invalid desktop relay target');
    checkRdAccess(session, grant);
    const timeout = Math.min(options.timeoutMs, grant.expiresAtMs - Date.now());
    const response = await pinnedHttpGet(session.origin, relayInfoPath(), session.pin, undefined, timeout, options.signal);
    if (!supportsRd(response)) throw new Error('Missing desktop relay capability');
    checkRdAccess(session, grant);
    const joinOptions: RelayDialOptions = {
      signal: options.signal,
      timeoutMs: Math.min(options.timeoutMs, grant.expiresAtMs - Date.now()),
    };
    return PinnedRelayTransport.join(session.origin, hostId, session.pin, null, undefined, joinOptions, session);
  }

  /** @throws If the TCP connection cannot be established. */
  async dialDirect(host: string, port: number, options?: DirectDialOptions): Promise<FrameTransport> {
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new Error('Direct connection cancelled');
    }
    const tcp = socket.constructTCPSocketInstance();
    const transport = new HarmonyDirectTcpTransport(tcp);
    let unsub: (() => void) | null = signal !== undefined
      ? signal.onCancel((): void => transport.close()) : null;
    try {
      const address = await socketAddress(host, port);
      if (signal?.aborted || transport.isClosed) {
        throw new Error('Direct connection cancelled');
      }
      const ipv6 = address.family === 2;
      await tcp.bind({ address: ipv6 ? '::' : '0.0.0.0', family: ipv6 ? 2 : 1, port: 0 });
      if (!transport.attachAfterBind() || signal?.aborted) {
        throw new Error('Direct connection cancelled');
      }
      await tcp.connect({
        address,
        timeout: options?.timeoutMs ?? 6000,
      });
      if (signal?.aborted || transport.isClosed) {
        throw new Error('Direct connection cancelled');
      }
      await tcp.setExtraOptions({ keepAlive: true, TCPNoDelay: true });
      if (signal?.aborted || transport.isClosed) {
        throw new Error('Direct connection cancelled');
      }
      if (unsub !== null) {
        unsub();
        unsub = null;
      }
      return transport;
    } catch {
      if (unsub !== null) {
        unsub();
        unsub = null;
      }
      transport.close();
      throw new Error(signal?.aborted ? 'Direct connection cancelled' : 'Direct connection failed');
    }
  }

  async dialRelay(
    relayOrigin: string,
    hostId: string,
    token: string | null,
    onDrain?: (origin: string) => void,
    expectedPin?: string,
    options?: RelayDialOptions
  ): Promise<FrameTransport> {
    if (token?.startsWith('kr2.')) throw new Error('Node grants cannot join an ordinary relay');
    const pin = expectedPin ?? this.pinOf?.(relayOrigin) ?? options?.officialPin ?? null;
    if (pin !== null) {
      // A pinned node takes the relay token only; the access token never leaves trusted domains.
      return PinnedRelayTransport.join(relayOrigin, hostId, pin, expectedPin === undefined ? token : null, onDrain, options);
    }
    return new HarmonyRelayTransport().join(relayOrigin, hostId, token, onDrain, options);
  }
}
