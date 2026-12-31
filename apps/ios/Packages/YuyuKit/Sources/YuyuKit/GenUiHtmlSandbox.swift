import Foundation

/// Policy, document assembly, and native bridge gating for HTML GenUI cards.
public enum GenUiHtmlSandbox {
  public static let scheme = "kettu-genui"

  public static let strictCSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    + "img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"

  public static let responseHeaders: [String: String] = [
    "Content-Security-Policy": strictCSP,
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  ]

  public enum BridgeAction: String, Hashable, Sendable {
    case resize
    case setState
    case submit
    case dismiss
  }

  /// Encodes a `WKContentRuleList` blocking all requests except the card's own scheme and inline
  /// local URLs (`data:`, `blob:`, `about:`).
  public static func contentRuleListJSON() -> String {
    let allowed = ["^\(scheme):", "^data:", "^blob:", "^about:"]
    let rules: [[String: Any]] =
      [["trigger": ["url-filter": ".*"], "action": ["type": "block"]]]
      + allowed.map { ["trigger": ["url-filter": $0], "action": ["type": "ignore-previous-rules"]] }
    guard let data = try? JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys]),
      let json = String(data: data, encoding: .utf8)
    else { return "[]" }
    return json
  }

  /// Assembles an HTML card document so `headMarkup` always precedes document content:
  /// full documents insert right after any leading doctype via `Artifacts.withLeadingHeadStart`,
  /// while fragments wrap in a minimal document with `headMarkup` first in `<head>`.
  public static func assembleDocument(html: String, headMarkup: String, isDark: Bool) -> String {
    if html.range(of: "<html", options: .caseInsensitive) != nil {
      return Artifacts.withLeadingHeadStart(html, headMarkup)
    }
    return """
      <!doctype html>
      <html data-theme="\(isDark ? "dark" : "light")">
      <head>\(headMarkup)</head>
      <body>\(html)</body>
      </html>
      """
  }

  /// Whether a native bridge message should be handled for the card's current state.
  /// Only main-frame messages are accepted; `resize` remains allowed while read-only or settled,
  /// whereas `setState`, `submit`, and `dismiss` require an active writable card.
  public static func allowsBridgeMessage(
    type: String, readOnly: Bool, isSettled: Bool, isMainFrame: Bool
  ) -> Bool {
    guard isMainFrame, let action = BridgeAction(rawValue: type) else { return false }
    switch action {
    case .resize:
      return true
    case .setState, .submit, .dismiss:
      return !readOnly && !isSettled
    }
  }

  /// Maximum nesting depth permitted when sanitizing bridged script-message payloads.
  public static let maxBridgeNestingDepth = 32

  /// Maximum absolute Unix timestamp representable by JavaScript `Date` (+/-8.64e12 seconds).
  private static let maxValidDateEpochSeconds: TimeInterval = 8_640_000_000_000

  /// Recursively sanitizes an untrusted Foundation bridge payload (from `WKScriptMessage.body`)
  /// into a JSON-safe `[String: Any]` dictionary before `JSONSerialization`:
  /// - Filters non-finite numbers (`NaN`, `+/-Infinity`, `NSDecimalNumber.notANumber`) from objects
  ///   and replaces them with `NSNull` inside arrays (matching `JSON.stringify` semantics).
  /// - Converts finite `Date` values to ISO-8601 strings (matching JS `Date.prototype.toJSON()`).
  /// - Drops non-`String` dictionary keys and unsupported Foundation objects (`URL`, `Data`, etc.).
  /// - Bounds nesting depth and verifies `JSONSerialization.isValidJSONObject` before returning.
  public static func sanitizeBridgeJSONObject(
    _ raw: Any?, maxDepth: Int = maxBridgeNestingDepth
  ) -> [String: Any]? {
    guard let dict = raw as? [AnyHashable: Any] else { return nil }
    let limit = Swift.max(0, maxDepth)
    guard let sanitized = sanitizeDictionary(dict, depth: 0, maxDepth: limit),
      JSONSerialization.isValidJSONObject(sanitized)
    else { return nil }
    return sanitized
  }

  /// Safely decodes a `WKScriptMessage` state or payload dictionary into `GenUiState`, ensuring
  /// `JSONSerialization.data(withJSONObject:)` can never throw an uncaught Objective-C
  /// `NSInvalidArgumentException`.
  public static func decodeBridgeState(_ raw: Any?) -> GenUiState? {
    guard let sanitized = sanitizeBridgeJSONObject(raw),
      JSONSerialization.isValidJSONObject(sanitized),
      let data = try? JSONSerialization.data(withJSONObject: sanitized),
      let parsed = try? JSONValue(parsing: data),
      case .object(let obj) = parsed
    else { return nil }
    return GenUiState(genUiJSONObject: obj)
  }

  /// Extracts a strictly positive finite number (rejecting booleans and non-finite values) from
  /// an untrusted bridge field such as `resize.height`.
  public static func positiveFiniteNumber(_ raw: Any?) -> Double? {
    guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
      return nil
    }
    let value = number.doubleValue
    return value.isFinite && value > 0 ? value : nil
  }

  private static func sanitizeDictionary(
    _ dict: [AnyHashable: Any], depth: Int, maxDepth: Int
  ) -> [String: Any]? {
    guard depth <= maxDepth else { return nil }
    var out: [String: Any] = [:]
    out.reserveCapacity(dict.count)
    for (rawKey, rawValue) in dict {
      guard let key = rawKey as? String else { continue }
      if let clean = sanitizeValue(rawValue, depth: depth + 1, maxDepth: maxDepth) {
        out[key] = clean
      }
    }
    return out
  }

  private static func sanitizeValue(_ raw: Any, depth: Int, maxDepth: Int) -> Any? {
    if raw is NSNull {
      return NSNull()
    }
    if let string = raw as? String {
      return string
    }
    if let number = raw as? NSNumber {
      if CFGetTypeID(number) == CFBooleanGetTypeID() {
        return number
      }
      let value = number.doubleValue
      guard value.isFinite else { return nil }
      if number is NSDecimalNumber {
        return NSNumber(value: value)
      }
      return number
    }
    if let decimal = raw as? Decimal {
      let value = NSDecimalNumber(decimal: decimal).doubleValue
      guard value.isFinite else { return nil }
      return NSNumber(value: value)
    }
    if let date = raw as? Date {
      let epoch = date.timeIntervalSince1970
      guard epoch.isFinite, abs(epoch) <= maxValidDateEpochSeconds else { return nil }
      return Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(date)
    }
    if let array = raw as? [Any] {
      guard depth <= maxDepth else { return nil }
      var out: [Any] = []
      out.reserveCapacity(array.count)
      for element in array {
        out.append(sanitizeValue(element, depth: depth + 1, maxDepth: maxDepth) ?? NSNull())
      }
      return out
    }
    if let dict = raw as? [AnyHashable: Any] {
      return sanitizeDictionary(dict, depth: depth, maxDepth: maxDepth)
    }
    return nil
  }
}
