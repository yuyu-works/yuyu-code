import { YUYU_SITE, YUYU_URL_SCHEME } from '../yuyu/YuyuBrand';

const PREFIX = `${YUYU_URL_SCHEME}://marketplace/`;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$/;

// Recognize the destination even when the address is invalid, before handling other kinds of Want.
export function isMarketplaceUri(raw: string): boolean {
  return /^\s*yuyu:\/\/(?:[^/?#]*@)?marketplace(?:[:/?#]|$)/i.test(raw);
}

export function marketplaceListingAddress(handle: string, slug: string): string {
  if (!NAME.test(handle) || !NAME.test(slug)) return '';
  return `@${handle.toLowerCase()}/${slug.toLowerCase()}`;
}

/** Public listings only. Split before decoding so neither an encoded slash nor a dot segment can change the path. */
export function parseMarketplaceLink(raw: string): string {
  if (!raw.startsWith(PREFIX) || raw.length > PREFIX.length + 3 * (1 + 32 + 1 + 32)) return '';
  const parts = raw.slice(PREFIX.length).split('/');
  if (parts.length !== 2) return '';
  try {
    const author = decodeURIComponent(parts[0]);
    return author.startsWith('@') ? marketplaceListingAddress(author.slice(1), decodeURIComponent(parts[1])) : '';
  } catch {
    return '';
  }
}

export function marketplaceListingUrl(handle: string, slug: string): string {
  const path = marketplaceListingAddress(handle.replace(/^@/, ''), slug);
  return path.length > 0 ? `${YUYU_SITE}/marketplace/${path}` : '';
}
