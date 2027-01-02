import SwiftUI
import YuyuKit

/// What a workflow's page says of one of its steps, as a card and as a node of its chart.
struct WorkflowStepRow: Identifiable, Hashable {
  enum Output: Hashable {
    /// The document a round handed in.
    case document(round: String, title: String)
    /// What stands in the workflow's own worktree.
    case changes
  }

  /// What a tap on it does.
  enum Tap { case unfold, pick }

  let id: String
  let name: String
  let who: StepWho?
  let look: StepLook
  /// Who does it, in words.
  var agent: String?
  var round = 1
  var line: String?
  var startedAt: Double?
  var endedAt: Double?
  var output: Output?
  var tap: Tap?
}

extension WorkflowStepRow {
  /// `changed` says the workflow's own worktree holds changes, which are of the last step that
  /// writes them.
  init(
    _ step: TaskStepSummary, of task: TaskSummary, view: TaskView?, host: HostModel, away: Bool, changed: Bool
  ) {
    let last = view?.lastRound(of: step.id)
    id = step.id
    name = WorkflowWords.step(step, of: view)
    who = StepWho(step, of: view)
    look = StepLook(step, of: task, away: away)
    agent =
      switch who {
      case .you: String(localized: "You")
      case .agent(let id): host.agentName(id)
      case .picked: String(localized: "Agent picked for it", table: "Yuyu")
      case nil: nil
      }
    round = step.rounds
    let sessionSummary: SessionSummary? = step.sessionId.flatMap { id in
      let other = view?.otherHost(of: id) ?? task.otherHost(of: id) ?? step.hostId
      let target: HostModel? =
        if let app = host.app {
          app.stepHost(otherHostId: other, from: host)
        } else {
          other == nil || other == host.id ? host : nil
        }
      return target?.summary(id)
    }
    line =
      look == .now && last?.state == .picking
      ? String(localized: "Picking who's next")
      : WorkflowWords.line(step, look: look, of: view, session: sessionSummary)
    startedAt = step.startedAt
    endedAt = step.endedAt
    if let last, let document = last.document {
      output = .document(round: last.id, title: document.title)
    } else if changed, view?.lastWriter == step.id {
      output = .changes
    }
    if look == .ahead {
      let agents = view?.workflow.steps.contains { $0.id == step.id && $0.by == .agent } == true
      tap = task.status == .running && !away && agents ? .pick : nil
    } else {
      tap = view == nil ? nil : .unfold
    }
  }
}

extension TaskView {
  /// The last step that came to work whose hand-in is its changes to the files.
  fileprivate var lastWriter: String? {
    workflow.steps.last { step in
      step.by == .agent && step.handIn != .document && step.reviewOf.isEmpty && lastRound(of: step.id) != nil
    }?.id
  }
}

/// How a step stands, at the end of its card: how long it took or has been at it, or what holds it.
struct WorkflowStepEnd: View {
  let row: WorkflowStepRow
  /// This device's time on the host's clock.
  var clock: (Date) -> Date = { $0 }

  var body: some View {
    switch row.look {
    case .done:
      if let start = row.startedAt, let end = row.endedAt { Text(verbatim: WorkflowWords.took(end - start)) }
    case .now:
      HStack(spacing: 7) {
        DotMatrix(size: 13)
        TimelineView(.periodic(from: .now, by: 30)) { context in
          Text(verbatim: WorkflowWords.since(row.startedAt, now: clock(context.date)))
        }
      }
      .foregroundStyle(Palette.ink)
    case .waits: Text("Needs you").foregroundStyle(Palette.att)
    case .stuck: Text("Stuck").foregroundStyle(Palette.danger)
    case .unseen: Text("Progress unknown", tableName: "Yuyu")
    case .cut: Text("Stopped here", tableName: "Yuyu")
    case .ahead: Text("Not started yet", tableName: "Yuyu")
    }
  }
}

/// A step of a workflow on its page: who does it and how it stands, what it said in a line and what
/// it made. A tap unfolds it; one that has not started is a line, and a tap chooses who does it.
struct WorkflowStepCard<Details: View>: View {
  let row: WorkflowStepRow
  var unfolded = false
  var clock: (Date) -> Date = { $0 }
  let tap: () -> Void
  let open: (WorkflowStepRow.Output) -> Void
  @ViewBuilder let details: Details
  @Environment(\.dynamicTypeSize) private var type

  private var ahead: Bool { row.look == .ahead }

  var body: some View {
    let foot = CGFloat(ahead ? 12 : 14)
    let more = unfolded || row.output != nil
    VStack(alignment: .leading, spacing: 0) {
      let words =
        words
        .padding(EdgeInsets(top: ahead ? 12 : 13, leading: 16, bottom: more ? 0 : foot, trailing: 16))
        .frame(maxWidth: .infinity, alignment: .leading)
      Group {
        if row.tap == nil {
          words
        } else {
          Button(action: tap) { words.contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityHint(hint)
        }
      }
      .accessibilityElement(children: .combine)
      if more {
        VStack(alignment: .leading, spacing: 0) {
          if unfolded { details }
          if let output = row.output { made(output).padding(.top, 12) }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, foot)
      }
    }
    .hairlineCard(radius: 20)
  }

  private var hint: Text {
    switch row.tap {
    case .unfold: unfolded ? Text("Show less") : Text("Shows more of this step", tableName: "Yuyu")
    case .pick: Text("Chooses who does it")
    case nil: Text(verbatim: "")
    }
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 5) {
      if type.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 4) {
          title
          end
        }
      } else {
        HStack(spacing: 8) {
          title
          Spacer(minLength: 0)
          end
        }
      }
      if let line = row.line {
        Text(verbatim: line)
          .threadFont(15.5, relativeTo: .callout)
          .foregroundStyle(Palette.ink)
          .lineLimit(unfolded ? nil : 4)
          .fixedSize(horizontal: false, vertical: true)
          .lines(23, of: 15.5)
      }
    }
  }

  private var title: some View {
    HStack(spacing: 8) {
      StepWhoMark(who: row.who, faded: ahead)
      Text(verbatim: row.name)
        .threadFont(16, ahead ? .medium : .semibold, relativeTo: .callout)
        .foregroundStyle(ahead ? Palette.ink3 : Palette.ink)
        .lines(21, of: 16)
        .layoutPriority(1)
      if let words = under {
        Text(verbatim: words).threadFont(13.5, relativeTo: .footnote).foregroundStyle(Palette.ink3)
      }
    }
    .lineLimit(1)
  }

  /// Its agent, and which time this is when it was sent back.
  private var under: String? {
    let round = row.round > 1 ? String(localized: "Round \(row.round)") : nil
    let words = [row.agent, round].compactMap(\.self)
    return words.isEmpty ? nil : words.joined(separator: " \u{00B7} ")
  }

  private var end: some View {
    WorkflowStepEnd(row: row, clock: clock)
      .threadFont(13.5, relativeTo: .footnote)
      .foregroundStyle(Palette.ink3)
      .monospacedDigit()
      .lineLimit(1)
      .fixedSize()
  }

  private func made(_ output: WorkflowStepRow.Output) -> some View {
    Button {
      open(output)
    } label: {
      HStack(spacing: 9) {
        Group {
          switch output {
          case .document: Image(icon: .doc)
          case .changes: Image(icon: .sourceCode)
          }
        }
        .font(Typography.icon(18))
        .foregroundStyle(Palette.ink2)
        Group {
          switch output {
          case .document(_, let title): Text(verbatim: title)
          case .changes:
            row.look == .done
              ? Text("Code changes", tableName: "Yuyu") : Text("Changes so far", tableName: "Yuyu")
          }
        }
        .threadFont(15, .medium, relativeTo: .subheadline)
        .foregroundStyle(Palette.ink)
        .lineLimit(type.isAccessibilitySize ? 3 : 1)
        .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        Image(icon: .chevronRight).font(Typography.icon(13)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      }
      .padding(.horizontal, 13)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(WorkflowStepOutputStyle())
  }
}

private struct WorkflowStepOutputStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    configuration.label.background(configuration.isPressed ? Palette.selected : Palette.subtle, in: shape)
  }
}

// MARK: Unfolded

/// What a step did, as an unfolded card lists it.
struct WorkflowStepFacts {
  struct Work: Identifiable {
    let icon: ImageResource
    let text: String
    var added = 0
    var removed = 0
    var id: String { text }
  }

  /// A round before the last one.
  struct Round: Identifiable {
    let id: String
    let n: Int
    let outcome: String?
    let took: String?
    let session: String?
  }

  var work: [Work] = []
  var rounds: [Round] = []
  /// What the person told it.
  var said: [String] = []
  var session: String?
}

extension WorkflowStepFacts {
  /// Counts what a step's session did. Without its earlier part a count would be wrong, so there
  /// is none.
  mutating func count(_ session: SessionModel) {
    guard session.session != nil, session.cachedAt == nil else { return }
    var kinds: [(kind: ToolEntry.Kind, tools: [ToolEntry])] = []
    for entry in session.entries {
      switch entry {
      case .user(let message) where message.kettu != true && message.approval != true && message.from == nil:
        let text = message.content.compactMap { if case .text(let text) = $0 { text } else { nil } }
          .joined(separator: "\n")
        if let text = text.noteValue { said.append(text) }
      case .tool(let tool) where !tool.isActive && tool.status != .failed:
        let kind: ToolEntry.Kind = tool.changesFiles ? .edit : tool.kind
        guard [.read, .search, .fetch, .edit, .execute].contains(kind) else { continue }
        if let at = kinds.firstIndex(where: { $0.kind == kind }) {
          kinds[at].tools.append(tool)
        } else {
          kinds.append((kind, [tool]))
        }
      default: break
      }
    }
    guard session.older == nil else { return }
    work = kinds.map { kind, tools in
      var files: Set<String> = []
      // A file read or changed twice is one file.
      let counted = [.read, .edit].contains(kind) ? tools.filter { files.insert($0.path ?? $0.id).inserted } : tools
      let lines = kind == .edit ? tools.map(\.diffCounts) : []
      return Work(
        icon: tools[0].kindIcon,
        text: WorkSummary.capitalized(WorkSummary.parts(counted, memory: []).done),
        added: lines.reduce(0) { $0 + $1.added }, removed: lines.reduce(0) { $0 + $1.removed })
    }
  }
}

struct WorkflowStepFactsFace: View {
  let facts: WorkflowStepFacts
  let openSession: (String) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !facts.work.isEmpty || !facts.rounds.isEmpty {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(facts.work, content: work)
          ForEach(facts.rounds, content: round)
        }
        .padding(.top, 9)
      }
      ForEach(Array(facts.said.enumerated()), id: \.offset) { _, words in
        Text(TaskText.inline(words))
          .threadFont(15, relativeTo: .subheadline)
          .foregroundStyle(Palette.ink)
          .lines(22, of: 15)
          .padding(.horizontal, 13)
          .padding(.vertical, 7)
          .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
          .textSelection(.enabled)
          .padding(.leading, 40)
          .frame(maxWidth: .infinity, alignment: .trailing)
          .padding(.top, 9)
      }
      if let session = facts.session {
        Button {
          openSession(session)
        } label: {
          WorkflowGoLabel(title: Text("See this step’s conversation", tableName: "Yuyu"))
        }
        .buttonStyle(WorkflowTextButtonStyle())
        .padding(.top, 2)
        .padding(.bottom, -8)
      }
    }
  }

  private func work(_ work: WorkflowStepFacts.Work) -> some View {
    HStack(spacing: 9) {
      Image(icon: work.icon).font(Typography.icon(16)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
      Text(verbatim: work.text)
      if work.added + work.removed > 0 {
        HStack(spacing: 8) {
          Text(verbatim: "+\(work.added)").foregroundStyle(Palette.ok)
          Text(verbatim: "\u{2212}\(work.removed)").foregroundStyle(Palette.dangerStrong)
        }
        .threadFont(14, relativeTo: .footnote)
        .fixedSize()
      }
    }
    .threadFont(14.5, relativeTo: .subheadline)
    .foregroundStyle(Palette.ink2)
    .monospacedDigit()
    .frame(minHeight: 28)
  }

  @ViewBuilder private func round(_ round: WorkflowStepFacts.Round) -> some View {
    let words = HStack(spacing: 9) {
      Image(icon: .history).font(Typography.icon(16)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
      Text(
        verbatim: [String(localized: "Round \(round.n)"), round.outcome, round.took].compactMap(\.self)
          .joined(separator: " \u{00B7} ")
      )
      .lineLimit(1)
      if round.session != nil {
        Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint)
          .accessibilityHidden(true)
      }
    }
    .threadFont(14.5, relativeTo: .subheadline)
    .foregroundStyle(Palette.ink2)
    .monospacedDigit()
    .frame(minHeight: 28)
    if let session = round.session {
      Button {
        openSession(session)
      } label: {
        words.contentShape(Rectangle().inset(by: -4))
      }
      .buttonStyle(.plain)
    } else {
      words.accessibilityElement(children: .combine)
    }
  }
}

/// The unfolded part of a step's card, read from the step's session while it shows.
struct WorkflowStepDetails: View {
  let row: WorkflowStepRow
  let view: TaskView
  let host: HostModel
  let openSession: (String) -> Void
  @Environment(AppModel.self) private var app
  @State private var screen = UUID()
  @State private var watchedHost: HostModel?

  /// The conversation the workflow came from does a step of some; that one is no step's own.
  private var sessionId: String? {
    let id = view.lastRound(of: row.id)?.sessionId ?? view.summary.steps.first { $0.id == row.id }?.sessionId
    return id == view.from?.sessionId ? nil : id
  }

  private var sessionHost: HostModel? {
    guard let sessionId else { return nil }
    return app.stepHost(for: sessionId, in: view, summary: view.summary, from: host)
  }

  var body: some View {
    let target = sessionHost
    WorkflowStepFactsFace(facts: facts(on: target), openSession: openSession)
      .task(id: "\(target?.id ?? "")/\(sessionId ?? "")/\(target?.state.isConnected == true)") {
        if let previous = watchedHost, previous !== target {
          previous.screens.disappear(screen)
          watchedHost = nil
        }
        guard let sessionId, let target, target.state.isConnected else { return }
        watchedHost = target
        target.screens.appear(screen, sessionId: sessionId)
        await target.session(sessionId).load()
      }
      .onDisappear {
        (watchedHost ?? sessionHost)?.screens.disappear(screen)
        watchedHost = nil
      }
  }

  private func facts(on sessionHost: HostModel?) -> WorkflowStepFacts {
    var facts = WorkflowStepFacts()
    let rounds = view.rounds.filter { $0.stepId == row.id }
    facts.rounds = rounds.dropLast().map { round in
      let back = view.rounds.contains { $0.sentBack?.roundId == round.id }
      return WorkflowStepFacts.Round(
        id: round.id, n: round.n,
        outcome: back
          ? String(localized: "Sent back") : round.outcome.map { TaskWords.outcome(view, row.id, $0) },
        took: round.startedAt.flatMap { start in round.endedAt.map { WorkflowWords.took($0 - start) } },
        session: round.sessionId)
    }
    // What was said between two steps goes with the one that began after it.
    let start = rounds.first?.startedAt ?? .infinity
    let since = view.rounds.compactMap(\.endedAt).filter { $0 <= start }.max() ?? 0
    let end = rounds.last?.endedAt ?? .infinity
    facts.said = rounds.compactMap { $0.sentBack?.by == "person" ? $0.sentBack?.note?.noteValue : nil }
    facts.said += view.notes.filter { $0.at >= since && $0.at <= end }.map(\.text)
    facts.session = sessionId
    if let sessionId, let sessionHost { facts.count(sessionHost.session(sessionId)) }
    return facts
  }
}
