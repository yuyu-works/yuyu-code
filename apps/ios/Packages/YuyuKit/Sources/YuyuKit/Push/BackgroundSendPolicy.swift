import Foundation

/// Pure state-boundary rules for background send probes and Bot reply polling used by App Intents
/// and notification replies.
public enum BackgroundSendProbe {
  /// Returns `true` only when `error` is a host-level JSON-RPC refusal (such as `unknown_method`
  /// on an older host), proving the transport connected and the host answered. Transport, offline,
  /// timeout, and cancellation failures return `false`.
  public static func indicatesHostReached(_ error: any Error) -> Bool {
    guard let hostError = error as? HostRequestError else { return false }
    return !hostError.isConnectionLost && !PendingSend.mayHaveArrived(hostError)
  }

  /// Normalizes a failure that happened before any message left the device so callers never
  /// misreport an unsent message as "may have arrived".
  public static func preSendFailure(_ error: any Error) -> any Error {
    guard PendingSend.mayHaveArrived(error) else { return error }
    return HostRequestError(code: "offline", message: error.localizedDescription)
  }

  /// Returns `true` when `error` represents a host request timeout (`code == "timeout"`).
  public static func isTimeoutError(_ error: any Error) -> Bool {
    (error as? HostRequestError)?.code == "timeout"
  }
}

/// Cooperative, cancellation-safe reply poller for short-lived background Bot intents.
public enum BotReplyPoller {
  /// Outcome of one snapshot poll attempt.
  public enum Step: Equatable, Sendable {
    /// The Bot's turn is still running or its snapshot could not be read yet.
    case pending
    /// The Bot's turn ended with an optional plain-text reply.
    case finished(String?)
  }

  /// Polls until `deadline` or task cancellation, sleeping cooperatively between attempts so
  /// cancellation exits immediately without spinning.
  public static func poll(
    until deadline: ContinuousClock.Instant,
    interval: Duration = .seconds(1.5),
    now: @Sendable () -> ContinuousClock.Instant = { .now },
    sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    fetch: @Sendable () async -> Step
  ) async -> String? {
    while !Task.isCancelled {
      let remaining = deadline - now()
      guard remaining > .zero else { return nil }
      let delay = min(interval, remaining)
      do {
        try await sleep(delay)
      } catch {
        return nil
      }
      guard !Task.isCancelled else { return nil }
      switch await fetch() {
      case .finished(let reply):
        return reply
      case .pending:
        guard !Task.isCancelled else { return nil }
      }
    }
    return nil
  }

  /// Computes the reply-polling deadline bounded by both `answerWithin` and the remaining overall
  /// budget minus `safetyMargin` so polling exits cleanly before the outer timeout fires.
  public static func replyDeadline(
    now: ContinuousClock.Instant,
    answerWithin: Duration,
    overallDeadline: ContinuousClock.Instant,
    safetyMargin: Duration = .milliseconds(500)
  ) -> ContinuousClock.Instant {
    min(now + answerWithin, overallDeadline - safetyMargin)
  }

  /// Returns `true` when an outer timeout or non-caller cancellation fired after `sendBotMain`
  /// already confirmed delivery, so the intent should report success without a reply (`nil`)
  /// instead of an uncertain failure.
  public static func shouldReturnDeliveredWithoutReply(
    error: any Error,
    delivered: Bool,
    isTimedOut: Bool,
    isCallerCancelled: Bool
  ) -> Bool {
    guard delivered, !isCallerCancelled else { return false }
    if isTimedOut || BackgroundSendProbe.isTimeoutError(error) {
      return true
    }
    return error is CancellationError
  }
}
