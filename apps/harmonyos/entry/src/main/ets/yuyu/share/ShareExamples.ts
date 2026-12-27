import type { PublishedArtifact, ShareAccess, SharingStatus } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { actionLevel, sharePage } from './SharePage';
import type { Destination, ShareAction, SharePageData } from './SharePage';
import type { ShareSnapshot } from './ShareSession';

// The debug gallery uses synthetic pages only. Each example is checked against the common fixture.
export function shareExample(id: string, now: number): SharePageData {
  const access: ShareAccess = ['private-auto', 'changing', 'change-failed', 'private'].includes(id) ? 'private' :
    ['code', 'code-watch', 'code-locked', 'company-off'].includes(id) ? 'code' : 'public';
  const published = !id.startsWith('new-') && id !== 'new' && !id.startsWith('nowhere') &&
    !id.startsWith('publish') && id !== 'loading';
  const cf = id.startsWith('cloudflare') || id === 'new-to-cloudflare' || id === 'new-only-cloudflare';
  const full = id === 'nearly-full' || id === 'newer-over-full';
  const head = ['newer', 'auto-newer', 'newer-over-full', 'other-account', 'company-off', 'change-failed',
    'update-failed', 'update-failed-long', 'cloudflare-newer'].includes(id) ? 12 : 11;
  const target: Destination = cf ? 'cloudflare' : 'kettu';
  const page: PublishedArtifact = {
    id: 'art_report', version: 11, publishedAt: now - 30000, access, target,
    url: cf ? 'https://home-list.lin-demo.workers.dev/' : 'https://k3m8tq2hva.yuyupage.com/',
    otherAccount: id === 'other-account' || id === 'cloud-off',
    accountEmail: id === 'other-account' ? 'lin@example.com' : undefined,
    code: access === 'code' ? '7k4m' : undefined, codeLocked: id === 'code-locked', takenDown: id === 'taken-down'
  };
  const status: SharingStatus = {
    kettu: {
      accountEmail: id === 'nowhere' ? undefined : 'lin@example.com',
      offered: id === 'new-only-cloudflare' ? undefined : id !== 'closed' && id !== 'nowhere-closed',
      storage: { used: full ? 10.83e9 : 4.56e9, limit: 11.4e9 }
    },
    cloudflare: cf || id === 'new-two' ? { accountId: 'demo', subdomain: 'lin-demo', plainText: false } : undefined,
    published: published ? [page] : [],
    auto: { enabled: ['private-auto', 'public-auto', 'public-auto-watch', 'code-watch', 'auto-newer'].includes(id), blocked: [] }
  };
  const data: SharePageData = {
    status: id === 'loading' ? undefined : status, head, page: status.published[0], target,
    companyOff: id === 'company-off' || id === 'nowhere-company',
    cloudEnabled: id !== 'cloud-off' && id !== 'nowhere-cloud-off',
    visitors: id === 'private-auto' ? 2 : ['newer', 'code-watch', 'public-auto-watch', 'cloudflare'].includes(id) ? 3 : 0,
    choice: id === 'publishing' ? 'public' : id === 'new-two' || id === 'publish-failed' ? 'code' : 'private'
  };
  if (id === 'changing') data.doing = 'access:code';
  if (id === 'publishing') data.doing = 'publish';
  if (id === 'change-failed') data.failed = { what: 'access:code', reason: 'network' };
  if (id.startsWith('update-failed')) data.failed = { what: 'update', reason: id.endsWith('long') ? 'unsupported_file' : 'network' };
  if (id.startsWith('publish-failed')) data.failed = { what: 'publish', reason: id.endsWith('long') ? 'storage_full' : 'network' };
  return data;
}

export function preview(data: SharePageData, serial: number): ShareSnapshot {
  return { data, serial, plan: sharePage(data), availability: data.status ? 'ready' : 'loading' };
}

export function previewResult(data: SharePageData, action: ShareAction, now: number): SharePageData {
  const next = actionLevel(action);
  if (action === 'unpublish') return shareExample('new', now);
  if (action === 'publish') return shareExample(data.target === 'cloudflare' ? 'cloudflare' : data.choice, now);
  const page = data.page;
  if (page) {
    if (next) {
      page.access = next;
      page.code = next === 'code' ? '7k4m' : undefined;
    }
    if (action === 'newCode') {
      page.codeLocked = false;
      page.code = page.code === '7k4m' ? '8m2p' : '7k4m';
    }
    if (action === 'update') page.version = data.head ?? page.version;
  }
  data.doing = undefined;
  data.failed = undefined;
  return data;
}
