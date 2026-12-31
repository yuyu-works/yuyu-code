import SwiftUI
import YuyuKit

/// Every day of the last 12 months, shaded by its tokens, and what they add up to.
struct UsageActivityCard: View {
  let board: UsageBoard
  @State private var picked: Int?
  @Environment(\.dynamicTypeSize) private var typeSize

  private var activity: UsageBoard.Activity { board.activity }

  var body: some View {
    UsageCard(title: Text("Activity")) {
      if let picked, activity.days.indices.contains(picked) {
        UsageRead(
          name: UsageFormat.weekdayDay(activity.days[picked]),
          value: activity.tokens[picked] > 0
            ? UsageFormat.tokenFigure(Double(activity.tokens[picked])) : String(localized: "None"))
      } else {
        HStack(spacing: 3) {
          Text("Less").padding(.trailing, 3)
          ForEach(0..<5, id: \.self) { level in
            RoundedRectangle(cornerRadius: 3).fill(Palette.usageHeat(level)).frame(width: 11, height: 11)
          }
          Text(LocalizedStringResource("Activity scale: More", defaultValue: "More").shown).padding(.leading, 3)
        }
        .font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.ink3).lineLimit(1)
        .accessibilityHidden(true)
      }
    } content: {
      grid.padding(.top, 12)
      facts.padding(.top, 14).padding(.bottom, 2)
    }
    .sensoryFeedback(.selection, trigger: picked)
    .onChange(of: activity.days) { picked = nil }
  }

  // MARK: The days

  @State private var available: CGFloat = 324
  private let gap: CGFloat = 2.6
  private let head: CGFloat = 16
  private var pitch: CGFloat { max(gap + 1, (available + gap) / 26) }
  private var cell: CGFloat { pitch - gap }

  /// The place of the first day in its week, from the calendar's first weekday.
  private var lead: Int {
    guard let first = activity.days.first else { return 0 }
    let weekday = board.calendar.calendar.component(.weekday, from: UsageFormat.date(first)) - 1
    return (weekday - board.calendar.firstWeekday + 7) % 7
  }

  private var grid: some View {
    let weeks = (lead + activity.days.count + 6) / 7
    return ScrollView(.horizontal) {
      Canvas { context, size in draw(context, size) }
        .frame(width: max(0, CGFloat(weeks) * pitch - gap), height: head + 7 * pitch - gap)
        .contentShape(Rectangle())
        .onTapGesture(coordinateSpace: .local) { point in
          let row = Int((point.y - head) / pitch)
          let index = Int(point.x / pitch) * 7 + row - lead
          guard point.x >= 0, point.y >= head, (0..<7).contains(row), activity.days.indices.contains(index) else {
            return
          }
          picked = picked == index ? nil : index
        }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      available = $0
    }
    .scrollIndicators(.hidden)
    .defaultScrollAnchor(.trailing)
    .accessibilityElement()
    .accessibilityLabel(Text("Activity"))
    .accessibilityValue(Text(verbatim: spoken))
    .accessibilityAdjustableAction { direction in
      let last = activity.days.count - 1
      switch direction {
      case .increment: picked = min(last, (picked ?? last - 1) + 1)
      case .decrement: picked = max(0, (picked ?? last + 1) - 1)
      @unknown default: break
      }
    }
  }

  private var spoken: String {
    guard let picked, activity.days.indices.contains(picked) else {
      return String(localized: "\(activity.active) active days")
    }
    return
      "\(UsageFormat.weekdayDay(activity.days[picked])), \(UsageFormat.tokenFigure(Double(activity.tokens[picked])))"
  }

  private func draw(_ context: GraphicsContext, _ size: CGSize) {
    let calendar = ShownLanguage.calendar(board.calendar.calendar)
    let first = lead
    for (index, day) in activity.days.enumerated() {
      let place = first + index
      let (column, row) = (place / 7, place % 7)
      let x = CGFloat(column) * pitch
      if row == 0 {
        let date = UsageFormat.date(day)
        if calendar.component(.day, from: date) <= 7 {
          let month = date.formatted(.dateTime.month(.abbreviated).locale(ShownLanguage.locale))
          let label = context.resolve(Text(verbatim: month).font(.system(size: 11.5)).foregroundStyle(Palette.ink3))
          if x + label.measure(in: size).width <= size.width {
            context.draw(label, at: CGPoint(x: x, y: 0), anchor: .topLeading)
          }
        }
      }
      let rect = CGRect(x: x, y: head + CGFloat(row) * pitch, width: cell, height: cell)
      let shape = Path(roundedRect: rect, cornerRadius: 3)
      context.fill(shape, with: .color(Palette.usageHeat(activity.levels[index])))
      if index == picked {
        let border = Path(roundedRect: rect.insetBy(dx: 1, dy: 1), cornerRadius: 2)
        context.stroke(border, with: .color(Palette.control), lineWidth: 2)
      }
    }
  }

  // MARK: The sums

  private var facts: some View {
    let columns = Array(
      repeating: GridItem(.flexible(), spacing: 8, alignment: .topLeading), count: typeSize.isAccessibilitySize ? 1 : 3)
    let streaks = activity.streaks
    let current = Text("Current streak")
    let short =
      ShownLanguage.locale.language.languageCode == "zh"
      ? Text(verbatim: "当前连续").accessibilityLabel(current) : current
    return LazyVGrid(columns: columns, alignment: .leading, spacing: 14) {
      fact(Text("Daily average"), UsageFormat.tokenFigure(activity.average))
      fact(short, String(localized: "\(streaks.current) days"))
      if let weekday = activity.weekday {
        fact(
          Text("Busiest weekday"),
          ShownLanguage.calendar(board.calendar.calendar).shortStandaloneWeekdaySymbols[weekday.index], numeric: false
        )
        .accessibilityValue(Text(verbatim: UsageFormat.share(weekday.share)))
      } else {
        fact(Text("Busiest weekday"), "–", numeric: false)
      }
      fact(Text("Active days"), String(activity.active), total: UsageBoard.activityDays)
      if let longest = streaks.longest {
        fact(Text("Longest streak"), String(localized: "\(longest.days) days"))
          .accessibilityValue(Text("since \(UsageFormat.day(longest.from))"))
      } else {
        fact(Text("Longest streak"), "–", numeric: false)
      }
    }
  }

  private func fact(_ name: Text, _ value: String, numeric: Bool = true, total: Int? = nil) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      name.font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        (numeric
          ? UsageNumber.text(value, 17)
          : Text(verbatim: value).font(Typography.scaled(17, .semibold, relativeTo: .body)))
          .foregroundStyle(Palette.ink)
        if let total {
          UsageNumber.text("/ \(total)", 13, regular: true).foregroundStyle(Palette.ink3)
            .accessibilityLabel(Text("of \(total)"))
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
  }
}

/// The metric by hour of the day, with its peak highlighted.
struct UsageHoursCard: View {
  let hours: UsageBoard.Hours
  let board: UsageBoard
  @State private var picked: Int?
  @State private var width: CGFloat = 0

  var body: some View {
    let title =
      ShownLanguage.locale.language.languageCode == "zh"
      ? Text(verbatim: "一天里什么时候用").accessibilityLabel(Text("Time of day")) : Text("Time of day")
    UsageCard(title: title) {
      if let picked {
        UsageRead(
          name: span(picked),
          value: UsageWords.value(
            hours.values[picked], board.kind, currency: board.currency, symbols: board.currencySymbols))
      } else {
        Text("Busiest \(span(hours.peak))", tableName: "Yuyu")
          .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
    } content: {
      Canvas { context, size in draw(context, size) }
        .frame(height: 64)
        .onGeometryChange(for: CGFloat.self) {
          $0.size.width
        } action: {
          width = $0
        }
        .usageScrub { point, tapped in
          guard width > 0 else { return }
          let hour = min(23, max(0, Int((point.x + 1.5) / (width + 3) * 24)))
          picked = tapped && picked == hour ? nil : hour
        }
        .padding(.top, 14)
        .accessibilityElement()
        .accessibilityLabel(Text("Time of day"))
        .accessibilityValue(
          Text(
            verbatim: picked.map {
              let value = UsageWords.value(
                hours.values[$0], board.kind, currency: board.currency, symbols: board.currencySymbols)
              return "\(UsageFormat.axisHour($0)) – \(UsageFormat.axisHour($0 + 1)), \(value)"
            } ?? String(localized: "Busiest \(UsageFormat.axisHour(hours.peak))"))
        )
        .accessibilityAdjustableAction { direction in
          switch direction {
          case .increment: picked = min(23, (picked ?? hours.peak - 1) + 1)
          case .decrement: picked = max(0, (picked ?? hours.peak + 1) - 1)
          @unknown default: break
          }
        }
      ViewThatFits(in: .horizontal) {
        ticks([0, 6, 12, 18, 24])
        ticks([0, 12, 24])
        ticks([0, 24])
      }
      .font(Typography.scaled(11.5, relativeTo: .caption2)).foregroundStyle(Palette.ink3)
      .padding(.top, 6)
      .accessibilityHidden(true)
    }
    .sensoryFeedback(.selection, trigger: picked)
    .onChange(of: hours.values) { picked = nil }
  }

  private func ticks(_ hours: [Int]) -> some View {
    HStack(spacing: 0) {
      ForEach(hours, id: \.self) { hour in
        if hour > 0 { Spacer(minLength: 4) }
        Text(verbatim: "\(hour):00")
      }
    }
  }

  private func span(_ hour: Int) -> String {
    "\(hour):00–\(hour + 1):00"
  }

  private func draw(_ context: GraphicsContext, _ size: CGSize) {
    let most = max(hours.values.max() ?? 0, .leastNonzeroMagnitude)
    let step = (size.width + 3) / 24
    for (hour, value) in hours.values.enumerated() where value > 0 {
      let height = size.height * max(0.03, value / most)
      let rect = CGRect(
        x: CGFloat(hour) * step, y: size.height - height, width: max(1, step - 3), height: height)
      let strong = picked.map { $0 == hour } ?? (hour == hours.peak)
      var its = context
      if picked != nil, !strong { its.opacity = 0.5 }
      its.fill(
        Path(
          roundedRect: rect,
          cornerRadii: RectangleCornerRadii(topLeading: 2.5, topTrailing: 2.5)),
        with: .color(strong ? Palette.series[0] : Palette.ink.opacity(0.17)))
    }
  }
}
