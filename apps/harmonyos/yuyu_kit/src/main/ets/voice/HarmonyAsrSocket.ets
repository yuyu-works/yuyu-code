import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { concatBytes, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { isWebSocketUpgrade, parsePinnedHttpResponseHead } from '../protocol/RelayPin';
import { PinnedSocket, readFrame, writeFrame } from '../transport/HarmonyTransport';
import { certificateMatchesHostname, inspectCertificateDer } from '../yuyu/CertificateVerification';
import { ASR_HOST, ASR_LIMIT, ASR_PATH, AsrError, asrFailure, asrHeaders, VoiceCredentials } from './VolcengineAsrProtocol';

// One TLS stream for the upgrade and all audio. Never forward custom headers on a redirect.
export class HarmonyAsrSocket {
  private stream: PinnedSocket = new PinnedSocket();
  private rest: Uint8Array = new Uint8Array(0);

  async connect(auth: VoiceCredentials, current: () => boolean): Promise<void> {
    const der = await this.stream.connectForInspection({ host: ASR_HOST, port: 443, hostHeader: ASR_HOST },
      10000, false, true);
    const cert = await inspectCertificateDer(der);
    if (!cert || !certificateMatchesHostname(cert, ASR_HOST)) throw new AsrError('network');
    const base64 = new util.Base64Helper();
    const nonce = base64.encodeToStringSync(currentCryptoPrimitives().randomBytes(16));
    const digest = cryptoFramework.createMd('SHA1');
    await digest.update({ data: utf8Encode(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11') });
    const accept = base64.encodeToStringSync((await digest.digest()).data);
    const headers = asrHeaders(auth, (): string => util.generateRandomUUID());
    let request = 'GET ' + ASR_PATH + ' HTTP/1.1\r\nHost: ' + ASR_HOST + '\r\nUpgrade: websocket\r\n' +
      'Connection: Upgrade\r\nSec-WebSocket-Key: ' + nonce + '\r\nSec-WebSocket-Version: 13\r\n';
    for (const name of Object.keys(headers)) request += name + ': ' + headers[name] + '\r\n';
    await this.stream.write(utf8Encode(request + '\r\n'), (): void => {
      if (!current()) throw new AsrError('network');
    });
    while (this.rest.length <= 16384) {
      await this.more();
      const head = parsePinnedHttpResponseHead(this.rest);
      if (!head) continue;
      if (head.status !== 101) {
        const code = Number(head.headers['x-api-status-code']) || head.status;
        throw new AsrError(asrFailure(code, head.headers['x-api-message'], head.status));
      }
      if (head.bodyStart > 16384 || !isWebSocketUpgrade(this.rest.subarray(0, head.bodyStart), accept)) break;
      this.rest = this.rest.slice(head.bodyStart);
      return;
    }
    throw new AsrError('server');
  }

  private async more(): Promise<void> {
    const chunk = await this.stream.read();
    if (!chunk.length) throw new AsrError('network');
    this.rest = concatBytes([this.rest, chunk]);
  }

  async read(): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const parsed = readFrame(this.rest, ASR_LIMIT);
      if (!parsed) {
        await this.more();
        continue;
      }
      this.rest = parsed.rest;
      const frame = parsed.frame;
      if (frame.opcode === 8) throw new AsrError('network');
      if (frame.opcode === 9) {
        await writeFrame(this.stream, 10, frame.payload);
        continue;
      }
      if (frame.opcode === 10) continue;
      total += frame.payload.length;
      if (frame.opcode !== (parts.length === 0 ? 2 : 0) || total > ASR_LIMIT || parts.length >= 1024) {
        throw new AsrError('server');
      }
      parts.push(frame.payload);
      if (frame.final) return concatBytes(parts);
    }
  }

  send(data: Uint8Array, current: () => boolean): Promise<void> {
    return writeFrame(this.stream, 2, data, (): void => {
      if (!current()) throw new AsrError('network');
    });
  }

  close(): void { this.stream.close(); }
}
