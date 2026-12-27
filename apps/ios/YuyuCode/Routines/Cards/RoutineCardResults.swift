import SwiftUI
import YuyuKit

/// Retained by the page while switching tabs or visiting a run.
struct RoutineResultVisit {
  private(set) var unread = Set<String>()
  var expanded: [String: Bool] = [:]

  mutating func remember(_ runs: [RoutineRun]) {
    unread.formUnion(RoutineHistory.unread(runs))
  }
}

struct RoutineCardResults: View {
  let host: HostModel
  let routine: Routine
  let store: RoutinesStore
  let artifacts: [String: [ArtifactSummary]]
  @Binding var visit: RoutineResultVisit
  @State private var loading = false

  var body: some View {
    let history = RoutineHistory(store.history(host.id, routine))
    LazyVStack(spacing: 0) {
      if history.days.isEmpty {
        empty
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
              latest: run.id == history.latestFinished,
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
            visit.remember(store.history(host.id, routine))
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
        .disabled(loading || !host.state.isConnected)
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
      Text("No runs yet (routine)", tableName: "Yuyu")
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
  let latest: Bool
  let expanded: Bool
  let setExpanded: (Bool) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var type

  private var working: Bool { run.status.isActive }
  private var failure: Bool { latest && run.status.isFailed }
  private var live: Bool { host.state.isConnected }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if working {
        header
        let activity = run.sessionId.flatMap { host.summary($0)?.activity?.shownText }
        Text(verbatim: activity ?? RoutineFormat.outcome(run)).padding(.top, 4)
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) { runningActions }
          VStack(spacing: 8) { runningActions }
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
              if (failure || expanded), let detail = run.error?.detail, !detail.isEmpty {
                Text(verbatim: detail).lineLimit(8)
              }
            }
          }
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(expanded ? Text("Collapse") : Text("Expand"))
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
      if !working, expanded, run.sessionId != nil {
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
    .background(failure ? Palette.dangerTint : Palette.card, in: RoundedRectangle(cornerRadius: 20))
    .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Palette.lineSubtle, lineWidth: 0.5) }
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
      if run.status.isFailed { Text("Failed (routine)", tableName: "Yuyu").foregroundStyle(Palette.danger) }
      if !type.isAccessibilitySize { Spacer(minLength: 0) }
      if working {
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
