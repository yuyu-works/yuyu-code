import SwiftUI
import YuyuKit

/// One list row owns the whole tree, including the swipe, context menu and selected background.
struct HomeFamilyCard: View {
  let node: HomeNode
  let run: RunLine?
  let pinned: Bool
  let computer: String?
  let selected: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var regular
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @AppStorage(SubagentList.showFinishedKey) private var showFinished = false
  @State private var expanded = false
  @State private var listing = false

  private var host: HostModel { node.host }

  var body: some View {
    let members = node.session.map { host.swarmSidebarMembers(for: $0) } ?? []
    let agents = node.subagents.filter { showFinished || $0.working }
    let tag = disclosure(members: members.count, agents: agents.count)
    let status = HomeCardStatus(node: node, run: run, decides: node.onlyDecides(in: app))
    let detail = status.line(
      replacing: childStatus,
      context: [
        pinned ? (node.scratch ? Text("No project") : Text(verbatim: host.projectName(node.projectPath))) : nil,
        computer.map { Text(verbatim: $0) },
      ])
    let muted =
      node.session.map { NotificationsModel.shared.states[host.id]?.choices.muted.contains($0.id) == true } ?? false
    let name = Text(verbatim: node.title)
    let title = muted ? Text("\(name) \(Image(icon: .bellOff))") : name
    VStack(spacing: 0) {
      if let tag {
        HomeCardLabel(
          mark: node.cardMark(in: app), title: title, detail: detail, end: status.end,
          unread: status.unread, tag: tag, open: open
        )
        .popover(isPresented: $listing) {
          if let session = node.session {
            SubagentList(host: host, session: session, subagents: node.subagents) { listing = false }
              .presentationCompactAdaptation(.popover)
          }
        }
      } else {
        Button(action: open) {
          HomeCardLabel(
            mark: node.cardMark(in: app), title: title, detail: detail, end: status.end, unread: status.unread)
        }
        .buttonStyle(HomeCardPressStyle()).accessibilityElement(children: .combine)
      }
      if expanded {
        let children = node.task.map(workflowRows) ?? node.children
        VStack(spacing: 0) {
          ForEach(children) { child in
            childRow(child, isLast: members.isEmpty && child.id == children.last?.id)
          }
          if let session = node.session {
            ForEach(members) { member in
              HomeBranchRow(
                name: Text(verbatim: member.name), isLast: member.id == members.last?.id,
                selected: isSelected(member.sessionId),
                action: { app.openSwarmSidebarMember(host: host, coordinator: session, member: member) }
              ) {
                SwarmMemberMark(name: member.name, colorKey: member.colorKey, size: 20)
              } end: {
                if member.needsYou {
                  HomeCardEnd.waiting(1)
                } else if member.working {
                  HomeCardEnd.running(live: host.state.isConnected)
                } else {
                  done
                }
              }
            }
          }
          if !agents.isEmpty, let session = node.session {
            SubagentBadge(host: host, session: session, subagents: node.subagents)
          }
        }.padding(.bottom, 9).transition(.identity)
      }
    }
    .homeCardSurface(selected: selected, dim: host.isOffline)
  }

  private func open() {
    if let task = node.task { app.open(TaskRef(hostId: host.id, taskId: task.id)) } else { open(node.parentId) }
  }

  private func open(_ id: String) {
    if let target = app.stepHost(for: id, in: nil, summary: node.task, from: host) {
      app.open(SessionRef(hostId: target.id, sessionId: id), regular: regular)
    } else {
      app.showComputerNotPaired()
    }
  }

  private func isSelected(_ id: String?) -> Bool {
    guard let id, let target = app.stepHost(for: id, in: nil, summary: node.task, from: host) else { return false }
    return app.selection == SessionRef(hostId: target.id, sessionId: id)
  }

  private var childStatus: Text? {
    guard node.task == nil, !node.ownWaits else { return nil }
    let waiting = node.children.count(where: \.waits)
    if waiting > 0 {
      return Text("\(waiting) sub-sessions need you", tableName: "Yuyu").foregroundStyle(Palette.att)
    }
    let running = node.children.count(where: \.running)
    if !node.ownRuns && running > 0 {
      return Text("\(running) sub-sessions running", tableName: "Yuyu").foregroundStyle(Palette.ink)
    }
    return nil
  }

  private func disclosure(members: Int, agents: Int) -> HomeCardTag? {
    let title: Text
    var spoken: Text?
    if let task = node.task {
      // Once it ended, or while nobody knows how far it is, its steps are on its own page.
      guard task.status == .running, !host.isCutOff, !task.steps.isEmpty else { return nil }
      title = Text(verbatim: "\(task.workflowStepAt)/\(task.steps.count)")
      spoken = Text("Step \(task.workflowStepAt) of \(task.steps.count)")
    } else if members > 0 {
      title = Text("\(members) members")
    } else if !node.children.isEmpty {
      title = Text("\(node.children.count) sub-sessions")
    } else if agents > 0 {
      return HomeCardTag(title: Text("\(agents) sub-agents", tableName: "Yuyu"), expanded: listing) {
        listing = true
      }
    } else {
      return nil
    }
    return HomeCardTag(title: title, spoken: spoken, inline: node.isTask, expanded: expanded) {
      withAnimation(reduceMotion ? nil : .homeFold) { expanded.toggle() }
    }
  }

  private func workflowRows(_ task: TaskSummary) -> [HomeChild] {
    // The tree only includes started steps and local summaries. Fill in missing steps and remote
    // step sessions from each step's executing computer so the card shows what the step is doing.
    HomeChild.workflowRows(for: task, children: node.children) { step in
      guard let id = step.sessionId, !id.isEmpty else { return nil }
      let other = (step.hostId?.isEmpty == false ? step.hostId : nil) ?? task.otherHost(of: id)
      return app.stepHost(otherHostId: other, from: host)?.summary(id)
    }
  }

  private func childRow(_ child: HomeChild, isLast: Bool) -> some View {
    let step = child.step
    let name = Text(verbatim: step?.name ?? child.session?.shownTitle ?? "")
    let note = child.session?.activity?.shownText.map {
      HomeCardDetail.activity($0, in: child.session, running: child.running)
    }
    let round = step.flatMap { $0.rounds > 1 ? HomeCardDetail(text: Text("Round \($0.rounds)")) : nil }
    return HomeBranchRow(
      name: name, note: round ?? note, deep: child.level > 1, isLast: isLast, selected: isSelected(child.sessionId),
      action: child.sessionId.map { id in { open(id) } }
    ) {
      if let id = child.session?.agentId ?? child.agentId, !id.isEmpty {
        AgentMark(id, size: 16)
      } else if let step {
        switch step.state {
        case .needsYou, .done, .error:
          Image(systemName: "person")
        case .notReached, .waiting, .running, .unknown:
          Circle().strokeBorder(Palette.line, lineWidth: 1.5).frame(width: 14, height: 14)
        }
      } else {
        Image(icon: .chat)
      }
    } end: {
      if !child.subagents.isEmpty, let session = child.session {
        SubagentBadge(host: host, session: session, subagents: child.subagents)
      }
      if child.waits || step?.state == .needsYou {
        HomeCardEnd.waiting(max(1, child.asking?.permissionCount ?? 0))
      } else if child.running {
        let live = HomeChild.isRunningLive(
          stepHostId: step?.hostId,
          sessionId: child.sessionId,
          task: node.task,
          taskHostConnected: host.state.isConnected
        ) { other in
          app.stepHost(otherHostId: other, from: host)?.state.isConnected
        }
        HomeCardEnd.running(live: live)
      } else if step?.state == .done {
        done
      } else if step?.state == .error {
        Image(systemName: "exclamationmark.triangle").foregroundStyle(Palette.dangerStrong).accessibilityLabel("Error")
      } else if let session = child.session {
        HomeCardStatus.time(session.updatedAt)
      } else {
        Text("Not started", tableName: "Yuyu")
      }
    }
  }

  private var done: some View {
    Image(icon: .check).font(Typography.icon(13)).foregroundStyle(Palette.ok).frame(width: 20).accessibilityLabel(
      "Done")
  }
}

private struct HomeBranchRow<Mark: View, End: View>: View {
  let name: Text
  var note: HomeCardDetail?
  var deep = false
  let isLast: Bool
  var selected = false
  let action: (() -> Void)?
  @ViewBuilder let mark: () -> Mark
  @ViewBuilder let end: () -> End

  var body: some View {
    HStack(spacing: 0) {
      Group {
        if let action {
          Button(action: action) { label }.buttonStyle(HomeCardPressStyle())
        } else {
          label
        }
      }
      HStack(spacing: 5) { end() }
        .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.trailing, 16).frame(minHeight: 42)
    .background(alignment: .leading) {
      Rectangle().fill(Palette.lineSubtle).frame(width: 1.5)
        .scaleEffect(y: isLast ? 0.5 : 1, anchor: .top)
        .padding(.leading, 32.25)
    }
    .background(selected ? Palette.selected : .clear, in: RoundedRectangle(cornerRadius: 9))
  }

  private var label: some View {
    HStack(spacing: 0) {
      if deep {
        Rectangle().fill(Palette.lineSubtle).frame(width: 28, height: 1.5).padding(.leading, 33)
      }
      mark().font(Typography.icon(15)).foregroundStyle(Palette.ink3)
        .frame(width: 24, height: 24).background(selected ? Palette.selected : Palette.card)
        .padding(.leading, deep ? 0 : 21).padding(.trailing, deep ? 8 : 20)
      name.font(Typography.scaled(15, relativeTo: .subheadline)).lineLimit(1)
        .foregroundStyle(action == nil ? Palette.ink3 : Palette.ink)
      if let note {
        note.font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          .padding(.leading, 7)
      }
      Spacer(minLength: 5)
    }.frame(minHeight: 42).contentShape(Rectangle())
  }
}
