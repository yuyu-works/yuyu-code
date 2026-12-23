import Foundation
import Testing

@testable import YuyuKit

private func chat(_ id: String, at: Double, kind: BotChatKind = .user) -> BotChat {
  BotChat(id: id, kind: kind, sessionId: "sess-\(id)", title: "Chat \(id)", createdAt: at, updatedAt: at)
}

private let main = chat("main", at: 1_000, kind: .main)
private let side = chat("side", at: 2_000)
private let blank = BotChat(id: "blank", kind: .user, createdAt: 5_000, updatedAt: 5_000)
/// `blank` once its first message was sent.
private let begun = with(blank) {
  $0.sessionId = "sess-blank"
  $0.title = "Hello"
  $0.updatedAt = 6_000
}

private func with<T>(_ value: T, _ change: (inout T) -> Void) -> T {
  var value = value
  change(&value)
  return value
}

/// The Bot as its own computer had it at `at`.
private func botAt(_ at: Double, _ chats: BotChat..., activeCount: Int = 0) -> BotView {
  BotView(
    id: "bot-busy", name: "Busy", handle: "busy", mainSessionId: main.sessionId, defaultChatId: main.id,
    chats: chats, updatedAt: at, activeCount: activeCount)
}

private func cacheWith(_ chats: BotChat...) -> HostCache {
  with(HostCache()) { $0.list(with(botAt(3_000)) { $0.chats = chats }) }
}

extension HostCache {
  fileprivate mutating func push(_ bot: BotView) { apply(.botChanged(bot)) }

  /// Takes `bots.list`, asked for when `botChatsTaken` was `askedAt`, by default just now.
  fileprivate mutating func list(_ bot: BotView, askedAt: Int? = nil) {
    load(bots: BotList(bots: [bot], requests: [], channels: []), askedAt: askedAt)
  }

  /// Makes `blank` and sends its first message, whose answers overtake what was queued before them.
  fileprivate mutating func begin() {
    applyNewBotChat(BotNewChatResult(chatId: blank.id, bot: botAt(5_000, main, side, blank)))
    applyBotAnswer(botAt(6_000, main, side, begun))
  }

  fileprivate var bot: BotView { bots["bot-busy"]! }
  fileprivate var openIds: [String] { (bot.chats ?? []).filter { !$0.archived }.map(\.id) }

  /// What the page of a chat that has had messages shows and sends to: the default chat once the
  /// Bot has that one no longer.
  fileprivate func page(_ chatId: String) -> BotChatResolution {
    BotChatResolution.resolve(
      bot: bot, hostId: "host-1", requestedChatId: chatId, allowDefaultFallback: true,
      firstSendState: BotFirstMessageState(
        target: BotFirstMessageTarget(hostId: "host-1", botId: bot.id, chatId: chatId)))
  }
}

/// A Bot's chats while older states of it come late over a slow connection.
@Suite struct BotChatsOrderTests {
  // MARK: - A new chat

  @Test func aNewChatStaysWhileAHundredStatesFromBeforeItComeIn() {
    var cache = cacheWith(main, side)
    cache.applyBotAnswer(botAt(5_000, main, side, blank))
    for i in 1...100 {
      // The last twenty were made in the millisecond the chat was.
      cache.push(botAt(min(3_000 + Double(i) * 25, 5_000), main, side, activeCount: i))
      #expect(cache.page(blank.id).effectiveChatId == blank.id)
      #expect(cache.openIds == ["main", "side", "blank"])
      // Everything but the chats follows each of them.
      #expect(cache.bot.activeCount == i)
    }
  }

  @Test(arguments: [false, true])
  func aNewChatStaysWhenAListAskedForBeforeItComes(echoed: Bool) {
    var cache = cacheWith(main, side)
    let askedAt = cache.botChatsTaken
    let made = botAt(5_000, main, side, blank)
    cache.applyBotAnswer(made)
    if echoed { cache.push(made) }
    cache.list(botAt(3_000, main, side, activeCount: 7), askedAt: askedAt)
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    #expect(cache.bot.activeCount == 7)
  }

  @Test func aNewChatStaysWhenAListAskedForAfterItOvertakesTheStatesFromBeforeIt() {
    var cache = cacheWith(main, side)
    let made = botAt(5_000, main, side, blank)
    cache.applyBotAnswer(made)
    cache.list(botAt(5_200, main, side, blank))
    for at in [3_100.0, 4_000, 5_000] { cache.push(botAt(at, main, side)) }
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    // The same once it was deleted elsewhere, up to the state of that.
    cache.list(botAt(6_000, main, side))
    cache.push(made)
    #expect(cache.openIds == ["main", "side"])
    cache.push(botAt(6_000, main, side))
    cache.push(botAt(1_500, main))
    #expect(cache.openIds == ["main"])
  }

  @Test func theBlankChatAComputerGivesAgainStays() {
    var cache = cacheWith(main, side)
    // Made on another device, so its own state still waits behind the older ones.
    let given = with(blank) {
      $0.createdAt = 3_500
      $0.updatedAt = 3_500
    }
    let answer = botAt(3_500, main, side, given)
    cache.applyBotAnswer(answer)
    cache.push(botAt(3_100, main, side))
    cache.push(botAt(3_500, main, side))
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    // A second tap brings the same chat with the same times.
    cache.applyBotAnswer(answer)
    cache.push(botAt(3_200, main, side))
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    cache.push(answer)
    cache.push(with(answer) { $0.activeCount = 3 })
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
  }

  // MARK: - Its first message

  @Test func aFirstMessageStaysInItsChatWhileAHundredStatesFromBeforeItComeIn() {
    var cache = cacheWith(main, side)
    cache.begin()
    for i in 1...100 {
      cache.push(botAt(3_000 + Double(i) * 20, main, side, activeCount: i))
      #expect(cache.page(blank.id).effectiveChatId == blank.id)
      #expect(cache.page(blank.id).sessionId == begun.sessionId)
      #expect(cache.bot.activeCount == i)
    }
    // Then come the chat's own states.
    cache.push(botAt(5_000, main, side, blank))
    #expect(cache.page(blank.id).sessionId == begun.sessionId)
    cache.push(botAt(6_000, main, side, begun))
    #expect(cache.page(blank.id).sessionId == begun.sessionId)
  }

  @Test func aFirstMessageStaysInItsChatWhenAListAskedForBeforeItComes() {
    var cache = cacheWith(main, side)
    let askedAt = cache.botChatsTaken
    cache.begin()
    cache.list(botAt(3_000, main, side, activeCount: 7), askedAt: askedAt)
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    #expect(cache.page(blank.id).sessionId == begun.sessionId)
    #expect(cache.bot.activeCount == 7)
    cache.applyBotSnapshot(botAt(3_000, main, side, activeCount: 8), askedAt: askedAt)
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    #expect(cache.page(blank.id).sessionId == begun.sessionId)
    #expect(cache.bot.activeCount == 8)
  }

  @Test func aFirstMessageStaysInItsChatWhenAListAskedForAfterItOvertakesTheStatesFromBeforeIt() {
    var cache = cacheWith(main, side)
    cache.begin()
    cache.list(botAt(6_200, main, side, begun))
    for at in [3_100.0, 4_000, 5_000, 6_000] { cache.push(botAt(at, main, side)) }
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    #expect(cache.page(blank.id).sessionId == begun.sessionId)
  }

  @Test func aFirstMessageStaysInItsChatAfterTheAnswerToAChangeOfSettings() {
    var cache = cacheWith(main, side)
    cache.begin()
    cache.applyBotAnswer(with(botAt(7_000, main, side, begun)) { $0.paused = true })
    for at in [3_100.0, 5_000, 6_000, 7_000] { cache.push(botAt(at, main, side)) }
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    #expect(cache.page(blank.id).sessionId == begun.sessionId)
  }

  // MARK: - Every change to the chats

  /// A change to the chats, with the state before it and the answer to it.
  struct Change: Sendable, CustomTestStringConvertible {
    var testDescription: String
    var before: BotView
    var after: BotView

    init(_ name: String, before: BotView, after: BotView) {
      testDescription = name
      self.before = before
      self.after = after
    }

    static let all: [Change] = {
      let archived = with(side) { $0.archived = true }
      let changed = with(side) { $0.updatedAt = 6_000 }
      let before = botAt(3_000, main, side)
      return [
        Change("first message", before: botAt(3_000, main, side, blank), after: botAt(6_000, main, side, begun)),
        Change("archive", before: before, after: botAt(6_000, main, with(changed) { $0.archived = true })),
        Change("restore", before: botAt(3_000, main, archived), after: botAt(6_000, main, changed)),
        Change("rename", before: before, after: botAt(6_000, main, with(changed) { $0.title = "Renamed" })),
        Change("delete", before: before, after: botAt(6_000, main)),
        Change(
          "set default", before: before,
          after: with(botAt(6_000, main, side)) {
            $0.defaultChatId = side.id
            $0.mainSessionId = side.sessionId
          }),
      ]
    }()
  }

  @Test(arguments: Change.all)
  func noChangeToTheChatsIsUndoneByOlderStatesOrAnOlderList(_ change: Change) {
    var cache = HostCache()
    cache.list(change.before)
    let askedAt = cache.botChatsTaken
    cache.applyBotAnswer(change.after)
    for at in [3_000.0, 6_000, 4_000] {
      cache.push(with(change.before) { $0.updatedAt = at })
      #expect(cache.bot == with(change.after) { $0.updatedAt = at })
    }
    cache.list(with(change.before) { $0.updatedAt = 5_000 }, askedAt: askedAt)
    #expect(cache.bot == with(change.after) { $0.updatedAt = 5_000 })
  }

  @Test func theNewerOfTwoAnswersInTheWrongOrderStays() {
    var cache = cacheWith(main, side)
    let renamed = with(main) {
      $0.title = "Renamed"
      $0.updatedAt = 6_000
    }
    cache.applyBotAnswer(botAt(6_100, renamed))
    cache.applyBotAnswer(botAt(6_000, renamed, side))
    #expect(cache.bot.chats == [renamed])
  }

  // MARK: - What is newer is followed

  @Test func aNewerStateWithoutTheNewChatIsFollowed() {
    var cache = cacheWith(main, side)
    cache.begin()
    cache.push(botAt(4_000, main, side))
    #expect(cache.page(blank.id).effectiveChatId == blank.id)
    // Archived on another device, then deleted.
    let archived = with(begun) {
      $0.archived = true
      $0.updatedAt = 7_000
    }
    cache.push(botAt(7_000, main, side, archived))
    #expect(cache.openIds == ["main", "side"])
    cache.push(botAt(8_000, main, side))
    #expect(cache.page(blank.id).effectiveChatId == main.id)
    #expect(cache.page(blank.id).sessionId == main.sessionId)
  }

  @Test func everyStateIsTakenAsItComesOnceThatOfTheChangeIsHere() {
    var cache = cacheWith(main, side)
    let made = botAt(5_000, main, side, blank)
    cache.applyBotAnswer(made)
    cache.push(botAt(4_000, main, side))
    cache.push(made)
    // Deleted elsewhere within the same millisecond.
    cache.push(botAt(5_000, main, side))
    #expect(cache.openIds == ["main", "side"])
    // The clock of the computer was set back.
    cache.push(botAt(1_500, main))
    #expect(cache.openIds == ["main"])
  }

  @Test func anAnswerThatComesAfterTheStateOfItsChangeHoldsNothingBack() {
    var cache = cacheWith(main, side)
    let made = botAt(5_000, main, side, blank)
    cache.push(made)
    cache.applyBotAnswer(with(made) { $0.activeCount = 1 })
    // The clock of the computer was set back.
    cache.push(botAt(1_500, main))
    #expect(cache.openIds == ["main"])
  }

  @Test func aComputerThatRestartedWithItsClockSetBackIsFollowed() {
    var cache = cacheWith(main, side)
    let made = with(blank) {
      $0.createdAt = 9_000
      $0.updatedAt = 9_000
    }
    cache.applyBotAnswer(botAt(9_000, main, side, made))
    // The connection ended before the state of the change came.
    cache.reconnected()
    let later = chat("later", at: 2_500)
    cache.list(botAt(2_500, main, side, made, later))
    #expect(cache.openIds == ["main", "side", "blank", "later"])
    cache.push(botAt(2_600, main, made, later))
    #expect(cache.openIds == ["main", "blank", "later"])
  }

  @Test func aConnectionThatResumesHoldsOlderStatesBackAndANewOneDoesNot() {
    // The host goes on with the queue of a connection that resumes, so nothing tells the cache.
    var resumed = cacheWith(main, side)
    resumed.begin()
    resumed.push(botAt(4_000, main, side))
    #expect(resumed.page(blank.id).effectiveChatId == blank.id)

    var renewed = cacheWith(main, side)
    renewed.begin()
    renewed.reconnected()
    renewed.push(botAt(4_000, main, side))
    #expect(renewed.page(blank.id).effectiveChatId == main.id)
  }

  @Test func aBotThatWasRemovedStartsOver() {
    var cache = cacheWith(main, side)
    cache.applyBotAnswer(botAt(5_000, main, side, blank))
    cache.apply(.botRemoved(botId: "bot-busy"))
    cache.push(botAt(4_000, main))
    #expect(cache.openIds == ["main"])
  }

  // MARK: - Archived or restored before the host answers

  @Test func aChatStaysArchivedFromTheTapOn() {
    var cache = cacheWith(main, side)
    cache.markBotChat(side.id, of: "bot-busy", archived: true)
    #expect(cache.openIds == ["main"])
    // Queued before the tap.
    cache.push(botAt(2_900, main, side, activeCount: 1))
    #expect(cache.openIds == ["main"])
    #expect(cache.bot.activeCount == 1)
    let archived = with(side) {
      $0.archived = true
      $0.updatedAt = 6_000
    }
    cache.settleBotChat(side.id, of: "bot-busy", archived: true, answer: botAt(6_000, main, archived))
    cache.push(botAt(2_950, main, side))
    #expect(cache.openIds == ["main"])
    // Restored on another device.
    cache.push(botAt(7_000, main, side))
    #expect(cache.openIds == ["main", "side"])
  }

  @Test func anArchiveThatFailsBringsBackThatChatAlone() {
    let third = chat("third", at: 2_500)
    var cache = cacheWith(main, side, third, blank)
    for id in [main.id, side.id, blank.id] { cache.markBotChat(id, of: "bot-busy", archived: true) }
    #expect(cache.openIds == ["third"])
    #expect(cache.bot.defaultChatId == "third")
    // Renamed on another device meanwhile.
    let renamed = with(third) {
      $0.title = "Renamed"
      $0.updatedAt = 4_000
    }
    cache.push(botAt(4_000, main, side, renamed, blank, activeCount: 2))
    #expect(cache.openIds == ["third"])
    cache.settleBotChat(main.id, of: "bot-busy", archived: true, answer: nil)
    #expect(cache.openIds == ["main", "third"])
    #expect(cache.bot.defaultChatId == main.id)
    cache.settleBotChat(blank.id, of: "bot-busy", archived: true, answer: nil)
    #expect(cache.openIds == ["main", "third", "blank"])
    cache.settleBotChat(side.id, of: "bot-busy", archived: true, answer: nil)
    #expect(cache.bot == botAt(4_000, main, side, renamed, blank, activeCount: 2))
  }

  @Test func aRestoreThatFailsArchivesThatChatAgain() {
    let archived = with(side) { $0.archived = true }
    var cache = cacheWith(main, archived)
    cache.markBotChat(side.id, of: "bot-busy", archived: false)
    cache.push(botAt(4_000, main, archived, activeCount: 2))
    #expect(cache.openIds == ["main", "side"])
    cache.settleBotChat(side.id, of: "bot-busy", archived: false, answer: nil)
    #expect(cache.bot == botAt(4_000, main, archived, activeCount: 2))
  }

  @Test func whatIsShownBeforeTheHostAnswersMakesNoStateOfItOlder() {
    var cache = cacheWith(main, side)
    let askedAt = cache.botChatsTaken
    cache.markBotChat(side.id, of: "bot-busy", archived: true)
    #expect(cache.botChatsTaken == askedAt)
    cache.settleBotChat(side.id, of: "bot-busy", archived: true, answer: nil)
    // The clock of the computer was set back.
    cache.push(botAt(1_500, main))
    #expect(cache.openIds == ["main"])
  }
}
