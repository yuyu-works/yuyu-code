import SwiftUI
import YuyuKit

struct RoutineEditHeader: View {
  let title: Text
  let enabled: Bool
  var busy = false
  let save: () -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    HStack(spacing: 8) {
      Button {
        dismiss()
      } label: {
        Image(icon: .close).font(Typography.icon(20)).foregroundStyle(Palette.ink)
          .frame(width: 44, height: 44).background(Palette.card, in: Circle())
      }
      .accessibilityLabel("Cancel")
      .disabled(busy)
      title.font(Typography.scaled(17, .semibold, relativeTo: .headline))
        .foregroundStyle(Palette.ink)
        .frame(maxWidth: .infinity)
        .accessibilityAddTraits(.isHeader)
      Button(action: save) {
        Image(icon: .check).font(Typography.icon(20, .semibold)).foregroundStyle(Palette.onFill)
          .frame(width: 44, height: 44).background(Palette.control, in: Circle())
      }
      .accessibilityLabel("Save")
      .disabled(busy || !enabled)
    }
    .buttonStyle(.plain)
    .padding(.horizontal, 14)
    .padding(.top, 16)
    .padding(.bottom, 10)
  }
}

struct RoutineTimeSheet: View {
  let store: RoutinesStore
  let host: HostModel
  let routine: Routine
  @State private var original: RoutineTrigger
  @State private var hostZone: String?
  @State private var saving = false
  @State private var failure: String?
  @State private var draft: Schedule
  @State private var kind: ScheduleEditor.Kind
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var type

  init(store: RoutinesStore, host: HostModel, routine: Routine) {
    self.store = store
    self.host = host
    self.routine = routine
    _original = State(initialValue: routine.trigger)
    _hostZone = State(initialValue: store.lists[host.id]?.timeZone)
    _draft = State(initialValue: routine.schedule)
    switch routine.schedule {
    case .once: _kind = State(initialValue: .once)
    case .weekly(let days, _): _kind = State(initialValue: Set(days).count == 7 ? .daily : .weekly)
    case .every: _kind = State(initialValue: .every)
    case .cron, .unknown: _kind = State(initialValue: .cron)
    }
  }

  private var trigger: RoutineTrigger {
    RoutineTrigger(schedule: draft, timeZone: original.timeZone)
  }

  private var clock: RoutineScheduleClock {
    RoutineScheduleClock(trigger, host: hostZone)
  }

  private var zoneLabel: String {
    clock.overrideName ?? (clock.usesHost ? host.displayName : clock.zone.identifier)
  }

  var body: some View {
    TimelineView(.everyMinute) { context in
      let now = context.date.timeIntervalSince1970 * 1000
      let problem = clock.problem(draft, now: now)
      let live = host.state.isConnected
      FittedSheet(desk: true) {
        RoutineEditHeader(title: Text("Time"), enabled: live && problem == nil, busy: saving, save: save)
      } content: {
        VStack(spacing: 16) {
          kinds
          fields
          if !live {
            Text("\(host.displayName) is offline.").foregroundStyle(Palette.ink2)
          } else if let problem {
            Text(verbatim: RoutineFormat.problem(problem)).foregroundStyle(Palette.danger)
          } else {
            preview(clock.preview(draft, now: now), now: context.date)
          }
          Text("In \(zoneLabel)’s time zone.")
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
        }
        .environment(\.timeZone, clock.zone)
        .disabled(!live || saving)
        .font(Typography.scaled(16, relativeTo: .callout))
        .foregroundStyle(Palette.ink)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
      }
    }
    .interactiveDismissDisabled(saving)
    .alert("Something went wrong", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(verbatim: failure ?? "")
    }
  }

  private func save() {
    guard host.state.isConnected, !saving else { return }
    saving = true
    RoutinesStore.cardWrites.enqueue(host: host.id, routine: routine.id) {
      defer { saving = false }
      do {
        let modified = String(localized: "The routine was modified. Please confirm again.", table: "Yuyu")
        guard let saved = try await store.readForEdit(host, routine.id) else {
          failure = modified
          return
        }
        let currentZone = store.lists[host.id]?.timeZone
        let currentClock = RoutineScheduleClock(trigger, host: currentZone)
        let decision = RoutineFieldEdit.compare(original: original, draft: trigger, saved: saved.trigger)
        if decision == .confirm || (decision == .save && currentClock != clock) {
          original = saved.trigger
          hostZone = currentZone
          failure = modified
          return
        }
        if decision == .save {
          guard host.state.isConnected, currentClock.problem(draft, now: Date.now.timeIntervalSince1970 * 1000) == nil
          else { return }
          store.put(host.id, try await host.client.updateRoutine(routine.id, [.trigger(trigger)]))
        }
        dismiss()
      } catch {
        failure = host.words(for: error)
      }
    }
  }

  @ViewBuilder private var kinds: some View {
    let selection = Binding<ScheduleEditor.Kind>(
      get: { kind },
      set: { next in
        guard kind != next || draft.isUnknownKind else { return }
        let nextHour =
          clock.calendar.nextDate(
            after: .now, matching: DateComponents(minute: 0), matchingPolicy: .nextTime) ?? .now
        switch next {
        case .once: draft = .once(at: clock.once(nextHour))
        case .every: draft = .every(minutes: 60, from: (nextHour.timeIntervalSince1970 * 1000).rounded())
        default: draft = ScheduleEditor.convert(draft, to: next)
        }
        kind = next
      })
    if type.isAccessibilitySize {
      Picker("Kind", selection: selection) {
        ForEach(ScheduleEditor.Kind.allCases, id: \.self) { option in Text(option.name).tag(option) }
      }
      .pickerStyle(.menu)
      .frame(minHeight: 44)
    } else {
      Segmented(selection: selection, options: ScheduleEditor.Kind.allCases, track: Palette.selected, height: 40) {
        Text($0.name)
      }
      .frame(minHeight: 44)
      .accessibilityLabel("Kind")
    }
  }

  @ViewBuilder private var fields: some View {
    switch draft {
    case .once(let at):
      let date = Binding<Date>(
        get: { clock.date(once: at) },
        set: { draft = .once(at: clock.once($0)) })
      DatePicker(selection: date, displayedComponents: .date) {
        Text("Which day (routine)", tableName: "Yuyu")
      }
      .padding(.horizontal, 16)
      .frame(minHeight: 52)
      .hairlineCard(radius: 22)
      wheel(date)
    case .weekly(let days, let time):
      wheel(
        Binding(
          get: { clock.date(clock: time) },
          set: { draft = .weekly(days: days, time: clock.clock($0)) }))
      if kind == .weekly { weekdays(days, time: time) }
    case .every(let minutes, let from):
      interval(minutes, from: from)
    case .cron(let expression):
      VStack(spacing: 10) {
        TextField("0 9 * * 1-5", text: Binding(get: { expression }, set: { draft = .cron(expression: $0) }))
          .font(Typography.mono(23, weight: .medium))
          .multilineTextAlignment(.center)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.done)
          .padding(.horizontal, 14)
          .frame(minHeight: 72)
          .hairlineCard(radius: 22)
          .accessibilityLabel("Cron expression")
        Group {
          if let cron = try? Cron.parse(expression), cron.months.count == 12, cron.daysOfMonth.count == 31,
            cron.domStar, cron.hours.count == 1, cron.minutes.count == 1,
            let hour = cron.hours.first, let minute = cron.minutes.first
          {
            let time = String(format: "%02d:%02d", hour, minute)
            Text(verbatim: RoutineFormat.words(.weekly(days: cron.daysOfWeek, time: time)))
          } else {
            Text("minute hour day month weekday · * any · a-b range · a,b list · */n every n")
          }
        }
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink2)
        .multilineTextAlignment(.center)
      }
    case .unknown:
      Text("This schedule's kind is newer than the app.")
    }
  }

  private func wheel(_ date: Binding<Date>) -> some View {
    DatePicker("Time", selection: date, displayedComponents: .hourAndMinute)
      .datePickerStyle(.wheel)
      .labelsHidden()
      .frame(maxWidth: .infinity)
      .hairlineCard(radius: 26)
  }

  private func weekdays(_ days: [Int], time: String) -> some View {
    let calendar = ShownLanguage.calendar(.current)
    let order = [1, 2, 3, 4, 5, 6, 0]
    let columns = Array(
      repeating: GridItem(.flexible(minimum: 44), spacing: 0), count: type.isAccessibilitySize ? 4 : 7)
    return LazyVGrid(columns: columns, spacing: 8) {
      ForEach(order, id: \.self) { day in
        let selected = days.contains(day)
        Button {
          var next = Set(days)
          if selected {
            guard next.count > 1 else { return }
            next.remove(day)
          } else {
            next.insert(day)
          }
          draft = .weekly(days: next.sorted(), time: time)
        } label: {
          Text(verbatim: calendar.veryShortStandaloneWeekdaySymbols[day])
            .foregroundStyle(selected ? Palette.onFill : Palette.ink)
            .frame(minWidth: 44, minHeight: 44)
            .background(selected ? Palette.control : Palette.card, in: Circle())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: calendar.standaloneWeekdaySymbols[day]))
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }

  private func interval(_ minutes: Int, from: Double) -> some View {
    let choices = Set(ScheduleEditor.everyChoices + [20, minutes]).sorted()
    let previous = choices.last { $0 < minutes }
    let next = choices.first { $0 > minutes }
    return VStack(spacing: 10) {
      HStack(spacing: 8) {
        step(.minus, to: previous, from: from).accessibilityLabel(Text("Shorter interval", tableName: "Yuyu"))
        Text(verbatim: RoutineFormat.minutes(minutes))
          .font(Typography.scaled(30, .semibold, relativeTo: .title))
          .monospacedDigit()
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
        step(.plus, to: next, from: from).accessibilityLabel(Text("Longer interval", tableName: "Yuyu"))
      }
      .padding(14)
      .hairlineCard(radius: 26)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 6) { presets(minutes, from: from) }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 108))]) { presets(minutes, from: from) }
      }
      DatePicker(
        "Counted from",
        selection: Binding(
          get: { RoutineFormat.date(from) },
          set: { draft = .every(minutes: minutes, from: ($0.timeIntervalSince1970 * 1000).rounded()) }),
        displayedComponents: .hourAndMinute
      )
      .padding(.horizontal, 16)
      .frame(minHeight: 52)
      .hairlineCard(radius: 22)
    }
  }

  private func step(_ icon: ImageResource, to minutes: Int?, from: Double) -> some View {
    Button {
      if let minutes { draft = .every(minutes: minutes, from: from) }
    } label: {
      Image(icon: icon).font(Typography.icon(20))
        .frame(width: 48, height: 48)
        .background(Palette.subtle, in: Circle())
    }
    .buttonStyle(.plain)
    .disabled(minutes == nil)
  }

  private func presets(_ minutes: Int, from: Double) -> some View {
    ForEach([15, 30, 60, 120, 360], id: \.self) { value in
      Button {
        draft = .every(minutes: value, from: from)
      } label: {
        Text(verbatim: RoutineFormat.minutes(value))
          .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
          .foregroundStyle(minutes == value ? Palette.onFill : Palette.ink)
          .padding(.horizontal, 6)
          .frame(minWidth: 44, maxWidth: .infinity, minHeight: 38)
          .background(minutes == value ? Palette.control : Palette.card, in: Capsule())
          .frame(minHeight: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(minutes == value ? .isSelected : [])
    }
  }

  private func preview(_ runs: [ScheduledRun], now: Date) -> some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
    return VStack(alignment: .leading, spacing: 8) {
      Group {
        if kind == .once { Text("Runs once") } else { Text("Next three runs") }
      }
      .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
      .padding(.leading, 8)
      layout {
        ForEach(runs, id: \.at) { run in
          Text(verbatim: clock.when(run.at, now: now))
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .monospacedDigit()
            .multilineTextAlignment(.center)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: 44)
            .hairlineCard(radius: 14)
        }
      }
    }
  }
}

private extension Schedule {
  var isUnknownKind: Bool {
    if case .unknown = self { return true }
    return false
  }
}

extension RoutineScheduleClock {
  func day(_ date: Date, now: Date) -> String {
    calendar.isDate(date, equalTo: now, toGranularity: .year)
      ? format(date, .dateTime.month(.abbreviated).day().weekday(.abbreviated))
      : format(date, .dateTime.year().month(.abbreviated).day().weekday(.abbreviated))
  }

  func when(_ at: Double, now: Date) -> String {
    let date = RoutineFormat.date(at)
    let time = format(date, .dateTime.hour().minute())
    let days = dayDelta(date, now: now)
    switch days {
    case 0: return String(localized: "Today \(time)")
    case 1: return String(localized: "Tomorrow \(time)")
    default: return "\(previewDay(date, daysFromToday: days)) \(time)"
    }
  }
}
