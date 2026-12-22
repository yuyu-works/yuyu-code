import Foundation

/// Text from the package's string catalog.
func t(_ key: String.LocalizationValue) -> String {
  String(localized: key, bundle: ShownLanguage.resources(of: .module), locale: ShownLanguage.locale)
}

/// Text from the package's own `Yuyu` string catalog (never overwritten on upstream sync).
func ty(_ key: String.LocalizationValue) -> String {
  String(localized: key, table: "Yuyu", bundle: ShownLanguage.resources(of: .module), locale: ShownLanguage.locale)
}
