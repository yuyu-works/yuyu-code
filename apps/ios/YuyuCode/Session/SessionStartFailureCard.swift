import SwiftUI
import YuyuKit

/// Trailing error card for a regular session in `.failed` state, showing why it stopped,
/// optional expandable details, Retry, and Continue in a new conversation when `canStartOver` is set.
struct SessionStartFailureCard: View {
  let model: SessionModel
  let session: SessionView
  let summary: SessionSummary?
  @AppStorage("usageHideAccountNames") private var hideAccountNames = false
  @State private var showDetail = false

  private var agentName: String {
    SessionStartFailure.displayAgentName(
      agentId: session.agentId,
      agents: model.host.agents,
      hideAccountNames: hideAccountNames,
      fallbackAgentName: model.host.agentName
    )
  }

  private var agentRemoved: Bool {
    if let agent = model.host.agents.first(where: { $0.id == session.agentId }) {
      return agent.registered == false
    }
    return model.host.hasLiveSessionAgents
  }

  private var state: SessionStartFailure {
    SessionStartFailure.resolve(
      status: session.status,
      origin: session.origin ?? summary?.origin,
      isBotWork: summary?.isBotWork == true,
      error: session.error,
      isOnline: model.host.state.isConnected,
      isArchived: model.host.isArchived(model.id) || summary?.archivedAt != nil,
      isProjectArchived: model.host.archivedProject(for: summary) != nil,
      worktreeUnreadable: summary?.worktree?.isUnreadable == true,
      agentRemoved: agentRemoved,
      hideAccountNames: hideAccountNames
    )
  }

  var body: some View {
    if case .failed(let card) = state {
      NoticeFrame(failure: true) {
        Image(icon: .alertCircle).font(Typography.icon(20)).foregroundStyle(Palette.dangerStrong)
      } content: {
        Text("\(agentName) stopped")
          .threadFont(15.5, .medium, relativeTo: .callout)
        if let message = card.message {
          Text(verbatim: message)
            .threadFont(14, relativeTo: .subheadline)
            .foregroundStyle(Palette.threadText)
            .padding(.top, 4)
        } else {
          Text("\(agentName) could not continue this session.", tableName: "Yuyu")
            .threadFont(14, relativeTo: .subheadline)
            .foregroundStyle(Palette.threadText)
            .padding(.top, 4)
        }
        if let detail = card.detail {
          Button {
            showDetail.toggle()
          } label: {
            HStack(spacing: 4) {
              if showDetail {
                Text("Hide details", tableName: "Yuyu")
              } else {
                Text("Details")
              }
              Image(icon: showDetail ? .chevronUp : .chevronDown).font(Typography.icon(12))
            }
            .threadFont(13, .medium, relativeTo: .footnote)
            .foregroundStyle(Palette.ink2)
          }
          .buttonStyle(.plain)
          .padding(.top, 8)
          if showDetail {
            Text(verbatim: detail)
              .font(.system(size: 12, design: .monospaced))
              .foregroundStyle(Palette.ink2)
              .textSelection(.enabled)
              .fixedSize(horizontal: false, vertical: true)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Palette.card.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .strokeBorder(Palette.line, lineWidth: 0.5)
              )
              .padding(.top, 6)
          }
        }
        if card.showRetry || card.showStartOver {
          let retryBusy = model.retrying && !model.startingOver
          let startOverBusy = model.retrying && model.startingOver
          WrapLayout(spacing: 8, lineSpacing: 8) {
            if card.showRetry {
              Button {
                let target = model.retryTarget
                model.retry(target)
              } label: {
                HStack(spacing: 5) {
                  if retryBusy {
                    ProgressView().controlSize(.mini)
                    Text("Retrying…", tableName: "Yuyu")
                  } else {
                    Image(icon: .refresh).font(Typography.icon(13))
                    Text("Retry")
                  }
                }
              }
              .buttonStyle(.asking(.secondary(.small)))
              .disabled(model.retrying)
            }
            if card.showStartOver {
              Button {
                model.startOver()
              } label: {
                HStack(spacing: 5) {
                  if startOverBusy {
                    ProgressView().controlSize(.mini)
                  }
                  Text("Continue in a new conversation", tableName: "Yuyu")
                }
              }
              .buttonStyle(.asking(.secondary(.small)))
              .disabled(model.retrying)
            }
          }
          .padding(.top, 11)
        }
      }
    }
  }
}
