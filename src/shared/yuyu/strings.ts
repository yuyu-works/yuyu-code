// Upstream's text that Yuyu Code says otherwise, beyond Kettu's name, which brandText swaps: the
// fox, Kettu's picture, where the fish is now, and the orange named after it, the app icon picker
// Yuyu Code leaves out, the community, a QQ group where Kettu had a WeChat one, where the browser
// extension's updates come from, the relay version webhooks need, which every yuyu-relay has, the
// guide to running a relay, which is on the website, the scheme of a link that adds a provider, and
// the Kettu version a plugin asks for, which is not Yuyu Code's own. `{{macControl}}` and
// `{{macScreen}}` stand for what this Mac calls its permissions (mac-permissions.ts). By language,
// catalog namespace and key path.
// A test checks that upstream still has every key, so a key a sync renames or drops shows rather
// than leaving its text behind.

import { siteUrl } from './brand'
import {
  ACCOUNT_POINTS,
  BETA_VERIFICATION,
  CLOUD_SHARING,
  CLOUD_SYNC,
  HOSTED_WEB_APP,
  PAID_PLANS,
  PRO_RELAY,
} from './features'
import { macControlPermission, macScreenPermission } from './mac-permissions'
import names from './monster-names.json'

function monsterLabels(locale: 'en' | 'zh') {
  return Object.fromEntries(
    Object.entries(names).flatMap(([preset, name]) => [
      [`avatar.presets.${preset}`, name[locale]],
      [`avatar.shortPresets.${preset}`, name[locale]],
    ]),
  )
}

export const DEVICE_LIMIT_MESSAGE = {
  en: 'This account has reached its device limit. Remove an unused device and try again.',
  zh: '这个账号的设备数已达上限。请移除一台不用的设备，然后重试。',
}

// Shared by the host and the window, which does not load the hosts catalog.
export const RELAY_NOT_ALLOWED = {
  en: 'Your company has not allowed this relay',
  'zh-CN': '公司没有允许这个中继',
}

type Strings = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>

export const YUYU_STRINGS: Strings = {
  en: {
    // Upstream has a quality and a sponsor relay pool, where we have one official relay.
    hosts: {
      'devices.mainRelayRestricted':
        'The official relay does not carry device video. Connect directly, via VPN or through a self-hosted relay.',
      'remoteDesktop.mainRelayRestricted':
        'The official relay does not carry Remote Desktop video. Connect directly, via VPN or through a self-hosted relay.',
      'remoteDesktop.officialRelayRestricted':
        'The official relay does not carry Remote Desktop video. Use P2P, a direct LAN/VPN connection, or a self-hosted yuyu-relay.',
    },
    session: {
      'computerSetup.accessibility.title': 'Allow {{macControl}}',
      'computerSetup.accessibility.body':
        'Yuyu Code reads windows and clicks and types through it. System Settings opens {{macControl}}.',
      'computerSetup.accessibility.pane': '{{macControl}}',
      'computerSetup.screen-recording.title': 'Allow {{macScreen}}',
      'computerSetup.screen-recording.body':
        'Yuyu Code sees what is in a window through its screenshots. System Settings opens {{macScreen}}.',
      'computerSetup.screen-recording.pane': '{{macScreen}}',
      ...(!CLOUD_SYNC && {
        'marketPublish.description.delete':
          'This private listing and its uploaded files will be permanently deleted.',
      }),
      'computerPane.remoteRelayBlocked':
        'The official relay does not carry live video. Connect over LAN/VPN, P2P, or your own relay to watch {{host}} live.',
    },
    composer: {
      'areaCapture.permissionBody':
        'In Privacy & Security › {{macScreen}}, turn on Yuyu Code and reopen it.',
    },
    remoteDesktop: {
      'viewer.shortcutAccess':
        'Allow {{macControl}} access in System Settings to send shortcuts like ⌘Tab to the remote computer.',
      // Another computer's, whose system may be any version.
      'entry.permissionLocalHint':
        'Allow screen recording and control in System Settings on this computer first',
      'viewer.permissionLostBanner':
        'Permission to record the screen or control the host computer was revoked.',
      'viewer.errors.permissions_missing': `Not allowed on this computer yet. In its System Settings, allow Yuyu Code under ${macScreenPermission('en')} and under ${macControlPermission('en')}.`,
      ...(!PRO_RELAY && {
        'hub.hosts.p2pHint': 'The official relay does not carry video; connecting tries P2P first',
        'viewer.p2p.restrictedSummary':
          'The free official relay does not carry Remote Desktop video. Use a direct connection, P2P, or a self-hosted relay.',
        'viewer.p2p.guidanceOwnRelay':
          'Enable a self-hosted relay to stream Remote Desktop across networks.',
      }),
    },
    onboarding: HOSTED_WEB_APP
      ? {}
      : {
          'signIn.doneLead':
            'Yuyu Code cloud is on. You can now pair your phone with this computer.',
        },
    bots: {
      ...monsterLabels('en'),
      'avatar.subtitle': 'A character, a monogram, or your own square image',
      'avatar.tabPresets': 'Characters',
      'avatar.browsePacks': 'Find more in Marketplace',
      'manage.webhookKeyOther': 'Or ?{{keyParam}}= in the URL, or sessionKey in the body',
      'manage.webhookSignInHint':
        "Webhook calls reach this computer through Yuyu Code's servers or your self-hosted relay with webhooks on.",
      'manage.webhookRelayUpgradeHint':
        'Your self-hosted relay does not advertise webhook support. Update yuyu-relay and serve it on an HTTPS domain (or set KETTU_RELAY_WEBHOOKS=on).',
      // Upstream has two levels, adds what the user asks for in person, and one level for SSH.
      'manage.pageSubs.projects':
        '{{name}} reaches only what is listed here, each at the level you pick. For anything else it asks you in the chat.',
      'manage.pageSubs.ssh':
        'Servers {{name}} may use, read-only or with commands. High-risk commands, and every command on a production server, ask you each time.',
      'channel.levelOwnerHint':
        'What you say yourself follows your grants in Resources, up to full access',
    },
    host: {
      // Yuyu Code downloads no program of Kettu's to run; see WORKBENCH_MIGRATION.
      'migration.helperNotTrusted':
        'Yuyu Code does not download a migration helper. You can still import a migration folder or a Bot export (.zip).',
      'migration.helperAddressNotHttps':
        'The migration helper can only be downloaded from an https address.',
      'plugins.kettuVersion':
        'it needs Kettu {{range}}, and this app is built on Kettu {{version}}.',
      'detect.cliFailed': '{{agent}} found {{path}}, but it does not work: {{reason}}',
      // A held key is entered again; there is no switch to confirm it.
      'modelProviders.keyUnconfirmed':
        'The address of {{name}} has changed, so its saved key is not used. Enter the key again in Settings › Model providers.',
      'marketPublish.failure.storage_full':
        'Your Marketplace storage is full. Every listing counts, so delete one you no longer need.',
    },
    main: {
      'market.failure.storageFull': 'There is not enough space for this listing.',
      'market.failure.storageFullUsed':
        'There is not enough space for this listing ({{used}} of {{limit}} used).',
    },
    marketplace: {
      'published.dialogs.details.hint.private':
        'Only available on computers signed in to your account.',
      'published.dialogs.details.hint.privateToPublic':
        'Public listings are reviewed first, and appear once approved.',
      'published.me.storage': 'Marketplace storage: {{used}} / {{limit}}',
      'published.review.privateFindingsNote':
        'Live for your own computers. If you make it public, the review will look at these:',
      ...(!CLOUD_SYNC && {
        'builtin.marketTools.marketplace_delete':
          'Permanently deletes one of your private listings.',
        'redesign.signedOut.card2Body':
          'Only you can see your private listings on computers signed in to your account.',
      }),
    },
    artifacts: CLOUD_SHARING
      ? {
          'share.failures.storage_full':
            'Your cloud storage is full. Shared pages and cloud sync use the same space. Unpublish pages or delete synced content you no longer need, then try again.',
          'share.failures.taken_down':
            'This page was taken down for breaking the rules, so it can no longer be changed. If this is a mistake, write to yu@anzhiyu.com.',
          'share.selfHosted.published':
            'Yuyu Code cloud is off on this computer. Turn it on in Settings › Account to change or unpublish this page.',
          'history.publishedHere': 'Published: the page shows this version',
          'viewer.previewOnly.published':
            'This view shows its preview. The published page opens in a new tab.',
          'viewer.previewOnly.unpublished':
            'This view shows its preview. Publish the artifact to open its page in a new tab.',
        }
      : {
          'history.publishedHere': 'Published on Cloudflare',
          'viewer.previewOnly.published': 'Open the page published on Cloudflare in a new tab.',
          'viewer.previewOnly.unpublished':
            'Publish the page on Cloudflare to open it in a new tab.',
        },
    updates: {
      'browserExtension.dialog.sourceMetaMirror':
        'Downloads from yuyu-code-download.anzhiyu.com, checked with SHA-256.',
      ...(!(BETA_VERIFICATION && ACCOUNT_POINTS) && {
        'beta.signedOutDesc': 'Sign in to give feedback on this build.',
        'beta.attachLogsLabel': 'Attach diagnostic logs to the problem report',
        'beta.wellBlockedMetaPlain': 'Feedback received.',
        'beta.cardReportNote': 'Include diagnostic logs with your feedback.',
      }),
    },
    settings: {
      'computer.accessibility.description':
        'Lets Yuyu Code read apps’ windows and click and type in them. In System Settings: {{macControl}}.',
      'systemPermissions.accessibility.description':
        'Computer use: click and type in apps. In System Settings: {{macControl}}.',
      'remote.remoteDesktop.screenRecording.name': '{{macScreen}}',
      'remote.remoteDesktop.screenRecording.description':
        'Shows this screen on your devices. macOS asks for it for Yuyu Code. In System Settings: {{macScreen}}.',
      'remote.remoteDesktop.accessibility.name': '{{macControl}}',
      'remote.remoteDesktop.accessibility.description':
        'Lets your devices move the pointer and type. macOS asks for it for Yuyu Code. In System Settings: {{macControl}}.',
      'remote.keywords':
        'remote access phone iphone ipad android harmonyos tablet device devices pair pairing qr code scan connect',
      // The workbenches Kettu names here have no row; see WORKBENCH_MIGRATION.
      'migration.keywords': 'import migrate migration bot role soul memory offline zip',
      'migration.wizard.stepDownload': 'Preparing migration helper…',
      'migration.wizard.stepDownloadDone': 'Migration helper ready v{{version}} ({{size}})',
      'providers.add.importLink.placeholder': 'Paste a yuyu://provider/import?... link',
      'remote.devices.emptyHint':
        'Scan the code with Yuyu Code on iPhone, iPad, Android or HarmonyOS (community preview). On another computer, paste the link in Settings › Computers › Add computer…',
      'remote.pair.scan':
        'Scan with Yuyu Code on iPhone, iPad, Android or HarmonyOS (community preview).',
      'remote.pair.otherComputer':
        'Or enter the 8-character code or paste the link in the app or under Settings › Computers › Add computer.',
      'remote.pair.otherComputerLocal':
        'Or paste the link in the app or under Settings › Computers › Add computer.',
      'remote.relay.note.pinned':
        'The desktop, iPhone, iPad, Android and HarmonyOS (community preview) apps support pinned certificates. Browsers need a relay with a domain.',
      ...(!CLOUD_SYNC && {
        'pages.account': 'Your Yuyu Code account, devices and cloud services.',
        'account.plan.description':
          'Your account tier determines how many devices can be signed in at once.',
        'memory.providers.syncBoundaryNote': 'Managed by {{provider}}.',
        'memory.providers.syncBoundaryShort': 'Managed by {{provider}}.',
        'roles.custom.description': 'Stored locally as Markdown files in marketplace/roles/*.md.',
      }),
      ...(CLOUD_SHARING && {
        'general.cloud.offSharing':
          'New artifacts stop publishing to Yuyu Code. Pages you already published stay online. Turn the cloud back on to unpublish them.',
        'sharing.published.cloudOff':
          'Yuyu Code cloud is off on this computer. Turn it on to change or unpublish this page.',
        'sharing.auto.blockedFull_one':
          '{{count}} artifact was not published: your cloud storage, which cloud sync uses too, is full.',
        'sharing.auto.blockedFull_other':
          '{{count}} artifacts were not published: your cloud storage, which cloud sync uses too, is full.',
      }),
      // No word of page sharing here: the service may take no pages.
      'general.cloud.note':
        'A free Yuyu Code account lets you use the relay, receive iPhone notifications and send problem reports.',
      'general.cloud.keywords':
        'cloud sign in relay notifications reports local self-hosted offline',
      'account.note':
        'Sign in to use the relay and send problem reports. Sessions, agents and local network access work without an account.',
      'account.storage.description': 'Cloud storage used by this account.',
      'account.storage.keywords': 'cloud storage quota',
      ...(!CLOUD_SHARING && {
        'pages.sharing': 'Publish artifacts using your Cloudflare account.',
      }),
      ...(!BETA_VERIFICATION && {
        'about.channel.description':
          'Try new features early. The update channel applies only to this computer.',
      }),
      ...(!(BETA_VERIFICATION && ACCOUNT_POINTS) && {
        'about.channel.keywords': 'release channel stable beta preview prerelease updates testing',
      }),
      'hosts.add.device_limit': DEVICE_LIMIT_MESSAGE.en,
      'account.failures.device-limit': DEVICE_LIMIT_MESSAGE.en,
      'account.plan.name': 'Account tier',
      'account.plan.keywords': 'tier free pro limit',
      'account.subscription.name': 'Account benefits',
      'account.subscription.keywords': 'benefits status',
      'account.subscription.none': 'Inactive',
      'account.subscription.trialing': 'Temporary access',
      'account.subscription.active': 'Active',
      'account.subscription.pastDue': 'Needs attention',
      ...(CLOUD_SYNC &&
        !PAID_PLANS && {
          'sync.backend.description':
            'Use the free encrypted cloud vault (1 GB), a self-hosted relay or a storage plugin.',
          'sync.backend.storageDesc': 'Free accounts include 1 GB of encrypted cloud storage.',
          'sync.free.signedOutDesc':
            'Free accounts include end-to-end encrypted sync (1 GB). In local mode, use a self-hosted relay or storage plugin.',
        }),
      // Keys and tokens do not sync until the user turns that on.
      'sync.onboarding.description':
        'Keep your settings, themes, skills, memories, MCP servers, workflows, slash commands, agent roles and plugin list in step on all your computers. Keys and tokens are left out unless you turn them on.',
      'sync.onboarding.syncedItem3':
        'API keys, SSH private keys and MCP tokens: off by default, turn them on under Synced domains',
      'sync.core.secrets.name': 'Keys and tokens',
      'sync.core.secrets.description':
        'Off by default. Once on, your API keys, SSH private keys, MCP tokens and other credentials are encrypted on this computer and then uploaded, and your other computers receive them.',
      'sync.core.mcp.description':
        'Names, URLs, arguments and tool filters. Keys and OAuth tokens sync only with Keys and tokens on.',
      'sync.optional.modelProviders.description':
        'Syncs API addresses, custom model lists and prices. API keys sync only with Keys and tokens on.',
      'sync.optional.sshBookmarks.description':
        'Syncs aliases, addresses, ports and host fingerprints. SSH private keys and passphrases sync only with Keys and tokens on.',
      // The main relay belongs to the upstream "community" tier. "official" is the Pro tier.
      'hosts.via.officialRelay': 'Official relay',
      'hosts.page.channelOfficialPro': 'Dedicated relay',
      'hosts.relayNodes.keywords': 'relay node region speed latency test auto official routing',
      'remote.relay.keywords':
        'relay cloud anywhere internet region node latency speed account yuyu official self-hosted own server access key',
      'remote.relay.combo.officialProNote': 'Carries Remote Desktop when there is no direct path',
      'hosts.via.officialAt': 'Dedicated relay · {{region}}',
      'hosts.via.officialShort': 'Pro · {{region}}',
      'hosts.relayNodes.officialGroupLabel': 'Dedicated relay',
      'hosts.via.communityRelay': 'Official relay',
      'hosts.via.communityAt': 'Official relay · {{region}}',
      'hosts.via.communityShort': 'Official relay · {{region}}',
      'hosts.relayNodes.communityGroupLabel': 'Relay nodes',
      'hosts.relayNodes.modalTitle': 'Relay nodes',
      'hosts.relayNodes.modalDescription':
        "Which node to reach other computers through. Self-hosted relays are not here, and no node's domain or IP is shown.",
      'hosts.relayNodes.auto.description': 'Picks the fastest node, official ones first when close',
      'hosts.relayNodes.auto.descriptionBoth':
        'Picks the fastest node, official ones first when close',
      'hosts.page.channelCommunity': 'Official relay',
      'hosts.page.rdPath.directOnlySkipCommunity':
        'Direct / P2P only. The free official relay does not carry video.',
      'hosts.page.rdPath.withFallbackSkipCommunity':
        'Direct / P2P first → {{relays}} (skips the free official relay)',
      'remote.relay.comboDescription':
        'Combine official and self-hosted relays. Drag to set the failover order.',
      'remote.relay.comboDescription_web': 'Combine official and self-hosted relays on {{host}}.',
      'remote.relay.combo.rdSkipsCommunity': '(skips the free official relay)',
      'remote.relay.combo.officialName': 'Dedicated relay',
      'remote.relay.combo.officialShort': 'Pro relay',
      'remote.relay.combo.officialSignedOut':
        'Sign in with a Pro account to use the dedicated relay.',
      'remote.relay.combo.communityName': 'Official relay',
      'remote.relay.combo.communityShort': 'Official relay',
      'remote.relay.combo.communityDesc': 'Relays sessions, excluding Remote Desktop video.',
      'remote.relay.combo.communitySignedOut': 'Sign in to Yuyu Code to use the official relay.',
      'remote.relay.combo.freeBadge': 'Official',
      'remote.relay.combo.freeUnlimitedBadge': 'Official',
      'remote.topology.path.official': 'Dedicated relay',
      'remote.topology.path.community': 'Official relay',
      'remote.topology.short.official': 'Dedicated',
      'remote.topology.short.community': 'Official',
      'remote.topology.legend.official': 'Dedicated relay',
      'remote.topology.legend.community': 'Official relay',
      'remote.topology.how.official':
        'Forwarded by the dedicated relay, which sees only ciphertext.',
      'remote.topology.how.community':
        'Forwarded by an official or a sponsored node, which sees only ciphertext.',
      'remote.topology.rule.official': 'Remote Desktop may use it.',
      'remote.topology.rule.community':
        'Free. Official nodes do not carry Remote Desktop video; a sponsored node marked “Remote Desktop” may.',
      'appearance.trayIcon.descriptionMac':
        'Shown in the macOS menu bar. Follows the wallpaper by default, or switch to the colored fish or a custom color.',
      'appearance.trayIcon.keywords':
        'menu bar tray notification area icon color tint monochrome white black orange fish follow app icon',
      'appearance.trayIcon.options.brand': 'Colored fish',
      'appearance.trayIcon.subtitles.app-icon': 'Same as the app icon',
      'appearance.trayIcon.swatches.fox': 'Orange',
      'appearance.trayIcon.contrast.suggestFox': 'Use orange',
      'appearance.fonts.preview.prose': 'The quick fish 2026 — 回复正文与 English 123 混排效果。',
      // Upstream archives sessions alone; here a Bot's other chats and workflow tasks go as well.
      'conversation.archiveInactive.description':
        'Archives sessions, a Bot’s chats other than its main one, and workflow tasks that ended, once they had no activity for this long. Any that are running, waiting for you, unread, pinned, open on a device, or that hold a draft or unmerged changes stay. Nothing is deleted, and you can restore them at any time.',
      'conversation.archiveInactive.keywords':
        'archive auto archive inactive idle old sessions bot chats workflow tasks days sidebar clean up',
      'conversation.archiveInactive.waiting':
        'Set to {{days}} days on another computer. Nothing is archived on this one until you review how many sessions and tasks that takes.',
      'conversation.archiveInactive.dialogCount_one':
        '{{count}} session or workflow task will be archived shortly, together with its sub-sessions or steps. From then on, Yuyu Code archives sessions and tasks as they reach that age. Nothing is deleted, worktrees stay, and you can restore them at any time.',
      'conversation.archiveInactive.dialogCount_other':
        '{{count}} sessions or workflow tasks will be archived shortly, together with their sub-sessions and steps. From then on, Yuyu Code archives sessions and tasks as they reach that age. Nothing is deleted, worktrees stay, and you can restore them at any time.',
      'conversation.archiveInactive.dialogNone':
        'No session or workflow task to archive has been inactive that long yet. From then on, Yuyu Code archives sessions and tasks as they reach that age. Nothing is deleted, worktrees stay, and you can restore them at any time.',
      'about.wechat.name': 'QQ group',
      'about.wechat.keywords': 'qq group chat community qr code contact',
      'providers.keywords':
        'model provider api key proxy custom endpoint deepseek kimi openrouter anthropic openai volcengine ark doubao local magpie cliproxy ollama',
      'remote.relay.own.docsUrl': siteUrl('/docs/relay/', 'en'),
    },
  },
  'zh-CN': {
    hosts: {
      'devices.mainRelayRestricted': '官方中继不传输设备画面。请使用局域网直连、VPN 或自建中继。',
      'remoteDesktop.mainRelayRestricted':
        '官方中继不传输远程桌面画面。请使用局域网直连、VPN 或自建中继。',
      'remoteDesktop.officialRelayRestricted':
        '官方中继不传输远程桌面画面。请改用 P2P、局域网/VPN 直连或自建 yuyu-relay。',
    },
    session: {
      'computerSetup.accessibility.title': '允许{{macControl}}',
      'computerSetup.accessibility.body':
        '鱼鱼 Code 靠它读取窗口、点击和输入。系统设置会打开“{{macControl}}”。',
      'computerSetup.accessibility.pane': '{{macControl}}',
      'computerSetup.screen-recording.title': '允许{{macScreen}}',
      'computerSetup.screen-recording.body':
        '鱼鱼 Code 靠截图看清窗口里的内容。系统设置会打开“{{macScreen}}”。',
      'computerSetup.screen-recording.pane': '{{macScreen}}',
      ...(!CLOUD_SYNC && {
        'marketPublish.description.delete': '这个私有条目及其上传的文件会被永久删除。',
      }),
      'computerPane.remoteRelayBlocked':
        '官方中继不传输实时画面。请通过局域网/VPN、P2P 或自建中继实时旁观 {{host}}。',
      'cards.draft.send': '请智能体发送',
      'cards.draft.sent': '已请智能体发送',
      'cards.draft.useEdit': '请智能体采用修改稿',
      'cards.draft.asking': '正在请智能体处理…',
      'cards.draft.editRequested': '已请智能体采用修改稿',
    },
    composer: {
      'areaCapture.permissionBody':
        '在“隐私与安全性 › {{macScreen}}”里打开鱼鱼 Code，然后重新打开鱼鱼 Code。',
    },
    remoteDesktop: {
      'hub.empty.summary':
        '在另一台 Mac 或 Windows 电脑上装好{{product}} 并配对，就能在这里看到它的屏幕，随时接着用。',
      'hub.own.accessibility': '{{macControl}}权限',
      'hub.own.screenRecording': '{{macScreen}}权限',
      'hub.own.missingAccessibilityDesc': '还差{{macControl}}权限，现在连不进来',
      'hub.own.missingScreenDesc': '还差{{macScreen}}权限，现在连不进来',
      'hub.own.missingBothDesc': '还差{{macScreen}}和{{macControl}}权限，现在连不进来',
      'viewer.route.qualityRelay': '专属中继',
      'viewer.shortcutAccess': '给了{{macControl}}权限，⌘Tab 这类快捷键也能送过去。',
      // Another computer's, whose system may be any version.
      'entry.permissionLocalHint': '需先在该电脑的系统设置里允许录屏和控制电脑',
      'viewer.permissionLostBanner': '那台电脑上的录屏或控制电脑权限已被撤销。',
      'viewer.errors.permissions_missing': `该电脑尚未授权。请在它的系统设置里，为鱼鱼 Code 打开${macScreenPermission('zh-CN')}和${macControlPermission('zh-CN')}。`,
      ...(!PRO_RELAY && {
        'hub.hosts.p2pHint': '官方中继不传输远程画面，连接时会自动尝试 P2P 直连',
        'viewer.p2p.restrictedSummary':
          '免费官方中继不传输远程桌面画面。请使用直连、P2P 或自建中继。',
        'viewer.p2p.guidanceOwnRelay': '启用自建中继即可跨网传输远程桌面画面。',
      }),
    },
    host: {
      'migration.helperNotTrusted':
        '鱼鱼 Code 不下载迁移脚本。你仍可以导入标准迁移文件夹或 Bot 导出包（.zip）。',
      'migration.helperAddressNotHttps': '迁移脚本只能从 https 地址下载。',
      'plugins.kettuVersion': '它需要 Kettu {{range}}，这个应用基于 Kettu {{version}}。',
      'detect.cliFailed': '{{agent}} 找到了 {{path}}，但它无法正常运行：{{reason}}',
      'modelProviders.keyUnconfirmed':
        '{{name}} 的地址变了，已保存的 key 暂不使用。请到「设置 › 模型服务商」重新填写 key。',
      'marketPublish.failure.storage_full':
        '你的市场空间满了。发布的每一项都算在里面，可以删掉不再需要的。',
    },
    main: {
      'market.failure.storageFull': '空间不足，无法发布这个条目。',
      'market.failure.storageFullUsed':
        '空间不足，无法发布这个条目（已用 {{used}}，上限 {{limit}}）。',
    },
    marketplace: {
      'published.dialogs.details.hint.private': '仅登录你账号的电脑可用。',
      'published.dialogs.details.hint.privateToPublic': '转为公开后先审核，通过才会上架。',
      'published.me.storage': '市场空间：{{used}} / {{limit}}',
      'published.review.privateFindingsNote': '你自己已经可以用。转为公开后，审核会看这几处：',
      ...(!CLOUD_SYNC && {
        'builtin.marketTools.marketplace_delete': '永久删除你的一项私有作品。',
        'redesign.signedOut.card2Body': '私有作品仅你自己可见，登录账号后即可在其他电脑上使用。',
      }),
    },
    overview: {
      'overview.toast.restored': '所选项已全部恢复。',
      'overview.toast.undoFailed': '未能恢复已归档的条目。',
      'inbox.requests.allowSessionMode': '本次会话允许（可能切换到完全访问）',
      'inbox.reply.ariaLabel': '回复{{name}}',
    },
    onboarding: HOSTED_WEB_APP
      ? {}
      : { 'signIn.doneLead': '这台电脑已开启鱼鱼 Code 云服务，随时可以配对手机。' },
    bots: {
      ...monsterLabels('zh'),
      'page.placeholder': '给{{name, cjkSpaced}}交代一件事，或问它手上的活…',
      'delivery.hint': '想以后都一样？跟{{name, cjkSpaced}}说一句，或者写进 ROLE.md。',
      'sidebar.newChatIn': '在{{name, cjkSpaced}}中新建对话',
      'avatar.subtitle': '角色、双色字标，或自己的方形图片',
      'avatar.tabPresets': '角色',
      'avatar.browsePacks': '去市场找更多头像包',
      'manage.webhookKeyOther': '也可以写成网址里的 ?{{keyParam}}=，或请求体里的 sessionKey',
      'manage.webhookSignInHint':
        'Webhook 调用经鱼鱼 Code 官方中继或开启了 Webhook 的自建中继转到本机。',
      'manage.webhookRelayUpgradeHint':
        '当前自建中继未开启 Webhook 能力。请更新 yuyu-relay 并使用 HTTPS 域名模式（或设置 KETTU_RELAY_WEBHOOKS=on）。',
      'manage.pageSubs.projects':
        '{{name}} 只碰得到列在这里的，每个给到哪一级由你选。要碰别的，它会在对话里问你。',
      'manage.pageSubs.ssh':
        '{{name}} 能用的服务器，每台给只读或可执行命令。高危命令，和生产服务器上的每条命令，每次都会问你。',
      'channel.levelOwnerHint': '你本人说的，按资源里的授权走，最高到完全访问',
    },
    sidebar: {
      'row.moreFor': '{{title}}的更多操作',
    },
    artifacts: CLOUD_SHARING
      ? {
          'share.failures.storage_full':
            '云端空间满了。分享的页面和云同步共用这份空间。取消发布不用的页面，或删掉不用的同步内容，再试一次。',
          'share.failures.taken_down':
            '这个页面因违反规则被下架，不能再修改。如有疑问，请写信到 yu@anzhiyu.com 申诉。',
          'share.selfHosted.published':
            '这台电脑关闭了鱼鱼 Code 云服务。在“设置 › 账号”里打开后，才能修改或取消发布这个页面。',
          'history.publishedHere': '已发布：页面显示这一版',
          'viewer.previewOnly.published': '这里显示预览图。已发布的页面在新标签页中打开。',
          'viewer.previewOnly.unpublished':
            '这里显示预览图。发布这个产物后，可在新标签页中打开它的页面。',
        }
      : {
          'history.publishedHere': '此版本已发布到 Cloudflare',
          'viewer.previewOnly.published': '在新标签页中打开发布到 Cloudflare 的页面。',
          'viewer.previewOnly.unpublished': '将页面发布到 Cloudflare 后，即可在新标签页中打开。',
        },
    updates: {
      'browserExtension.dialog.sourceMetaMirror':
        '从 yuyu-code-download.anzhiyu.com 下载，保存前校验 SHA-256。',
      ...(!(BETA_VERIFICATION && ACCOUNT_POINTS) && {
        'beta.signedOutDesc': '登录后可反馈这个版本的使用情况。',
        'beta.attachLogsLabel': '在问题报告中附上诊断日志',
        'beta.wellBlockedMetaPlain': '已收到反馈。',
        'beta.cardReportNote': '提交反馈时会附上诊断日志。',
      }),
    },
    settings: {
      'general.promptCacheDropNotice.name': '提示词缓存命中下降提醒',
      'notifications.island.status.notInstalled': '未安装，可前往市场 › 发现 › 插件安装',
      'notifications.island.installAria': '前往市场安装灵动岛',
      'notifications.island.openAria': '在市场中管理灵动岛',
      'computer.accessibility.description':
        '让鱼鱼 Code 读取应用的窗口，并在里面点击和输入。系统设置里的名称：{{macControl}}。',
      'systemPermissions.accessibility.description':
        'Computer use：在应用中点击与输入。系统设置里的名称：{{macControl}}。',
      'remote.remoteDesktop.screenRecording.name': '{{macScreen}}',
      'remote.remoteDesktop.screenRecording.description':
        '让你的设备看到这台电脑的屏幕，由 macOS 授予鱼鱼 Code。系统设置里的名称：{{macScreen}}。',
      'remote.remoteDesktop.accessibility.name': '{{macControl}}',
      'remote.remoteDesktop.accessibility.description':
        '让你的设备移动指针和输入文字，由 macOS 授予鱼鱼 Code。系统设置里的名称：{{macControl}}。',
      'remote.keywords':
        '远程 访问 手机 平板 安卓 鸿蒙 设备 配对 二维码 扫码 连接 remote device pair qr iphone ipad android harmonyos',
      'migration.keywords': '导入 迁移 import migrate migration bot 角色 记忆 离线包 zip',
      'migration.wizard.stepDownload': '正在准备迁移工具…',
      'migration.wizard.stepDownloadDone': '已准备迁移工具 v{{version}}（{{size}}）',
      'providers.add.importLink.placeholder': '粘贴 yuyu://provider/import?... 链接',
      'remote.devices.emptyHint':
        '用鱼鱼 Code 的 iPhone、iPad、Android 或鸿蒙版（社区预览）扫码。要配对另一台电脑，请在那台电脑的「设置 › 电脑 › 添加电脑…」中粘贴链接。',
      'remote.pair.scan': '用鱼鱼 Code 的 iPhone、iPad、Android 或鸿蒙版（社区预览）扫码。',
      'remote.pair.otherComputer':
        '也可以在手机 App 或另一台电脑的「设置 › 电脑 › 添加电脑」中输入 8 位配对码或粘贴链接。',
      'remote.pair.otherComputerLocal':
        '也可以在手机 App 或另一台电脑的「设置 › 电脑 › 添加电脑」中粘贴链接。',
      'remote.relay.note.pinned':
        '桌面版、iPhone、iPad、Android 和鸿蒙版（社区预览）都能按指纹验证证书。浏览器需要使用有域名的中继。',
      ...(!CLOUD_SYNC && {
        'pages.account': '管理鱼鱼 Code 账号、登录设备和云服务。',
        'account.plan.description': '档位决定可同时登录的设备数量。',
        'memory.providers.syncBoundaryNote': '由 {{provider}} 托管。',
        'memory.providers.syncBoundaryShort': '由 {{provider}} 托管。',
        'roles.custom.description': '以 Markdown 文件保存在本机 marketplace/roles/*.md 中。',
      }),
      ...(CLOUD_SHARING && {
        'general.cloud.offSharing':
          '新的产物不再发布到鱼鱼 Code，已经发布的页面留在线上。重新打开云服务后才能取消发布。',
        'sharing.published.cloudOff':
          '这台电脑关闭了鱼鱼 Code 云服务。打开后才能修改或取消发布这个页面。',
        'sharing.auto.blockedFull_other':
          '有 {{count}} 个产物没有发布：云端空间满了，分享的页面和云同步共用这份空间。',
      }),
      'general.cloud.note': '免费登录鱼鱼 Code 后，即可使用中继、接收 iPhone 通知和提交问题报告。',
      'general.cloud.keywords': '云服务 账号 登录 中继 推送 通知 问题报告 本地 自建 离线',
      'account.note': '登录后可使用中继和提交问题报告。会话、智能体和局域网访问无需登录。',
      'account.storage.description': '此账号已使用的云存储空间。',
      'account.storage.keywords': '云存储 空间 容量',
      ...(!CLOUD_SHARING && {
        'pages.sharing': '用自己的 Cloudflare 账号发布产物。',
      }),
      ...(!BETA_VERIFICATION && {
        'about.channel.description': '提前体验新功能。更新通道仅对本机生效。',
      }),
      ...(!(BETA_VERIFICATION && ACCOUNT_POINTS) && {
        'about.channel.keywords':
          '更新通道 正式更新 测试更新 测试版 beta stable channel preview prerelease',
      }),
      'hosts.add.device_limit': DEVICE_LIMIT_MESSAGE.zh,
      'account.failures.device-limit': DEVICE_LIMIT_MESSAGE.zh,
      'account.plan.name': '账号档位',
      'account.plan.keywords': '档位 免费 专业版 上限',
      'account.subscription.name': '账号权益',
      'account.subscription.keywords': '权益 状态',
      'account.subscription.none': '未启用',
      'account.subscription.trialing': '临时可用',
      'account.subscription.active': '已启用',
      'account.subscription.pastDue': '需处理',
      'hosts.via.officialRelay': '官方中继',
      'sync.onboarding.description':
        '设置、主题、Skill、记忆、MCP 服务器、Workflow、斜杠命令、角色和插件清单，在你的每台电脑上保持一致。密钥和令牌默认不同步，需要时自己打开。',
      'sync.onboarding.syncedItem3':
        'API Key、SSH 私钥、MCP 令牌：默认不同步，可在「同步内容」里打开',
      'sync.core.secrets.name': '密钥和令牌',
      'sync.core.secrets.description':
        '默认关闭。打开后，API Key、SSH 私钥、MCP 令牌等会先在这台电脑上加密，再上传到云端，你的其他电脑也会收到。',
      'sync.core.mcp.description':
        '名称、URL、命令参数与工具过滤。密钥和 OAuth 令牌要打开「密钥和令牌」才会同步。',
      'sync.optional.modelProviders.description':
        '同步 API 地址、自定义模型清单与价格。API Key 要打开「密钥和令牌」才会同步。',
      'sync.optional.sshBookmarks.description':
        '同步别名、地址、端口与主机指纹。SSH 私钥与口令要打开「密钥和令牌」才会同步。',
      'hosts.page.channelOfficialPro': '专属中继',
      'hosts.relayNodes.keywords':
        '中继 节点 区域 延迟 测速 自动 官方 路由 relay node region latency official',
      'remote.relay.keywords':
        '中继 云 远程 任何地方 区域 节点 延迟 测速 账号 官方 自建 自己的中继 服务器 访问密钥 relay official',
      'remote.relay.combo.officialProNote': '无法直连时可转发远程桌面画面',
      ...(CLOUD_SYNC &&
        !PAID_PLANS && {
          'sync.backend.description': '可使用免费的加密云库（1 GB）、自建中继或存储插件。',
          'sync.backend.storageDesc': '免费账号包含 1 GB 加密云存储空间。',
          'sync.free.signedOutDesc':
            '免费账号可使用端到端加密云同步（1 GB）。本地模式下可使用自建中继或存储插件。',
        }),
      'hosts.via.officialAt': '专属中继 · {{region}}',
      'hosts.via.officialShort': 'Pro · {{region}}',
      'hosts.relayNodes.officialGroupLabel': '专属中继节点',
      'hosts.via.communityRelay': '官方中继',
      'hosts.via.communityAt': '官方中继 · {{region}}',
      'hosts.via.communityShort': '官方中继 · {{region}}',
      'hosts.relayNodes.communityGroupLabel': '中继节点',
      'hosts.relayNodes.modalTitle': '中继节点',
      'hosts.relayNodes.modalDescription':
        '连接其他电脑时走哪个节点。自建中继不在这里，也不会显示节点的域名或 IP。',
      'hosts.relayNodes.auto.description': '按实测延迟选最快的节点，差不多快时优先官方',
      'hosts.relayNodes.auto.descriptionBoth': '按实测延迟选最快的节点，差不多快时优先官方',
      'hosts.page.channelCommunity': '官方中继',
      'hosts.page.rdPath.directOnlySkipCommunity': '仅直连 / P2P（免费官方中继不传输视频）。',
      'hosts.page.rdPath.withFallbackSkipCommunity':
        '直连 / P2P 优先 → {{relays}}（跳过免费官方中继）',
      'remote.relay.comboDescription':
        '可组合使用官方中继和自建中继，拖动或上下移动即可设置故障切换顺序。',
      'remote.relay.comboDescription_web': '在 {{host}} 上组合使用官方中继和自建中继。',
      'remote.relay.combo.rdSkipsCommunity': '（跳过免费官方中继）',
      'remote.relay.combo.officialName': '专属中继',
      'remote.relay.combo.officialShort': 'Pro 中继',
      'remote.relay.combo.officialSignedOut': '登录 Pro 账号后即可启用专属中继。',
      'remote.relay.combo.communityName': '官方中继',
      'remote.relay.combo.communityShort': '官方中继',
      'remote.relay.combo.communityDesc': '转发会话，不传输远程桌面画面。',
      'remote.relay.combo.communitySignedOut': '登录鱼鱼 Code 账号后即可使用官方中继。',
      'remote.relay.combo.freeBadge': '官方',
      'remote.relay.combo.freeUnlimitedBadge': '官方',
      'remote.topology.path.official': '专属中继',
      'remote.topology.path.community': '官方中继',
      'remote.topology.short.official': '专属',
      'remote.topology.short.community': '官方',
      'remote.topology.legend.official': '专属中继',
      'remote.topology.legend.community': '官方中继',
      'remote.topology.how.official': '经专属中继转发，中继只看得到密文。',
      'remote.topology.how.community': '经官方节点或赞助节点转发，中继只看得到密文。',
      'remote.topology.rule.official': '远程桌面可以走。',
      'remote.topology.rule.community':
        '免费。官方节点不传输远程桌面画面，标有「远程桌面」的赞助节点可以。',
      'appearance.trayIcon.descriptionMac':
        '显示在系统顶部菜单栏。默认由系统随壁纸着色，也可切换彩色鱼鱼或自定义颜色。',
      'appearance.trayIcon.keywords':
        '菜单栏 托盘 通知区域 图标 颜色 调色 换色 单色 纯白 纯黑 彩色鱼鱼 跟随应用图标 menu bar tray icon color',
      'appearance.trayIcon.options.brand': '彩色鱼鱼',
      'appearance.trayIcon.subtitles.app-icon': '和应用图标一样',
      'appearance.trayIcon.swatches.fox': '橙色',
      'appearance.trayIcon.contrast.suggestFox': '改用橙色',
      'appearance.appIcon.options.origami-orange': '折纸白鱼',
      'appearance.appIcon.bundleUnwritableHint':
        'Yuyu Code.app 所在位置不可写（如磁盘映像），移到「应用程序」后再试。',
      'agents.idle.never': '空闲时不释放，仅在归档、删除、换智能体或退出时结束。',
      'agents.remove.trashFailedBody':
        '{{name}} 的托管配置目录没能移到废纸篓，智能体仍留在列表里。请选择接下来的处理方式：',
      'computer.allowRemoteAgentAutomation.description':
        '仅可在本机更改。允许已配对电脑的智能体经加密通道调用本机 Computer use，同样受「禁止操作的应用」与顶栏提示限制。',
      'appearance.fonts.preview.prose': 'The quick fish 2026 — 回复正文与 English 123 混排效果。',
      'conversation.archiveInactive.description':
        '会话、Bot 主对话以外的对话，以及已结束的工作流任务，超过这段时间没有活动就归档。正在运行、等你处理、未读、置顶、有草稿、正在任一设备上打开或有未合并改动的会跳过。只归档不删除，随时可以恢复。',
      'conversation.archiveInactive.keywords':
        '归档 自动归档 不活跃 闲置 旧会话 Bot 对话 工作流 任务 天数 侧栏 清理 archive inactive idle',
      'conversation.archiveInactive.waiting':
        '已在另一台电脑上设为 {{days}} 天。你在这台电脑上查看会归档多少个会话和任务并确认之前，这里不会归档。',
      'conversation.archiveInactive.dialogCount_other':
        '稍后会归档 {{count}} 个会话或工作流任务，子会话和各步骤的会话一起归档。之后会话和任务闲置到这个天数时，鱼鱼 Code 会自动归档。只归档不删除，工作树会保留，随时可以恢复。',
      'conversation.archiveInactive.dialogNone':
        '目前没有闲置这么久、可以归档的会话或工作流任务。之后会话和任务闲置到这个天数时，鱼鱼 Code 会自动归档。只归档不删除，工作树会保留，随时可以恢复。',
      'about.wechat.name': 'QQ 群',
      'about.wechat.keywords': 'QQ QQ群 群聊 社区 交流 二维码 qq group community',
      'providers.keywords':
        '模型 API 模型服务商 服务商 API key 反代 自定义 接口 DeepSeek Kimi OpenRouter Anthropic OpenAI 火山方舟 方舟 豆包 Volcengine Ark Doubao 本机反代 Magpie CLIProxy Ollama',
      'remote.relay.own.docsUrl': siteUrl('/docs/relay/', 'zh-CN'),
    },
  },
}
