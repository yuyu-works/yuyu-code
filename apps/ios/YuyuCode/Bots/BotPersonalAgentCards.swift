import SwiftUI
import UIKit
import UniformTypeIdentifiers
import YuyuKit

// Personal Agent Phase 1 (#408) views:
// - PersonalAgentBadgePill: subtle "Assistant" tag for Bot lists, profile headers, and empty states.
// - BotRoutingReceiptCard: calm 2-line routing receipt with Reassign sheet, Details disclosure,
//   offline waiting actions, error recovery, and jump-to-deliverable action.
// - BotReassignSheet: bottom sheet to reassign a job to another Bot or handle directly, with
//   "Remember for similar tasks" preference toggle.
// - BotDeliverableCard: returned result card with deliverables list, suggested reply copy,
//   "Ask to revise", and "Send back" sheet.
// - BotSendBackSheet: forward deliverables back to other apps (Share files, Copy reply, Send PDF).
// - OfflineBotSharesBanner: non-intrusive banner for shares queued locally while a computer is offline.

// MARK: - Assistant Badge Pill

struct PersonalAgentBadgePill: View {
  var compact: Bool = false

  var body: some View {
    Text("Assistant", tableName: "Yuyu")
      .font(
        Typography.scaled(
          compact ? 10.5 : 11.5,
          .semibold,
          relativeTo: compact ? .caption2 : .caption
        )
      )
      .foregroundStyle(Palette.primaryInk)
      .padding(.horizontal, compact ? 6 : 7.5)
      .padding(.vertical, compact ? 1.5 : 2.5)
      .background(Palette.primaryBg, in: Capsule())
      .fixedSize()
      .accessibilityLabel(Text("Assistant", tableName: "Yuyu"))
  }
}

// MARK: - Offline Queued Shares Banner

struct OfflineBotSharesBanner: View {
  let shares: [PendingShare]
  let host: HostModel?
  var canSendNow: Bool? = nil
  let onRetry: () -> Void
  let onCancel: (UUID) -> Void

  var body: some View {
    if !shares.isEmpty {
      let hostIds = Set(shares.map(\.destination.hostId))
      let hostName = host?.displayName ?? YuyuBrand.shownName
      let count = shares.count
      let failedShares = shares.filter(\.isFailed)
      let anyFailed = !failedShares.isEmpty
      let allSending = shares.allSatisfy(\.isSending)
      let retryEnabled = (canSendNow ?? (host?.state.isConnected == true)) && !allSending
      let headline: String =
        if anyFailed {
          String(localized: "Couldn’t hand off queued item", table: "Yuyu")
        } else if allSending {
          String(localized: "Sending queued item…", table: "Yuyu")
        } else if hostIds.count > 1 {
          String(localized: "\(count) items waiting for computers", table: "Yuyu")
        } else if count == 1 {
          String(localized: "1 item waiting for \(hostName)", table: "Yuyu")
        } else {
          String(localized: "\(count) items waiting for \(hostName)", table: "Yuyu")
        }
      let primaryDetail: String? =
        failedShares.first?.lastError?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        ?? shares.first?.text.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty

      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .top, spacing: 9) {
          if allSending {
            ProgressView()
              .controlSize(.small)
              .padding(.top, 1)
          } else {
            Image(icon: anyFailed ? .alertCircle : .clock)
              .font(Typography.icon(15, .medium))
              .foregroundStyle(anyFailed ? Palette.danger : Palette.warning)
              .padding(.top, 1)
              .accessibilityHidden(true)
          }

          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: headline)
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
            if let primaryDetail {
              Text(verbatim: primaryDetail)
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(anyFailed ? Palette.danger : Palette.ink2)
                .lineLimit(2)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }

        if shares.count > 1 {
          VStack(spacing: 6) {
            ForEach(shares) { share in
              HStack(spacing: 8) {
                if share.isSending {
                  ProgressView().controlSize(.mini)
                } else if share.isFailed {
                  Image(icon: .alertCircle)
                    .font(Typography.icon(12, .medium))
                    .foregroundStyle(Palette.danger)
                }
                VStack(alignment: .leading, spacing: 1) {
                  Text(verbatim: previewLabel(for: share))
                    .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
                    .foregroundStyle(Palette.ink)
                    .lineLimit(1)
                  if let err = share.lastError?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
                    share.isFailed
                  {
                    Text(verbatim: err)
                      .font(Typography.scaled(11.5, relativeTo: .caption2))
                      .foregroundStyle(Palette.danger)
                      .lineLimit(1)
                  }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !share.isSending {
                  Button(role: .destructive) {
                    onCancel(share.id)
                  } label: {
                    Text("Cancel")
                  }
                  .buttonStyle(.quiet(.small))
                }
              }
            }
          }
        }

        HStack(spacing: 8) {
          if retryEnabled {
            Button {
              onRetry()
            } label: {
              if anyFailed {
                Text("Try again", tableName: "Yuyu")
              } else {
                Text("Send now", tableName: "Yuyu")
              }
            }
            .buttonStyle(.primary(.small))
          }
          if shares.count == 1, let only = shares.first, !only.isSending {
            Button(role: .destructive) {
              onCancel(only.id)
            } label: {
              Text("Cancel")
            }
            .buttonStyle(.quiet(.small))
          }
          Spacer(minLength: 0)
        }
      }
      .padding(.horizontal, 13)
      .padding(.vertical, 10)
      .background(
        anyFailed ? Palette.dangerTint : Palette.warningTint,
        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
      )
      .overlay {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder((anyFailed ? Palette.danger : Palette.warning).opacity(0.35), lineWidth: 0.7)
      }
    }
  }

  private func previewLabel(for share: PendingShare) -> String {
    if let text = share.text.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
      return text
    }
    if let firstFile = share.files.first?.name.nilIfEmpty {
      return firstFile
    }
    if case .bot(_, _, let botName) = share.destination, let botName = botName?.nilIfEmpty {
      return botName
    }
    return String(localized: "Assistant", table: "Yuyu")
  }
}

// MARK: - Routing Receipt Card

struct BotRoutingReceiptCard: View {
  struct JobPresentation: Identifiable {
    let id: String
    let requestId: String?
    let handoffId: String?
    let originatingBotId: String
    let toBotId: String?
    let toBotName: String?
    let title: String
    let hostName: String
    let targetHostId: String?
    let place: String
    let workspace: Bool
    let status: BotRequestStatus
    let routingReason: String?
    let sessionId: String?
    let error: String?
    let reassignedTo: BotReassignRef?
    let grantLevel: BotGrantLevel?
    let scope: PermissionScope?
    let summary: String?
    let deliverables: [BotDeliverable]
  }

  let entryId: String
  let jobs: [JobPresentation]
  let model: SessionModel

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var expandedJobIds: Set<String> = []
  @State private var reassignJob: JobPresentation?
  @State private var switchComputerJob: JobPresentation?
  @State private var sendBackJob: JobPresentation?
  @State private var inlineFilePreview: (bot: BotView, entry: BotWorkspaceEntry)?
  @State private var busyJobIds: Set<String> = []
  @State private var actionError: String?

  init(entry: BotReceiptEntry, model: SessionModel) {
    self.entryId = entry.id
    self.model = model
    self.jobs = entry.jobs.map { job in
      let jobRequestId = job.requestId.nilIfEmpty
      let live = jobRequestId.flatMap { reqId in model.host.botRequests.first { $0.id == reqId } }
      let effectiveStatus = live?.status ?? job.status
      let effectiveToBotId = job.toBotId ?? (job.handoffId != nil ? live?.botId : nil)
      let effectiveToBotName =
        job.toBotName
        ?? effectiveToBotId.flatMap { model.host.bot($0)?.name }
      let mergedDeliverables = PersonalAgentHelpers.resolveDeliverables(
        authoritative: live?.deliverables,
        fallback: job.deliverables
      )
      return JobPresentation(
        id: job.id,
        requestId: jobRequestId ?? live?.id,
        handoffId: job.handoffId ?? live?.source.handoffId,
        originatingBotId: entry.botId.isEmpty ? (model.session?.bot?.botId ?? "") : entry.botId,
        toBotId: effectiveToBotId,
        toBotName: effectiveToBotName,
        title: job.title.isEmpty ? (live?.title ?? job.projectName) : job.title,
        hostName: live?.targetHostName.nilIfEmpty ?? job.targetHostName.nilIfEmpty ?? model.host.displayName,
        targetHostId: live?.targetHostId ?? job.targetHostId,
        place: live?.projectName.nilIfEmpty ?? job.projectName,
        workspace: live?.workspace ?? (job.workspace == true),
        status: effectiveStatus,
        routingReason: live?.routingReason ?? job.routingReason,
        sessionId: live?.sessionId ?? job.sessionId,
        error: live?.error?.nilIfEmpty ?? job.error?.nilIfEmpty,
        reassignedTo: live?.reassignedTo ?? job.reassignedTo,
        grantLevel: live?.level,
        scope: live?.scope,
        summary: nil,
        deliverables: mergedDeliverables
      )
    }
  }

  init(handoff entry: BotHandoffEntry, model: SessionModel) {
    self.entryId = entry.id
    self.model = model
    let originating = model.session?.bot?.botId ?? model.host.personalBotId ?? ""
    // Match live handoff strictly by `handoffId`, never by (botId, title), so Reassign + Undo
    // or recurring same-title handoffs never cross-contaminate status or deliverables.
    let liveHandoff = entry.handoffId.flatMap { hid in
      model.host.bot(originating)?.handoffs?.first { $0.id == hid }
    }
    let effectiveStatus: BotRequestStatus =
      if let liveStatus = liveHandoff?.status {
        switch liveStatus {
        case .running: .running
        case .completed: .delivered
        case .failed: .failed
        }
      } else {
        switch entry.status {
        case .sent: .running
        case .completed: .delivered
        case .failed: .failed
        }
      }
    let firstDispatch = entry.dispatches?.first
    let resolvedTargetHostId = liveHandoff?.targetHostId ?? entry.targetHostId ?? firstDispatch?.targetHostId
    let resolvedHostName =
      liveHandoff?.targetHostName?.nilIfEmpty
      ?? entry.targetHostName?.nilIfEmpty
      ?? firstDispatch?.targetHostName?.nilIfEmpty
      ?? model.host.displayName
    let resolvedPlace =
      liveHandoff?.projectName?.nilIfEmpty
      ?? entry.projectName?.nilIfEmpty
      ?? firstDispatch?.projectName.nilIfEmpty
      ?? ""
    let resolvedWorkspace = (liveHandoff?.workspace ?? entry.workspace) == true
    let resolvedDeliverables = PersonalAgentHelpers.resolveDeliverables(
      authoritative: liveHandoff?.deliverables,
      fallback: entry.deliverables
    )
    self.jobs = [
      JobPresentation(
        id: entry.id,
        requestId: firstDispatch?.requestId,
        handoffId: entry.handoffId,
        originatingBotId: originating,
        toBotId: entry.botId,
        toBotName: entry.botName.nilIfEmpty ?? model.host.bot(entry.botId)?.name,
        title: entry.title?.nilIfEmpty ?? entry.prompt,
        hostName: resolvedHostName,
        targetHostId: resolvedTargetHostId,
        place: resolvedPlace,
        workspace: resolvedWorkspace,
        status: effectiveStatus,
        routingReason: liveHandoff?.routingReason ?? entry.routingReason,
        sessionId: entry.botSessionId,
        error: liveHandoff?.error?.nilIfEmpty ?? entry.error?.nilIfEmpty,
        reassignedTo: liveHandoff?.reassignedTo ?? entry.reassignedTo,
        grantLevel: nil,
        scope: nil,
        summary: liveHandoff?.summary?.nilIfEmpty ?? entry.summary?.nilIfEmpty,
        deliverables: resolvedDeliverables
      )
    ]
  }

  private var isHighlighted: Bool {
    model.highlightedEntryId == entryId
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    VStack(alignment: .leading, spacing: 10) {
      ForEach(Array(jobs.enumerated()), id: \.element.id) { index, job in
        if index > 0 {
          Rectangle().fill(Palette.lineSubtle).frame(height: 0.5)
        }
        jobRow(job)
      }
    }
    .padding(13)
    .background(Palette.card, in: shape)
    .overlay {
      shape.strokeBorder(
        isHighlighted ? Palette.control : Palette.line,
        lineWidth: isHighlighted ? 1.8 : 0.6
      )
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: isHighlighted)
    .sheet(item: $reassignJob) { job in
      BotReassignSheet(host: model.host, job: job) { pickedName in
        app.toast = Toast(
          message: String(localized: "Handed to \(pickedName)", table: "Yuyu"),
          action: String(localized: "OK")
        ) {}
      }
    }
    .sheet(item: $switchComputerJob) { job in
      BotSwitchComputerSheet(host: model.host, job: job)
    }
    .sheet(item: $sendBackJob) { job in
      BotSendBackSheet(
        host: model.host,
        sessionId: model.id,
        botId: job.toBotId ?? job.originatingBotId,
        title: job.title,
        deliverables: job.deliverables,
        summary: job.summary
      )
    }
    .sheet(
      isPresented: Binding(
        get: { inlineFilePreview != nil },
        set: { if !$0 { inlineFilePreview = nil } }
      )
    ) {
      if let preview = inlineFilePreview {
        NavigationStack {
          BotSpaceFilePreview(host: model.host, bot: preview.bot, entry: preview.entry)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button("Close") { inlineFilePreview = nil }
              }
            }
        }
      }
    }
    .failureAlert($actionError)
  }

  @ViewBuilder
  private func jobRow(_ job: JobPresentation) -> some View {
    let isReassigned = job.reassignedTo != nil
    let assigneeBot = job.toBotId.flatMap { model.host.bot($0) }
    let selfBot = model.host.bot(job.originatingBotId)
    let avatarBot = assigneeBot ?? selfBot
    let expanded = expandedJobIds.contains(job.id)
    let isBusy = busyJobIds.contains(job.id)
    let canReassign = !isReassigned && (job.requestId != nil || job.handoffId != nil)

    VStack(alignment: .leading, spacing: 9) {
      // Compact 2-line primary row
      HStack(alignment: .top, spacing: 10) {
        if let avatarBot {
          BotAvatarView(
            avatar: avatarBot.avatar,
            size: 32,
            status: isReassigned ? .idle : nil,
            offline: job.status == .waitingHost,
            host: model.host,
            botId: avatarBot.id,
            fallbackName: avatarBot.name,
            ground: Palette.card,
            showStatusDot: false
          )
          .opacity(isReassigned ? 0.5 : 1)
        } else {
          Image(icon: .bot)
            .font(Typography.icon(15))
            .foregroundStyle(Palette.ink2)
            .frame(width: 32, height: 32)
            .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        }

        VStack(alignment: .leading, spacing: 2.5) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: headlineText(for: job))
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(isReassigned ? Palette.ink3 : Palette.ink)
              .lineLimit(1)
            Spacer(minLength: 4)
            statusBadge(for: job, isReassigned: isReassigned)
          }

          if !job.title.isEmpty {
            Text(verbatim: job.title)
              .font(Typography.scaled(14, relativeTo: .callout))
              .foregroundStyle(isReassigned ? Palette.ink3 : Palette.ink2)
              .strikethrough(isReassigned, color: Palette.ink3)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }

      // Offline waiting banner + actions
      if !isReassigned, job.status == .waitingHost {
        VStack(alignment: .leading, spacing: 8) {
          HStack(alignment: .top, spacing: 7) {
            Image(icon: .wifiOff)
              .font(Typography.icon(13))
              .foregroundStyle(Palette.warning)
              .padding(.top, 1)
            Text("Waiting for \(job.hostName) to come online", tableName: "Yuyu")
              .font(Typography.scaled(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.warning)
              .fixedSize(horizontal: false, vertical: true)
          }
          HStack(spacing: 8) {
            if job.requestId != nil {
              Button {
                switchComputerJob = job
              } label: {
                Text("Switch computer", tableName: "Yuyu")
              }
              .buttonStyle(.secondary(.small))
              .disabled(!model.host.state.isConnected || isBusy)

              Button(role: .destructive) {
                cancelJob(job)
              } label: {
                Text("Cancel")
              }
              .buttonStyle(.quiet(.small))
              .disabled(!model.host.state.isConnected || isBusy)
            }
          }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.warningTint, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
      }

      // Failed banner + actions
      if !isReassigned, job.status == .failed {
        VStack(alignment: .leading, spacing: 8) {
          if let err = job.error, !err.isEmpty {
            HStack(alignment: .top, spacing: 7) {
              Image(icon: .alertCircle)
                .font(Typography.icon(13))
                .foregroundStyle(Palette.dangerStrong)
                .padding(.top, 1)
              Text(verbatim: err)
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.danger)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          HStack(spacing: 8) {
            if job.requestId != nil && job.handoffId == nil {
              Button {
                retryJob(job)
              } label: {
                if isBusy {
                  ProgressView().controlSize(.mini)
                } else {
                  Text("Try again", tableName: "Yuyu")
                }
              }
              .buttonStyle(.secondary(.small))
              .disabled(!model.host.state.isConnected || isBusy)
            }
            if canReassign {
              Button {
                reassignJob = job
              } label: {
                Text("Hand to another", tableName: "Yuyu")
              }
              .buttonStyle(.quiet(.small))
              .disabled(!model.host.state.isConnected || isBusy)
            }
          }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.dangerTint, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
      }

      // Summary & inline deliverables (when host attaches deliverables directly on receipt/handoff)
      if !isReassigned, let summary = job.summary, !summary.isEmpty {
        Text(verbatim: summary)
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink2)
          .lineLimit(3)
          .fixedSize(horizontal: false, vertical: true)
      }

      if !isReassigned, !job.deliverables.isEmpty {
        inlineDeliverablesView(for: job)
      }

      // Collapsible plain-language Details disclosure
      if expanded {
        VStack(alignment: .leading, spacing: 6) {
          detailRow(
            label: String(localized: "Where", table: "Yuyu"),
            value: whereText(for: job)
          )
          if let reason = job.routingReason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
            detailRow(
              label: String(localized: "Why", table: "Yuyu"),
              value: reason
            )
          }
          if let access = accessText(for: job) {
            detailRow(
              label: String(localized: "Access", table: "Yuyu"),
              value: access
            )
          }
          if let sid = job.sessionId {
            Button {
              openWorkSession(job, sessionId: sid)
            } label: {
              HStack(spacing: 4) {
                Text("Open work chat", tableName: "Yuyu")
                Image(icon: .external).font(Typography.icon(11))
              }
              .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.primaryInk)
              .padding(.top, 2)
            }
            .buttonStyle(.plain)
          }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .transition(.opacity)
      }

      // Footer action bar (Reassign / Jump to result / Send back / Details)
      if !isReassigned {
        let hasSeparateDeliverable =
          PersonalAgentHelpers.deliverableEntryId(
            forRequestId: job.requestId, handoffId: job.handoffId, in: model.entries
          ).map { $0 != entryId } ?? false
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 12) {
            receiptPrimaryFooterActions(
              job: job,
              canReassign: canReassign,
              hasSeparateDeliverable: hasSeparateDeliverable
            )
            Spacer(minLength: 4)
            detailsToggleButton(jobId: job.id, expanded: expanded)
          }
          VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 12) {
              receiptPrimaryFooterActions(
                job: job,
                canReassign: canReassign,
                hasSeparateDeliverable: hasSeparateDeliverable
              )
              Spacer(minLength: 0)
            }
            detailsToggleButton(jobId: job.id, expanded: expanded)
          }
        }
        .padding(.top, 1)
      }
    }
  }

  @ViewBuilder
  private func receiptPrimaryFooterActions(
    job: JobPresentation,
    canReassign: Bool,
    hasSeparateDeliverable: Bool
  ) -> some View {
    if job.status == .delivered && hasSeparateDeliverable {
      Button {
        model.revealDeliverable(requestId: job.requestId, handoffId: job.handoffId)
      } label: {
        HStack(spacing: 4) {
          Text("Jump to result", tableName: "Yuyu")
          Image(icon: .arrowDown).font(Typography.icon(11, .semibold))
        }
        .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
        .foregroundStyle(Palette.primaryInk)
        .frame(minHeight: 28)
      }
      .buttonStyle(.plain)
    } else if !job.deliverables.isEmpty {
      Button {
        sendBackJob = job
      } label: {
        HStack(spacing: 4) {
          Image(icon: .share).font(Typography.icon(11.5, .semibold))
          Text("Send back", tableName: "Yuyu")
        }
        .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
        .foregroundStyle(Palette.primaryInk)
        .frame(minHeight: 28)
      }
      .buttonStyle(.plain)
    }

    if canReassign && job.status != .failed {
      Button {
        reassignJob = job
      } label: {
        HStack(spacing: 4) {
          Image(icon: .swap).font(Typography.icon(11.5))
          Text("Hand to another", tableName: "Yuyu")
        }
        .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
        .foregroundStyle(model.host.state.isConnected ? Palette.primaryInk : Palette.faint)
        .frame(minHeight: 28)
      }
      .buttonStyle(.plain)
      .disabled(!model.host.state.isConnected)
    }
  }

  private func detailsToggleButton(jobId: String, expanded: Bool) -> some View {
    Button {
      withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
        if expanded {
          expandedJobIds.remove(jobId)
        } else {
          expandedJobIds.insert(jobId)
        }
      }
    } label: {
      HStack(spacing: 3) {
        if expanded {
          Text("Hide details", tableName: "Yuyu")
        } else {
          Text("Details", tableName: "Yuyu")
        }
        Image(icon: expanded ? .chevronUp : .chevronDown)
          .font(Typography.icon(10.5, .semibold))
      }
      .font(Typography.scaled(12.5, relativeTo: .caption))
      .foregroundStyle(Palette.ink3)
      .frame(minHeight: 28)
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder
  private func inlineDeliverablesView(for job: JobPresentation) -> some View {
    let previewBot = job.toBotId.flatMap { model.host.bot($0) } ?? model.host.bot(job.originatingBotId)
    VStack(spacing: 0) {
      ForEach(Array(job.deliverables.enumerated()), id: \.element.id) { index, item in
        if index > 0 {
          Rectangle().fill(Palette.lineSubtle).frame(height: 0.5).padding(.leading, 38)
        }
        switch item {
        case .artifact(let artifactId, let version, let title, let type, let hostId, _):
          Button {
            let normalizedSourceHostId = PersonalAgentHelpers.normalizedDeliverableSourceHostId(
              hostId, localHostId: model.host.id
            )
            let context = DeliverableArtifactContext(
              sourceHostId: normalizedSourceHostId,
              sessionId: model.id,
              assistantBotId: model.session?.bot?.botId ?? model.host.personalBotId ?? job.originatingBotId,
              title: title,
              version: version,
              kind: type.artifactKind
            )
            app.open(.artifact(hostId: model.host.id, id: artifactId, sheet: nil, place: nil, deliverable: context))
          } label: {
            HStack(spacing: 8) {
              Image(icon: .doc).font(Typography.icon(14)).foregroundStyle(Palette.primaryInk)
              Text(verbatim: title.isEmpty ? artifactId : title)
                .font(Typography.scaled(13, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
              Spacer(minLength: 4)
              Text(verbatim: "v\(version)")
                .font(Typography.scaled(11.5, relativeTo: .caption2))
                .foregroundStyle(Palette.ink3)
              Image(icon: .chevronRight).font(Typography.icon(11)).foregroundStyle(Palette.faint)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityElement(children: .combine)
        case .file(let name, let relativePath, let bytes, _, _):
          Button {
            if let previewBot {
              inlineFilePreview = (
                previewBot, BotWorkspaceEntry(name: name, path: relativePath, kind: .file, size: bytes)
              )
            } else {
              sendBackJob = job
            }
          } label: {
            HStack(spacing: 8) {
              Image(icon: .file).font(Typography.icon(14)).foregroundStyle(Palette.ink2)
              Text(verbatim: name)
                .font(Typography.scaled(13, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
              Spacer(minLength: 4)
              if bytes > 0 {
                Text(verbatim: bytes.formatted(.byteCount(style: .file)))
                  .font(Typography.scaled(11.5, relativeTo: .caption2))
                  .foregroundStyle(Palette.ink3)
              }
              Image(icon: .chevronRight).font(Typography.icon(11)).foregroundStyle(Palette.faint)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityElement(children: .combine)
        case .codeChange, .other:
          EmptyView()
        }
      }
    }
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
    }
  }

  private func headlineText(for job: JobPresentation) -> String {
    if let reassigned = job.reassignedTo {
      let targetName =
        reassigned.botName?.nilIfEmpty
        ?? model.host.bot(reassigned.botId)?.name
        ?? String(localized: "Assistant", table: "Yuyu")
      return String(localized: "Reassigned to \(targetName)", table: "Yuyu")
    }
    if let toName = job.toBotName, !toName.isEmpty, job.toBotId != job.originatingBotId {
      return String(localized: "Handed to \(toName)", table: "Yuyu")
    }
    return String(localized: "Handling directly", table: "Yuyu")
  }

  @ViewBuilder
  private func statusBadge(for job: JobPresentation, isReassigned: Bool) -> some View {
    if isReassigned {
      pill(text: String(localized: "Reassigned", table: "Yuyu"), ink: Palette.ink3, bg: Palette.subtle, dot: nil)
    } else {
      switch job.status {
      case .running, .queued, .received:
        HStack(spacing: 5) {
          DotMatrix(phase: .chase, size: 10, tint: Palette.online)
          Text("Working", tableName: "Yuyu")
            .font(Typography.scaled(11, .semibold, relativeTo: .caption2))
            .foregroundStyle(Palette.success)
        }
        .padding(.horizontal, 7.5)
        .padding(.vertical, 3)
        .background(Palette.online.opacity(0.12), in: Capsule())
      case .waitingUser, .approvalTimeout:
        pill(
          text: String(localized: "Waiting for you", table: "Yuyu"),
          ink: Palette.att,
          bg: Palette.att.opacity(0.12),
          dot: Palette.attDot
        )
      case .waitingHost:
        pill(
          text: String(localized: "Computer offline", table: "Yuyu"),
          ink: Palette.warning,
          bg: Palette.warningTint,
          dot: Palette.warning
        )
      case .delivered:
        Button {
          model.revealDeliverable(requestId: job.requestId, handoffId: job.handoffId)
        } label: {
          pill(
            text: String(localized: "Returned", table: "Yuyu"),
            ink: Palette.primaryInk,
            bg: Palette.primaryBg,
            dot: nil
          )
        }
        .buttonStyle(.plain)
      case .failed:
        pill(
          text: String(localized: "Didn’t finish", table: "Yuyu"),
          ink: Palette.danger,
          bg: Palette.dangerTint,
          dot: Palette.dangerStrong
        )
      case .expired:
        pill(
          text: String(localized: "Expired", table: "Yuyu"),
          ink: Palette.ink3,
          bg: Palette.subtle,
          dot: nil
        )
      case .cancelled, .other:
        pill(
          text: String(localized: "Cancelled", table: "Yuyu"),
          ink: Palette.ink3,
          bg: Palette.subtle,
          dot: nil
        )
      }
    }
  }

  private func pill(text: String, ink: Color, bg: Color, dot: Color?) -> some View {
    HStack(spacing: 4) {
      if let dot {
        Circle().fill(dot).frame(width: 6, height: 6)
      }
      Text(verbatim: text)
        .font(Typography.scaled(11, .semibold, relativeTo: .caption2))
        .foregroundStyle(ink)
        .lineLimit(1)
    }
    .padding(.horizontal, 7.5)
    .padding(.vertical, 3)
    .background(bg, in: Capsule())
    .fixedSize()
  }

  private func detailRow(label: String, value: String) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Text(verbatim: label)
        .font(Typography.scaled(12, .medium, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
        .frame(minWidth: 52, alignment: .leading)
      Text(verbatim: value)
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func whereText(for job: JobPresentation) -> String {
    let place = job.workspace ? String(localized: "Its own workspace", table: "Yuyu") : job.place
    if place.isEmpty { return job.hostName }
    return "\(job.hostName) · \(place)"
  }

  private func accessText(for job: JobPresentation) -> String? {
    if let level = job.grantLevel {
      switch level {
      case .read: return String(localized: "Read-only", table: "Yuyu")
      case .write: return String(localized: "Can edit files", table: "Yuyu")
      case .commands: return String(localized: "Can edit files & run commands", table: "Yuyu")
      case .full: return String(localized: "Full access", table: "Yuyu")
      }
    }
    if let scope = job.scope {
      switch scope.level {
      case .read: return String(localized: "Read-only", table: "Yuyu")
      case .edit: return String(localized: "Can edit files", table: "Yuyu")
      case .commands: return String(localized: "Can edit files & run commands", table: "Yuyu")
      }
    }
    return nil
  }

  private func openWorkSession(_ job: JobPresentation, sessionId: String) {
    let targetHost =
      job.targetHostId.flatMap { app.host($0) }
      ?? (job.targetHostId == nil ? model.host : nil)
    guard let targetHost else { return }
    app.open(SessionRef(hostId: targetHost.id, sessionId: sessionId), regular: splitCanDockColumns)
  }

  private func retryJob(_ job: JobPresentation) {
    guard let reqId = job.requestId else { return }
    busyJobIds.insert(job.id)
    Task {
      defer { busyJobIds.remove(job.id) }
      do {
        _ = try await model.host.retryBotRequest(reqId)
      } catch {
        actionError = model.host.words(for: error)
      }
    }
  }

  private func cancelJob(_ job: JobPresentation) {
    guard let reqId = job.requestId else { return }
    busyJobIds.insert(job.id)
    Task {
      defer { busyJobIds.remove(job.id) }
      await model.host.cancelBotRequest(reqId)
    }
  }
}

// MARK: - Reassign Bottom Sheet

struct BotReassignSheet: View {
  enum Selection: Hashable {
    case bot(String)
    case selfWork
  }

  let host: HostModel
  let job: BotRoutingReceiptCard.JobPresentation
  let onReassigned: (String) -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var selection: Selection
  @State private var rememberRule = false
  @State private var needsPrompt = false
  @State private var recoveryPrompt = ""
  @State private var submitting = false
  @State private var failure: String?

  init(
    host: HostModel,
    job: BotRoutingReceiptCard.JobPresentation,
    onReassigned: @escaping (String) -> Void
  ) {
    self.host = host
    self.job = job
    self.onReassigned = onReassigned
    if let toId = job.toBotId, toId != job.originatingBotId {
      _selection = State(initialValue: .bot(toId))
    } else {
      _selection = State(initialValue: .selfWork)
    }
  }

  private var originatingBot: BotView? {
    host.bot(job.originatingBotId) ?? host.personalBot
  }

  private var assistantName: String {
    originatingBot?.name ?? String(localized: "Assistant", table: "Yuyu")
  }

  private var candidates: [BotView] {
    PersonalAgentHelpers.reassignCandidates(
      from: host.bots,
      originatingBotId: job.originatingBotId,
      currentTargetBotId: job.toBotId
    )
  }

  private var initialSelection: Selection {
    if let toId = job.toBotId, toId != job.originatingBotId {
      return .bot(toId)
    }
    return .selfWork
  }

  private var selectedTargetIsPaused: Bool {
    switch selection {
    case .bot(let botId):
      host.bot(botId)?.paused == true
    case .selfWork:
      originatingBot?.paused == true
    }
  }

  private var canSubmit: Bool {
    guard host.state.isConnected, !submitting, selection != initialSelection, !selectedTargetIsPaused else {
      return false
    }
    if needsPrompt {
      return !recoveryPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    return true
  }

  var body: some View {
    NavigationStack {
      Form {
        if !host.state.isConnected {
          Section {
            Banner(tone: .warn, icon: .wifiOff) {
              Text("\(host.displayName) is offline. Reassign once it reconnects.", tableName: "Yuyu")
                .fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)
          }
        }

        if let failure {
          Section {
            Banner(tone: .bad, icon: .alertCircle) {
              Text(verbatim: failure).fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)
          }
        }

        if needsPrompt {
          Section {
            Banner(tone: .warn, icon: .alertCircle) {
              Text(
                "The original task instructions are no longer available. Describe what to do to reassign.",
                tableName: "Yuyu"
              )
              .fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)

            TextField(
              String(localized: "Describe the task to hand off", table: "Yuyu"),
              text: $recoveryPrompt,
              axis: .vertical
            )
            .lineLimit(3...6)
          } header: {
            Text("Task instructions", tableName: "Yuyu")
          }
        }

        Section {
          if candidates.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
              Text("No other helpers yet", tableName: "Yuyu")
                .font(Typography.scaled(14.5, .medium, relativeTo: .callout))
                .foregroundStyle(Palette.ink)
              Text(
                "Create another Bot when you want your Assistant to hand off specialized tasks.",
                tableName: "Yuyu"
              )
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 4)
          } else {
            ForEach(candidates) { bot in
              let isPicked = selection == .bot(bot.id)
              let isCurrent = initialSelection == .bot(bot.id)
              let canPick = PersonalAgentHelpers.canSelectReassignCandidate(
                bot,
                currentTargetBotId: job.toBotId,
                hostOnline: host.state.isConnected,
                busy: submitting
              )
              Button {
                guard canPick else { return }
                selection = .bot(bot.id)
              } label: {
                HStack(spacing: 11) {
                  BotAvatarView(
                    avatar: bot.avatar,
                    size: 36,
                    host: host,
                    botId: bot.id,
                    fallbackName: bot.name,
                    ground: Palette.card,
                    showStatusDot: false
                  )
                  VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                      Text(verbatim: bot.name)
                        .font(Typography.scaled(15, .semibold, relativeTo: .callout))
                        .foregroundStyle(Palette.ink)
                        .lineLimit(1)
                      if bot.paused {
                        Text("Paused", tableName: "Yuyu")
                          .font(Typography.scaled(10.5, .medium, relativeTo: .caption2))
                          .foregroundStyle(Palette.warning)
                          .padding(.horizontal, 6)
                          .padding(.vertical, 1.5)
                          .background(Palette.warningTint, in: Capsule())
                      }
                      if isCurrent {
                        Text("Currently handling", tableName: "Yuyu")
                          .font(Typography.scaled(10.5, .medium, relativeTo: .caption2))
                          .foregroundStyle(Palette.ink3)
                          .padding(.horizontal, 6)
                          .padding(.vertical, 1.5)
                          .background(Palette.subtle, in: Capsule())
                      }
                    }
                    if let sub = candidateSubtitle(bot), !sub.isEmpty {
                      Text(verbatim: sub)
                        .font(Typography.scaled(12.5, relativeTo: .caption))
                        .foregroundStyle(Palette.ink3)
                        .lineLimit(1)
                    }
                  }
                  Spacer(minLength: 6)
                  if isPicked {
                    Image(icon: .check)
                      .font(Typography.icon(15, .semibold))
                      .foregroundStyle(Palette.control)
                  }
                }
                .opacity(bot.paused ? 0.5 : 1)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .disabled(bot.paused || submitting)
              .accessibilityAddTraits(isPicked ? .isSelected : [])
            }
          }

          // Handle directly option
          let selfPicked = selection == .selfWork
          let selfCurrent = initialSelection == .selfWork
          let selfPaused = originatingBot?.paused == true
          Button {
            guard !selfPaused else { return }
            selection = .selfWork
          } label: {
            HStack(spacing: 11) {
              if let originatingBot {
                BotAvatarView(
                  avatar: originatingBot.avatar,
                  size: 36,
                  host: host,
                  botId: originatingBot.id,
                  fallbackName: originatingBot.name,
                  ground: Palette.card,
                  showStatusDot: false
                )
              } else {
                Image(icon: .sparkles)
                  .font(Typography.icon(17))
                  .foregroundStyle(Palette.primaryInk)
                  .frame(width: 36, height: 36)
                  .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
              }
              VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                  Text("Let \(assistantName) handle directly", tableName: "Yuyu")
                    .font(Typography.scaled(15, .semibold, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                    .lineLimit(1)
                  if selfPaused {
                    Text("Paused", tableName: "Yuyu")
                      .font(Typography.scaled(10.5, .medium, relativeTo: .caption2))
                      .foregroundStyle(Palette.warning)
                      .padding(.horizontal, 6)
                      .padding(.vertical, 1.5)
                      .background(Palette.warningTint, in: Capsule())
                  }
                  if selfCurrent {
                    Text("Currently handling", tableName: "Yuyu")
                      .font(Typography.scaled(10.5, .medium, relativeTo: .caption2))
                      .foregroundStyle(Palette.ink3)
                      .padding(.horizontal, 6)
                      .padding(.vertical, 1.5)
                      .background(Palette.subtle, in: Capsule())
                  }
                }
                Text("Handle in its own chat without handing off", tableName: "Yuyu")
                  .font(Typography.scaled(12.5, relativeTo: .caption))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(2)
              }
              Spacer(minLength: 6)
              if selfPicked {
                Image(icon: .check)
                  .font(Typography.icon(15, .semibold))
                  .foregroundStyle(Palette.control)
              }
            }
            .opacity(selfPaused ? 0.5 : 1)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(selfPaused || submitting)
          .accessibilityAddTraits(selfPicked ? .isSelected : [])
        } header: {
          Text("Choose who handles this", tableName: "Yuyu")
        }

        Section {
          Toggle(isOn: $rememberRule) {
            VStack(alignment: .leading, spacing: 2) {
              Text("Remember for similar tasks", tableName: "Yuyu")
                .font(Typography.scaled(15, relativeTo: .callout))
              Text("Next time something like this comes up, go straight there.", tableName: "Yuyu")
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
            }
          }
        }
      }
      .deskForm()
      .navigationTitle(Text("Hand to another", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button {
            submit()
          } label: {
            if submitting {
              ProgressView()
            } else {
              Text("Reassign", tableName: "Yuyu")
                .fontWeight(.semibold)
            }
          }
          .disabled(!canSubmit)
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private func candidateSubtitle(_ bot: BotView) -> String? {
    if let specs = bot.routing?.specialties, !specs.isEmpty {
      return specs.prefix(3).joined(separator: " · ")
    }
    return bot.description.nilIfEmpty
  }

  private func submit() {
    submitting = true
    failure = nil
    let target: BotReassignTarget
    let pickedName: String
    switch selection {
    case .bot(let botId):
      target = .bot(botId: botId)
      pickedName = host.bot(botId)?.name ?? botId
    case .selfWork:
      target = .selfWork()
      pickedName = assistantName
    }
    let trimmedPrompt = recoveryPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let params = BotReassignParams(
      requestId: job.requestId,
      handoffId: job.requestId == nil ? job.handoffId : nil,
      target: target,
      rememberRule: rememberRule,
      prompt: (needsPrompt && !trimmedPrompt.isEmpty) ? trimmedPrompt : nil
    )
    Task {
      defer { submitting = false }
      do {
        let result = try await host.reassignBotWork(params)
        switch PersonalAgentHelpers.classifyReassignResult(result) {
        case .succeeded:
          onReassigned(pickedName)
          dismiss()
        case .needsPrompt:
          needsPrompt = true
          failure = nil
        case .noOpFailed:
          failure = String(localized: "Couldn’t reassign this task. Try again.", table: "Yuyu")
        }
      } catch {
        failure = host.words(for: error)
      }
    }
  }
}

// MARK: - Switch Computer Sheet (Offline Waiting Receipt)

private struct BotSwitchComputerSheet: View {
  let host: HostModel
  let job: BotRoutingReceiptCard.JobPresentation

  @Environment(\.dismiss) private var dismiss
  @State private var moving = false
  @State private var failure: String?

  private var targets: [BotHostTarget] {
    host.botTargets.filter { $0.online && $0.hostId != job.targetHostId }
  }

  var body: some View {
    NavigationStack {
      Form {
        if let failure {
          Section {
            Banner(tone: .bad, icon: .alertCircle) {
              Text(verbatim: failure).fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)
          }
        }
        Section {
          if targets.isEmpty {
            Text("No other online computers", tableName: "Yuyu")
              .foregroundStyle(Palette.ink3)
          } else {
            ForEach(targets) { target in
              Button {
                move(to: target.hostId)
              } label: {
                HStack(spacing: 10) {
                  Image(icon: .computer).font(Typography.icon(16)).foregroundStyle(Palette.ink2)
                  Text(verbatim: target.name)
                    .font(Typography.scaled(15, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                  Spacer()
                  if moving { ProgressView().controlSize(.small) }
                }
              }
              .disabled(moving)
            }
          }
        } header: {
          Text("Pick another computer", tableName: "Yuyu")
        }
      }
      .deskForm()
      .navigationTitle(Text("Switch computer", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
      }
    }
    .presentationDetents([.medium])
    .presentationDragIndicator(.visible)
    .task {
      if host.botTargets.isEmpty { await host.refreshBotTargets() }
    }
  }

  private func move(to hostId: String?) {
    guard let reqId = job.requestId else { return }
    moving = true
    failure = nil
    Task {
      defer { moving = false }
      do {
        _ = try await host.moveBotRequest(requestId: reqId, hostId: hostId)
        dismiss()
      } catch {
        failure = host.words(for: error)
      }
    }
  }
}

// MARK: - Deliverable Result Card

struct BotDeliverableCard: View {
  struct DataModel {
    let entryId: String
    let botId: String
    let requestId: String?
    let handoffId: String?
    let fromBotId: String?
    let fromBotName: String?
    let fromBotAvatar: BotAvatar?
    let title: String
    let summary: String?
    let tookMs: Double?
    let failed: Bool
    let error: String?
    let deliverables: [BotDeliverable]
    let loading: Bool
  }

  let data: DataModel
  let model: SessionModel

  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var copiedSummary = false
  @State private var sendBackOpen = false
  @State private var filePreviewEntry: BotWorkspaceEntry?
  @State private var filePreviewBot: BotView?
  @State private var busyRetry = false
  @State private var actionError: String?

  init(entry: BotDeliverablesEntry, model: SessionModel) {
    self.model = model
    self.data = DataModel(
      entryId: entry.id,
      botId: entry.botId,
      requestId: entry.requestId,
      handoffId: entry.handoffId,
      fromBotId: entry.fromBotId,
      fromBotName: entry.fromBotName,
      fromBotAvatar: entry.fromBotAvatar,
      title: entry.title,
      summary: entry.summary,
      tookMs: entry.tookMs,
      failed: entry.failed,
      error: entry.error,
      deliverables: entry.deliverables,
      loading: entry.loading
    )
  }

  init(delivery entry: BotDeliveryEntry, model: SessionModel) {
    self.model = model
    self.data = DataModel(
      entryId: entry.id,
      botId: entry.botId,
      requestId: entry.requestId,
      handoffId: nil,
      fromBotId: entry.fromBotId,
      fromBotName: entry.fromBotName,
      fromBotAvatar: nil,
      title: entry.title.isEmpty ? entry.projectName : entry.title,
      summary: entry.delivery.summary.nilIfEmpty,
      tookMs: entry.tookMs,
      failed: entry.error?.nilIfEmpty != nil,
      error: entry.error,
      deliverables: entry.deliverables ?? [],
      loading: false
    )
  }

  init(handoff: FromHandoff, entryId: String, model: SessionModel) {
    self.model = model
    let fallbackFiles = handoff.files?.map {
      BotDeliverable.file(name: $0.name, relativePath: $0.path, bytes: Int64($0.bytes), mimeType: nil, hostId: nil)
    }
    let items = PersonalAgentHelpers.resolveDeliverables(
      authoritative: handoff.deliverables,
      fallback: fallbackFiles
    )
    self.data = DataModel(
      entryId: entryId,
      botId: model.session?.bot?.botId ?? handoff.botId,
      requestId: handoff.requestId,
      handoffId: handoff.id,
      fromBotId: handoff.botId,
      fromBotName: handoff.name,
      fromBotAvatar: handoff.avatar,
      title: handoff.title,
      summary: handoff.result,
      tookMs: handoff.tookMs > 0 ? handoff.tookMs : nil,
      failed: handoff.status == .failed,
      error: handoff.status == .failed ? handoff.result : nil,
      deliverables: items,
      loading: false
    )
  }

  private var isHighlighted: Bool {
    model.highlightedEntryId == data.entryId
  }

  private var senderBot: BotView? {
    if let fromId = data.fromBotId, let found = model.host.bot(fromId) { return found }
    return model.host.bot(data.botId)
  }

  private var senderName: String {
    data.fromBotName?.nilIfEmpty ?? senderBot?.name ?? String(localized: "Assistant", table: "Yuyu")
  }

  private var senderAvatar: BotAvatar {
    data.fromBotAvatar ?? senderBot?.avatar ?? .preset(preset: .fox, palette: .fox)
  }

  private var tookLabel: String? {
    guard let ms = data.tookMs, ms >= 1000 else { return nil }
    return String(localized: "took \(Elapsed.text(ms / 1000))", table: "Yuyu")
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    let borderColor: Color =
      if isHighlighted {
        Palette.control
      } else if data.failed {
        Palette.dangerBorder
      } else {
        Palette.line
      }

    VStack(alignment: .leading, spacing: 11) {
      if data.loading {
        loadingSkeleton
      } else {
        headerRow

        if !data.title.isEmpty {
          Text(verbatim: data.title)
            .font(Typography.scaled(15, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
        }

        if data.failed {
          if let err = data.error?.trimmingCharacters(in: .whitespacesAndNewlines), !err.isEmpty {
            Text(verbatim: err)
              .font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.danger)
              .fixedSize(horizontal: false, vertical: true)
          }
          if let reqId = data.requestId, data.handoffId == nil {
            Button {
              retry(reqId)
            } label: {
              if busyRetry {
                ProgressView().controlSize(.mini)
              } else {
                Text("Try again", tableName: "Yuyu")
              }
            }
            .buttonStyle(.secondary(.small))
            .disabled(!model.host.state.isConnected || busyRetry)
          }
        } else {
          if let summary = data.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              Text(verbatim: summary)
                .font(Typography.scaled(14, relativeTo: .callout))
                .foregroundStyle(Palette.ink2)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
              copySummaryButton(summary)
            }
          }

          if !data.deliverables.isEmpty {
            deliverablesList
          }

          actionBar
        }
      }
    }
    .padding(14)
    .background(Palette.card, in: shape)
    .overlay {
      shape.strokeBorder(borderColor, lineWidth: isHighlighted ? 1.8 : 0.7)
    }
    .shadow(color: isHighlighted ? Palette.control.opacity(0.14) : .black.opacity(0.03), radius: isHighlighted ? 10 : 5, y: 2)
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: isHighlighted)
    .sheet(isPresented: $sendBackOpen) {
      BotSendBackSheet(
        host: model.host,
        sessionId: model.id,
        botId: data.fromBotId ?? data.botId,
        title: data.title,
        deliverables: data.deliverables,
        summary: data.summary
      )
    }
    .sheet(item: $filePreviewEntry) { entry in
      if let previewBot = filePreviewBot ?? senderBot {
        NavigationStack {
          BotSpaceFilePreview(host: model.host, bot: previewBot, entry: entry)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button("Close") { filePreviewEntry = nil }
              }
            }
        }
      }
    }
    .failureAlert($actionError)
  }

  private var loadingSkeleton: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Circle().fill(Palette.subtle).frame(width: 26, height: 26)
        RoundedRectangle(cornerRadius: 6).fill(Palette.subtle).frame(width: 140, height: 14)
        Spacer()
      }
      Text("Preparing result…", tableName: "Yuyu")
        .font(Typography.scaled(13, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
      RoundedRectangle(cornerRadius: 8).fill(Palette.subtle).frame(height: 16)
      RoundedRectangle(cornerRadius: 10).fill(Palette.subtle).frame(height: 44)
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(Text("Preparing result…", tableName: "Yuyu"))
  }

  private var headerRow: some View {
    HStack(spacing: 8) {
      BotAvatarView(
        avatar: senderAvatar,
        size: 26,
        host: model.host,
        botId: data.fromBotId ?? data.botId,
        fallbackName: senderName,
        ground: Palette.card,
        showStatusDot: false
      )
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 5) {
          if data.failed {
            Text(verbatim: senderName)
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
            Text("Didn’t finish", tableName: "Yuyu")
              .font(Typography.scaled(13, .medium, relativeTo: .footnote))
              .foregroundStyle(Palette.dangerStrong)
          } else {
            Text("\(senderName) returned", tableName: "Yuyu")
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
          }
        }
        .lineLimit(2)
        if let tookLabel {
          Text(verbatim: tookLabel)
            .font(Typography.scaled(11.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
  }

  private var deliverablesList: some View {
    VStack(spacing: 0) {
      ForEach(Array(data.deliverables.enumerated()), id: \.element.id) { index, item in
        if index > 0 {
          Rectangle().fill(Palette.lineSubtle).frame(height: 0.5).padding(.leading, 44)
        }
        deliverableRow(item)
      }
    }
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
    }
  }

  @ViewBuilder
  private func deliverableRow(_ item: BotDeliverable) -> some View {
    let sourceOffline = isSourceOffline(hostId: item.hostId)
    switch item {
    case .artifact(let artifactId, let version, let title, let artifactType, let hostId, _):
      Button {
        openArtifact(
          artifactId: artifactId,
          version: version,
          title: title,
          artifactType: artifactType,
          sourceHostId: hostId
        )
      } label: {
        HStack(spacing: 10) {
          Image(icon: iconForArtifactType(artifactType))
            .font(Typography.icon(17))
            .foregroundStyle(sourceOffline ? Palette.ink3 : Palette.primaryInk)
            .frame(width: 28, height: 28)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          VStack(alignment: .leading, spacing: 1.5) {
            Text(verbatim: title.isEmpty ? artifactId : title)
              .font(Typography.scaled(14, .medium, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            HStack(spacing: 5) {
              Text(verbatim: "\(labelForArtifactType(artifactType)) · v\(version)")
                .foregroundStyle(Palette.ink3)
              if sourceOffline {
                Text("Source computer offline", tableName: "Yuyu")
                  .foregroundStyle(Palette.warning)
              }
            }
            .font(Typography.scaled(12, relativeTo: .caption))
            .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(icon: .chevronRight)
            .font(Typography.icon(12))
            .foregroundStyle(Palette.faint)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityElement(children: .combine)

    case .file(let name, let relativePath, let bytes, _, let hostId):
      Button {
        openDeliverableFile(name: name, relativePath: relativePath, bytes: bytes, sourceHostId: hostId)
      } label: {
        HStack(spacing: 10) {
          Image(icon: iconForFileName(name))
            .font(Typography.icon(17))
            .foregroundStyle(sourceOffline ? Palette.ink3 : Palette.ink2)
            .frame(width: 28, height: 28)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          VStack(alignment: .leading, spacing: 1.5) {
            Text(verbatim: name)
              .font(Typography.scaled(14, .medium, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            HStack(spacing: 5) {
              if bytes > 0 {
                Text(verbatim: bytes.formatted(.byteCount(style: .file)))
                  .foregroundStyle(Palette.ink3)
              }
              if sourceOffline {
                Text("Source computer offline", tableName: "Yuyu")
                  .foregroundStyle(Palette.warning)
              }
            }
            .font(Typography.scaled(12, relativeTo: .caption))
            .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(icon: .chevronRight)
            .font(Typography.icon(12))
            .foregroundStyle(Palette.faint)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(sourceOffline)
      .accessibilityElement(children: .combine)

    case .codeChange(let requestId):
      if let live = model.host.botRequests.first(where: { $0.id == requestId }), let sid = live.sessionId {
        Button {
          let targetHost = live.targetHostId.flatMap { app.host($0) } ?? model.host
          app.open(.session(SessionRef(hostId: targetHost.id, sessionId: sid)))
        } label: {
          HStack(spacing: 10) {
            Image(icon: .pr)
              .font(Typography.icon(16))
              .foregroundStyle(Palette.primaryInk)
              .frame(width: 28, height: 28)
              .background(Palette.card, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            Text("Code changes", tableName: "Yuyu")
              .font(Typography.scaled(14, .medium, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
            Spacer()
            Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint)
          }
          .padding(.horizontal, 11)
          .padding(.vertical, 9)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }

    case .other:
      EmptyView()
    }
  }

  private func copySummaryButton(_ summary: String) -> some View {
    Button {
      UIPasteboard.general.string = summary
      UINotificationFeedbackGenerator().notificationOccurred(.success)
      copiedSummary = true
      Task {
        try? await Task.sleep(for: .seconds(1.8))
        copiedSummary = false
      }
    } label: {
      HStack(spacing: 4) {
        Image(icon: copiedSummary ? .check : .copy)
          .font(Typography.icon(12, .semibold))
        Group {
          if copiedSummary {
            Text("Copied", tableName: "Yuyu")
          } else {
            Text("Copy summary", tableName: "Yuyu")
          }
        }
        .font(Typography.scaled(12, .medium, relativeTo: .caption))
      }
      .foregroundStyle(copiedSummary ? Palette.success : Palette.primaryInk)
    }
    .buttonStyle(.plain)
  }

  private var actionBar: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        reviseButton
        sendBackButton
      }
      VStack(spacing: 8) {
        sendBackButton
        reviseButton
      }
    }
    .padding(.top, 2)
  }

  private var reviseButton: some View {
    Button {
      let quote = PersonalAgentHelpers.deliverableRevisionQuote(title: data.title)
      if model.draft.isEmpty {
        model.draft = quote
      } else if !model.draft.contains(quote) {
        model.draft = quote + "\n" + model.draft
      }
      model.focusComposer = true
    } label: {
      HStack(spacing: 5) {
        Image(icon: .edit).font(Typography.icon(13))
        Text("Ask to revise", tableName: "Yuyu").lineLimit(1)
      }
    }
    .buttonStyle(.secondary(.regular, fill: true))
  }

  private var sendBackButton: some View {
    Button {
      sendBackOpen = true
    } label: {
      HStack(spacing: 5) {
        Image(icon: .share).font(Typography.icon(13.5))
        Text("Send back", tableName: "Yuyu").lineLimit(1)
      }
    }
    .buttonStyle(.primary(.regular, fill: true))
  }

  private func isSourceOffline(hostId: String?) -> Bool {
    guard model.host.state.isConnected else { return true }
    guard let hostId, !hostId.isEmpty, hostId != model.host.id else { return false }
    if let paired = app.host(hostId) { return !paired.state.isConnected }
    if let target = model.host.botTargets.first(where: { $0.hostId == hostId }) { return !target.online }
    return false
  }

  private func openArtifact(
    artifactId: String,
    version: Int,
    title: String,
    artifactType: BotDeliverable.ArtifactType,
    sourceHostId: String?
  ) {
    let normalizedSourceHostId = PersonalAgentHelpers.normalizedDeliverableSourceHostId(
      sourceHostId, localHostId: model.host.id
    )
    let context = DeliverableArtifactContext(
      sourceHostId: normalizedSourceHostId,
      sessionId: model.id,
      assistantBotId: model.session?.bot?.botId ?? model.host.personalBotId ?? data.botId,
      title: title,
      version: version,
      kind: artifactType.artifactKind
    )
    app.open(
      .artifact(
        hostId: model.host.id,
        id: artifactId,
        sheet: nil,
        place: nil,
        deliverable: context
      )
    )
  }

  private func openDeliverableFile(name: String, relativePath: String, bytes: Int64, sourceHostId: String?) {
    if let bot = senderBot {
      filePreviewBot = bot
      filePreviewEntry = BotWorkspaceEntry(name: name, path: relativePath, kind: .file, size: bytes)
    } else {
      sendBackOpen = true
    }
  }

  private func retry(_ requestId: String) {
    busyRetry = true
    Task {
      defer { busyRetry = false }
      do {
        _ = try await model.host.retryBotRequest(requestId)
      } catch {
        actionError = model.host.words(for: error)
      }
    }
  }

  private func iconForArtifactType(_ type: BotDeliverable.ArtifactType) -> ImageResource {
    switch type {
    case .document: .doc
    case .sheet: .table
    case .slides: .slides
    case .canvas: .board
    case .page, .other: .web
    }
  }

  private func labelForArtifactType(_ type: BotDeliverable.ArtifactType) -> String {
    switch type {
    case .document: String(localized: "Document", table: "Yuyu")
    case .sheet: String(localized: "Spreadsheet", table: "Yuyu")
    case .slides: String(localized: "Slides", table: "Yuyu")
    case .canvas: String(localized: "Canvas", table: "Yuyu")
    case .page, .other: String(localized: "Page", table: "Yuyu")
    }
  }

  private func iconForFileName(_ name: String) -> ImageResource {
    let ext = (name as NSString).pathExtension.lowercased()
    if ext == "pdf" { return .pdf }
    if ["png", "jpg", "jpeg", "webp", "heic", "gif"].contains(ext) { return .image }
    return .file
  }
}

// MARK: - Deliverable Artifact Context (for ArtifactViewer)

/// Extra context carried on `AppRoute.artifact` when opening an artifact from a Bot deliverable
/// card or completion push, enabling cross-project read-only loading and "Ask assistant to revise".
struct DeliverableArtifactContext: Hashable {
  var sourceHostId: String?
  var sessionId: String?
  var assistantBotId: String?
  var title: String?
  var version: Int?
  var kind: ArtifactKind?
}

// MARK: - Send Back Bottom Sheet

struct BotSendBackSheet: View {
  let host: HostModel
  let sessionId: String
  let botId: String
  let title: String
  let deliverables: [BotDeliverable]
  let summary: String?

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var exporting = false
  @State private var shareItems: [Any] = []
  @State private var showActivitySheet = false
  @State private var failure: String?

  private func normalizedSourceHostId(_ rawHostId: String?) -> String? {
    PersonalAgentHelpers.normalizedDeliverableSourceHostId(rawHostId, localHostId: host.id)
  }

  private func isSourceHostOffline(_ rawHostId: String?) -> Bool {
    guard host.state.isConnected else { return true }
    guard let remoteId = normalizedSourceHostId(rawHostId) else { return false }
    if let paired = app.host(remoteId) { return !paired.state.isConnected }
    if let target = host.botTargets.first(where: { $0.hostId == remoteId }) { return !target.online }
    return false
  }

  private func isFileExportable(_ rawHostId: String?) -> Bool {
    guard host.state.isConnected else { return false }
    guard let remoteId = normalizedSourceHostId(rawHostId) else { return true }
    // Workspace files on another computer require a direct online connection to that computer.
    return app.host(remoteId)?.state.isConnected == true
  }

  private var trimmedSummary: String? {
    summary?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
  }

  private var hasAnyDeliverableFilesOrArtifacts: Bool {
    deliverables.contains {
      switch $0 {
      case .artifact, .file: true
      case .codeChange, .other: false
      }
    }
  }

  private var hasReachableExportableItems: Bool {
    deliverables.contains {
      switch $0 {
      case .artifact(_, _, _, _, let sourceHostId, _):
        return !isSourceHostOffline(sourceHostId)
      case .file(_, _, _, _, let fileHostId):
        return isFileExportable(fileHostId)
      case .codeChange, .other:
        return false
      }
    }
  }

  private var hasOfflineRemoteDeliverables: Bool {
    guard host.state.isConnected else { return false }
    return deliverables.contains {
      switch $0 {
      case .artifact(_, _, _, _, let sourceHostId, _):
        return normalizedSourceHostId(sourceHostId) != nil && isSourceHostOffline(sourceHostId)
      case .file(_, _, _, _, let fileHostId):
        return normalizedSourceHostId(fileHostId) != nil && !isFileExportable(fileHostId)
      case .codeChange, .other:
        return false
      }
    }
  }

  private var firstPdfCapableArtifact:
    (artifactId: String, version: Int, title: String, kind: ArtifactKind, hostId: String?)?
  {
    for item in deliverables {
      if case .artifact(let id, let version, let title, let type, let rawHostId, _) = item {
        let kind = type.artifactKind
        let remoteHostId = normalizedSourceHostId(rawHostId)
        if isSourceHostOffline(remoteHostId) { continue }
        // Remote typed artifacts do not support `artifacts.printPdf` proxy yet.
        if remoteHostId != nil, kind == .document || kind == .slides || kind == .sheet {
          continue
        }
        return (id, version, title, kind, remoteHostId)
      }
    }
    return nil
  }

  var body: some View {
    NavigationStack {
      Form {
        if !host.state.isConnected {
          Section {
            Banner(tone: .warn, icon: .wifiOff) {
              Text("Connect \(host.displayName) to export this deliverable.", tableName: "Yuyu")
                .fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)
          }
        } else if hasOfflineRemoteDeliverables {
          Section {
            Banner(tone: .warn, icon: .wifiOff) {
              Text(
                "Some items are on another computer that is currently offline and can’t be exported right now.",
                tableName: "Yuyu"
              )
              .fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)
          }
        }

        if let failure {
          Section {
            Banner(tone: .bad, icon: .alertCircle) {
              Text(verbatim: failure).fixedSize(horizontal: false, vertical: true)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            .listRowBackground(Color.clear)
          }
        }

        Section {
          if hasAnyDeliverableFilesOrArtifacts {
            Button {
              exportAllAndShare()
            } label: {
              HStack(spacing: 11) {
                Image(icon: .share)
                  .font(Typography.icon(17))
                  .foregroundStyle(Palette.primaryInk)
                  .frame(width: 28)
                Text("Share files…", tableName: "Yuyu")
                  .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
                  .foregroundStyle(Palette.ink)
                Spacer()
                if exporting { ProgressView().controlSize(.small) }
              }
            }
            .disabled(!hasReachableExportableItems || exporting)
          }

          if let summaryText = trimmedSummary {
            Button {
              UIPasteboard.general.string = summaryText
              UINotificationFeedbackGenerator().notificationOccurred(.success)
              app.toast = Toast(
                message: String(localized: "Copied summary", table: "Yuyu"),
                action: String(localized: "OK")
              ) {}
              dismiss()
            } label: {
              HStack(spacing: 11) {
                Image(icon: .copy)
                  .font(Typography.icon(17))
                  .foregroundStyle(Palette.ink2)
                  .frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                  Text("Copy summary", tableName: "Yuyu")
                    .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                  Text(verbatim: summaryText)
                    .font(Typography.scaled(12.5, relativeTo: .caption))
                    .foregroundStyle(Palette.ink3)
                    .lineLimit(2)
                }
                Spacer()
              }
            }
          }

          if let pdfArt = firstPdfCapableArtifact {
            Button {
              exportPdfAndShare(pdfArt)
            } label: {
              HStack(spacing: 11) {
                Image(icon: .pdf)
                  .font(Typography.icon(17))
                  .foregroundStyle(Palette.ink2)
                  .frame(width: 28)
                Text("Send PDF only", tableName: "Yuyu")
                  .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                  .foregroundStyle(Palette.ink)
                Spacer()
                if exporting { ProgressView().controlSize(.small) }
              }
            }
            .disabled(!host.state.isConnected || exporting)
          }

          if !hasAnyDeliverableFilesOrArtifacts && trimmedSummary == nil {
            Text("Nothing to export yet", tableName: "Yuyu")
              .foregroundStyle(Palette.ink3)
          }
        } header: {
          if !title.isEmpty {
            Text(verbatim: title)
          }
        }
      }
      .deskForm()
      .navigationTitle(Text("Send back", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") { dismiss() }
        }
      }
      .sheet(isPresented: $showActivitySheet) {
        BotActivityShareSheet(items: shareItems)
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private func exportAllAndShare() {
    exporting = true
    failure = nil
    Task {
      defer { exporting = false }
      var urls: [URL] = []
      var skippedOffline = false
      do {
        for item in deliverables {
          switch item {
          case .artifact(let id, let version, let artTitle, let type, let rawSourceHostId, _):
            let remoteHostId = normalizedSourceHostId(rawSourceHostId)
            if isSourceHostOffline(remoteHostId) {
              skippedOffline = true
              continue
            }
            let kind = type.artifactKind
            if let url = try await exportArtifactFile(
              id: id, version: version, title: artTitle, kind: kind, sourceHostId: remoteHostId)
            {
              urls.append(url)
            }
          case .file(let name, let relativePath, _, _, let rawFileHostId):
            let remoteHostId = normalizedSourceHostId(rawFileHostId)
            let fileHost: HostModel? =
              if let remoteHostId {
                app.host(remoteHostId).flatMap { $0.state.isConnected ? $0 : nil }
              } else {
                host.state.isConnected ? host : nil
              }
            guard let fileHost else {
              skippedOffline = true
              continue
            }
            let content = try await fileHost.botWorkspaceRead(botId, path: relativePath)
            if !content.binary {
              let url = try writeTempFile(data: Data(content.content.utf8), name: name)
              urls.append(url)
            } else if let workspacePath = content.workspacePath, !workspacePath.isEmpty {
              let downloaded = try await fileHost.client.downloadFileToTemp(
                path: relativePath, projectPath: workspacePath)
              urls.append(downloaded.url)
            }
          case .codeChange, .other:
            break
          }
        }
        var items: [Any] = urls
        if let text = trimmedSummary {
          items.append(text)
        }
        guard !items.isEmpty else {
          failure =
            skippedOffline
            ? String(
              localized: "Some items are on another computer that is currently offline and can’t be exported right now.",
              tableName: "Yuyu"
            )
            : String(localized: "Nothing to export yet", tableName: "Yuyu")
          return
        }
        shareItems = items
        showActivitySheet = true
      } catch {
        failure = host.words(for: error) ?? String(localized: "Couldn’t prepare file for sharing", table: "Yuyu")
      }
    }
  }

  private func exportPdfAndShare(
    _ art: (artifactId: String, version: Int, title: String, kind: ArtifactKind, hostId: String?)
  ) {
    exporting = true
    failure = nil
    let scope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: host.supportsPersonalAgent,
      sourceHostId: art.hostId,
      sessionId: sessionId,
      localHostId: host.id
    )
    Task {
      defer { exporting = false }
      do {
        let data: Data
        switch art.kind {
        case .document, .slides, .sheet:
          data = try await host.client.printArtifactPdf(art.artifactId, version: art.version)
        case .web, .canvas:
          let pdf = try await ArtifactPDF(
            client: host.client, id: art.artifactId, version: art.version, title: art.title,
            hostId: scope.hostId, sessionId: scope.sessionId
          ).renderData()
          data = pdf
        }
        let url = try ArtifactFiles.write(data, title: art.title, ext: "pdf")
        shareItems = [url]
        showActivitySheet = true
      } catch {
        failure = host.words(for: error) ?? String(localized: "Couldn’t prepare file for sharing", table: "Yuyu")
      }
    }
  }

  private func exportArtifactFile(
    id: String,
    version: Int,
    title: String,
    kind: ArtifactKind,
    sourceHostId: String?
  ) async throws -> URL? {
    let scope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: host.supportsPersonalAgent,
      sourceHostId: sourceHostId,
      sessionId: sessionId,
      localHostId: host.id
    )
    let preferredFormat: ArtifactExportFormat =
      switch kind {
      case .document: .word
      case .slides: .powerPoint
      case .sheet: .excel
      case .web, .canvas: .pdf
      }
    switch kind {
    case .document, .slides, .sheet:
      let exported = try await host.client.exportTypedArtifact(
        id,
        version: version,
        kind: kind,
        format: preferredFormat,
        title: title,
        hostId: scope.hostId,
        sessionId: scope.sessionId
      )
      return try ArtifactFiles.write(exported.data, title: exported.title, ext: exported.fileExtension)
    case .web, .canvas:
      let data = try await ArtifactPDF(
        client: host.client, id: id, version: version, title: title,
        hostId: scope.hostId, sessionId: scope.sessionId
      ).renderData()
      return try ArtifactFiles.write(data, title: title, ext: "pdf")
    }
  }

  private func writeTempFile(data: Data, name: String) throws -> URL {
    let safeName = name.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
    let folder = FileManager.default.temporaryDirectory
      .appending(path: "YuyuDeliverable-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: safeName.isEmpty ? "file" : safeName)
    try data.write(to: url, options: .atomic)
    return url
  }
}

/// UIKit share sheet bridge used by Deliverable Send Back and ArtifactViewer Forward bar.
struct BotActivityShareSheet: UIViewControllerRepresentable {
  let items: [Any]

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: items, applicationActivities: nil)
  }

  func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

private extension String {
  var nilIfEmpty: String? { isEmpty ? nil : self }
}
