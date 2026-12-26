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
    let label = Self.display(date.day)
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
    Text(verbatim: text).font(.caption.weight(.medium))
      .foregroundStyle(stopped ? Palette.danger : Palette.att)
      .padding(.horizontal, 8).padding(.vertical, 3)
      .background(stopped ? Palette.dangerTint : Palette.attTint, in: Capsule())
  }
}

struct SubscriptionWebsite: View {
  let agentId: String

  var body: some View {
    if AgentMark.harness(agentId) == "claude-code", let url = URL(string: "https://claude.ai/settings/billing") {
      Link(destination: url) {
        HStack(spacing: 4) {
          Text("Open website", tableName: "Yuyu")
          Image(systemName: "arrow.up.right").accessibilityHidden(true)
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
      header
      if stopped || soon {
        impact
        Button(action: changeAccount) { Text("Choose another account", tableName: "Yuyu") }
          .buttonStyle(.borderless)
      }
      if !stopped, app.planReadings.accountKey(of: agent) != nil {
        Divider()
        Toggle(isOn: Binding(get: { plan.renews }, set: { save(.renews($0)) })) {
          VStack(alignment: .leading, spacing: 3) {
            Text("Renews automatically", tableName: "Yuyu")
            Text("Skip advance reminders. You’ll still hear if it stops.", tableName: "Yuyu")
              .font(.footnote).foregroundStyle(Palette.ink3)
          }
        }
        .disabled(working || editable.isEmpty)
        if plan.renewsSet == true {
          Button {
            save(.renews(nil))
          } label: {
            Text("Use default reminder setting", tableName: "Yuyu")
          }
          .buttonStyle(.borderless).disabled(working || editable.isEmpty)
        }
        Divider()
        Button {
          selection = plan.date.flatMap { SubscriptionDay.date($0.day) } ?? .now
          editing = true
        } label: {
          HStack {
            Text(plan.date == nil ? "Set end date" : "Change date", tableName: "Yuyu")
            Spacer()
            Image(icon: .chevronRight).foregroundStyle(Palette.faint)
          }
        }
        .buttonStyle(.plain).disabled(working || editable.isEmpty)
      }
      if !editing { feedback }
    }
    .multilineTextAlignment(.leading)
    .drawer(isPresented: $editing) { editor }
    .onDisappear { if !editing { operation?.cancel() } }
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(verbatim: words.title).font(.title3.weight(.semibold))
        .foregroundStyle(stopped ? Palette.danger : soon ? Palette.att : Palette.ink)
      Group {
        if let ended = plan.stopped {
          Text("Not renewed or payment failed. New sessions can’t start.", tableName: "Yuyu")
          Text("Detected \(UsageFormat.monthDayTime(ended.at))", tableName: "Yuyu")
        } else {
          if let remaining = words.remaining { Text(verbatim: remaining) }
          if words.left == 0, plan.renews == false { Text(verbatim: words.date) }
          Text(verbatim: words.source)
          if plan.date?.source == "exact", (words.left ?? 0) < 0 {
            Text("No new date has been confirmed.", tableName: "Yuyu")
          } else if soon {
            Text("New sessions can’t start after that.", tableName: "Yuyu")
          }
        }
      }.font(.footnote).foregroundStyle(Palette.ink3)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 12) { actions }
        VStack(alignment: .leading, spacing: 8) { actions }
      }.buttonStyle(.bordered).controlSize(.small)
    }
    .padding(stopped ? 12 : 0)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(stopped ? Palette.dangerTint : Color.clear, in: RoundedRectangle(cornerRadius: 12))
  }

  @ViewBuilder private var actions: some View {
    Button {
      check()
    } label: {
      Text("Check again", tableName: "Yuyu")
    }
    .disabled(working || targets.isEmpty)
    SubscriptionWebsite(agentId: agent.id)
  }

  @ViewBuilder private var impact: some View {
    if plan.routines != nil || plan.bots != nil {
      VStack(alignment: .leading, spacing: 3) {
        Text(stopped ? "Already stopped" : "Will stop at expiry", tableName: "Yuyu")
        if let count = plan.routines { Text("Scheduled tasks: \(count)", tableName: "Yuyu") }
        if let count = plan.bots { Text("Bots affected: \(count)", tableName: "Yuyu") }
      }.font(.subheadline)
    }
  }

  @ViewBuilder private var feedback: some View {
    if working {
      ProgressView()
    } else if let retry, !failed.isEmpty {
      Text("Couldn’t save on \(names(failed)).", tableName: "Yuyu").foregroundStyle(Palette.danger)
      Button("Try again") { save(retry) }.buttonStyle(.borderless)
    } else if checkFailed {
      Text("Couldn’t read plan usage").foregroundStyle(Palette.danger)
    }
  }

  private var editor: some View {
    VStack(spacing: 0) {
      UsageDrawerHead(title: Text("When does it end?", tableName: "Yuyu")) { EmptyView() }
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          DatePicker(selection: $selection, displayedComponents: .date) {
            Text("When does it end?", tableName: "Yuyu")
          }
          .datePickerStyle(.graphical).environment(\.calendar, SubscriptionDay.calendar())
          .background(Palette.card, in: RoundedRectangle(cornerRadius: 18)).disabled(working)
          Text("Choose the day shown on the website. Saves only on \(names(editable)).", tableName: "Yuyu")
            .font(.footnote).foregroundStyle(Palette.ink3)
          if SubscriptionDay.string(selection) < words.today {
            Text("This date has already passed.", tableName: "Yuyu").foregroundStyle(Palette.att)
          }
          feedback
          Button {
            save(.day(SubscriptionDay.string(selection)))
          } label: {
            Text("Save as \(SubscriptionWords.display(SubscriptionDay.string(selection)))", tableName: "Yuyu")
              .frame(maxWidth: .infinity, minHeight: 40)
          }.buttonStyle(.borderedProminent).disabled(working || editable.isEmpty)
          Button {
            save(.day(nil))
          } label: {
            Text("Use the reported date", tableName: "Yuyu").frame(maxWidth: .infinity, minHeight: 40)
          }.disabled(working || editable.isEmpty)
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
