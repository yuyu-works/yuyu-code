// Rewrites what the system's SVG decoder would draw wrong in an avatar.
// Kept free of @kit.* and @yuyu/kit imports so it runs both in Node unit tests and ArkTS.

/** An `<ellipse>` with nothing in it. One that is not well-formed is left to the decoder. */
const ELLIPSE: RegExp =
  /<ellipse((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(?:\/>|>\s*<\/ellipse\s*>)/g;
const ATTRIBUTE: RegExp = /\s+([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g;
const PLAIN_LENGTH: RegExp = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px)?\s*$/i;

/** The attributes a path does not take from an ellipse. */
const REPLACED: Set<string> = new Set<string>(['cx', 'cy', 'rx', 'ry', 'd']);

/** Whether the bytes are markup rather than a raster image, none of which starts with `<`. */
export function isMarkup(bytes: Uint8Array): boolean {
  const marked = bytes.length > 2 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  for (let i = marked ? 3 : 0; i < bytes.length; i++) {
    const code = bytes[i];
    if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) continue;
    return code === 0x3c;
  }
  return false;
}

/** A length in the picture's own units, or NaN for any other, such as a percentage. */
function plainLength(raw: string): number {
  return PLAIN_LENGTH.test(raw) ? Number.parseFloat(raw) : Number.NaN;
}

/**
 * The SVG with each `<ellipse>` written as the `<path>` that draws the same, when it uses gradients.
 * The decoder is Skia's, whose SkSVGEllipse has no bounding box, so a gradient laid over that box
 * comes out black. Its SkSVGPath has one.
 */
export function ellipsesAsPaths(svg: string): string {
  if (!svg.includes('url(')) return svg;
  return svg.replace(ELLIPSE, (ellipse: string, attributes: string): string => {
    const lengths: Map<string, number> = new Map<string, number>();
    const others = attributes.replace(ATTRIBUTE, (attribute: string, name: string, quoted: string): string => {
      if (!REPLACED.has(name)) return attribute;
      lengths.set(name, plainLength(quoted.slice(1, -1)));
      return '';
    });
    const cx = lengths.get('cx') ?? 0;
    const cy = lengths.get('cy') ?? 0;
    const rx = lengths.get('rx') ?? 0;
    const ry = lengths.get('ry') ?? 0;
    if (!(rx > 0 && ry > 0) || Number.isNaN(cx + cy)) return ellipse;
    const half = `A${rx} ${ry} 0 0 1`;
    return `<path${others} d="M${cx + rx} ${cy}${half} ${cx - rx} ${cy}${half} ${cx + rx} ${cy}z"/>`;
  });
}
