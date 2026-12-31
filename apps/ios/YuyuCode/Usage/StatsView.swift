import SwiftUI
import YuyuKit

/// The statistics under the range bar: the four figures, the trend, the breakdown, the activity
/// and the hours of the day.
struct StatsView: View {
  let model: UsagePageModel
  let hosts: [HostModel]
  let names: UsageNames
  @Environment(AppModel.self) private var app
  @Environment(\.quotaCurrencySymbols) private var currencySymbols

  @State private var picked: Int?
  @State private var width: CGFloat = 360
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    var board = model.board
    board?.currencySymbols = currencySymbols
    return LazyVStack(alignment: .leading, spacing: 0) {
      if model.isImporting { UsageReadingRow(model: model) }
      if let board, !(model.isImporting && model.neverCounted) {
        if board.empty {
          Group {
            if model.behind { Text(verbatim: rangeText(board)).font(Typography.facts) }
            empty
          }
          .opacity(model.behind ? 0.5 : 1)
          .disabled(model.behind)
        } else {
          statistics(board)
        }
      } else if model.error == nil, hosts.contains(where: \.mayAnswer) {
        UsageWaiting()
      } else {
        let title: Text = model.error == nil ? Text("No computer is online") : Text("Couldn’t read usage")
        let message: Text =
          model.error.map { Text(verbatim: names.failure($0)) }
          ?? Text("Usage shows here once one of them is back.")
        UsageNothing(icon: .chartLine, title: title, note: message) {
          if model.error != nil { UsageAction(title: Text("Try again")) { model.load() } }
        }
      }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
  }

  private func statistics(_ board: UsageBoard) -> some View {
    let measure: Binding<UsageMeasure> = Binding(get: { model.measure }, set: { model.measure = $0 })
    return Group {
      UsageFigureGrid(board: board, measure: measure, picked: picked)
      if board.needsHours {
        hourlyStatus(board)
      } else if !board.isPreview {
        panels(board)
      }
      UsageEndNote(text: Text(verbatim: note(board)))
    }
    .disabled(model.behind)
    .opacity(model.behind ? 0.5 : 1)
    .animation(.easeOut(duration: 0.15), value: model.behind)
  }

  @ViewBuilder private func hourlyStatus(_ board: UsageBoard) -> some View {
    if model.loading && (board.readingHours || model.showingSaved || board.isPreview) {
      Text("Reading…").foregroundStyle(Palette.ink3)
    } else if hosts.contains(where: \.state.isConnected) {
      HStack {
        Text("By hour").foregroundStyle(Palette.ink3)
        UsageAction(title: Text("Try again")) { model.load() }
      }
    } else {
      Text("Not known for this range while the computer is offline.").foregroundStyle(Palette.ink3)
    }
  }

  private func panels(_ board: UsageBoard) -> some View {
    let wide = width >= 700 && !type.isAccessibilitySize
    let layout = wide ? AnyLayout(HStackLayout(alignment: .top, spacing: 10)) : AnyLayout(VStackLayout(spacing: 0))
    let group: Binding<UsageGroup> = Binding(get: { model.group }, set: { model.group = $0 })
    return layout {
      VStack(spacing: 0) {
        UsageTrendCard(board: board, names: names, model: model, picked: $picked)
        if board.allParts.total > 0 { UsageMix(board: board) }
        if wide, let hours = board.hours { UsageHoursCard(hours: hours, board: board) }
      }.frame(maxWidth: .infinity)
      VStack(spacing: 0) {
        UsageBreakdownCard(
          board: board, names: names, cache: model.cacheSelected,
          group: group, drill: drill)
        UsageActivityCard(board: board)
        if !wide, let hours = board.hours { UsageHoursCard(hours: hours, board: board) }
      }.frame(maxWidth: .infinity)
    }
  }

  // MARK: Nothing to show

  @ViewBuilder private var empty: some View {
    if model.neverCounted {
      let off = hosts.first { $0.state.isConnected && model.fromComputer == false }
      UsageNothing(
        icon: .chartLine, title: Text("No usage yet"),
        note: off.map { host in
          Text(
            "Kettu counts the tokens of every turn it runs from now on. To include what the agents used before, and in a terminal, count from their logs on \(host.displayName)."
          )
        } ?? Text("Kettu counts the tokens of every turn it runs from now on.")
      ) {
        if let off { UsageCountLogs(host: off, model: model) }
      }
    } else {
      UsageNothing(
        icon: .chartLine, title: Text("No usage in this range"),
        note: Text("Pick a longer range, or take a filter off."))
    }
  }

  // MARK: Drill

  private func drill(_ group: UsageGroup, _ row: UsageBoard.Row) {
    switch group {
    case .model: model.choose(model: row.id)
    case .project: model.choose(project: row.id)
    case .agent:
      model.choose(focus: row.on ? nil : UsageFocus.agent(row.id, hosts: hosts))
    }
  }

  // MARK: Words

  /// The dates the trend covers.
  private func rangeText(_ board: UsageBoard) -> String {
    if model.behind {
      if let span = board.ask.span { return UsageWindowNote.text(span) }
      return UsageWords.span(board.range, board.calendar)
    }
    // The note above says a window's hours; the days are enough here.
    if let window = model.window {
      let (from, to) = (UsageFormat.date(window.span.from), UsageFormat.date(window.span.to))
      return Calendar.current.isDate(from, inSameDayAs: to)
        ? UsageWindowNote.text(window.span)
        : "\(UsageFormat.day(window.span.from)) – \(UsageFormat.day(window.span.to))"
    }
    if board.dayCount <= 1 {
      return board.current
        ? String(localized: "Today, \(UsageFormat.day(board.range.from))") : UsageFormat.weekdayDay(board.range.from)
    }
    return UsageWords.span(board.range, board.calendar)
  }

  private func note(_ board: UsageBoard) -> String {
    var parts: [String] = []
    let day = board.pricesAsOf.split(separator: "-").compactMap { Int($0) }
    if day.count == 3,
      let date = Calendar.current.date(from: DateComponents(year: day[0], month: day[1], day: day[2]))
    {
      parts.append(
        String(
          localized: "Costs are estimates at API prices as of \(UsageFormat.day(date.timeIntervalSince1970 * 1000))."))
    } else {
      parts.append(String(localized: "Costs are estimates at API prices."))
    }
    if board.allParts.unpricedTokens > 0 {
      parts.append(String(localized: "Models without a price are excluded from cost.", table: "Yuyu"))
    }
    let logs = names.order.filter { board.sources[$0] == .log }.map(names.agentName)
    if board.ask.scope == .kettu {
      parts.append(String(localized: "Only turns run in Kettu."))
    } else if !logs.isEmpty {
      parts.append(
        logs.count < board.sources.count
          ? String(
            localized: "\(logs.formatted(.list(type: .and))) from their own logs, the others from Kettu’s record.")
          : String(localized: "\(logs.formatted(.list(type: .and))) from their own logs."))
    }
    if !model.missing.isEmpty {
      parts.append(String(localized: "Not counted, because offline: \(model.missing.formatted(.list(type: .and)))."))
    }
    if !model.waiting.isEmpty {
      parts.append(model.waiting.formatted(.list(type: .and)) + " · " + String(localized: "Reading…"))
    }
    if !model.failed.isEmpty {
      parts.append(model.failed.formatted(.list(type: .and)) + " · " + String(localized: "Couldn’t read usage"))
    }
    let zone = board.calendar.calendar.timeZone
    if let name = zone.localizedName(for: .generic, locale: .current) {
      parts.append(String(localized: "Times in \(name)."))
    }
    return parts.joined(separator: " ")
  }
}

extension UsageFocus {
  /// One agent on every computer that has it.
  static func agent(_ id: String, hosts: [HostModel]) -> UsageFocus {
    UsageFocus(
      agentId: id,
      tier: hosts.lazy.flatMap(\.agents).first { $0.id == id }?.account?.planTier, card: nil,
      places: Dictionary(hosts.map { ($0.id, [id]) }, uniquingKeysWith: { first, _ in first }))
  }

  /// The agents signed in to one account.
  static func account(_ card: PlanCard) -> UsageFocus {
    var places: [String: Set<String>] = [:]
    for place in card.places { places[place.hostId, default: []].insert(place.agentId) }
    return UsageFocus(agentId: card.agentId, tier: card.tier, card: card.key, places: places)
  }
}

/// Turns on counting from the logs of a computer that only keeps Kettu's own record.
private struct UsageCountLogs: View {
  let host: HostModel
  let model: UsagePageModel
  @State private var busy = false

  var body: some View {
    UsageAction(title: Text("Count usage on \(host.displayName)"), busy: busy) {
      Task {
        busy = true
        await model.countLogs(on: host)
        busy = false
      }
    }
  }
}

// MARK: Tools

/// The ranges in one bar and the dates beside them, which stay at the top while the page scrolls.
struct UsageRangeBar: View {
  let model: UsagePageModel
  let dates: () -> Void

  var body: some View {
    let custom = if case .custom = model.range, model.window == nil { true } else { false }
    let selection: Binding<UsageRange> = Binding(
      get: { model.window == nil ? model.range : .custom(from: 0, to: 0) }, set: { model.choose(range: $0) })
    HStack(spacing: 8) {
      Segmented(
        selection: selection,
        options: UsageRange.segments, track: UsageStyle.track(), height: 34, thumb: UsageStyle.pair(0xffffff, 0x4b4b50)
      ) { range in
        // All six labels must fit. Cap the font where UIKit scales it, before each label shrinks independently.
        Text(verbatim: UsageWords.segment(range))
          .yuyuFont(.scaled(14, .medium, relativeTo: .subheadline, largest: 1))
      }
      Button(action: dates) {
        Image(icon: .calendar).font(Typography.icon(19))
          .foregroundStyle(custom ? Palette.primaryInk : Palette.ink2)
          .frame(width: 38, height: 38)
          .background(
            custom ? Palette.primaryBg : UsageStyle.card, in: RoundedRectangle(cornerRadius: 11, style: .continuous)
          )
          .overlay {
            if !custom {
              RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Palette.line, lineWidth: 1)
            }
          }
          .padding(.vertical, 3)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text("Choose dates"))
      .accessibilityAddTraits(custom ? .isSelected : [])
      .accessibilityIdentifier("usage-dates")
    }
    .padding(.bottom, 4)
  }
}

/// When the chosen plan window started and when it resets.
struct UsageWindowNote: View {
  let window: UsageWindow

  var body: some View {
    HStack(spacing: 6) {
      Image(icon: .info).font(Typography.icon(14)).foregroundStyle(Palette.faint)
      Text("\(Self.text(window.span)) (reset)").font(Typography.facts).foregroundStyle(Palette.ink3).monospacedDigit()
    }
    .padding(.bottom, 10)
    .accessibilityElement(children: .combine)
  }

  /// "Today 5:05 – 10:05", "Thu, Dec 17, 21:00 – Thu, Dec 24, 21:00".
  static func text(_ span: DayRange) -> String {
    let (from, to) = (UsageFormat.date(span.from), UsageFormat.date(span.to))
    let calendar = Calendar.current
    if calendar.isDate(from, inSameDayAs: to) {
      let hours = "\(UsageFormat.clock(span.from)) – \(UsageFormat.clock(span.to))"
      return calendar.isDateInToday(from) ? String(localized: "Today \(hours)") : hours
    }
    return
      "\(UsageFormat.weekdayDay(span.from)), \(UsageFormat.clock(span.from)) – \(UsageFormat.weekdayDay(span.to)), \(UsageFormat.clock(span.to))"
  }
}

/// Chips in a row that go on to the next line.
struct UsageWrap: Layout {
  var spacing: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let rows = rows(proposal.width ?? .infinity, subviews)
    return CGSize(width: proposal.width ?? rows.map(\.width).max() ?? 0, height: rows.reduce(0) { $0 + $1.height })
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var y = bounds.minY
    for row in rows(bounds.width, subviews) {
      var x = bounds.minX
      for (index, size) in row.items {
        subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
        x += size.width + spacing
      }
      y += row.height
    }
  }

  private func rows(_ width: CGFloat, _ subviews: Subviews) -> [(
    items: [(Int, CGSize)], width: CGFloat, height: CGFloat
  )] {
    var rows: [(items: [(Int, CGSize)], width: CGFloat, height: CGFloat)] = []
    for (index, subview) in subviews.enumerated() {
      var size = subview.sizeThatFits(.unspecified)
      size.width = min(size.width, width)
      if let last = rows.last, last.width + spacing + size.width <= width {
        rows[rows.count - 1].items.append((index, size))
        rows[rows.count - 1].width += spacing + size.width
        rows[rows.count - 1].height = max(last.height, size.height)
      } else {
        rows.append(([(index, size)], size.width, size.height))
      }
    }
    return rows
  }
}

// MARK: Figures

/// The kinds of token as one bar.
struct UsageMixBar: View {
  let values: [Double]

  var body: some View {
    Canvas { context, size in
      let shown = values.enumerated().filter { $0.element > 0 }
      let total = shown.reduce(0) { $0 + $1.element }
      guard total > 0 else { return }
      let gap: CGFloat = 1.5
      let room = size.width - gap * CGFloat(shown.count - 1) - 2 * CGFloat(shown.count)
      context.clip(to: Path(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 3))
      var x: CGFloat = 0
      for (index, value) in shown {
        let width = 2 + max(0, room) * CGFloat(value / total)
        context.fill(
          Path(CGRect(x: x, y: 0, width: width, height: size.height)), with: .color(Palette.usagePart(index)))
        x += width + gap
      }
    }
    .frame(height: 8)
    .accessibilityHidden(true)
  }
}

// MARK: While it reads

private struct UsageReadingRow: View {
  let model: UsagePageModel

  var body: some View {
    if let progress = model.importing {
      UsageImporting(progress: progress, logs: model.status?.logs ?? [], first: model.neverCounted)
    }
  }
}

/// A long read of the agents' logs, in one line: how much is read of what was found so far. While
/// there are no figures yet, also whose logs they are and from when. A short read shows nothing:
/// the figures move on by themselves.
struct UsageImporting: View {
  let progress: ScanProgress
  let logs: [UsageLogStatus]
  /// Nothing was ever counted, so the page below is still empty.
  let first: Bool
  @ScaledMetric(relativeTo: .subheadline) private var dotSize: CGFloat = 14

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      // The total grows as each agent's logs are found, so no bar: it would run back.
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 9) {
          title
          Spacer(minLength: 6)
          amount
        }
        VStack(alignment: .leading, spacing: 4) {
          title
          amount
        }
      }
      if first, let since {
        HStack(spacing: 5) {
          ForEach(marks, id: \.self) { AgentMark($0, size: 16).accessibilityHidden(true) }
          Text(verbatim: since).font(Typography.scaled(12.5, relativeTo: .caption)).tracking(-0.1)
            .foregroundStyle(Palette.ink3).padding(.leading, 3)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 13)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.usageWell, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .padding(.bottom, 8)
    .accessibilityElement(children: .combine)
  }

  private var title: some View {
    HStack(spacing: 9) {
      DotMatrix(phase: .read, size: dotSize, tint: Palette.ink3)
      Text("Reading the agents’ logs", tableName: "Yuyu")
        .font(Typography.scaled(15, .medium, relativeTo: .subheadline)).tracking(-0.22)
        .foregroundStyle(Palette.ink)
    }
  }

  private var amount: some View {
    Text(verbatim: "\(bytes(progress.doneBytes)) / \(bytes(progress.bytes))")
      .font(Typography.scaled(13.5, relativeTo: .footnote)).monospacedDigit().foregroundStyle(Palette.ink3)
      .contentTransition(.numericText())
  }

  private func bytes(_ count: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(count), countStyle: .file)
  }

  /// One mark an agent, however many accounts it has.
  private var marks: [String] {
    var seen: Set<String> = []
    return Array(
      logs.filter { $0.first != nil }.map { String($0.agentId.prefix { $0 != "~" }) }
        .filter { seen.insert($0).inserted }.prefix(5))
  }

  private var since: String? {
    logs.compactMap(\.first).min().map {
      String(localized: "Since \(UsageFormat.day($0)). Usage appears when the logs are read.", table: "Yuyu")
    }
  }
}

/// The figures and the trend before the first answer.
struct UsageWaiting: View {
  var body: some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 2), spacing: 8) {
      ForEach(0..<4, id: \.self) { _ in
        VStack(alignment: .leading) {
          UsagePulse(width: 58)
          Spacer(minLength: 0)
          UsagePulse(width: 92, height: 24)
          Spacer(minLength: 0)
          UsagePulse(height: 32)
          Spacer(minLength: 0)
          UsagePulse(width: 112)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(height: 152)
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
      }
    }
    .padding(.bottom, 8)
    VStack(alignment: .leading, spacing: 18) {
      UsagePulse(width: 110)
      UsagePulse(height: 150, radius: 8)
    }
    .padding(14)
    .background(Palette.usageWell, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .accessibilityElement()
    .accessibilityLabel(Text("Reading…"))
  }
}
