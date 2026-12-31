import SwiftUI
import YuyuKit

struct OverviewSelectionMark: View {
  let selected: Bool

  var body: some View {
    ZStack {
      Circle()
        .fill(selected ? Palette.primaryBg : Color.clear)
      Circle()
        .strokeBorder(selected ? Palette.control : Palette.lineStrong, lineWidth: 1.75)
      if selected {
        Image(icon: .check)
          .font(Typography.icon(12, .bold))
          .foregroundStyle(Palette.primaryInk)
      }
    }
    .frame(width: 22, height: 22)
  }
}

struct OverviewAnswerPage: View {
  let batch: OverviewAnswerBatch
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var expanded: Set<Int> = []
  @State private var confirming = false

  static func open(in app: AppModel) -> OverviewAnswerBatch? {
    let asks = app.requests.asks
    let items = app.requests.standing(in: app)
    guard items.count >= 2 else { return nil }
    return OverviewAnswerBatch.open(items.compactMap { item in
      let host = item.host
      guard host.state.isConnected, let session = item.sessionId, let entry = item.entryId,
        case .permission(let tool)? = item.ask(asks), tool.id == entry
      else { return nil }
      let generation = host.welcomeGeneration
      return .init(
        hostId: host.id, computer: host.displayName, sessionId: session, title: item.title, folder: item.folder,
        tool: tool, client: host.client,
        check: { [weak app, weak host] in
          guard let app, let host, app.host(host.id) === host, host.state.isConnected, !host.wasRemoved,
            host.welcomeGeneration == generation, !app.lock.locked
          else { return .skipped }
          guard let current = asks.ask(host, session, entryId: entry) else { return .gone }
          return current == .permission(tool) ? .current : .skipped
        },
        refresh: { [weak host] in host?.requestsMayDiffer(session) })
    })
  }

  var body: some View {
    NavigationStack {
      List {
        ForEach(batch.rows.indices, id: \.self) { index in
          row(batch.rows[index], index: index).plainRow()
        }
      }
      .plainList()
      .navigationTitle(Text("Answer together…", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Done") { dismiss() }.disabled(batch.busy)
        }
      }
      .safeAreaInset(edge: .bottom) {
        HStack(spacing: 8) {
          if batch.busy {
            ProgressView()
          } else {
            action(allow: false)
            action(allow: true)
          }
        }
        .padding()
        .background(Palette.app)
      }
      .alert(confirmTitle, isPresented: $confirming) {
        Button("Cancel", role: .cancel) { batch.cancel() }
        Button(batch.pending == true ? String(localized: "Allow once") : String(localized: "Deny")) {
          Task { await batch.confirm(inFlight: app.requests.inFlight) { await AppLock.mayAllow() } }
        }
      }
      .alert(resultTitle, isPresented: Binding(get: { batch.result != nil }, set: { _ in })) {
        Button("OK") { dismiss() }
      }
    }
    .interactiveDismissDisabled(batch.busy)
  }

  private func row(_ row: OverviewAnswerBatch.Row, index: Int) -> some View {
    let selected = batch.selected.contains(index)
    let full = expanded.contains(index)
    let subject = AskedSubject(row.tool, folder: row.folder)
    let line: String
    switch row.tool.toolKind {
    case .execute, .read, .edit, .delete, .move, .fetch: line = row.tool.askedLine(folder: row.folder)
    default: line = subject.batchLine(title: row.tool.approvalTitle)
    }
    return HStack(spacing: 12) {
      Button { batch.toggle(index) } label: {
        HStack(spacing: 12) {
          OverviewSelectionMark(selected: selected)
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: row.title).font(.headline)
            Text(verbatim: row.computer).font(.footnote).foregroundStyle(Palette.ink2)
            Text(verbatim: line).font(.subheadline)
            if let reason = subject.primaryReason {
              Text(verbatim: reason).font(.footnote).foregroundStyle(Palette.ink2)
            }
          }
          .lineLimit(full ? nil : 2)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
      }
      .accessibilityAddTraits(selected ? [.isSelected] : [])
      .disabled(batch.busy)
      Button {
        if !expanded.insert(index).inserted { expanded.remove(index) }
      } label: {
        Image(icon: full ? .chevronUp : .chevronDown).frame(width: 44, height: 44)
      }
      .accessibilityLabel(full ? Text("Collapse") : Text("Expand"))
    }
    .buttonStyle(.plain)
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .background(selected ? Palette.controlTint : Color.clear)
  }

  private func action(allow: Bool) -> some View {
    Button {
      batch.ask(allow: allow)
      confirming = batch.pending != nil
    } label: {
      (allow ? Text("Allow once") : Text("Deny"))
        .font(.headline)
        .foregroundStyle(allow ? Palette.primaryInk : Palette.danger)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(allow ? Palette.primaryBg : Palette.dangerTint, in: Capsule())
    }
    .disabled(batch.selected.isEmpty)
    .opacity(batch.selected.isEmpty ? 0.38 : 1)
  }

  private var confirmTitle: String {
    let count = batch.selected.count
    return batch.pending == true
      ? String(localized: "Allow \(count) safe requests once?")
      : String(localized: "Deny \(count) safe requests?")
  }

  private var resultTitle: String {
    guard let result = batch.result else { return "" }
    var parts = [result.allow
      ? String(localized: "Allowed \(result.sent)", table: "Yuyu")
      : String(localized: "Denied \(result.sent)", table: "Yuyu")]
    if result.gone > 0 { parts.append(String(localized: "\(result.gone) already handled", table: "Yuyu")) }
    if result.skipped > 0 { parts.append(String(localized: "\(result.skipped) skipped", table: "Yuyu")) }
    if result.failed > 0 { parts.append(String(localized: "\(result.failed) failed", table: "Yuyu")) }
    return parts.joined(separator: " · ")
  }
}
