import YuyuKit
import SwiftUI

/// The user's answer on a Bot's delivery, the same from its card in the chat and from its task's
/// page. A discard takes the worktree and its branch along, so one that would lose work first
/// shows what, as Remove worktree does; when the worktree cannot be checked or comes from an older
/// host that cannot say what is lost, a plain confirmation asks before sending the discard.
@MainActor @Observable
final class BotDeliveryAnswer {
  /// The work the delivery is of.
  struct Work {
    var requestId: String
    var sessionId: String?
    var branch: String?
    var summary: String
  }

  /// A discard that waits for the user to see what it loses.
  var question: WorktreeQuestion?
  /// A discard that waits for plain confirmation when the host cannot report what would be lost.
  var confirmingDiscard = false
  private var pendingDiscard: (work: Work, host: HostModel)?
  var failure: String?
  private(set) var busy = false

  /// `target` is the computer the work is on; nil when this device has not paired it. A discard
  /// sends directly only when the host says nothing would be lost; otherwise it lists losses or
  /// asks for plain confirmation first.
  func send(_ action: BotDeliveryAction, on work: Work, host: HostModel, target: HostModel?) {
    guard !busy else { return }
    cancelPlainDiscard()
    busy = true
    Task {
      defer { busy = false }
      if action == .discard {
        let inspected = await Self.inspect(work.sessionId, on: target)
        switch BotDeliveryDiscardDecision.decide(inspected) {
        case .listLosses(let shown):
          if let target, let sessionId = work.sessionId {
            question = discard(work, session: sessionId, inspected: shown, host: host, target: target)
          } else {
            pendingDiscard = (work, host)
            confirmingDiscard = true
          }
          return
        case .confirmPlain:
          pendingDiscard = (work, host)
          confirmingDiscard = true
          return
        case .sendDirectly:
          break
        }
      }
      await deliver(action, on: work, host: host)
    }
  }

  /// Sends the pending discard after the user confirmed the plain alert.
  func confirmPlainDiscard() {
    guard !busy, let pending = pendingDiscard else { return }
    pendingDiscard = nil
    confirmingDiscard = false
    busy = true
    Task {
      defer { busy = false }
      await deliver(.discard, on: pending.work, host: pending.host)
    }
  }

  /// Dismisses the plain confirmation without sending anything.
  func cancelPlainDiscard() {
    pendingDiscard = nil
    confirmingDiscard = false
  }

  private func deliver(_ action: BotDeliveryAction, on work: Work, host: HostModel) async {
    do {
      _ = try await host.botDeliveryAction(requestId: work.requestId, action: action)
    } catch {
      failure = host.words(for: error)
    }
  }

  /// Reads what the worktree holds; nil when unpaired, disconnected, without a session, or unreadable.
  private static func inspect(_ sessionId: String?, on target: HostModel?) async -> WorktreeInspection? {
    guard let target, let sessionId, target.state.isConnected else { return nil }
    return try? await target.client.inspectWorktree(sessionId)
  }

  private func discard(
    _ work: Work, session: String, inspected: WorktreeInspection, host: HostModel, target: HostModel
  ) -> WorktreeQuestion {
    let worktree = target.summaries[session]?.worktree
    return WorktreeQuestion(
      title: Text("Discard \u{201C}\(work.summary)\u{201D}?"),
      note: Text("Its worktree and branch are deleted."),
      path: worktree?.path, branch: worktree?.branch ?? work.branch, base: worktree?.base,
      dropsBranch: true, confirm: Text("Discard"), host: target,
      removal: WorktreeRemoval(inspected: inspected, dropsBranch: true) {
        try await target.client.inspectWorktree(session)
      } remove: { shown in
        let request = try await host.botDeliveryAction(requestId: work.requestId, action: .discard, inspected: shown)
        // The answer is about the request; where the commits went is on its session.
        let left = request.delivery?.cleanedAt == nil ? nil : try? await target.client.session(session)
        return WorktreeRemoved(
          text: String(localized: "Discarded · worktree cleaned up"), saved: left?.worktree?.saved ?? [])
      }
    ) { _ in }
  }
}

extension View {
  /// Shows what a delivery's answer asks and why it failed. The question goes away when the
  /// delivery was settled elsewhere or the work session resumed.
  func deliveryAnswer(_ answer: BotDeliveryAnswer, delivery: BotDelivery?, workActive: Bool) -> some View {
    @Bindable var answer = answer
    let settled = delivery.map {
      $0.isMerged || $0.cleanedAt != nil || $0.choice == .discard || ($0.isPassed && (workActive || !$0.canActAfterChat))
    } ?? false
    return
      self
      .drawer(item: $answer.question) { WorktreeRemovalSheet(question: $0) }
      .alert(Text("Discard this change?", tableName: "Yuyu"), isPresented: $answer.confirmingDiscard) {
        Button("Discard", role: .destructive) { answer.confirmPlainDiscard() }
        Button("Cancel", role: .cancel) { answer.cancelPlainDiscard() }
      } message: {
        Text(
          "This deletes its worktree and local branch on the computer, with anything not committed or pushed. This can\u{2019}t be undone.",
          tableName: "Yuyu")
      }
      .failureAlert($answer.failure)
      .onChange(of: settled) { _, settled in
        guard settled else { return }
        answer.cancelPlainDiscard()
        if let removal = answer.question?.removal, !removal.removing, removal.removed == nil {
          answer.question = nil
        }
      }
  }
}
