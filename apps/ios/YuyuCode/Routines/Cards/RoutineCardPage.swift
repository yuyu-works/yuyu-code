import SwiftUI
import YuyuKit

struct RoutineCardPage: View {
  let host: HostModel
  let routineId: String
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var settings = false
  @State private var scrolled = false
  @State private var renaming = false
  @State private var nameEdit = RoutineTextEdit("")
  @State private var savingName = false
  @State private var retryRename = false
  @State private var deleting: (host: HostModel, routine: Routine)?
  @State private var artifacts: [String: [ArtifactSummary]] = [:]
  @State private var visit = RoutineResultVisit()
  @State private var level: Routine?
  @State private var grantError: String?
  @State private var fresh = 0
  @State private var loaded = false
  @State private var refresh = 0

  private var store: RoutinesStore { app.requests.routines }
  private var routine: Routine? { store.routine(host.id, routineId) }
  private var live: Bool { host.state.isConnected }

  var body: some View {
    let routine = routine
    ScrollView {
      VStack(spacing: 0) {
        if let routine {
          identity(routine)
          RoutineNextCard(host: host, routine: routine, store: store)
          tabs
          if settings {
            RoutineCardSettings(host: host, routine: routine, store: store, level: $level)
          } else {
            RoutineCardResults(
              host: host, routine: routine, store: store, artifacts: artifacts, loaded: loaded, visit: $visit)
          }
        } else if store.lists[host.id]?.routines != nil {
          DeskBlank(
            icon: .routines, title: Text("This routine isn’t here"), text: Text("It may have been deleted."))
        } else if !live {
          DeskNote(Text("\(host.displayName) is offline. Its routines show once it is back."))
        } else if let error = store.lists[host.id]?.error {
          DeskNote(Text("Couldn’t read the routines on \(host.displayName): \(error)"))
        } else {
          DeskCard { DeskLoadingRow() }
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 14)
      .padding(.bottom, 24)
      .frame(maxWidth: 760)
      .frame(maxWidth: .infinity)
    }
    .deskGround()
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > 56
    } action: { _, value in
      scrolled = value
    }
    .navigationTitle(Text(verbatim: scrolled ? routine?.name ?? "" : ""))
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if let routine {
        ToolbarItem(placement: .topBarTrailing) {
          PopButton(items: { menu(routine) }) { Image(icon: .more) }.accessibilityLabel("More")
        }
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if let routine, routine.activeRun == nil {
        runNow(routine)
      }
    }
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .task(id: "\(live)#\(host.welcomeGeneration)#\(refresh)") { await load() }
    .onChange(of: routine?.unseen) {
      if loaded, let unseen = routine?.unseen, unseen.ended > 0 || unseen.failed > 0 { refresh += 1 }
    }
    // A host refresh may even remove the routine. Keep the sheet on the route and show any
    // error after dismissal, when the presenting page can display its alert again.
    .sheet(
      item: $level,
      onDismiss: {
        if let grantError {
          store.actionError = grantError
          self.grantError = nil
        }
      }
    ) { target in
      RoutineLevelSheet(store: store, host: host, routine: target, failure: $grantError)
    }
    .deleteRoutineAlert($deleting, store: store) { dismiss() }
    .routineFailure(store)
    .textAlert(
      "Rename the routine", isPresented: $renaming, text: nameEdit.text, placeholder: "Name", confirm: "Rename",
      action: rename
    )
    .onChange(of: store.actionError) {
      if retryRename, store.actionError == nil {
        retryRename = false
        renaming = live
      }
    }
    .transaction { if reduceMotion { $0.disablesAnimations = true } }
  }

  private func identity(_ routine: Routine) -> some View {
    let name = routine.botId.flatMap(host.bot)?.name ?? host.agentName(routine.agentId)
    let project = routine.projectPath.map(host.projectName)
    return HStack(spacing: 14) {
      RoutineCardAvatar(host: host, routine: routine, size: 56)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: routine.name)
          .font(Typography.scaled(26, .bold, relativeTo: .title2))
          .foregroundStyle(Palette.ink)
          .lineLimit(2)
        Text(verbatim: [name, project, host.displayName].compactMap(\.self).joined(separator: " · "))
          .font(Typography.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .fixedSize(horizontal: false, vertical: true)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 8)
    .padding(.bottom, 18)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }

  private func menu(_ routine: Routine) -> [PopItem] {
    [
      .row(String(localized: "Rename…"), icon: .edit, disabled: !live || savingName) {
        nameEdit = names.edit ?? RoutineTextEdit(routine.name)
        renaming = true
      },
      .row(String(localized: "Duplicate"), icon: .copy, disabled: !live) { store.duplicate(host, routine) },
      .line,
      .row(String(localized: "Delete…"), icon: .trash, danger: true, disabled: !live) { deleting = (host, routine) },
    ]
  }

  private var names: RoutineTextStorage {
    RoutineTextStorage(app.draftStore, host: host.id, routine: routineId, field: .name)
  }

  private func rename(_ name: String) {
    let storage = names
    nameEdit.text = name
    storage.keep(nameEdit)
    guard live else {
      store.actionError = String(localized: "\(host.displayName) is offline.")
      return
    }
    savingName = true
    RoutinesStore.cardWrites.enqueue(host: host.id, routine: routineId) {
      defer { savingName = false }
      do {
        guard let saved = try await store.readForEdit(host, routineId) else {
          store.actionError = String(localized: "The routine was modified. Please confirm again.", table: "Yuyu")
          return
        }
        switch nameEdit.decision(saved: saved.name) {
        case .unchanged: break
        case .confirm:
          nameEdit.original = saved.name
          storage.keep(nameEdit)
          retryRename = true
          store.actionError = String(localized: "The routine was modified. Please confirm again.", table: "Yuyu")
          return
        case .save:
          store.put(host.id, try await host.client.updateRoutine(routineId, [.name(name)]))
        }
        storage.clear(nameEdit)
      } catch {
        store.actionError = live ? host.words(for: error) : String(localized: "\(host.displayName) is offline.")
      }
    }
  }

  private var tabs: some View {
    HStack(spacing: 0) {
      tab(false)
      tab(true)
    }
    .padding(3)
    .background(Palette.selected, in: Capsule())
    .padding(.top, 18)
  }

  private func tab(_ isSettings: Bool) -> some View {
    let selected = settings == isSettings
    return Button {
      settings = isSettings
    } label: {
      HStack(spacing: 6) {
        if isSettings {
          Text("Settings")
        } else {
          Text("Results")
          if fresh > 0 {
            Text(fresh, format: .number)
              .monospacedDigit()
              .font(Typography.scaled(13, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.link)
          }
        }
      }
      .font(Typography.scaled(15, selected ? .semibold : .regular, relativeTo: .subheadline))
      .foregroundStyle(selected ? Palette.ink : Palette.ink2)
      .padding(.vertical, 4)
      .frame(maxWidth: .infinity, minHeight: 34)
      .background(selected ? Palette.raised : Color.clear, in: Capsule())
      .contentShape(Rectangle().inset(by: -5))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func runNow(_ routine: Routine) -> some View {
    Button {
      store.runNow(host, routine)
    } label: {
      HStack(spacing: 8) {
        Image(icon: .play).font(Typography.icon(18))
        Text("Run now").font(Typography.scaled(16, .semibold, relativeTo: .callout))
      }
      .foregroundStyle(Palette.link)
      .padding(.horizontal, 22)
      .padding(.vertical, 8)
      .frame(minHeight: 50)
      .background(Palette.raised, in: Capsule())
      .overlay { Capsule().strokeBorder(Palette.line, lineWidth: 0.5) }
    }
    .buttonStyle(.plain)
    .disabled(!live)
    .padding(.top, 26)
    .frame(maxWidth: .infinity)
    .background {
      LinearGradient(colors: [Palette.desk.opacity(0), Palette.desk], startPoint: .top, endPoint: .bottom)
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
  }

  private func load() async {
    loaded = false
    guard live else {
      if let routine { remember(routine) }
      return
    }
    await store.load(host)
    guard !Task.isCancelled, let target = routine else { return }
    let readList = store.lists[host.id]?.error == nil
    do {
      let result = try await store.readRuns(host, routineId, unseen: target.unseen) { runs in
        remember(target, runs: runs)
      }
      guard !Task.isCancelled, live, let current = routine else { return }
      // The list can publish first in split view without changing the unread count.
      if result == .superseded || current.unseen != target.unseen {
        refresh += 1
        return
      }
      if readList, result == .complete, current.unseen.ended > 0 || current.unseen.failed > 0 {
        try await host.client.markSeen(routineId)
      }
    } catch {
      guard !Task.isCancelled else { return }
      store.actionError = host.words(for: error)
    }
    guard !Task.isCancelled else { return }
    loaded = true
    if let made = try? await host.client.artifacts(), !Task.isCancelled {
      artifacts = Dictionary(grouping: made, by: \.sessionId)
    }
  }

  private func remember(_ routine: Routine, runs page: [RoutineRun]? = nil) {
    let unseen = max(routine.unseen.ended, routine.unseen.failed)
    guard unseen > 0 else { return }
    let runs = page ?? store.history(host.id, routine)
    visit.unread.formUnion(RoutineHistory.unread(runs, limit: unseen))
    fresh = max(fresh, unseen, visit.unread.count)
  }
}

enum RoutineCardSchedule {
  static func words(_ schedule: Schedule, clock: RoutineScheduleClock) -> String {
    switch schedule {
    case .every: return RoutineFormat.cadence(schedule)
    case .once(let at):
      let date = clock.date(once: at)
      let time = clock.format(date, .dateTime.hour().minute())
      return String(localized: "\(clock.day(date, now: .now)) at \(time), once")
    default: return RoutineFormat.words(schedule, short: true)
    }
  }
}

private struct RoutineNextCard: View {
  let host: HostModel
  let routine: Routine
  let store: RoutinesStore

  var body: some View {
    TimelineView(.everyMinute) { context in
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          next(context.date)
        }
        .font(Typography.scaled(26, .semibold, relativeTo: .title2))
        .foregroundStyle(Palette.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        if !spent(context.date) {
          Toggle(
            isOn: Binding(
              get: { routine.enabled },
              set: { store.update(host, routine.id, [.enabled($0)]) })
          ) {
            Text(routine.enabled ? "Turn off \(routine.name)" : "Turn on \(routine.name)")
          }
          .labelsHidden()
          .toggleStyle(.soft)
          .disabled(!host.state.isConnected)
        }
      }
    }
    .padding(.leading, 18)
    .padding(.trailing, 16)
    .padding(.vertical, 15)
    .modifier(RoutineCardSurface(radius: 24))
  }

  private var clock: RoutineScheduleClock {
    RoutineScheduleClock(routine.trigger, host: store.lists[host.id]?.timeZone)
  }

  private func spent(_ now: Date) -> Bool {
    clock.spent(routine.trigger, state: routine.state, now: now.timeIntervalSince1970 * 1000)
  }

  @ViewBuilder private func next(_ now: Date) -> some View {
    let words = RoutineCardSchedule.words(routine.schedule, clock: clock)
    if case .owed(let wait, let pause) = routine.activity {
      Text(verbatim: RoutineFormat.waitingTitle(wait))
      subtitle(Text(verbatim: RoutineFormat.waitingNotice(wait, pause: pause, on: host, now: now)))
    } else {
      switch routine.state {
      case .off:
        Text("Off (routine)", tableName: "Yuyu")
        subtitle(Text("Once on, runs \(words)", tableName: "Yuyu"))
      case .done:
        Text("Done")
        if let last = routine.lastRun, let at = RoutineHistory.time(last) {
          subtitle(Text("Once, ran \(RoutineFormat.when(at, now: now, midSentence: true))", tableName: "Yuyu"))
        } else {
          subtitle(Text(verbatim: words))
        }
      case .paused:
        Text("Paused (routine run)", tableName: "Yuyu")
        subtitle(pause(now))
      default:
        if let at = routine.nextRunAt {
          Text("Next (routine run)", tableName: "Yuyu")
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
          HStack(alignment: .firstTextBaseline, spacing: 7) {
            let days = RoutineFormat.dayDelta(at, now: now)
            if days == 1 {
              Text("Tomorrow", tableName: "Yuyu")
            } else if days != 0 {
              Text(verbatim: RoutineFormat.weekday(at, now: now))
            }
            Text(verbatim: RoutineFormat.clock(at))
              .font(Typography.scaled(30, .semibold, relativeTo: .title))
              .monospacedDigit()
          }
          .font(Typography.scaled(19, .semibold, relativeTo: .headline))
          let cadence = routine.schedule.isOnceOnly ? String(localized: "once (routine)", table: "Yuyu") : words
          subtitle(Text(verbatim: "\(away(at, now: host.clock.hostTime(now))) · \(cadence)"))
        } else {
          Text("No run coming")
          subtitle(Text(verbatim: words))
        }
      }
    }
  }

  private func subtitle(_ text: Text) -> some View {
    text.font(Typography.scaled(14.5, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func pause(_ now: Date) -> Text {
    let until = routine.pause?.resetsAt.map { RoutineFormat.resume($0, now: now) }
    if let percent = routine.pause?.usedPercent.map(UsageFormat.wholePercent) {
      if let until { return Text("Plan use at \(percent), resumes \(until)", tableName: "Yuyu") }
      return Text("Plan use reached \(percent)", tableName: "Yuyu")
    }
    if let until { return Text("Resumes \(until) (routine)", tableName: "Yuyu") }
    return Text("Paused near the plan limit")
  }

  private func away(_ at: Double, now: Date) -> String {
    switch RoutineHistory.remaining(until: at, now: now) {
    case .minutes(0): String(localized: "In less than a minute", table: "Yuyu")
    case .minutes(let count): String(localized: "in \(count) min")
    case .hours(let count): String(localized: "in \(count) h")
    case .days(let count): String(localized: "in \(count) days")
    }
  }
}

private extension Schedule {
  var isOnceOnly: Bool {
    if case .once = self { return true }
    return false
  }
}
