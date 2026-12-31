import SwiftUI
import YuyuKit

struct RoutineCardBotList: View {
  let host: HostModel
  let bot: BotView
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var still

  private var store: RoutinesStore { app.requests.routines }
  private var online: Bool { host.state.isConnected }

  var body: some View {
    let list = store.lists[host.id]
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 8) {
        if let routines = list?.routines {
          let mine = routines.filter { $0.botId == bot.id }
          if mine.isEmpty {
            note(Text("No routines yet"))
          }
          ForEach(mine) { routine in
            BotRoutineRow(host: host, routine: routine, store: store)
          }
        } else if !online {
          note(Text("Shown when \(host.displayName) is back"))
        } else if let error = list?.error {
          note(Text("Couldn’t read the routines on \(host.displayName): \(error)"))
          Button {
            Task { await store.load(host) }
          } label: {
            Text("Try again", tableName: "Yuyu").frame(minHeight: 44)
          }.padding(.horizontal, 16)
        } else {
          ProgressView().frame(maxWidth: .infinity, minHeight: 74)
        }
        note(Text("They are also in the Routines tab. A routine \(bot.name) runs stays inside what you granted it."))
        NavigationLink(value: AppRoute.routines(hostId: host.id)) {
          HStack(spacing: 12) {
            Image(icon: .routines).font(Typography.icon(20)).foregroundStyle(Palette.ink2)
            Text("All routines").yuyuFont(.scaled(16, relativeTo: .body)).foregroundStyle(Palette.ink)
            Spacer(minLength: 0)
            DeskChevron()
          }
          .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 52)
          .modifier(RoutineCardSurface(radius: 22))
        }
        .buttonStyle(CardPressStyle()).padding(.top, 10)
      }
      .padding(.horizontal, 12).padding(.vertical, 16)
      .frame(maxWidth: 760).frame(maxWidth: .infinity)
    }
    .deskGround()
    .yuyuNavigationTitle(Text("Routines"), subtitle: Text(verbatim: bot.name), ground: Palette.desk)
    .navigationBarTitleDisplayMode(.inline)
    .refreshable { if online { await store.load(host) } }
    .routineFailure(store)
    .transaction { if still { $0.animation = nil } }
  }

  private func note(_ text: Text) -> some View {
    text.yuyuFont(.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      .lineSpacing(2).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 16)
  }
}

private struct BotRoutineRow: View {
  let host: HostModel
  let routine: Routine
  let store: RoutinesStore
  @Environment(\.dynamicTypeSize) private var type
  @State private var saving: Bool?

  private var online: Bool { host.state.isConnected }

  private var isWarned: Bool {
    if case .owed = routine.activity { return true }
    return routine.state == .paused
  }

  var body: some View {
    TimelineView(.everyMinute) { context in
      let clock = RoutineScheduleClock(routine.trigger, host: store.lists[host.id]?.timeZone)
      row(spent: clock.spent(routine.trigger, state: routine.state, now: context.date.timeIntervalSince1970 * 1000))
    }
  }

  private func row(spent: Bool) -> some View {
    let large = type.isAccessibilitySize
    return ZStack(alignment: .trailing) {
      NavigationLink(value: AppRoute.routine(hostId: host.id, routineId: routine.id)) {
        HStack(spacing: 10) {
          VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: routine.name).yuyuFont(.scaled(17, .semibold, relativeTo: .headline))
              .foregroundStyle(routine.enabled ? Palette.ink : Palette.ink2)
              .lineLimit(large ? 2 : 1)
            RoutineCardLine(
              text: schedule, fresh: RoutineCards.unseen(routine),
              tint: isWarned ? Palette.warning : Palette.ink3)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          if let run = routine.activeRun {
            DotMatrix(size: 15, tint: Palette.fox, live: online)
              .accessibilityElement().accessibilityLabel(Text(verbatim: RoutineFormat.outcome(run)))
          }
        }
        .padding(.leading, 14).padding(.trailing, spent ? 14 : 79).padding(.vertical, large ? 14 : 8)
        .frame(minHeight: 74)
        .modifier(RoutineCardSurface())
        .accessibilityElement(children: .combine)
      }
      .buttonStyle(CardPressStyle())
      if !spent {
        Toggle(isOn: Binding(get: { saving ?? routine.enabled }, set: turn)) {
          Text(verbatim: routine.name)
        }
        .labelsHidden().tint(Palette.control).fixedSize()
        .frame(minWidth: 51, minHeight: 44).contentShape(Rectangle())
        .padding(.trailing, 16).disabled(!online || saving != nil)
      }
    }
    .saturation(online ? 1 : 0)
  }

  private var schedule: Text {
    let cadence = RoutineCards.cadence(routine.schedule)
    if routine.state == .done { return Text("Done") }
    if !routine.enabled {
      return HomeCardStatus.joined([Text(verbatim: cadence), Text("Off (routine)", tableName: "Yuyu")])
    }
    if case .owed(let wait, _) = routine.activity {
      return HomeCardStatus.joined([Text(verbatim: cadence), Text(verbatim: RoutineFormat.waitingTitle(wait))])
    }
    if routine.state == .paused {
      if let reset = routine.pause?.resetsAt {
        return HomeCardStatus.joined([
          Text(verbatim: RoutineFormat.resume(reset)), Text("resumes (routine)", tableName: "Yuyu"),
        ])
      }
      return Text("Paused near the plan limit")
    }
    guard let next = routine.nextRunAt else { return Text(verbatim: cadence) }
    return Text(verbatim: "\(RoutineFormat.clock(next)) · \(cadence)")
  }

  private func turn(_ enabled: Bool) {
    guard online, saving == nil else { return }
    saving = enabled
    Task {
      defer { saving = nil }
      do {
        let saved = try await host.client.updateRoutine(routine.id, [.enabled(enabled)])
        store.put(host.id, saved)
      } catch {
        store.actionError = host.words(for: error)
      }
    }
  }
}
