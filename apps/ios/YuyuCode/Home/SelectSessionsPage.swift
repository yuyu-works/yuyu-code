import YuyuKit
import SwiftUI

/// Home's sessions with a circle before each, to pin, mark, archive or delete many at once.
struct SelectSessionsPage: View {
  let hosts: [HostModel]
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @AppStorage(HomeBotOrder.key) private var botOrder = ""
  @State private var chosen: Set<String> = []
  @State private var deleting = false

  var body: some View {
    let groups = groups
    let all = groups.flatMap(\.projects).flatMap(\.nodes)
    let picked = all.filter { chosen.contains($0.id) }.compactMap { node in node.session.map { (node.host, $0) } }
    NavigationStack {
      List {
        ForEach(groups, id: \.host.id) { group in
          Section {
            ForEach(group.projects) { project in
              folder(project)
              ForEach(project.nodes) { row($0) }
            }
          } header: {
            if groups.count > 1 { heading(group.host, first: group.host.id == groups.first?.host.id) }
          }
          .listSectionSeparator(.hidden)
        }
      }
      .environment(\.defaultMinListHeaderHeight, 0)
      .plainList()
      .listSectionSpacing(0)
      .navigationTitle(picked.isEmpty ? Text("Select sessions") : Text("\(picked.count) selected"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button {
            dismiss()
          } label: {
            Image(icon: .close)
          }
          .accessibilityLabel("Close")
        }
        ToolbarItem(placement: .topBarTrailing) {
          if picked.count == all.count && !all.isEmpty {
            Button("Select none") { chosen = [] }
          } else {
            Button("Select all") { chosen = Set(all.map(\.id)) }
          }
        }
        ToolbarItemGroup(placement: .bottomBar) { actions(picked) }
      }
      .tint(Palette.ink)
    }
    .alert("Delete \(picked.count) sessions?", isPresented: $deleting) {
      Button("Delete", role: .destructive) {
        for (host, summary) in picked { host.delete(summary.id) }
        dismiss()
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("They are deleted from the computer with everything in them. This cannot be undone.")
    }
    .sensoryFeedback(.selection, trigger: chosen)
  }

  private struct Group {
    let host: HostModel
    let projects: [HomeProject]
  }

  /// Every project's own sessions, on the computers that can take a change now.
  private var groups: [Group] {
    hosts.filter(\.state.isConnected).compactMap { host in
      let projects = HomeProject.rows(for: host, shownBotIds: app.shownProjectBotIds).compactMap {
        item -> HomeProject? in
        let nodes = item.rows.flatMap(\.nodes).filter { $0.session.map { !$0.isBotWork } ?? false }
        return nodes.isEmpty ? nil : HomeProject(host: host, project: item.project, nodes: nodes)
      }
      let named = projects.filter { $0.project != nil } + projects.filter { $0.project == nil }
      return named.isEmpty ? nil : Group(host: host, projects: named)
    }
  }

  private func heading(_ host: HostModel, first: Bool) -> some View {
    HStack(spacing: 10) {
      HostIcon(host.info, size: 18, relativeTo: .callout).frame(width: HomeSize.mark)
      Text(verbatim: host.displayName).font(Typography.scaled(16, .semibold, relativeTo: .callout)).lineLimit(1)
      Spacer(minLength: 0)
    }
    .foregroundStyle(Palette.ink)
    .homeRow()
    .background(Palette.app)
    .textCase(nil)
    .listRowInsets(EdgeInsets())
    .accessibilityAddTraits(.isHeader)
  }

  private func folder(_ item: HomeProject) -> some View {
    let ids = item.nodes.map(\.id)
    let whole = ids.allSatisfy(chosen.contains)
    return Button {
      if whole { chosen.subtract(ids) } else { chosen.formUnion(ids) }
    } label: {
      HStack(spacing: 10) {
        SwiftUI.Group {
          if let project = item.project {
            ProjectIconMark(
              icon: project.icon, size: 23, fallback: .folder(repo: project.isRepository), dynamicType: false)
          } else {
            Image(icon: .folder).font(Typography.icon(20)).foregroundStyle(Palette.ink2)
          }
        }
        .frame(width: HomeSize.mark)
        item.name.font(Typography.scaled(17, relativeTo: .body)).foregroundStyle(Palette.ink).lineLimit(1)
        Spacer(minLength: 0)
      }
      .homeRow()
    }
    .buttonStyle(RowPressStyle())
    .accessibilityHint(whole ? Text("Double-tap to select none of it") : Text("Double-tap to select all of it"))
    .plainRow()
  }

  private func row(_ node: HomeNode) -> some View {
    let on = chosen.contains(node.id)
    return Button {
      if on { chosen.remove(node.id) } else { chosen.insert(node.id) }
    } label: {
      HStack(spacing: 12) {
        ZStack {
          Circle().strokeBorder(Palette.faint, lineWidth: 1.4).opacity(on ? 0 : 1)
          if on {
            Circle().fill(Palette.control)
            Image(icon: .check).font(Typography.icon(13, .bold)).foregroundStyle(.white)
          }
        }
        .frame(width: 22, height: 22)
        HomeNodeLabel(node: node, run: nil)
      }
      .homeRow()
    }
    .buttonStyle(RowPressStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
    .plainRow()
  }

  @ViewBuilder private func actions(_ picked: [(HostModel, SessionSummary)]) -> some View {
    let pinned = !picked.isEmpty && picked.allSatisfy { $0.1.pinnedAt != nil }
    Button {
      act(picked) { $0.pin($1.id, !pinned) }
    } label: {
      Image(icon: pinned ? .unpin : .pin)
    }
    .accessibilityLabel(pinned ? Text("Unpin") : Text("Pin"))
    .disabled(picked.isEmpty)
    Spacer()
    Button {
      act(picked) { host, summary in if summary.attention == .unread { host.markUnread(summary.id, false) } }
    } label: {
      Image(icon: .checkDouble)
    }
    .accessibilityLabel("Mark as read")
    .disabled(!picked.contains { $0.1.attention == .unread })
    Spacer()
    Button {
      act(picked) { $0.archive($1.id) }
      app.toast = Toast(message: String(localized: "Archived \(picked.count) sessions")) {
        for (host, summary) in picked { host.unarchive(summary.id) }
      }
    } label: {
      Image(icon: .archiveBox)
    }
    .accessibilityLabel("Archive")
    .disabled(picked.isEmpty)
    Spacer()
    Button(role: .destructive) {
      deleting = true
    } label: {
      Image(icon: .trash).foregroundStyle(picked.isEmpty ? Palette.faint : Palette.danger)
    }
    .accessibilityLabel("Delete")
    .disabled(picked.isEmpty)
  }

  private func act(_ picked: [(HostModel, SessionSummary)], _ each: (HostModel, SessionSummary) -> Void) {
    for (host, summary) in picked { each(host, summary) }
    dismiss()
  }
}
