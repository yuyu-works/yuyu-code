// Public links are resolved by the chosen computer so its catalog policy and connection apply.
import { marketplaceListingAddress } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceLink';
import { parseCommunityItem } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceModels';
import type { MarketplaceDiscoverItem } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceModels';
import { parseCommunityListingDetail } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceRedesign';
import type { CommunityListingDetail } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceRedesign';
import { HostCallError } from './HostSessions';
import { buildCommunityQueryParams, buildListingIdParams } from './MarketplaceProtocol';

type Request = (method: string, params: Object) => Promise<Object | null>;

interface SharedReply {
  state: string;
  id?: string;
}

interface PublicRow {
  id: string;
  visibility: string;
  handle: string;
  slug: string;
}

interface DirectoryPage {
  items: PublicRow[];
  error?: string | null;
  next?: string | null;
}

interface ListingPage {
  state: string;
  listing?: PublicRow;
}

export interface MarketplaceLinkResult {
  state: 'listed' | 'taken-down' | 'newer' | 'gone' | 'failed';
  item?: MarketplaceDiscoverItem;
  detail?: CommunityListingDetail;
}

function missingMethod(error: Error): boolean {
  return error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found');
}

function matches(row: PublicRow, handle: string, slug: string): boolean {
  return row.visibility === 'public' && row.handle === handle && row.slug === slug;
}

// Some older computers always answer "gone" for a public address. Only search this author's public pages.
async function searchDirectory(
  handle: string, slug: string, request: Request, current: () => boolean,
): Promise<SharedReply> {
  const seen = new Set<string>();
  let cursor: string | undefined = undefined;
  while (current()) {
    const params = buildCommunityQueryParams({ publisher: handle, cursor, refresh: cursor === undefined });
    const page = await request('market.community', params) as DirectoryPage | null;
    if (page === null || !Array.isArray(page.items)) return { state: 'failed' };
    const row = page.items.find((item: PublicRow): boolean => matches(item, handle, slug));
    if (row !== undefined) return { state: 'found', id: row.id };
    if (page.error) return { state: 'failed' };
    if (page.next === null || page.next === undefined) return { state: 'gone' };
    if (typeof page.next !== 'string' || page.next.length === 0 || seen.has(page.next)) return { state: 'failed' };
    cursor = page.next;
    seen.add(cursor);
  }
  return { state: 'failed' };
}

export async function resolveMarketplaceLink(
  address: string, request: Request, current: () => boolean,
): Promise<MarketplaceLinkResult> {
  if (address.length > 66 || !current()) return { state: 'failed' };
  const parts = address.split('/');
  const handle = parts[0].slice(1);
  const slug = parts[1];
  if (parts.length !== 2 || marketplaceListingAddress(handle, slug) !== address) return { state: 'failed' };
  try {
    let reply: SharedReply | null = null;
    try {
      const params: Record<string, string> = { address };
      reply = await request('market.sharedListing', params) as SharedReply | null;
    } catch (error) {
      if (!missingMethod(error as Error)) throw error;
      reply = { state: 'gone' };
    }
    if (reply?.state === 'gone') reply = await searchDirectory(handle, slug, request, current);
    if (reply?.state === 'newer') return { state: 'newer' };
    if (reply?.state === 'taken-down') return { state: 'taken-down' };
    if (reply?.state === 'gone') return { state: 'gone' };
    if (reply?.state !== 'found' || typeof reply.id !== 'string' || !/^[a-z2-7]{10}$/.test(reply.id) ||
      !current()) return { state: 'failed' };

    // A listing can change or disappear between the two reads. Open only a matching, renderable page.
    const raw = await request('market.communityListing', buildListingIdParams(reply.id)) as ListingPage | null;
    if (raw?.state === 'gone') return { state: 'gone' };
    if (raw?.state === 'taken-down') return { state: 'taken-down' };
    if (raw?.state !== 'listed' || raw.listing?.id !== reply.id) return { state: 'failed' };
    if (!matches(raw.listing, handle, slug)) return { state: 'gone' };
    const item = parseCommunityItem(raw.listing);
    const detail = parseCommunityListingDetail(raw);
    if (item === null || detail === null) return { state: 'failed' };
    return { state: 'listed', item, detail };
  } catch (error) {
    if (missingMethod(error as Error)) return { state: 'newer' };
    return { state: 'failed' };
  }
}
