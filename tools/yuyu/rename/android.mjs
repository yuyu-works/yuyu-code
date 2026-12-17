// Paths are relative to the monorepo, including for a standalone Android upstream.
function paths(text) {
  return text
    .replaceAll('kettu-kit', 'yuyu-kit')
    .replaceAll('sh/kettu/', 'com/anzhiyu/yuyucode/')
    .replace(/(app_icon_preview(?:_origami)?|ic_launcher_origami)_kettu\b/g, '$1_yuyu')
}

export function renamePath(path) {
  return paths(path).replaceAll('Kettu', 'Yuyu')
}

// Only AppRoute uses the default polymorphic discriminator. Keep saved navigation
// stacks readable after process death. Protocol unions have custom serializers.
function pinRouteNames(text) {
  if (text.includes('private const val LEGACY_ROUTE_PREFIX')) return text
  return text
    .replace(
      'import kotlinx.serialization.Serializable',
      'import kotlinx.serialization.SerialName\nimport kotlinx.serialization.Serializable',
    )
    .replace(
      /^(?:\/\*\* .*? \*\/\n)?(?:\/\/ .*\n)?@Serializable\nsealed interface AppRoute \{/m,
      'private const val LEGACY_ROUTE_PREFIX = "sh.kettu.android.app.AppRoute."\n\n$&',
    )
    .replace(
      /^ {4}@Serializable data (class|object) (\w+)/gm,
      '    @SerialName(LEGACY_ROUTE_PREFIX + "$2")\n    @Serializable data $1 $2',
    )
}

export function renameText(path, text) {
  if (
    !/\.(?:kt|kts|java|mjs|sh|xml|pro|conf|yml|md)$/.test(path) &&
    !path.includes('/baselineProfiles/')
  ) {
    return text
  }

  if (path.endsWith('/AppRoutes.kt')) text = pinRouteNames(text)
  if (path.endsWith('/app/build.gradle.kts')) {
    text = text.replace(
      /\/\/ Yuyu Code's own, so it installs beside Kettu,.*\n *\/\/ the namespace and the packages stay upstream's\./,
      '// Keep the application id in sync with YuyuBrand.APPLICATION_ID.',
    )
  }
  if (path.endsWith('/YuyuBrand.kt')) {
    text = text.replace(" The package names stay upstream's; only the application id changes.", '')
  }
  if (path.endsWith('/KettuBench.kt')) {
    text = text.replace(/; its classes keep upstream's package, `sh\.kettu\.android`/, '')
  }

  return (
    paths(text)
      // Do not rewrite plugin ids, persisted aliases or explicit serial descriptors.
      .replace(
        /\bsh\.kettu\.(android|kit|demo)\b(?!\.master_key\.|\.app\.AppRoute\.|\.model\.(?:Lenient)?ProjectIcon")/g,
        'com.anzhiyu.yuyucode.$1',
      )
      .replaceAll('sh.kettu.**', 'com.anzhiyu.yuyucode.**')
      .replaceAll('$kettu_kit', '$yuyu_kit')
      .replace(/\bget(Light|Local|Dark)?Kettu(?=[A-Z])/g, 'get$1Yuyu')
      .replaceAll('rootProject.name = "Kettu"', 'rootProject.name = "YuyuCode"')
      .replaceAll('Kettu/Resources/', 'YuyuCode/Resources/')
      .replace(/Kettu\.(apk|aab)\b/g, 'YuyuCode.$1')
      .replaceAll('Theme.Kettu', 'Theme.Yuyu')
      .replaceAll('kettu_bg_app', 'yuyu_bg_app')
      .replaceAll('share_to_kettu', 'share_to_yuyu')
      .replaceAll('mergedWithKettu', 'mergedWithFileCommands')
      // Preserve bridge names, protocol fields (usesKettuRelay etc.), translation
      // keys, URLs, attribution, signing aliases and command/intent strings.
      .replace(
        /(?<![a-z])Kettu(?!AI\b|GenUiBridge\b|RuntimeBridge\b|RenderHost\b|ThemeTokenValue")(?=[A-Z])/g,
        'Yuyu',
      )
      .replace(
        /\b(Dark|Light|Local|Market|Installed|From|Open|BuiltInto|BuiltIn|Origami)Kettu/g,
        '$1Yuyu',
      )
      .replace(
        /\b(remember|resolve|handle|is|with|refresh|needs)Kettu(?=Haptics|HazeState|Link|DeepLink|Uri|Metrics|Commands|Update)/g,
        '$1Yuyu',
      )
      .replace(
        /\bkettu(?=Glass|Haptics|HazeSource|MaterialTypography|PressScale|Raised|Shadow|StepSliderThumb|TabletKeyboardShortcuts)/g,
        'yuyu',
      )
      .replace(
        /\b(Summary|SkillSource|PluginSource|UsageSource|CommandSource)\.Kettu\b/g,
        '$1.Yuyu',
      )
      .replace(/\b(data class |data object |is |val kettu: | = )Kettu(?=\(|,| :| ->| =)/g, '$1Yuyu')
      .replace(/^( +)Kettu -> "kettu"/gm, '$1Yuyu -> "kettu"')
  )
}
