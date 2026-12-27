import SwiftUI
import YuyuKit

struct WorkflowHistorySheet: View {
  let item: HomeProject
  static let opened = Date.now.timeIntervalSince1970 * 1000
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    NavigationStack {
      List(item.workflowHistory) { task in
        Button {
          dismiss()
          app.open(TaskRef(hostId: item.host.id, taskId: task.id))
        } label: {
          HStack(spacing: 10) {
            TaskRing(task: task, size: 18, line: 2)
            VStack(alignment: .leading, spacing: 4) {
              Text(verbatim: task.title).lineLimit(1).foregroundStyle(.primary)
              HStack {
                if task.status == .done {
                  Text("Workflow returned", tableName: "Yuyu")
                } else if task.status == .dropped {
                  Text("Workflow ended early", tableName: "Yuyu")
                } else {
                  Text("Stopped at step \(task.at ?? 1)", tableName: "Yuyu")
                }
                if let id = task.from?.sessionId, let source = item.host.summary(id) {
                  Text(verbatim: source.shownTitle).lineLimit(1)
                }
              }.font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(Date(timeIntervalSince1970: (task.endedAt ?? task.updatedAt) / 1000), style: .relative).font(.caption2)
              .foregroundStyle(.secondary)
          }
        }.buttonStyle(.plain)
      }
      .navigationTitle(Text("Workflow history", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }.presentationDetents([.medium, .large])
  }
}
