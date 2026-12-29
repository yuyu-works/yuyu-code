import SwiftUI
import YuyuKit

/// Where the conversation a workflow started from is now. Only its computer's own answer says that
/// it is gone: one missing from the lists here was just not asked about yet.
enum WorkflowSource: Equatable {
  /// The workflow did not start from a conversation.
  case none
  /// An older host kept no record of where it started.
  case missing
  case checking
  case here(SessionSummary)
  case archived(SessionSummary)
  /// Its computer is not connected; the conversation as it was before that.
  case away(SessionSummary?)
  case deleted
  /// The computer was asked and could not say.
  case unknown

  var session: SessionSummary? {
    switch self {
    case .here(let session), .archived(let session): session
    case .away(let session): session
    case .none, .missing, .checking, .deleted, .unknown: nil
    }
  }

  /// What became of it, in place of its agent's mark.
  var icon: ImageResource? {
    switch self {
    case .missing: .unlink
    case .archived: .archive
    case .away: .wifiOff
    case .deleted: .trash
    case .unknown: .help
    case .none, .checking, .here: nil
    }
  }

  var name: String { session?.shownTitle ?? String(localized: "Original conversation", table: "Yuyu") }

  /// There is no conversation to go back to.
  var isLost: Bool { self == .deleted || self == .missing }
}

/// What a computer said of a conversation its lists here do not hold.
enum AskedSession: Equatable {
  case found(SessionSummary), gone, failed
}

extension HostModel {
  /// Where the conversation `task` started from is; `view` tells one that never had any from one
  /// whose host kept no record.
  func workflowSource(of task: TaskSummary, view: TaskView? = nil) -> WorkflowSource {
    let id = task.from?.sessionId ?? view?.from?.sessionId
    var known = id.flatMap { summary($0) }
    if known == nil, let id, case .found(let session) = askedSessions[id] { known = session }
    if isCutOff { return .away(known) }
    guard let id else {
      guard let view else { return .checking }
      return view.hasSourceRecord ? .none : .missing
    }
    if let known { return known.archivedAt != nil || isArchived(id) ? .archived(known) : .here(known) }
    return switch askedSessions[id] {
    case .gone: .deleted
    case .failed: .unknown
    case .found, nil: .checking
    }
  }

  /// The conversation to restore for `id` to be back: itself, or the one it hangs under, which took
  /// it along.
  func archivedRoot(of id: String) -> String? {
    var next: String? = id
    var seen: Set<String> = []
    while let at = next, seen.insert(at).inserted, let session = summary(at) {
      if session.archivedAt != nil { return at }
      next = session.parentId
    }
    if case .found(let session) = askedSessions[id], session.archivedAt != nil { return id }
    return nil
  }

  /// Asks the computer for a conversation the lists here do not hold.
  func askForSession(_ id: String) async {
    guard state.isConnected, summary(id) == nil else { return }
    do {
      askedSessions[id] = try await client.session(id).map(AskedSession.found) ?? .gone
    } catch {
      if !Task.isCancelled { askedSessions[id] = .failed }
    }
  }
}

extension AppModel {
  /// Back to the conversation a workflow started from, a Bot's in its chat: the page under this one
  /// when it is that, with its place and its draft as they were.
  func returnToSource(_ source: SessionSummary, on host: HostModel) {
    if source.origin == .botMain, let bot = source.bot {
      let home = resolveBotHomeHost(for: bot, on: host.id)
      let known = pairedBotHomeHost(home)?.bot(bot.botId)
      if let chat = known?.chat(forSessionId: source.id) {
        let route = AppRoute.botChat(BotChatRoute(hostId: home, botId: bot.botId, chatId: chat.id))
        let isBelow =
          isDirectlyBelowCurrent(route)
          || known?.defaultChat?.id == chat.id
            && isDirectlyBelowCurrent(.bot(BotRef(hostId: home, botId: bot.botId)))
        return isBelow ? goBack() : open(route)
      }
    }
    let ref = SessionRef(hostId: host.id, sessionId: source.id)
    if isDirectlyBelowCurrent(.session(ref)) { goBack() } else { open(ref) }
  }

  /// Opens New session with what a workflow made and a line about it, written but not sent.
  func carryOn(_ task: TaskSummary, _ outputs: [TaskDeliveryEntry.Deliverable], on host: HostModel) {
    var lines = [
      String(localized: "Use the results of “\(task.title)” to list what still needs checking.", table: "Yuyu")
    ]
    var documents: [NewSessionTarget.Document] = []
    for output in outputs {
      switch output {
      case .document(let id, _, let title): documents.append(.init(id: id, title: title))
      case .pullRequest(let url): lines.append(url)
      case .file(_, _, let path): lines.append(path)
      case .link(let title, _, let url): lines.append("\(title) \(url)")
      }
    }
    startNewSession(
      NewSessionTarget(
        hostId: host.id, projectPath: task.projectPath, draft: lines.joined(separator: "\n"), carried: documents))
  }
}

/// What is missing of the conversation a workflow started from, in words, with the one thing to do
/// about it.
struct WorkflowLack {
  enum Remedy { case restore, reconnect, carry, start, retry }

  let icon: ImageResource
  let title: String
  var detail: String?
  let remedy: Remedy

  /// Nil while the conversation is simply there.
  init?(_ source: WorkflowSource, task: TaskSummary, hasOutputs: Bool, computer: String) {
    switch source {
    case .none, .checking, .here:
      return nil
    case .archived:
      icon = .archive
      title = String(localized: "The original conversation is archived", table: "Yuyu")
      detail =
        task.endedEarly
        ? String(localized: "Nothing is lost. Restore it to keep chatting.", table: "Yuyu")
        : String(localized: "Nothing is lost. Restore it to keep chatting and to get the result there.", table: "Yuyu")
      remedy = .restore
    case .away:
      icon = .wifiOff
      title = String(localized: "\(computer) is offline", table: "Yuyu")
      detail =
        task.from == nil
        ? String(
          localized: "This is how it was when the computer disconnected. It goes on once it is back.", table: "Yuyu")
        : String(
          localized:
            "The conversation and the workflow are both on that computer. This is how they were when it disconnected; they go on once it is back.",
          table: "Yuyu")
      remedy = .reconnect
    case .deleted:
      icon = .trash
      title = String(localized: "The original conversation was deleted", table: "Yuyu")
      detail =
        hasOutputs
        ? String(
          localized:
            "It can’t be recovered, but everything the workflow made is still here. Take it into a new conversation.",
          table: "Yuyu")
        : String(localized: "It can’t be recovered, and this workflow made nothing.", table: "Yuyu")
      remedy = hasOutputs ? .carry : .start
    case .missing:
      icon = .unlink
      title = String(localized: "No record of where it started", table: "Yuyu")
      detail = String(
        localized:
          "This workflow is older than that record. A conversation with a similar name proves nothing, so none is guessed.",
        table: "Yuyu")
      remedy = hasOutputs ? .carry : .start
    case .unknown:
      icon = .help
      title = String(localized: "Couldn’t check the original conversation", table: "Yuyu")
      remedy = .retry
    }
  }
}

/// The button that does something about what is missing.
private struct WorkflowRemedyButton: View {
  let remedy: WorkflowLack.Remedy
  let busy: Bool
  let act: () -> Void
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    Button(action: act) {
      if busy, remedy == .reconnect {
        HStack(spacing: 7) {
          DotMatrix(size: 14, tint: Palette.ink3)
          Text("Connecting (bar)", tableName: "Yuyu")
        }
      } else {
        switch remedy {
        case .restore: Text("Restore", tableName: "Yuyu")
        case .reconnect: Text("Reconnect")
        case .carry:
          Text("Start a conversation with the results", tableName: "Yuyu")
            .lineLimit(type.isAccessibilitySize ? 3 : 1)
            .multilineTextAlignment(.center)
        case .start: Text("New session")
        case .retry: Text("Retry")
        }
      }
    }
    .disabled(busy)
  }
}

/// Over a workflow while its conversation is not simply there.
struct WorkflowNotice: View {
  let lack: WorkflowLack
  var busy = false
  let act: () -> Void

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Image(icon: lack.icon).font(Typography.icon(18)).foregroundStyle(Palette.warning).accessibilityHidden(true)
        Text(verbatim: lack.title).font(Typography.scaled(16, .semibold, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
          .lines(22, of: 16)
          .accessibilityAddTraits(.isHeader)
      }
      if let detail = lack.detail {
        Text(verbatim: detail).font(Typography.scaled(15, relativeTo: .subheadline)).foregroundStyle(Palette.ink2)
          .fixedSize(horizontal: false, vertical: true)
          .lines(22, of: 15)
          .padding(.top, 5)
      }
      WorkflowRemedyButton(remedy: lack.remedy, busy: busy, act: act)
        .buttonStyle(.secondary(pill: true))
        .padding(.top, 13)
    }
    .padding(EdgeInsets(top: 14, leading: 16, bottom: 16, trailing: 16))
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.warningTint, in: shape)
    .overlay(shape.strokeBorder(Palette.warning.opacity(0.16), lineWidth: 0.5))
  }
}

/// In place of a conversation that is gone: what became of it, and how to go on without it.
struct WorkflowLostSource: View {
  let lack: WorkflowLack
  var busy = false
  let act: () -> Void
  @Environment(\.dynamicTypeSize) private var type

  /// Each starts a line of its own, so that none breaks after a word or two of the next.
  private static func sentences(_ text: String) -> [String] {
    var out: [String] = []
    text.enumerateSubstrings(in: text.startIndex..., options: .bySentences) { part, _, _, _ in
      if let part = part?.trimmingCharacters(in: .whitespacesAndNewlines), !part.isEmpty { out.append(part) }
    }
    return out.isEmpty ? [text] : out
  }

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: 0) {
          WorkflowTile(side: 60) {
            Image(icon: lack.icon).font(Typography.icon(28)).foregroundStyle(Palette.ink2)
          }
          Text(verbatim: lack.title).font(Typography.scaled(20, .semibold, relativeTo: .title3))
            .foregroundStyle(Palette.ink)
            .lines(27, of: 20)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 20)
            .padding(.bottom, 8)
          if let detail = lack.detail {
            VStack(spacing: 0) {
              ForEach(Self.sentences(detail), id: \.self) { Text(verbatim: $0).lines(24, of: 15.5) }
            }
            .font(Typography.scaled(15.5, relativeTo: .callout))
            .foregroundStyle(Palette.ink2)
            .frame(maxWidth: type.isAccessibilitySize ? nil : 384)
            .accessibilityElement(children: .combine)
            .padding(.bottom, 22)
          }
          WorkflowRemedyButton(remedy: lack.remedy, busy: busy, act: act)
            .buttonStyle(.primary(.thread))
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 28)
        .padding(.bottom, 130)
        .frame(maxWidth: .infinity, minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
  }
}
