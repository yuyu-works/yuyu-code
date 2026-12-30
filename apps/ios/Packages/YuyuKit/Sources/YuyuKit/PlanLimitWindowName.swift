import Foundation

extension PlanLimit {
  /// Localized window name for the windows this app knows, falling back to duration-based names
  /// for windows whose id carries a length (such as `24_hour`, `3_hour`, `30_minute`, `3_day`,
  /// `daily`, `1_day`, or `<provider>:24_hour`), else the vendor's own label.
  public var localizedWindowName: String {
    switch window {
    case "five_hour": ty("5 hours")
    case "seven_day": ty("Weekly")
    case "seven_day_opus": ty("Weekly · Opus")
    case "seven_day_sonnet": ty("Weekly · Sonnet")
    case "monthly": ty("Monthly")
    case "annual": ty("Annual")
    default:
      if let scope, let length {
        if length == 5 * 3_600_000 {
          ty("5-hour · \(scope)")
        } else if length == 7 * 86_400_000 {
          ty("Weekly · \(scope)")
        } else if let base = localizedLengthBaseName {
          "\(base) · \(scope)"
        } else {
          ty("Weekly · \(scope)")
        }
      } else {
        localizedLengthWindowName ?? label
      }
    }
  }

  /// Localized title on an account's page and the model scope it counts, if any.
  public var localizedTitle: (name: String, model: String?) {
    switch window {
    case "five_hour": (ty("5-hour"), nil)
    case "seven_day": (ty("7-day"), nil)
    case "monthly": (ty("Monthly"), nil)
    case "annual": (ty("Annual"), nil)
    default:
      if let scope {
        if length == 5 * 3_600_000 {
          (ty("5-hour"), scope)
        } else if length == 7 * 86_400_000 {
          (ty("7-day"), scope)
        } else {
          (localizedLengthBaseName ?? label.components(separatedBy: " · ").first ?? label, scope)
        }
      } else {
        (localizedLengthWindowName ?? label, nil)
      }
    }
  }

  /// Localized duration-based name for this window, preserving any provider prefix or model scope,
  /// or nil when the window id carries no recognized length.
  public var localizedLengthWindowName: String? {
    Self.localizedLengthWindowName(window: window, label: label)
  }

  /// Localized duration-based base name without any provider prefix or model scope, or nil when unrecognized.
  public var localizedLengthBaseName: String? {
    Self.localizedLengthBaseName(window: window, label: label)
  }

  /// Resolves a localized duration-based window name from `window` and `label`.
  /// Preserves model scope (`<window> · <Scope>`) and provider prefix (`<Provider> · <window>`).
  public static func localizedLengthWindowName(window: String, label: String) -> String? {
    guard let base = localizedLengthBaseName(window: window, label: label) else { return nil }
    let probe = PlanLimit(
      window: window, label: label, usedPercent: nil, resetsAt: nil, state: .ok, observedAt: 0)
    let scoped = probe.scope.map { "\(base) · \($0)" } ?? base
    if window.contains(":"), let split = label.range(of: " · ") {
      return String(label[..<split.upperBound]) + scoped
    }
    return scoped
  }

  /// Resolves a localized duration-based base name (without provider prefix or model scope) from
  /// `window` and `label`, matching desktop `planWindow` naming (`24-hour` / `24 小时`, `Daily` / `每日`, etc.).
  public static func localizedLengthBaseName(window: String, label: String) -> String? {
    let id = window.firstIndex(of: ":").map { String(window[window.index(after: $0)...]) } ?? window
    let lengthId: String =
      if id.hasPrefix("five_hour_") {
        "five_hour"
      } else if id.hasPrefix("seven_day_") {
        "seven_day"
      } else if let ending = id.firstMatch(
        of: #/_(five_hour|seven_day|monthly|annual|daily|\d+_(?:minute|hour|day))$/#)
      {
        String(ending.1)
      } else {
        id
      }
    if let named = localizedLengthName(for: lengthId) {
      return named
    }
    let probe = PlanLimit(
      window: window, label: label, usedPercent: nil, resetsAt: nil, state: .ok, observedAt: 0)
    guard let ms = probe.length, ms >= 60_000 else { return nil }
    return localizedLengthName(forMilliseconds: ms)
  }

  private static func localizedLengthName(for id: String) -> String? {
    switch id {
    case "daily", "1_day": return ty("Daily")
    case "five_hour", "rolling": return ty("5-hour")
    case "seven_day", "weekly": return ty("Weekly")
    case "monthly": return ty("Monthly")
    case "annual": return ty("Annual")
    default: break
    }
    if let match = id.wholeMatch(of: #/^(\d+)_(minute|hour|day)$/#),
      let count = Int(match.1), count > 0
    {
      let digits = String(count)
      switch String(match.2) {
      case "minute": return ty("\(digits)-minute")
      case "hour": return ty("\(digits)-hour")
      case "day": return ty("\(digits)-day")
      default: return nil
      }
    }
    return nil
  }

  private static func localizedLengthName(forMilliseconds ms: Double) -> String? {
    let minutes = Int((ms / 60_000).rounded())
    guard minutes > 0 else { return nil }
    if minutes % 1440 == 0 {
      let days = minutes / 1440
      return days == 1 ? ty("Daily") : ty("\(String(days))-day")
    }
    if minutes % 60 == 0 {
      return ty("\(String(minutes / 60))-hour")
    }
    return ty("\(String(minutes))-minute")
  }
}
