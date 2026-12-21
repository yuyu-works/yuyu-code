import YuyuKit
import SwiftUI

// The interface's strings and formats in the shown language. These stand in for Foundation's own
// of the same name across the app, which read the language the app started in.

extension String {
  nonisolated init(
    localized keyAndValue: String.LocalizationValue,
    table: String? = nil,
    comment: StaticString? = nil
  ) {
    self = ShownLanguage.localized(keyAndValue, table: table, bundle: .main, comment: comment)
  }

  nonisolated init(
    localized key: StaticString,
    defaultValue: String.LocalizationValue,
    table: String? = nil,
    comment: StaticString? = nil
  ) {
    self = ShownLanguage.localized(key, defaultValue: defaultValue, table: table, bundle: .main, comment: comment)
  }

  nonisolated init(
    localized keyAndValue: String.LocalizationValue,
    options: String.LocalizationOptions,
    table: String? = nil,
    comment: StaticString? = nil
  ) {
    self = ShownLanguage.localized(keyAndValue, options: options, table: table, bundle: .main, comment: comment)
  }

  nonisolated init(
    localized key: StaticString,
    defaultValue: String.LocalizationValue,
    options: String.LocalizationOptions,
    table: String? = nil,
    comment: StaticString? = nil
  ) {
    self = ShownLanguage.localized(
      key, defaultValue: defaultValue, options: options, table: table, bundle: .main, comment: comment)
  }

  /// Safety net for callers passing a `LocalizedStringResource` directly to `String(localized:)`.
  @_disfavoredOverload
  nonisolated init(localized resource: LocalizedStringResource) {
    self.init(localized: resource.shown, options: String.LocalizationOptions())
  }

  /// A resource made before the language changed, worded in the shown one.
  nonisolated init(shown resource: LocalizedStringResource) {
    self.init(localized: resource.shown, options: String.LocalizationOptions())
  }
}

extension AttributedString {
  nonisolated init(
    localized key: String.LocalizationValue,
    options: AttributedString.FormattingOptions = [],
    table: String? = nil,
    comment: StaticString? = nil
  ) {
    self.init(
      localized: key, options: options, table: table,
      bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale, comment: comment)
  }

  nonisolated init(
    localized key: StaticString,
    defaultValue: String.LocalizationValue,
    options: AttributedString.FormattingOptions = [],
    table: String? = nil,
    comment: StaticString? = nil
  ) {
    self.init(
      localized: key, defaultValue: defaultValue, options: options, table: table,
      bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale, comment: comment)
  }

  /// Safety net for callers passing a `LocalizedStringResource` directly to `AttributedString(localized:)`.
  @_disfavoredOverload
  nonisolated init(localized resource: LocalizedStringResource) {
    self.init(localized: resource.shown, options: AttributedString.LocalizationOptions())
  }
}

extension LocalizedStringResource {
  nonisolated var shown: LocalizedStringResource {
    ShownLanguage.shown(self)
  }
}

extension Date {
  nonisolated func formatted<Style: Foundation.FormatStyle>(_ style: Style) -> Style.FormatOutput
  where Style.FormatInput == Date {
    style.locale(ShownLanguage.locale).format(self)
  }

  nonisolated func formatted(date: Date.FormatStyle.DateStyle, time: Date.FormatStyle.TimeStyle) -> String {
    Date.FormatStyle(date: date, time: time, locale: ShownLanguage.locale).format(self)
  }
}

extension Duration {
  nonisolated func formatted<Style: FormatStyle>(_ style: Style) -> Style.FormatOutput
  where Style.FormatInput == Duration {
    style.locale(ShownLanguage.locale).format(self)
  }
}

extension Range where Bound == Date {
  nonisolated func formatted<Style: FormatStyle>(_ style: Style) -> Style.FormatOutput
  where Style.FormatInput == Range<Date> {
    style.locale(ShownLanguage.locale).format(self)
  }
}

extension Sequence {
  nonisolated func formatted<Style: FormatStyle>(_ style: Style) -> Style.FormatOutput where Style.FormatInput == Self {
    style.locale(ShownLanguage.locale).format(self)
  }
}

extension BinaryInteger {
  nonisolated func formatted<Style: FormatStyle>(_ style: Style) -> Style.FormatOutput where Style.FormatInput == Self {
    style.locale(ShownLanguage.locale).format(self)
  }
}

extension BinaryFloatingPoint {
  nonisolated func formatted<Style: FormatStyle>(_ style: Style) -> Style.FormatOutput where Style.FormatInput == Self {
    style.locale(ShownLanguage.locale).format(self)
  }
}
