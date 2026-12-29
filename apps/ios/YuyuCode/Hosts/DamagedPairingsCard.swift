import SwiftUI
import YuyuKit

/// Home and Computers offer the same recovery actions, scoped to the current server.
struct DamagedPairingsCard: View {
  @Environment(AppModel.self) private var app
  let store: KnownHostStore
  @State private var confirmation: KnownHostStore.Recovery?
  @State private var changed = false
  @State private var failed = false

  var body: some View {
    let snapshot = store.recovery
    content(snapshot)
      .alert(item: $confirmation) { prompt($0) }
      .onChange(of: ObjectIdentifier(store)) {
        confirmation = nil
        failed = false
        changed = false
      }
  }

  @ViewBuilder private func content(_ snapshot: KnownHostStore.Recovery) -> some View {
    switch snapshot.readout {
    case .unavailable, .opened(0): EmptyView()
    case .opened(let count):
      Banner(tone: .warn, icon: .alert) {
        VStack(alignment: .leading, spacing: 8) {
          Group {
            if count == 1 {
              Text("1 computer has to be paired again", tableName: "Yuyu")
            } else {
              Text("\(count) computers have to be paired again", tableName: "Yuyu")
            }
          }
          .fontWeight(.semibold)
          Text("Damaged entries stay on this device until you pair again or remove them.", tableName: "Yuyu")
          if store.needsSpace {
            Text("Free up space on this device and try again.", tableName: "Yuyu")
          } else if failed {
            Text("Nothing was removed. Try again.", tableName: "Yuyu")
          }
          actions {
            Button {
              app.open(.addComputer)
            } label: {
              Text("Pair again", tableName: "Yuyu")
            }
            Button("Remove…") { ask(snapshot) }
          }
        }
      }
    case .damagedFile(let copy):
      Banner(tone: .warn, icon: .alert) {
        VStack(alignment: .leading, spacing: 8) {
          Text("The list of paired computers can't be opened", tableName: "Yuyu").fontWeight(.semibold)
          if copy != nil {
            Text("The file is damaged. Yuyu Code did not change it and saved a copy on this device.", tableName: "Yuyu")
          } else {
            Text("The file is damaged. Yuyu Code did not change it.", tableName: "Yuyu")
            Text("The copy could not be saved. You can start over once there is a copy.", tableName: "Yuyu")
          }
          if store.needsSpace {
            Text("Free up space on this device and try again.", tableName: "Yuyu")
          } else if failed {
            Text("Tried again just now, without success.", tableName: "Yuyu")
          }
          actions {
            Button("Try again") {
              app.retryPairings()
              failed = !store.readout.opened
            }
            if copy != nil {
              Button {
                ask(snapshot)
              } label: {
                Text("Start over…", tableName: "Yuyu")
              }
            }
          }
        }
      }
    }
  }

  private func actions<Buttons: View>(@ViewBuilder _ buttons: () -> Buttons) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack { buttons() }.fixedSize(horizontal: true, vertical: false)
      VStack(alignment: .leading) { buttons() }
    }
    .buttonStyle(.secondary(.small))
  }

  private func ask(_ snapshot: KnownHostStore.Recovery) {
    guard app.knownHosts === store else { return }
    changed = false
    confirmation = snapshot
  }

  private func prompt(_ snapshot: KnownHostStore.Recovery) -> Alert {
    let remove = snapshot.readout.opened
    let title =
      remove
      ? Text("Remove the damaged entries?", tableName: "Yuyu")
      : Text("Start over with an empty list?", tableName: "Yuyu")
    let detail =
      remove
      ? Text("The computers that are listed stay. To use a removed one, pair it as a new computer.", tableName: "Yuyu")
      : Text(
        "This clears the list of computers on this device. You have to pair every computer again. The copy of the damaged file is kept.",
        tableName: "Yuyu")
    let notice = Text("The list has changed. Check it again before continuing.", tableName: "Yuyu")
    let message = changed ? Text("\(notice)\n\(detail)") : detail
    return Alert(
      title: title, message: message,
      primaryButton: .destructive(remove ? Text("Remove") : Text("Clear the list", tableName: "Yuyu")) {
        recover(snapshot)
      },
      secondaryButton: .cancel())
  }

  private func recover(_ snapshot: KnownHostStore.Recovery) {
    guard app.knownHosts === store else { return }
    do {
      if snapshot.readout.opened {
        try store.discardDamaged(confirmed: snapshot)
      } else {
        try store.startOver(confirmed: snapshot)
      }
      failed = false
      app.restorePairedComputers()
    } catch KnownHostStore.RecoveryError.changed {
      app.restorePairedComputers()
      // Let the previous alert finish dismissing before presenting the updated contents.
      DispatchQueue.main.async {
        guard app.knownHosts === store else { return }
        let current = store.recovery
        guard confirmation == nil, current.readout.needsAttention, current.readout.opened == snapshot.readout.opened,
          current.readout != .damagedFile(copy: nil)
        else { return }
        changed = true
        confirmation = current
      }
    } catch {
      failed = true
    }
  }
}
