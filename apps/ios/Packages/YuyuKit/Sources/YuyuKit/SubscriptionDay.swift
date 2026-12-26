import Foundation

/// A host day is a Gregorian calendar label, never a timestamp at midnight in another zone.
public enum SubscriptionDay {
  public static func calendar(_ zone: TimeZone = .current) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar
  }

  public static func string(_ date: Date, zone: TimeZone = .current) -> String {
    let parts = calendar(zone).dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  public static func date(_ day: String, zone: TimeZone = .current) -> Date? {
    let parts = day.split(separator: "-").compactMap { Int($0) }
    guard day.utf8.count == 10, parts.count == 3, parts[0] >= 100,
      let result = calendar(zone).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)),
      string(result, zone: zone) == day
    else { return nil }
    return result
  }

  public static func days(from today: String, to day: String) -> Int? {
    guard let a = date(today, zone: .gmt), let b = date(day, zone: .gmt) else { return nil }
    return calendar(.gmt).dateComponents([.day], from: a, to: b).day
  }
}

extension AgentStatus {
  public var subscriptionLoginExpired: Bool {
    credentialExpired == true || (signIn == "required" && account?.kind == "account")
  }
}

extension AgentStatus.Subscription {
  public static func acrossComputers(_ known: [Self]) -> Self? {
    func rank(_ item: Self) -> Int {
      switch item.date?.source {
      case "exact": 0
      case "user": 1
      case "estimated": 2
      default: 3
      }
    }
    guard
      var best = known.min(by: { a, b in
        if rank(a) != rank(b) { return rank(a) < rank(b) }
        return (a.date?.checkedAt ?? 0) > (b.date?.checkedAt ?? 0)
      })
    else { return nil }
    if best.renewsSet != true, let chosen = known.first(where: { $0.renewsSet == true }) {
      best.renewsSet = true
      best.renews = chosen.renews
    }
    best.stopped = known.compactMap(\.stopped).min { $0.at < $1.at }
    func total(_ values: [Int?]) -> Int? {
      let reported = values.compactMap { $0 }
      return reported.isEmpty ? nil : reported.reduce(0, +)
    }
    best.routines = total(known.map(\.routines))
    best.bots = total(known.map(\.bots))
    return best
  }
}

public enum SubscriptionRisk: Int, Sendable, Hashable {
  case stopped, login, soon, other

  public init(_ plan: AgentStatus.Subscription?, expired: Bool, today: String) {
    if plan?.stopped != nil {
      self = .stopped
    } else if expired {
      self = .login
    } else if let plan, !plan.renews, let date = plan.date,
      let days = SubscriptionDay.days(from: today, to: date.day), (0...7).contains(days)
    {
      self = .soon
    } else {
      self = .other
    }
  }
}
