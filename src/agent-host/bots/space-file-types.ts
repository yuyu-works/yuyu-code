import { startsWithSvg } from '@shared/leading-markup'

/** Extensions taken as binary without decoding the file. */
export const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.tiff',
  '.avif',
  '.heic',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dmg',
  '.pkg',
  '.wasm',
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.m4a',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.docx',
  '.xlsx',
  '.pptx',
  '.pyc',
  '.class',
  '.o',
  '.a',
])

/** PDF 文件头 `%PDF-` 允许出现在前 1 KiB 内。 */
const PDF_MAGIC_PROBE_BYTES = 1024

/** SVG 魔数检测读取的最大前缀字节数。 */
const SVG_MAGIC_PROBE_BYTES = 4096

/** 常见 MIME 类型对应的小写文件扩展名映射表。 */
export const SPACE_EXT_BY_MIME: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/x-ms-bmp': '.bmp',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/tiff': '.tiff',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/webm': '.weba',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/gzip': '.gz',
  'application/x-gzip': '.gz',
  'application/json': '.json',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/x-markdown': '.md',
  'text/csv': '.csv',
  'text/html': '.html',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.ms-excel': '.xls',
}

/** 按文件头魔数嗅探常见媒体与文档的小写扩展名，用于无 MIME 或通用二进制流兜底。 */
export function sniffSpaceFileExtension(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return null
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 32))
  const ascii = (start: number, end: number) =>
    head.length >= end ? head.toString('latin1', start, end) : ''

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (head.length >= 8 && head[0] === 0x89 && ascii(1, 8) === 'PNG\r\n\x1a\n') return '.png'
  // JPEG: FF D8 FF
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return '.jpg'
  // GIF: GIF87a / GIF89a
  if (head.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return '.gif'
  // RIFF 容器：WebP / WAV
  if (head.length >= 12 && ascii(0, 4) === 'RIFF') {
    const format = ascii(8, 12)
    if (format === 'WEBP') return '.webp'
    if (format === 'WAVE') return '.wav'
  }
  // BMP：14 字节文件头 + 4 字节保留字全为 0，避免误判普通以 "BM" 开头的纯文本。
  if (
    head.length >= 14 &&
    head[0] === 0x42 &&
    head[1] === 0x4d &&
    head[6] === 0 &&
    head[7] === 0 &&
    head[8] === 0 &&
    head[9] === 0
  ) {
    return '.bmp'
  }
  // ICO: 00 00 01 00
  if (
    head.length >= 6 &&
    head[0] === 0x00 &&
    head[1] === 0x00 &&
    head[2] === 0x01 &&
    head[3] === 0x00
  ) {
    return '.ico'
  }
  // ISO BMFF 图片品牌：AVIF / HEIC
  if (head.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (brand === 'avif' || brand === 'avis') return '.avif'
    if (
      brand === 'heic' ||
      brand === 'heix' ||
      brand === 'hevc' ||
      brand === 'mif1' ||
      brand === 'msf1'
    ) {
      return '.heic'
    }
  }
  // OGG / FLAC
  if (head.length >= 4 && ascii(0, 4) === 'OggS') return '.ogg'
  if (head.length >= 4 && ascii(0, 4) === 'fLaC') return '.flac'
  // MP3（ID3 标签或 MPEG Audio 帧同步头）与 ADTS AAC
  if (head.length >= 4 && ascii(0, 3) === 'ID3') return '.mp3'
  if (head.length >= 3 && head[0] === 0xff) {
    if ((head[1]! & 0xf6) === 0xf0) return '.aac'
    const isMpegAudio =
      (head[1]! & 0xe0) === 0xe0 &&
      ((head[1]! >> 3) & 3) !== 1 &&
      ((head[1]! >> 1) & 3) !== 0 &&
      head[2]! >> 4 !== 15
    if (isMpegAudio) return '.mp3'
  }
  // PDF：允许前导字节，在前 1 KiB 中查找 `%PDF-` 标记。
  const pdfProbe = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, PDF_MAGIC_PROBE_BYTES),
  )
  if (pdfProbe.includes('%PDF-', 0, 'latin1')) return '.pdf'
  // SVG：排除含 NUL 的二进制内容后按 UTF-8 检查根 `<svg` 标记。
  const svgProbe = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, SVG_MAGIC_PROBE_BYTES),
  )
  if (!svgProbe.includes(0) && startsWithSvg(svgProbe.toString('utf8'))) return '.svg'
  return null
}

export const DELIVERABLE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
}
