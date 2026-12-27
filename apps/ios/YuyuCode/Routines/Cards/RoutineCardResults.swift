import SwiftUI
import YuyuKit

/// Retained by the page while switching tabs or visiting a run.
struct RoutineResultVisit {
  var unread = Set<String>()
  var expanded: [String: Bool] = [:]
}

struct RoutineCardResults: View {
  let host: HostModel
  let routine: Routine
  let store: RoutinesStore
  let artifacts: [String: [ArtifactSummary]]
  let loaded: Bool
  @Binding var visit: RoutineResultVisit
  @State private var loading = false

  var body: some View {
    let history = RoutineHistory(store.history(host.id, routine))
    LazyVStack(spacing: 0) {
      if history.days.isEmpty {
        if !loaded && host.state.isConnected {
          DeskCard { DeskLoadingRow() }.padding(.top, 20)
        } else {
          empty
        }
      }
      ForEach(history.days) { day in
        if let date = day.id {
          TimelineView(.everyMinute) { context in
            dayTitle(date, now: context.date)
              .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
              .frame(maxWidth: .infinity, alignment: .leading)
              .accessibilityAddTraits(.isHeader)
          }
          .padding(.horizontal, 8)
          .padding(.top, 20)
        }
        ForEach(day.runs) { run in
          if run.status == .skipped {
            skip(run).padding(.top, 8)
          } else {
            RoutineResultCard(
              host: host, routine: routine, run: run, store: store,
              artifacts: run.sessionId.flatMap { artifacts[$0] } ?? [],
              fresh: visit.unread.contains(run.id),
              failures: run.id == history.latestFinished ? history.consecutiveFailures : 0,
              expanded: visit.expanded[run.id] ?? (run.id == history.latestSuccess)
            ) { visit.expanded[run.id] = $0 }
            .padding(.top, 8)
          }
        }
      }
      if store.older(host.id, routine.id) != nil {
        Button {
          loading = true
          Task {
            defer { loading = false }
            await store.loadEarlierRuns(host, routine.id)
          }
        } label: {
          HStack(spacing: 6) {
            Text("Earlier runs", tableName: "Yuyu")
            if loading {
              DotMatrix(phase: .chase, size: 14, tint: Palette.ink3)
            } else {
              Image(icon: .chevronDown).font(Typography.icon(14))
            }
          }
          .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!loaded || loading || !host.state.isConnected)
        .padding(.top, 8)
      }
      if history.total > 0 {
        Text(verbatim: tally(history))
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .padding(.top, 10)
      }
    }
  }

  private var empty: some View {
    VStack(spacing: 5) {
      Text("Not run yet (routine)", tableName: "Yuyu")
        .font(Typography.scaled(17, .semibold, relativeTo: .headline))
        .foregroundStyle(Palette.ink)
      if let at = routine.nextRunAt {
        Text("First run \(RoutineFormat.when(at, midSentence: true)).", tableName: "Yuyu")
      }
      if host.state.isConnected {
        Text("Tap Run now to try it.", tableName: "Yuyu")
      }
    }
    .font(Typography.scaled(15, relativeTo: .subheadline))
    .foregroundStyle(Palette.ink2)
    .multilineTextAlignment(.center)
    .padding(.vertical, 40)
  }

  private func dayTitle(_ date: Date, now: Date) -> Text {
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) { return Text("Today") }
    if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
      calendar.isDate(date, inSameDayAs: yesterday)
    {
      return Text("Yesterday")
    }
    if calendar.isDate(date, equalTo: now, toGranularity: .weekOfYear) {
      return Text(date, format: .dateTime.weekday(.abbreviated))
    }
    return Text(date, format: .dateTime.month(.abbreviated).day())
  }

  private func skip(_ run: RoutineRun) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 9) {
      if let at = RoutineHistory.time(run) {
        Text(verbatim: RoutineFormat.clock(at)).monospacedDigit()
      }
      if run.reason == "plan_limit", run.count > 1 {
        Text("Skipped \(run.count) times, near the plan limit", tableName: "Yuyu")
      } else if run.reason == "plan_limit" {
        Text("Skipped, near the plan limit.")
      } else if run.count > 1 {
        Text("Skipped \(run.count) times · The last run was still working")
      } else {
        Text(verbatim: RoutineFormat.outcome(run))
      }
    }
    .font(Typography.scaled(13, relativeTo: .footnote))
    .foregroundStyle(Palette.ink3)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
  }

  private func tally(_ history: RoutineHistory) -> String {
    var parts: [String] = []
    if history.succeeded > 0 {
      parts.append(String(localized: "\(history.succeeded) succeeded (routine)", table: "Yuyu"))
    }
    if history.failed > 0 { parts.append(String(localized: "\(history.failed) failures (routine)", table: "Yuyu")) }
    if history.skipped > 0 { parts.append(String(localized: "\(history.skipped) skipped (routine)", table: "Yuyu")) }
    let counts = parts.joined(separator: ShownLanguage.locale.language.languageCode == "zh" ? "，" : ", ")
    return history.total == 1
      ? String(localized: "Last run: \(counts)", table: "Yuyu")
      : String(localized: "Last \(history.total) runs: \(counts)", table: "Yuyu")
  }
}

private struct RoutineResultCard: View {
  let host: HostModel
  let routine: Routine
  let run: RoutineRun
  let store: RoutinesStore
  let artifacts: [ArtifactSummary]
  let fresh: Bool
  let failures: Int
  let expanded: Bool
  let setExpanded: (Bool) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var type

  private var working: Bool { run.status.isActive }
  private var failure: Bool { failures > 0 }
  private var waiting: Bool { run.status == .waiting }
  private var live: Bool { host.state.isConnected }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if waiting {
        RoutineWaitingResult(host: host, routine: routine, run: run, header: header, open: open)
          .id(run.id)
          .disabled(!live)
      } else if working {
        header
        let summary = run.sessionId.flatMap(host.summary)
        let activity = summary?.activity?.shownText ?? summary?.plan?.current?.text
        Text(verbatim: run.status == .running ? activity ?? RoutineFormat.outcome(run) : RoutineFormat.outcome(run))
          .padding(.top, 4)
        Group {
          if type.isAccessibilitySize {
            VStack(spacing: 8) { runningActions }
          } else {
            ViewThatFits(in: .horizontal) {
              HStack(spacing: 10) { runningActions }
              VStack(spacing: 8) { runningActions }
            }
          }
        }
        .padding(.top, 12)
        .disabled(!live)
      } else {
        Button {
          withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { setExpanded(!expanded) }
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            header
            if run.status == .succeeded {
              RoutineOutput(source: run.output ?? "", expanded: expanded)
            } else {
              Text(verbatim: RoutineFormat.outcome(run))
                .fontWeight(failure ? .semibold : .regular)
                .lineLimit(expanded ? nil : 4)
              if run.status.isFailed, failure || expanded, let detail = run.error?.detail ?? run.output, !detail.isEmpty
              {
                Text(TaskText.inline(String(detail.prefix(1200)))).lineLimit(8)
              }
            }
          }
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(expanded ? Text("Collapse") : Text("Expand"))
        .contextMenu {
          if let output = run.output, !output.isEmpty {
            Button("Copy", image: .copy) {
              UIPasteboard.general.string = MarkdownHtmlComments.strip(output)
            }
          }
        }
      }

      ForEach(artifacts) { artifact in
        Button {
          app.open(.artifact(hostId: host.id, id: artifact.id, sheet: nil))
        } label: {
          HStack(spacing: 9) {
            Image(icon: .artifacts).font(Typography.icon(18)).foregroundStyle(Palette.iconInk)
            Text(verbatim: artifact.title).frame(maxWidth: .infinity, alignment: .leading)
            Image(icon: .chevronRight).font(Typography.icon(13)).foregroundStyle(Palette.faint)
          }
          .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
          .padding(.horizontal, 12)
          .frame(minHeight: 44)
          .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .disabled(!live)
        .padding(.top, 10)
      }
      if failure || (expanded && run.status.isFailed) {
        failedActions.padding(.top, 12).disabled(!live)
      } else if !working, expanded, run.sessionId != nil {
        Button(action: open) {
          HStack(spacing: 5) {
            Text("Open this run")
            Image(icon: .chevronRight).font(Typography.icon(13))
          }
          .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.link)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!live)
        .padding(.bottom, -10)
      }
    }
    .font(Typography.scaled(15.5, relativeTo: .body))
    .lineSpacing(4)
    .foregroundStyle(Palette.ink)
    .padding(.horizontal, 16)
    .padding(.top, 12)
    .padding(.bottom, 14)
    .modifier(RoutineCardSurface(fill: waiting ? Palette.attTint : failure ? Palette.dangerTint : Palette.card))
  }

  private var header: some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 8))
    return layout {
      if let at = RoutineHistory.time(run) {
        Text(verbatim: RoutineFormat.clock(at))
          .font(Typography.scaled(16, .semibold, relativeTo: .callout))
          .foregroundStyle(fresh ? Palette.link : Palette.ink)
      }
      if run.trigger == .manual || run.trigger == .catchUp {
        Group {
          if run.trigger == .manual { Text("Manual (routine)", tableName: "Yuyu") } else { Text("Catch-up") }
        }
        .font(Typography.scaled(12, relativeTo: .caption))
        .foregroundStyle(Palette.ink2)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Palette.selected, in: RoundedRectangle(cornerRadius: 5))
      }
      if waiting {
        Text("Waiting for you", tableName: "Yuyu").foregroundStyle(Palette.att)
      } else if failures > 1 {
        Text("Failed \(failures) times in a row", tableName: "Yuyu").foregroundStyle(Palette.danger)
      } else if run.status.isFailed {
        Text("Failed (routine)", tableName: "Yuyu").foregroundStyle(Palette.danger)
      }
      if !type.isAccessibilitySize { Spacer(minLength: 0) }
      if waiting {
        let since =
          run.sessionId.flatMap { app.requests.asks.askedAt(host, $0) }
          ?? run.startedAt.map { $0 + run.workingMs } ?? run.time
        if let since {
          TimelineView(.everyMinute) { context in
            Text("Waiting \(RoutineFormat.waited(since, now: context.date))", tableName: "Yuyu")
              .foregroundStyle(Palette.att)
          }
        }
      } else if working {
        HStack(spacing: 8) {
          DotMatrix(phase: run.status == .running ? .chase : .think, size: 15, tint: Palette.fox)
          if let start = run.startedAt {
            TimelineView(.everyMinute) { context in
              Text(verbatim: RoutineFormat.waited(start, now: context.date))
            }
          }
        }
        .foregroundStyle(Palette.att)
      } else if run.workingMs > 0 {
        Text(verbatim: RoutineFormat.took(run.workingMs)).foregroundStyle(failure ? Palette.danger : Palette.ink3)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .monospacedDigit()
    .font(Typography.scaled(14, relativeTo: .subheadline))
    .accessibilityElement(children: .combine)
  }

  private var failedActions: some View {
    let fixAction = RoutineCardButtons.Action(title: Text("Ask \(host.agentName(routine.agentId)) to fix it")) {
      app.startNewSession(
        NewSessionTarget(
          hostId: host.id, projectPath: routine.projectPath, noProject: routine.projectPath == nil,
          agentId: routine.agentId, draft: fix(routine, run)))
    }
    let show = RoutineCardButtons.Action(title: Text("Open this run"), perform: open)
    return RoutineCardButtons(
      first: run.sessionId == nil ? fixAction : show, second: run.sessionId == nil ? nil : fixAction, height: 44)
  }

  private func fix(_ routine: Routine, _ run: RoutineRun) -> String {
    let why = [run.error?.message, run.error?.detail].compactMap(\.self).joined(separator: "\n")
    return String(
      localized:
        "The routine “\(routine.name)” failed. Find out why and fix it.\n\nWhat it was told:\n\(routine.prompt)\n\nWhy it stopped:\n\(why)"
    )
  }

  @ViewBuilder private var runningActions: some View {
    if run.sessionId != nil {
      Button(action: open) { action(Text("Open this run"), ink: Palette.ink) }
    }
    Button {
      store.stop(host, run)
    } label: {
      action(Text("Stop"), ink: Palette.danger)
    }
    .accessibilityLabel(Text("Stop the run"))
  }

  private func action(_ text: Text, ink: Color) -> some View {
    text.font(Typography.scaled(16, .semibold, relativeTo: .callout))
      .foregroundStyle(ink)
      .padding(.horizontal, 12)
      .frame(maxWidth: .infinity, minHeight: 44)
      .background(Palette.subtle, in: Capsule())
  }

  private func open() {
    guard let sessionId = run.sessionId else { return }
    app.open(.routineRun(RoutineRunRef(host: host, routine: routine, run: run, sessionId: sessionId)))
  }
}

/// Avoid laying out an entire 64 KB reply just to display its first four lines.
private struct RoutineOutput: View {
  let source: String
  let expanded: Bool
  @State private var full: AttributedString?

  var body: some View {
    let prefix = source.prefix(600)
    let more = prefix.endIndex < source.endIndex
    let preview = String(prefix).trimmingCharacters(in: .whitespacesAndNewlines)
    Group {
      if expanded, more, let full {
        Text(full).textSelection(.enabled)
      } else if preview.isEmpty && !more {
        Text("Finished with nothing to say.").foregroundStyle(Palette.ink3)
      } else {
        Text(TaskText.inline(preview + (more ? "…" : "")))
          .lineLimit(expanded && !more ? nil : 4)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .task(id: expanded && more ? source : nil) {
      guard expanded, more, full == nil else { return }
      let value = await Task.detached(priority: .userInitiated) { [source] in
        let body = MarkdownHtmlComments.strip(source).trimmingCharacters(in: .whitespacesAndNewlines)
        let options = AttributedString.MarkdownParsingOptions(
          interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        return (try? AttributedString(markdown: body, options: options)) ?? AttributedString(body)
      }.value
      if !Task.isCancelled { full = value }
    }
  }
}

/// Answer only the request whose full subject is on this card. The shared answerer handles
/// authentication, a changed request, optimistic hiding and restoration on failure.
private struct RoutineWaitingResult<Header: View>: View {
  let host: HostModel
  let routine: Routine
  let run: RoutineRun
  let header: Header
  let open: () -> Void
  @Environment(AppModel.self) private var app
  @State private var loadedKey: String?

  private var asks: PendingAsks { app.requests.asks }

  var body: some View {
    let waiting = RoutineNeeds.waiting([(host, routine)]).filter {
      $0.run.id == run.id && $0.sessionId == run.sessionId
    }
    let sources = RoutineNeeds.sources(waiting)
    let key = asks.key(sources)
    VStack(alignment: .leading, spacing: 4) {
      if let item = waiting.first {
        request(item.sessionId, loaded: key == loadedKey)
      } else {
        details { Text("Waiting for you", tableName: "Yuyu") }
        review
      }
    }
    .task(id: key) {
      guard !sources.isEmpty else { return }
      await asks.refresh(sources)
      if !Task.isCancelled { loadedKey = key }
    }
  }

  private func details(@ViewBuilder _ content: () -> some View) -> some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 4) {
        header
        content()
      }
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityHint(Text("Open this run"))
    .disabled(run.sessionId == nil)
  }

  @ViewBuilder private func request(_ session: String, loaded: Bool) -> some View {
    let requests = asks.asks(for: host, session)
    let suggestions = asks.suggestions(for: host, session)
    let count = max(requests.count + suggestions.count, host.summary(session)?.permissionCount ?? 0)
    if asks.answeredHere(host, session) {
      details {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("Sending…").foregroundStyle(Palette.ink2)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
      }
    } else if count > 1 {
      details { Text("\(count) requests need your OK", tableName: "Yuyu") }
      review
    } else if let ask = requests.first {
      let quick = loaded ? quickAnswer(ask, session: session) : nil
      VStack(alignment: .leading, spacing: 4) {
        if let quick, let target = quick.subject.text {
          details { subjectLine(quick.subject, target: target) }
          RoutineCardButtons(
            first: .init(title: quick.deny.title) { quickAnswer(ask, session: session)?.deny.action() },
            second: .init(title: quick.allow.title) { quickAnswer(ask, session: session)?.allow.action() }, height: 44
          )
          .padding(.top, 8)
        } else {
          details { summary(ask) }
          review
        }
      }
      .id(ask.scrollKey)
    } else {
      details {
        if let suggestion = suggestions.first {
          Text("Run \(Text(verbatim: suggestion.title ?? suggestion.task)) as a workflow")
        } else {
          Text("Waiting for you", tableName: "Yuyu")
        }
      }
      review
    }
    ForEach(requests) { ask in
      if let failure = asks.failure(host, session, entryId: ask.id) {
        Text(verbatim: failure).foregroundStyle(Palette.danger)
      }
    }
  }

  /// Check the same session and request again at the tap, before the answerer's own checks.
  private func quickAnswer(_ ask: OpenRequest, session: String) -> RoutineQuickAnswer? {
    guard host.state.isConnected, let current = app.requests.routines.routine(host.id, routine.id),
      current.activeRun?.status == .waiting, current.activeRun?.id == run.id, current.activeRun?.sessionId == session,
      current.projectPath == routine.projectPath, (host.summary(session)?.permissionCount ?? 0) <= 1,
      !asks.answeredHere(host, session), asks.askerName(host, session, entryId: ask.id) == nil,
      loadedKey == asks.key(RoutineNeeds.sources(RoutineNeeds.waiting([(host, current)])))
    else { return nil }
    let requests = asks.asks(for: host, session)
    guard requests.first == ask else { return nil }
    return RoutineQuickAnswer(
      requests, suggestions: asks.suggestions(for: host, session).count, folder: current.projectPath,
      answerer: asks.answerer(host, session, entryId: ask.id))
  }

  @ViewBuilder private func summary(_ ask: OpenRequest) -> some View {
    switch ask {
    case .permission(let tool):
      let subject = AskedSubject(tool, folder: routine.projectPath)
      if tool.effectivePermissionRisk == .destructive {
        Text("Destructive")
          .font(Typography.scaled(12, .medium, relativeTo: .caption))
          .foregroundStyle(Palette.danger)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Palette.danger.opacity(0.1), in: RoundedRectangle(cornerRadius: 5))
      }
      if subject.kind == .command || subject.kind == .address, let preview = subject.preview {
        subjectLine(subject, target: VisibleText.marked(preview))
      } else {
        ask.headline(computer: host.displayName, folder: routine.projectPath, mono: 14)
        if let reason = subject.primaryReason { Text(verbatim: reason) }
      }
    case .questions(let tool):
      let question = tool.permission?.questions?.first?.question ?? tool.question ?? tool.displayTitle
      Text("Asks (routine): \(question)", tableName: "Yuyu")
      if let reason = tool.permission?.reason ?? tool.description, reason != question {
        Text(verbatim: reason)
      }
    default:
      ask.headline(computer: host.displayName, folder: routine.projectPath, mono: 14)
    }
  }

  private func subjectLine(_ subject: AskedSubject, target: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 5) { subjectParts(subject, target: target) }.fixedSize(horizontal: true, vertical: true)
        VStack(alignment: .leading, spacing: 4) { subjectParts(subject, target: target) }
      }
      if let reason = subject.primaryReason { Text(verbatim: reason) }
    }
    .lineLimit(nil)
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private func subjectParts(_ subject: AskedSubject, target: String) -> some View {
    if subject.kind == .command {
      Text("Wants to run", tableName: "Yuyu")
    } else {
      Text("Wants to open", tableName: "Yuyu")
    }
    Text(verbatim: target)
      .font(Typography.mono(14, protected: true))
      .padding(.horizontal, 6)
      .padding(.vertical, 2)
      .background(Palette.att.opacity(0.09), in: RoundedRectangle(cornerRadius: 6))
  }

  private var review: some View {
    RoutineCardButtons(first: .init(title: Text("Review (routine)", tableName: "Yuyu"), perform: open), height: 44)
      .disabled(run.sessionId == nil)
      .padding(.top, 8)
  }
}
