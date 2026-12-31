import SwiftUI
import YuyuKit

struct RoutineLevelSheet: View {
  private enum Choice: Equatable {
    case level(PermissionScope.Level)
    case full
    case preset(String)
  }

  let store: RoutinesStore
  let host: HostModel
  /// Keep the routine that was shown, even if an event replaces it while the sheet is up.
  let routine: Routine
  @Binding var failure: String?
  @State private var choice: Choice
  @State private var confirming: Routine?
  @State private var granting = false
  @Environment(\.dismiss) private var dismiss

  init(store: RoutinesStore, host: HostModel, routine: Routine, failure: Binding<String?>) {
    self.store = store
    self.host = host
    self.routine = routine
    _failure = failure
    let initial: Choice =
      if let mode = routine.standalonePermissionMode {
        .preset(mode)
      } else if routine.hasBotFullAccess {
        .full
      } else {
        .level(routine.scope.level)
      }
    _choice = State(initialValue: initial)
  }

  private var live: Bool { host.state.isConnected }
  private var displayedFullAccess: Bool? {
    routine.displayedBotFullAccess(connected: live, features: host.features)
  }

  var body: some View {
    FittedSheet(desk: true) {
      RoutineEditHeader(title: Text("Permissions"), enabled: live, busy: granting, save: save)
    } content: {
      VStack(spacing: 14) {
        VStack(spacing: 0) {
          ForEach(PermissionScope.Level.allCases, id: \.self) { level in
            if level != .read { divider }
            row(
              .level(level), title: RoutineFormat.levelName(level),
              detail: RoutineScopeRows.detail(level, projectName: routine.projectPath.map(host.projectName)))
          }
          if displayedFullAccess != nil {
            divider
            row(
              .full, title: String(localized: "Full access"),
              detail: String(
                localized:
                  "Allow edits, commands and reads outside the project without asking where the Bot has Full access."))
          }
          if let mode = routine.standalonePermissionMode {
            divider
            row(.preset(mode), title: RoutineFormat.permissionModeName(mode), detail: nil)
          }
        }
        .hairlineCard(radius: 22)
        .disabled(!live || granting)
        if !live {
          Text("\(host.displayName) is offline.")
        } else if choice == .full {
          Text(verbatim: RoutineScopeRows.fullWarning).foregroundStyle(Palette.dangerStrong)
        } else if choice == .preset("full-access") {
          Text(verbatim: RoutineScopeRows.fullWarning).foregroundStyle(Palette.dangerStrong)
          RoutineScopeNote(bot: false, fullAccess: true)
        } else {
          RoutineScopeNote(bot: displayedFullAccess != nil)
        }
      }
      .font(Typography.scaled(13, relativeTo: .footnote))
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 12)
      .padding(.bottom, 8)
    }
    .interactiveDismissDisabled(granting)
    .alert(
      "Grant Full access?",
      isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
      presenting: confirming
    ) { target in
      Button("Allow Full access", role: .destructive) {
        guard !granting else { return }
        granting = true
        RoutinesStore.cardWrites.enqueue(host: host.id, routine: target.id) {
          await confirmFullAccess(for: target)
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text(RoutineScopeRows.fullConfirmWarning)
    }
  }

  private var divider: some View {
    Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 16)
  }

  private func row(_ option: Choice, title: String, detail: String?) -> some View {
    let selected = choice == option
    return Button {
      choice = option
    } label: {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          Text(verbatim: title)
            .font(Typography.scaled(16, selected ? .semibold : .regular, relativeTo: .callout))
            .foregroundStyle(selected ? Palette.link : Palette.ink)
          if selected, let detail { Text(verbatim: detail).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if selected { Image(icon: .check).font(Typography.icon(18)).foregroundStyle(Palette.link) }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 9)
      .frame(minHeight: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func save() {
    guard live, !granting else { return }
    switch choice {
    case .preset:
      dismiss()
    case .full:
      if routine.hasBotFullAccess {
        dismiss()
      } else if displayedFullAccess == false {
        confirming = routine
      } else {
        modified()
      }
    case .level(let level):
      let edit = RoutineScopeEdit.level(level, confirmed: routine)
      guard let current = store.routine(host.id, routine.id), edit.matches(current) else {
        modified()
        return
      }
      if current.scope.level != level || current.hasBotFullAccess || current.standalonePermissionMode != nil {
        store.saveScope(host, current.id, edit)
      }
      dismiss()
    }
  }

  private func modified() {
    failure = String(localized: "The routine was modified. Please confirm again.", table: "Yuyu")
    dismiss()
  }

  private func confirmFullAccess(for target: Routine) async {
    defer { granting = false }
    let result = await BotRoutineFullAccessGrant.execute(
      confirmed: target,
      verify: { await AppLock.mayChooseFullAccess() },
      isConnected: { host.state.isConnected },
      features: { host.features },
      reload: { try await host.client.routines() },
      applySnapshot: { store.apply(host.id, list: $0) },
      update: { id, changes in try await host.client.updateRoutine(id, changes) },
      errorMessage: { host.words(for: $0) ?? "" }
    )
    switch result {
    case .granted(let updated):
      store.put(host.id, updated)
    case .cancelled:
      return
    case .modified, .unsupported:
      modified()
      return
    case .hostUnavailable:
      failure = String(localized: "\(host.displayName) is offline.")
    case .reloadFailed(let message), .updateFailed(let message):
      if !message.isEmpty { failure = message }
    }
    dismiss()
  }
}

struct RoutineScopeNote: View {
  let bot: Bool
  var fullAccess = false

  var body: some View {
    if bot {
      Text(
        "Each project session uses the lower of this Routine’s permissions and the Bot’s grant for that target. The Bot’s own workspace is limited to editing and running commands."
      )
    } else if !fullAccess {
      Text("For anything else, the run asks you first.", tableName: "Yuyu")
    }
    Text("A run stops at its time limit, including time spent waiting for approval.", tableName: "Yuyu")
  }
}
