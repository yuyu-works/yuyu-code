// Pure ArkTS-compatible binary and text encoding helpers with zero Node/DOM globals.

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const HEX_ALPHABET = '0123456789abcdef';

export function concatBytes(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    total += parts[i].length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], offset);
    offset += parts[i].length;
  }
  return out;
}

export function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

/** How many letters go into one call. */
const ASCII_RUN = 1024;

export function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      // A long answer is nearly all ASCII, and one call for each of its letters would hold up the pages.
      let end = i + 1;
      while (end < bytes.length && end - i < ASCII_RUN && bytes[end] < 0x80) {
        end += 1;
      }
      out += String.fromCharCode(...bytes.subarray(i, end));
      i = end;
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i + 1 >= bytes.length) {
        throw new Error('Invalid UTF-8 sequence');
      }
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8 continuation byte');
      }
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) {
        throw new Error('Overlong UTF-8 sequence');
      }
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 2 >= bytes.length) {
        throw new Error('Invalid UTF-8 sequence');
      }
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8 continuation byte');
      }
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new Error('Invalid UTF-8 code point');
      }
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 3 >= bytes.length) {
        throw new Error('Invalid UTF-8 sequence');
      }
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8 continuation byte');
      }
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) {
        throw new Error('Invalid UTF-8 code point');
      }
      const adjusted = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adjusted >> 10), 0xdc00 + (adjusted & 0x3ff));
      i += 4;
    } else {
      throw new Error('Invalid UTF-8 lead byte');
    }
  }
  return out;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i + 2 < bytes.length) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63] +
      BASE64URL_ALPHABET[(n >>> 12) & 63] +
      BASE64URL_ALPHABET[(n >>> 6) & 63] +
      BASE64URL_ALPHABET[n & 63];
    i += 3;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += BASE64URL_ALPHABET[(n >>> 18) & 63] + BASE64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63] +
      BASE64URL_ALPHABET[(n >>> 12) & 63] +
      BASE64URL_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

export function decodeBase64Url(text: string): Uint8Array | null {
  if (text.length % 4 === 1) {
    return null;
  }
  const outLength = Math.floor((text.length * 3) / 4);
  const out = new Uint8Array(outLength);
  let outIndex = 0;
  let i = 0;
  while (i < text.length) {
    const c0 = base64UrlValue(text.charCodeAt(i));
    const c1 = i + 1 < text.length ? base64UrlValue(text.charCodeAt(i + 1)) : -1;
    if (c0 < 0 || c1 < 0) {
      return null;
    }
    const hasC2 = i + 2 < text.length;
    const hasC3 = i + 3 < text.length;
    const c2 = hasC2 ? base64UrlValue(text.charCodeAt(i + 2)) : 0;
    const c3 = hasC3 ? base64UrlValue(text.charCodeAt(i + 3)) : 0;
    if (c2 < 0 || c3 < 0) {
      return null;
    }
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outIndex++] = (n >>> 16) & 0xff;
    if (hasC2 && outIndex < outLength) {
      out[outIndex++] = (n >>> 8) & 0xff;
    }
    if (hasC3 && outIndex < outLength) {
      out[outIndex++] = n & 0xff;
    }
    i += 4;
  }
  return out;
}

function base64UrlValue(code: number): number {
  if (code >= 65 && code <= 90) {
    return code - 65;
  }
  if (code >= 97 && code <= 122) {
    return code - 71;
  }
  if (code >= 48 && code <= 57) {
    return code + 4;
  }
  if (code === 45) {
    return 62;
  }
  if (code === 95) {
    return 63;
  }
  return -1;
}

/** RFC 4648 lowercase base32 without padding. */
export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let text = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      text += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    text += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return text;
}

export function decodeBase32(text: string): Uint8Array | null {
  const bytes = new Uint8Array(Math.floor((text.length * 5) / 8));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(text.charAt(i));
    if (idx < 0) {
      return null;
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes[at++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  if ((value & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return bytes;
}

export function encodeHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += HEX_ALPHABET[b >>> 4] + HEX_ALPHABET[b & 0x0f];
  }
  return out;
}

export function decodeHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new RangeError('Hex string must have an even length');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = hexDigit(hex.charCodeAt(i * 2));
    const lo = hexDigit(hex.charCodeAt(i * 2 + 1));
    if (hi < 0 || lo < 0) {
      throw new RangeError('Invalid hex character');
    }
    out[i] = (hi << 4) | lo;
  }
  return out;
}

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) {
    return code - 48;
  }
  if (code >= 97 && code <= 102) {
    return code - 87;
  }
  if (code >= 65 && code <= 70) {
    return code - 55;
  }
  return -1;
}

function base64Value(code: number): number {
  if (code >= 65 && code <= 90) {
    return code - 65;
  }
  if (code >= 97 && code <= 122) {
    return code - 71;
  }
  if (code >= 48 && code <= 57) {
    return code + 4;
  }
  if (code === 43 || code === 45) {
    return 62;
  }
  if (code === 47 || code === 95) {
    return 63;
  }
  return -1;
}

/** Standard RFC 4648 base64 encoder with `=` padding (no Node/DOM globals). */
export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i + 2 < bytes.length) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64_ALPHABET[(n >>> 18) & 63] +
      BASE64_ALPHABET[(n >>> 12) & 63] +
      BASE64_ALPHABET[(n >>> 6) & 63] +
      BASE64_ALPHABET[n & 63];
    i += 3;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += BASE64_ALPHABET[(n >>> 18) & 63] + BASE64_ALPHABET[(n >>> 12) & 63] + '==';
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64_ALPHABET[(n >>> 18) & 63] +
      BASE64_ALPHABET[(n >>> 12) & 63] +
      BASE64_ALPHABET[(n >>> 6) & 63] +
      '=';
  }
  return out;
}

/** Standard RFC 4648 base64 decoder (ignores ASCII whitespace, accepts optional padding). */
export function decodeBase64(raw: string): Uint8Array | null {
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    clean += raw.charAt(i);
  }
  let end = clean.length;
  while (end > 0 && clean.charCodeAt(end - 1) === 61) {
    end -= 1;
  }
  if (end % 4 === 1) {
    return null;
  }
  const outLength = Math.floor((end * 3) / 4);
  const out = new Uint8Array(outLength);
  let outIndex = 0;
  let i = 0;
  while (i < end) {
    const c0 = base64Value(clean.charCodeAt(i));
    const c1 = i + 1 < end ? base64Value(clean.charCodeAt(i + 1)) : -1;
    if (c0 < 0 || c1 < 0) {
      return null;
    }
    const hasC2 = i + 2 < end;
    const hasC3 = i + 3 < end;
    const c2 = hasC2 ? base64Value(clean.charCodeAt(i + 2)) : 0;
    const c3 = hasC3 ? base64Value(clean.charCodeAt(i + 3)) : 0;
    if (c2 < 0 || c3 < 0) {
      return null;
    }
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outIndex++] = (n >>> 16) & 0xff;
    if (hasC2 && outIndex < outLength) {
      out[outIndex++] = (n >>> 8) & 0xff;
    }
    if (hasC3 && outIndex < outLength) {
      out[outIndex++] = n & 0xff;
    }
    i += 4;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}
