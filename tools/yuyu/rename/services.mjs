export function renamePath(path) {
  return path.replace('services/relay/cmd/kettu-relay/', 'services/relay/cmd/yuyu-relay/')
}

export function renameText(path, text) {
  if (path.startsWith('apps/browser-extension/')) {
    // Keep Native Messaging and popup actions, storage keys, and injected window properties.
    return text
      .replaceAll('@kettu/browser-extension', '@yuyu/browser-extension')
      .replaceAll('kettuGroupByWindow', 'yuyuGroupByWindow')
      .replaceAll('ensureKettuTabGroup', 'ensureYuyuTabGroup')
      .replaceAll('isTabInKettuGroup', 'isTabInYuyuGroup')
      .replaceAll('openKettu', 'openYuyu')
      .replaceAll('kettuGroupLabel', 'yuyuGroupLabel')
      .replaceAll('kettu-dot', 'yuyu-dot')
      .replaceAll('kettu-nudge', 'yuyu-nudge')
      .replaceAll('Kettu desktop not running', 'Yuyu Code desktop not running')
      .replaceAll('Kettu Chrome/Edge', 'Yuyu Code Chrome/Edge')
      .replaceAll('Native Kettu 3x3', 'Native Yuyu Code 3x3')
  }
  if (path.endsWith('.go') || path.endsWith('/go.mod')) {
    text = text
      .replace(
        /^(module |[ \t]*(?:import[ \t]+)?")github\.com\/KettuAI\/relay(?=\/|$|")/gm,
        '$1github.com/yuyu-works/yuyu-code/services/relay',
      )
      .replaceAll(
        '// Command kettu-relay is a Kettu relay for your own server: Kettu computers',
        '// Command yuyu-relay is a Yuyu Code relay for your own server: Yuyu Code computers',
      )
      .replaceAll('Package config reads kettu-relay', 'Package config reads yuyu-relay')
      .replaceAll('`kettu-relay web update`', '`yuyu-relay web update`')
  }
  return text
    .replaceAll('cmd/kettu-relay', 'cmd/yuyu-relay')
    .replaceAll('assets/kettu-icon.svg', 'assets/yuyu-icon.svg')
}
