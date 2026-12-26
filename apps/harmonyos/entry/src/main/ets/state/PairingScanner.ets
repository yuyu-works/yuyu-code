// Launches the system QR scanner (@kit.ScanKit) for Kettu pairing links and short codes,
// returning structured outcomes so WelcomeView and PairingSheet can distinguish user cancel,
// camera permission denial, invalid QR payloads, and unsupported hardware (g13-system/scan-error).

import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { isShortPairingCode, pairingInputText, parsePairingLink } from '@yuyu/kit';

export type ScanQrStatus =
  | 'ok'
  | 'cancelled'
  | 'permission_denied'
  | 'unavailable'
  | 'invalid_payload'
  | 'error';

export interface ScanQrOutcome {
  status: ScanQrStatus;
  rawValue: string;
  errorCode?: number;
}

const ERR_SCAN_CANCELLED: number = 1000500002;
const ERR_PERMISSION_DENIED_LEGACY: number = 201;
const ERR_CAMERA_PERMISSION: number = 1000500001;

export function canScanQr(): boolean {
  return canIUse('SystemCapability.Multimedia.Scan.ScanBarcode');
}

/** Validates whether a scanned or pasted string is a Kettu pairing link or 8-char short code. */
export function isValidPairingInput(raw: string): boolean {
  const trimmed = pairingInputText(raw);
  if (trimmed.length === 0) {
    return false;
  }
  return parsePairingLink(trimmed) !== null || isShortPairingCode(trimmed);
}

/** Structured QR scanner invocation with explicit error/permission classification. */
export async function scanPairingQrDetailed(context: common.Context | undefined): Promise<ScanQrOutcome> {
  if (context === undefined || !canScanQr()) {
    return { status: 'unavailable', rawValue: '' };
  }
  try {
    const options: scanBarcode.ScanOptions = {
      scanTypes: [scanCore.ScanType.QR_CODE],
      enableMultiMode: false,
      enableAlbum: true,
    };
    const result = await scanBarcode.startScanForResult(context, options);
    const value = (result.originalValue ?? '').trim();
    if (value.length === 0) {
      return { status: 'cancelled', rawValue: '' };
    }
    if (!isValidPairingInput(value)) {
      return { status: 'invalid_payload', rawValue: value };
    }
    return { status: 'ok', rawValue: value };
  } catch (err) {
    const biz = err as BusinessError;
    const code = typeof biz?.code === 'number' ? biz.code : 0;
    if (code === ERR_SCAN_CANCELLED) {
      return { status: 'cancelled', rawValue: '', errorCode: code };
    }
    if (code === ERR_PERMISSION_DENIED_LEGACY || code === ERR_CAMERA_PERMISSION) {
      return { status: 'permission_denied', rawValue: '', errorCode: code };
    }
    return { status: 'error', rawValue: '', errorCode: code };
  }
}

/** Legacy helper: returns the scanned text, or null when cancelled or unavailable. */
export async function scanPairingQr(context: common.Context | undefined): Promise<string | null> {
  const outcome = await scanPairingQrDetailed(context);
  if (outcome.status === 'ok') {
    return outcome.rawValue;
  }
  return null;
}

/** Generic QR scanner returning raw scanned text (used by company server setup QR codes). */
export async function scanRawQrDetailed(context: common.Context | undefined): Promise<ScanQrOutcome> {
  if (context === undefined || !canScanQr()) {
    return { status: 'unavailable', rawValue: '' };
  }
  try {
    const options: scanBarcode.ScanOptions = {
      scanTypes: [scanCore.ScanType.QR_CODE],
      enableMultiMode: false,
      enableAlbum: true,
    };
    const result = await scanBarcode.startScanForResult(context, options);
    const value = (result.originalValue ?? '').trim();
    if (value.length === 0) {
      return { status: 'cancelled', rawValue: '' };
    }
    return { status: 'ok', rawValue: value };
  } catch (err) {
    const biz = err as BusinessError;
    const code = typeof biz?.code === 'number' ? biz.code : 0;
    if (code === ERR_SCAN_CANCELLED) {
      return { status: 'cancelled', rawValue: '', errorCode: code };
    }
    if (code === ERR_PERMISSION_DENIED_LEGACY || code === ERR_CAMERA_PERMISSION) {
      return { status: 'permission_denied', rawValue: '', errorCode: code };
    }
    return { status: 'error', rawValue: '', errorCode: code };
  }
}
