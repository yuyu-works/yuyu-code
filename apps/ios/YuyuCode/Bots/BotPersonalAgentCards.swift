import SwiftUI
import UIKit
import UniformTypeIdentifiers
import YuyuKit

// Personal Agent (#408) views:
// - PersonalAgentBadgePill: the "Assistant" tag in Bot lists, profile headers and empty states.
// - OfflineBotSharesBanner: what was shared to a Bot and still waits on this iPhone.
// - AskingBotLine, AskingBotAnswers: which Bot's job asks the user, and what they said.
// - BotRoutingReceiptCard: who has a job, how it is going and what the user can do about it.
// - BotReassignSheet: gives a job to another Bot or to the assistant itself, with Undo.
// - BotDeliverableCard: what a job handed back, or why it did not finish.
// - BotSendBackSheet: shares a result's files with other apps, or copies the words to send with them.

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

// MARK: - Card Parts

/// A text button in a card: small to look at, 44 points to touch.
private struct CardLinkStyle: ButtonStyle {
  var ink: Color = Palette.primaryInk
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Typography.scaled(13, .medium, relativeTo: .footnote))
      .foregroundStyle(isEnabled ? ink : Palette.faint)
      .lineLimit(1)
      .frame(minHeight: 28)
      .contentShape(Rectangle().inset(by: -8))
      .opacity(configuration.isPressed ? 0.6 : 1)
  }
}

/// How a job stands, in the words the receipt and the result share; nil for a state this version
/// does not know.
private func jobStateWords(_ status: BotRequestStatus, stopped: Bool = false, cutOff: Bool = false) -> String? {
  switch status {
  case .waitingUser where cutOff, .approvalTimeout where cutOff: String(localized: "Interrupted")
  case .received, .running: String(localized: "Working", table: "Yuyu")
  case .queued: String(localized: "Queued", table: "Yuyu")
  case .waitingUser, .approvalTimeout: String(localized: "Needs you", table: "Yuyu")
  case .waitingHost: String(localized: "Waiting for computer", table: "Yuyu")
  case .delivered: String(localized: "Returned", table: "Yuyu")
  case .failed: String(localized: "Couldn’t finish", table: "Yuyu")
  case .expired: String(localized: "Expired", table: "Yuyu")
  case .cancelled:
    stopped ? String(localized: "Stopped") : String(localized: "Cancelled")
  case .other: nil
  }
}

// MARK: - Another Bot's Request

extension BotWorkRequestEntry {
  /// The Bot whose job asks, by its name now; nil for a request of the chat's own Bot.
  @MainActor
  func askerName(on host: HostModel) -> String? {
    askedBy.map { host.bot($0.botId)?.name ?? $0.botName }
  }

  /// That it asks, and about which job.
  @MainActor
  func asksYou(on host: HostModel, showJob: Bool = true) -> Text? {
    guard let asker = askerName(on: host) else { return nil }
    let name = Text(verbatim: asker).fontWeight(.semibold)
    guard showJob, !workSessionTitle.isEmpty else { return Text("\(name) asks you", tableName: "Yuyu") }
    let job = Text(verbatim: workSessionTitle).foregroundStyle(Palette.ink2)
    return Text("\(name) asks you: \(job)", tableName: "Yuyu")
  }
}

struct AskingBotAvatar: View {
  let entry: BotWorkRequestEntry
  let host: HostModel
  var size: CGFloat = 24

  var body: some View {
    if let bot = entry.askedBy.flatMap({ host.bot($0.botId) }) {
      BotAvatarView(
        avatar: bot.avatar, size: size, host: host, botId: bot.id, fallbackName: bot.name, ground: Palette.card,
        showStatusDot: false)
    } else {
      AgentMark(entry.workAgentId, size: size)
    }
  }
}

/// Who asks and about which job, over what it asks; opens the session that does the job.
struct AskingBotLine: View {
  let entry: BotWorkRequestEntry
  let host: HostModel

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  private var workHost: HostModel? {
    entry.workSessionHost(local: host, paired: app.pairedBotHomeHost)
  }

  var body: some View {
    if workHost != nil {
      Button {
        guard let workHost else { return }
        app.open(SessionRef(hostId: workHost.id, sessionId: entry.workSessionId), regular: splitCanDockColumns)
      } label: {
        label(linked: true).contentShape(Rectangle().inset(by: -8))
      }
      .buttonStyle(.plain)
    } else {
      label(linked: false)
    }
  }

  private func label(linked: Bool) -> some View {
    HStack(spacing: 8) {
      AskingBotAvatar(entry: entry, host: host)
      HStack(spacing: 4) {
        entry.asksYou(on: host, showJob: linked)
          .font(Typography.scaled(14, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
          .lineLimit(2)
          .multilineTextAlignment(.leading)
        if linked {
          Image(icon: .chevronRight)
            .font(Typography.icon(12, .semibold))
            .foregroundStyle(Palette.ink3)
            .accessibilityHidden(true)
        }
      }
    }
  }
}

/// Another Bot's questions once the user has settled them: what it asked and what they said.
struct AskingBotAnswers: View {
  let entry: BotWorkRequestEntry
  let questions: [AnsweredQuestion]
  let host: HostModel

  var body: some View {
    let asker = entry.askerName(on: host) ?? ""
    HStack(alignment: .top, spacing: 8) {
      AskingBotAvatar(entry: entry, host: host, size: 20)
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(AnsweredQuestionSummary(questions: questions).rows.enumerated()), id: \.offset) { _, row in
          VStack(alignment: .leading, spacing: 2) {
            Text("\(asker) asked: \(row.question)", tableName: "Yuyu")
              .font(Typography.scaled(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
              if row.answer != .skipped {
                Image(icon: .check)
                  .font(Typography.icon(12, .semibold))
                  .foregroundStyle(Palette.ok)
                  .accessibilityHidden(true)
              }
              said(row.answer)
                .font(Typography.scaled(13.5, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 11)
    .padding(.vertical, 9)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .accessibilityElement(children: .combine)
  }

  private func said(_ answer: AnsweredQuestionRow.DisplayAnswer) -> Text {
    switch answer {
    case .text(let words): Text("You answered: \(words)", tableName: "Yuyu")
    case .secret: Text("Answered")
    case .skipped: Text("You skipped it", tableName: "Yuyu")
    }
  }
}

// MARK: - Offline Queued Shares Banner

struct OfflineBotSharesBanner: View {
  let shares: [PendingShare]
  let host: HostModel?
  var canSendNow: Bool? = nil
  let onRetry: () -> Void
  let onCancel: (UUID) -> Void

  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var copiedId: UUID?

  private var connecting: Bool {
    switch host?.state {
    case .connecting, .reconnecting: true
    default: false
    }
  }

  var body: some View {
    if !shares.isEmpty {
      let anyFailed = shares.contains(where: \.isFailed)
      let allSending = shares.allSatisfy(\.isSending)
      let retryEnabled = (canSendNow ?? (host?.state.isConnected == true)) && !allSending
      let tone = anyFailed ? Palette.danger : Palette.warning

      VStack(alignment: .leading, spacing: 8) {
        // A grid keeps the items' text on the headline's edge, whatever mark a row has.
        Grid(alignment: .topLeading, horizontalSpacing: 9, verticalSpacing: 8) {
          GridRow {
            Group {
              if allSending || (connecting && !anyFailed) {
                ProgressView()
                  .controlSize(.small)
              } else {
                Image(icon: anyFailed ? .alertCircle : .clock)
                  .font(Typography.icon(15, .medium))
                  .foregroundStyle(tone)
                  .accessibilityHidden(true)
              }
            }
            .padding(.top, 1)
            .gridColumnAlignment(.center)

            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: headline)
                .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
              if shares.count == 1, let only = shares.first {
                item(only)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          if shares.count > 1 {
            ForEach(shares) { share in
              GridRow(alignment: .firstTextBaseline) { row(share) }
            }
          }
        }

        if retryEnabled || (shares.count == 1 && !allSending) {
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
            if shares.count == 1, let only = shares.first {
              if only.isFailed { copyButton(only) }
              cancelButton(only)
            }
            Spacer(minLength: 0)
          }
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
          .strokeBorder(tone.opacity(0.35), lineWidth: 0.7)
      }
    }
  }

  private var headline: String {
    let failed = shares.filter(\.isFailed)
    if !failed.isEmpty {
      // One that may have arrived is not said to have failed.
      if failed.allSatisfy(\.mayHaveArrived) {
        return failed.count == 1
          ? String(localized: "This may already have been sent", table: "Yuyu")
          : String(localized: "Some of these may already have been sent", table: "Yuyu")
      }
      if shares.count == 1, let botName = botName(of: failed[0]) {
        return String(localized: "Couldn’t send this to \(botName)", table: "Yuyu")
      }
      return String(localized: "Some of these weren’t sent", table: "Yuyu")
    }
    if shares.allSatisfy(\.isSending) {
      return String(localized: "Sending queued item…", table: "Yuyu")
    }
    if Set(shares.map(\.destination.hostId)).count > 1 {
      return String(localized: "\(shares.count) items waiting for computers", table: "Yuyu")
    }
    let hostName = host?.displayName ?? YuyuBrand.shownName
    if connecting {
      return String(localized: "Connecting to \(hostName)…", table: "Yuyu")
    }
    return shares.count == 1
      ? String(localized: "1 item waiting for \(hostName)", table: "Yuyu")
      : String(localized: "\(shares.count) items waiting for \(hostName)", table: "Yuyu")
  }

  /// One of several: its mark, what was shared, and its buttons at the end of the row.
  @ViewBuilder
  private func row(_ share: PendingShare) -> some View {
    if share.isSending {
      ProgressView().controlSize(.mini)
    } else if share.isFailed {
      Image(icon: .alertCircle)
        .font(Typography.icon(12, .medium))
        .foregroundStyle(Palette.danger)
        .accessibilityHidden(true)
    } else {
      Color.clear.frame(width: 1, height: 1)
    }

    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
    layout {
      item(share).frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 8) {
        if share.isFailed { copyButton(share, compact: true) }
        if !share.isSending { cancelButton(share) }
      }
    }
  }

  /// What was shared and, where it was not sent, why.
  private func item(_ share: PendingShare) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: previewLabel(for: share))
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink2)
        .lineLimit(2)
        .fixedSize(horizontal: false, vertical: true)
      if share.isFailed, let reason = reason(for: share) {
        Text(verbatim: reason)
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.danger)
          .lineLimit(3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func reason(for share: PendingShare) -> String? {
    share.mayHaveArrived
      ? String(localized: "Check the conversation before you send it again.", table: "Yuyu")
      : share.lastError?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
  }

  @ViewBuilder
  private func copyButton(_ share: PendingShare, compact: Bool = false) -> some View {
    if let text = share.text.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
      Button {
        UIPasteboard.general.string = text
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        copiedId = share.id
      } label: {
        let copied = copiedId == share.id
        if compact {
          Label(copied ? "Copied" : "Copy text", image: copied ? .check : .copy).labelStyle(.iconOnly)
        } else if copied {
          Text("Copied")
        } else {
          Text("Copy text")
        }
      }
      .buttonStyle(.quiet(.small))
      .task(id: copiedId) {
        guard copiedId == share.id else { return }
        try? await Task.sleep(for: .seconds(1.8))
        if !Task.isCancelled { copiedId = nil }
      }
    }
  }

  private func cancelButton(_ share: PendingShare) -> some View {
    Button(role: .destructive) {
      onCancel(share.id)
    } label: {
      Text("Cancel")
    }
    .buttonStyle(.quiet(.small))
  }

  private func botName(of share: PendingShare) -> String? {
    guard case .bot(_, let botId, let name) = share.destination else { return nil }
    return host?.bot(botId)?.name.nilIfEmpty ?? name?.nilIfEmpty
  }

  private func previewLabel(for share: PendingShare) -> String {
    if let text = share.text.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
      return text
    }
    if let firstFile = share.files.first?.name.nilIfEmpty {
      return firstFile
    }
    return botName(of: share) ?? String(localized: "Bot")
  }
}

// MARK: - Routing Receipt Card

struct BotRoutingReceiptCard: View {
  /// One job on a receipt: who has it, where it runs and how it is going.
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
    let projectName: String
    let projectPath: String
    let workspace: Bool
    let status: BotRequestStatus
    let routingReason: String?
    let sessionId: String?
    /// Why it did not finish; nil when there is no more to say than that it did not.
    let failure: String?
    let reassignedTo: BotReassignRef?
    let level: BotGrantLevel?
    let summary: String?
    let deliverables: [BotDeliverable]
    /// The work behind the job, once the computer has told of it.
    let request: BotRequest?
    /// The computer lost the job's instructions, so a reassignment has to bring new ones.
    let needsPrompt: Bool

    /// Another Bot has it, not the assistant itself.
    var handedOff: Bool { toBotId.map { !$0.isEmpty && $0 != originatingBotId } ?? false }

    var waitsForUser: Bool { status == .waitingUser || status == .approvalTimeout }

    /// A restart took what the job asked, so it is resumed instead of answered.
    var cutOff: Bool { waitsForUser && request?.isCutOff == true }

    var canRetry: Bool {
      !handedOff && requestId != nil && request?.supersededBy == nil && (status == .failed || status == .expired)
    }

    var canReassign: Bool {
      guard reassignedTo == nil, request?.supersededBy == nil else { return false }
      return handoffId != nil || (requestId != nil && status != .cancelled)
    }

    /// The user or the wait ended it, not the Bot that had it.
    var endedEarly: Bool { status == .cancelled || status == .expired }

    /// Only the assistant's own work reads as stopped; a handed-off job is cancelled, begun or not.
    var stateWords: String? {
      jobStateWords(
        status, stopped: handoffId == nil && !handedOff && request?.startedAt != nil, cutOff: cutOff)
    }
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
  @State private var busyJobIds: Set<String> = []
  @State private var actionError: String?

  init(entry: BotReceiptEntry, model: SessionModel) {
    self.entryId = entry.id
    self.model = model
    self.jobs = entry.jobs.map { JobPresentation(job: $0, botId: entry.botId, model: model) }
  }

  init(handoff entry: BotHandoffEntry, model: SessionModel) {
    self.entryId = entry.id
    self.model = model
    self.jobs = [JobPresentation(handoff: entry, model: model)]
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
    .padding(.horizontal, 13)
    .padding(.vertical, 12)
    .background(Palette.card, in: shape)
    .overlay {
      shape.strokeBorder(
        isHighlighted ? Palette.control : Palette.line,
        lineWidth: isHighlighted ? 1.8 : 0.6
      )
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: isHighlighted)
    .sheet(item: $reassignJob) { job in
      BotReassignSheet(host: model.host, job: job)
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
    .failureAlert($actionError)
  }

  @ViewBuilder
  private func jobRow(_ job: JobPresentation) -> some View {
    let isReassigned = job.reassignedTo != nil
    let expanded = expandedJobIds.contains(job.id)
    // Once the result has its own card, that card tells what came back or why nothing did.
    let hasResult =
      job.status.isTerminal
      && PersonalAgentHelpers.resultEntryId(
        forRequestId: job.requestId, handoffId: job.handoffId, requests: model.host.botRequests, in: model.entries
      ) != nil
    let showsFailure = !hasResult && (job.status == .failed || job.status == .expired)

    VStack(alignment: .leading, spacing: 9) {
      head(job, isReassigned: isReassigned)

      if !isReassigned {
        if job.cutOff {
          interruptedStrip(job)
        } else if let route = answerRoute(for: job) {
          answerStrip(job, route: route)
        } else if job.status == .waitingHost {
          waitingStrip(job)
        } else if showsFailure {
          failureStrip(job)
        }

        if !hasResult {
          if let summary = job.summary {
            Text(verbatim: MarkdownBlock.plainText(summary))
              .font(Typography.scaled(13, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
              .lineLimit(3)
              .fixedSize(horizontal: false, vertical: true)
          }
          if !job.deliverables.isEmpty {
            DeliverableList(
              items: job.deliverables, ownerBotId: job.toBotId ?? job.originatingBotId, model: model)
          }
        }

        if expanded {
          details(for: job)
            .transition(.opacity)
        }

        footer(job, hasResult: hasResult, offersReassign: job.canReassign && !showsFailure, expanded: expanded)
      }
    }
  }

  private func head(_ job: JobPresentation, isReassigned: Bool) -> some View {
    HStack(alignment: .top, spacing: 10) {
      if let bot = job.toBotId.flatMap({ model.host.bot($0) }) ?? model.host.bot(job.originatingBotId) {
        BotAvatarView(
          avatar: bot.avatar,
          size: 32,
          host: model.host,
          botId: bot.id,
          fallbackName: bot.name,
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
        ViewThatFits(in: .horizontal) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            headline(job, isReassigned: isReassigned)
            Spacer(minLength: 4)
            if !isReassigned { statusPill(for: job) }
          }
          VStack(alignment: .leading, spacing: 4) {
            headline(job, isReassigned: isReassigned)
            if !isReassigned { statusPill(for: job) }
          }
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
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }

  private func headline(_ job: JobPresentation, isReassigned: Bool) -> some View {
    Text(verbatim: headlineText(for: job))
      .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
      .foregroundStyle(isReassigned ? Palette.ink3 : Palette.ink)
      .lineLimit(1)
  }

  private func headlineText(for job: JobPresentation) -> String {
    if let reassigned = job.reassignedTo {
      let targetName =
        reassigned.botName?.nilIfEmpty
        ?? model.host.bot(reassigned.botId)?.name
        ?? String(localized: "Bot")
      return String(localized: "Reassigned to \(targetName)", table: "Yuyu")
    }
    if job.handedOff, let toName = job.toBotName, !toName.isEmpty {
      return String(localized: "Handed to \(toName)", table: "Yuyu")
    }
    return String(localized: "Doing it itself", table: "Yuyu")
  }

  @ViewBuilder
  private func statusPill(for job: JobPresentation) -> some View {
    if let words = job.stateWords {
      switch job.status {
      case .received, .running:
        HStack(spacing: 5) {
          DotMatrix(phase: .chase, size: 10, tint: Palette.online)
          Text(verbatim: words)
            .font(Typography.scaled(11, .semibold, relativeTo: .caption2))
            .foregroundStyle(Palette.success)
        }
        .padding(.horizontal, 7.5)
        .padding(.vertical, 3)
        .background(Palette.online.opacity(0.12), in: Capsule())
        .fixedSize()
      case .waitingUser, .approvalTimeout:
        pill(words, ink: Palette.att, bg: Palette.att.opacity(0.12))
      case .waitingHost:
        pill(words, ink: Palette.warning, bg: Palette.warningTint)
      case .delivered:
        pill(words, ink: Palette.primaryInk, bg: Palette.primaryBg)
      case .failed:
        pill(words, ink: Palette.danger, bg: Palette.dangerTint)
      case .queued, .expired, .cancelled, .other:
        pill(words, ink: Palette.ink3, bg: Palette.subtle)
      }
    }
  }

  private func pill(_ text: String, ink: Color, bg: Color) -> some View {
    Text(verbatim: text)
      .font(Typography.scaled(11, .semibold, relativeTo: .caption2))
      .foregroundStyle(ink)
      .lineLimit(1)
      .padding(.horizontal, 7.5)
      .padding(.vertical, 3)
      .background(bg, in: Capsule())
      .fixedSize()
  }

  // MARK: What holds the job up

  private func answerStrip(_ job: JobPresentation, route: BotChatRoute) -> some View {
    strip(
      icon: .bell, ink: Palette.att, tint: Palette.attTint,
      text: job.request?.shownWaitingTitle ?? String(localized: "Waiting for your answer", table: "Yuyu")
    ) {
      Button {
        app.open(.botChat(route))
      } label: {
        Text("Respond", tableName: "Yuyu")
      }
      .buttonStyle(.primary(.small))
    }
  }

  private func interruptedStrip(_ job: JobPresentation) -> some View {
    strip(icon: .pause, ink: Palette.att, tint: Palette.attTint, text: BotV2Labels.interruptedNote) {
      Button {
        retryJob(job)
      } label: {
        if busyJobIds.contains(job.id) {
          ProgressView().controlSize(.mini)
        } else {
          Text("Resume")
        }
      }
      .buttonStyle(.primary(.small))
      .disabled(!canAct(on: job))

      // One that timed out has given its slot back, so there is nothing to cancel.
      if job.request?.status == .waitingUser {
        Button(role: .destructive) {
          cancelJob(job)
        } label: {
          Text("Cancel")
        }
        .buttonStyle(.quiet(.small))
        .disabled(!canAct(on: job))
      }
    }
  }

  private func waitingStrip(_ job: JobPresentation) -> some View {
    strip(
      icon: .wifiOff, ink: Palette.warning, tint: Palette.warningTint,
      text: String(localized: "Starts automatically when \(job.hostName) comes online", table: "Yuyu")
    ) {
      if job.requestId != nil {
        Button {
          switchComputerJob = job
        } label: {
          Text("Switch computer", tableName: "Yuyu")
        }
        .buttonStyle(.secondary(.small))
        .disabled(!canAct(on: job))

        Button(role: .destructive) {
          cancelJob(job)
        } label: {
          Text("Cancel")
        }
        .buttonStyle(.quiet(.small))
        .disabled(!canAct(on: job))
      }
    }
  }

  @ViewBuilder
  private func failureStrip(_ job: JobPresentation) -> some View {
    if let failure = job.failure {
      let failed = job.status == .failed
      strip(
        icon: failed ? .alertCircle : .clock,
        ink: failed ? Palette.danger : Palette.ink2,
        tint: failed ? Palette.dangerTint : Palette.subtle,
        text: MarkdownBlock.plainText(failure)
      ) {
        failureButtons(job)
      }
    } else {
      HStack(spacing: 8) { failureButtons(job) }
    }
  }

  @ViewBuilder
  private func failureButtons(_ job: JobPresentation) -> some View {
    if job.canRetry {
      Button {
        retryJob(job)
      } label: {
        if busyJobIds.contains(job.id) {
          ProgressView().controlSize(.mini)
        } else {
          Text("Try again", tableName: "Yuyu")
        }
      }
      .buttonStyle(.secondary(.small))
      .disabled(!canAct(on: job))
    }
    if job.canReassign {
      Button {
        reassignJob = job
      } label: {
        Text("Hand to another Bot", tableName: "Yuyu")
      }
      .buttonStyle(.secondary(.small))
      .disabled(!canAct(on: job))
    }
  }

  private func strip<Buttons: View>(
    icon: ImageResource, ink: Color, tint: Color, text: String, @ViewBuilder buttons: () -> Buttons
  ) -> some View {
    let label = HStack(alignment: .firstTextBaseline, spacing: 7) {
      Image(icon: icon)
        .font(Typography.icon(13))
        .accessibilityHidden(true)
      Text(verbatim: text)
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .lineLimit(4)
        .fixedSize(horizontal: false, vertical: true)
    }
    .foregroundStyle(ink)
    let row = HStack(spacing: 8) { buttons() }
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 10) {
        label
        Spacer(minLength: 0)
        row
      }
      VStack(alignment: .leading, spacing: 8) {
        label
        row
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(tint, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
  }

  // MARK: Details and links

  private func details(for job: JobPresentation) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      detailRow(String(localized: "Where", table: "Yuyu"), whereText(for: job))
      if let reason = job.routingReason {
        detailRow(String(localized: "Why this pick", table: "Yuyu"), reason)
      }
      if let access = accessText(for: job) {
        detailRow(String(localized: "Can see", table: "Yuyu"), access)
      }
      if let ref = workChat(job.sessionId, on: job.targetHostId, of: model.host, app: app) {
        Button {
          app.open(ref, regular: splitCanDockColumns)
        } label: {
          HStack(spacing: 4) {
            Text("Open work chat", tableName: "Yuyu")
            Image(icon: .external).font(Typography.icon(11))
          }
        }
        .buttonStyle(CardLinkStyle())
      }
    }
    .padding(.horizontal, 11)
    .padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
  }

  private func detailRow(_ label: String, _ value: String) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        detailLabel(label).frame(width: 84, alignment: .leading)
        detailValue(value).frame(maxWidth: .infinity, alignment: .leading)
      }
      VStack(alignment: .leading, spacing: 1) {
        detailLabel(label)
        detailValue(value)
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func detailLabel(_ label: String) -> some View {
    Text(verbatim: label)
      .font(Typography.scaled(12, .medium, relativeTo: .caption))
      .foregroundStyle(Palette.ink3)
      .fixedSize()
  }

  private func detailValue(_ value: String) -> some View {
    Text(verbatim: value)
      .font(Typography.scaled(12.5, relativeTo: .caption))
      .foregroundStyle(Palette.ink2)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func footer(
    _ job: JobPresentation, hasResult: Bool, offersReassign: Bool, expanded: Bool
  ) -> some View {
    HStack(alignment: .top, spacing: 12) {
      BotChipFlow(spacing: 14) {
        if hasResult {
          Button {
            model.revealDeliverable(requestId: job.requestId, handoffId: job.handoffId)
          } label: {
            HStack(spacing: 4) {
              Text("Jump to result", tableName: "Yuyu")
              Image(icon: .arrowDown).font(Typography.icon(11, .semibold))
            }
          }
        } else if !job.deliverables.isEmpty {
          Button {
            sendBackJob = job
          } label: {
            HStack(spacing: 4) {
              Image(icon: .share).font(Typography.icon(11.5, .semibold))
              Text("Send back", tableName: "Yuyu")
            }
          }
        }
        if offersReassign {
          Button {
            reassignJob = job
          } label: {
            HStack(spacing: 4) {
              Image(icon: .swap).font(Typography.icon(11.5))
              Text("Reassign", tableName: "Yuyu")
            }
          }
          .disabled(!canAct(on: job))
        }
      }
      .buttonStyle(CardLinkStyle())

      Button {
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
          if expanded {
            expandedJobIds.remove(job.id)
          } else {
            expandedJobIds.insert(job.id)
          }
        }
      } label: {
        HStack(spacing: 4) {
          if expanded {
            Text("Hide details", tableName: "Yuyu")
          } else {
            Text("Details", tableName: "Yuyu")
          }
          Image(icon: expanded ? .chevronUp : .chevronDown)
            .font(Typography.icon(10.5, .semibold))
        }
      }
      .buttonStyle(CardLinkStyle(ink: Palette.ink3))
    }
  }

  private func whereText(for job: JobPresentation) -> String {
    if job.workspace {
      let name =
        (job.handedOff ? job.toBotName?.nilIfEmpty : nil)
        ?? model.host.bot(job.originatingBotId)?.name
        ?? String(localized: "Personal Assistant", table: "Yuyu")
      return String(localized: "\(name)’s workspace")
    }
    return job.projectName.isEmpty ? job.hostName : "\(job.projectName) · \(job.hostName)"
  }

  private func accessText(for job: JobPresentation) -> String? {
    if job.workspace { return String(localized: "Messages and files in this request", table: "Yuyu") }
    guard !job.projectName.isEmpty else { return nil }
    guard let level = job.level else { return job.projectName }
    return "\(job.projectName) · \(BotV2Labels.grantLevelTitle(level))"
  }

  // MARK: Where the job leads

  /// The chat where the user answers what the job waits for. A question asked in this chat is at
  /// its foot already.
  private func answerRoute(for job: JobPresentation) -> BotChatRoute? {
    guard job.waitsForUser, let request = job.request, let bot = model.host.bot(request.botId) else { return nil }
    let target = BotWorkApprovalTarget.resolve(bot: bot, request: request, bots: model.host.bots)
    guard target.chatSessionId != nil, target.chatSessionId != model.id else { return nil }
    return BotChatRoute(hostId: model.host.id, botId: target.botId, chatId: target.chatId)
  }

  private func canAct(on job: JobPresentation) -> Bool {
    model.host.state.isConnected && !busyJobIds.contains(job.id)
  }

  private func retryJob(_ job: JobPresentation) {
    guard let reqId = job.requestId else { return }
    busyJobIds.insert(job.id)
    Task {
      defer { busyJobIds.remove(job.id) }
      do {
        _ = try await model.host.retryBotRequest(reqId)
      } catch {
        actionError = model.host.botWords(for: error)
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

extension BotRoutingReceiptCard.JobPresentation {
  /// Work the assistant runs itself.
  init(job: BotReceiptJob, botId: String, model: SessionModel) {
    let host = model.host
    let request = job.requestId.nilIfEmpty.flatMap { id in host.botRequests.first { $0.id == id } }
    let status = request?.status ?? job.status
    let toBotId = job.toBotId ?? (job.handoffId != nil ? request?.botId : nil)
    self.init(
      id: job.id,
      requestId: job.requestId.nilIfEmpty,
      handoffId: job.handoffId?.nilIfEmpty,
      originatingBotId: botId.nilIfEmpty ?? model.session?.bot?.botId ?? "",
      toBotId: toBotId,
      toBotName: job.toBotName ?? toBotId.flatMap { host.bot($0)?.name },
      title: job.title.nilIfEmpty ?? request?.title ?? job.projectName,
      hostName: request?.targetHostName.nilIfEmpty ?? job.targetHostName.nilIfEmpty ?? host.displayName,
      targetHostId: request != nil ? request?.targetHostId : job.targetHostId,
      projectName: request?.projectName.nilIfEmpty ?? job.projectName,
      projectPath: request?.projectPath.nilIfEmpty ?? job.projectPath,
      workspace: request?.workspace ?? job.workspace ?? false,
      status: status,
      routingReason: Self.reason(
        request?.routingReason ?? job.routingReason, reassignedFrom: request?.reassignedFrom ?? job.reassignedFrom),
      sessionId: request?.sessionId?.nilIfEmpty ?? job.sessionId?.nilIfEmpty,
      failure: status.isTerminal && status != .delivered
        ? BotJobWords.failure(request?.error?.nilIfEmpty ?? job.error, worded: request?.shownError) : nil,
      reassignedTo: request?.reassignedTo ?? job.reassignedTo,
      level: request.flatMap { BotWorkApprovalRouting.executionLevel(agentId: $0.agentId, request: $0) } ?? job.level,
      summary: nil,
      deliverables: PersonalAgentHelpers.resolveDeliverables(
        authoritative: request?.deliverables, fallback: job.deliverables
      ).shown,
      request: request,
      needsPrompt: false
    )
  }

  /// A job handed to another Bot.
  init(handoff entry: BotHandoffEntry, model: SessionModel) {
    let host = model.host
    let originating = (model.session?.bot ?? model.summary?.bot)?.botId ?? host.personalBotId ?? ""
    // Matched by its ID alone: a reassigned or recurring job has others with the same Bot and title.
    let live = entry.handoffId.flatMap { id in host.bot(originating)?.handoffs?.first { $0.id == id } }
    let stored: BotHandoffStatus =
      switch entry.status {
      case .sent: .running
      case .completed: .completed
      case .failed: .failed
      }
    let summary = live?.summary?.nilIfEmpty ?? entry.summary?.nilIfEmpty
    let state = PersonalAgentHelpers.handoffState(
      handoffId: entry.handoffId,
      // The Bot list and the thread arrive apart; the one that says it ended is the newer.
      status: live.map { $0.status == .running ? stored : $0.status } ?? stored,
      summary: summary,
      dispatches: entry.dispatches,
      requests: host.botRequests
    )
    let request = state.request
    let dispatch = entry.dispatches?.first
    let reasons: [(text: String?, worded: String?)] = [
      (request?.error, request?.shownError), (live?.error, nil), (entry.error, nil), (summary, nil),
    ]
    self.init(
      id: entry.id,
      requestId: request?.id ?? dispatch?.requestId,
      handoffId: entry.handoffId?.nilIfEmpty,
      originatingBotId: originating,
      toBotId: entry.botId,
      toBotName: entry.botName.nilIfEmpty ?? host.bot(entry.botId)?.name,
      title: entry.title?.nilIfEmpty ?? entry.prompt,
      hostName: request?.targetHostName.nilIfEmpty ?? live?.targetHostName?.nilIfEmpty
        ?? entry.targetHostName?.nilIfEmpty ?? dispatch?.targetHostName?.nilIfEmpty ?? host.displayName,
      targetHostId: request != nil
        ? request?.targetHostId : live?.targetHostId ?? entry.targetHostId ?? dispatch?.targetHostId,
      projectName: request?.projectName.nilIfEmpty ?? live?.projectName?.nilIfEmpty
        ?? entry.projectName?.nilIfEmpty ?? dispatch?.projectName ?? "",
      projectPath: request?.projectPath.nilIfEmpty ?? live?.projectPath?.nilIfEmpty
        ?? entry.projectPath?.nilIfEmpty ?? "",
      workspace: request?.workspace ?? live?.workspace ?? entry.workspace ?? false,
      status: state.status,
      routingReason: Self.reason(
        live?.routingReason ?? entry.routingReason, reassignedFrom: live?.reassignedFrom ?? entry.reassignedFrom),
      sessionId: request?.sessionId?.nilIfEmpty ?? entry.botSessionId?.nilIfEmpty,
      failure: state.status.isTerminal && state.status != .delivered
        ? reasons.lazy.compactMap { BotJobWords.failure($0.text, worded: $0.worded) }.first : nil,
      reassignedTo: live?.reassignedTo ?? entry.reassignedTo,
      level: request.flatMap { BotWorkApprovalRouting.executionLevel(agentId: $0.agentId, request: $0) },
      summary: state.status == .delivered && BotJobEnding(summary) == nil ? summary : nil,
      deliverables: PersonalAgentHelpers.resolveDeliverables(
        authoritative: live?.deliverables, fallback: entry.deliverables
      ).shown,
      request: request,
      needsPrompt: PersonalAgentHelpers.reassignNeedsPrompt(handoff: live, request: request)
    )
  }

  /// The handed-off job a result belongs to. Its receipt may be further up than the thread is read.
  init(result: FromHandoff, model: SessionModel) {
    let receipt = model.entries.reversed().lazy.compactMap { entry -> BotHandoffEntry? in
      if case .botHandoff(let handoff) = entry, handoff.handoffId == result.id { handoff } else { nil }
    }.first
    var entry =
      receipt
      ?? BotHandoffEntry(
        id: result.id, handoffId: result.id, botId: result.botId, botName: result.name, botHandle: "",
        title: result.title)
    entry.status = result.status == .failed ? .failed : .completed
    entry.summary = result.result
    self.init(handoff: entry, model: model)
  }

  private static func reason(_ reason: String?, reassignedFrom: BotReassignRef?) -> String? {
    let reason = reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    // The computer's own words for a job the user reassigned.
    if reason == "Reassigned by user." || (reason.isEmpty && reassignedFrom != nil) {
      return String(localized: "Reassigned by you", table: "Yuyu")
    }
    return reason.nilIfEmpty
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

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var selection: Selection?
  @State private var rememberRule = false
  /// The computer asked for new instructions, though the job did not say they were lost.
  @State private var askedForPrompt = false
  @State private var recoveryPrompt = ""
  @State private var submitting = false
  @State private var failure: String?

  init(host: HostModel, job: BotRoutingReceiptCard.JobPresentation, selection: Selection? = nil) {
    self.host = host
    self.job = job
    _selection = State(initialValue: selection)
  }

  private var originatingBot: BotView? {
    host.bot(job.originatingBotId) ?? host.personalBot
  }

  private var assistantName: String {
    originatingBot?.name ?? String(localized: "Personal Assistant", table: "Yuyu")
  }

  /// Who has the job now, which cannot be picked again.
  private var current: Selection {
    if job.handedOff, let botId = job.toBotId { .bot(botId) } else { .selfWork }
  }

  private var candidates: [BotView] {
    PersonalAgentHelpers.reassignCandidates(
      from: HomeBotOrder.bots(on: host),
      originatingBotId: job.originatingBotId,
      currentTargetBotId: job.toBotId
    )
  }

  private var needsPrompt: Bool { job.needsPrompt || askedForPrompt }

  private var trimmedPrompt: String {
    recoveryPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var canSubmit: Bool {
    let picked: BotView? =
      switch selection {
      case .bot(let botId): host.bot(botId)
      case .selfWork: originatingBot
      case nil: nil
      }
    return canPick(picked) && (!needsPrompt || !trimmedPrompt.isEmpty)
  }

  /// Anyone but who has the job now or is paused, while the computer is there to ask.
  private func canPick(_ bot: BotView?) -> Bool {
    guard let bot else { return false }
    return PersonalAgentHelpers.canSelectReassignCandidate(
      bot, currentTargetBotId: job.handedOff ? job.toBotId : originatingBot?.id,
      hostOnline: host.state.isConnected, busy: submitting)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(alignment: .leading, spacing: 10) {
            intro
              .font(Typography.scaled(14.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
              .fixedSize(horizontal: false, vertical: true)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 16)

            if !host.state.isConnected {
              Banner(tone: .warn, icon: .wifiOff) {
                Text("\(host.displayName) is offline. Reassign once it reconnects.", tableName: "Yuyu")
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            if let failure {
              Banner(tone: .bad, icon: .alertCircle) {
                Text(verbatim: failure).fixedSize(horizontal: false, vertical: true)
              }
            }
          }
          .formBareRow()
        }

        if needsPrompt {
          Section {
            TextField(
              String(localized: "Describe the task to hand off", table: "Yuyu"),
              text: $recoveryPrompt,
              axis: .vertical
            )
            .lineLimit(3...6)
          } header: {
            Text("Task instructions", tableName: "Yuyu")
          } footer: {
            FormFootnoteMark {
              Text(
                "The original task instructions are no longer available. Describe what to do to reassign.",
                tableName: "Yuyu"
              )
            }
          }
        }

        Section {
          if candidates.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
              Text("No other Bots yet", tableName: "Yuyu")
                .font(Typography.scaled(14.5, .medium, relativeTo: .callout))
                .foregroundStyle(Palette.ink)
              Text(
                "Create another Bot when you want your Personal Assistant to hand off specialized tasks.",
                tableName: "Yuyu"
              )
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 4)
          } else {
            ForEach(candidates) { bot in
              row(.bot(bot.id), bot: bot, title: bot.name, subtitle: candidateSubtitle(bot))
            }
          }
          row(
            .selfWork,
            bot: originatingBot,
            title: String(localized: "Let \(assistantName) handle it directly", table: "Yuyu"),
            subtitle: String(localized: "Starts a fresh session and brings the result back here", table: "Yuyu")
          )
        }

        Section {
          Toggle(isOn: $rememberRule) {
            Text("Route similar jobs this way next time", tableName: "Yuyu")
              .font(Typography.scaled(15, relativeTo: .callout))
          }
        }
      }
      .deskForm()
      .navigationTitle(Text("Reassign this job", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", image: .close) { dismiss() }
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
                .foregroundStyle(canSubmit ? Palette.primaryInk : Palette.faint)
            }
          }
          .disabled(!canSubmit)
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private var intro: Text {
    job.status.isTerminal
      ? Text("Pick who should handle “\(job.title)” instead.", tableName: "Yuyu")
      : Text(
        "Pick who should handle “\(job.title)” instead. Active work on the previous pick only stops once the new one starts.",
        tableName: "Yuyu")
  }

  private func row(_ choice: Selection, bot: BotView?, title: String, subtitle: String?) -> some View {
    let isPicked = selection == choice
    let isCurrent = current == choice
    let paused = bot?.paused == true
    return Button {
      selection = choice
    } label: {
      HStack(spacing: 11) {
        if let bot {
          BotAvatarView(
            avatar: bot.avatar,
            size: 36,
            host: host,
            botId: bot.id,
            fallbackName: bot.name,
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
            Text(verbatim: title)
              .font(Typography.scaled(15, .semibold, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
              .lineLimit(2)
              .multilineTextAlignment(.leading)
            if isCurrent {
              tag(Text("Current", tableName: "Yuyu"), ink: Palette.ink3, ground: Palette.subtle)
            }
            if paused {
              tag(Text("Paused", tableName: "Yuyu"), ink: Palette.warning, ground: Palette.warningTint)
            }
          }
          if let subtitle, !subtitle.isEmpty {
            Text(verbatim: subtitle)
              .font(Typography.scaled(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .lineLimit(2)
              .multilineTextAlignment(.leading)
          }
        }
        Spacer(minLength: 6)
        if isPicked {
          Image(icon: .check)
            .font(Typography.icon(15, .semibold))
            .foregroundStyle(Palette.control)
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!canPick(bot))
    .accessibilityAddTraits(isPicked ? .isSelected : [])
  }

  private func tag(_ text: Text, ink: Color, ground: Color) -> some View {
    text
      .font(Typography.scaled(10.5, .medium, relativeTo: .caption2))
      .foregroundStyle(ink)
      .padding(.horizontal, 6)
      .padding(.vertical, 1.5)
      .background(ground, in: Capsule())
      .fixedSize()
  }

  private func candidateSubtitle(_ bot: BotView) -> String? {
    if let specs = bot.routing?.specialties, !specs.isEmpty {
      return specs.prefix(3).joined(separator: " · ")
    }
    return bot.description.nilIfEmpty
  }

  private func submit() {
    guard let selection, canSubmit else { return }
    submitting = true
    failure = nil
    let target: BotReassignTarget
    let name: String
    switch selection {
    case .bot(let botId):
      target = .bot(botId: botId)
      name = host.bot(botId)?.name ?? botId
    case .selfWork:
      target = .selfWork()
      name = assistantName
    }
    let params = BotReassignParams(
      requestId: job.handoffId == nil ? job.requestId : nil,
      handoffId: job.handoffId,
      target: target,
      prompt: needsPrompt ? trimmedPrompt : nil,
      rememberRule: rememberRule
    )
    Task {
      defer { submitting = false }
      do {
        let result = try await host.reassignBotWork(params)
        switch PersonalAgentHelpers.classifyReassignResult(result) {
        case .succeeded:
          confirm(result, name: name)
          dismiss()
        case .needsPrompt:
          askedForPrompt = true
        case .noOpFailed:
          failure = String(localized: "Couldn’t reassign this task. Try again.", table: "Yuyu")
        }
      } catch {
        failure = host.botWords(for: error)
      }
    }
  }

  /// Says where the job went, with Undo to give it back to who had it.
  private func confirm(_ result: BotReassignResult, name: String) {
    let app = app
    let message =
      result.rememberedMemoryId == nil
      ? String(localized: "Reassigned to \(name)", table: "Yuyu")
      : String(localized: "Reassigned to \(name) and remembered for similar tasks", table: "Yuyu")
    let previous: BotReassignTarget =
      switch current {
      case .bot(let botId): .bot(botId: botId)
      case .selfWork:
        .selfWork(
          hostId: .some(job.workspace ? nil : job.targetHostId),
          projectPath: .some(job.workspace ? nil : job.projectPath.nilIfEmpty))
      }
    guard let undo = PersonalAgentHelpers.undoReassignParams(result, previous: previous) else {
      app.toast = Toast(message: message, action: String(localized: "OK")) {}
      return
    }
    let host = host
    let owner = job.originatingBotId
    app.toast = Toast(message: message, action: nil) {
      Task {
        app.toast = Toast(
          message: await Self.undo(undo, rememberedId: result.rememberedMemoryId, owner: owner, on: host),
          action: String(localized: "OK")
        ) {}
      }
    }
  }

  /// Gives the job back and forgets the rule this reassignment left; returns what to tell the user.
  private static func undo(
    _ params: BotReassignParams, rememberedId: String?, owner: String, on host: HostModel
  ) async -> String {
    let failed = String(
      localized: "Could not undo reassignment — the current job was kept running.", table: "Yuyu")
    do {
      let result = try await host.reassignBotWork(params)
      guard PersonalAgentHelpers.classifyReassignResult(result) == .succeeded else { return failed }
      if let rememberedId {
        try? await host.client.removeMemory(.bot(owner), id: rememberedId)
      }
      return String(localized: "Restored previous assignment.", table: "Yuyu")
    } catch {
      guard let error = error as? HostRequestError else { return host.words(for: error) ?? failed }
      if let refusal = BotRefusal(error) { return refusal.words }
      // Without an answer nobody knows whether the job went back.
      return ["offline", "host_restarted", "timeout"].contains(error.code)
        ? host.words(for: error) ?? failed : failed
    }
  }
}

// MARK: - Switch Computer Sheet (Offline Waiting Receipt)

private struct BotSwitchComputerSheet: View {
  let host: HostModel
  let job: BotRoutingReceiptCard.JobPresentation

  @Environment(\.dismiss) private var dismiss
  @State private var movingTo: BotHostTarget.ID?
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
            .formBareRow()
          }
        }
        Section {
          if targets.isEmpty {
            Text("No other online computers", tableName: "Yuyu")
              .foregroundStyle(Palette.ink3)
          } else {
            ForEach(targets) { target in
              Button {
                move(to: target)
              } label: {
                HStack(spacing: 10) {
                  Image(icon: .computer).font(Typography.icon(16)).foregroundStyle(Palette.ink2)
                  Text(verbatim: target.name)
                    .font(Typography.scaled(15, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                  Spacer()
                  if movingTo == target.id { ProgressView().controlSize(.small) }
                }
              }
              .disabled(movingTo != nil)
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
          Button("Cancel", image: .close) { dismiss() }
        }
      }
    }
    .presentationDetents([.medium])
    .presentationDragIndicator(.visible)
    .task {
      if host.botTargets.isEmpty { await host.refreshBotTargets() }
    }
  }

  private func move(to target: BotHostTarget) {
    guard let reqId = job.requestId else { return }
    movingTo = target.id
    failure = nil
    Task {
      defer { movingTo = nil }
      do {
        _ = try await host.moveBotRequest(requestId: reqId, hostId: target.hostId)
        dismiss()
      } catch {
        failure = host.botWords(for: error)
      }
    }
  }
}

// MARK: - What a Job Handed Back

/// Which of a job's results can be reached now: they are on the Bot's computer or, where the job
/// ran on another one, there.
private struct DeliverableSource {
  let host: HostModel
  let app: AppModel

  /// The other computer an item is on; nil on the Bot's own.
  func otherHostId(_ hostId: String?) -> String? {
    PersonalAgentHelpers.normalizedDeliverableSourceHostId(hostId, localHostId: host.id)
  }

  /// An artifact on another computer comes through the Bot's, so both have to be online.
  func hasArtifact(on hostId: String?) -> Bool {
    guard host.state.isConnected else { return false }
    guard let id = otherHostId(hostId) else { return true }
    return host.botTargets.first { $0.hostId == id }?.online ?? app.host(id)?.state.isConnected ?? true
  }

  /// The computer to read a workspace file from; nil while this device does not reach it. Unlike an
  /// artifact, a file does not come through the Bot's computer.
  func fileHost(_ hostId: String?) -> HostModel? {
    let owner: HostModel? = if let id = otherHostId(hostId) { app.host(id) } else { host }
    return owner?.state.isConnected == true ? owner : nil
  }

  func reaches(_ item: BotDeliverable) -> Bool {
    switch item {
    case .artifact(_, _, _, _, let hostId, _): hasArtifact(on: hostId)
    case .file(_, _, _, _, let hostId): fileHost(hostId) != nil
    case .codeChange, .other: false
    }
  }
}

/// The chat a job's work runs in, where this device has its computer.
private func workChat(_ sessionId: String?, on targetHostId: String?, of host: HostModel, app: AppModel) -> SessionRef?
{
  guard let sessionId = sessionId?.nilIfEmpty else { return nil }
  let target: HostModel? = if let targetHostId, targetHostId != host.id { app.host(targetHostId) } else { host }
  return target.map { SessionRef(hostId: $0.id, sessionId: sessionId) }
}

/// A job's artifacts, files and code changes, each opening its viewer.
private struct DeliverableList: View {
  let items: [BotDeliverable]
  /// The Bot whose workspace the files are in.
  let ownerBotId: String
  let model: SessionModel

  private struct FilePreview: Identifiable {
    let host: HostModel
    let bot: BotView
    let entry: BotWorkspaceEntry
    var id: String { entry.path }
  }

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @State private var preview: FilePreview?

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
    VStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
        if index > 0 {
          Rectangle().fill(Palette.lineSubtle).frame(height: 0.5).padding(.leading, 49)
        }
        row(item)
      }
    }
    .background(Palette.subtle, in: shape)
    .overlay { shape.strokeBorder(Palette.line, lineWidth: 0.5) }
    .sheet(item: $preview) { preview in
      NavigationStack {
        BotSpaceFilePreview(host: preview.host, bot: preview.bot, entry: preview.entry)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("Close", image: .close) { self.preview = nil }
            }
          }
      }
    }
  }

  @ViewBuilder
  private func row(_ item: BotDeliverable) -> some View {
    let source = DeliverableSource(host: model.host, app: app)
    switch item {
    case .artifact(let artifactId, let version, let title, let type, let hostId, _):
      let offline = !source.hasArtifact(on: hostId)
      row(
        icon: type.icon, ink: offline ? Palette.ink3 : Palette.primaryInk, name: title.nilIfEmpty ?? artifactId,
        facts: "\(type.label) · v\(version)", offline: offline
      ) {
        let context = DeliverableArtifactContext(
          sourceHostId: source.otherHostId(hostId),
          sessionId: model.id,
          assistantBotId: model.session?.bot?.botId ?? model.host.personalBotId ?? ownerBotId,
          title: title,
          version: version,
          kind: type.artifactKind
        )
        app.open(.artifact(hostId: model.host.id, id: artifactId, sheet: nil, place: nil, deliverable: context))
      }

    case .file(let name, let relativePath, let bytes, _, let hostId):
      let owner = model.host.bot(ownerBotId)
      let fileHost = source.fileHost(hostId)
      row(
        icon: FileKind.icon(name), ink: fileHost == nil ? Palette.ink3 : Palette.ink2, name: name,
        facts: bytes > 0 ? bytes.formatted(.byteCount(style: .file)) : nil, offline: fileHost == nil
      ) {
        guard let owner, let fileHost else { return }
        preview = FilePreview(
          host: fileHost, bot: owner,
          entry: BotWorkspaceEntry(name: name, path: relativePath, kind: .file, size: bytes))
      }
      .disabled(owner == nil || fileHost == nil)

    case .codeChange(let requestId):
      let request = model.host.botRequests.first { $0.id == requestId }
      let chat = workChat(request?.sessionId, on: request?.targetHostId, of: model.host, app: app)
      row(
        icon: .pr, ink: Palette.primaryInk, name: String(localized: "Code changes", table: "Yuyu"),
        facts: request?.projectName.nilIfEmpty, offline: false
      ) {
        if let chat { app.open(chat, regular: splitCanDockColumns) }
      }
      .disabled(chat == nil)

    case .other:
      EmptyView()
    }
  }

  private func row(
    icon: ImageResource, ink: Color, name: String, facts: String?, offline: Bool, open: @escaping () -> Void
  ) -> some View {
    Button(action: open) {
      HStack(spacing: 10) {
        Image(icon: icon)
          .font(Typography.icon(17))
          .foregroundStyle(ink)
          .frame(width: 28, height: 28)
          .background(Palette.card, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        VStack(alignment: .leading, spacing: 1.5) {
          Text(verbatim: name)
            .font(Typography.scaled(14, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .truncationMode(.middle)
          if facts != nil || offline {
            HStack(spacing: 5) {
              if let facts {
                Text(verbatim: facts).foregroundStyle(Palette.ink3)
              }
              if offline {
                Text("Source computer offline", tableName: "Yuyu").foregroundStyle(Palette.warning)
              }
            }
            .font(Typography.scaled(12, relativeTo: .caption))
          }
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(icon: .chevronRight)
          .font(Typography.icon(12))
          .foregroundStyle(Palette.faint)
      }
      .padding(.horizontal, 11)
      .padding(.vertical, 7)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
  }
}

private enum FileKind {
  static func icon(_ name: String) -> ImageResource {
    switch (name as NSString).pathExtension.lowercased() {
    case "pdf": .pdf
    case "png", "jpg", "jpeg", "webp", "heic", "gif": .image
    default: .file
    }
  }
}

private extension BotDeliverable.ArtifactType {
  var icon: ImageResource {
    switch self {
    case .document: .doc
    case .sheet: .table
    case .slides: .slides
    case .canvas: .board
    case .page, .other: .web
    }
  }

  var label: String {
    switch self {
    case .document: String(localized: "Document", table: "Yuyu")
    case .sheet: String(localized: "Spreadsheet", table: "Yuyu")
    case .slides: String(localized: "Slides", table: "Yuyu")
    case .canvas: String(localized: "Canvas", table: "Yuyu")
    case .page, .other: String(localized: "Page", table: "Yuyu")
    }
  }
}

private extension [BotDeliverable] {
  /// Those this version can show.
  var shown: [BotDeliverable] {
    filter { if case .other = $0 { false } else { true } }
  }
}

// MARK: - Result Card

struct BotDeliverableCard: View {
  struct DataModel {
    let entryId: String
    let botId: String
    var requestId: String?
    var handoffId: String?
    var fromBotId: String?
    var fromBotName: String?
    var fromBotAvatar: BotAvatar?
    let title: String
    /// What it said, in Markdown; nil when it left no words of its own.
    var summary: String?
    /// The words the user can send on as they are, which the summary then leaves out.
    var reply: (label: String?, text: String)?
    var tookMs: Double?
    var status = BotRequestStatus.delivered
    /// Why it did not finish.
    var failure: String?
    let deliverables: [BotDeliverable]
    var loading = false
    /// The job, to hand it to someone else when it did not finish.
    var job: BotRoutingReceiptCard.JobPresentation?
  }

  let data: DataModel
  let model: SessionModel

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var copied = false
  @State private var sendBackOpen = false
  @State private var reassigning: BotRoutingReceiptCard.JobPresentation?
  @State private var retrying = false
  @State private var actionError: String?

  init(entry: BotDeliverablesEntry, model: SessionModel) {
    let words = Self.words(entry.summary, failure: entry.failed ? BotJobWords.failure(entry.error) : nil)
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
      summary: words.summary,
      tookMs: entry.tookMs,
      status: entry.failed ? .failed : .delivered,
      failure: words.failure,
      deliverables: entry.deliverables.shown,
      loading: entry.loading
    )
  }

  init(delivery entry: BotDeliveryEntry, model: SessionModel) {
    let failed = entry.error?.nilIfEmpty != nil
    let words = Self.words(entry.delivery.summary, failure: BotJobWords.failure(entry.error))
    self.model = model
    self.data = DataModel(
      entryId: entry.id,
      botId: entry.botId,
      requestId: entry.requestId,
      fromBotId: entry.fromBotId,
      fromBotName: entry.fromBotName,
      title: entry.title.isEmpty ? entry.projectName : entry.title,
      summary: words.summary,
      tookMs: entry.tookMs,
      status: failed ? .failed : .delivered,
      failure: words.failure,
      deliverables: (entry.deliverables ?? []).shown
    )
  }

  init(handoff: FromHandoff, entryId: String, model: SessionModel) {
    let files = handoff.files?.map {
      BotDeliverable.file(name: $0.name, relativePath: $0.path, bytes: Int64($0.bytes), mimeType: nil, hostId: nil)
    }
    // The result only knows that it failed; the job behind it says whether it expired or was stopped.
    let job =
      handoff.status == .failed ? BotRoutingReceiptCard.JobPresentation(result: handoff, model: model) : nil
    let reply = job == nil ? handoff.replySuggestion : nil
    let replyText = reply.flatMap { MarkdownBlock.plainText($0.text).nilIfEmpty }
    let words = Self.words(
      replyText == nil ? handoff.result : reply?.rest ?? handoff.result, failure: job?.failure)
    self.model = model
    self.data = DataModel(
      entryId: entryId,
      botId: model.session?.bot?.botId ?? handoff.botId,
      requestId: handoff.requestId,
      handoffId: handoff.id,
      fromBotId: handoff.botId,
      fromBotName: handoff.name,
      fromBotAvatar: handoff.avatar,
      title: handoff.title,
      summary: words.summary,
      reply: replyText.map { (reply?.label?.nilIfEmpty, $0) },
      tookMs: handoff.tookMs > 0 ? handoff.tookMs : nil,
      status: job.map { $0.status == .delivered ? .failed : $0.status } ?? .delivered,
      failure: words.failure,
      deliverables: PersonalAgentHelpers.resolveDeliverables(
        authoritative: handoff.deliverables, fallback: files
      ).shown,
      job: job
    )
  }

  /// What the Bot said and why it did not finish, each only once. A result without words of the
  /// Bot's own is a sentence the computer wrote about how the job ended, which the card says itself.
  static func words(_ result: String?, failure: String?) -> (summary: String?, failure: String?) {
    let result = result?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
    let own = result.flatMap { BotJobWords.failure($0) == $0 ? $0 : nil }
    return (own, failure == own ? nil : failure)
  }

  private var finished: Bool { data.status == .delivered }

  private var isEmpty: Bool { data.summary == nil && data.reply == nil && data.deliverables.isEmpty }

  private var isHighlighted: Bool {
    model.highlightedEntryId == data.entryId
  }

  private var ownerBotId: String { data.fromBotId ?? data.botId }

  private var sender: BotView? { model.host.bot(ownerBotId) ?? model.host.bot(data.botId) }

  private var senderName: String {
    data.fromBotName?.nilIfEmpty ?? sender?.name ?? String(localized: "Bot")
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    let border =
      if isHighlighted {
        Palette.control
      } else if data.status == .failed {
        Palette.dangerBorder
      } else {
        Palette.line
      }

    VStack(alignment: .leading, spacing: 11) {
      if data.loading {
        loadingSkeleton
      } else {
        header

        if !data.title.isEmpty {
          Text(verbatim: data.title)
            .font(Typography.scaled(15, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
        }

        if let failure = data.failure {
          Text(verbatim: failure)
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(data.status == .failed ? Palette.danger : Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
        }

        if let summary = data.summary {
          VStack(alignment: .leading, spacing: 6) {
            MarkdownText(
              markdown: summary, font: .system(size: 14.5), projectPath: model.folder, selectsText: false
            )
            .foregroundStyle(Palette.prose)
            .fixedSize(horizontal: false, vertical: true)
            if data.reply == nil { copyButton(summary) }
          }
        } else if finished && isEmpty {
          Text("It left no result.")
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
        }

        if !data.deliverables.isEmpty {
          DeliverableList(items: data.deliverables, ownerBotId: ownerBotId, model: model)
        }

        if let reply = data.reply {
          replyBlock(reply.text, label: reply.label)
        }

        if finished {
          finishedActions
        } else {
          unfinishedActions
        }
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.card, in: shape)
    .overlay {
      shape.strokeBorder(border, lineWidth: isHighlighted ? 1.8 : 0.7)
    }
    .shadow(
      color: isHighlighted ? Palette.control.opacity(0.14) : .black.opacity(0.03), radius: isHighlighted ? 10 : 5, y: 2
    )
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: isHighlighted)
    .task(id: copied) {
      guard copied else { return }
      try? await Task.sleep(for: .seconds(1.8))
      if !Task.isCancelled { copied = false }
    }
    .sheet(isPresented: $sendBackOpen) {
      BotSendBackSheet(
        host: model.host,
        sessionId: model.id,
        botId: ownerBotId,
        title: data.title,
        deliverables: data.deliverables,
        summary: data.summary,
        reply: data.reply?.text
      )
    }
    .sheet(item: $reassigning) { job in
      BotReassignSheet(host: model.host, job: job)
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

  private var header: some View {
    HStack(spacing: 8) {
      BotAvatarView(
        avatar: data.fromBotAvatar ?? sender?.avatar ?? .preset(preset: .fox, palette: .fox),
        size: 26,
        host: model.host,
        botId: ownerBotId,
        fallbackName: senderName,
        ground: Palette.card,
        showStatusDot: false
      )
      VStack(alignment: .leading, spacing: 1) {
        if finished {
          Text("\(senderName) returned", tableName: "Yuyu")
            .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
            .foregroundStyle(Palette.ink)
        } else {
          HStack(spacing: 5) {
            Text(verbatim: senderName)
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
            if let words = jobStateWords(data.status) {
              Text(verbatim: words)
                .font(Typography.scaled(13, .medium, relativeTo: .footnote))
                .foregroundStyle(data.status == .failed ? Palette.dangerStrong : Palette.ink3)
                .layoutPriority(1)
            }
          }
        }
        if let ms = data.tookMs, ms >= 1000 {
          Text("took \(Elapsed.text(ms / 1000))")
            .font(Typography.scaled(11.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
        }
      }
      .lineLimit(1)
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
  }

  private func copyButton(_ summary: String) -> some View {
    Button {
      copy(MarkdownBlock.plainText(summary))
    } label: {
      HStack(spacing: 4) {
        Image(icon: copied ? .check : .copy).font(Typography.icon(12, .semibold))
        if copied {
          Text("Copied")
        } else {
          Text("Copy summary", tableName: "Yuyu")
        }
      }
    }
    .buttonStyle(CardLinkStyle(ink: copied ? Palette.success : Palette.primaryInk))
  }

  /// The words to send on, apart from the answer, with whom they are for.
  private func replyBlock(_ words: String, label: String?) -> some View {
    HStack(alignment: .top, spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        if let label {
          Text(verbatim: label)
            .font(Typography.scaled(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
        }
        Text(verbatim: words)
          .font(Typography.scaled(13.5, relativeTo: .footnote))
          .foregroundStyle(Palette.ink2)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      Button {
        copy(words)
      } label: {
        Image(icon: copied ? .check : .copy).font(Typography.icon(15))
      }
      .buttonStyle(CardLinkStyle(ink: copied ? Palette.success : Palette.ink3))
      .accessibilityLabel(copied ? Text("Copied") : Text("Copy reply", tableName: "Yuyu"))
    }
    .padding(.leading, 11)
    .overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 2) }
  }

  private func copy(_ words: String) {
    UIPasteboard.general.string = words
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    copied = true
  }

  private var finishedActions: some View {
    AnswerPairLayout {
      reviseButton
      if !isEmpty { sendBackButton }
    }
    .padding(.top, 2)
  }

  @ViewBuilder
  private var unfinishedActions: some View {
    // Only work the assistant ran itself can be run again; a handed-off job goes to someone else.
    let retryId = data.handoffId == nil ? data.requestId?.nilIfEmpty : nil
    if retryId != nil || data.job?.canReassign == true {
      AnswerPairLayout {
        if let retryId {
          Button {
            retry(retryId)
          } label: {
            if retrying {
              ProgressView().controlSize(.mini)
            } else {
              Text("Try again", tableName: "Yuyu")
            }
          }
        }
        if let job = data.job, job.canReassign {
          Button {
            reassigning = job
          } label: {
            Text("Hand to another Bot", tableName: "Yuyu")
          }
        }
      }
      .buttonStyle(.secondary(.regular, fill: true))
      .disabled(!model.host.state.isConnected || retrying)
      .padding(.top, 2)
    }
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
        Text("Ask for changes", tableName: "Yuyu").lineLimit(1)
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

  private func retry(_ requestId: String) {
    retrying = true
    Task {
      defer { retrying = false }
      do {
        _ = try await model.host.retryBotRequest(requestId)
      } catch {
        actionError = model.host.botWords(for: error)
      }
    }
  }
}

// MARK: - Deliverable Artifact Context (for ArtifactViewer)

/// Extra context carried on `AppRoute.artifact` when opening an artifact from a Bot deliverable
/// card or completion push, enabling cross-project read-only loading and "Ask for changes".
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
  /// The words to send on, offered instead of the summary.
  var reply: String?

  private enum Choice {
    case files, pdf
  }

  private struct SharedFiles: Identifiable {
    let id = UUID()
    let urls: [URL]
  }

  /// An artifact and the computer it is on, nil for the Bot's own.
  private struct ArtifactRef {
    let id: String
    let version: Int
    let title: String
    let kind: ArtifactKind
    let hostId: String?
  }

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var exporting: Choice?
  @State private var sharing: SharedFiles?
  @State private var failure: String?

  private var source: DeliverableSource { DeliverableSource(host: host, app: app) }

  /// What can be sent as a file, wherever it is.
  private var files: [BotDeliverable] {
    deliverables.filter {
      switch $0 {
      case .artifact, .file: true
      case .codeChange, .other: false
      }
    }
  }

  private var plainSummary: String? {
    summary.map { MarkdownBlock.plainText($0) }?.nilIfEmpty
  }

  /// The first artifact to send as a PDF, unless Share files sends just that.
  private var pdf: ArtifactRef? {
    let reachable = files.filter { source.reaches($0) }
    for item in reachable {
      guard let artifact = artifact(item) else { continue }
      switch artifact.kind {
      case .web, .canvas:
        if reachable.count > 1 { return artifact }
      case .document, .slides, .sheet:
        // Another computer's cannot be printed through the Bot's.
        if artifact.hostId == nil { return artifact }
      }
    }
    return nil
  }

  var body: some View {
    let reachable = files.filter { source.reaches($0) }
    let summary = plainSummary
    NavigationStack {
      Form {
        if let notice = notice(allReachable: reachable.count == files.count) {
          Section {
            notice.formBareRow()
          }
        }

        Section {
          if !files.isEmpty {
            row(
              icon: .share, ink: Palette.primaryInk, title: Text("Share files…", tableName: "Yuyu"),
              detail: (reachable.isEmpty ? files : reachable).compactMap(fileName).formatted(.list(type: .and)),
              busy: exporting == .files
            ) {
              export(.files) { try await shareAll(reachable) }
            }
            .disabled(reachable.isEmpty || exporting != nil)
          }

          if let reply {
            row(
              icon: .copy, title: Text("Copy reply", tableName: "Yuyu"),
              detail: files.isEmpty ? reply : String(localized: "Paste this after sending the file", table: "Yuyu")
            ) {
              copy(reply, saying: String(localized: "Copied reply", table: "Yuyu"))
            }
          } else if let summary {
            row(icon: .copy, title: Text("Copy summary", tableName: "Yuyu"), detail: summary) {
              copy(summary, saying: String(localized: "Copied summary", table: "Yuyu"))
            }
          }

          if let pdf {
            row(
              icon: .pdf, title: Text("Send PDF only", tableName: "Yuyu"), detail: pdf.title + ".pdf",
              busy: exporting == .pdf
            ) {
              export(.pdf) { [try await printed(pdf)] }
            }
            .disabled(exporting != nil)
          }

          if files.isEmpty && summary == nil && reply == nil {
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
          Button("Close", image: .close) { dismiss() }
        }
      }
      .sheet(item: $sharing) { files in
        BotActivityShareSheet(items: files.urls)
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  /// What went wrong, or what cannot be sent now.
  private func notice(allReachable: Bool) -> Banner<Text>? {
    if let failure {
      return Banner(tone: .bad, icon: .alertCircle) { Text(verbatim: failure) }
    }
    if !files.isEmpty, !host.state.isConnected {
      return Banner(tone: .warn, icon: .wifiOff) {
        Text("Connect \(host.displayName) to export this deliverable.", tableName: "Yuyu")
      }
    }
    if !allReachable {
      return Banner(tone: .warn, icon: .wifiOff) {
        Text(
          "Some items are on another computer that is currently offline and can’t be exported right now.",
          tableName: "Yuyu"
        )
      }
    }
    return nil
  }

  private func copy(_ words: String, saying message: String) {
    UIPasteboard.general.string = words
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    app.toast = Toast(message: message, action: String(localized: "OK")) {}
    dismiss()
  }

  private func row(
    icon: ImageResource, ink: Color = Palette.ink2, title: Text, detail: String, busy: Bool = false,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 11) {
        Image(icon: icon)
          .font(Typography.icon(17))
          .foregroundStyle(ink)
          .frame(width: 28)
        VStack(alignment: .leading, spacing: 2) {
          title
            .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
          Text(verbatim: detail)
            .font(Typography.scaled(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if busy { ProgressView().controlSize(.small) }
      }
    }
  }

  private func artifact(_ item: BotDeliverable) -> ArtifactRef? {
    guard case .artifact(let id, let version, let title, let type, let hostId, _) = item else { return nil }
    return ArtifactRef(
      id: id, version: version, title: title.nilIfEmpty ?? id, kind: type.artifactKind,
      hostId: source.otherHostId(hostId))
  }

  private func fileName(_ item: BotDeliverable) -> String? {
    if case .file(let name, _, _, _, _) = item { return name }
    return artifact(item).map { $0.title + "." + format(of: $0.kind).fileExtension }
  }

  private func format(of kind: ArtifactKind) -> ArtifactExportFormat {
    switch kind {
    case .document: .word
    case .slides: .powerPoint
    case .sheet: .excel
    case .web, .canvas: .pdf
    }
  }

  // MARK: Files to share

  private func export(_ choice: Choice, _ files: @escaping () async throws -> [URL]) {
    exporting = choice
    failure = nil
    Task {
      defer { exporting = nil }
      do {
        sharing = SharedFiles(urls: try await files())
      } catch {
        failure =
          host.botWords(for: error) ?? String(localized: "Couldn’t prepare file for sharing", table: "Yuyu")
      }
    }
  }

  private func shareAll(_ items: [BotDeliverable]) async throws -> [URL] {
    var urls: [URL] = []
    for item in items {
      if let artifact = artifact(item) {
        urls.append(try await exported(artifact))
      } else if case .file(let name, let relativePath, _, _, let hostId) = item {
        guard let fileHost = source.fileHost(hostId) else { throw ArtifactFiles.failure }
        urls.append(try await downloaded(name: name, relativePath: relativePath, from: fileHost))
      }
    }
    return urls
  }

  private func exported(_ artifact: ArtifactRef) async throws -> URL {
    let format = format(of: artifact.kind)
    guard format != .pdf else { return try await printed(artifact) }
    let scope = scope(of: artifact)
    let file = try await host.client.exportTypedArtifact(
      artifact.id, version: artifact.version, kind: artifact.kind, format: format, title: artifact.title,
      hostId: scope.hostId, sessionId: scope.sessionId)
    return try ArtifactFiles.write(file.data, title: file.title, ext: file.fileExtension)
  }

  private func printed(_ artifact: ArtifactRef) async throws -> URL {
    let data: Data
    switch artifact.kind {
    case .document, .slides, .sheet:
      data = try await host.client.printArtifactPdf(artifact.id, version: artifact.version)
    case .web, .canvas:
      let scope = scope(of: artifact)
      data = try await ArtifactPDF(
        client: host.client, id: artifact.id, version: artifact.version, title: artifact.title,
        hostId: scope.hostId, sessionId: scope.sessionId
      ).renderData()
    }
    return try ArtifactFiles.write(data, title: artifact.title, ext: "pdf")
  }

  private func scope(of artifact: ArtifactRef) -> PersonalAgentHelpers.DeliverableRPCScope {
    PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: host.supportsPersonalAgent, sourceHostId: artifact.hostId, sessionId: sessionId,
      localHostId: host.id)
  }

  private func downloaded(name: String, relativePath: String, from fileHost: HostModel) async throws -> URL {
    let file = try await fileHost.botWorkspaceRead(botId, path: relativePath)
    if let folder = file.workspacePath?.nilIfEmpty {
      // The file itself: the preview is cut at 512 KB and reads other encodings as UTF-8.
      return try await fileHost.client.downloadFileToTemp(path: relativePath, projectPath: folder).url
    }
    guard !file.binary, !file.truncated else { throw ArtifactFiles.failure }
    let name = name.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
    let folder = FileManager.default.temporaryDirectory.appending(
      path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: name.nilIfEmpty ?? "file")
    try Data(file.content.utf8).write(to: url, options: .atomic)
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

/// Two answers in equal halves while each fits its half, otherwise one under the other with the
/// last, the main one, on top.
struct AnswerPairLayout: Layout {
  private static let spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let widest = subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
    let count = CGFloat(subviews.count)
    let width = proposal.width ?? widest * count + Self.spacing * max(0, count - 1)
    let heights = answerHeights(width: width, subviews)
    guard halfWidth(of: width, subviews) == nil else {
      return CGSize(width: width, height: heights.max() ?? 0)
    }
    return CGSize(width: width, height: heights.reduce(0, +) + Self.spacing * max(0, count - 1))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let heights = answerHeights(width: bounds.width, subviews)
    if let half = halfWidth(of: bounds.width, subviews) {
      for (index, view) in subviews.enumerated() {
        view.place(
          at: CGPoint(x: bounds.minX + CGFloat(index) * (half + Self.spacing), y: bounds.minY),
          proposal: ProposedViewSize(width: half, height: bounds.height))
      }
    } else {
      var top = bounds.minY
      for (view, height) in zip(subviews, heights).reversed() {
        view.place(
          at: CGPoint(x: bounds.minX, y: top), proposal: ProposedViewSize(width: bounds.width, height: height))
        top += height + Self.spacing
      }
    }
  }

  /// The width of each half, or nil when an answer needs more.
  private func halfWidth(of width: CGFloat, _ subviews: Subviews) -> CGFloat? {
    let count = CGFloat(max(1, subviews.count))
    let half = (width - Self.spacing * (count - 1)) / count
    return subviews.allSatisfy { $0.sizeThatFits(.unspecified).width <= half } ? half : nil
  }

  private func answerHeights(width: CGFloat, _ subviews: Subviews) -> [CGFloat] {
    let column = halfWidth(of: width, subviews) ?? width
    return subviews.map { $0.sizeThatFits(ProposedViewSize(width: column, height: nil)).height }
  }
}
