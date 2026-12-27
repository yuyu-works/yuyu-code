import SwiftUI
import YuyuKit

/// How a step stands to someone reading, which an ended or an unseen workflow changes.
enum StepLook: Hashable {
  case done, now, waits, stuck
  /// At work when its computer went away.
  case unseen
  /// What the workflow stopped in the middle of.
  case cut
  case ahead

  init(_ step: TaskStepSummary, of task: TaskSummary, away: Bool) {
    switch (step.state, task.status) {
    case (.done, _): self = .done
    case (_, .dropped), (_, .cancelled):
      self = step.startedAt != nil && task.currentWorkflowStep?.id == step.id ? .cut : .ahead
    case (_, .done), (.waiting, _), (.notReached, _), (.unknown, _): self = .ahead
    case (.running, _): self = away ? .unseen : .now
    case (.needsYou, _): self = away ? .unseen : .waits
    case (.error, _): self = away ? .unseen : .stuck
    }
  }
}

/// Who does a step, as far as that is settled.
enum StepWho: Hashable {
  case you
  case agent(String)
  /// An agent chosen when it starts.
  case picked

  /// Nil while the workflow was not read, so nobody is named by guess.
  init?(_ step: TaskStepSummary, of view: TaskView?) {
    if let view, view.workflow.steps.first(where: { $0.id == step.id })?.by == .you {
      self = .you
      return
    }
    let chosen = view.flatMap { $0.stepOverrides[step.id] ?? $0.pins[step.id] ?? $0.lockedPick }
    if let id = view?.lastRound(of: step.id)?.by?.agentId ?? step.agentId ?? chosen?.agentId {
      self = .agent(id)
    } else if view != nil {
      self = .picked
    } else {
      return nil
    }
  }
}

extension TaskView {
  func lastRound(of stepId: String) -> RoundView? { rounds.last { $0.stepId == stepId } }
}

extension TaskSummary {
  /// Stopped or ended early, with steps it never came to.
  var endedEarly: Bool { status == .cancelled || status == .dropped }

  /// What the ring shows. While the computer is away, nothing is known to be at work.
  func ringStates(away: Bool = false) -> [StepState] {
    guard away else { return steps.map(\.state) }
    return steps.map { [.running, .needsYou, .error].contains($0.state) ? .waiting : $0.state }
  }
}

/// What a workflow says about itself where it meets its conversation: on the cards there, in Home
/// and on its own page, as the desktop says it.
enum WorkflowWords {
  /// The first line with words in it, without the Markdown that would open one.
  static func firstLine(_ text: String?) -> String? {
    for line in text?.split(whereSeparator: \.isNewline) ?? [] {
      let words = line.replacing(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/, with: "")
        .trimmingCharacters(in: .whitespaces)
      if !words.isEmpty { return VisibleText.singleLine(words) }
    }
    return nil
  }

  static func step(_ step: TaskStepSummary, of view: TaskView?) -> String {
    view.map { TaskWords.step($0, step.id) } ?? step.name
  }

  /// The step a workflow is at or stopped at, by name; its title when it has none yet.
  static func current(_ task: TaskSummary, of view: TaskView?) -> String {
    task.currentWorkflowStep.map { step($0, of: view) } ?? task.title
  }

  /// What a step at work does now: its plan's step, the name its agent gave it, or its last call.
  static func doing(_ step: TaskStepSummary, session: SessionSummary?) -> String? {
    firstLine(session?.plan?.current?.text) ?? firstLine(step.generatedTitle)
      ?? firstLine(session?.activity?.shownText)
  }

  /// The one line a step has for someone reading.
  static func line(
    _ step: TaskStepSummary, look: StepLook, of view: TaskView?, session: SessionSummary?
  ) -> String? {
    let purpose = view?.workflow.steps.first { $0.id == step.id }?.promptPreview
    switch look {
    case .done: return firstLine(view?.lastRound(of: step.id)?.note) ?? firstLine(step.generatedTitle) ?? purpose
    case .now: return doing(step, session: session) ?? purpose
    case .unseen:
      return doing(step, session: session).map {
        String(localized: "Before it went offline: \($0)", table: "Yuyu")
      } ?? purpose
    case .waits: return firstLine(step.question) ?? purpose
    case .stuck:
      return view?.lastRound(of: step.id)?.stuck.map {
        TaskWords.stuckTitle($0.reason, step: self.step(step, of: view))
      } ?? purpose
    case .cut: return firstLine(step.generatedTitle) ?? String(localized: "Stopped before it was done", table: "Yuyu")
    case .ahead: return nil
    }
  }

  /// What came out of the whole of it, as the last step that said something put it.
  static func conclusion(_ view: TaskView?) -> String? {
    firstLine(view?.rounds.last { $0.note?.noteValue != nil }?.note)
  }

  /// How a workflow that is over ended.
  static func ending(_ task: TaskSummary) -> String {
    switch task.status {
    case .done: String(localized: "All done", table: "Yuyu")
    case .dropped: String(localized: "Ended early", table: "Yuyu")
    default: String(localized: "Stopped at step \(task.at ?? 1)", table: "Yuyu")
    }
  }

  /// "38 min", "1 h 20 min".
  static func took(_ ms: Double) -> String {
    let seconds = Int(max(0, ms) / 1000)
    let (hours, minutes) = (seconds / 3600, seconds / 60 % 60)
    if seconds < 60 { return String(localized: "\(seconds) s") }
    if hours == 0 { return String(localized: "\(minutes) min") }
    return minutes == 0 ? String(localized: "\(hours) h") : String(localized: "\(hours) h \(minutes) min")
  }

  /// How long a step at work has been at it, which says little in its first minute.
  static func since(_ start: Double?, now: Date) -> String {
    let ms = start.map { now.timeIntervalSince1970 * 1000 - $0 } ?? 0
    return ms < 60_000 ? String(localized: "Just started", table: "Yuyu") : took(ms)
  }

  /// The time with its day: "Now", "Today 8:45", "Yesterday 13:52", "Dec 26, 8:45".
  static func moment(_ ms: Double, now: Date = .now) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    if now.timeIntervalSince(date) < 60 { return String(localized: "Now") }
    let time = date.formatted(date: .omitted, time: .shortened)
    if Calendar.current.isDateInToday(date) { return String(localized: "Today \(time)") }
    if Calendar.current.isDateInYesterday(date) { return String(localized: "Yesterday \(time)") }
    return date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
  }
}

/// The mark of who does a step: the agent's own, a person, or Auto's sparkle; gray for a step
/// that has not started.
struct StepWhoMark: View {
  let who: StepWho?
  var size: CGFloat = 17
  var faded = false

  var body: some View {
    Group {
      switch who {
      case .agent(let id): AgentMark(id, size: size)
      case .you: Image(icon: .user).font(Typography.icon(size)).foregroundStyle(Palette.iconInk)
      case .picked: Image(icon: .sparkles).font(Typography.icon(size)).foregroundStyle(Palette.violet)
      case nil: Color.clear.frame(width: size, height: size)
      }
    }
    .grayscale(faded ? 1 : 0)
    .opacity(faded ? 0.45 : 1)
    .accessibilityHidden(true)
  }
}
