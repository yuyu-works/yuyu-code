// The app target is YuyuCode. Its extensions, SwiftPM products and types use the shorter prefix.
function projectNames(text) {
  return text
    .replace(/(AppIconPreview-|Origami)Kettu/g, '$1Yuyu')
    .replace(/\bKettu\b/g, 'YuyuCode')
    .replaceAll('KettuApp', 'YuyuCodeApp')
    .replaceAll('Kettu', 'Yuyu')
}

function assetFiles(text) {
  return text.replaceAll('kettu-fox.png', 'yuyu-fish.png').replaceAll('kettu-icon@', 'yuyu-icon@')
}

export function renamePath(path) {
  return assetFiles(projectNames(path))
}

// Leave localization keys, launch arguments, Codable properties (kettu, kettuEvent, etc.),
// relay labels, keychain services and installed widget kinds alone. In particular, the nested
// Codable types named Kettu can change names without changing the keys their parents encode.
function swift(text) {
  return text
    .replaceAll('KettuApp', 'YuyuCodeApp')
    .replace(/\bKettu(?=Kit|Highlight|Terminal|P2P|Widgets|Share|Notifications)/g, 'Yuyu')
    .replace(/\bKettuAccount\b/g, 'YuyuAccount')
    .replace(
      /\bKettu(?=BuiltInMcpRow|ButtonStyle|Command|DividerRow|EventLine|PluginPage|PublisherMark|Role)/g,
      'Yuyu',
    )
    .replace(
      /\bKettu(?=CachedThemesState|ColorMode|ParsedThemeManifest|Resolved|Theme|ValidatedThemePackage)/g,
      'Yuyu',
    )
    .replace(
      /\bKettu(?=KeyboardShortcutsModifier|NotificationSoundScenario|ProtectedSurface|ToolbarSpacer|VerticalBarEdgeObserver)/g,
      'Yuyu',
    )
    .replace(
      /(BuiltInto|From|Installed|Open)Kettu(?=EntrySection|Event|Plugin|FromSnippetIntent)/g,
      '$1Yuyu',
    )
    .replace(/(struct |var kettu: |SharingStatus\.|decode\()Kettu\b/g, '$1Yuyu')
    .replace(
      /\bkettu(?=Glass|Icon|KeyboardShortcuts|NavigationTitle|ProtectedSurface|SharedBackgroundHidden|Sheet|_reportFirstResponder)/g,
      'yuyu',
    )
    .replace(
      /\bkettu(?=AnchoredBottomBar|OnVerticalBarEdgeChange|SafeAreaBar|ScrollEdge|TabBarMinimizeOnScrollDown|VerticalBarDisabled)/g,
      'yuyu',
    )
    .replace(/(appIconPreview|[Oo]rigami)Kettu/g, '$1Yuyu')
    .replaceAll('"Kettu/Resources/', '"YuyuCode/Resources/')
    .replaceAll('"Kettu/ThemesCache"', '"YuyuCode/ThemesCache"')
    .replace(/(subsystem[: =]+|label: )"sh\.kettu\.ios/g, '$1"com.anzhiyu.yuyucode.ios')
}

export function renameText(path, text) {
  if (path.endsWith('.swift')) {
    const result = swift(text)
    return path.endsWith('/AppIconView.swift') ? result.replace(/\bkettu\b/g, 'yuyu') : result
  }
  if (path.endsWith('/Contents.json')) return assetFiles(text)
  if (/\.(pbxproj|xcscheme)$/.test(path)) return projectNames(text)
  if (/^apps\/ios\/(tools|docs|\.github\/workflows)\//.test(path)) {
    return text
      .replace(
        /\bKettu(?=Kit|Highlight|Terminal|P2P|Widgets|Share|Notifications|ButtonStyle)/g,
        'Yuyu',
      )
      .replace(/\bKettu(?=\.(?:xcodeproj|app|xcarchive)|\/[A-Z]| YuyuWidgets)/g, 'YuyuCode')
      .replaceAll('-scheme Kettu ', '-scheme YuyuCode ')
      .replaceAll('`Kettu`', '`YuyuCode`')
  }
  return text
}
