import Foundation
import YuyuKit

/// Shared per-host daily Bot spend cache and poller: one watcher per Bot across all open views
/// (such as iPad sidebar + detail), per-Bot observation via `ObservedByKey` so polling never
/// re-evaluates `BotAboutView.body`, and automatic day-rollover clearing at local midnight.
@MainActor
final class BotSpendStore {
  private weak var host: HostModel?
  private var registry = BotSpendRegistry()
  private var tasks: [String: Task<Void, Never>] = [:]
  private let observed = ObservedByKey<String, StampedBotSpend>()

  init(host: HostModel) {
    self.host = host
  }

  /// Current spend for `botId` on today's local calendar day, observed on its own key.
  /// Checking `dayStart` here ensures yesterday's spend never flashes even on the first frame
  /// after returning from overnight background before the watcher task resumes.
  func displayedSpend(for botId: String, now: Date = .now) -> BotSpend? {
    guard let host, host.supportsBotWorkSpend, !host.wasRemoved else { return nil }
    guard let entry = observed[botId] else { return nil }
    return entry.dayStart == BotSpendTracker.dayStart(for: now) ? entry.spend : nil
  }

  /// Registers an active foreground viewer for `botId` until the calling task is cancelled.
  func watch(botId: String) async {
    let token = UUID()
    let todayStart = BotSpendTracker.dayStart(for: .now)
    if registry.expireIfDayChanged(botId: botId, todayStart: todayStart) {
      observed[botId] = nil
    }
    let becameActive = registry.addViewer(token, botId: botId)
    if becameActive || tasks[botId] == nil {
      startLoop(for: botId)
    }
    defer {
      if registry.removeViewer(token, botId: botId) {
        tasks[botId]?.cancel()
        tasks[botId] = nil
        registry.cancelInFlight(botId: botId)
      }
    }
    while !Task.isCancelled {
      do {
        try await Task.sleep(for: .seconds(3600))
      } catch {
        break
      }
    }
  }

  /// Explicit pull-to-refresh read for `botId`.
  func refreshNow(botId: String) async {
    let todayStart = BotSpendTracker.dayStart(for: .now)
    if registry.expireIfDayChanged(botId: botId, todayStart: todayStart) {
      observed[botId] = nil
    }
    await readOnce(botId: botId, force: true)
  }

  /// Handles significant system time or timezone changes while a Bot page is visible.
  func significantTimeChanged(botId: String) {
    let now = Date.now
    let range = BotSpend.todayRange(now: now.timeIntervalSince1970 * 1000)
    let cleared = registry.expireIfDayChanged(botId: botId, todayStart: range.from)
    if cleared {
      observed[botId] = nil
    }
    guard let host,
      registry.hasViewers(for: botId),
      host.supportsBotWorkSpend,
      !host.wasRemoved,
      !registry.isInFlight(botId: botId)
    else { return }
    let target = BotSpendTracker.Target(
      hostId: host.id, botId: botId, generation: host.welcomeGeneration)
    if cleared || registry.nextSleepDelay(for: target, now: now, todayRange: range) <= 0 {
      startLoop(for: botId)
    }
  }

  /// Called on connect, disconnect, feature updates, or quiet resume with a new welcome generation.
  func connectionChanged() {
    let todayStart = BotSpendTracker.dayStart(for: .now)
    guard let host, host.supportsBotWorkSpend, !host.wasRemoved else {
      clearDisplayed()
      stopLoops()
      return
    }
    for botId in registry.expireAllIfDayChanged(todayStart: todayStart) {
      observed[botId] = nil
    }
    for botId in registry.watchedBotIds {
      tasks[botId]?.cancel()
      tasks[botId] = nil
      registry.cancelInFlight(botId: botId)
      startLoop(for: botId)
    }
  }

  /// Stops all active watchers and clears cached values when the host stops.
  func stopAll() {
    stopLoops()
    clearDisplayed()
  }

  private func stopLoops() {
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
  }

  private func clearDisplayed() {
    for botId in registry.clearAll() {
      observed[botId] = nil
    }
  }

  private func startLoop(for botId: String) {
    tasks[botId]?.cancel()
    tasks[botId] = Task { [weak self] in
      await self?.runLoop(for: botId)
    }
  }

  private enum LoopAction {
    case stop
    case readNow
    case sleep(TimeInterval)
  }

  private struct PendingRead {
    let client: HostClient
    let features: Set<String>
    let range: DayRange
    let target: BotSpendTracker.Target
  }

  /// Computes the next loop action synchronously so no strong `HostModel` reference is ever held
  /// across `Task.sleep` or `botSpend` suspension points.
  private func nextLoopAction(for botId: String) -> LoopAction {
    let now = Date.now
    let range = BotSpend.todayRange(now: now.timeIntervalSince1970 * 1000)
    if registry.expireIfDayChanged(botId: botId, todayStart: range.from) {
      observed[botId] = nil
    }

    guard let host, host.supportsBotWorkSpend, !host.wasRemoved else {
      clearDisplayed()
      return .stop
    }

    if host.state.isConnected, host.bot(botId) != nil {
      let target = BotSpendTracker.Target(
        hostId: host.id, botId: botId, generation: host.welcomeGeneration)
      let delay = registry.nextSleepDelay(for: target, now: now, todayRange: range)
      if delay <= 0 {
        return .readNow
      }
      return .sleep(cappedSleepSeconds(delay, now: now, todayRange: range))
    }

    // Offline: stop polling, but still wake right after midnight if yesterday's value is on
    // screen so it clears at 00:00 instead of staying visible as "Today".
    guard registry.published(for: botId) != nil else { return .stop }
    let untilMidnight = BotSpendTracker.delayUntilNextMidnight(now: now, todayRange: range)
    return .sleep(max(0.05, untilMidnight + 0.05))
  }

  private func sleepAfterRead(for botId: String) -> TimeInterval? {
    let after = Date.now
    let afterRange = BotSpend.todayRange(now: after.timeIntervalSince1970 * 1000)
    guard let host, host.supportsBotWorkSpend, !host.wasRemoved else {
      clearDisplayed()
      return nil
    }
    let nextTarget = BotSpendTracker.Target(
      hostId: host.id, botId: botId, generation: host.welcomeGeneration)
    let nextDelay = registry.nextSleepDelay(for: nextTarget, now: after, todayRange: afterRange)
    return cappedSleepSeconds(nextDelay, now: after, todayRange: afterRange)
  }

  private func runLoop(for botId: String) async {
    while !Task.isCancelled, registry.hasViewers(for: botId) {
      switch nextLoopAction(for: botId) {
      case .stop:
        return
      case .readNow:
        await readOnce(botId: botId, force: false)
        guard !Task.isCancelled, registry.hasViewers(for: botId) else { return }
        guard let seconds = sleepAfterRead(for: botId) else { return }
        do {
          try await Task.sleep(for: .seconds(seconds))
        } catch {
          return
        }
      case .sleep(let seconds):
        do {
          try await Task.sleep(for: .seconds(seconds))
        } catch {
          return
        }
      }
    }
  }

  private func cappedSleepSeconds(
    _ delay: TimeInterval, now: Date, todayRange: DayRange
  ) -> TimeInterval {
    let untilMidnight = BotSpendTracker.delayUntilNextMidnight(now: now, todayRange: todayRange)
    if delay >= untilMidnight {
      return max(0.05, untilMidnight + 0.05)
    }
    return max(0.05, delay)
  }

  private func prepareRead(botId: String, force: Bool) -> PendingRead? {
    guard let host,
      host.state.isConnected,
      host.supportsBotWorkSpend,
      !host.wasRemoved,
      host.bot(botId) != nil
    else { return nil }
    let startNow = Date.now
    let range = BotSpend.todayRange(now: startNow.timeIntervalSince1970 * 1000)
    let target = BotSpendTracker.Target(
      hostId: host.id, botId: botId, generation: host.welcomeGeneration)
    guard registry.beginRead(for: target, dayStart: range.from, now: startNow, force: force) else {
      return nil
    }
    return PendingRead(client: host.client, features: host.features, range: range, target: target)
  }

  private func completeRead(_ spend: BotSpend?, pending: PendingRead) {
    let settledAt = Date.now
    let currentRange = BotSpend.todayRange(now: settledAt.timeIntervalSince1970 * 1000)
    let currentHost = host
    let currentTarget = currentHost.map {
      BotSpendTracker.Target(hostId: $0.id, botId: pending.target.botId, generation: $0.welcomeGeneration)
    }
    let supported = currentHost.map { $0.supportsBotWorkSpend && !$0.wasRemoved } ?? false
    let outcome = registry.finishRead(
      spend,
      from: pending.target,
      requestedDayStart: pending.range.from,
      current: currentTarget,
      currentDayStart: currentRange.from,
      supported: supported,
      at: settledAt
    )
    guard currentHost != nil else { return }
    if outcome.publishedChanged {
      observed[pending.target.botId] = outcome.published
    }
  }

  private func readOnce(botId: String, force: Bool) async {
    guard let pending = prepareRead(botId: botId, force: force) else { return }
    do {
      let fresh = try await pending.client.botSpend(
        botId, from: pending.range.from, to: pending.range.to, features: pending.features)
      completeRead(fresh, pending: pending)
    } catch is CancellationError {
      registry.cancelInFlight(botId: botId)
    } catch {
      completeRead(nil, pending: pending)
    }
  }
}
