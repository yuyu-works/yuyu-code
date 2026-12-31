import SwiftUI
import YuyuKit

struct QuotaFleet {
  let byID: [String: QuotaCard]
  let groups: [UsagePageRules.Agent]
  let ordered: [QuotaCard]
  let kinds: [String: [QuotaCard]]
  let resets: [Int]
  let due: [Int]
  let counts: [String: Int]
  let cells: [[Cell]]

  struct Cell: Equatable {
    let id, kind: String
    let shade: Int
    var ink: Color {
      switch kind {
      case "used": Palette.usageBad
      case "early", "need": Palette.usageWarn
      case "blank": UsageStyle.quiet
      default: UsageStyle.plot[0].opacity([0.15, 0.32, 0.52, 0.74, 1][shade])
      }
    }
  }

  init(accounts: [UsagePageRules.Account], cards: [QuotaCard], now: Double) {
    let lookup = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    byID = lookup
    groups = UsagePageRules.agents(accounts)
    ordered = UsagePageRules.order(accounts).compactMap { lookup[$0.id] }
    kinds = Dictionary(grouping: ordered) { $0.account.kind }
    counts = UsagePageRules.count(accounts)
    resets = UsagePageRules.resetRows(accounts, now: now, calendar: .current).map(\.total)
    due = UsagePageRules.dueRows(accounts)
    cells = groups.map { row in
      row.ids.compactMap { id in
        guard let account = lookup[id]?.account else { return nil }
        return Cell(id: id, kind: account.kind, shade: account.shade)
      }
    }
  }

  static func key(_ group: UsagePageRules.Agent) -> String {
    group.agent.map { "agent/" + $0 } ?? "other"
  }

  static func name(_ group: UsagePageRules.Agent, _ names: UsageNames) -> String {
    if let key = group.agent { return names.hosts.first?.harnessName(key) ?? key }
    return String(localized: "\(group.kinds ?? 0) other agents", table: "Yuyu")
  }

  static func label(_ key: String) -> String {
    switch key {
    case "need": String(localized: "Needs attention", table: "Yuyu")
    case "used": String(localized: "Used up")
    case "early": String(localized: "Running low", table: "Yuyu")
    case "ok": String(localized: "Enough", table: "Yuyu")
    case "blank": String(localized: "No reading", table: "Yuyu")
    default: String(localized: "All")
    }
  }
}

struct FleetFilter: Equatable {
  var kind = "all"
  var group: String?
  var searching = false
  var query = ""
}

struct FleetTabs: View {
  let fleet: QuotaFleet
  @Binding var filter: FleetFilter

  var body: some View {
    Segmented(
      selection: Binding(
        get: { filter.kind },
        set: {
          filter.kind = $0; filter.group = nil
        }),
      options: ["all", "need", "used", "early", "ok"], small: true, track: UsageStyle.track(), height: 34,
      thumb: UsageStyle.pair(0xffffff, 0x4b4b50)
    ) { key in
      HStack(spacing: 2) {
        Text(verbatim: QuotaFleet.label(key))
        if let count = fleet.counts[key], count > 0 {
          UsageNumber.text(String(count), 12).foregroundStyle(Palette.ink3)
        }
      }.minimumScaleFactor(0.55)
    }
    .padding(.vertical, 8).padding(.horizontal, 16).background(UsageStyle.ground).padding(.horizontal, -16)
  }
}

/// Grid coordinates are shared by drawing, tapping, and the moving outline.
private struct FleetGeometry: Equatable {
  let width: CGFloat
  let fit: UsagePageRules.Fit?
  let offsets: [CGFloat]
  let height: CGFloat
  private let header: CGFloat = 35

  init(counts: [Int], width: CGFloat) {
    self.width = width
    let fit = UsagePageRules.fit(counts, width: Int(width), height: 212, from: 18)
    self.fit = fit
    var y: CGFloat = 0
    var offsets: [CGFloat] = []
    for count in counts {
      offsets.append(y)
      y += header + CGFloat(fit?.height(count) ?? 12)
    }
    self.offsets = offsets
    height = y
  }

  private var dx: CGFloat {
    guard let fit, fit.columns > 1 else { return width }
    return (width - CGFloat(fit.size)) / CGFloat(fit.columns - 1)
  }

  func rect(_ group: Int, _ index: Int, count: Int) -> CGRect {
    let y = offsets[group] + header
    guard let fit else {
      let step = width / CGFloat(max(1, count))
      return CGRect(x: CGFloat(index) * step, y: y, width: step, height: 12)
    }
    return CGRect(
      x: CGFloat(index % fit.columns) * dx, y: y + CGFloat(index / fit.columns * (fit.size + fit.gap)),
      width: CGFloat(fit.size), height: CGFloat(fit.size))
  }

  struct Hit: Equatable {
    let id: String
    let rect: CGRect
  }

  func hit(_ point: CGPoint, _ rows: [[QuotaFleet.Cell]]) -> Hit? {
    guard width > 0, let group = offsets.lastIndex(where: { point.y >= $0 + header }) else { return nil }
    let row = rows[group]
    let index: Int
    if let fit {
      let y = Int(point.y - offsets[group] - header) / (fit.size + fit.gap)
      index = y * fit.columns + min(fit.columns - 1, max(0, Int(point.x / max(1, dx))))
    } else {
      index = Int(point.x / width * CGFloat(row.count))
    }
    guard row.indices.contains(index) else { return nil }
    let frame = rect(group, index, count: row.count)
    guard frame.insetBy(dx: -3, dy: -3).contains(point) else { return nil }
    return Hit(id: row[index].id, rect: frame)
  }
}

private struct FleetPaint: View, Equatable {
  let cells: [[QuotaFleet.Cell]]
  let geometry: FleetGeometry
  let kind: String
  let selectedGroup: Int?

  var body: some View {
    Canvas { context, _ in
      for (g, row) in cells.enumerated() {
        for (index, cell) in row.enumerated() {
          let rect = geometry.rect(g, index, count: row.count)
          let dim = (kind != "all" && kind != cell.kind) || (selectedGroup != nil && selectedGroup != g)
          let ink = cell.ink.opacity(dim ? 0.18 : 1)
          if geometry.fit == nil {
            context.fill(Path(rect), with: .color(ink))
          } else {
            let path = Path(roundedRect: rect.insetBy(dx: 0.7, dy: 0.7), cornerRadius: min(4, rect.width / 4))
            if cell.kind == "need" {
              context.stroke(path, with: .color(ink), lineWidth: 1.5)
            } else {
              context.fill(Path(roundedRect: rect, cornerRadius: min(4, rect.width / 4)), with: .color(ink))
            }
          }
        }
      }
    }
  }
}

struct FleetSummary: View {
  let fleet: QuotaFleet
  let names: UsageNames
  let filter: FleetFilter
  let now: Double
  let show: (String) -> Void
  @State private var width: CGFloat = 340
  @AppStorage(PlanLimitDisplayMode.storageKey) private var mode = PlanLimitDisplayMode.used
  @State private var hit: FleetGeometry.Hit?

  var body: some View {
    let selected = filter.group.flatMap { key in fleet.groups.firstIndex { QuotaFleet.key($0) == key } }
    let geometry = FleetGeometry(counts: fleet.groups.map(\.count), width: width)
    VStack(alignment: .leading, spacing: 0) {
      heading.frame(minHeight: 58, alignment: .leading)
      ZStack(alignment: .topLeading) {
        FleetPaint(cells: fleet.cells, geometry: geometry, kind: filter.kind, selectedGroup: selected).equatable()
        ForEach(fleet.groups.indices, id: \.self) { index in
          header(fleet.groups[index]).offset(y: geometry.offsets[index])
        }
        if let hit {
          RoundedRectangle(cornerRadius: 4).stroke(Palette.ink, lineWidth: 1.5)
            .frame(width: hit.rect.width + 4, height: hit.rect.height + 4)
            .position(x: hit.rect.midX, y: hit.rect.midY)
        }
      }
      .frame(height: geometry.height)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        width = $0
      }
      .contentShape(Rectangle())
      .onTapGesture(coordinateSpace: .local) { point in
        if let id = geometry.hit(point, fleet.cells)?.id { show(id) }
      }
      .modifier(UsageReader(read: $hit) { geometry.hit($0, fleet.cells) })
      .accessibilityElement(children: .contain)
      legend.padding(.top, 14)
    }
    .padding(16).usageSurface(22)
  }

  @ViewBuilder private var heading: some View {
    if let hit, let card = fleet.byID[hit.id] {
      Text(verbatim: card.name).font(.headline).lineLimit(1).truncationMode(.middle)
      Text(verbatim: card.fleetStatus(now, left: mode.showsRemaining)).font(Typography.facts).foregroundStyle(
        Palette.ink2
      ).lineLimit(1)
    } else {
      let ready = fleet.counts["ok", default: 0] + fleet.counts["early", default: 0]
      Text("\(UsageNumber.text(String(ready), 27)) accounts ready", tableName: "Yuyu")
        .font(Typography.scaled(20, .semibold, relativeTo: .headline)).lineLimit(1).minimumScaleFactor(0.65)
      let used = fleet.counts["used", default: 0]
      let need = fleet.counts["need", default: 0]
      HStack(spacing: 8) {
        if used > 0 { Text("\(used) used up", tableName: "Yuyu") }
        if need > 0 { Text("\(need) need your attention", tableName: "Yuyu") }
        if used + need == 0 { Text("\(fleet.ordered.count) accounts", tableName: "Yuyu") }
      }.font(Typography.facts).foregroundStyle(Palette.ink2)
    }
  }

  private func header(_ row: UsagePageRules.Agent) -> some View {
    HStack(spacing: 5) {
      if let key = row.agent { AgentMark(key, size: 16) }
      Text(verbatim: QuotaFleet.name(row, names))
      UsageNumber.text(String(row.count), 14).foregroundStyle(Palette.ink3)
      Spacer(minLength: 0)
      if let avg = row.average {
        Text("Average used \(avg)%", tableName: "Yuyu").foregroundStyle(Palette.ink3)
      }
    }.font(Typography.scaled(13, .medium, relativeTo: .footnote)).lineLimit(1).minimumScaleFactor(0.65)
      .frame(height: 35).accessibilityElement(children: .combine)
  }

  private var legend: some View {
    HStack(spacing: 3) {
      Text("Less")
      ForEach(0..<5, id: \.self) { n in
        RoundedRectangle(cornerRadius: 2).fill(QuotaFleet.Cell(id: "", kind: "ok", shade: n).ink).frame(
          width: 10, height: 10)
      }
      Text(LocalizedStringResource("Activity scale: More", defaultValue: "More").shown)
      ForEach(["early", "used", "need"], id: \.self) { kind in
        let ink = QuotaFleet.Cell(id: "", kind: kind, shade: 0).ink
        RoundedRectangle(cornerRadius: 2).fill(kind == "need" ? .clear : ink)
          .overlay { RoundedRectangle(cornerRadius: 2).strokeBorder(ink) }.frame(width: 10, height: 10).padding(
            .leading, 4)
        Text(verbatim: QuotaFleet.label(kind))
      }
    }.font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.ink3).lineLimit(1).minimumScaleFactor(
      0.55)
  }
}
