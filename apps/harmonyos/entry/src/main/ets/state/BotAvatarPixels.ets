// Turns the SVG of a pack avatar into a still PNG. The Image component does not take an SVG in a
// data URL, and as pixels nothing in the file can run or load anything.
import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import { utf8Encode } from '@yuyu/kit';

/** Side an avatar is drawn at in pixels; the largest one on screen is about 100 vp. */
const SIDE = 384;

export async function svgToPngDataUrl(svg: string): Promise<string> {
  const source = image.createImageSource(utf8Encode(svg).slice().buffer as ArrayBuffer);
  try {
    const info = await source.getImageInfo(0);
    const longest = Math.max(info.size.width, info.size.height);
    if (longest <= 0) return '';
    const pixels = await source.createPixelMap({
      desiredSize: {
        width: Math.max(1, Math.round(info.size.width * SIDE / longest)),
        height: Math.max(1, Math.round(info.size.height * SIDE / longest)),
      },
      desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
    });
    const packer = image.createImagePacker();
    try {
      const png = await packer.packToData(pixels, { format: 'image/png', quality: 100 });
      return 'data:image/png;base64,' + new util.Base64Helper().encodeToStringSync(new Uint8Array(png));
    } finally {
      await packer.release();
      await pixels.release();
    }
  } finally {
    await source.release();
  }
}
