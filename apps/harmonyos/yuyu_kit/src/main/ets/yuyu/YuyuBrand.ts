// Yuyu Code's identity on HarmonyOS: the ids and addresses that set this fork apart from Kettu,
// so both apps can live on one device and this one never reaches Kettu's services. Upstream's
// constants take their values from here, keeping each file a line or two away from upstream on
// sync, as src/shared/yuyu/brand.ts does for the desktop and YuyuBrand does for iOS and Android.

export const YUYU_NAME: string = 'Yuyu Code';
export const YUYU_CHINESE_NAME: string = '鱼鱼 Code';
export const YUYU_BUNDLE_NAME: string = 'com.anzhiyu.yuyucode.harmonyos';
export const YUYU_URL_SCHEME: string = 'yuyu';

export const YUYU_HOST: string = 'code.anzhiyu.com';
export const YUYU_SITE: string = `https://${YUYU_HOST}`;
export const YUYU_APP_HOST: string = 'yuyu-code-app.anzhiyu.com';
export const YUYU_RELAY: string = 'https://yuyu-code-relay.anzhiyu.com';
// The free official relay uses the community slot on the wire.
export const PRO_RELAY: boolean = false;
/** Team Edition company servers and multi-instance switcher; stays off until team backend rollout. */
export const TEAM_INSTANCES: boolean = false;
export const YUYU_PUSH: string = 'https://yuyu-code-push.anzhiyu.com';
export const YUYU_DOWNLOADS_HOST: string = 'yuyu-code-download.anzhiyu.com';
export const YUYU_PAIRING_URL: string = `${YUYU_SITE}/pair`;

export const YUYU_DOWNLOAD_REDIRECT_HOSTS: string[] = [
  'codestatic.anzhiyu.site',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
];

export const YUYU_REPOSITORY: string = 'yuyu-works/yuyu-code';
export const YUYU_REPOSITORY_URL: string = `https://github.com/${YUYU_REPOSITORY}`;
export const YUYU_LICENSE_NOTICE_URL: string =
  `${YUYU_REPOSITORY_URL}/blob/main/apps/harmonyos/LICENSE-EXCEPTION`;
export const YUYU_CONTACT_EMAIL: string = 'yu@anzhiyu.com';

export const YUYU_CLI: string = 'yuyu';
export const YUYU_RELAY_COMMAND: string = 'yuyu-relay';
export const YUYU_BRANCH_PREFIX: string = 'yuyu';

export const YUYU_ACCOUNT_CLIENT_ID: string = 'yuyu-harmonyos';
export const YUYU_DAEMON_CLIENT_ID: string = 'yuyu-daemon';
export const YUYU_REDIRECT_URI: string = `${YUYU_BUNDLE_NAME}:/signin/callback`;

export const YUYU_MARKET_PUBLISHER: string = 'yuyu-works';

export const YUYU_SERVICE_DOMAINS: string[] = [
  YUYU_HOST,
  'yuyu-code-relay.anzhiyu.com',
  'yuyu-code-push.anzhiyu.com',
  YUYU_DOWNLOADS_HOST,
  YUYU_APP_HOST,
  'yuyu-code-connectors.anzhiyu.com',
];

export const YUYU_SHARED_DOMAIN: string = 'anzhiyu.com';

const FORBIDDEN_OWN_RELAY_DOMAINS: string[] = [
  ...YUYU_SERVICE_DOMAINS,
  'kettu.sh', 'kettu.page',
];

export type YuyuRelayName = 'yuyu' | 'kettu';

export function isYuyuRelayName(value: unknown): value is YuyuRelayName {
  return value === 'yuyu' || value === 'kettu';
}

export function yuyuShownName(chinese: boolean): string {
  return chinese ? YUYU_CHINESE_NAME : YUYU_NAME;
}

/** Chinese lives at the website root and English under /en, the opposite of upstream. */
export function yuyuSitePrefix(chinese: boolean): string {
  return chinese ? '' : '/en';
}

export function yuyuSiteUrl(path: string, chinese: boolean): string {
  return `${YUYU_SITE}${yuyuSitePrefix(chinese)}${path}`;
}

export function yuyuSitePage(path: string, chinese: boolean): string {
  return `${YUYU_HOST}${yuyuSitePrefix(chinese)}${path}`;
}

/**
 * For a main relay on YUYU_SHARED_DOMAIN, whether it vouches for `host`: hosts under its name
 * (`hk.yuyu-code-relay.anzhiyu.com`) and sibling relays named after it
 * (`yuyu-code-relay-hk.anzhiyu.com`). Returns null for a main relay elsewhere, so upstream's
 * parent-domain rule applies there. Both arguments are lowercased hostnames.
 */
export function yuyuSharedDomainVouches(host: string, main: string): boolean | null {
  const parts = main.split('.');
  const name = parts[0] ?? '';
  const parent = parts.slice(1).join('.').replace(/\.$/, '');
  if (parent !== YUYU_SHARED_DOMAIN) {
    return null;
  }
  if (host.endsWith(`.${main}`)) {
    return true;
  }
  const hostParts = host.split('.');
  const first = hostParts[0] ?? '';
  const others = hostParts.slice(1).join('.');
  return first.length > name.length + 1 && first.startsWith(`${name}-`) && others === parent;
}

/** Whether `hostname` belongs to Yuyu Code's or Kettu's hosted services (blocked as own relay). */
export function isForbiddenOwnRelayHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (clean.length === 0) {
    return false;
  }
  for (let i = 0; i < FORBIDDEN_OWN_RELAY_DOMAINS.length; i++) {
    const domain = FORBIDDEN_OWN_RELAY_DOMAINS[i];
    if (clean === domain || clean.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}
