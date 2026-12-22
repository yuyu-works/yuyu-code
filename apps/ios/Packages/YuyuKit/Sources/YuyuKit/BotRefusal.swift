import Foundation

/// Why a computer refused something about a Bot's work. Computers word it in English; a newer one
/// also gives a `reason` and what it names, which is surer than its words.
public enum BotRefusal: Hashable, Sendable {
  case alreadyReassigned
  case alreadyAssigned(bot: String)
  case sameTarget
  case botPaused(String)
  case botMoved(String)
  case botPrivate(String)
  case handoffsOff(String)
  case dailyLimit(bot: String, limit: String)
  /// The Bot took the job, but its work never started; `detail` is why, in the computer's words.
  case startFailed(bot: String, detail: String?)
  case botGone
  case jobGone
  case computerOffline(String)
  case computerUnreachable(String)
  case computerGone
  /// The computer a file or an artifact is on is offline.
  case sourceOffline
  case previousStillStopping
  case notWaitingForComputer
  case statusChanged

  public init?(_ error: HostRequestError) {
    // The channel's own error, about the computer this device talks to.
    if error.code == "offline" { return nil }
    if error.code == "host_offline" {
      self = .sourceOffline
      return
    }
    switch (error.reason, error.params["bot"]) {
    case ("already_reassigned", _): self = .alreadyReassigned
    case ("same_target", _): self = .sameTarget
    case ("already_assigned", let bot?): self = .alreadyAssigned(bot: bot)
    case ("bot_paused", let bot?): self = .botPaused(bot)
    case ("bot_relocated", let bot?): self = .botMoved(bot)
    case ("bot_private", let bot?): self = .botPrivate(bot)
    case ("handoffs_disabled", let bot?): self = .handoffsOff(bot)
    default:
      guard let refusal = Self(message: error.message) else { return nil }
      self = refusal
    }
  }

  /// Reads the sentence a computer refuses with, for the refusals that carry nothing else.
  public init?(message: String) {
    let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
    if let found = text.wholeMatch(of: #/Bot "(.+)" is paused(?:\.|\. .+)?/#) {
      self = .botPaused(String(found.1))
    } else if let found = text.wholeMatch(of: #/Bot "(.+)" reached its daily dispatch limit \((\d+)\)\.?/#) {
      self = .dailyLimit(bot: String(found.1), limit: String(found.2))
    } else if let found = text.wholeMatch(of: #/Bot "(.+)" moved to another computer(?: .+)?\.?/#) {
      self = .botMoved(String(found.1))
    } else if let found = text.wholeMatch(of: #/This job (?:is|was) already (?:assigned to|owned by) "(.+)"\.?/#) {
      self = .alreadyAssigned(bot: String(found.1))
    } else if text.wholeMatch(of: #/This work request is already running on that target\.?/#) != nil {
      self = .sameTarget
    } else if text.wholeMatch(of: #/This (?:work request|handoff) was already reassigned(?: or superseded)?\.?/#) != nil
    {
      self = .alreadyReassigned
    } else if text.wholeMatch(of: #/The previous work session has not stopped yet\.?/#) != nil {
      self = .previousStillStopping
    } else if text.wholeMatch(of: #/Request \S+ is not waiting for its computer\.?/#) != nil {
      self = .notWaitingForComputer
    } else if text.wholeMatch(of: #/Request \S+ is in status \S+/#) != nil {
      self = .statusChanged
    } else if text.wholeMatch(of: #/Bot (?:request|handoff) \S+ not found\.?/#) != nil {
      self = .jobGone
    } else if text.wholeMatch(of: #/Bot \S+ not found\.?/#) != nil {
      self = .botGone
    } else if text.wholeMatch(of: #/Computer .+ not found\.?/#) != nil {
      self = .computerGone
    } else if let found = text.wholeMatch(of: #/Could not check work session on (.+?)(?:: .*|\.)?/#) {
      self = .computerUnreachable(String(found.1))
    } else if let found = text.wholeMatch(of: #/(.+?) could not start the work: (.+)/#) {
      self = .startFailed(bot: String(found.1), detail: String(found.2))
    } else if let found = text.wholeMatch(of: #/(.+?) is (?:still )?offline\.?/#) {
      self = .computerOffline(String(found.1))
    } else {
      return nil
    }
  }
}
