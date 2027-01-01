import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct BotWorkSpendProtocolTests {
  // MARK: - Feature capability gate

  @Test func gatesWorkModelChangesAndSpendRequestsBehindBotWorkSpendFeature() async throws {
    #expect(!BotWorkModel.isSupported(features: []))
    #expect(!BotWorkModel.isSupported(features: ["personal-agent-v1"]))
    #expect(BotWorkModel.isSupported(features: [botWorkSpendFeature]))

    let work = BotWorkModel(agentId: "claude-code", model: "claude-sonnet-5-5", effort: "low")
    #expect(BotWorkModel.changesToSet(work, features: []) == nil)
    #expect(BotWorkModel.changesToReset(features: []) == nil)
    #expect(BotWorkModel.changesToSet(BotWorkModel(agentId: "  "), features: [botWorkSpendFeature]) == nil)

    let setChanges = try #require(BotWorkModel.changesToSet(work, features: [botWorkSpendFeature]))
    #expect(setChanges.work == work)
    #expect(!setChanges.clearWork)

    let resetChanges = try #require(BotWorkModel.changesToReset(features: [botWorkSpendFeature]))
    #expect(resetChanges.work == nil)
    #expect(resetChanges.clearWork)

    let channel = RecordingChannel { method, params in
      #expect(method == "bots.spend")
      #expect(params["botId"] == .string("bot-1"))
      #expect(params["from"] == .double(1_700_000_000_000))
      #expect(params["to"] == .double(1_700_086_400_000))
      return [
        "chat": ["costs": ["USD": 8.1], "tokens": 120_000, "unpricedTokens": 0],
        "work": ["costs": ["USD": 4.2], "tokens": 60_000, "unpricedTokens": 0],
        "missingHosts": [],
      ]
    }
    let client = HostClient(channel: channel)

    // Without the feature, bots.spend must not send any request on the channel.
    let unsupported = try await client.botSpend(
      "bot-1", from: 1_700_000_000_000, to: 1_700_086_400_000, features: [])
    #expect(unsupported == nil)
    #expect(channel.recordedMethods.isEmpty)

    // With bot-work-spend advertised, bots.spend sends the exact payload and decodes the result.
    let supported = try await client.botSpend(
      "bot-1", from: 1_700_000_000_000, to: 1_700_086_400_000, features: [botWorkSpendFeature])
    #expect(channel.recordedMethods == ["bots.spend"])
    #expect(supported?.chat.costs == ["USD": 8.1])
    #expect(supported?.work.costs == ["USD": 4.2])
    #expect(supported?.missingHosts == [])
  }

  // MARK: - Bot.work wire encoding, decoding, and state transitions

  @Test func encodesAndDecodesBotWorkSetResetAndOmittedStates() throws {
    // 1. Default BotView without work decodes as nil.
    let legacyBot = try JSONValue.object([
      "id": "b1",
      "name": "Dev",
      "handle": "dev",
      "agentId": "claude-code",
    ]).decode(as: BotView.self)
    #expect(legacyBot.work == nil)

    // 2. Explicit null work and malformed work decode cleanly as nil without breaking BotView.
    let nullWorkBot = try JSONValue.object([
      "id": "b2",
      "name": "Dev",
      "handle": "dev",
      "agentId": "claude-code",
      "work": nil,
    ]).decode(as: BotView.self)
    #expect(nullWorkBot.work == nil)

    let malformedWorkBot = try JSONValue.object([
      "id": "b3",
      "name": "Dev",
      "handle": "dev",
      "agentId": "claude-code",
      "work": ["agentId": ""],
    ]).decode(as: BotView.self)
    #expect(malformedWorkBot.work == nil)

    // 3. Valid BotView.work decodes all three fields.
    let configuredBot = try JSONValue.object([
      "id": "b4",
      "name": "Dev",
      "handle": "dev",
      "agentId": "claude-code",
      "work": ["agentId": "codex", "model": "gpt-5.4-mini", "effort": nil],
    ]).decode(as: BotView.self)
    #expect(configuredBot.work == BotWorkModel(agentId: "codex", model: "gpt-5.4-mini", effort: nil))

    // 4. BotChanges setting work always sends the full { agentId, model, effort } object with explicit nulls.
    let setFull = try JSONValue(
      encoding: BotChanges(work: BotWorkModel(agentId: "codex", model: nil, effort: nil)))
    #expect(
      setFull == [
        "work": [
          "agentId": "codex",
          "model": nil,
          "effort": nil,
        ]
      ])

    let setWithModelAndEffort = try JSONValue(
      encoding: BotChanges(work: BotWorkModel(agentId: "claude-code", model: "sonnet", effort: "low")))
    #expect(
      setWithModelAndEffort == [
        "work": [
          "agentId": "claude-code",
          "model": "sonnet",
          "effort": "low",
        ]
      ])

    // 5. BotChanges resetting work encodes explicit "work": null.
    let resetPayload = try JSONValue(encoding: BotChanges(clearWork: true))
    #expect(resetPayload == ["work": nil])
    let roundTrippedReset = try resetPayload.decode(as: BotChanges.self)
    #expect(roundTrippedReset.work == nil)
    #expect(roundTrippedReset.clearWork == true)

    // 6. Unrelated BotChanges omits "work" completely so older hosts never reject it.
    let unrelatedPayload = try JSONValue(encoding: BotChanges(name: "Renamed"))
    #expect(unrelatedPayload == ["name": "Renamed"])
    #expect(unrelatedPayload["work"] == nil)
    let roundTrippedUnrelated = try unrelatedPayload.decode(as: BotChanges.self)
    #expect(roundTrippedUnrelated.work == nil)
    #expect(roundTrippedUnrelated.clearWork == false)
  }

  @Test func updatesBotWorkModelAndEffortWhileDroppingIncompatibleEfforts() {
    let base = BotWorkModel(agentId: "claude-code", model: "opus", effort: "high")

    // Switching to a model that supports "high" keeps it.
    let kept = base.updatingModel("sonnet", validEfforts: ["low", "medium", "high"])
    #expect(kept == BotWorkModel(agentId: "claude-code", model: "sonnet", effort: "high"))

    // Switching to a model that does not support "high" clears effort to nil.
    let clearedEffort = base.updatingModel("haiku", validEfforts: ["low"])
    #expect(clearedEffort == BotWorkModel(agentId: "claude-code", model: "haiku", effort: nil))

    // Resetting model to agent default also clears effort.
    let defaultModel = base.updatingModel(nil, validEfforts: ["low", "high"])
    #expect(defaultModel == BotWorkModel(agentId: "claude-code", model: nil, effort: nil))

    // Effort updates normalize "default" and blanks to nil.
    #expect(base.updatingEffort("low").effort == "low")
    #expect(base.updatingEffort("default").effort == nil)
    #expect(base.updatingEffort("  ").effort == nil)
    #expect(base.updatingEffort(nil).effort == nil)
  }

  // MARK: - Daily spend range, multi-currency, unpriced tokens, and missing hosts

  @Test func computesTodayRangeAsLocalMidnightToNextMidnightIncludingDST() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let usageCalendar = UsageCalendar(calendar)

    // Regular day: 2027-01-01 15:30 PST -> 24-hour span.
    let regular = try #require(
      calendar.date(from: DateComponents(year: 2027, month: 1, day: 1, hour: 15, minute: 30)))
    let regularRange = BotSpend.todayRange(now: regular.timeIntervalSince1970 * 1000, calendar: usageCalendar)
    #expect(regularRange.to - regularRange.from == 24 * 3_600_000)

    // Spring-forward DST day: 2027-03-14 -> 23-hour span.
    let spring = try #require(
      calendar.date(from: DateComponents(year: 2027, month: 3, day: 14, hour: 12, minute: 0)))
    let springRange = BotSpend.todayRange(now: spring.timeIntervalSince1970 * 1000, calendar: usageCalendar)
    #expect(springRange.to - springRange.from == 23 * 3_600_000)

    // Fall-back DST day: 2027-11-07 -> 25-hour span (matches host 25h upper bound).
    let fall = try #require(
      calendar.date(from: DateComponents(year: 2027, month: 11, day: 7, hour: 12, minute: 0)))
    let fallRange = BotSpend.todayRange(now: fall.timeIntervalSince1970 * 1000, calendar: usageCalendar)
    #expect(fallRange.to - fallRange.from == 25 * 3_600_000)
  }

  @Test func formatsSingleCurrencyMultiCurrencyUnpricedAndMissingHostSpend() throws {
    func formatCost(_ amount: Double, _ currency: String) -> String {
      let prefix =
        switch currency {
        case "USD": "$"
        case "CNY": "¥"
        case "EUR": "€"
        default: "\(currency) "
        }
      return "\(prefix)\(String(format: "%.2f", amount))"
    }
    func formatTokens(_ count: Int) -> String {
      "\(count) tokens"
    }

    // 1. Single currency across chat and work.
    let single = BotSpend(
      chat: SessionSpend(costs: ["USD": 8.1], tokens: 100_000, unpricedTokens: 0),
      work: SessionSpend(costs: ["USD": 4.2], tokens: 50_000, unpricedTokens: 0),
      missingHosts: []
    )
    let singleParts = try #require(single.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(singleParts.total == "$12.30")
    #expect(singleParts.chat == "$8.10")
    #expect(singleParts.work == "$4.20")
    #expect(singleParts.missingHosts.isEmpty)

    // 2. Multiple currencies stay separate and are never summed across currencies.
    let multi = BotSpend(
      chat: SessionSpend(costs: ["USD": 8.1, "CNY": 10.0], tokens: 100_000, unpricedTokens: 0),
      work: SessionSpend(costs: ["USD": 4.2, "EUR": 2.5], tokens: 50_000, unpricedTokens: 0),
      missingHosts: []
    )
    #expect(multi.currencies == ["USD", "CNY", "EUR"])
    let multiParts = try #require(multi.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(multiParts.total == "$12.30 + ¥10.00 + €2.50")
    #expect(multiParts.chat == "$8.10 + ¥10.00")
    #expect(multiParts.work == "$4.20 + €2.50")
    let symbols = UsageCurrencySymbols(["USD", "CAD", "CNY", "JPY"])
    #expect(symbols.qualifiedSymbol("USD") == "US$")
    #expect(symbols.qualifiedSymbol("CAD") == "CA$")
    #expect(symbols.qualifiedSymbol("CNY") == "CN¥")
    #expect(symbols.qualifiedSymbol("JPY") == "JP¥")

    // 3. Unpriced models show token counts and never $0.00; malformed currency entries are ignored leniently.
    let unpriced = try JSONValue.object([
      "chat": ["costs": ["USD": 0, "BAD": "nope"], "tokens": 48_200, "unpricedTokens": 48_200],
      "work": ["costs": [:], "tokens": 12_000, "unpricedTokens": 12_000],
      "missingHosts": [],
    ]).decode(as: BotSpend.self)
    let unpricedParts = try #require(unpriced.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(unpricedParts.total == "60200 tokens")
    #expect(unpricedParts.chat == "48200 tokens")
    #expect(unpricedParts.work == "12000 tokens")
    #expect(!(unpricedParts.total?.contains("$0") ?? false))

    // 4. Mixed priced and unpriced usage keeps both without dropping unpriced tokens.
    let mixed = BotSpend(
      chat: SessionSpend(costs: ["USD": 3.5], tokens: 200_000, unpricedTokens: 50_000),
      work: .zero,
      missingHosts: []
    )
    let mixedParts = try #require(mixed.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(mixedParts.total == "$3.50 + 50000 tokens")
    #expect(mixedParts.chat == "$3.50 + 50000 tokens")
    #expect(mixedParts.work == nil)

    // 5. No usage and no missing hosts hides the entire spend line.
    let empty = BotSpend(chat: .zero, work: .zero, missingHosts: [])
    #expect(!empty.shouldDisplay)
    #expect(empty.missingHostsNote == nil)
    #expect(empty.displayParts(formatCost: formatCost, formatTokens: formatTokens) == nil)

    // 6. One missing computer alongside local spend keeps spend separate from the one-host note.
    let oneMissingWithSpend = try JSONValue.object([
      "chat": ["costs": ["USD": 8.1], "tokens": 100_000, "unpricedTokens": 0],
      "work": ["costs": [:], "tokens": 0, "unpricedTokens": 0],
      "missingHosts": ["build-box"],
    ]).decode(as: BotSpend.self)
    let oneMissingParts = try #require(
      oneMissingWithSpend.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(oneMissingParts.total == "$8.10")
    #expect(oneMissingParts.chat == "$8.10")
    #expect(oneMissingParts.work == nil)
    #expect(oneMissingParts.missingHosts == ["build-box"])
    #expect(oneMissingParts.missingNote == .one(host: "build-box"))

    // 7. Multiple missing computers alongside spend report the first name and deduplicated total count.
    let manyMissingWithSpend = try JSONValue.object([
      "chat": ["costs": ["USD": 8.1], "tokens": 100_000, "unpricedTokens": 0],
      "work": ["costs": ["USD": 4.2], "tokens": 50_000, "unpricedTokens": 0],
      "missingHosts": ["build-box", "build-box", "  ", "Studio PC", "mac-mini"],
    ]).decode(as: BotSpend.self)
    let manyMissingParts = try #require(
      manyMissingWithSpend.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(manyMissingParts.total == "$12.30")
    #expect(manyMissingParts.chat == "$8.10")
    #expect(manyMissingParts.work == "$4.20")
    #expect(manyMissingParts.missingHosts == ["build-box", "Studio PC", "mac-mini"])
    #expect(manyMissingParts.missingNote == .many(firstHost: "build-box", count: 3))

    // 8. Missing hosts with zero local spend show only the missing-hosts note and NEVER treat it as 0.
    let missingOnlyOne = try JSONValue.object([
      "chat": ["costs": [:], "tokens": 0, "unpricedTokens": 0],
      "work": ["costs": [:], "tokens": 0, "unpricedTokens": 0],
      "missingHosts": ["build-box"],
    ]).decode(as: BotSpend.self)
    #expect(missingOnlyOne.shouldDisplay)
    let missingOnlyOneParts = try #require(
      missingOnlyOne.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(missingOnlyOneParts.total == nil)
    #expect(missingOnlyOneParts.chat == nil)
    #expect(missingOnlyOneParts.work == nil)
    #expect(missingOnlyOneParts.missingNote == .one(host: "build-box"))

    let missingOnlyMany = try JSONValue.object([
      "chat": ["costs": [:], "tokens": 0, "unpricedTokens": 0],
      "work": ["costs": [:], "tokens": 0, "unpricedTokens": 0],
      "missingHosts": ["build-box", "build-box", "  ", "Studio PC"],
    ]).decode(as: BotSpend.self)
    #expect(missingOnlyMany.shouldDisplay)
    let missingOnlyManyParts = try #require(
      missingOnlyMany.displayParts(formatCost: formatCost, formatTokens: formatTokens))
    #expect(missingOnlyManyParts.total == nil)
    #expect(missingOnlyManyParts.chat == nil)
    #expect(missingOnlyManyParts.work == nil)
    #expect(missingOnlyManyParts.missingHosts == ["build-box", "Studio PC"])
    #expect(missingOnlyManyParts.missingNote == .many(firstHost: "build-box", count: 2))
  }

  // MARK: - Stale response, host/Bot switch, disconnect, and polling guard

  @Test func trackerIsolatesHostsAndBotsPreservesLastValueOnErrorAndThrottlesPolling() {
    var tracker = BotSpendTracker()
    let hostA = BotSpendTracker.Target(hostId: "host-a", botId: "bot-1", generation: 1)
    let hostABot2 = BotSpendTracker.Target(hostId: "host-a", botId: "bot-2", generation: 1)
    let hostB = BotSpendTracker.Target(hostId: "host-b", botId: "bot-1", generation: 1)
    let hostAReconnected = BotSpendTracker.Target(hostId: "host-a", botId: "bot-1", generation: 2)

    let spendA = BotSpend(
      chat: SessionSpend(costs: ["USD": 8.1], tokens: 100_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: []
    )
    let spendB = BotSpend(
      chat: SessionSpend(costs: ["USD": 1.5], tokens: 20_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: ["build-box"]
    )

    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    let dayStart = BotSpendTracker.dayStart(for: t0)
    #expect(tracker.delayBeforeNextRead(for: hostA, now: t0, todayStart: dayStart) == 0)

    // Accepting for current supported target shows the value and enforces 60s throttle.
    tracker.recordAttempt(for: hostA, dayStart: dayStart, at: t0)
    let acceptedInitial = tracker.accept(
      spendA, from: hostA, requestedDayStart: dayStart, current: hostA, currentDayStart: dayStart, supported: true)
    #expect(acceptedInitial)
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: dayStart) == spendA)
    #expect(tracker.delayBeforeNextRead(for: hostA, now: t0.addingTimeInterval(25), todayStart: dayStart) == 35)
    #expect(tracker.delayBeforeNextRead(for: hostA, now: t0.addingTimeInterval(60), todayStart: dayStart) == 0)

    // A failed read on the same day records the attempt time but leaves the last spend intact.
    tracker.recordAttempt(for: hostA, dayStart: dayStart, at: t0.addingTimeInterval(60))
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: dayStart) == spendA)

    // If the host loses bot-work-spend support, nothing is displayed and late answers are ignored.
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: false, todayStart: dayStart) == nil)
    let acceptedUnsupported = tracker.accept(
      spendB, from: hostA, requestedDayStart: dayStart, current: hostA, currentDayStart: dayStart, supported: false)
    #expect(!acceptedUnsupported)

    // Late answer from an older connection generation is rejected.
    let acceptedStaleGen = tracker.accept(
      spendB, from: hostA, requestedDayStart: dayStart, current: hostAReconnected, currentDayStart: dayStart,
      supported: true)
    #expect(!acceptedStaleGen)
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: dayStart) == spendA)

    // Switching to another Bot or another host never shows hostA/bot-1's spend and rejects late hostA replies.
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-2", supported: true, todayStart: dayStart) == nil)
    #expect(tracker.displayed(hostId: "host-b", botId: "bot-1", supported: true, todayStart: dayStart) == nil)
    tracker.align(hostId: "host-b", botId: "bot-1")
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: dayStart) == nil)
    let acceptedOtherHost = tracker.accept(
      spendA, from: hostA, requestedDayStart: dayStart, current: hostB, currentDayStart: dayStart, supported: true)
    #expect(!acceptedOtherHost)
    let acceptedOtherBot = tracker.accept(
      spendA, from: hostABot2, requestedDayStart: dayStart, current: hostB, currentDayStart: dayStart, supported: true)
    #expect(!acceptedOtherBot)
    #expect(tracker.delayBeforeNextRead(for: hostB, now: t0.addingTimeInterval(10), todayStart: dayStart) == 0)
    let acceptedHostB = tracker.accept(
      spendB, from: hostB, requestedDayStart: dayStart, current: hostB, currentDayStart: dayStart, supported: true)
    #expect(acceptedHostB)
    #expect(tracker.displayed(hostId: "host-b", botId: "bot-1", supported: true, todayStart: dayStart) == spendB)
  }

  // MARK: - Review fix #1: midnight day rollover

  @Test func spendClearsAcrossMidnightDoesNotThrottleNextDayAndRejectsLateYesterdayResponse() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Asia/Shanghai"))
    let usageCalendar = UsageCalendar(calendar)

    let beforeMidnight = try #require(
      calendar.date(from: DateComponents(year: 2027, month: 1, day: 1, hour: 23, minute: 59, second: 30)))
    let nearMidnight = try #require(
      calendar.date(from: DateComponents(year: 2027, month: 1, day: 1, hour: 23, minute: 59, second: 58)))
    let afterMidnight = try #require(
      calendar.date(from: DateComponents(year: 2027, month: 1, day: 2, hour: 0, minute: 0, second: 10)))

    let day1Range = BotSpend.todayRange(now: beforeMidnight.timeIntervalSince1970 * 1000, calendar: usageCalendar)
    let day2Range = BotSpend.todayRange(now: afterMidnight.timeIntervalSince1970 * 1000, calendar: usageCalendar)
    #expect(day1Range.from != day2Range.from)

    let target = BotSpendTracker.Target(hostId: "host-a", botId: "bot-1", generation: 1)
    let yesterdaySpend = BotSpend(
      chat: SessionSpend(costs: ["USD": 12.3], tokens: 100_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: []
    )

    var tracker = BotSpendTracker()
    tracker.recordAttempt(for: target, dayStart: day1Range.from, at: beforeMidnight)
    let acceptedDay1 = tracker.accept(
      yesterdaySpend,
      from: target,
      requestedDayStart: day1Range.from,
      current: target,
      currentDayStart: day1Range.from,
      supported: true
    )
    #expect(acceptedDay1)
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: day1Range.from) == yesterdaySpend)

    // Sleep before midnight must cap at remaining time until 00:00 (30s), not the full 60s refresh window.
    #expect(tracker.nextWakeDelay(for: target, now: beforeMidnight, todayRange: day1Range) == 30)

    // Past midnight, yesterday's spend MUST NOT display even if the host is offline or the new read fails.
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: day2Range.from) == nil)

    // Crossing midnight clears the 60s throttle immediately (23:59:30 -> 00:00:10 waits 0s, not 20s).
    #expect(tracker.delayBeforeNextRead(for: target, now: afterMidnight, todayStart: day2Range.from) == 0)

    // A request dispatched at 23:59:58 whose response arrives at 00:00:10 is rejected for day 2.
    let lateAccepted = tracker.accept(
      yesterdaySpend,
      from: target,
      requestedDayStart: BotSpendTracker.dayStart(for: nearMidnight, calendar: usageCalendar),
      current: target,
      currentDayStart: day2Range.from,
      supported: true
    )
    #expect(!lateAccepted)
    #expect(tracker.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: day2Range.from) == nil)

    // Registry also clears published spend on midnight failure without throttling the new day.
    var registry = BotSpendRegistry()
    let startedDay1 = registry.beginRead(for: target, dayStart: day1Range.from, now: beforeMidnight)
    #expect(startedDay1)
    let day1Outcome = registry.finishRead(
      yesterdaySpend,
      from: target,
      requestedDayStart: day1Range.from,
      current: target,
      currentDayStart: day1Range.from,
      supported: true,
      at: beforeMidnight
    )
    #expect(day1Outcome.publishedChanged)
    #expect(day1Outcome.published == StampedBotSpend(spend: yesterdaySpend, dayStart: day1Range.from))

    // Failed post-midnight read clears yesterday's published spend and leaves day 2 unthrottled when requested on day 1.
    let startedNearMidnight = registry.beginRead(for: target, dayStart: day1Range.from, now: nearMidnight, force: true)
    #expect(startedNearMidnight)
    let rolloverFail = registry.finishRead(
      nil,
      from: target,
      requestedDayStart: day1Range.from,
      current: target,
      currentDayStart: day2Range.from,
      supported: true,
      at: afterMidnight
    )
    #expect(!rolloverFail.accepted)
    #expect(rolloverFail.publishedChanged)
    #expect(rolloverFail.published == nil)
    #expect(registry.nextSleepDelay(for: target, now: afterMidnight, todayRange: day2Range) == 0)
  }

  // MARK: - Review fix #2: shared per-host registry, dedup polling, isolated redraw

  @Test func spendRegistryDeduplicatesConcurrentViewersSuppressesNoOpPublishesAndLivesOutsideBotAboutViewState() throws {
    let target = BotSpendTracker.Target(hostId: "host-a", botId: "bot-1", generation: 1)
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    let dayStart = BotSpendTracker.dayStart(for: t0)
    let spend1 = BotSpend(
      chat: SessionSpend(costs: ["USD": 8.1], tokens: 100_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: []
    )
    let spend2 = BotSpend(
      chat: SessionSpend(costs: ["USD": 9.4], tokens: 120_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: []
    )

    var registry = BotSpendRegistry()
    let viewerSidebar = UUID()
    let viewerDetail = UUID()

    // Two concurrent views for the same Bot start only ONE watcher loop.
    let startedBySidebar = registry.addViewer(viewerSidebar, botId: "bot-1")
    let startedByDetail = registry.addViewer(viewerDetail, botId: "bot-1")
    #expect(startedBySidebar == true)
    #expect(startedByDetail == false)
    #expect(registry.viewerCount(for: "bot-1") == 2)

    // In-flight request deduplicates concurrent reads.
    let beganFirst = registry.beginRead(for: target, dayStart: dayStart, now: t0)
    let beganDuplicate = registry.beginRead(for: target, dayStart: dayStart, now: t0)
    #expect(beganFirst == true)
    #expect(beganDuplicate == false)

    // First response publishes a change.
    let first = registry.finishRead(
      spend1,
      from: target,
      requestedDayStart: dayStart,
      current: target,
      currentDayStart: dayStart,
      supported: true,
      at: t0
    )
    #expect(first.accepted)
    #expect(first.publishedChanged)
    #expect(first.published?.spend == spend1)

    // Leaving one view keeps polling active; leaving both stops it while keeping today's cache.
    let stoppedAfterSidebar = registry.removeViewer(viewerSidebar, botId: "bot-1")
    #expect(stoppedAfterSidebar == false)
    #expect(registry.hasViewers(for: "bot-1"))
    let stoppedAfterDetail = registry.removeViewer(viewerDetail, botId: "bot-1")
    #expect(stoppedAfterDetail == true)
    #expect(!registry.hasViewers(for: "bot-1"))

    // Re-opening 10s later reuses cached spend and does NOT re-fetch within the 60s window.
    let viewerReopened = UUID()
    let startedOnReopen = registry.addViewer(viewerReopened, botId: "bot-1")
    #expect(startedOnReopen == true)
    #expect(registry.displayed(hostId: "host-a", botId: "bot-1", supported: true, todayStart: dayStart) == spend1)
    let beganWithinMinute = registry.beginRead(for: target, dayStart: dayStart, now: t0.addingTimeInterval(10))
    #expect(beganWithinMinute == false)

    // At 60s, a poll returning the exact same spend MUST NOT flag a UI redraw.
    let beganAt60 = registry.beginRead(for: target, dayStart: dayStart, now: t0.addingTimeInterval(60))
    #expect(beganAt60 == true)
    let unchanged = registry.finishRead(
      spend1,
      from: target,
      requestedDayStart: dayStart,
      current: target,
      currentDayStart: dayStart,
      supported: true,
      at: t0.addingTimeInterval(60)
    )
    #expect(unchanged.accepted)
    #expect(!unchanged.publishedChanged)

    // At 120s, a failed poll keeps spend1 and MUST NOT flag a UI redraw.
    let beganAt120 = registry.beginRead(for: target, dayStart: dayStart, now: t0.addingTimeInterval(120))
    #expect(beganAt120 == true)
    let failed = registry.finishRead(
      nil,
      from: target,
      requestedDayStart: dayStart,
      current: target,
      currentDayStart: dayStart,
      supported: true,
      at: t0.addingTimeInterval(120)
    )
    #expect(!failed.accepted)
    #expect(!failed.publishedChanged)
    #expect(failed.published?.spend == spend1)

    // At 180s, a changed spend DOES flag a publish update.
    let beganAt180 = registry.beginRead(for: target, dayStart: dayStart, now: t0.addingTimeInterval(180))
    #expect(beganAt180 == true)
    let changed = registry.finishRead(
      spend2,
      from: target,
      requestedDayStart: dayStart,
      current: target,
      currentDayStart: dayStart,
      supported: true,
      at: t0.addingTimeInterval(180)
    )
    #expect(changed.accepted)
    #expect(changed.publishedChanged)
    #expect(changed.published?.spend == spend2)

    // Source contract: BotAboutView must not own @State BotSpendTracker; polling lives on HostModel.botSpends
    // and only an isolated spend row subview subscribes to it.
    let iosRoot = Self.iosRootURL()
    let aboutSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotAboutView.swift"), encoding: .utf8)
    let hostModelSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/App/HostModel.swift"), encoding: .utf8)
    #expect(!aboutSource.contains("@State private var spendTracker"))
    #expect(aboutSource.contains("struct BotSpendHeaderRow"))
    #expect(aboutSource.contains("host.botSpends"))
    #expect(hostModelSource.contains("var botSpends: BotSpendStore"))
  }

  // MARK: - Review fix #3: accessibility large text wrapping on SetRow / MenuValue / BotChoiceRow

  @Test func settingsRowsAndMenuValuesStackAndAllowMultiLineWrappingAtAccessibilitySizes() throws {
    // 1. Line limit allows unlimited wrapping at accessibility sizes and stays 1 line at regular sizes.
    #expect(SettingsRowLayoutMath.valueLineLimit(isAccessibilitySize: false) == 1)
    #expect(SettingsRowLayoutMath.valueLineLimit(isAccessibilitySize: true) == nil)

    // 2. At accessibility size (AX5), a long model summary stacks beneath the title and constrains width
    //    within [leadingInset, totalWidth] so wrapped text never clips or overflows.
    let stacked = SettingsRowLayoutMath.arrange(
      totalWidth: 320,
      wordsIdealWidth: 180,
      endIdealWidth: 460,
      leadingInset: 32,
      spacing: 12,
      large: true
    )
    #expect(stacked.stackedUnder)
    #expect(stacked.wordsWidth == 320)
    #expect(stacked.endX == 32)
    #expect(stacked.endWidth == 288)
    #expect(stacked.endX + stacked.endWidth <= 320)
    #expect(stacked.constrainEndWidth)

    // 3. Even when value is <= totalWidth / 4, if title + value overflow totalWidth at accessibility size,
    //    stacking underneath gives both lines full room instead of squeezing either to half a word.
    let tightTitle = SettingsRowLayoutMath.arrange(
      totalWidth: 320,
      wordsIdealWidth: 270,
      endIdealWidth: 70,
      leadingInset: 0,
      spacing: 12,
      large: true
    )
    #expect(tightTitle.stackedUnder)
    #expect(tightTitle.wordsWidth == 320)
    #expect(tightTitle.endWidth == 70)

    // 4. Regular text size keeps single-row horizontal layout.
    let regular = SettingsRowLayoutMath.arrange(
      totalWidth: 320,
      wordsIdealWidth: 120,
      endIdealWidth: 140,
      leadingInset: 0,
      spacing: 12,
      large: false
    )
    #expect(!regular.stackedUnder)
    #expect(regular.endX == 180)
    #expect(regular.endWidth == 140)

    // 5. Source contract: SetRow, SetValue, MenuValue, and BotChoiceRow all honor isAccessibilitySize.
    let iosRoot = Self.iosRootURL()
    let setRowSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Hosts/SetRow.swift"), encoding: .utf8)
    let formPartsSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Common/FormParts.swift"), encoding: .utf8)
    let botPagePartsSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotPageParts.swift"), encoding: .utf8)

    #expect(setRowSource.contains("SettingsRowLayoutMath.arrange("))
    #expect(setRowSource.contains("SettingsRowLayoutMath.valueLineLimit(isAccessibilitySize:"))

    let menuValueStart = try #require(formPartsSource.range(of: "struct MenuValue: View"))
    let menuValueEnd = try #require(formPartsSource.range(of: "struct DestructiveRow: View"))
    let menuValueSlice = String(formPartsSource[menuValueStart.lowerBound..<menuValueEnd.lowerBound])
    #expect(menuValueSlice.contains("isAccessibilitySize"))
    #expect(!menuValueSlice.contains(".lineLimit(1)"))

    let choiceRowStart = try #require(botPagePartsSource.range(of: "struct BotChoiceRow: View"))
    let choiceRowEnd = try #require(botPagePartsSource.range(of: "struct BotAccessSwitch: View"))
    let choiceRowSlice = String(botPagePartsSource[choiceRowStart.lowerBound..<choiceRowEnd.lowerBound])
    #expect(choiceRowSlice.contains("isAccessibilitySize"))
    #expect(choiceRowSlice.contains("VStack("))
  }

  @Test func finishReadWhenHostIsGoneClearsInFlightWithoutPublishingOrAdvancingThrottle() {
    let target = BotSpendTracker.Target(hostId: "host-a", botId: "bot-1", generation: 1)
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    let dayStart = BotSpendTracker.dayStart(for: t0)
    let spend1 = BotSpend(
      chat: SessionSpend(costs: ["USD": 8.1], tokens: 100_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: []
    )
    let spend2 = BotSpend(
      chat: SessionSpend(costs: ["USD": 9.9], tokens: 130_000, unpricedTokens: 0),
      work: .zero,
      missingHosts: []
    )

    var registry = BotSpendRegistry()
    let beganInitial = registry.beginRead(for: target, dayStart: dayStart, now: t0)
    #expect(beganInitial)
    let initial = registry.finishRead(
      spend1,
      from: target,
      requestedDayStart: dayStart,
      current: target,
      currentDayStart: dayStart,
      supported: true,
      at: t0
    )
    #expect(initial.accepted)
    #expect(initial.publishedChanged)
    let initialPublished = initial.published

    // Second read starts at t0 + 60; while suspended, HostModel is removed/deallocated and
    // remote.stop() resumes the call with an offline error (nil spend) while current host is nil.
    let t1 = t0.addingTimeInterval(60)
    let beganOfflineRace = registry.beginRead(for: target, dayStart: dayStart, now: t1)
    #expect(beganOfflineRace)
    #expect(registry.isInFlight(botId: "bot-1"))

    let offlineAfterHostGone = registry.finishRead(
      nil,
      from: target,
      requestedDayStart: dayStart,
      current: nil,
      currentDayStart: dayStart,
      supported: false,
      at: t1
    )
    #expect(!registry.isInFlight(botId: "bot-1"))
    #expect(!offlineAfterHostGone.accepted)
    #expect(!offlineAfterHostGone.publishedChanged)
    #expect(registry.published(for: "bot-1") == initialPublished)

    // Same if a late response returns a spend payload after the host is gone: only clears inFlight.
    let beganLateReply = registry.beginRead(for: target, dayStart: dayStart, now: t1)
    #expect(beganLateReply)
    #expect(registry.isInFlight(botId: "bot-1"))

    let replyAfterHostGone = registry.finishRead(
      spend2,
      from: target,
      requestedDayStart: dayStart,
      current: nil,
      currentDayStart: dayStart,
      supported: false,
      at: t1
    )
    #expect(!registry.isInFlight(botId: "bot-1"))
    #expect(!replyAfterHostGone.accepted)
    #expect(!replyAfterHostGone.publishedChanged)
    #expect(registry.published(for: "bot-1") == initialPublished)
  }

  @Test func menuValueKeepsSingleLineByDefaultAndWrapsOnlyWhenOptedInAtAccessibilitySize() throws {
    // Default horizontal LabeledContent/FormValueStyle rows stay single-line even at AX5.
    #expect(
      SettingsRowLayoutMath.menuValueLineLimit(wrapsAtAccessibilitySize: false, isAccessibilitySize: false) == 1)
    #expect(
      SettingsRowLayoutMath.menuValueLineLimit(wrapsAtAccessibilitySize: false, isAccessibilitySize: true) == 1)
    // Opt-in vertically stacked rows (BotChoiceRow) stay single-line at regular sizes and wrap at AX sizes.
    #expect(
      SettingsRowLayoutMath.menuValueLineLimit(wrapsAtAccessibilitySize: true, isAccessibilitySize: false) == 1)
    #expect(
      SettingsRowLayoutMath.menuValueLineLimit(wrapsAtAccessibilitySize: true, isAccessibilitySize: true) == nil)

    let iosRoot = Self.iosRootURL()
    let formPartsSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Common/FormParts.swift"), encoding: .utf8)
    let botPagePartsSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotPageParts.swift"), encoding: .utf8)

    let menuValueStart = try #require(formPartsSource.range(of: "struct MenuValue: View"))
    let menuValueEnd = try #require(formPartsSource.range(of: "struct DestructiveRow: View"))
    let menuValueSlice = String(formPartsSource[menuValueStart.lowerBound..<menuValueEnd.lowerBound])
    #expect(menuValueSlice.contains("var wrapsAtAccessibilitySize = false"))
    #expect(menuValueSlice.contains("SettingsRowLayoutMath.menuValueLineLimit("))

    let choiceRowStart = try #require(botPagePartsSource.range(of: "struct BotChoiceRow: View"))
    let choiceRowEnd = try #require(botPagePartsSource.range(of: "struct BotAccessSwitch: View"))
    let choiceRowSlice = String(botPagePartsSource[choiceRowStart.lowerBound..<choiceRowEnd.lowerBound])
    #expect(choiceRowSlice.contains("wrapsAtAccessibilitySize: true"))
  }

  // MARK: - Review fix #4: duplicate account disambiguation, order/filter, deleted agent fallback

  @Test func workAgentChoicesDisambiguateDuplicateNamesOrderFilterExternalAndPreserveDeletedNameOrId() throws {
    func makeAgent(
      _ id: String, name: String, disabled: Bool = false
    ) throws -> AgentStatus {
      try JSONValue.object([
        "id": .string(id),
        "name": .string(name),
        "state": "ready",
        "canStart": true,
        "registered": true,
        "disabled": .bool(disabled),
        "capabilities": [:],
        "limits": [],
      ]).decode(as: AgentStatus.self)
    }

    let claudeMain = try makeAgent("claude-code", name: "Claude Code")
    let claudeWork = try makeAgent("claude-code~work", name: "Work")
    let codexWork = try makeAgent("codex~work", name: "Work")
    let gemini = try makeAgent("gemini", name: "Gemini CLI")
    let external = try makeAgent("external~slack", name: "External")
    let disabledOld = try makeAgent("codex~retired", name: "Legacy Work", disabled: true)

    let agents = [claudeMain, claudeWork, codexWork, gemini, external, disabledOld]
    let order = ["gemini", "codex~work", "claude-code~work", "claude-code"]

    // 1. Respects agentOrder, excludes external~* agents, and disambiguates duplicate "Work" names.
    let choices = BotWorkModel.agentChoices(from: agents, agentOrder: order, savedAgentId: nil)
    #expect(choices.map(\.id) == ["gemini", "codex~work", "claude-code~work", "claude-code"])
    #expect(choices[0].label == "Gemini CLI")
    #expect(choices[1].label == "Work · codex~work")
    #expect(choices[2].label == "Work · claude-code~work")
    #expect(choices[3].label == "Claude Code")
    #expect(!choices.contains(where: { $0.id == "external~slack" }))

    // 2. Deleted agent completely absent from host.agents shows its saved ID, never anonymous "the agent".
    let withDeleted = BotWorkModel.agentChoices(from: agents, agentOrder: order, savedAgentId: "codex~deleted")
    let deletedChoice = try #require(withDeleted.last)
    #expect(deletedChoice == BotWorkModel.AgentChoice(id: "codex~deleted", label: "codex~deleted", isDeletedFallback: true))
    #expect(BotWorkModel.displayAgentName(for: "codex~deleted", in: agents, agentOrder: order) == "codex~deleted")

    // 3. Disabled/uninstalled agent still listed in host.agents keeps its original name.
    let withDisabled = BotWorkModel.agentChoices(from: agents, agentOrder: order, savedAgentId: "codex~retired")
    let disabledChoice = try #require(withDisabled.last)
    #expect(disabledChoice == BotWorkModel.AgentChoice(id: "codex~retired", label: "Legacy Work", isDeletedFallback: true))
    #expect(BotWorkModel.displayAgentName(for: "codex~retired", in: agents, agentOrder: order) == "Legacy Work")

    // 4. Summary display name also disambiguates duplicate account names.
    #expect(BotWorkModel.displayAgentName(for: "claude-code~work", in: agents, agentOrder: order) == "Work · claude-code~work")
    #expect(BotWorkModel.displayAgentName(for: "claude-code", in: agents, agentOrder: order) == "Claude Code")

    // 5. Source contract: BotWorkModelPage draws AgentMark and uses BotWorkModel.agentChoices;
    //    BotDisplay.workModelSummary uses BotWorkModel.displayAgentName.
    let iosRoot = Self.iosRootURL()
    let settingsSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotSettingsPages.swift"), encoding: .utf8)
    let badgesSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotBadges.swift"), encoding: .utf8)
    let workPageStart = try #require(settingsSource.range(of: "struct BotWorkModelPage: View"))
    let workPageSlice = String(settingsSource[workPageStart.lowerBound...])
    #expect(workPageSlice.contains("AgentMark(option.id, size: 18)"))
    #expect(workPageSlice.contains("BotWorkModel.agentChoices("))
    #expect(badgesSource.contains("BotWorkModel.displayAgentName("))
  }

  private static func iosRootURL() -> URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
  }

  // MARK: - Localization catalog coverage

  @Test func yuyuCatalogIncludesBothLanguagesForBotWorkSpendAndCompactionStrings() throws {
    struct StringCatalog: Decodable {
      struct Entry: Decodable {
        struct Localization: Decodable {
          struct Unit: Decodable { let value: String }
          struct Substitution: Decodable {
            struct Variations: Decodable {
              let plural: [String: Localization]?
            }
            let argNum: Int?
            let formatSpecifier: String?
            let variations: Variations?
          }
          let stringUnit: Unit?
          let substitutions: [String: Substitution]?
        }
        let localizations: [String: Localization]?
      }
      let strings: [String: Entry]
    }

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    let catalog = try JSONDecoder().decode(
      StringCatalog.self,
      from: Data(contentsOf: iosRoot.appendingPathComponent("YuyuCode/Resources/Yuyu.xcstrings"))
    )

    #expect(catalog.strings["Excludes %@"] == nil)

    let expected: [(key: String, zh: String)] = [
      ("Dispatched work", "派出去的活"),
      ("Same as main chat", "跟主对话一样"),
      ("Same as the main chat by default. Choose a cheaper one to spend less.", "默认跟主对话一样，想省一点可以换个便宜的。"),
      ("Compact idle Bot main chats", "Bot 主对话闲下来先压缩"),
      (
        "Compacts once before the cache expires so the next call uses less quota. Claude Code only.",
        "缓存快过期前压缩一次，下次叫它少花额度；只管 Claude Code。"
      ),
      ("Today %@", "今天 %@"),
      ("Chat %@", "对话 %@"),
      ("Work %@", "派出去的活 %@"),
      ("Spend on %@ isn’t included", "%@ 那边花的没算进来"),
    ]

    for item in expected {
      let entry = try #require(catalog.strings[item.key], "Missing catalog entry for \(item.key)")
      #expect(entry.localizations?["en"]?.stringUnit?.value == item.key)
      #expect(entry.localizations?["zh-Hans"]?.stringUnit?.value == item.zh)
    }

    let manyKey = "Spend on %lld computers, including %@, isn’t included"
    let manyEntry = try #require(catalog.strings[manyKey], "Missing catalog entry for \(manyKey)")
    #expect(manyEntry.localizations?["zh-Hans"]?.stringUnit?.value == "%2$@ 等 %1$lld 台电脑那边花的没算进来")
    let manyEn = try #require(manyEntry.localizations?["en"])
    #expect(manyEn.stringUnit?.value == "Spend on %#@n@, including %2$@, isn’t included")
    let subN = try #require(manyEn.substitutions?["n"])
    #expect(subN.argNum == 1)
    #expect(subN.formatSpecifier == "lld")
    #expect(subN.variations?.plural?["one"]?.stringUnit?.value == "%arg computer")
    #expect(subN.variations?.plural?["other"]?.stringUnit?.value == "%arg computers")

    // Verify rendered copy for 1 computer and N computers matches desktop #2759 wording.
    let badgesSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotBadges.swift"), encoding: .utf8)
    #expect(!badgesSource.contains("Excludes"))
    #expect(badgesSource.contains(#"String(localized: "Spend on \(host) isn’t included", table: "Yuyu")"#))
    #expect(
      badgesSource.contains(
        #"String(localized: "Spend on \(count) computers, including \(firstHost), isn’t included", table: "Yuyu")"#))
  }
}

private final class RecordingChannel: HostChannel {
  private let methods = Mutex<[String]>([])
  private let handler: @Sendable (String, JSONValue) async throws -> JSONValue
  private let stream: AsyncStream<ChannelMessage>

  init(handler: @escaping @Sendable (String, JSONValue) async throws -> JSONValue) {
    self.handler = handler
    let (stream, continuation) = AsyncStream.makeStream(of: ChannelMessage.self)
    continuation.yield(.state(.connected))
    self.stream = stream
  }

  var recordedMethods: [String] {
    methods.withLock { $0 }
  }

  func messages() -> AsyncStream<ChannelMessage> { stream }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    methods.withLock { $0.append(method) }
    return try await handler(method, params)
  }
}
