import SwiftUI
import YuyuKit

struct RoutineCardList: View {
  var hostId: String?
  var root = false
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.scenePhase) private var phase
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var only: String?
  @State private var deleting: (host: HostModel, routine: Routine)?
  @State private var day = Calendar.current.startOfDay(for: .now)
  @State private var previews = RoutinePreviews()

  private var store: RoutinesStore { app.requests.routines }
  private var having: [HostModel] { app.hosts.filter { store.lists[$0.id]?.routines?.isEmpty == false } }
  private var selection: String? {
    if let hostId { return hostId }
    let choices = having
    return choices.count > 1 && choices.contains(where: { $0.id == only }) ? only : nil
  }

  private var hosts: [HostModel] {
    guard let selection else { return app.hosts }
    return app.hosts.filter { $0.id == selection }
  }

  private func add(_ example: RoutineExample? = nil) {
    app.open(.newRoutine(hostId: selection, example: example))
  }

  var body: some View {
    let hosts = hosts
    let canAdd = hosts.contains { $0.state.isConnected }
    let snapshot = RoutineSnapshot(hosts: hosts, app: app, day: day)
    let missing = hosts.filter { store.lists[$0.id]?.routines == nil }
    let read = missing.count < hosts.count
    let empty = snapshot.entries.isEmpty
    let loading = !read && missing.contains { $0.state.isConnected && store.lists[$0.id]?.error == nil }
    let sources = root ? [] : RoutineNeeds.sources(RoutineNeeds.waiting(snapshot.waiting))
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        title
        if hosts.isEmpty {
          noComputer
        } else if !empty {
          summary(snapshot.plan)
          ForEach(snapshot.plan.sections) { section in
            let answerIds = section.rows.compactMap { snapshot.entries[$0.id]?.wait?.quick?.answersId }
            heading(label(section.id))
            ForEach(section.rows) { row in
              if let entry = snapshot.entries[row.id] {
                RoutineListCard(
                  entry: entry, row: row, answerIds: answerIds, later: section.id == .later, previews: previews,
                  delete: { deleting = (entry.host, entry.routine) }
                )
                .padding(.top, row.id == section.rows.first?.id ? 0 : section.id == .needs ? 10 : 8)
              }
            }
          }
          footnote(snapshot)
        } else if read {
          examples(canAdd)
        } else if loading {
          subtitle(Text("Reading routines", tableName: "Yuyu"))
          heading(Text("Today"))
          ForEach(0..<6, id: \.self) { i in
            skeleton.padding(.top, i == 0 ? 0 : 8)
          }
        } else if missing.contains(where: { store.lists[$0.id]?.error != nil }) {
          subtitle(Text("Routines unavailable", tableName: "Yuyu"))
        }
        ForEach(missing) { host in
          if !host.state.isConnected {
            DeskNote(Text("\(host.displayName) is offline. Its routines show once it is back."))
          } else if let error = store.lists[host.id]?.error {
            problem(host, error)
          } else if !loading || !empty {
            DeskNote(Text("Reading routines from \(host.displayName)…", tableName: "Yuyu"))
          }
        }
      }
      .padding(.horizontal, 12).padding(.bottom, 24)
      .frame(maxWidth: 760).frame(maxWidth: .infinity)
    }
    .deskGround()
    .modifier(RoutineListBar(root: root, add: canAdd ? { add() } : nil))
    .refreshable {
      for host in hosts where host.state.isConnected { await store.load(host) }
    }
    .deleteRoutineAlert($deleting, store: store)
    .routineFailure(store)
    .modifier(RoutineRequestReads(sources: sources))
    .onChange(of: phase) { _, phase in
      if phase == .active { day = Calendar.current.startOfDay(for: .now) }
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
      day = Calendar.current.startOfDay(for: .now)
    }
    .transaction { if still { $0.animation = nil } }
  }

  private var title: some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    return layout {
      Text("Routines")
        .yuyuFont(.scaled(30, .bold, relativeTo: .title)).foregroundStyle(Palette.ink)
        .fixedSize(horizontal: !type.isAccessibilitySize, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
      if let hostId, let host = app.host(hostId) {
        computer(host).foregroundStyle(Palette.ink2)
      } else if having.count > 1 {
        PopButton(items: choices) {
          HStack(spacing: 5) {
            computer(selection.flatMap(app.host))
            Image(icon: .upDown).font(Typography.icon(11)).foregroundStyle(Palette.ink3)
          }
          .foregroundStyle(Palette.ink).padding(.horizontal, 12)
          .frame(minHeight: 34).background(Palette.card, in: Capsule())
          .overlay { Capsule().strokeBorder(Palette.lineSubtle, lineWidth: 0.5) }
          .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.selection, trigger: only)
      }
    }
    .padding(.leading, 8).padding(.trailing, 4)
  }

  private func computer(_ host: HostModel?) -> some View {
    HStack(spacing: 6) {
      if let host {
        HostIcon(host.info, size: 14, relativeTo: .subheadline)
        Text(verbatim: host.displayName)
      } else {
        Image(icon: .laptop).font(Typography.icon(15))
        Text("All computers")
      }
    }
    .lineLimit(type.isAccessibilitySize ? 2 : 1)
    .yuyuFont(.scaled(14, .medium, relativeTo: .subheadline))
  }

  private func choices() -> [PopItem] {
    let choices = having
    func count(_ host: HostModel) -> Int { store.lists[host.id]?.routines?.count ?? 0 }
    let all = choices.reduce(0) { $0 + count($1) }
    var items: [PopItem] = [
      .row(String(localized: "All computers"), icon: .laptop, value: String(all), on: selection == nil) { only = nil }
    ]
    for host in choices {
      items.append(
        .row(host.displayName, art: HostIcon(host.info, size: 18), value: String(count(host)), on: selection == host.id)
        {
          only = only == host.id ? nil : host.id
        })
    }
    return items
  }

  private func label(_ group: RoutineListPlan.Group) -> Text {
    switch group {
    case .needs: Text("Needs you (routines)", tableName: "Yuyu")
    case .today: Text("Today")
    case .tomorrow: Text("Tomorrow", tableName: "Yuyu")
    case .later: Text("Later (routines)", tableName: "Yuyu")
    case .off: Text("Off (routine)", tableName: "Yuyu")
    case .offline(let id):
      Text("\(app.host(id)?.displayName ?? id) is offline. This is what was last seen.", tableName: "Yuyu")
    }
  }

  private func heading(_ text: Text) -> some View {
    text.yuyuFont(.scaled(15, .semibold, relativeTo: .callout)).foregroundStyle(Palette.ink2)
      .padding(.horizontal, 8).padding(.top, 24).padding(.bottom, 10).accessibilityAddTraits(.isHeader)
  }

  private func subtitle(_ text: Text) -> some View {
    text.yuyuFont(.scaled(15, relativeTo: .callout)).foregroundStyle(Palette.ink2)
      .padding(.horizontal, 8).padding(.top, 2)
  }

  @ViewBuilder private func summary(_ plan: RoutineListPlan) -> some View {
    if plan.on == 0 {
      subtitle(Text("All off. Nothing will run.", tableName: "Yuyu"))
    } else if let next = plan.next {
      let at = next.timeIntervalSince1970 * 1000
      let time = Text(verbatim: RoutineFormat.clock(at)).fontWeight(.semibold).foregroundStyle(Palette.ink)
      switch RoutineFormat.dayDelta(at, now: day) {
      case 0: subtitle(Text("\(plan.on) on, next at \(time)", tableName: "Yuyu"))
      case 1: subtitle(Text("\(plan.on) on, next tomorrow at \(time)", tableName: "Yuyu"))
      default:
        let date = next.formatted(.dateTime.month(.abbreviated).day())
        subtitle(Text("\(plan.on) on, next \(date) at \(time)", tableName: "Yuyu"))
      }
    } else {
      subtitle(Text("\(plan.on) on"))
    }
  }

  private func footnote(_ snapshot: RoutineSnapshot) -> some View {
    let percents = Set(snapshot.entries.values.map { $0.routine.pausePercent ?? 90 })
    let shown = percents.sorted().map(UsageFormat.wholePercent).formatted(.list(type: .or).locale(ShownLanguage.locale))
    return Text("Routines pause at \(shown) of the plan limit and resume when it resets.", tableName: "Yuyu")
      .yuyuFont(.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 18)
  }

  private var skeleton: some View {
    HStack(spacing: 12) {
      RoundedRectangle(cornerRadius: 12).frame(width: 44, height: 44)
      VStack(alignment: .leading, spacing: 8) {
        Capsule().frame(width: 120, height: 15)
        Capsule().frame(maxWidth: 210).frame(height: 12)
      }
    }
    .foregroundStyle(Palette.ringTrack).padding(.horizontal, 14)
    .frame(maxWidth: .infinity, minHeight: 74, alignment: .leading)
    .modifier(RoutineCardSurface()).accessibilityHidden(true)
  }

  private func problem(_ host: HostModel, _ error: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Couldn’t read the routines on \(host.displayName)", tableName: "Yuyu")
        .yuyuFont(.scaled(17, .semibold, relativeTo: .headline)).foregroundStyle(Palette.ink)
      Text(verbatim: error).yuyuFont(.scaled(15, relativeTo: .callout)).foregroundStyle(Palette.ink2)
      Button {
        Task { await store.load(host) }
      } label: {
        primary(Text("Try again", tableName: "Yuyu"))
      }
      .buttonStyle(.plain).padding(.top, 8)
    }
    .padding(18).modifier(RoutineCardSurface(radius: 24)).padding(.top, 32)
  }

  private var noComputer: some View {
    VStack(spacing: 8) {
      Image(icon: .laptop).font(Typography.icon(28)).foregroundStyle(Palette.ink2)
        .frame(width: 56, height: 56).background(Palette.subtle, in: RoundedRectangle(cornerRadius: 18))
        .padding(.bottom, 8)
      Text("Add a computer").yuyuFont(.scaled(17, .semibold, relativeTo: .headline)).foregroundStyle(Palette.ink)
      Text("A routine runs on a computer: a prompt sent to an agent on a schedule.")
        .yuyuFont(.scaled(15, relativeTo: .callout)).foregroundStyle(Palette.ink2)
        .multilineTextAlignment(.center).frame(maxWidth: 240)
      Button {
        app.open(.addComputer)
      } label: {
        primary(Text("Add a computer"))
      }
      .buttonStyle(.plain).padding(.top, 6)
    }
    .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.top, 28).padding(.bottom, 20)
    .modifier(RoutineCardSurface(radius: 24)).padding(.top, 24)
  }

  @ViewBuilder private func examples(_ online: Bool) -> some View {
    subtitle(Text("A routine sends a prompt to an agent on a schedule, while Kettu is open on the computer."))
    heading(Text("Start from one"))
    let cols = Array(repeating: GridItem(.flexible(), spacing: 10), count: type.isAccessibilitySize ? 1 : 2)
    LazyVGrid(columns: cols, spacing: 10) {
      ForEach(RoutineExample.all) { example in
        Button {
          add(example)
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            let color = exampleTint(example)
            Image(icon: example.icon).font(Typography.icon(20)).foregroundStyle(color)
              .frame(width: 40, height: 40)
              .background(color.opacity(0.11), in: RoundedRectangle(cornerRadius: 13)).padding(.bottom, 6)
            Text(verbatim: example.name).yuyuFont(.scaled(16, .semibold, relativeTo: .headline))
              .foregroundStyle(Palette.ink)
            Text(verbatim: example.when).yuyuFont(.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink2)
              .frame(minHeight: 36, alignment: .topLeading)
            Text(verbatim: example.scopeText).yuyuFont(.scaled(12.5, relativeTo: .caption)).foregroundStyle(
              Palette.ink3)
          }
          .multilineTextAlignment(.leading).frame(maxWidth: .infinity, minHeight: 128, alignment: .topLeading)
          .padding(14).modifier(RoutineCardSurface(radius: 24))
        }
        .buttonStyle(CardPressStyle()).disabled(!online)
      }
    }
    Button {
      add()
    } label: {
      primary(Label("Write your own", image: .edit), height: 52)
    }
    .buttonStyle(.plain).disabled(!online).padding(.top, 12)
  }

  private func exampleTint(_ example: RoutineExample) -> Color {
    switch example.id {
    case "tests": Palette.violet
    case "dependencies": Palette.att
    case "review": Palette.success
    default: Palette.control
    }
  }

  private func primary(_ label: some View, height: CGFloat = 44) -> some View {
    label.yuyuFont(.scaled(16, .semibold, relativeTo: .headline)).foregroundStyle(Palette.onFill)
      .padding(.horizontal, 12).padding(.vertical, 6).frame(maxWidth: .infinity, minHeight: height)
      .background(Palette.control, in: Capsule())
  }
}

private struct RoutineListBar: ViewModifier {
  let root: Bool
  let add: (() -> Void)?
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    if root, let add {
      content.tabTopBar(search: .hidden) {
        GlassGroup {
          Button {
            app.open(.search)
          } label: {
            GlassGroupIcon(.search)
          }.accessibilityLabel("Search")
          Button(action: add) { GlassGroupIcon(.plus) }.accessibilityLabel("New routine")
        }
      }
    } else if root {
      content.tabTopBar(ground: Palette.desk)
    } else {
      content.navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
          if let add {
            ToolbarItem(placement: .topBarTrailing) {
              Button(action: add) { Image(icon: .plus) }.accessibilityLabel("New routine")
            }
          }
        }
    }
  }
}

// MARK: - Snapshot

struct RoutineSnapshot {
  typealias Plan = RoutineListPlan

  struct Entry {
    let host: HostModel
    let routine: Routine
    let wait: Wait?
  }

  struct Wait {
    let since: Double?
    let count: Int
    let request: OpenRequest?
    let quick: RoutineQuickAnswer?
    let sending: Bool
    let failure: String?

    init?(host: HostModel, routine: Routine, asks: PendingAsks) {
      guard case .waiting(let started) = routine.activity, host.state.isConnected,
        let run = routine.activeRun, let session = run.sessionId
      else { return nil }
      let requests = asks.asks(for: host, session)
      let suggestions = asks.suggestions(for: host, session)
      let first = requests.first
      since = asks.askedAt(host, session, entryId: first?.id) ?? started
      let reported = host.summary(session)?.permissionCount ?? 0
      count = max(reported, requests.count + suggestions.count)
      request = first ?? suggestions.first.map(OpenRequest.suggestion)
      sending = asks.answeredHere(host, session)
      failure = asks.failure(host, session, entryId: first?.id)
      if count == 1, let first, !sending, asks.askerName(host, session, entryId: first.id) == nil,
        let source = RoutineNeeds.sources(RoutineNeeds.waiting([(host, routine)])).first,
        asks.keepsAnswers(source)
      {
        var answerer = asks.answerer(host, session, entryId: first.id)
        let current = answerer.currentRequest
        // RequestAnswerer checks again after authentication, when a sibling may have arrived.
        answerer.currentRequest = { id in
          guard asks.isCurrent(source), asks.asks(for: host, session) == [first],
            asks.suggestions(for: host, session).isEmpty, (host.summary(session)?.permissionCount ?? 0) <= 1,
            asks.askerName(host, session, entryId: first.id) == nil
          else { return nil }
          return current?(id)
        }
        quick = RoutineQuickAnswer(
          requests, suggestions: suggestions.count, folder: routine.projectPath, answerer: answerer,
          hostId: host.id, runId: run.id)
      } else {
        quick = nil
      }
    }

    /// Both cards keep their buttons stable during a refresh. Join that read and
    /// authorize only the exact request, run and project that were on this card.
    func answer(
      _ action: RequestAnswer, host: HostModel, routine: Routine, store: RoutinesStore, asks: PendingAsks
    ) async {
      guard let request, quick != nil,
        let source = RoutineNeeds.sources(RoutineNeeds.waiting([(host, routine)])).first,
        await asks.waitUntilCurrent(source), let current = store.routine(host.id, routine.id),
        current.activeRun?.id == routine.activeRun?.id, current.activeRun?.sessionId == source.sessionId,
        current.projectPath == routine.projectPath,
        let latest = RoutineNeeds.sources(RoutineNeeds.waiting([(host, current)])).first,
        asks.isCurrent(latest), let wait = Wait(host: host, routine: current, asks: asks),
        wait.quick != nil, wait.request == request
      else { return }
      action.action()
    }
  }

  let plan: Plan
  var entries: [Plan.Row.ID: Entry] = [:]
  var waiting: [(HostModel, Routine)] = []

  init(hosts: [HostModel], app: AppModel, day: Date) {
    var items: [Plan.Item] = []
    for host in hosts {
      for routine in app.requests.routines.lists[host.id]?.routines ?? [] {
        let wait = Wait(host: host, routine: routine, asks: app.requests.asks)
        if wait != nil { waiting.append((host, routine)) }
        let id = Plan.Row.ID(host: host.id, routine: routine.id)
        entries[id] = Entry(host: host, routine: routine, wait: wait)
        let state = Plan.State(routine: routine)
        let last = routine.lastRun
        let since = wait?.since ?? routine.activeRun?.startedAt ?? last?.endedAt ?? last?.time
        let asks: [Plan.Ask] = wait?.quick != nil ? [.quick] : (wait?.count ?? 0) > 0 ? [.look] : []
        items.append(
          Plan.Item(
            id: routine.id, host: host.id, name: routine.name, state: state,
            active: routine.activeRun?.status, last: last?.status, next: routine.nextRunAt.map(RoutineFormat.date),
            since: since.map(RoutineFormat.date), resumes: routine.pause?.resetsAt.map(RoutineFormat.date),
            unseen: RoutineCards.unseen(routine), asks: asks))
      }
    }
    plan = Plan(
      hosts: hosts.map { Plan.Host(id: $0.id, online: $0.state.isConnected) },
      routines: items, now: day, calendar: .current)
  }
}

extension RoutineCards {
  /// The host's unseenEnded query already includes failures and timeouts.
  static func unseen(_ routine: Routine) -> Int {
    max(routine.unseen.ended, routine.unseen.failed)
  }

  static func cadence(_ schedule: Schedule) -> String {
    switch schedule {
    case .once: return String(localized: "once (routine)", table: "Yuyu")
    case .weekly(let days, _) where days.count == 1:
      let symbols = ShownLanguage.calendar(.current).shortStandaloneWeekdaySymbols
      if let day = days.first, symbols.indices.contains(day) {
        return String(localized: "Every \(symbols[day])", table: "Yuyu")
      }
      return ""
    default: return RoutineFormat.cadence(schedule)
    }
  }
}

/// This cache belongs to the list, and retains only the most recent preview per routine.
private actor RoutinePreviews {
  private var values: [RoutineListPlan.Row.ID: (run: String, line: String)] = [:]

  func line(for id: RoutineListPlan.Row.ID, run: RoutineRun) -> String {
    if let hit = values[id], hit.run == run.id { return hit.line }
    let line = RoutineListPlan.firstLine(run.output ?? "")
    values[id] = (run.id, line)
    return line
  }
}

// MARK: - A row

private struct RoutineListCard: View {
  let entry: RoutineSnapshot.Entry
  let row: RoutineListPlan.Row
  let answerIds: [String]
  let later: Bool
  let previews: RoutinePreviews
  let delete: () -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var type
  @State private var preview: (id: String, line: String)?

  private var routine: Routine { entry.routine }
  private var host: HostModel { entry.host }
  private var live: Bool { host.state.isConnected }
  private var store: RoutinesStore { app.requests.routines }
  private var large: Bool { type.isAccessibilitySize }

  var body: some View {
    Group {
      switch row.content {
      case .need(let card):
        RoutineAttention(entry: entry, card: card, answerIds: answerIds, open: open)
      case .regular(let line, let side, let fresh):
        regular(line, side, fresh: fresh)
      }
    }
    .contextMenu {
      if live { menu }
    }
  }

  private func open() { app.open(.routine(hostId: host.id, routineId: routine.id)) }

  private func regular(_ line: RoutineListPlan.Line, _ side: RoutineListPlan.Side, fresh: Int) -> some View {
    let off = routine.state == .off || !live
    let result = line == .said || line == .lastRan ? routine.lastRun : nil
    let summary = line == .doing ? routine.activeRun?.sessionId.flatMap(host.summary) : nil
    let activity = (summary?.activity?.shownText ?? summary?.plan?.current?.text).map {
      HomeCardDetail.activity($0, in: summary)
    }
    return ZStack(alignment: .trailing) {
      Button(action: open) {
        HStack(alignment: large ? .top : .center, spacing: 12) {
          RoutineCardAvatar(host: host, routine: routine)
            .saturation(off ? 0 : 1).opacity(off ? 0.55 : 1)
          VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: routine.name)
              .yuyuFont(.scaled(17, .semibold, relativeTo: .headline))
              .foregroundStyle(off ? Palette.ink2 : Palette.ink)
              .lineLimit(large ? 2 : 1)
            if large { trailing(side) }
            RoutineCardLine(
              text: words(line), activity: activity, fresh: fresh,
              tint: line == .paused || line == .owed ? Palette.warning : Palette.ink3)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          if !large {
            trailing(side).layoutPriority(1)
          }
        }
        .padding(.leading, 14).padding(.trailing, side == .toggle ? 79 : 16)
        .padding(.vertical, large ? 14 : 8)
        .frame(minHeight: 74)
        .modifier(RoutineCardSurface())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(line, activity: activity, fresh: fresh))
      }
      .buttonStyle(CardPressStyle())
      if side == .toggle {
        Toggle(
          isOn: Binding(
            get: { routine.enabled },
            set: { enabled in
              if live { store.update(host, routine.id, [.enabled(enabled)]) }
            })
        ) {
          Text(verbatim: routine.name)
        }
        .labelsHidden().tint(Palette.control).fixedSize()
        .frame(minWidth: 51, minHeight: 44).contentShape(Rectangle())
        .padding(.trailing, 16).disabled(!live)
      }
    }
    .saturation(live ? 1 : 0)
    .task(id: result?.id) {
      guard let result else { return }
      switch result.status {
      case .succeeded, .other: break
      default: return
      }
      let line = await previews.line(for: row.id, run: result)
      guard !Task.isCancelled else { return }
      preview = (result.id, line)
    }
  }

  private func spoken(_ line: RoutineListPlan.Line, activity: HomeCardDetail?, fresh: Int) -> Text {
    var parts: [Text?] = [Text(verbatim: routine.name)]
    if routine.state == .off { parts.append(Text("Off (routine)", tableName: "Yuyu")) }
    if routine.state == .done { parts.append(Text("Done")) }
    if line == .doing { parts.append(Text("Running")) }
    if fresh > 0 { parts.append(Text("\(fresh) new (routine)", tableName: "Yuyu")) }
    parts.append(activity?.spoken ?? words(line))
    if live, let at = routine.pause?.resetsAt, line == .paused {
      parts.append(Text("until \(RoutineFormat.resume(at)) · \(RoutineCards.cadence(routine.schedule))"))
    } else if live, routine.state == .on, let next = routine.nextRunAt {
      parts.append(Text("Next: \(RoutineFormat.when(next, midSentence: true))"))
    }
    return HomeCardStatus.joined(parts)
  }

  private func words(_ line: RoutineListPlan.Line) -> Text {
    switch line {
    case .doing: return Text("running")
    case .starting: return Text("Starting")
    case .queued: return Text("Queued")
    case .waiting: return Text("Waiting for you", tableName: "Yuyu")
    case .owed:
      if case .owed(let wait, _) = routine.activity, wait != .planLimit {
        return Text(verbatim: RoutineFormat.waitingTitle(wait))
      }
      return Text("Waiting for plan capacity", tableName: "Yuyu")
    case .paused:
      guard let percent = routine.pause?.usedPercent else { return Text("Paused near the plan limit") }
      return Text("Plan use at \(UsageFormat.wholePercent(percent)), paused", tableName: "Yuyu")
    case .neverRan: return Text("Not run yet (routine)", tableName: "Yuyu")
    case .lastRan, .said:
      guard let run = routine.lastRun else { return Text("Not run yet (routine)", tableName: "Yuyu") }
      let outcome: String
      switch run.status {
      case .succeeded, .other:
        guard let preview, preview.id == run.id else { return Text(verbatim: "") }
        outcome = preview.line.isEmpty ? String(localized: "Finished with nothing to say.") : preview.line
      default: outcome = RoutineFormat.outcome(run)
      }
      if line == .lastRan, let time = run.time {
        let date = RoutineFormat.date(time).formatted(.dateTime.month(.abbreviated).day())
        return Text("Last \(date): \(outcome)", tableName: "Yuyu")
      }
      return Text(verbatim: outcome)
    }
  }

  @ViewBuilder private func trailing(_ side: RoutineListPlan.Side) -> some View {
    switch side {
    case .time, .resumes:
      let at = side == .resumes ? routine.pause?.resetsAt : routine.nextRunAt
      if let at {
        let time = later ? RoutineFormat.resume(at) : RoutineFormat.clock(at)
        let caption =
          side == .resumes
          ? String(localized: "resumes (routine)", table: "Yuyu") : RoutineCards.cadence(routine.schedule)
        RoutineCardSide(time: time, caption: caption, tint: side == .resumes ? Palette.warning : Palette.ink3)
          .frame(maxWidth: large ? nil : later ? 144 : 112, alignment: large ? .leading : .trailing)
          .fixedSize(horizontal: !large, vertical: true)
      }
    case .working:
      if case .running(let since) = routine.activity, let since {
        TimelineView(.everyMinute) { context in
          RoutineCardSide(caption: RoutineFormat.waited(since, now: context.date), tint: Palette.att, working: true)
        }
      } else {
        RoutineCardSide(working: true)
      }
    case .done: RoutineCardSide(caption: String(localized: "Done"))
    case .once: RoutineCardSide(caption: String(localized: "once (routine)", table: "Yuyu"))
    case .toggle, .none: EmptyView()
    }
  }

  @ViewBuilder private var menu: some View {
    Button {
      if live { store.runNow(host, routine) }
    } label: {
      Label("Run now", image: .play)
    }
    .disabled(!live || routine.activeRun != nil)
    Button {
      if live { store.update(host, routine.id, [.enabled(!routine.enabled)]) }
    } label: {
      Label {
        routine.enabled ? Text("Turn off") : Text("Turn on")
      } icon: {
        Image(icon: .power)
      }
    }
    .disabled(!live)
    Button {
      if live { store.duplicate(host, routine) }
    } label: {
      Label("Duplicate", image: .copy)
    }
    .disabled(!live)
    Divider()
    Button(role: .destructive) {
      if live { delete() }
    } label: {
      Label("Delete…", image: .trash)
    }
    .destructiveMenuIcon().disabled(!live)
  }
}

// MARK: - Waiting and failed runs

private struct RoutineAttention: View {
  let entry: RoutineSnapshot.Entry
  let card: RoutineListPlan.Card
  let answerIds: [String]
  let open: () -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var type
  @State private var streak: (id: String, count: Int)?
  @State private var checking = false

  private var routine: Routine { entry.routine }
  private var host: HostModel { entry.host }
  private var store: RoutinesStore { app.requests.routines }
  private var failed: Bool { card == .failed }
  private var large: Bool { type.isAccessibilitySize }

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      Button(action: open) {
        HStack(alignment: large ? .top : .center, spacing: 12) {
          RoutineCardAvatar(host: host, routine: routine)
          VStack(alignment: .leading, spacing: 2) {
            let layout =
              large
              ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
              : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
            layout {
              Text(verbatim: routine.name)
                .yuyuFont(.scaled(17, .semibold, relativeTo: .headline))
                .foregroundStyle(Palette.ink).lineLimit(large ? 2 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
              status
                .yuyuFont(.scaled(13.5, .medium, relativeTo: .footnote))
                .foregroundStyle(failed ? Palette.danger : Palette.att)
                .fixedSize(horizontal: !large, vertical: true)
            }
            detail
              .yuyuFont(.scaled(14.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minHeight: 44)
        .multilineTextAlignment(.leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
      }
      .buttonStyle(.plain)
      actions.disabled(!host.state.isConnected)
      if let failure = entry.wait?.failure {
        Text(verbatim: failure)
          .yuyuFont(.scaled(14, relativeTo: .footnote)).foregroundStyle(Palette.danger)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 11)
    .modifier(RoutineCardSurface(radius: 24, fill: failed ? Palette.dangerTint : Palette.attTint))
    .yuyuProtectedSurface(!failed)
    .task(id: failed ? routine.lastRun?.id : nil) {
      if failed, let last = routine.lastRun { await countFailures(last) }
    }
  }

  @ViewBuilder private var status: some View {
    if failed {
      if let streak, streak.id == routine.lastRun?.id, streak.count > 1 {
        Text("Failed \(streak.count) times in a row", tableName: "Yuyu")
      } else {
        Text("Failed (routine)", tableName: "Yuyu")
      }
    } else if let since = entry.wait?.since ?? routine.activeRun?.startedAt {
      TimelineView(.everyMinute) { context in
        Text("Waiting \(RoutineFormat.waited(since, now: context.date))", tableName: "Yuyu")
      }
    } else {
      Text("Waiting for you", tableName: "Yuyu")
    }
  }

  @ViewBuilder private var detail: some View {
    if failed, let run = routine.lastRun {
      Text(verbatim: RoutineFormat.sentence(RoutineFormat.outcome(run)))
        .lineLimit(large ? nil : 2)
    } else if let wait = entry.wait, wait.count > 1 {
      Text("\(wait.count) requests need your OK", tableName: "Yuyu")
    } else if card == .answer, let subject = entry.wait?.quick?.subject, let text = subject.text {
      subjectLine(subject, text: text, destructive: false)
    } else if let request = entry.wait?.request {
      switch request {
      case .permission(let tool):
        let subject = AskedSubject(tool, folder: routine.projectPath)
        let destructive = tool.effectivePermissionRisk == .destructive
        if subject.kind == .command || subject.kind == .address, let text = subject.preview {
          subjectLine(subject, text: VisibleText.marked(text), destructive: destructive)
        } else {
          VStack(alignment: .leading, spacing: 3) {
            if destructive { risk }
            request.headline(computer: host.displayName, folder: routine.projectPath, mono: 13.5)
              .lineLimit(large ? nil : 2)
          }
        }
      case .questions(let tool):
        let question = tool.permission?.questions?.first?.question ?? tool.question ?? tool.displayTitle
        Text("Asks (routine): \(question)", tableName: "Yuyu").lineLimit(large ? nil : 2)
      default:
        request.headline(computer: host.displayName, folder: routine.projectPath, mono: 13.5)
          .lineLimit(large ? nil : 2)
      }
    } else {
      Text("Waiting for you", tableName: "Yuyu")
    }
  }

  private var risk: some View {
    Text("Destructive").yuyuFont(.scaled(12, .medium, relativeTo: .caption))
      .foregroundStyle(Palette.danger).padding(.horizontal, 6).padding(.vertical, 2)
      .background(Palette.danger.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
  }

  private func subjectLine(_ subject: AskedSubject, text: String, destructive: Bool) -> some View {
    let layout =
      large || destructive
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3)) : AnyLayout(HStackLayout(spacing: 5))
    return layout {
      HStack(spacing: 6) {
        if destructive { risk }
        if subject.kind == .command {
          Text("Wants to run", tableName: "Yuyu")
        } else {
          Text("Wants to open", tableName: "Yuyu")
        }
      }
      .fixedSize(horizontal: !large, vertical: true)
      Text(verbatim: text)
        .font(Typography.mono(13.5, relativeTo: .subheadline, weight: .medium, protected: true))
        .foregroundStyle(Palette.ink)
        .lineLimit(card == .answer || large ? nil : 2)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 6).padding(.vertical, 1)
        .background(Palette.attDot.opacity(0.11), in: RoundedRectangle(cornerRadius: 6))
    }
  }

  @ViewBuilder private var actions: some View {
    if failed, let last = routine.lastRun {
      RoutineCardButtons(
        first: .init(title: Text("Run again (routine)", tableName: "Yuyu")) {
          if host.state.isConnected { store.runNow(host, routine) }
        },
        second: .init(title: Text("Ask \(host.agentName(host.runAgentId(routine))) to fix it")) { fix(last) })
    } else if entry.wait?.sending == true {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text("Sending…").yuyuFont(.scaled(15, relativeTo: .callout)).foregroundStyle(Palette.ink2)
      }.frame(maxWidth: .infinity, minHeight: 44)
    } else if card == .answer, let quick = entry.wait?.quick {
      RoutineCardButtons(
        first: .init(title: quick.deny.title) { answer(quick.deny) },
        second: .init(title: quick.allow.title) { answer(quick.allow) }
      )
      .disabled(checking)
      .holdsAnswers(ofCards: answerIds, asks: app.requests.asks)
      .id(quick.answersId)
    } else {
      RoutineCardButtons(first: .init(title: Text("Review (routine)", tableName: "Yuyu"), perform: review))
    }
  }

  private func review() {
    guard let run = routine.activeRun, let session = run.sessionId else { return open() }
    app.open(.routineRun(RoutineRunRef(host: host, routine: routine, run: run, sessionId: session)))
  }

  private func answer(_ action: RequestAnswer) {
    guard !checking, let wait = entry.wait else { return }
    checking = true
    Task {
      defer { checking = false }
      await wait.answer(action, host: host, routine: routine, store: store, asks: app.requests.asks)
    }
  }

  private func countFailures(_ last: RoutineRun) async {
    guard host.state.isConnected else { return }
    let key = "\(host.id)/\(routine.id)"
    if store.runs[key]?.runs.first?.id != last.id { await store.loadRuns(host, routine.id) }
    while !Task.isCancelled, host.state.isConnected, let page = store.runs[key], page.runs.first?.id == last.id {
      let failures = RoutineListPlan.failureStreak(page.runs.lazy.map(\.status))
      guard failures.needsEarlier, let cursor = page.older else {
        streak = (last.id, failures.count)
        return
      }
      await store.loadEarlierRuns(host, routine.id)
      if cursor == store.older(host.id, routine.id) { return }
    }
  }

  private func fix(_ run: RoutineRun) {
    guard host.state.isConnected else { return }
    let why = [run.error?.message, run.error?.detail].compactMap(\.self).joined(separator: "\n")
    let draft = String(
      localized:
        "The routine “\(routine.name)” failed. Find out why and fix it.\n\nWhat it was told:\n\(routine.prompt)\n\nWhy it stopped:\n\(why)"
    )
    app.startNewSession(
      NewSessionTarget(
        hostId: host.id, projectPath: routine.projectPath, noProject: routine.projectPath == nil,
        agentId: host.runAgentId(routine), draft: draft))
  }
}
