// Paths are relative to the monorepo, including for a standalone HarmonyOS upstream.
function paths(text) {
  return text
    .replaceAll('kettu_kit', 'yuyu_kit')
    .replaceAll('KettuControls.ets', 'YuyuControls.ets')
    .replaceAll('KettuIcon.ets', 'YuyuIcon.ets')
    .replaceAll('KettuIconData.ets', 'YuyuIconData.ets')
}

export function renamePath(path) {
  return paths(path)
}

export function renameText(path, text) {
  if (path.endsWith('/.gitignore')) return paths(text)
  if (
    !/\.(?:ets|ts|mjs|js|json|json5|md|ya?ml)$/.test(path) ||
    path.includes('/src/test/vectors/') ||
    path.includes('/rawfile/render/')
  ) {
    return text
  }

  // Omit localized comments when restoring tables, keeping both languages of product copy.
  if (path.endsWith('Strings.ets'))
    text = text.replace(
      /^[ \t]*(?:\/\/[^\n]*\p{Script=Han}[^\n]*|\/\*\* [^*\n]*\p{Script=Han}[^*\n]*\*\/)\n/gmu,
      '',
    )
  return paths(text)
    .replaceAll('sh/kettu/android/', 'com/anzhiyu/yuyucode/android/')
    .replaceAll('@kettu/kit', '@yuyu/kit')
    .replaceAll('sh.kettu.harmonyos', 'com.anzhiyu.yuyucode.harmonyos')
    .replaceAll('KETTU_ICON_PATHS', 'YUYU_ICON_PATHS')
    .replaceAll('KETTU_READING_FONT_KEY', 'YUYU_READING_FONT_KEY')
    .replaceAll('KETTU_WEBSITE_URL', 'YUYU_WEBSITE_URL')
    .replaceAll('KETTU_DOCS_URL', 'YUYU_DOCS_URL')
    .replaceAll('KETTU_PRIVACY_URL', 'YUYU_PRIVACY_URL')
    .replaceAll('KETTU_GITHUB_URL', 'YUYU_GITHUB_URL')
    .replaceAll('KETTU_GITHUB_ISSUES_URL', 'YUYU_GITHUB_ISSUES_URL')
    .replaceAll('KETTU_GITHUB_RELEASES_URL', 'YUYU_GITHUB_RELEASES_URL')
    .replace(
      /\bKettu(?=IconData|IconKey|Icons|Icon|Controls|ButtonStyle|Button|Segmented|Card|Type|TextStyle|Strings|DividerRow|EventLine|ThemeDefinition|ToolSpec|DeepLink|Account|Notifs|Security|Update|Kit)/g,
      'Yuyu',
    )
    .replace(/\b(From|Installed)Kettu(?=Event|Plugin)/g, '$1Yuyu')
}
