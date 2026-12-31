import SwiftUI
import YuyuKit

struct QuotaFleet {
  let byID: [String: QuotaCard]
  let groups: [UsagePageRules.Agent]
  let ready: [UsagePageRules.Agent]
  let ordered: [QuotaCard]
  let kinds: [String: [QuotaCard]]
  let resets: [Int]
  let due: [Int]
  let counts: [String: Int]
  let cells: [[Cell]]

  struct Cell: Equatable {
    let id, kind: String
    var agent: String = ""
    let shade: Int
    func ink(_ scheme: ColorScheme) -> Color {
      switch kind {
      case "used", "need": Palette.limitBad
      case "early": Palette.limitWarn
      case "blank": UsageStyle.quiet
      default:
        Palette.limitOk.opacity(
          scheme == .dark ? [0.14, 0.29, 0.47, 0.69, 1][shade] : [0.15, 0.32, 0.52, 0.74, 1][shade])
      }
    }
  }

  init(accounts: [UsagePageRules.Account], cards: [QuotaCard], now: Double) {
    let lookup = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    byID = lookup
    groups = UsagePageRules.agents(accounts)
    ready = UsagePageRules.agents(accounts.filter { $0.kind == "ok" }, max: .max)
    ordered = UsagePageRules.order(accounts).compactMap { lookup[$0.id] }
    kinds = Dictionary(grouping: ordered) { $0.account.kind }
    counts = UsagePageRules.count(accounts)
    resets = UsagePageRules.resetRows(accounts, now: now, calendar: .current).map(\.total)
    due = UsagePageRules.dueRows(accounts)
    cells = groups.map { row in
      row.ids.compactMap { id in
        guard let account = lookup[id]?.account else { return nil }
        return Cell(id: id, kind: account.kind, agent: account.agent, shade: account.shade)
      }
    }
  }

  static func key(_ group: UsagePageRules.Agent) -> String {
    group.agent.map { "agent/" + $0 } ?? "other"
  }

  static func name(_ group: UsagePageRules.Agent, _ names: UsageNames) -> String {
    if let key = group.agent {
      for host in names.hosts {
        if let agent = host.agents.first(where: { ($0.harnessId ?? AgentMark.harness($0.id)) == key }) {
          return AgentHarnessNaming.resolve(agentId: agent.id, agents: host.agents) { _ in product(key) }
        }
      }
      return product(key)
    }
    return String(localized: "\(group.kinds ?? 0) other agents", table: "Yuyu")
  }

  private static func product(_ key: String) -> String {
    switch key {
    case "codex": "Codex"
    case "claude-code", "claude": "Claude Code"
    case "google": "Google"
    case "gemini": "Gemini CLI"
    case "antigravity": "Antigravity"
    case "opencode": "OpenCode"
    case "kimi": "Kimi"
    case "pi": "Pi"
    default: AgentMark.harness(key)
    }
  }

  static func label(_ key: String) -> String {
    switch key {
    case "need": String(localized: "Action", table: "Yuyu")
    case "used": String(localized: "Used up", table: "Yuyu")
    case "early": String(localized: "Low", table: "Yuyu")
    case "ok": String(localized: "Enough", table: "Yuyu")
    case "blank": String(localized: "Pending", table: "Yuyu")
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
    ViewThatFits(in: .horizontal) {
      tabs(13.5)
      tabs(13)
      ScrollView(.horizontal) { tabs(13, scrolling: true) }.scrollIndicators(.hidden)
    }
    .padding(.vertical, 8).padding(.horizontal, 16).background(UsageStyle.ground).padding(.horizontal, -16)
  }

  private func tabs(_ size: CGFloat, scrolling: Bool = false) -> some View {
    let choice = Binding<String>(
      get: { filter.kind },
      set: { filter.kind = $0; filter.group = nil })
    // In the overflow layout horizontal movement belongs to the scroll view.
    let drag: ((String, Bool) -> Void)? = scrolling ? { _, _ in } : nil
    return Segmented(
      selection: choice, options: ["all", "need", "used", "early", "ok"],
      small: true, track: UsageStyle.track(), height: 34,
      thumb: UsageStyle.pair(0xffffff, 0x4b4b50), dragSelection: drag
    ) { key in
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text(verbatim: QuotaFleet.label(key))
          .font(Typography.scaled(size, key == filter.kind ? .semibold : .medium, relativeTo: .subheadline))
        if let count = fleet.counts[key] {
          Text(verbatim: String(count)).font(Typography.scaled(size - 1, .medium, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3)
        }
      }.fixedSize(horizontal: true, vertical: false)
    }
  }
}

/// Grid coordinates are shared by drawing, tapping, and the moving outline.
private struct FleetGeometry: Equatable {
  let width: CGFloat
  let fit: UsagePageRules.Fit?
  let offsets: [CGFloat]
  let height: CGFloat
  let header: CGFloat

  init(counts: [Int], width: CGFloat, header: CGFloat = 35) {
    self.header = header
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
  let selectedAgent: String?
  let scheme: ColorScheme

  var body: some View {
    Canvas { context, _ in
      for (g, row) in cells.enumerated() {
        for (index, cell) in row.enumerated() {
          let rect = geometry.rect(g, index, count: row.count)
          let dim = (kind != "all" && kind != cell.kind) || (selectedAgent != nil && selectedAgent != cell.agent)
          let ink = cell.ink(scheme).opacity(dim ? 0.18 : 1)
          if geometry.fit == nil {
            context.fill(Path(rect), with: .color(ink))
          } else {
            let path = Path(roundedRect: rect.insetBy(dx: 0.75, dy: 0.75), cornerRadius: min(4, rect.width / 4))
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
  @Environment(\.colorScheme) private var scheme
  @Environment(\.quotaCurrencySymbols) private var symbols
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

  var body: some View {
    let selected = filter.group.flatMap { key in fleet.ready.first { QuotaFleet.key($0) == key }?.agent }
    let geometry = FleetGeometry(counts: fleet.groups.map(\.count), width: width, header: max(35, 35 * scale))
    VStack(alignment: .leading, spacing: 0) {
      heading.padding(.bottom, 6)
      ZStack(alignment: .topLeading) {
        FleetPaint(cells: fleet.cells, geometry: geometry, kind: filter.kind, selectedAgent: selected, scheme: scheme)
          .equatable()
        ForEach(fleet.groups.indices, id: \.self) { index in
          header(fleet.groups[index]).frame(height: geometry.header).offset(y: geometry.offsets[index])
        }
        if let hit {
          let radius = geometry.fit == nil ? 0 : min(4, hit.rect.width / 4)
          RoundedRectangle(cornerRadius: radius + 2.4).stroke(Palette.ink, lineWidth: 2)
            .frame(width: hit.rect.width + 6, height: hit.rect.height + 6)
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

  private var heading: some View {
    // Reserve the same space for the summary and the reading as the finger crosses the grid.
    let chinese = ShownLanguage.locale.language.languageCode == "zh"
    let lines = width / scale < 230 ? 3 : width / scale < 320 || !chinese ? 2 : 1
    let card = hit.flatMap { fleet.byID[$0.id] }
    return VStack(alignment: .leading, spacing: 2) {
      Group {
        if let card {
          HStack(spacing: 8) {
            AgentMark(card.card.agentId, size: 24)
            Text(verbatim: card.name).font(Typography.scaled(23, .semibold, relativeTo: .body))
              .lineLimit(1).truncationMode(.middle)
          }
        } else {
          let ready = fleet.counts["ok", default: 0] + fleet.counts["early", default: 0]
          QuotaHeadline.ready(ready, size: 26)
            .font(Typography.scaled(26, .semibold, relativeTo: .body)).tracking(-0.9)
        }
      }.frame(height: 34 * scale)
      let detail = card?.fleetStatus(now, left: mode.showsRemaining, symbols: symbols) ?? Text(verbatim: summary)
      detail.font(Typography.scaled(14, relativeTo: .body)).foregroundStyle(Palette.ink3)
        .lineLimit(lines).frame(height: 19 * CGFloat(lines) * scale, alignment: .topLeading)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }

  private var summary: String {
    var notes: [String] = []
    if let n = fleet.counts["used"], n > 0 { notes.append(String(localized: "\(n) used up", table: "Yuyu")) }
    if let n = fleet.counts["need"], n > 0 { notes.append(String(localized: "\(n) need your attention", table: "Yuyu")) }
    if let n = fleet.counts["blank"], n > 0 { notes.append(String(localized: "\(n) pending", table: "Yuyu")) }
    if notes.isEmpty { return String(localized: "\(fleet.ordered.count) accounts", table: "Yuyu") }
    return notes.joined(separator: String(localized: "Usage separator", table: "Yuyu"))
  }

  private func header(_ row: UsagePageRules.Agent) -> some View {
    HStack(spacing: 5) {
      if let key = row.agent { AgentMark(key, size: 16) }
      Text(verbatim: QuotaFleet.name(row, names))
      UsageNumber.text(String(row.count), 14).foregroundStyle(Palette.ink3)
      Spacer(minLength: 0)
      if let avg = row.average {
        Text("Average used \(avg)%", tableName: "Yuyu")
          .font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.ink3)
      }
    }.font(Typography.scaled(14, .semibold, relativeTo: .body)).lineLimit(1)
      .accessibilityElement(children: .combine)
  }

  private var legend: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 4) {
        scaleKey
        Spacer(minLength: 0)
        key("early")
        Spacer(minLength: 0)
        key("used")
        Spacer(minLength: 0)
        key("need")
      }
      VStack(alignment: .leading, spacing: 6) {
        HStack { scaleKey; Spacer(); key("early") }
        HStack { key("used"); Spacer(); key("need") }
      }
    }.font(Typography.scaled(11.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
  }

  private var scaleKey: some View {
    HStack(spacing: 2) {
      Text("Less used", tableName: "Yuyu")
      ForEach(0..<5, id: \.self) { n in
        RoundedRectangle(cornerRadius: 2).fill(QuotaFleet.Cell(id: "", kind: "ok", shade: n).ink(scheme))
          .frame(width: 9, height: 9)
      }
      Text(LocalizedStringResource("Activity scale: More", defaultValue: "More").shown)
    }
  }

  private func key(_ kind: String) -> some View {
    let ink = QuotaFleet.Cell(id: "", kind: kind, shade: 0).ink(scheme)
    return HStack(spacing: 3) {
      RoundedRectangle(cornerRadius: 2).fill(kind == "need" ? .clear : ink)
        .overlay { RoundedRectangle(cornerRadius: 2).strokeBorder(ink, lineWidth: 1.5) }
        .frame(width: 9, height: 9)
      Text(verbatim: QuotaFleet.label(kind))
    }
  }
}
