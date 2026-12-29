// Yuyu Code's identity: the names, folders and addresses that set this fork apart from Kettu, so
// both apps can run on one computer and this one never reaches Kettu's services. Upstream's
// constants take their values from here, which keeps each of those files one or two lines away
// from upstream when a sync merges it. Imports nothing, so every runtime can use it.

/** The app's id: the macOS bundle id and the Windows AppUserModelID. */
export const APP_ID = 'com.anzhiyu.yuyucode'

/** The folder in the user's home for what outlives the app, Kettu's `~/.kettu`. */
export const HOME_FOLDER = '.yuyu'

/**
 * The installed app's folder in Application Support on macOS and in AppData on Windows, which
 * Electron names after the product; it also holds the browser extension's Native Messaging host.
 */
export const APP_DATA_FOLDER = 'Yuyu Code'

/** electron-updater's download cache, named after package.json's name as electron-builder does. */
export const UPDATER_CACHE_FOLDER = 'yuyu-code-updater'

/** The data folder of unpackaged runs, beside the installed app's own. */
export const DEV_DATA_FOLDER = 'Yuyu Code Dev'

/** The daemon's data and log folder on macOS. */
export const DAEMON_FOLDER = 'Yuyu Code Daemon'

/** The app's folder under the XDG data folder on Linux: the daemon's data and the Native Messaging host. */
export const DAEMON_XDG_FOLDER = 'yuyu-code'

/** The daemon's service: the LaunchAgent label on macOS and the systemd user unit on Linux. */
export const DAEMON_LAUNCH_AGENT = `${APP_ID}.daemon`
export const DAEMON_SYSTEMD_UNIT = 'yuyu-code.service'

/** The Linux desktop entry, which also names the autostart entry; Electron takes its WM_CLASS from it. */
export const LINUX_DESKTOP_FILE = 'yuyu-code.desktop'

/** The browser extension's Native Messaging host. */
export const NATIVE_MESSAGING_HOST = `${APP_ID}.browser`

/**
 * What the app calls itself to agents (ACP, Codex's app server) and MCP servers, where the
 * protocol wants one word; the name people read there is PRODUCT_NAME. Codex starts the
 * User-Agent of its requests with it.
 */
export const CLIENT_NAME = 'Yuyu-Code'

/** The name the app's MCP server goes by in the agents it serves. */
export const MCP_SERVER_NAME = 'yuyu'

/** Publisher of the local official catalog before a signed plugin manifest is available. */
export const MARKETPLACE_PUBLISHER = '@yuyu-works'

/** Whether a Marketplace handle, without its `@`, is the team's own. */
export function isOwnHandle(handle: string): boolean {
  return `@${handle}` === MARKETPLACE_PUBLISHER
}

/**
 * The daemon's command, Kettu's `kettu`: ~/.local/bin/yuyu links to the version installed in the
 * `versions` folder of the daemon's XDG data folder, so it never takes the place of Kettu's.
 */
export const CLI_NAME = 'yuyu'

/**
 * The relay people run on a server of their own, Kettu's `kettu-relay`: its program and commands,
 * as in `yuyu-relay link`, and its service. Its source lives under `cmd/yuyu-relay`.
 */
export const RELAY_COMMAND = 'yuyu-relay'

/** The first part of a session's branch by default, Kettu's `kettu/`, as in `yuyu/fix-login`. */
export const BRANCH_PREFIX = 'yuyu'

/** The scheme of the app's own links. */
export const URL_SCHEME = 'yuyu'

/** The OAuth clients the account service knows this app's clients by. */
export const DESKTOP_CLIENT_ID = 'yuyu-desktop'
export const DAEMON_CLIENT_ID = 'yuyu-daemon'
export const WEB_CLIENT_ID = 'yuyu-web'

/** Public client ID of the Yuyu Code OAuth app for GitHub MCP device sign-in. */
export const GITHUB_MCP_CLIENT_ID = 'Ov23liOzMpOSO578D4Ps'

/** The website and its account API. */
export const ACCOUNT_URL = 'https://code.anzhiyu.com'
/** The main relay. */
export const RELAY_URL = 'https://yuyu-code-relay.anzhiyu.com'
/** The push gateway. */
export const PUSH_URL = 'https://yuyu-code-push.anzhiyu.com'
/** The download service: updates and the signed manifests, laid out as GitHub's releases. */
export const DOWNLOADS_URL = 'https://yuyu-code-download.anzhiyu.com'
/** The hosted web client. */
export const WEB_APP_URL = 'https://yuyu-code-app.anzhiyu.com'
/** Where the Bots' connectors receive webhooks. */
export const CONNECTORS_URL = 'https://yuyu-code-connectors.anzhiyu.com'
/** The pairing link a QR code carries. */
export const PAIRING_URL = `${ACCOUNT_URL}/pair`
/** The code repository on GitHub, as owner/name. */
export const GITHUB_REPOSITORY = 'yuyu-works/yuyu-code'
/** The code repository's page. */
export const REPOSITORY_URL = `https://github.com/${GITHUB_REPOSITORY}`
/** Where to write to the team. */
export const CONTACT_EMAIL = 'yu@anzhiyu.com'

/**
 * How the website's pages start in the interface's language: Chinese at the root, English under
 * /en, the other way round from Kettu's site.
 */
export function sitePrefix(locale: string): string {
  return locale.startsWith('zh') ? '' : '/en'
}

/** A page of the website in the interface's language. `path` starts with a slash, as in `/docs/`. */
export function siteUrl(path: string, locale = 'en'): string {
  return `${ACCOUNT_URL}${sitePrefix(locale)}${path}`
}
/** The releases on GitHub: the app's, and the native plugins'. */
export const RELEASES_URL = `https://github.com/${GITHUB_REPOSITORY}/releases`
export const PLUGINS_RELEASES_URL = 'https://github.com/yuyu-works/native-plugins/releases'

/**
 * The hosts of this project's own services, with the hosts under each. Not anzhiyu.com, the
 * domain they are named under, which has other sites on it too.
 */
export const SERVICE_DOMAINS: readonly string[] = [
  ACCOUNT_URL,
  RELAY_URL,
  PUSH_URL,
  DOWNLOADS_URL,
  WEB_APP_URL,
  CONNECTORS_URL,
].map((url) => new URL(url).hostname)

/**
 * The domain the services are named under, which has other sites on it too: a relay on it vouches
 * only for the relays named after it, not for the rest of the domain (src/shared/yuyu/relays.ts).
 */
export const SHARED_DOMAIN = 'anzhiyu.com'

export const PRODUCT_NAME = 'Yuyu Code'
export const PRODUCT_NAME_ZH = '鱼鱼 Code'

/** Yuyu Code's name as text in `locale` writes it: 鱼鱼 Code in Chinese, Yuyu Code otherwise. */
export function productName(locale = 'en'): string {
  return locale.startsWith('zh') ? PRODUCT_NAME_ZH : PRODUCT_NAME
}
