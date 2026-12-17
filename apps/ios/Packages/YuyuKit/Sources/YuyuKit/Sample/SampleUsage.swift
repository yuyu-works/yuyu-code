import Foundation

/// One example computer's usage, made from the hour alone, so every range a page asks for adds up
/// the same.
struct SampleUsage: Sendable {
  /// Each agent's part of an hour.
  let shares: [String: Double]
  /// The computer's part of the hours, which add up across the example's computers.
  let scale: Double
  let projects: [(path: String, share: Double)]

  private static let weights: [Double] = [
    13, 7, 3, 0, 0, 0, 0, 12, 31, 68, 92, 80, 46, 58, 74, 83, 71, 53, 30, 21, 28, 36, 27, 19,
  ]
  private static let models: [String: [(String, Double)]] = [
    "claude-code": [("Opus 5.5", 0.78), ("Sonnet 5.5", 0.17), ("Haiku 5.5", 0.05)],
    "codex": [("GPT-5.5", 0.92), ("GPT-5.5 mini", 0.08)],
  ]
  private static let hour = 3_600_000.0

  /// All agents' tokens in the hour starting at `start`.
  private func tokens(_ start: Double, now: Double) -> Double {
    guard start <= now else { return 0 }
    let calendar = Calendar.current
    let date = Date(timeIntervalSince1970: start / 1000)
    let today = calendar.startOfDay(for: Date(timeIntervalSince1970: now / 1000))
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: today).day ?? 0
    let seed = Self.noise(days)
    // The last 12 days all have usage, then about three days in four, for as long as a year.
    guard days < 12 || (days < 365 && seed > 0.24) else { return 0 }
    let weekend = [1, 7].contains(calendar.component(.weekday, from: date))
    let size = (weekend ? 0.9e6 : 2.4e6) * (0.4 + seed * 1.6) * (days < 60 ? 1.3 : 0.8)
    return size * Self.weights[calendar.component(.hour, from: date)] / 1000 * scale
  }

  private static func noise(_ n: Int) -> Double {
    var x = UInt64(truncatingIfNeeded: n &* 2_654_435_761 &+ 97)
    x ^= x >> 13
    x = x &* 0x5bd1_e995
    x ^= x >> 15
    return Double(x % 10_000) / 10_000
  }

  private static func parts(_ tokens: Double) -> TokenParts {
    var parts = TokenParts()
    parts.cacheRead = Int(tokens * 0.80)
    parts.cacheWrite = Int(tokens * 0.09)
    parts.input = Int(tokens * 0.04)
    parts.output = Int(tokens * 0.06)
    parts.reasoning = Int(tokens * 0.01)
    parts.requests = Int((tokens / 3270).rounded())
    parts.turns = Int((tokens / 21_000).rounded())
    parts.cost = tokens * 0.62 / 1e6
    return parts
  }

  func summary(_ params: JSONValue, now: Double) throws -> JSONValue {
    let starts = (params["dayStarts"].flatMap { try? $0.decode(as: [Double].self) }) ?? []
    var days: [DayUsage] = []
    for index in 0..<max(0, starts.count - 1) {
      let span = sum(starts[index], starts[index + 1], now: now)
      guard span > 0 else { continue }
      for (agent, share) in shares {
        days.append(DayUsage(day: index, agentId: agent, parts: Self.parts(span * share)))
      }
    }
    var clock: [HourUsage] = []
    if let from = params["clock"]?["from"]?.numberValue, let to = params["clock"]?["to"]?.numberValue {
      var byHour = [Double](repeating: 0, count: 24)
      for at in stride(from: from, to: to, by: Self.hour) {
        byHour[Calendar.current.component(.hour, from: Date(timeIntervalSince1970: at / 1000))] += tokens(at, now: now)
      }
      for (hour, value) in byHour.enumerated() where value > 0 {
        for (agent, share) in shares {
          clock.append(HourUsage(hour: hour, agentId: agent, parts: Self.parts(value * share)))
        }
      }
    }
    let total = sum(params["from"]?.numberValue ?? 0, params["to"]?.numberValue ?? 0, now: now)
    let models = shares.flatMap { agent, share in
      (Self.models[agent] ?? []).map {
        ModelUsage(agentId: agent, model: $0.0, parts: Self.parts(total * share * $0.1))
      }
    }
    let projects = shares.flatMap { agent, share in
      self.projects.map {
        ProjectUsage(agentId: agent, project: $0.path, scratch: false, parts: Self.parts(total * share * $0.share))
      }
    }
    return try JSONValue(
      encoding: UsageSummary(
        days: days, clock: clock, models: total > 0 ? models : [], projects: total > 0 ? projects : [],
        sources: shares.mapValues { _ in UsageSource.log }, first: now - 364 * 24 * Self.hour,
        agents: shares.keys.sorted(), pricesAsOf: "2026-11-01"))
  }

  func total(_ params: JSONValue, now: Double) throws -> JSONValue {
    let span = sum(params["from"]?.numberValue ?? 0, params["to"]?.numberValue ?? 0, now: now)
    let parts = Self.parts(span)
    return try JSONValue(
      encoding: UsageTotal(
        total: parts.total, byAgent: shares.mapValues { Self.parts(span * $0).total }, requests: parts.requests,
        turns: parts.turns, cost: parts.cost, unpricedTokens: 0, cacheSaved: 0))
  }

  func status(now: Double) throws -> JSONValue {
    try JSONValue(
      encoding: UsageStatus(
        fromComputer: true, scanning: nil, recordSince: nil,
        logs: shares.keys.sorted().map {
          UsageLogStatus(
            agentId: $0, locations: [], found: true, rows: 4_200, first: now - 364 * 24 * Self.hour, last: now,
            syncedAt: now - 2 * 60_000, error: nil)
        }, unavailable: false))
  }

  /// All agents' tokens over [from, to), hour by hour; nothing is older than a year.
  private func sum(_ from: Double, _ to: Double, now: Double) -> Double {
    let year = (now - 366 * 24 * Self.hour) / Self.hour
    let first = max(from, year.rounded(.down) * Self.hour)
    return stride(from: first, to: min(to, now), by: Self.hour).reduce(0) { $0 + tokens($1, now: now) }
  }
}
