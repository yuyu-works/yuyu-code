import SwiftUI
import YuyuKit

/// The access a permission asks for, a row each with its whole path, so nobody allows what they
/// haven't seen; or a warning where the computer doesn't say. Nothing for a permission that asks
/// for no more than its title and command say.
struct AskedAccessRows: View {
  let tool: ToolEntry
  @Environment(\.requestFoldGate) private var foldGate
  @State private var foldOwner = UUID()
  @State private var showsAll = false

  var body: some View {
    let rows = tool.askedAccess
    let folds = rows.count > 6
    let isWhole = !folds || showsAll
    let foldId = "asked-access:\(tool.id):\(tool.permission?.requestId ?? "")"
    if !rows.isEmpty {
      VStack(alignment: .leading, spacing: 7) {
        // Codex's request for access alone has this for its title already.
        if tool.toolKind == .execute, tool.asksForAccess,
          let title = HostMessage("codex.approval.permissionsTitle").text
        {
          Text(verbatim: title)
            .font(Typography.scaled(12, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
        }
        RequestRows {
          ForEach(Array(rows.prefix(folds && !showsAll ? 5 : rows.count).enumerated()), id: \.offset) { _, row in
            Text(verbatim: VisibleText.marked(row))
              .foregroundStyle(Palette.ink)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.vertical, 9)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        if folds {
          Button {
            withAnimation(.snappy(duration: 0.22)) { showsAll.toggle() }
          } label: {
            showsAll ? Text("Show less") : Text("Show all \(rows.count)")
          }
          .font(Typography.scaled(14, .medium, relativeTo: .footnote))
          .foregroundStyle(Palette.control)
          .buttonStyle(.plain)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .onChange(of: foldId) { old, new in
        foldGate?.remove(old, owner: foldOwner)
        showsAll = false
        foldGate?.report(new, owner: foldOwner, whole: !folds) {
          withAnimation(.snappy(duration: 0.22)) { showsAll = true }
        }
      }
      .onChange(of: isWhole, initial: true) { _, next in
        foldGate?.report(foldId, owner: foldOwner, whole: next) {
          withAnimation(.snappy(duration: 0.22)) { showsAll = true }
        }
      }
      .onDisappear { foldGate?.remove(foldId, owner: foldOwner) }
    } else if tool.asksForAccess {
      Banner(tone: .warn, icon: .alert) {
        Text(
          "The access it asks for isn’t listed here. Find out what it needs before you allow it.", tableName: "Yuyu"
        )
        .fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}
