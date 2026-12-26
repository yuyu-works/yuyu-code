import SwiftUI
import YuyuKit

/// Home and Computers offer the same recovery actions, scoped to the current server.
struct DamagedPairingsCard: View {
  @Environment(AppModel.self) private var app
  let store: KnownHostStore
  @State private var confirming = false
  @State private var failed = false

  var body: some View {
    switch store.readout {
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
          if failed { Text("Nothing was removed. Try again.", tableName: "Yuyu") }
          HStack {
            Button {
              app.open(.addComputer)
            } label: {
              Text("Pair again", tableName: "Yuyu")
            }
            Button("Remove…") { confirming = true }
          }
          .buttonStyle(.secondary(.small))
        }
      }
      .alert(Text("Remove the damaged entries?", tableName: "Yuyu"), isPresented: $confirming) {
        Button("Remove", role: .destructive) { recover { try store.discardDamaged() } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          "The computers that are listed stay. To use a removed one, pair it as a new computer.",
          tableName: "Yuyu")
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
          if failed { Text("Tried again just now, without success.", tableName: "Yuyu") }
          HStack {
            Button("Try again") {
              app.retryPairings()
              failed = !store.readout.opened
            }
            if copy != nil {
              Button {
                confirming = true
              } label: {
                Text("Start over…", tableName: "Yuyu")
              }
            }
          }
          .buttonStyle(.secondary(.small))
        }
      }
      .alert(Text("Start over with an empty list?", tableName: "Yuyu"), isPresented: $confirming) {
        Button(role: .destructive) {
          recover { try store.startOver() }
        } label: {
          Text("Clear the list", tableName: "Yuyu")
        }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          "This clears the list of computers on this device. You have to pair every computer again. The copy of the damaged file is kept.",
          tableName: "Yuyu")
      }
    }
  }

  private func recover(_ action: () throws -> Void) {
    guard app.knownHosts === store else { return }
    do {
      try action()
      app.restorePairedComputers()
    } catch {
      failed = true
    }
  }
}
