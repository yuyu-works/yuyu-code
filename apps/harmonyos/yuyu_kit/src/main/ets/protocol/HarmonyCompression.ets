import { taskpool } from '@kit.ArkTS';
import { zlib } from '@kit.BasicServicesKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import type { ChannelCompression } from './Channel';

/** The channel uses RFC 1951 raw DEFLATE, including a bounded inflate output. */
export class HarmonyChannelCompression implements ChannelCompression {
  private readonly windowBits: number;

  constructor(gzip: boolean = false) {
    this.windowBits = gzip ? 31 : -15;
  }

  async deflate(body: Uint8Array): Promise<Uint8Array> {
    // TaskPool transfers ArrayBuffers by default. Keep the caller's view and its siblings usable.
    const input = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
    return await taskpool.execute(deflateFrame, input, this.windowBits) as Uint8Array;
  }

  async inflate(body: Uint8Array, limit: number): Promise<Uint8Array | null> {
    // Even a small compressed frame can expand to a large snapshot.
    const input = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
    return await taskpool.execute(inflateFrame, input, limit, this.windowBits) as Uint8Array | null;
  }
}

@Concurrent
async function deflateFrame(input: ArrayBuffer, windowBits: number): Promise<Uint8Array> {
  const zip = zlib.createZipSync();
  const stream: zlib.ZStream = {};
  await zip.deflateInit2(stream, zlib.CompressLevel.COMPRESS_LEVEL_DEFAULT_COMPRESSION,
    zlib.CompressMethod.DEFLATED, windowBits, zlib.MemLevel.MEM_LEVEL_DEFAULT,
    zlib.CompressStrategy.COMPRESS_STRATEGY_DEFAULT_STRATEGY);
  try {
    const output = new ArrayBuffer(await zip.deflateBound(stream, input.byteLength));
    stream.nextIn = input;
    stream.availableIn = input.byteLength;
    stream.nextOut = output;
    stream.availableOut = output.byteLength;
    const status = await zip.deflate(stream, zlib.CompressFlushMode.FINISH);
    const result = await zip.getZStream();
    if (status !== zlib.ReturnStatus.STREAM_END || result.totalOut === undefined) {
      throw new Error('Channel compression failed');
    }
    return new Uint8Array(output.slice(0, result.totalOut));
  } finally {
    await zip.deflateEnd(stream);
  }
}

@Concurrent
async function inflateFrame(input: ArrayBuffer, limit: number, windowBits: number): Promise<Uint8Array | null> {
  const BUFFER_TOO_SMALL = 17800007;
  let capacity = Math.min(limit, Math.max(4096, input.byteLength * 3));
  while (capacity <= limit) {
    const zip = zlib.createZipSync();
    const output = new ArrayBuffer(capacity);
    const stream: zlib.ZStream = {};
    let grow = false;
    try {
      await zip.inflateInit2(stream, windowBits);
      stream.nextIn = input;
      stream.availableIn = input.byteLength;
      stream.nextOut = output;
      stream.availableOut = capacity;
      let status: zlib.ReturnStatus;
      try {
        status = await zip.inflate(stream, zlib.CompressFlushMode.FINISH);
      } catch (error) {
        const failure = error as BusinessError;
        // HarmonyOS throws 17800007 when the output buffer cannot hold the decompressed data,
        // where zlib proper returns BUF_ERROR: retry larger. Any other failure is corrupt input.
        if (failure.code !== BUFFER_TOO_SMALL) {
          hilog.warn(0x0000, 'YuyuCode', 'Cannot inflate a %{public}dB channel frame (code %{public}d)',
            input.byteLength, failure.code ?? -1);
          return null;
        }
        grow = true;
        status = zlib.ReturnStatus.OK;
      }
      const result = await zip.getZStream();
      if (!grow && status === zlib.ReturnStatus.STREAM_END) {
        if (result.totalOut === undefined || result.totalOut > limit || result.totalIn !== input.byteLength) return null;
        return new Uint8Array(output.slice(0, result.totalOut));
      }
      if (!grow) {
        // A full output buffer is progress, not failure: zlib reports it as BUF_ERROR, or as OK
        // when more output was pending. Anything else is corrupt input or a limit breach.
        if ((status !== zlib.ReturnStatus.BUF_ERROR && status !== zlib.ReturnStatus.OK) ||
          result.totalOut !== capacity) return null;
      }
    } finally {
      await zip.inflateEnd(stream);
    }
    if (capacity === limit) return null;
    capacity = Math.min(limit, capacity * 2);
  }
  return null;
}
