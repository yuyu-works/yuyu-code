// Match the viewer in src/remote-host/rd-media. The ordinary P2P flow validates data channels only.
import { utf8Encode } from '../crypto/BaseEncoding';
import {
  decodeRemoteDesktopVideoFrame, REMOTE_DESKTOP_VIDEO_HEADER_BYTES as HEADER,
} from './RemoteDesktopBinary';
import type { RemoteDesktopVideoPacket } from './RemoteDesktopBinary';

const MAX_SDP_BYTES = 16 * 1024;
const MAX_CANDIDATE_BYTES = 512;

function ipv4(address: string): boolean {
  const octets = address.split('.');
  return octets.length === 4 && octets.every((octet: string): boolean =>
    /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255);
}

function validAddress(address: string): boolean {
  if (!address.includes(':')) return ipv4(address) || /^[a-z0-9-]+\.local$/i.test(address);
  // Like net.isIP, accept scoped IPv6 addresses and a final dotted IPv4 pair.
  const scope = address.indexOf('%');
  if (scope >= 0 && !/^[0-9a-z.:-]+$/i.test(address.slice(scope + 1))) return false;
  let ip = scope < 0 ? address : address.slice(0, scope);
  if (ip.includes('.')) {
    const tail = ip.lastIndexOf(':') + 1;
    if (!ipv4(ip.slice(tail))) return false;
    ip = ip.slice(0, tail) + '0:0';
  }
  const halves = ip.split('::');
  if (halves.length > 2) return false;
  let words = 0;
  for (const half of halves) {
    if (!half) continue;
    for (const word of half.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(word)) return false;
      words++;
    }
  }
  return halves.length === 1 ? words === 8 : words < 8;
}

export function validCandidate(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length > MAX_CANDIDATE_BYTES || /[^ -~]/.test(candidate)) {
    return false;
  }
  const fields = candidate.split(/ +/);
  return fields.length >= 8 && fields.length % 2 === 0 &&
    /^(?:a=)?candidate:[a-z0-9+/]+$/i.test(fields[0]) &&
    fields[1] === '1' && /^(udp|tcp)$/i.test(fields[2]) &&
    /^\d+$/.test(fields[3]) && Number(fields[3]) <= 0xffffffff &&
    validAddress(fields[4]) &&
    /^\d+$/.test(fields[5]) && Number(fields[5]) > 0 && Number(fields[5]) <= 65535 &&
    fields[6] === 'typ' && /^(host|srflx|prflx|relay)$/.test(fields[7]);
}

/** The caller counts these and subsequent trickled candidates against the same limit. */
export function inlineCandidates(sdp: string): number | null {
  if (typeof sdp !== 'string' || sdp.length > MAX_SDP_BYTES ||
    utf8Encode(sdp).length > MAX_SDP_BYTES || /\r(?!\n)|\0/.test(sdp)) return null;
  const lines = sdp.split(/\r?\n/);
  if (lines[0] !== 'v=0' || !lines[1]?.startsWith('o=') || !lines[2]?.startsWith('s=') ||
    !lines.some((line: string): boolean => /^t=\d+ \d+$/.test(line))) return null;
  let media = 0;
  let mid = 0;
  let codec = 0;
  let count = 0;
  for (const line of lines) {
    if (!line) continue;
    if (!/^[a-z]=/.test(line)) return null;
    if (line.startsWith('m=')) {
      const section = /^m=video (\d+) UDP\/TLS\/RTP\/SAVPF 96$/.exec(line);
      if (!section || !Number(section[1]) || Number(section[1]) > 65535) return null;
      media++;
    } else if (line.startsWith('a=mid:')) {
      if (!media || line !== 'a=mid:v') return null;
      mid++;
    } else if (line.startsWith('a=rtpmap:')) {
      if (!media || !/^a=rtpmap:96 H264\/90000$/i.test(line)) return null;
      codec++;
    } else if (line.startsWith('a=candidate:')) {
      if (!validCandidate(line.slice(2))) return null;
      count++;
    }
  }
  return media === 1 && mid === 1 && codec === 1 ? count : null;
}

export interface MediaPicture {
  config?: RemoteDesktopVideoPacket;
  frame: RemoteDesktopVideoPacket;
}

export function matchesConfig(config: RemoteDesktopVideoPacket, frame: RemoteDesktopVideoPacket): boolean {
  return config.displayIndex === frame.displayIndex && (!config.width || config.width === frame.width) &&
    (!config.height || config.height === frame.height);
}

/** Only complete, exclusively owned pictures reach here, so retain views into the original buffer. */
export function decodePicture(bytes: Uint8Array): MediaPicture | null {
  if (bytes.length < HEADER) return null;
  const length = HEADER + new DataView(bytes.buffer, bytes.byteOffset, HEADER).getUint32(20);
  const first = decodeRemoteDesktopVideoFrame(bytes.subarray(0, length), false);
  if (!first || first.kind === 'jpeg') return null;
  if (first.kind !== 'config') return length === bytes.length ? { frame: first } : null;
  const frame = decodeRemoteDesktopVideoFrame(bytes.subarray(length), false);
  if (!frame || frame.kind !== 'key' || !matchesConfig(first, frame)) return null;
  return { config: first, frame };
}

type Source = 'video' | 'media';

/** One display per negotiated viewer, retained across retries of the media line. */
export class MediaDisplay {
  private readonly show: (packet: RemoteDesktopVideoPacket) => void;
  private config?: RemoteDesktopVideoPacket;
  private last?: number;
  private current?: Source;
  private closed = false;

  constructor(show: (packet: RemoteDesktopVideoPacket) => void) {
    this.show = show;
  }

  get source(): Source | undefined {
    return this.current;
  }

  video(packet: RemoteDesktopVideoPacket): void {
    if (this.closed) return;
    if (packet.kind === 'config') {
      this.config = packet;
      return;
    }
    const config = packet.kind === 'key' ? this.config : undefined;
    this.config = undefined;
    this.display('video', packet, config);
  }

  media(bytes: Uint8Array): void {
    if (this.closed) return;
    const picture = decodePicture(bytes);
    if (picture) this.display('media', picture.frame, picture.config);
  }

  private display(source: Source, frame: RemoteDesktopVideoPacket, config?: RemoteDesktopVideoPacket): void {
    // Sequence numbers are unsigned and wrap. Config packets consume numbers as well.
    if (this.last !== undefined && ((frame.seq - this.last) | 0) <= 0) return;
    if (frame.kind === 'delta' && source !== this.current) return;
    if (config && !matchesConfig(config, frame)) return;
    this.last = frame.seq;
    this.current = source;
    if (config && frame.kind === 'key') this.show(config);
    if (!this.closed) this.show(frame);
  }

  disconnect(discardPictures = false): void {
    // A fallback keeps the reliable stream and its sequence space, even mid-packet.
    if (discardPictures) this.config = undefined;
    if (discardPictures || this.current === 'media') this.current = undefined;
  }

  replaceVideo(): void {
    this.disconnect(true);
    this.last = undefined;
  }

  close(): void {
    this.closed = true;
    this.config = undefined;
    this.current = undefined;
  }
}
