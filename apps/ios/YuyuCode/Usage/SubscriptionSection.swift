import SwiftUI
import YuyuKit

/// The host computes the renewal date. Display its calendar components even after travelling.
struct SubscriptionWords {
  let plan: AgentStatus.Subscription
  let today: String

  init(_ plan: AgentStatus.Subscription, now: Date = .now) {
    self.plan = plan
    today = SubscriptionDay.string(now)
  }

  static func display(_ day: String) -> String {
    guard let date = SubscriptionDay.date(day) else { return day }
    return UsageFormat.day(date.timeIntervalSince1970 * 1000)
  }

  var left: Int? { plan.date.flatMap { SubscriptionDay.days(from: today, to: $0.day) } }

  var date: String {
    guard let date = plan.date else { return String(localized: "Set end date", table: "Yuyu") }
    // Keep future subscription dates compact across a year boundary.
    let label: String
    if let left, left >= 0, let day = SubscriptionDay.date(date.day) {
      label = day.formatted(.dateTime.month(.abbreviated).day())
    } else {
      label = Self.display(date.day)
    }
    return date.source == "estimated" ? String(localized: "Estimated date \(label)", table: "Yuyu") : label
  }

  var title: String {
    if let stopped = plan.stopped {
      return String(localized: "Ended \(UsageFormat.day(stopped.at))", table: "Yuyu")
    }
    guard let left else { return date }
    if left < 0 {
      return plan.date?.source == "estimated"
        ? String(localized: "Waiting for the next estimate", table: "Yuyu")
        : String(localized: "\(date) has passed", table: "Yuyu")
    }
    if left == 0 && !plan.renews { return String(localized: "Ends today", table: "Yuyu") }
    return plan.renews
      ? String(localized: "Renews \(date)", table: "Yuyu")
      : String(localized: "Ends \(date)", table: "Yuyu")
  }

  var remaining: String? {
    guard let left, left >= 0 else { return nil }
    if left == 1 { return String(localized: "1 day left", table: "Yuyu") }
    return String(localized: "\(left) days left", table: "Yuyu")
  }

  var source: String {
    guard let date = plan.date else { return String(localized: "No date in the sign-in", table: "Yuyu") }
    switch date.source {
    case "user": return String(localized: "Set by you", table: "Yuyu")
    case "estimated": return String(localized: "Estimated from the subscription start date.", table: "Yuyu")
    default:
      if let day = date.asOf { return String(localized: "As of \(Self.display(day))", table: "Yuyu") }
      return String(localized: "From the vendor’s sign-in", table: "Yuyu")
    }
  }

  static func badge(_ risk: SubscriptionRisk, left: Int?) -> String? {
    switch risk {
    case .login: return String(localized: "Sign in again", table: "Yuyu")
    case .stopped: return String(localized: "Ended", table: "Yuyu")
    case .soon:
      guard let left else { return nil }
      if left == 0 { return String(localized: "Ends today", table: "Yuyu") }
      if left == 1 { return String(localized: "Ends tomorrow", table: "Yuyu") }
      return String(localized: "Ends in \(left) days", table: "Yuyu")
    case .other: return nil
    }
  }
}

struct SubscriptionBadge: View {
  let text: String
  let stopped: Bool

  var body: some View {
    Text(verbatim: text).font(Typography.scaled(12.5, .medium, relativeTo: .caption))
      .foregroundStyle(stopped ? Palette.danger : Palette.att)
      .padding(.horizontal, 8).frame(minHeight: 22)
      .background(stopped ? Palette.dangerTint : Palette.attTint, in: Capsule())
  }
}

struct SubscriptionWebsite: View {
  let agentId: String

  static func url(for id: String) -> URL? {
    switch AgentMark.harness(id) {
    case "claude-code": URL(string: "https://claude.ai/settings/billing")
    case "codex": URL(string: "https://chatgpt.com/#settings/Billing")
    default: nil
    }
  }

  var body: some View {
    if let url = Self.url(for: agentId) {
      Link(destination: url) {
        HStack(spacing: 4) {
          Text("Open website", tableName: "Yuyu")
          Image(icon: .external).font(Typography.icon(14)).accessibilityHidden(true)
        }
      }
    }
  }
}

/// Shared by the quota drawer and the agent's own settings. Scope the view's state to the
/// original account, even when the host reuses its agent id after another sign-in.
struct SubscriptionSection: View {
  let host: HostModel
  let agent: AgentStatus
  let plan: AgentStatus.Subscription
  var overview: QuotaAccountInfo?
  private var inDrawer: Bool { overview != nil }
  let changeAccount: () -> Void
  @Environment(AppModel.self) private var app
  @State private var editing = false
  @State private var selection = Date.now
  @State private var working = false
  @State private var failed: [SubscriptionTarget] = []
  @State private var retry: SubscriptionChange?
  @State private var checkFailed = false
  @State private var operation: Task<Void, Never>?

  private var words: SubscriptionWords { SubscriptionWords(plan) }
  private var stopped: Bool { plan.stopped != nil }
  private var soon: Bool { SubscriptionRisk(plan, expired: false, today: words.today) == .soon }

  private var targets: [SubscriptionTarget] {
    let readings = app.planReadings
    let key = readings.accountKey(of: agent)
    return app.hosts.flatMap { computer -> [SubscriptionTarget] in
      guard available(computer) else { return [] }
      return computer.agents.compactMap { item in
        guard key != nil || (computer === host && item.id == agent.id) else { return nil }
        return SubscriptionTarget(host: computer.id, agent: item, account: key, readings: readings)
      }
    }
  }

  private var editable: [SubscriptionTarget] { targets.filter(\.canEdit) }

  private func available(_ computer: HostModel) -> Bool {
    computer.state.isConnected && computer.known.contains(.agents) && computer.gaps[.agents] == nil
  }

  private func current(_ target: SubscriptionTarget) -> HostClient? {
    guard let computer = app.host(target.host), available(computer),
      let item = computer.agents.first(where: { $0.id == target.agentId }),
      target.matches(item, readings: app.planReadings)
    else { return nil }
    return computer.client
  }

  private var stillHere: Bool {
    app.host(host.id) === host
      && host.agents.contains {
        $0.id == agent.id && $0.accountIdentity == agent.accountIdentity && $0.subscription != nil
      }
  }

  private func names(_ items: [SubscriptionTarget]) -> String {
    var ids: Set<String> = []
    return items.compactMap { ids.insert($0.host).inserted ? app.host($0.host)?.displayName : nil }
      .formatted(.list(type: .and))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let overview {
        summary(overview)
        controls.padding(.horizontal, 16).quotaSurface()
      } else {
        controls
      }
    }
    .font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.ink)
    .multilineTextAlignment(.leading)
    .drawer(isPresented: $editing) { editor }
    .onDisappear { if !editing { operation?.cancel() } }
  }

  private func summary(_ info: QuotaAccountInfo) -> QuotaAccountInfo {
    var info = info
    if !stopped && !editable.isEmpty && !working { info.edit = edit }
    return info
  }

  private func edit() {
    selection = plan.date.flatMap { SubscriptionDay.date($0.day) } ?? .now
    editing = true
  }

  private var controls: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !inDrawer {
        header.padding(.vertical, 14)
      } else {
        Text(verbatim: explanation).font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3).padding(.vertical, 10)
        if stopped { actions.padding(.bottom, 10).buttonStyle(QuotaPill()) }
      }
      if stopped || soon {
        Divider()
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) {
            impact
            Spacer(minLength: 0)
            change
          }
          VStack(alignment: .leading, spacing: 6) {
            impact
            change
          }
        }.padding(.vertical, 9)
      }
      if !stopped {
        if app.planReadings.accountKey(of: agent) != nil {
          Toggle(isOn: Binding(get: { plan.renews }, set: { save(.renews($0)) })) {
            VStack(alignment: .leading, spacing: 3) {
              Text("Renews automatically", tableName: "Yuyu")
              Text("Skip advance reminders. You’ll still hear if it stops.", tableName: "Yuyu")
                .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
            }
          }
          .toggleStyle(.soft).padding(.vertical, 9)
          .disabled(working || editable.isEmpty)
          if plan.renewsSet == true {
            Button {
              save(.renews(nil))
            } label: {
              Text("Use default reminder setting", tableName: "Yuyu")
            }
            .buttonStyle(.quiet(.small, pill: true)).disabled(working || editable.isEmpty)
          }
          if !inDrawer {
            Divider()
            Button(action: edit) {
              row(Text(plan.date == nil ? "Set end date" : "Change date", tableName: "Yuyu"), .chevronRight)
            }.buttonStyle(.plain).disabled(working || editable.isEmpty)
          }
        }
        if !inDrawer, let url = SubscriptionWebsite.url(for: agent.id) {
          Divider()
          Link(destination: url) {
            row(Text("Manage subscription", tableName: "Yuyu"), .external)
          }.buttonStyle(.plain)
        }
      }
      if !editing { feedback }
    }
  }

  private func row(_ text: Text, _ icon: ImageResource) -> some View {
    HStack {
      text
      Spacer()
      Image(icon: icon).font(Typography.icon(15)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
    }.padding(.vertical, 9).frame(minHeight: 50).contentShape(Rectangle())
  }

  private var change: some View {
    Button(action: changeAccount) {
      HStack(spacing: 6) {
        Text("Choose another account", tableName: "Yuyu")
        if inDrawer {
          Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint).accessibilityHidden(true)
        }
      }
    }
    .buttonStyle(.quiet(.small, pill: true))
  }

  private var explanation: String {
    if let ended = plan.stopped {
      let detected =
        Calendar.current.isDateInYesterday(UsageFormat.date(ended.at))
        ? UsageFormat.readAt(ended.at) : UsageFormat.monthDayTime(ended.at)
      return String(localized: "Not renewed or payment failed. New sessions can’t start.", table: "Yuyu")
        + " " + String(localized: "Detected \(detected)", table: "Yuyu")
    }
    var parts: [String] = []
    if words.left == 0 && !plan.renews {
      parts.append(words.date)
    } else if let remaining = words.remaining {
      parts.append(remaining)
    }
    parts.append(words.source)
    if plan.date?.source == "exact", (words.left ?? 0) < 0 {
      parts.append(String(localized: "No new date has been confirmed.", table: "Yuyu"))
    } else if soon {
      parts.append(String(localized: "New sessions can’t start after that.", table: "Yuyu"))
    }
    return parts.joined(separator: " · ")
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(verbatim: words.title).font(Typography.scaled(20, .semibold, relativeTo: .title3)).tracking(-0.4)
        .foregroundStyle(stopped ? Palette.danger : soon ? Palette.att : Palette.ink)
      Text(verbatim: explanation).font(Typography.scaled(13, relativeTo: .footnote)).lineSpacing(2)
        .foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
      if stopped {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 12) { actions }
          VStack(alignment: .leading, spacing: 8) { actions }
        }.buttonStyle(.secondary(.small, pill: true)).padding(.top, 9)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private var actions: some View {
    Button {
      check()
    } label: {
      Text("Recheck", tableName: "Yuyu")
    }
    .disabled(working || targets.isEmpty)
    if !inDrawer { SubscriptionWebsite(agentId: agent.id) }
  }

  @ViewBuilder private var impact: some View {
    if plan.routines != nil || plan.bots != nil {
      VStack(alignment: .leading, spacing: 3) {
        Text(stopped ? "Already stopped" : "Will stop at expiry", tableName: "Yuyu")
        if let count = plan.routines { Text("Scheduled tasks: \(count)", tableName: "Yuyu") }
        if let count = plan.bots { Text("Bots affected: \(count)", tableName: "Yuyu") }
      }.font(Typography.scaled(14, relativeTo: .subheadline))
    }
  }

  @ViewBuilder private var feedback: some View {
    if working {
      ProgressView()
    } else if let retry, !failed.isEmpty {
      Text("Couldn’t save on \(names(failed)).", tableName: "Yuyu").foregroundStyle(Palette.danger)
      Button("Try again") { save(retry) }.buttonStyle(.quiet(.small, pill: true))
    } else if checkFailed {
      Text("Couldn’t read plan usage").foregroundStyle(Palette.danger)
    }
  }

  private var editor: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("When does it end?", tableName: "Yuyu"))
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          DatePicker(selection: $selection, displayedComponents: .date) {
            Text("When does it end?", tableName: "Yuyu")
          }
          .datePickerStyle(.graphical).environment(\.calendar, SubscriptionDay.calendar())
          .background(Palette.card, in: RoundedRectangle(cornerRadius: 18)).disabled(working)
          Text("Choose the day shown on the website. Saves only on \(names(editable)).", tableName: "Yuyu")
            .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          if SubscriptionDay.string(selection) < words.today {
            Text("This date has already passed.", tableName: "Yuyu").foregroundStyle(Palette.warning)
          }
          feedback
          Button {
            save(.day(SubscriptionDay.string(selection)))
          } label: {
            Text("Save as \(SubscriptionWords.display(SubscriptionDay.string(selection)))", tableName: "Yuyu")
              .frame(maxWidth: .infinity, minHeight: 40)
          }.buttonStyle(.primary(fill: true, pill: true)).disabled(working || editable.isEmpty)
          Button {
            save(.day(nil))
          } label: {
            Text("Use the reported date", tableName: "Yuyu").frame(maxWidth: .infinity, minHeight: 40)
          }.buttonStyle(.quiet(.small, pill: true)).disabled(working || editable.isEmpty)
        }.padding(16)
      }
    }.drawerHeight(.half(620))
  }

  private func save(_ change: SubscriptionChange) {
    guard !working, stillHere else { return }
    let destinations = retry == change ? failed : editable
    guard !destinations.isEmpty else { return }
    let generation = host.welcomeGeneration
    let connections = Dictionary(uniqueKeysWithValues: app.hosts.map { ($0.id, $0.welcomeGeneration) })
    working = true
    checkFailed = false
    operation = Task {
      defer { working = false }
      let errors = await change.write(to: destinations) { target in
        guard stillHere, host.welcomeGeneration == generation,
          let before = connections[target.host], app.host(target.host)?.welcomeGeneration == before
        else { return nil }
        return current(target)
      }
      guard !Task.isCancelled, stillHere, host.welcomeGeneration == generation else { return }
      failed = errors
      retry = errors.isEmpty ? nil : change
      if errors.isEmpty, case .day = change { editing = false }
    }
  }

  private func check() {
    guard !working, stillHere else { return }
    working = true
    let destinations = targets
    operation = Task {
      defer { working = false }
      checkFailed = false
      for item in destinations {
        guard !Task.isCancelled, stillHere, let client = current(item) else { return }
        do { try await client.refreshLimits(item.agentId) } catch { checkFailed = true }
      }
    }
  }
}
