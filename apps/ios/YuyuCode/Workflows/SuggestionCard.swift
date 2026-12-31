import SwiftUI
import YuyuHighlight
import YuyuKit

// An agent's workflow card in its session, as the host keeps it: what it plans, what it needs, its
// answers and Start's progress; once started, how that workflow stands; otherwise one line.

/// The words a card's parts share.
enum SuggestionText {
  static func name(_ card: YuyuKit.WorkflowSuggestion) -> String {
    card.workflow.text(locale: WorkflowLocale.code).name
  }

  static func steps(_ card: YuyuKit.WorkflowSuggestion) -> String {
    Inflected.text("^[\(card.workflow.steps.count) step](inflect: true)")
  }

  /// "6 steps, you see Design and Plan, another agent does Code review".
  static func summary(_ card: YuyuKit.WorkflowSuggestion) -> String {
    let steps = card.workflow.steps
    let named = { (list: [WorkflowStep]) in TaskWords.list(list.map { card.workflow.shownName($0.id) }) }
    if card.purpose == .save {
      return Inflected.text("^[\(steps.count) step](inflect: true), kept with yours for agents to suggest when it fits")
    }
    let seen = steps.filter { $0.by == .agent && $0.youReview }
    let yours = steps.filter { $0.by == .you }
    let reviews = steps.filter { !$0.reviewOf.isEmpty }
    let parts = [
      Self.steps(card),
      seen.isEmpty ? nil : String(localized: "you see \(named(seen))"),
      yours.isEmpty ? nil : String(localized: "you do \(named(yours))"),
      reviews.isEmpty ? nil : String(localized: "another agent does \(named(reviews))"),
    ]
    return parts.compactMap(\.self).joined(separator: String(localized: ", ", comment: "Joins a card's facts"))
  }

  /// Where the workflow comes from, in full.
  static func source(_ card: YuyuKit.WorkflowSuggestion, agent: String) -> String {
    let name = name(card)
    if card.purpose == .save { return String(localized: "Saved as your workflow “\(name)”") }
    switch card.source {
    case .library: return String(localized: "Your “\(name)” workflow")
    case .marketplace(_, _, let handle, _, _, _):
      return card.approves
        ? String(localized: "The “\(name)” workflow from the Marketplace (@\(handle)), added when it starts")
        : String(localized: "The “\(name)” workflow from the Marketplace (@\(handle))")
    case .draft, .unknown: return String(localized: "Written by \(agent) for this task alone")
    }
  }

  /// What the agents may do, where and with which tools.
  static func may(_ card: YuyuKit.WorkflowSuggestion) -> String {
    let where_ =
      card.facts.worktree == false
      ? String(localized: "Change files and run commands in the project folder")
      : String(localized: "Change files and run commands in a new worktree")
    let tools = card.tools.map(\.title)
    return tools.isEmpty ? where_ : String(localized: "\(where_), and use \(TaskWords.list(tools))")
  }

  /// "40 min": five minutes under an hour, a quarter of one above.
  static func time(_ ms: Double) -> String {
    let minutes = ms / 60_000
    let step = minutes < 60 ? 5.0 : 15.0
    return WorkflowWords.took(max(step, (minutes / step).rounded() * step) * 60_000)
  }

  /// What starting it means for this conversation, with how long it took before.
  static func starts(_ card: YuyuKit.WorkflowSuggestion) -> Text {
    guard let past = card.facts.pastMs else {
      return Text(
        "It runs on its own. This conversation stays here, and you can keep chatting any time.", tableName: "Yuyu")
    }
    return Text(
      "It runs on its own and takes about \(time(past)). This conversation stays here, and you can keep chatting any time.",
      tableName: "Yuyu")
  }

  /// What the answer approves with it.
  static func approval(_ card: YuyuKit.WorkflowSuggestion) -> Text? {
    if card.purpose == .save { return Text("Saving approves this version") }
    guard card.approves else { return nil }
    if case .draft = card.source { return Text("Starting approves this workflow") }
    return Text("Starting approves this version")
  }

  static func progress(_ item: YuyuKit.WorkflowSuggestion.Progress.Item) -> String? {
    switch item {
    case .connected(_, let title): String(localized: "\(title) connected")
    case .add(let name, _): String(localized: "Add the “\(name)” workflow")
    case .install(_, let tool, let title):
      tool == "skill" ? String(localized: "Install skill \(title)") : String(localized: "Install MCP server \(title)")
    case .start(let step): String(localized: "Start the first step, “\(step)”")
    case .unknown: nil
    }
  }
}

extension YuyuKit.WorkflowSuggestion.Answer {
  var isStarting: Bool { if case .starting = self { true } else { false } }
  var isFailed: Bool { if case .failed = self { true } else { false } }
  var isWaiting: Bool { self == .waiting }
}

// MARK: In the thread

/// The card in the thread: what it plans, who does each step, what it needs and its answers, the rest
/// behind the button at its corner; Start's progress while it starts.
struct SuggestionCard: View {
  let tool: ToolEntry
  let card: YuyuKit.WorkflowSuggestion
  let model: SessionModel
  let cards: SuggestionCards
  @Environment(AppModel.self) private var app
  @State private var details = false
  @State private var reconsidering = false

  private var host: HostModel { model.host }
  private var agent: String { host.harnessName(card.agentId) }
  private var save: Bool { card.purpose == .save }

  var body: some View {
    Group {
      switch card.answer {
      case .started(let taskId, _):
        if host.tasks[taskId]?.from?.sessionId == model.id {
          WorkflowReturnCard(model: model, taskId: taskId, card: card)
        } else {
          started(taskId)
        }
      case .declined: declined
      case .saved(let workflowId):
        answered(
          icon: .checkCircle, tint: Palette.success, Text("Saved as your workflow “\(SuggestionText.name(card))”"),
          action: Text("Open")
        ) {
          app.open(.workflow(hostId: host.id, workflowId: workflowId))
        }
      case .notSaved:
        answered(icon: .flow, Text("Did not save “\(SuggestionText.name(card))”"))
      case .revoked(let by, _, _):
        let name = SuggestionText.name(card)
        answered(icon: .flow, by == "agent" ? Text("Revoked by agent · \(name)") : Text("Revoked · \(name)"))
      case .superseded:
        answered(icon: .flow, Text("Superseded · Newer plan · \(SuggestionText.name(card))"))
      case .waiting, .starting, .failed:
        if card.purpose == .unknown {
          WorkLine(steps: [.tool(tool)], model: model)
        } else {
          pending
        }
      case .unknown:
        WorkLine(steps: [.tool(tool)], model: model)
      }
    }
    .drawer(isPresented: $details) {
      SuggestionDetails(card: card, model: model)
    }
  }

  // MARK: Waiting, starting or stopped

  private var pending: some View {
    WorkflowCard(
      save ? Text("Save a new workflow “\(SuggestionText.name(card))”") : Text("I plan to do it like this"),
      detail: Text(verbatim: SuggestionText.summary(card)), lines: 2
    ) {
      Image(icon: .flow).font(Typography.icon(18)).foregroundStyle(Palette.ink)
    } end: {
      more
    } content: {
      WorkflowSteps(workflow: card.workflow, agentId: card.agentId).padding(.top, 13)
      if !save {
        SuggestionText.starts(card)
          .threadFont(15.5, relativeTo: .callout)
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
          .lines(23, of: 15.5)
          .padding(.top, 11)
      }
      switch card.answer {
      case .starting(let items), .failed(let items): SuggestionProgress(items: items)
      default: if !save { tools }
      }
      SuggestionAnswers(card: card, model: model, cards: cards).padding(.top, 14)
    }
    .yuyuProtectedSurface()
    .task(id: needsMcpKeys) {
      if needsMcpKeys { await MarketplaceModel.of(host).followKeys() }
    }
    .task(
      id: card.answer.isWaiting && !save && !card.tools.isEmpty
        ? "\(card.id)/\(host.state.isConnected)" : nil
    ) {
      guard card.answer.isWaiting, !save, !card.tools.isEmpty, host.state.isConnected else { return }
      await cards.ensureToolsLoaded(for: card)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("Workflow suggestion"))
  }

  private var more: some View {
    PopButton(items: { moreItems }) {
      Image(icon: .more).font(Typography.icon(18)).foregroundStyle(Palette.ink3)
        .frame(width: 30, height: 30)
        .contentShape(Rectangle().inset(by: -7))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text("More"))
  }

  private var moreItems: [PopItem] {
    var items: [PopItem] = [.row(String(localized: "Details"), icon: .info) { details = true }]
    guard card.purpose == .start, card.answer.isWaiting else { return items }
    items.append(
      // The card keeps waiting while the user tells the agent what to change.
      .row(String(localized: "Change it", table: "Yuyu"), icon: .edit) { model.focusComposer = true })
    items.append(
      .row(String(localized: "Another way"), icon: .flow, disabled: !host.state.isConnected) { reply(.another) })
    return items
  }

  private func reply(_ reply: YuyuKit.WorkflowSuggestion.Reply) {
    if reply == .reconsider {
      guard !reconsidering else { return }
      reconsidering = true
    }
    Task {
      defer { if reply == .reconsider { reconsidering = false } }
      do {
        try await cards.answer(card, reply, session: model.session)
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  /// The tools it needs that are not yet kept and on, with what each still needs.
  private var needsMcpKeys: Bool {
    card.answer.isWaiting && !save && card.tools.contains { $0.kind == "mcp" }
  }

  @ViewBuilder private var tools: some View {
    ForEach(card.tools, id: \.ref) { tool in
      let state = cards.state(of: tool)
      if state != .ready { toolRow(tool, state: state) }
    }
  }

  private func toolRow(_ tool: YuyuKit.WorkflowSuggestion.Tool, state: SuggestedToolState) -> some View {
    HStack(spacing: 9) {
      toolMark(tool)
      Text(verbatim: tool.title).fontWeight(.medium).foregroundStyle(Palette.threadInk).lineLimit(1)
        .layoutPriority(1)
      KindTag(tool.kind == "skill" ? Text("Skill") : Text(verbatim: "MCP"))
      Spacer(minLength: 6)
      Group {
        switch state {
        case .connected:
          HStack(spacing: 4) {
            Image(icon: .check).font(Typography.icon(13))
            Text("Connected")
          }
          .foregroundStyle(Palette.success)
        case .signIn:
          Button("Sign in first") { app.open(.marketplace(hostId: host.id, tab: .installed)) }
            .buttonStyle(.plain).foregroundStyle(Palette.warning)
        case .keys:
          Button("Needs keys") { app.open(.marketplace(hostId: host.id, tab: .installed)) }
            .buttonStyle(.plain).foregroundStyle(Palette.warning)
        case .unchecked:
          Text("Not checked yet").foregroundStyle(Palette.ink3)
        case .atStart:
          Text("Installed at start").foregroundStyle(Palette.ink3)
        case .ready:
          EmptyView()
        }
      }
      .threadFont(13, relativeTo: .footnote)
      .fixedSize()
    }
    .threadFont(14.5, relativeTo: .subheadline)
    .padding(.top, 11)
    .frame(minHeight: 28 + 11)
    .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
    .padding(.top, 11)
  }

  @ViewBuilder private func toolMark(_ tool: YuyuKit.WorkflowSuggestion.Tool) -> some View {
    if let server = tool.server {
      MarketTile(art: .of(.server(server))).scaleEffect(28 / 32).frame(width: 28, height: 28)
    } else {
      Tile(icon: tool.kind == "skill" ? .sparkles : .mcp, size: .small, white: true)
    }
  }

  // MARK: Answered

  /// Once its task started: the title, which workflow, and Open task.
  private func started(_ taskId: String) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Image(icon: .checkCircle).font(Typography.icon(17)).foregroundStyle(Palette.success).padding(.top, 2)
      VStack(alignment: .leading, spacing: 1) {
        Text("I plan to do it like this").fontWeight(.medium).foregroundStyle(Palette.threadInk)
        Group {
          if case .draft = card.source {
            Text("Started · a workflow \(agent) wrote")
          } else {
            Text("Started · \(SuggestionText.name(card))")
          }
        }
        .foregroundStyle(Palette.threadText)
      }
      .lineLimit(1)
      Spacer(minLength: 6)
      Button {
        app.open(TaskRef(hostId: host.id, taskId: taskId))
      } label: {
        HStack(spacing: 2) {
          Text("Open task")
          Image(icon: .chevronRight).font(Typography.icon(14))
        }
        .threadFont(14, .medium, relativeTo: .subheadline)
        .foregroundStyle(Palette.control)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .frame(maxHeight: .infinity)
    }
    .threadFont(14.5, relativeTo: .subheadline)
    .lineSpacing(1)
    .fixedSize(horizontal: false, vertical: true)
  }

  private var declined: some View {
    answered(
      icon: .flow, Text("Doing it here, without a workflow"), action: Text("Use it instead"), disabled: reconsidering
    ) {
      reply(.reconsider)
    }
  }

  private func answered(
    icon: ImageResource, tint: Color? = nil, _ text: Text, action: Text? = nil, disabled: Bool = false,
    run: @escaping () -> Void = {}
  ) -> some View {
    HStack(spacing: 8) {
      Image(icon: icon).font(Typography.icon(15)).foregroundStyle(tint ?? Palette.ink3).frame(
        width: Typography.iconSpace(20))
      text.foregroundStyle(Palette.threadMuted).lineLimit(1)
      Spacer(minLength: 6)
      if let action {
        Button(action: run) {
          action.foregroundStyle(Palette.control).frame(minHeight: 36).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!host.state.isConnected || disabled)
      }
    }
    .threadFont(14, relativeTo: .subheadline)
    .padding(.leading, 3)
  }
}

/// Start's items in order, ticked off as they finish; one that failed says why, and what comes
/// after it stays gray.
private struct SuggestionProgress: View {
  let items: [YuyuKit.WorkflowSuggestion.Progress]

  var body: some View {
    let stopped = items.firstIndex { $0.state == .failed }
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.offset) { index, progress in
        if let text = SuggestionText.progress(progress.item) {
          HStack(alignment: .firstTextBaseline, spacing: 9) {
            mark(progress.state)
            VStack(alignment: .leading, spacing: 2) {
              Group {
                if case .add(_, let version) = progress.item {
                  let note = Text("· version \(version)")
                    .font(Typography.scaled(13, relativeTo: .footnote, protected: true))
                    .foregroundStyle(Palette.threadMuted)
                  Text("\(Text(verbatim: text)) \(note)")
                } else {
                  Text(verbatim: text)
                }
              }
              if progress.state == .failed, let error = progress.error {
                Text(verbatim: error).threadFont(13, relativeTo: .footnote).foregroundStyle(Palette.dangerStrong)
              }
            }
            .foregroundStyle(
              stopped.map { index > $0 } == true
                ? Palette.ink3 : progress.state == .running ? Palette.threadText : Palette.threadInk
            )
            .fixedSize(horizontal: false, vertical: true)
          }
          .threadFont(14.5, relativeTo: .subheadline)
          .padding(.vertical, 5)
        }
      }
    }
    .padding(.top, 7)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
    .padding(.top, 10)
  }

  @ViewBuilder private func mark(_ state: YuyuKit.WorkflowSuggestion.Progress.State) -> some View {
    Group {
      switch state {
      case .done: Image(icon: .check).foregroundStyle(Palette.ok)
      case .failed: Image(icon: .xCircle).foregroundStyle(Palette.dangerStrong)
      case .running: ProgressView().controlSize(.small).loadingInk(Palette.fox)
      case .waiting, .unknown: Image(icon: .circle).foregroundStyle(Palette.lineStrong)
      }
    }
    .font(Typography.icon(16))
    .frame(width: Typography.iconSpace(16), height: Typography.iconSpace(16))
    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
  }
}

// MARK: The answers

/// A card's answers: Do it here or Not now, and Start (Retry, Add and start) or Save; under them what
/// holds it up, if anything does.
private struct SuggestionAnswers: View {
  let card: YuyuKit.WorkflowSuggestion
  let model: SessionModel
  let cards: SuggestionCards
  @State private var busy: YuyuKit.WorkflowSuggestion.Reply?
  @State private var error: String?

  private var save: Bool { card.purpose == .save }
  private var starting: Bool { card.answer.isStarting }

  /// The tools Start can't put in place itself.
  private var blocked: [String] {
    guard card.answer.isWaiting, !save else { return [] }
    return card.tools.filter { cards.state(of: $0).blocks }.map(\.title)
  }

  var body: some View {
    VStack(spacing: 0) {
      if let error {
        Text(verbatim: error).threadFont(13, relativeTo: .footnote).foregroundStyle(Palette.dangerStrong)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 8)
      }
      WorkflowAnswers {
        Button {
          answer(save ? .notSave : .decline)
        } label: {
          save ? Text("Don’t save", tableName: "Yuyu") : Text("Do it here")
        }
        .buttonStyle(.secondary(.thread, fill: true))
        Button {
          answer(save ? .save : .start)
        } label: {
          HStack(spacing: 7) {
            if starting || busy == .start || busy == .save { ProgressView().controlSize(.small) }
            primaryTitle
          }
        }
        .buttonStyle(.primary(.thread, fill: true))
        .disabled(!blocked.isEmpty)
      }
      .disabled(starting || busy != nil || !model.host.state.isConnected)
      if let note {
        note
          .threadFont(13, relativeTo: .footnote)
          .foregroundStyle(blocked.isEmpty ? Palette.ink3 : Palette.warning)
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
          .padding(.top, 11)
      }
    }
  }

  private var primaryTitle: Text {
    if save { return Text("Save it", tableName: "Yuyu") }
    if card.answer.isFailed { return Text("Retry") }
    if case .marketplace = card.source, card.approves { return Text("Add and start") }
    return Text("Start")
  }

  private var note: Text? {
    if starting { return Text("Starting…") }
    if card.answer.isFailed { return Text("What already worked is not done again") }
    return blocked.isEmpty ? nil : Text("Connect \(TaskWords.list(blocked)) to start")
  }

  private func answer(_ reply: YuyuKit.WorkflowSuggestion.Reply) {
    busy = reply
    error = nil
    Task {
      defer { busy = nil }
      do {
        try await cards.answer(card, reply, session: model.session)
      } catch {
        self.error = error.localizedDescription
      }
    }
  }
}

// MARK: Details

/// The card's details: where the workflow comes from, its publisher, what it lets agents do and what
/// that costs, the pace the agent chose and who does each step, and its file. The pace and the steps'
/// agents are the agent's choice, which the user changes by telling it.
private struct SuggestionDetails: View {
  let card: YuyuKit.WorkflowSuggestion
  let model: SessionModel
  @State private var file = false

  private var agent: String { model.host.harnessName(card.agentId) }

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Details"))
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: "\(SuggestionText.name(card)) · \(SuggestionText.steps(card))")
          .yuyuFont(.scaled(16, .semibold, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 4)
          .padding(.bottom, 4)
        Text(verbatim: SuggestionText.source(card, agent: agent))
          .yuyuFont(.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .lineSpacing(2)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 4)
          .padding(.bottom, 12)
        if case .marketplace(_, let version, let handle, _, let official, let installs) = card.source {
          row(Text("Publisher")) {
            HStack(spacing: 5) {
              if official {
                Image(icon: .badgeCheck).font(Typography.icon(16)).foregroundStyle(Palette.control)
                Text("Kettu official")
              } else {
                Text(verbatim: "@\(handle)")
              }
            }
            Text(
              verbatim: [
                installs.map {
                  $0 == 1 ? String(localized: "1 add") : String(localized: "\(UsageFormat.count($0)) adds")
                },
                String(localized: "version \(version)"),
              ].compactMap(\.self).joined(separator: " · ")
            )
            .yuyuFont(.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
          }
        }
        row(Text("Lets agents")) { Text(verbatim: SuggestionText.may(card)) }
        row(Text("Usage")) { Text(verbatim: usage) }
        if card.purpose != .save {
          if let pace = card.pace {
            row(Text("Pace")) {
              PaceControl(pace: .constant(pace)).allowsHitTesting(false)
                .accessibilityValue(Text(verbatim: pace.name))
              if let reason = card.paceReason {
                Text(verbatim: reason)
                  .yuyuFont(.scaled(13.5, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink3)
                  .padding(.top, 7)
              }
            }
          }
          steps
        }
        link(icon: .sourceCode, Text("View workflow file")) { file = true }
        if let approval = SuggestionText.approval(card) {
          approval.yuyuFont(.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
            .padding(.horizontal, 4).padding(.top, 8)
        }
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 16)
    }
    .drawerHeight(.fit, fill: Palette.card)
    .yuyuProtectedSurface()
    .sheet(isPresented: $file) {
      SuggestionFileSheet(host: model.host, card: card).progressViewStyle(.dots)
    }
  }

  /// How long it took before and how much more it uses than doing it here.
  private var usage: String {
    let steps = card.workflow.steps
    let agents = steps.count { $0.by == .agent }
    let branches = steps.contains { $0.outcomes.contains { $0.to.count > 1 } }
    return [
      card.facts.pastMs.map { String(localized: "About \(SuggestionText.time($0))") }
        ?? String(localized: "First run, no time estimate yet"),
      agents > 6 || branches
        ? String(localized: "Uses a lot more than doing it here")
        : String(localized: "Uses some more than doing it here"),
    ].joined(separator: " \u{00B7} ")
  }

  private func row<Content: View>(_ label: Text, @ViewBuilder content: () -> Content) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      label.foregroundStyle(Palette.ink3).frame(width: 84, alignment: .leading)
      VStack(alignment: .leading, spacing: 2) { content() }
        .foregroundStyle(Palette.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .yuyuFont(.scaled(14.5, relativeTo: .subheadline))
    .fixedSize(horizontal: false, vertical: true)
    .padding(.vertical, 10)
    .padding(.horizontal, 4)
    .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
  }

  /// Who does each step: the first goes on with this session's agent and model, the user's own
  /// steps are theirs, and the rest are picked when they start.
  private var steps: some View {
    let workflow = card.workflow
    let model = self.model.session.flatMap {
      self.model.host.modelTitle($0.config, provider: $0.provider, agentId: $0.agentId)?.words
    }
    return VStack(alignment: .leading, spacing: 0) {
      Text("Who does each step")
        .yuyuFont(.scaled(13.5, .medium, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)
        .padding(.horizontal, 4)
        .padding(.top, 14)
        .padding(.bottom, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
      ForEach(Array(workflow.steps.enumerated()), id: \.element.id) { index, step in
        HStack(spacing: 10) {
          Text(index + 1, format: .number)
            .yuyuFont(.scaled(12.5, relativeTo: .caption))
            .monospacedDigit()
            .foregroundStyle(Palette.faint)
            .frame(width: 12, alignment: .leading)
          HStack(spacing: 8) {
            Text(verbatim: workflow.shownName(step.id)).foregroundStyle(Palette.ink).lineLimit(1)
            if step.by == .agent && step.youReview {
              Text("You review").yuyuFont(.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
            } else if !step.reviewOf.isEmpty {
              Text("Reviews \(TaskWords.list(step.reviewOf.map(workflow.shownName)))")
                .yuyuFont(.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3).lineLimit(1)
            }
          }
          Spacer(minLength: 6)
          HStack(spacing: 6) {
            if step.by == .you {
              Image(icon: .user).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
              Text("You")
            } else if index == 0 {
              AgentMark(card.agentId, size: 15)
              Text(verbatim: model ?? agent).lineLimit(1)
              Text("First step").yuyuFont(.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
            } else {
              AutoSpark(size: 14)
              Text("Auto")
            }
          }
          .yuyuFont(.scaled(14, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .fixedSize()
        }
        .yuyuFont(.scaled(15, relativeTo: .callout))
        .padding(.horizontal, 4)
        .frame(minHeight: 36)
        .accessibilityElement(children: .combine)
      }
    }
  }

  private func link(icon: ImageResource, _ title: Text, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(icon: icon).font(Typography.icon(20)).foregroundStyle(Palette.iconInk)
        title.yuyuFont(.body).foregroundStyle(Palette.ink)
        Spacer(minLength: 4)
        Image(icon: .chevronRight).font(Typography.icon(16)).foregroundStyle(Palette.faint)
      }
      .padding(.horizontal, 4)
      .frame(minHeight: 48)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
    .padding(.top, 6)
  }
}

/// The workflow's file as the card drew it, read from the host when opened.
private struct SuggestionFileSheet: View {
  let host: HostModel
  let card: YuyuKit.WorkflowSuggestion
  @State private var text: String?
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Group {
        if let text {
          CodeView(code: CodeLines(text, language: CodeLanguage(path: "workflow.yaml")))
        } else if let failure {
          ContentUnavailableView("Couldn't read the file", image: .alert, description: Text(verbatim: failure))
        } else {
          ProgressView()
        }
      }
      .yuyuNavigationTitle(Text(verbatim: SuggestionText.name(card)), ground: Color(.systemBackground))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { SheetCloseButton() }
      }
    }
    .task(id: card.hash) {
      do {
        text = try await host.client.workflowSuggestionFile(card.id)
        failure = nil
      } catch {
        failure = error.localizedDescription
      }
    }
  }
}
