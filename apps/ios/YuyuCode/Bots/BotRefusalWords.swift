import Foundation
import YuyuKit

// What a computer says about a Bot's work, which it words in English, in the user's language.

extension BotRefusal {
  var words: String {
    switch self {
    case .alreadyReassigned:
      String(localized: "This job was already reassigned.", table: "Yuyu")
    case .alreadyAssigned(let bot):
      String(localized: "“\(bot)” already has this job.", table: "Yuyu")
    case .sameTarget:
      String(localized: "This job is already running there.", table: "Yuyu")
    case .botPaused(let bot):
      String(localized: "“\(bot)” is paused. Resume it, then try again.", table: "Yuyu")
    case .botMoved(let bot):
      String(localized: "“\(bot)” moved to another computer.", table: "Yuyu")
    case .botPrivate(let bot):
      String(localized: "“\(bot)” is private and takes no work from here.", table: "Yuyu")
    case .handoffsOff(let bot):
      String(localized: "“\(bot)” doesn’t take work from other Bots.", table: "Yuyu")
    case .dailyLimit(let bot, let limit):
      String(localized: "“\(bot)” reached its daily limit (\(limit)).", table: "Yuyu")
    case .startFailed(let bot, let detail):
      if let detail = BotJobWords.failure(detail) {
        String(localized: "“\(bot)” couldn’t start this job: \(detail)", table: "Yuyu")
      } else {
        String(localized: "“\(bot)” couldn’t start this job.", table: "Yuyu")
      }
    case .botGone:
      String(localized: "Bot not found", table: "Yuyu")
    case .jobGone:
      String(localized: "This job is no longer there.", table: "Yuyu")
    case .computerOffline(let name):
      String(localized: "\(name) is offline. Try again once it’s back.", table: "Yuyu")
    case .computerUnreachable(let name):
      String(localized: "Couldn’t reach \(name). Check its connection, then try again.", table: "Yuyu")
    case .computerGone:
      String(localized: "That computer is no longer there.", table: "Yuyu")
    case .sourceOffline:
      String(localized: "Source computer is offline. You can open it once it reconnects.", table: "Yuyu")
    case .previousStillStopping:
      String(localized: "The last run is still stopping. Try again in a moment.", table: "Yuyu")
    case .notWaitingForComputer:
      String(localized: "This job is no longer waiting for its computer.", table: "Yuyu")
    case .statusChanged:
      String(localized: "This job’s status just changed. Check it, then try again.", table: "Yuyu")
    }
  }
}

enum BotJobWords {
  /// Why a job did not finish. Nil where the computer only says that it failed, expired or was
  /// cancelled, which the job's state shows already; an agent's own error keeps its words. `worded`
  /// is the text as the computer's code for it says it.
  static func failure(_ text: String?, worded: String? = nil) -> String? {
    guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
      BotJobEnding(text) == nil
    else { return nil }
    switch text {
    case "Failed.", "Session failed.", "The Bot’s turn failed.", "Reassigned by user.":
      return nil
    case "The work did not start.":
      return String(localized: "The work did not start.", table: "Yuyu")
    case "Work session closed before finishing.":
      return String(localized: "Its work chat closed before the job was done.", table: "Yuyu")
    case "Work session no longer exists.":
      return String(localized: "Its work chat is no longer there.", table: "Yuyu")
    case "Task was interrupted before its work session started.",
      "Host restarted before the Bot finished replying.":
      return String(localized: "The computer restarted before the job was done.", table: "Yuyu")
    case "Dispatched work records are no longer available.":
      return String(localized: "The record of this job is no longer there.", table: "Yuyu")
    case "Bot main conversation was reset before replying.":
      return String(localized: "Its chat was cleared before it answered.", table: "Yuyu")
    case "The target Bot no longer exists.":
      return String(localized: "Bot not found", table: "Yuyu")
    default:
      break
    }
    if let found = text.wholeMatch(of: #/No one answered within (\d+) hours\./#) {
      return String(localized: "No one answered within \(String(found.1)) hours.", table: "Yuyu")
    }
    if let found = text.wholeMatch(of: #/Stopped at the (\d+)-minute time limit\./#) {
      return String(localized: "It stopped at its \(String(found.1))-minute time limit.", table: "Yuyu")
    }
    if let found = text.wholeMatch(of: #/(.+) did not come back online within (\d+) hours\./#) {
      return String(localized: "\(String(found.1)) stayed offline", table: "Yuyu")
    }
    if let found = text.wholeMatch(of: #/The work it waited for \("(.+)"\) was not done\./#) {
      return String(localized: "The job it waited for, “\(String(found.1))”, wasn’t done.", table: "Yuyu")
    }
    return BotRefusal(message: text)?.words ?? worded ?? text
  }
}

extension HostModel {
  /// What went wrong with a Bot's work on this computer: a refusal in the user's language, else
  /// `FailureWords`.
  func botWords(for error: any Error) -> String? {
    if let refusal = (error as? HostRequestError).flatMap({ BotRefusal($0) }) { return refusal.words }
    return words(for: error)
  }
}
