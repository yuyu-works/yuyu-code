import ImageIO
import OSLog
import PhotosUI
import SwiftUI
import YuyuKit

/// Reporting a problem from this iPhone: a local interruption summary or an ordinary report,
/// optional attachments, then a review for submission or local export.
struct PhoneReportPage: View {
  struct ScreenshotItem: Identifiable {
    let id = UUID()
    let image: SanitizedImage
    let thumb: UIImage?
  }

  private static let maxScreenshots = 4

  private let fromNotice: Bool
  private let notes: ReportNotes
  private var owner: PairingAccount { notes.owner }
  private let store = CrashReports.shared.store
  @State private var draftID: String?
  @State private var lastID: String?
  @State private var revision = 0
  @State private var visible = false
  @Environment(AppModel.self) private var app
  @State private var text = ""
  /// The draft a computer wrote, and who wrote it on which computer, while it stands unedited.
  @State private var draft: (text: String, agent: String?, host: String)?
  @State private var redrafting = false
  /// The computers asked for a draft, each once.
  @State private var asked: Set<String> = []
  @State private var withLog = true
  @State private var withCrash = false
  @State private var withMetrics = true
  @State private var computers: Set<String> = []
  @State private var computerRange: ReportRange = .today
  @State private var pickedItems: [PhotosPickerItem] = []
  @State private var screenshots: [ScreenshotItem] = []
  @State private var packing = false
  @State private var assistantPreview: URL?
  @State private var assistantConsent = false
  @State private var checkManualFeedback = false
  private var checkFeedback: Bool {
    draftID == nil ? checkManualFeedback : bundle?.review.needsFeedbackCheck == true
  }
  /// What goes once packed, for the user to look over.
  @State private var bundle: PhoneBundle?
  @State private var packed: [(host: HostModel, report: DeviceReport)] = []
  @State private var submission = PhoneReportSubmissionTracker()
  @State private var sentComputers: [PhoneReportSubmissionTracker.SubmittedComputer] = []
  @State private var previewing: ReportFilePreviewItem?
  @State private var sending = false
  @State private var sent: String?
  @State private var failure: String?

  init(noticeID: String?, notes: ReportNotes) {
    self.notes = notes
    fromNotice = noticeID != nil
    let initial = noticeID ?? CrashReports.shared.store.draft?.id
    _draftID = State(initialValue: initial)
    _withLog = State(initialValue: initial == nil)
    _withMetrics = State(initialValue: initial == nil)
  }

  private var local: CrashReportStore.Draft? { draftID.flatMap { store.draft(id: $0) } }
  private var crashes: [URL] { local?.diagnostics ?? store.manualFiles }
  private var current: Bool { notes.isCurrent && owner === app.account.pairingAccount }
  private var canSend: Bool {
    #if DEBUG
      if YouGallery.interrupted { return false }
    #endif
    return current && app.account.isSignedIn && !app.localMode && app.instancePolicy.allowsProblemReportUpload
      && !app.lock.locked
  }
  private var ready: Bool {
    local != nil || (draftID == nil && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }
  @State private var metrics = MetricReports.shared.files
  private var online: [HostModel] { app.hosts.filter(\.state.isConnected) }
  private var device: String { UIDevice.current.model }
  private var hasSelectedComputers: Bool { online.contains { computers.contains($0.id) } }

  var body: some View {
    Form {
      if let sent {
        done(sent)
      } else if let bundle {
        review(bundle)
      } else {
        form
      }
    }
    .disabled(packing)
    .formPage(Text("Report a problem"))
    // The look-over replaces the form on this same page, so the system's back button and swipe would
    // leave the page and drop what was written. Back goes to the form instead.
    .navigationBarBackButtonHidden(bundle != nil)
    .toolbar {
      if let bundle {
        ToolbarItem(placement: .topBarLeading) {
          Button("Back", image: .chevronLeft) { backToForm(bundle) }
            .labelStyle(.iconOnly)
            .disabled(sending)
        }
      }
      if sent == nil && bundle == nil {
        ToolbarItem(placement: .confirmationAction) {
          if packing {
            ProgressView()
          } else {
            Button("Review", action: pack).disabled(!ready || !pickedItems.isEmpty)
          }
        }
      }
    }
    .sheet(item: $previewing) { item in
      ReportFilePreviewSheet(item: item)
    }
    .failureAlert($failure, title: "Couldn't report the problem")
    .onAppear {
      visible = true
      if current, let local { store.closeNotice(for: local.id) }
    }
    .task(id: online.map(\.id)) { await drafting(force: false) }
    .task(id: online.map(\.id)) {
      guard current else { return }
      await refreshCloudSettings(online)
    }
    .task(id: canSend ? bundle?.zip : nil) {
      assistantPreview = nil
      assistantConsent = false
      guard canSend, let zip = bundle?.zip else { return }
      if await app.account.supportsReportAssistant(owner: owner), !Task.isCancelled, canSend, bundle?.zip == zip {
        assistantPreview = zip
      }
    }
    .task(id: pickedItems) {
      if !pickedItems.isEmpty { await loadScreenshots(pickedItems, event: draftID) }
    }
    .onChange(of: local?.id, initial: true) {
      if local == nil, draftID != nil, bundle == nil { select(nil) }
    }
    .onDisappear {
      previewing = nil
      assistantPreview = nil
      assistantConsent = false
      visible = false
      revision += 1
      #if DEBUG
        YouGallery.reportClosed(store)
      #endif
      if !sending {
        bundle?.discard()
        bundle = nil
        packed = []
      }
    }
  }

  // MARK: What happened

  private func select(_ id: String?) {
    guard current, draftID != id, !sending, bundle == nil else { return }
    if let id {
      guard store.draft(id: id) != nil else { return }
      store.closeNotice(for: id)
    }
    revision += 1
    lastID = draftID
    draftID = id
    withLog = false
    withCrash = false
    withMetrics = false
    computers.removeAll()
    computerRange = .today
    pickedItems = []
    screenshots.removeAll()
    submission.reset()
    failure = nil
  }

  @ViewBuilder private func events(_ selected: CrashReportStore.Draft) -> some View {
    let pending = store.drafts
    if pending.count > 1 {
      Picker(selection: Binding(get: { draftID ?? selected.id }, set: { select($0) })) {
        ForEach(Array(pending.enumerated()), id: \.element.id) { index, event in
          let stamp = event.date.formatted(date: .abbreviated, time: .standard)
          let label =
            event.activity == nil
            ? Text("\(index + 1). iOS crash report · \(stamp)", tableName: "Yuyu")
            : Text("\(index + 1). Possible interruption · \(stamp)", tableName: "Yuyu")
          label.tag(event.id)
        }
      } label: {
        Text("Unsent report", tableName: "Yuyu")
      }
      .pickerStyle(.menu)
      .accessibilityHint(Text("Switching reports clears the attachment selection.", tableName: "Yuyu"))
    }
  }

  @ViewBuilder private var form: some View {
    Section {
      if let available = local ?? lastID.flatMap({ store.draft(id: $0) }) ?? store.draft {
        Toggle(
          isOn: Binding(get: { local != nil }, set: { select($0 ? available.id : nil) })
        ) {
          Text("Include the local summary", tableName: "Yuyu")
        }
      }
      if let local {
        events(local)
        Text(verbatim: local.description(includingFiles: withCrash))
          .font(.callout)
          .textSelection(.enabled)
        TextField(
          text: Binding(
            get: { notes[local.id] },
            set: { value in
              guard current, draftID == local.id, store.draft(id: local.id) != nil else { return }
              notes[local.id] = value
            }), axis: .vertical
        ) {
          Text("Add details (optional)", tableName: "Yuyu")
        }
        .id(local.id)
        .lineLimit(1...12)
      } else {
        TextField(
          "What happened, and what you expected",
          text: Binding(
            get: { text },
            set: {
              text = $0
              revision += 1
            }), axis: .vertical
        )
        .font(Typography.scaled(16, relativeTo: .callout))
        .lineSpacing(5)
        .lineLimit(4...12)
        .formRowInsets(EdgeInsets(top: 12, leading: 14, bottom: 14, trailing: 14))
      }
    } header: {
      HStack {
        Text("What happened")
        Spacer(minLength: 8)
        if local == nil && !online.isEmpty {
          Button {
            Task { await drafting(force: true) }
          } label: {
            HStack(spacing: 4) {
              if redrafting {
                ProgressView().controlSize(.mini)
              } else {
                Image(icon: .sparkles).font(Typography.icon(13))
              }
              Text("Draft again")
            }
            .font(Typography.facts)
            .foregroundStyle(Palette.primaryInk)
          }
          .buttonStyle(.plain)
          .disabled(redrafting)
        }
      }
    } footer: {
      if local != nil {
        FormFootnoteMark {
          Text(
            "This summary stays on this device for up to seven days. Turn it off to write a separate report.",
            tableName: "Yuyu")
        }
      } else if let draft, draft.text == text {
        FormFootnoteMark {
          HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(icon: .sparkles).font(Typography.icon(13))
            if let agent = draft.agent {
              Text("Drafted by \(agent) on \(draft.host) from what it saw lately. Edit it freely.")
            } else {
              Text("Drafted on \(draft.host) from what it saw lately. Edit it freely.")
            }
          }
        }
      }
    }

    Section {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 10) {
          ForEach(screenshots) { item in
            ZStack(alignment: .topTrailing) {
              Group {
                if let img = item.thumb {
                  Image(uiImage: img).resizable().scaledToFill()
                } else {
                  Palette.subtle.overlay(Image(icon: .image).foregroundStyle(Palette.ink3))
                }
              }
              .frame(width: 82, height: 82)
              .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(Palette.line, lineWidth: 0.5)
              )

              Button {
                withAnimation(.snappy) {
                  screenshots.removeAll { $0.id == item.id }
                }
              } label: {
                Image(icon: .close)
                  .font(Typography.icon(11, .bold))
                  .foregroundStyle(.white)
                  .frame(width: 22, height: 22)
                  .background(Color.black.opacity(0.65), in: Circle())
              }
              .buttonStyle(.plain)
              .padding(4)
              .accessibilityLabel("Remove screenshot")
            }
          }

          if screenshots.count < Self.maxScreenshots {
            PhotosPicker(
              selection: Binding(
                get: { pickedItems },
                set: { [event = draftID] items in
                  if current, event == draftID { pickedItems = items }
                }),
              maxSelectionCount: Self.maxScreenshots - screenshots.count,
              matching: .images, preferredItemEncoding: .current
            ) {
              VStack(spacing: 4) {
                Image(icon: .plus).font(Typography.icon(20, .medium)).foregroundStyle(Palette.primaryInk)
                Text("Add")
                  .font(Typography.scaled(12, .medium, relativeTo: .caption))
                  .foregroundStyle(Palette.ink2)
              }
              .frame(width: 82, height: 82)
              .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(Palette.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
              )
            }
            .buttonStyle(.plain)
          }
        }
        .padding(.vertical, 6)
      }
    } header: {
      HStack {
        Text("Screenshots")
        Spacer()
        Text(
          LocalizedStringResource(
            "Report screenshots count",
            defaultValue: "\(screenshots.count) of \(Self.maxScreenshots)"
          ).shown
        )
        .fontWeight(.regular)
        .monospacedDigit()
      }
    }

    Section {
      Toggle(isOn: $withLog) {
        TwoLineLabel(
          title: Text("This \(device)'s log"), note: Text("Connections, requests and errors"),
          icon: UIDevice.current.userInterfaceIdiom == .pad ? .tablet : .phone)
      }
      if !crashes.isEmpty {
        Toggle(isOn: $withCrash) {
          TwoLineLabel(
            title: Text("This \(device)'s crash report"), note: Text("Where Kettu stopped, from iOS"), icon: .alert)
        }
      }
      if !metrics.isEmpty {
        Toggle(isOn: $withMetrics) {
          TwoLineLabel(
            title: Text("This \(device)'s performance reports"),
            note: Text("Launch times, hangs and memory exits, from iOS"), icon: .speed)
        }
      }
      ForEach(online) { host in
        Toggle(
          isOn: Binding(
            get: { computers.contains(host.id) },
            set: { on in if on { computers.insert(host.id) } else { computers.remove(host.id) } })
        ) {
          Label {
            VStack(alignment: .leading, spacing: 1) {
              Text("\(host.displayName)'s log")
              if host.cloudEnabled {
                Text("\(host.displayName) packs it itself").font(Typography.facts).foregroundStyle(Palette.ink3)
              } else {
                Label("Cloud services are off on \(host.displayName)", image: .share)
                  .font(Typography.facts).foregroundStyle(Palette.ink3)
              }
            }
          } icon: {
            HostIcon(host.info, size: 19, relativeTo: .callout)
          }
        }
      }
      if hasSelectedComputers {
        VStack(alignment: .leading, spacing: 8) {
          Text("Computer log time range")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
          Segmented(selection: $computerRange, options: ReportRange.namedCases, small: true) { range in
            Text(verbatim: rangeLabel(range))
          }
        }
        .padding(.vertical, 4)
      }
    } header: {
      Text("Attached")
    } footer: {
      FormFootnoteMark {
        if !app.instancePolicy.allowsProblemReportUpload {
          Text(
            "Logs hold no messages, code or keys. Company servers stay off the internet, so reports aren’t sent to official services. Export the archive and share it with IT.",
            tableName: "Yuyu")
        } else {
          Text(
            "Logs hold no messages, code or keys, and you see what is in them before anything is sent. Reports go to the Kettu team with your Kettu account, or you can export and share locally."
          )
          if app.localMode {
            Text("Cloud services are off on \(device)")
            Text("\(Text("Review")) → \(Text("Export & share"))")
          } else if !app.account.isSignedIn {
            Text("Sign in to Kettu under You to send directly, or tap Review to export and share locally.")
          }
        }
      }
    }
  }

  // MARK: What goes (Pre-send Review + Export & Share)

  @ViewBuilder private func review(_ bundle: PhoneBundle) -> some View {
    Section {
      Text(verbatim: bundle.review.description).textSelection(.enabled)
    } header: {
      Text("What happened")
    }
    Section {
      ForEach(bundle.files, id: \.name) { entry in
        Button {
          previewing = ReportFilePreviewItem(
            name: entry.name, url: bundle.stagingFolder.appending(path: entry.name), size: entry.size)
        } label: {
          inspectableFileRow(entry.name, size: entry.size)
        }
        .buttonStyle(.plain)
        .disabled(sending || !bundle.review.isCurrent())
      }
    } header: {
      Text("From this \(device)")
    } footer: {
      FormFootnoteMark {
        Text("\(StoredPart.bytes(bundle.size)) in all. Tap any file to inspect it before sending or exporting.", tableName: "Yuyu")
      }
    }
    ForEach(packed, id: \.host.id) { item in
      let submittedId = submission.submittedId(forHost: item.host.id, ref: item.report.ref)
      Section {
        if let submittedId {
          HStack(spacing: 8) {
            Image(icon: .checkCircle).font(Typography.icon(16)).foregroundStyle(Palette.ok)
            Text("Sent as \(submittedId)").font(Typography.facts).foregroundStyle(Palette.ink)
            Spacer(minLength: 8)
            Button {
              UIPasteboard.general.string = submittedId
            } label: {
              Label("Copy id", image: .copy)
            }
            .buttonStyle(.secondary(.small, pill: true))
          }
        }
        ForEach(item.report.files, id: \.path) { file($0.path, size: Int64($0.size)) }
      } header: {
        Text("From \(item.host.displayName)")
      } footer: {
        FormFootnoteMark {
          let sizeText = StoredPart.bytes(Int64(item.report.size))
          if let submittedId {
            Text("\(sizeText) in all. Already sent as \(submittedId). Retrying won’t send it again.", tableName: "Yuyu")
          } else if !item.host.cloudEnabled || app.localMode {
            Text("\(sizeText) in all. Kettu cloud is off, so the report is only saved or shared locally.")
          } else if !canSend {
            Text("\(Text("\(sizeText) in all")) · \(Text("Export & share"))")
          } else {
            Text("\(sizeText) in all. Sending uses \(item.host.displayName)'s Kettu account; sharing hands you the file.")
          }
        }
      }
    }
    if checkFeedback {
      Section {
        Text(
          "We didn’t receive a report ID. Check My account › Feedback on the website before sending again. If the report is there, you can stop AI there. Unchecking the option here won’t revoke earlier permission.",
          tableName: "Yuyu"
        )
        Button {
          if draftID == nil {
            checkManualFeedback = false
          } else {
            bundle.review.confirmMissing()
          }
        } label: {
          Text("I checked and the report is missing", tableName: "Yuyu")
        }
        .disabled(sending || !canSend)
      }
    } else if canSend && assistantPreview == bundle.zip {
      Section {
        Toggle(isOn: $assistantConsent) {
          Text("Allow AI help for this report", tableName: "Yuyu")
        }
        .disabled(sending)
      } footer: {
        FormFootnoteMark {
          Text(
            "Third-party AI can use this report’s text, app version and platform to find duplicates, reply and investigate. It can’t read attachments, diagnostic bundles, screenshots or past messages. Technical details may become a public issue without personal information. View replies or stop AI at any time on the website under My account › Feedback. Stopping won’t remove published details.",
            tableName: "Yuyu"
          )
          .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    Section {
      VStack(spacing: 10) {
        if canSend && bundle.review.isCurrent() && !checkFeedback {
          Button {
            send(bundle)
          } label: {
            HStack(spacing: 8) {
              if sending { ProgressView().controlSize(.small) }
              Text("Send to Kettu")
            }
            .frame(maxWidth: .infinity)
          }
          .buttonStyle(.primary(.large, fill: true))
          .disabled(sending)
        }

        ShareLink(item: bundle.exportZip) {
          HStack(spacing: 8) {
            Image(icon: .share).font(Typography.icon(15))
            Text("Export & share")
          }
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(
          canSend
            ? .secondary(.large, fill: true) : .primary(.large, fill: true)
        )
        .disabled(sending || !bundle.review.isCurrent())

        Button("Back") { backToForm(bundle) }
          .buttonStyle(.ghost(.large, fill: true))
          .disabled(sending)
      }
      .padding(.vertical, 2)
      .formBareRow()
    } footer: {
      if !app.instancePolicy.allowsProblemReportUpload {
        FormFootnoteMark {
          Text(
            "Company servers stay off the internet, so reports aren’t sent to official services. Export the archive and share it with IT.",
            tableName: "Yuyu")
        }
      } else if app.localMode {
        FormFootnoteMark {
          Text("Cloud services are off on \(device)")
        }
      } else if !app.account.isSignedIn {
        FormFootnoteMark {
          Text("Sign in under You to send directly to Kettu, or export and share the diagnostic archive yourself.")
        }
      }
    }
  }

  private func inspectableFileRow(_ name: String, size: Int64) -> some View {
    HStack(spacing: 10) {
      Label {
        Text(verbatim: name)
          .font(Typography.mono(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.middle)
      } icon: {
        Image(icon: Self.isImageFileName(name) ? .image : .doc)
          .foregroundStyle(Palette.ink2)
      }
      Spacer(minLength: 8)
      Text(verbatim: StoredPart.bytes(size))
        .font(Typography.facts)
        .foregroundStyle(Palette.ink3)
      Image(icon: .chevronRight)
        .font(Typography.icon(12, .semibold))
        .foregroundStyle(Palette.faint)
    }
    .contentShape(Rectangle())
  }

  private func file(_ name: String, size: Int64) -> some View {
    LabeledContent {
      Text(verbatim: StoredPart.bytes(size)).font(Typography.facts)
    } label: {
      Label {
        Text(verbatim: name).font(Typography.mono(13, relativeTo: .footnote)).lineLimit(1).truncationMode(.middle)
      } icon: {
        Image(icon: Self.isImageFileName(name) ? .image : .doc)
      }
    }
  }

  fileprivate static func isImageFileName(_ name: String) -> Bool {
    ["png", "jpg", "jpeg", "heic", "heif", "webp", "gif"].contains((name as NSString).pathExtension.lowercased())
  }

  private func done(_ id: String) -> some View {
    Section {
      VStack(spacing: 8) {
        Image(icon: .checkCircle).font(Typography.icon(34)).foregroundStyle(Palette.ok)
        Text("Sent as \(id)").font(.headline)
        Text("Name this id in an issue so it can be found.")
          .font(.subheadline).foregroundStyle(Palette.ink3).multilineTextAlignment(.center)
        Button {
          UIPasteboard.general.string = id
        } label: {
          Label("Copy id", image: .copy)
        }
        .buttonStyle(.secondary(.small, pill: true))
        .padding(.top, 4)
        if !sentComputers.isEmpty {
          VStack(spacing: 6) {
            ForEach(sentComputers, id: \.hostId) { item in
              HStack(spacing: 8) {
                Text("\(item.displayName): \(item.reportId)")
                  .font(Typography.mono(12.5, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink2)
                Button {
                  UIPasteboard.general.string = item.reportId
                } label: {
                  Image(icon: .copy).font(Typography.icon(13))
                }
                .buttonStyle(.plain)
                .foregroundStyle(Palette.ink3)
                .accessibilityLabel(Text("\(Text("Copy id")) · \(item.displayName)"))
              }
            }
          }
          .padding(.top, 8)
        }
      }
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity)
    }
  }

  // MARK: Actions

  private func rangeLabel(_ range: ReportRange) -> String {
    switch range {
    case .hour: String(localized: "Last hour")
    case .today: String(localized: "Today")
    case .twoDays: String(localized: "2 days")
    case .span: String(localized: "Custom")
    }
  }

  /// Asks a computer for a draft from what it saw; when `force` is false the user's own words win,
  /// and when `force` is true (Draft again) it requests a fresh draft from the preferred online computer.
  private func drafting(force: Bool) async {
    guard current, local == nil, !packing, bundle == nil, sent == nil else { return }
    if !force {
      guard !fromNotice, store.draft == nil, revision == 0, text.isEmpty, draft == nil else { return }
    }
    let chosen = app.hostFilter.flatMap { app.host($0) }.flatMap { $0.state.isConnected ? $0 : nil }
    let host: HostModel? =
      if force {
        chosen ?? online.first
      } else {
        chosen ?? online.first(where: { !asked.contains($0.id) })
      }
    guard let host else { return }
    if !force && asked.contains(host.id) { return }
    asked.insert(host.id)
    if force { revision += 1 }
    let request = revision
    if force { redrafting = true }
    defer { if force { redrafting = false } }
    guard
      let answer = try? await host.client.draftReport(
        origin: nil, sessionId: nil, agentId: nil, error: nil,
        language: app.language.localization),
      let written = answer.draft?.trimmingCharacters(in: .whitespacesAndNewlines), !written.isEmpty
    else { return }
    guard !Task.isCancelled, visible, current, request == revision, local == nil,
      !packing, bundle == nil, sent == nil, force || store.draft == nil
    else { return }
    revision += 1
    text = written
    draft = (written, answer.agent, host.displayName)
  }

  private func loadScreenshots(_ items: [PhotosPickerItem], event: String?) async {
    defer { if !Task.isCancelled, event == draftID { pickedItems = [] } }
    let remaining = max(0, Self.maxScreenshots - screenshots.count)
    guard remaining > 0 else { return }
    for item in items.prefix(remaining) {
      do {
        let transferred = try await item.loadTransferable(type: PhotoLibraryAttachment.ReportImageTransfer.self)
        guard !Task.isCancelled, current, event == draftID else { return }
        guard let transferred else {
          failure = String(localized: "This picture can't be read.")
          continue
        }
        let rawBytes: Data
        switch transferred.outcome {
        case .data(let bytes):
          rawBytes = bytes
        case .tooLarge:
          if transferred.oversizedAnimation { throw PhotoLibraryAttachment.ReportImageFailure.animationTooLarge }
          throw PhotoLibraryAttachment.ReportImageFailure.tooLarge
        case .unreadable:
          failure = String(localized: "This picture can't be read.")
          continue
        case .failed(let message):
          failure = message
          continue
        }
        let (sanitized, thumb) =
          try await Task.detached(priority: .userInitiated) { () throws -> (SanitizedImage, UIImage?) in
            let sanitized = try PhotoLibraryAttachment.stripImageMetadata(from: rawBytes)
            let thumb: UIImage?
            if let source = CGImageSourceCreateWithData(sanitized.data as CFData, nil),
              let cg = CGImageSourceCreateThumbnailAtIndex(
                source, 0,
                [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: 180,
                ] as CFDictionary)
            {
              thumb = UIImage(cgImage: cg)
            } else {
              thumb = UIImage(data: sanitized.data)
            }
            return (sanitized, thumb)
          }.value
        guard !Task.isCancelled, current, event == draftID else { return }
        screenshots.append(ScreenshotItem(image: sanitized, thumb: thumb))
      } catch {
        guard !Task.isCancelled, current, event == draftID else { return }
        switch error {
        case PhotoLibraryAttachment.ReportImageFailure.animationTooLarge:
          failure = String(localized: "This animated image is too large to attach.")
        case PhotoLibraryAttachment.ReportImageFailure.tooLarge:
          failure = RemoteChannel.tooLarge
        case PhotoLibraryAttachment.ReportImageFailure.unreadable:
          failure = String(localized: "This picture can't be read.")
        default:
          failure = error.localizedDescription
        }
      }
    }
  }

  /// Leaves the look-over for the form as it was, throwing away what was packed.
  private func backToForm(_ bundle: PhoneBundle) {
    previewing = nil
    submission.reset()
    bundle.discard()
    self.bundle = nil
    packed = []
    if local == nil, draftID != nil { select(nil) }
  }

  private func refreshCloudSettings(_ hosts: [HostModel]) async {
    await withTaskGroup(of: Void.self) { group in
      for host in hosts {
        group.addTask { await host.refreshCloudEnabled() }
      }
    }
  }

  /// Packs this iPhone's part and each chosen computer's, for the user to look over.
  private func pack() {
    guard ready, !packing, current, !app.lock.locked else { return }
    packing = true
    revision += 1
    let facts = deviceFacts
    let includeLog = withLog
    let request = revision
    let receipt = store.review(includingFiles: withCrash, draft: local, note: text, notes: notes)
    submission.reset()
    sentComputers = []
    let chosenHosts = online.filter { computers.contains($0.id) }
    let hostDescription =
      local == nil
      ? receipt.description : String(localized: "Computer logs for a phone report", table: "Yuyu")
    let metricFiles = withMetrics ? metrics : []
    let shotList = screenshots.map(\.image)
    let chosenRange = computerRange
    Task {
      defer { packing = false }
      @MainActor func active() -> Bool {
        current && visible && revision == request && receipt.isCurrent() && !app.lock.locked
      }
      await refreshCloudSettings(chosenHosts)
      var found: [(host: HostModel, report: DeviceReport)] = []
      for host in chosenHosts {
        guard active(), app.host(host.id) === host else { return }
        do {
          let report = try await host.client.buildReport(description: hostDescription, range: chosenRange, extras: [])
          guard active(), app.host(host.id) === host else { return }
          found.append((host, report))
        } catch {
          if active() { failure = ReportWords.failure(error, host: host.displayName) }
          return
        }
      }
      let archives = found.map { (displayName: $0.host.displayName, zip: $0.report.zip) }
      let made: PhoneBundle
      do {
        made = try await Task.detached(priority: .userInitiated) {
          try PhoneBundle.make(
            device: facts, log: includeLog, review: receipt, metrics: metricFiles, screenshots: shotList,
            computerArchives: archives)
        }.value
      } catch {
        if active() { failure = error.localizedDescription }
        return
      }
      guard active(), found.allSatisfy({ app.host($0.host.id) === $0.host }) else { return made.discard() }
      packed = found
      bundle = made
    }
  }

  private func send(_ bundle: PhoneBundle) {
    guard canSend, !sending, !checkFeedback, visible, self.bundle?.zip == bundle.zip, bundle.review.isCurrent()
    else { return }
    sending = true
    let allowAssistant = assistantPreview == bundle.zip && assistantConsent
    let account = app.account
    let trackerItems = packed.map {
      PhoneReportSubmissionTracker.ComputerItem(
        hostId: $0.host.id,
        displayName: $0.host.displayName,
        reportRef: $0.report.ref,
        cloudEnabled: $0.host.cloudEnabled
      )
    }
    Task {
      defer {
        sending = false
        if !visible { bundle.discard() }
      }
      for pending in submission.pendingCloudItems(from: trackerItems) {
        guard visible, canSend, bundle.review.isCurrent(),
          let item = packed.first(where: { $0.host.id == pending.hostId && $0.report.ref == pending.reportRef }),
          app.host(item.host.id) === item.host
        else { return }
        // A host may turn cloud off while the review is open or another report is being sent.
        await item.host.refreshCloudEnabled()
        guard visible, canSend, bundle.review.isCurrent(), app.host(item.host.id) === item.host else { return }
        guard item.host.cloudEnabled else { continue }
        do {
          let submitted = try await item.host.client.submitReport(item.report.ref)
          guard visible, current, bundle.review.isCurrent(), app.host(item.host.id) === item.host else { return }
          submission.recordSuccess(
            hostId: pending.hostId, displayName: pending.displayName, reportRef: pending.reportRef, reportId: submitted.id)
        } catch {
          if visible, current { failure = ReportWords.failure(error, host: item.host.displayName) }
          return
        }
      }
      do {
        let zipURL = bundle.zip
        let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: zipURL) }.value
        guard visible, canSend, bundle.review.isCurrent() else { return }
        let full = submission.fullDescription(base: bundle.review.description, for: trackerItems)
        let receipt = try await bundle.review.submit {
          try await account.submitReport(
            bundle: data, description: full, owner: owner, assistantConsent: allowAssistant,
            submissionID: bundle.review.submissionID)
        }
        bundle.discard()
        guard visible, current else { return }
        sentComputers = submission.submittedEntries(for: trackerItems)
        sent = receipt
        previewing = nil
        self.bundle = nil
        packed = []
        submission.reset()
      } catch is ReportUnconfirmed {
        assistantConsent = false
        if draftID == nil { checkManualFeedback = true }
      } catch {
        if visible, current { failure = Self.failure(error) }
      }
    }
  }

  private var deviceFacts: [String: String] {
    var facts = [
      "app": AboutView.versionAndBuild, "system": UIDevice.current.canonicalPlatform, "model": UIDevice.current.model,
    ]
    if local == nil { facts["computers"] = app.hosts.compactMap(\.info.version).joined(separator: ", ") }
    return facts
  }

  private static func failure(_ error: any Error) -> String {
    switch error {
    case let error as AccountServiceError:
      switch error.code {
      case "report_quota_exceeded": ReportWords.quota(error.message)
      case "rate_limited": String(localized: "Too many reports for now. Try again later.")
      case "report_too_large": String(localized: "The bundle is too large to send.")
      default: String(localized: "The report wasn't sent. Try again.")
      }
    case is AccountNotSignedIn:
      String(localized: "Sign in to Kettu under You to send a report from this \(UIDevice.current.model).")
    case is AccountNetworkError: String(localized: "Couldn't reach Kettu. Try again.")
    default: error.localizedDescription
    }
  }
}

/// This iPhone's part of a report, zipped by the system as for an upload: its app, system and
/// model, this run's scrubbed log, the crash and performance reports, and up to 4 metadata-stripped
/// screenshots when chosen. When computers are also selected, `exportZip` bundles all phone files
/// alongside each computer's packed archive under `computers/`.
nonisolated struct PhoneBundle: Sendable {
  let review: CrashReportStore.Review
  /// Only the phone's own files are sent from this device.
  let zip: URL
  let exportZip: URL
  let stagingFolder: URL
  let files: [(name: String, size: Int64)]

  var size: Int64 { files.reduce(0) { $0 + $1.size } }

  nonisolated static func make(
    device: [String: String], log: Bool, review: CrashReportStore.Review, metrics: [URL] = [],
    // yuyu: The picker passes only re-encoded images. Keep that type through packaging.
    screenshots: [SanitizedImage] = [],
    computerArchives: [(displayName: String, zip: Data)] = []
  ) throws -> PhoneBundle {
    let manager = FileManager.default
    let folder = manager.temporaryDirectory.appending(
      path: "yuyu-report-\(UUID().uuidString)", directoryHint: .isDirectory)
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    var retainedForPreview = false
    defer { if !retainedForPreview { try? manager.removeItem(at: folder) } }
    try review.writeDescription(to: folder)
    try JSONSerialization.data(withJSONObject: device, options: [.prettyPrinted, .sortedKeys])
      .write(to: folder.appending(path: "device.json"))
    if log {
      try Data(PhoneLog.text().utf8).write(to: folder.appending(path: "log.txt"))
      if let container = AppGroup.container,
        let diag = AppGroupFile.pushDiagnostics(in: container).read(),
        !diag.entries.isEmpty
      {
        try Data(DiagnosticRedaction.scrubLog(diag.formattedText()).utf8)
          .write(to: folder.appending(path: "push-diagnostics.txt"))
      }
    }
    for crash in review.files { try manager.copyItem(at: crash, to: folder.appending(path: crash.lastPathComponent)) }
    for report in metrics { try manager.copyItem(at: report, to: folder.appending(path: report.lastPathComponent)) }
    for (index, shot) in screenshots.enumerated() {
      let ext = shot.fileExtension
      let fileName = screenshots.count == 1 ? "screenshot.\(ext)" : "screenshot-\(index + 1).\(ext)"
      try shot.data.write(to: folder.appending(path: fileName))
    }
    let names = try manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey])
      .sorted { $0.lastPathComponent < $1.lastPathComponent }
    let files = names.map { url in
      (url.lastPathComponent, Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0))
    }
    let uploadZip = try zipDirectory(folder)
    let exportZip: URL
    if computerArchives.isEmpty {
      exportZip = uploadZip
    } else {
      let combinedFolder = manager.temporaryDirectory.appending(
        path: "yuyu-report-export-\(UUID().uuidString)", directoryHint: .isDirectory)
      defer { try? manager.removeItem(at: combinedFolder) }
      do {
        try PhoneReportArchiveLayout.writeCombinedExportStaging(
          phoneFilesFolder: folder,
          computerArchives: computerArchives,
          to: combinedFolder
        )
        exportZip = try zipDirectory(combinedFolder)
      } catch {
        try? manager.removeItem(at: uploadZip)
        throw error
      }
    }
    retainedForPreview = true
    return PhoneBundle(review: review, zip: uploadZip, exportZip: exportZip, stagingFolder: folder, files: files)
  }

  private nonisolated static func zipDirectory(_ folder: URL) throws -> URL {
    let manager = FileManager.default
    var zipped: URL?
    var failure: NSError?
    var copyError: (any Error)?
    NSFileCoordinator().coordinate(readingItemAt: folder, options: .forUploading, error: &failure) { url in
      let out = manager.temporaryDirectory.appending(
        path: "yuyu-report-\(Date.now.formatted(.iso8601.year().month().day()))-\(UUID().uuidString.prefix(6)).zip")
      do {
        try manager.copyItem(at: url, to: out)
        zipped = out
      } catch {
        copyError = error
      }
    }
    if let failure {
      if let zipped { try? manager.removeItem(at: zipped) }
      throw failure
    }
    if let copyError { throw copyError }
    guard let zipped else { throw CocoaError(.fileWriteUnknown) }
    return zipped
  }

  func discard() {
    let manager = FileManager.default
    try? manager.removeItem(at: zip)
    if exportZip != zip { try? manager.removeItem(at: exportZip) }
    try? manager.removeItem(at: stagingFolder)
  }
}

/// Identifies one file inside the phone report bundle for pre-send inspection.
private struct ReportFilePreviewItem: Identifiable, Hashable {
  let name: String
  let url: URL
  let size: Int64

  var id: String { name }
}

/// Read-only sheet letting the user inspect `log.txt`, `device.json`, crash/metric JSONs, or
/// metadata-stripped screenshots before sending or exporting a report.
private struct ReportFilePreviewSheet: View {
  let item: ReportFilePreviewItem
  @Environment(\.dismiss) private var dismiss
  @State private var loaded: LoadedContent = .loading
  @State private var copied = false

  private static let maxPreviewBytes = 2 * 1024 * 1024

  private nonisolated enum LoadedContent: Sendable {
    case loading
    case image(UIImage)
    case text(lines: [String], fullText: String, truncated: Bool)
    case empty
    case failed(String)
  }

  var body: some View {
    NavigationStack {
      content
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.app)
        .navigationTitle(Text(verbatim: item.name))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Done") { dismiss() }
          }
          if case .text(_, let fullText, _) = loaded, !fullText.isEmpty {
            ToolbarItem(placement: .topBarTrailing) {
              Button {
                UIPasteboard.general.string = fullText
                copied = true
              } label: {
                Label(copied ? "Copied" : "Copy", image: copied ? .check : .copy)
              }
            }
          }
        }
        .task(id: item.url) { await load() }
    }
  }

  @ViewBuilder private var content: some View {
    switch loaded {
    case .loading:
      ProgressView()
    case .image(let image):
      ScrollView {
        VStack(spacing: 12) {
          Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Palette.line, lineWidth: 0.5)
            )
          Text("\(StoredPart.bytes(item.size)) · Location and camera metadata removed.", tableName: "Yuyu")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .multilineTextAlignment(.center)
        }
        .padding(16)
      }
    case .text(let lines, _, let truncated):
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 3) {
          ForEach(lines.indices, id: \.self) { index in
            Text(verbatim: lines[index].isEmpty ? " " : lines[index])
              .font(Typography.mono(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          if truncated {
            Text("Showing the first portion of this large file.")
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
              .padding(.top, 10)
          }
        }
        .textSelection(.enabled)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
      }
    case .empty:
      Text("This file is empty.")
        .font(.subheadline)
        .foregroundStyle(Palette.ink3)
    case .failed(let message):
      Text(verbatim: message)
        .font(.subheadline)
        .foregroundStyle(Palette.ink3)
        .padding(20)
    }
  }

  private func load() async {
    let url = item.url
    let imageFile = PhoneReportPage.isImageFileName(item.name)
    let maxBytes = Self.maxPreviewBytes
    loaded = await Task.detached(priority: .userInitiated) { () -> LoadedContent in
      if imageFile {
        guard let data = try? Data(contentsOf: url), let image = UIImage(data: data) else {
          return .failed(String(localized: "This picture can't be read."))
        }
        return .image(image)
      }
      do {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let chunk = try handle.read(upToCount: maxBytes + 1) ?? Data()
        if chunk.isEmpty { return .empty }
        let truncated = chunk.count > maxBytes
        let bounded = truncated ? chunk.prefix(maxBytes) : chunk[...]
        let text = String(decoding: bounded, as: UTF8.self)
        if text.isEmpty { return .empty }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        return .text(lines: lines, fullText: text, truncated: truncated)
      } catch {
        return .failed(error.localizedDescription)
      }
    }.value
  }
}

/// This run's records of Kettu's own log, one line each. What the app marks private stays
/// redacted, as iOS reads it back, and so does what only a sign-in may hold.
enum PhoneLog {
  nonisolated static let subsystem = "com.anzhiyu.yuyucode.ios"

  nonisolated static func text() throws -> String {
    let store = try OSLogStore(scope: .currentProcessIdentifier)
    let entries = try store.getEntries(matching: NSPredicate(format: "subsystem == %@", subsystem))
    let lines = entries.compactMap { $0 as? OSLogEntryLog }
      .map { "\($0.date.ISO8601Format()) \(level($0.level)) \($0.category): \($0.composedMessage)" }
    return DiagnosticRedaction.scrubLog(lines.joined(separator: "\n"))
  }

  private nonisolated static func level(_ level: OSLogEntryLog.Level) -> String {
    switch level {
    case .debug: "debug"
    case .info: "info"
    case .notice: "notice"
    case .error: "error"
    case .fault: "fault"
    default: "log"
    }
  }
}
