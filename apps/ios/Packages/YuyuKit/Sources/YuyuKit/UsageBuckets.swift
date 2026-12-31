import Foundation

extension TokenParts {
  /// Output and reasoning tokens cannot be cache hits. An empty input has no rate.
  public var inputCacheShare: Double? {
    let denominator = Double(input) + Double(cacheRead) + Double(cacheWrite)
    return denominator > 0 ? Double(cacheRead) / denominator : nil
  }
}

/// Keep raw currency splits for the cards and all agents for the legend, even when
/// the plot is focused on a single agent. Fold before taking any ratio.
public struct UsageBucket: Sendable, Hashable {
  public var from: Double
  public var to: Double
  public var parts = TokenParts()
  public var agents: [String: TokenParts] = [:]
  public var legend: [String: TokenParts] = [:]

  public static func collect(_ bars: [TrendBar], selected: [DayTotal], wide: [DayTotal]) -> [UsageBucket] {
    var result = bars.map { UsageBucket(from: $0.from, to: $0.to) }
    func fold(_ days: [DayTotal], all: Bool) {
      var index = 0
      for day in days {
        while index < bars.count && bars[index].to <= day.day { index += 1 }
        guard index < bars.count else { break }
        guard day.day >= bars[index].from else { continue }
        if !all { result[index].parts.add(day.parts) }
        for (key, value) in day.agentParts {
          if all {
            result[index].legend[key, default: TokenParts()].add(value)
          } else {
            result[index].agents[key, default: TokenParts()].add(value)
          }
        }
      }
    }
    fold(selected, all: false)
    fold(wide, all: true)
    return result
  }
}
