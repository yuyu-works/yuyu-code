// Single-connection company server TLS + discovery probe orchestrator.
// Cryptographic invariant: `certificate`, `trustedBySystem`, and `discovery` ALWAYS originate from
// ONE single TLS connection. System CA validation is never inferred from a second disconnected
// request that could land on a different backend certificate.

import { pinnedTarget } from '../protocol/RelayPin';
import type { PinnedTarget } from '../protocol/RelayPin';
import {
  certificateMatchesHostname,
  evaluateCertificateValidity,
  inspectCertificateDer,
} from './CertificateVerification';
import type { ParsedCertificate } from './CertificateVerification';
import { INSTANCE_DISCOVERY_PATH, parseInstanceDiscovery } from './InstanceModels';
import type {
  DiscoveryParseError,
  DiscoveryParseFail,
  DiscoveryParseOk,
  InstanceDiscoveryDocument,
} from './InstanceModels';

export type InstanceProbeError =
  | 'invalid_origin'
  | 'network'
  | 'timeout'
  | 'invalid_certificate'
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'redirect_refused'
  | 'server_error'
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

export interface SingleConnectionHttpAnswer {
  status: number;
  body: string;
}

/** A single live TLS connection bound to one peer leaf certificate and one trust outcome. */
export interface SingleConnectionTlsSession {
  leafCertificateDer: Uint8Array;
  verifiedBySystemCa: boolean;
  sendGet(path: string, headers: Record<string, string>): Promise<SingleConnectionHttpAnswer>;
  close(): void;
}

export interface InstanceProbeConnector {
  /**
   * Attempts a single TLS connection with OS system CA validation enabled.
   * Returns `null` when system CA validation rejects the peer certificate (e.g. self-signed or
   * internal company CA), or throws on transport/timeout errors.
   */
  connectSystemVerified(target: PinnedTarget, timeoutMs: number): Promise<SingleConnectionTlsSession | null>;
  /**
   * Opens a single TLS connection with system CA validation disabled so the leaf certificate can
   * be inspected and manually verified out-of-band. MUST return `verifiedBySystemCa: false`.
   */
  connectUnverified(target: PinnedTarget, timeoutMs: number): Promise<SingleConnectionTlsSession>;
}

function classifyTransportError(error: Object | null | undefined): InstanceProbeError {
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (msg.includes('timed out') || msg.includes('timeout') || msg.includes('deadline')) {
    return 'timeout';
  }
  return 'network';
}

/**
 * Executes an unauthenticated company server probe over ONE bound TLS connection:
 * 1) Attempts a system-CA-verified TLS connection first.
 * 2) If system CA verification fails, closes it and opens a single unverified inspection TLS
 *    connection (forcing `trustedBySystem = false`).
 * 3) Inspects the leaf DER certificate of THAT connection and verifies hostname and validity BEFORE
 *    transmitting any HTTP bytes.
 * 4) Fetches `GET /api/v1/instance` over THAT EXACT SAME TLS connection (zero redirects, zero
 *    credentials) and strictly validates the same-origin discovery document.
 */
export async function executeSingleConnectionInstanceProbe(
  origin: string,
  connector: InstanceProbeConnector,
  timeoutMs: number = 12000,
  nowMs: number = Date.now(),
): Promise<InstanceProbeResult> {
  const target = pinnedTarget(origin);
  if (target === null) {
    return {
      ok: false,
      error: 'invalid_origin',
      httpStatus: 0,
      certificate: null,
      trustedBySystem: false,
      discovery: null,
    };
  }

  let session: SingleConnectionTlsSession | null = null;
  let trustedBySystem = false;
  let systemErr: Object | null = null;
  try {
    session = await connector.connectSystemVerified(target, timeoutMs);
    if (session !== null && session.verifiedBySystemCa === true) {
      trustedBySystem = true;
    } else if (session !== null) {
      trustedBySystem = false;
    }
  } catch (err) {
    systemErr = err as Object;
    session = null;
    trustedBySystem = false;
  }

  if (session === null) {
    if (systemErr !== null && classifyTransportError(systemErr) === 'timeout') {
      return {
        ok: false,
        error: 'timeout',
        httpStatus: 0,
        certificate: null,
        trustedBySystem: false,
        discovery: null,
      };
    }
    try {
      session = await connector.connectUnverified(target, timeoutMs);
      // Unverified inspection connections are NEVER trusted by the system CA store.
      trustedBySystem = false;
    } catch (err) {
      return {
        ok: false,
        error: classifyTransportError(err as Object),
        httpStatus: 0,
        certificate: null,
        trustedBySystem: false,
        discovery: null,
      };
    }
  }

  let cert: ParsedCertificate | null = null;
  try {
    cert = await inspectCertificateDer(session.leafCertificateDer);
    if (cert === null) {
      return {
        ok: false,
        error: 'invalid_certificate',
        httpStatus: 0,
        certificate: null,
        trustedBySystem: false,
        discovery: null,
      };
    }
    if (!certificateMatchesHostname(cert, target.host)) {
      return {
        ok: false,
        error: 'hostname_mismatch',
        httpStatus: 0,
        certificate: cert,
        trustedBySystem: false,
        discovery: null,
      };
    }
    const validity = evaluateCertificateValidity(cert, nowMs);
    if (validity !== 'valid') {
      return {
        ok: false,
        error: validity,
        httpStatus: 0,
        certificate: cert,
        trustedBySystem: false,
        discovery: null,
      };
    }

    const answer = await session.sendGet(INSTANCE_DISCOVERY_PATH, { Accept: 'application/json' });
    const status = answer.status;
    if (status >= 300 && status < 400) {
      return {
        ok: false,
        error: 'redirect_refused',
        httpStatus: status,
        certificate: cert,
        trustedBySystem,
        discovery: null,
      };
    }
    if (status >= 500 && status < 600) {
      return {
        ok: false,
        error: 'server_error',
        httpStatus: status,
        certificate: cert,
        trustedBySystem,
        discovery: null,
      };
    }
    if (status !== 200) {
      return {
        ok: false,
        error: 'http_error',
        httpStatus: status,
        certificate: cert,
        trustedBySystem,
        discovery: null,
      };
    }
    const parsed = parseInstanceDiscovery(answer.body, origin);
    if (parsed.ok === false) {
      const fail = parsed as DiscoveryParseFail;
      return {
        ok: false,
        error: fail.error,
        httpStatus: status,
        certificate: cert,
        trustedBySystem,
        discovery: null,
      };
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
  } catch (err) {
    return {
      ok: false,
      error: classifyTransportError(err as Object),
      httpStatus: 0,
      certificate: cert,
      trustedBySystem: false,
      discovery: null,
    };
  } finally {
    session.close();
  }
}
