// Paths and module references only. In particular, bare 'kettu-builtin' and '_kettu-builtin'
// name sync records, and the MCP tools in the OpenCode fixture keep their original names.
function sourcePath(path) {
  return path
    .replace(/\bkettu-(island|remote-desktop)\b/g, 'yuyu-$1')
    .replace(/\/kettu-(calls|builtin|hosts|commands|roles|code-theme)\b/g, '/yuyu-$1')
    .replaceAll('/opencode-kettu-tools.json', '/opencode-yuyu-tools.json')
    .replaceAll('/sharing/kettu.ts', '/sharing/yuyu.ts')
    .replaceAll('/daemon/kettu.sh', '/daemon/yuyu.sh')
    .replaceAll('/harness-checks/kettu.mjs', '/harness-checks/yuyu.mjs')
    .replaceAll('KettuDockTile', 'YuyuDockTile')
}

// Plugin IDs, IPC tags, signing domains and environment variables are shared with upstream.
// Only the helper's bundle (the owner of macOS grants) has its own ID.
function nativePlugins(path, text) {
  if (
    !/^src\/main\/(?:native-plugins|island|remote-desktop)\//.test(path) &&
    !path.startsWith('tools/workflow/build-native-plugins-manifest.') &&
    !path.startsWith('src/shared/native-plugins.')
  )
    return text
  return text
    .replaceAll('sh.kettu.remote-desktop.helper', 'com.anzhiyu.yuyucode.remote-desktop.helper')
    .replaceAll('Kettu Remote Desktop', 'Yuyu Code Remote Desktop')
    .replaceAll('Kettu Dynamic Island', 'Yuyu Code Dynamic Island')
    .replaceAll('KettuAI · Team 5PY8L3B2PV', 'Yuyu Code · Team 6HR7NG45WU')
    .replaceAll('KettuAI Release Signing Key', 'Yuyu Code Release Signing Key')
    .replaceAll('@kettu-labs', '@yuyu-works')
    .replaceAll('KettuAI/plugins', 'yuyu-works/native-plugins')
    .replaceAll('github.com/KettuAI/Kettu/releases', 'github.com/yuyu-works/yuyu-code/releases')
    .replaceAll('download.kettu.sh', 'yuyu-code-download.anzhiyu.com')
}

function iconPath(path) {
  return path
    .replaceAll('assets/kettu-fox.svg', 'assets/yuyu-mark.svg')
    .replaceAll('assets/kettu-icon-origami-kettu.svg', 'assets/yuyu-icon-origami-yuyu.svg')
    .replaceAll('assets/kettu-', 'assets/yuyu-')
    .replace(/app-icons\/(origami-)?kettu\.(png|ico)/g, 'app-icons/$1yuyu.$2')
}

export function renamePath(path) {
  // Our Chinese README is README.md, so a change to upstream's would conflict with a file we do
  // not have. The sync still lists what changes in its English one.
  if (path === 'README.zh-CN.md') return null
  // Nothing reads these two masks. Remove their generators and lint exceptions below too.
  if (/^src\/renderer\/src\/assets\/kettu-glyph-on-(dark|light)\.svg$/.test(path)) return null
  if (path.startsWith('resources/app-icons/') || path.startsWith('src/renderer/src/assets/')) {
    return iconPath(path)
  }
  return sourcePath(path)
}

// Only reviewed identifiers. Never replace an arbitrary camel-case word: inKettuGroup,
// focusKettu, minKettuVersion, fromKettu and other wire or manifest fields must survive.
const identifiers = new Set(
  `kettuAppBundlePath kettuAhead kettuGatewayTarget kettuFetch KettuAccess KettuApi KettuBuiltinGroup KettuBuiltinRow KettuCard KettuCloudSyncBackend
  KettuCloudSyncBackendOptions KettuCodeTheme KettuCommand KettuCommandsStore KettuDividerEvent
  KettuEntry KettuEventLine KettuGatewayCall KettuMark KettuPage KettuPages KettuQueuedMeta
  KettuRelease KettuResumeDivider KettuRole KettuRolesStore KettuRow KettuShare KettuShareDeps
  KettuSharing KettuSharingAccount KettuSkill KettuStorage KettuTool KettuTray KettuUnauthorized
  KettuUpdateFailure FromKettuEvent InstalledKettuPlugin BuiltIntoKettuSection DraggableKettuTile
  OpenKettuWidget PairedHostKettuRow parseFromKettuEvent isKettuDividerEvent isKettuBuiltinGroup
  loadKettuCommands useKettuCommands useKettuCommandsStore loadKettuRoles useKettuRoles
  useKettuRolesStore useKettuSwitches startKettuAppDrag isKettuCodeTheme kettuCodeTheme
  isKettuServiceUrl guardKettuFetch allKettuSkills writeKettuSkills kettuSkills kettuSkillDirs
  kettuSkillRoot kettuGatewayCallOf isKettuGatewayTitle registerKettuProtocolClient
  findKettuDeepLinkInArgv isKettuDeepLink stripKettuDeepLinksFromArgv redactKettuDeepLink
  upsertKettuKnownHost kettuRelease kettuShare atKettu listKettu origamiKettuUrl kettuUrl`.split(
    /\s+/,
  ),
)

function symbols(text) {
  return text
    .replace(/\b\w*[Kk]ettu\w*\b/g, (word) =>
      identifiers.has(word) ? word.replace('Kettu', 'Yuyu').replace('kettu', 'yuyu') : word,
    )
    .replace(
      /\bKETTU_(BUILTIN_GROUPS|CODE_THEMES|DOMAINS|PAGE|ACCOUNT|REPOSITORY_URL|HOME_FOLDER|URL_SCHEME|URL_PREFIX)\b/g,
      'YUYU_$1',
    )
}

function icons(path, text) {
  if (path === 'tools/brand/build.mjs') {
    text = text
      .replace('fox and glyphs', 'fox')
      .replace('  glyphSvg,\n', '')
      .replace(/ {2}\/\/ The launch cover's fox,[^\n]*\n {2}for \(const ground [^]*?\n {2}}\n/, '')
  }
  if (path === 'tools/brand/build.mjs' || path === 'tools/brand/fox.mjs') {
    text = text.replaceAll("'kettu'", "'yuyu'").replaceAll("'origami-kettu'", "'origami-yuyu'")
  }
  if (path === 'tools/lint/css-colors.mjs') {
    text = text
      .replace(/ {2}'src\/renderer\/src\/assets\/kettu-glyph-on-(dark|light)\.svg',\n/g, '')
      .replace(
        'the app icon, its fox,\n// and the glyphs, whose colors only set their masks.',
        'the app icon and mark.',
      )
  }
  // Settings and synced preferences carry the original IDs. Translate them only on disk.
  if (path === 'src/main/app-icon.ts') {
    text = text.replace(
      "  return platform === 'win32' ? `${icon}.ico` : `${icon}.png`",
      "  const file = icon.replace('kettu', 'yuyu')\n  return platform === 'win32' ? `${file}.ico` : `${file}.png`",
    )
  }
  if (path === 'src/main/file-access.ts') text = text.replaceAll("'kettu.png'", "'yuyu.png'")
  return iconPath(text)
}

function nativePackage(path, text) {
  const crate = /^native\/(browser-host|mcp-bridge|ios-device)\/Cargo\.(toml|lock)$/.exec(path)
  if (!crate) return text
  const name = crate[1]
  const before = `name = "kettu-${name}"`
  if (!text.includes(before) || text.includes(`name = "yuyu-${name}"`)) return text
  text = text.replace(before, `name = "yuyu-${name}"`)
  // Existing Native Messaging registrations and MCP configs point directly to these binaries.
  if (crate[2] === 'toml') {
    text = text.replace(
      '[dependencies]',
      `[[bin]]\n${before}\npath = "src/main.rs"\n\n[dependencies]`,
    )
  }
  return text
}

// The Dock tile plugin draws the chosen icon from Resources/app-icons, whose files we renamed;
// the icon IDs in settings keep their original names (see app-icon.ts above).
function dockTile(path, text) {
  text = text.replaceAll('KettuDockTile', 'YuyuDockTile')
  if (path === 'native/dock-tile-plugin/Sources/KettuDockTilePlugin.swift') {
    text = text.replace(
      'let iconURL = appIconsDir.appendingPathComponent("\\(normalized).png", isDirectory: false)',
      'let file = normalized.replacingOccurrences(of: "kettu", with: "yuyu")\n        let iconURL = appIconsDir.appendingPathComponent("\\(file).png", isDirectory: false)',
    )
  }
  return text
}

export function renameText(path, text) {
  if (!/[Kk]ettu|KETTU/.test(text)) return text
  text = nativePlugins(path, text)
  if (path === 'eslint.config.mjs' || path === 'tools/lint/eslint-plugin.mjs') {
    return text.replace(/\bkettu\b/g, 'yuyu')
  }
  if (/^vite.*\.config\.mts$/.test(path) || path.startsWith('tools/build/')) {
    text = text
      .replaceAll("name: 'kettu:", "name: 'yuyu:")
      .replaceAll("name: 'kettu-web-", "name: 'yuyu-web-")
      .replaceAll('kettu:ssh2-optional-native', 'yuyu:ssh2-optional-native')
      .replaceAll('__kettuRegThemeIcon', '__yuyuRegThemeIcon')
      .replaceAll('kettuRoot', 'yuyuRoot')
      .replaceAll('kettuDir', 'sandboxDir')
  }
  if (path.startsWith('native/dock-tile-plugin/')) return dockTile(path, text)
  if (path.startsWith('native/')) {
    return nativePackage(path, text).replaceAll(
      'github.com/kettuai/kettu/native/bridge',
      'github.com/yuyu-works/yuyu-code/native/bridge',
    )
  }
  if (path.startsWith('packages/plugin-api/')) {
    // The package is private. Its exported declarations and global are the plugin author API.
    return path.endsWith('/package.json')
      ? text
          .replace('kettu-plugin-api', 'yuyu-plugin-api')
          .replace('Kettu plugins', 'Yuyu Code plugins')
      : text
  }
  if (path === 'AGENTS.md') text = text.replaceAll('KettuApi', 'YuyuApi')
  if (path === 'src/agent-host/acp/kettu-calls.test.ts') {
    text = text.replaceAll('kettu-calls-test', 'yuyu-calls-test')
  }
  if (path === 'src/agent-host/sessions.test.ts')
    text = text.replaceAll('kettu-calls', 'yuyu-calls')
  if (path === 'src/shared/package.json') text = text.replace("What Kettu's", "What Yuyu Code's")
  if (path === 'src/main/sharing/index.ts') text = text.replaceAll("'./kettu'", "'./yuyu'")
  if (path === 'tools/daemon/package.mjs') text = text.replaceAll("'kettu.sh'", "'yuyu.sh'")
  if (path.startsWith('tools/harness-checks/')) {
    text = text
      .replaceAll('./kettu.mjs', './yuyu.mjs')
      .replaceAll('loadKettu', 'loadYuyu')
      .replaceAll('kettu.mts', 'yuyu.mts')
      .replaceAll("'kettu.ts'", "'yuyu.ts'")
      .replaceAll('as Kettu from', 'as Yuyu from')
      .replaceAll('Kettu.ClaudeSdk', 'Yuyu.ClaudeSdk')
  }
  // The search action named starKettu is a localization key, distinct from the function.
  if (
    path === 'src/renderer/src/stores/github-star.ts' ||
    path.startsWith('src/renderer/src/features/github-star/')
  )
    text = text.replaceAll('starKettu', 'starYuyu')
  if (path.startsWith('src/') && /\.[cm]?[jt]sx?$/.test(path)) text = symbols(text)
  // kettu-daemon-* names the daemon's packages, checksums, temporary folders and update units,
  // which are ours. The account service's OAuth client ID, a bare `kettu-daemon`, stays.
  return icons(path, sourcePath(text))
    .replaceAll("'./sharing/kettu'", "'./sharing/yuyu'")
    .replaceAll('@kettu/shared', '@yuyu/shared')
    .replace(/virtual:kettu-(page-runtime|sandbox-shim)\b/g, 'virtual:yuyu-$1')
    .replaceAll('kettu-daemon-', 'yuyu-daemon-')
}
