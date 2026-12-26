import SwiftUI
import YuyuKit

/// Keep one cover when links change. Replacing a cover by item can briefly mount and
/// dismiss the new request, cancelling its approval before the user sees it.
struct PairingCover: ViewModifier {
  @Environment(AppModel.self) private var app
  @Binding var request: PairingStart?
  var onboarding: OnboardingWay?
  /// Right as the page that says the computer was added is done with, before `close`.
  var added: () -> Void = {}
  let close: () -> Void

  func body(content: Content) -> some View {
    let presented = Binding(get: { request != nil }, set: { if !$0 { request = nil } })
    content.fullScreenCover(isPresented: presented) {
      if let start = request {
        PairingView(app: app, start: start, onboarding: onboarding, added: added) {
          if request?.id == start.id { close() }
        }
        .id(start.id)
        .progressViewStyle(.dots)
        .modifier(PairingDeviceReview(active: request != nil))
      }
    }
    .modifier(PairingDeviceReview(active: request == nil))
    .onChange(of: app.pairingLinks.interruption) { _, _ in request = nil }
  }
}

/// A cancellation can close the cover before the host answers.
private struct PairingDeviceReview: ViewModifier {
  @Environment(AppModel.self) private var app
  let active: Bool

  func body(content: Content) -> some View {
    let review = Binding(
      get: { active && !app.lock.locked && app.pairingLinks.needsDeviceReview },
      set: {
        if !$0 && active && !app.lock.locked {
          app.pairingLinks.needsDeviceReview = false
          app.pairingSaveFailed = false
        }
      })
    content.alert(Text("Check devices on your computer", tableName: "Yuyu"), isPresented: review) {
      Button("OK", role: .cancel) {}
    } message: {
      if app.pairingSaveFailed {
        Text("The pairing could not be stored on this device.", tableName: "Yuyu")
        if app.knownHosts.needsSpace {
          Text("Free up space on this device and try again.", tableName: "Yuyu")
        }
      }
      Text(
        "Pairing didn’t finish. In your computer’s device list, remove this device only if you just added it.",
        tableName: "Yuyu")
    }
  }
}

/// Adding a host from the welcome pages or the tabs. External links always start in review.
private struct PairingView: View {
  @State private var model: PairingModel
  /// The code that was scanned was for a team. Those pages close this cover.
  @State private var isForTeam = false
  private let onboarding: OnboardingWay?
  /// Right as the page that says the computer was added is done with, before `close`.
  private let added: () -> Void
  private let close: () -> Void

  init(
    app: AppModel, start: PairingStart, onboarding: OnboardingWay? = nil, added: @escaping () -> Void = {},
    close: @escaping () -> Void
  ) {
    _model = State(initialValue: PairingModel(app: app, start: start))
    self.onboarding = onboarding
    self.added = added
    self.close = close
  }

  var body: some View {
    ZStack {
      switch model.step {
      case .scanning where isForTeam || model.app.teams.flow != nil:
        TeamFlowPages(closed: cancel).onAppear { isForTeam = true }
      case .review(let request):
        if case .review(let preview) = request.action {
          PairingReview(
            preview: preview, comparable: true, confirm: { model.confirm(request) }, cancel: cancel
          )
          .id(request.id)
        }
      case .renewal(let id, let request, let reason):
        if case .review(let preview) = request.action {
          PairingReview(
            preview: preview, renewal: reason, confirm: { model.approveReplacement(id) }, cancel: cancel
          )
          .id(id)
        }
      case .resolving:
        PairingPage(
          reach: .connecting, title: Text("Looking up the address…", tableName: "Yuyu"),
          detail: Text("Once it is found, you will be asked again.", tableName: "Yuyu")
        ) {
          if let preview = model.preview { PairingTarget(preview: preview) }
        } actions: {
          Button("Cancel", action: cancel).buttonStyle(.secondary(.large, fill: true))
        }
      case .scanning:
        ScannerView(model: model, close: cancel)
      case .connecting where model.showsLocalNetworkNote:
        LocalNetworkNoteView(onContinue: model.continueAfterLocalNetworkNote, onCancel: cancel)
      case .connecting, .confirming:
        ConfirmOnComputerView(model: model, cancel: cancel)
      case .failed(let error):
        PairingFailureView(model: model, error: error, close: cancel)
      case .added(let host):
        AddedHostView(host: host, onboarding: onboarding) {
          added()
          close()
        }
      }
    }
    .yuyuProtectedSurface()
    .onDisappear { model.cancel() }
    .task {
      #if DEBUG
        if PairingGallery.isOn && PairingGallery.page == "scan" {
          return model.showGallery(.failed(.closing(.otherAccount)))
        }
      #endif
      model.readPaste()
    }
  }

  private func cancel() {
    model.cancel()
    close()
  }
}

/// The question before anything starts. Nothing but its button goes on.
private struct PairingReview: View {
  let preview: PairingStart.Preview
  /// The computer shows its fingerprint too, as its pairing window does.
  var comparable = false
  var renewal: DaemonRenewal?
  let confirm: () -> Void
  let cancel: () -> Void
  @State private var shownAt = Date.distantFuture

  var body: some View {
    PairingPage(reach: .asking, title: title, detail: detail) {
      PairingTarget(preview: preview)
      if comparable, renewal == nil, case .addresses(_, _, .some) = preview {
        PairingNote(
          text: Text(
            "The pairing window on your computer shows the same fingerprint, so you can compare them.",
            tableName: "Yuyu"))
      }
    } actions: {
      // A press this soon after the step appeared was meant for what stood there before it.
      Button {
        if Date.now.timeIntervalSince(shownAt) >= 0.5 { confirm() }
      } label: {
        switch preview {
        case .shortCode: Text("Look it up", tableName: "Yuyu")
        case .addresses: if renewal != nil { Text("Allow", tableName: "Yuyu") } else { Text("Pair") }
        }
      }
      .buttonStyle(.primary(.large, fill: true))
      .disabled(!preview.canConfirm)
      Button("Cancel", role: .cancel, action: cancel).buttonStyle(.secondary(.large, fill: true))
    }
    .onAppear { shownAt = .now }
  }

  /// How many computers the question is about: discovery asks for several at once.
  private var count: Int {
    guard case .addresses(_, _, let fingerprint?) = preview else { return 1 }
    return fingerprint.split(separator: "\n").count
  }

  private var title: Text {
    if renewal != nil { return Text("Let this computer sign in again?", tableName: "Yuyu") }
    return switch preview {
    case .shortCode: Text("Find a computer with this code?", tableName: "Yuyu")
    case .addresses where count > 1: Text("Pair with these \(count) computers?", tableName: "Yuyu")
    case .addresses: Text("Pair with this computer?", tableName: "Yuyu")
    }
  }

  private var detail: Text {
    switch renewal {
    case .expired:
      return Text(
        "The last request expired, so you are asked once more.\nIf you choose Allow, it signs in to your account again.",
        tableName: "Yuyu")
    case .revoked:
      return Text(
        "You removed this computer from your account, so you are asked once more.\nIf you choose Allow, it signs in to your account again.",
        tableName: "Yuyu")
    case nil: break
    }
    if case .shortCode = preview {
      return Text(
        "The code goes to the Yuyu Code account service to look up the address.\nYou will be asked again before pairing.",
        tableName: "Yuyu")
    }
    return Text("Pair only with your own computers.\nIf you did not start this, choose Cancel.", tableName: "Yuyu")
  }
}

/// The list, onboarding and group sheets all start their comparison only
/// after the user has approved the exact set of discovered public keys.
private struct ComputerReviewCover: ViewModifier {
  @Environment(AppModel.self) private var app
  @State private var review: PairingLinks.ComputerReview?
  @State private var presented = false
  let hosts: [AccountHost]
  let cancel: () -> Void
  let start: (PairingLinks.ComputerReview) async -> Void

  func body(content: Content) -> some View {
    content
      .onAppear {
        guard review == nil else { return }
        guard let prompt = app.pairingLinks.computers(hosts) else { return cancel() }
        review = prompt
        presented = true
      }
      .fullScreenCover(isPresented: $presented) {
        if let review {
          PairingReview(
            preview: review.preview,
            confirm: {
              review.confirm()
              presented = false
            },
            cancel: {
              review.cancel()
              presented = false
            }
          )
          .yuyuProtectedSurface()
        }
      }
      .task(id: review?.approved) {
        guard let review, !Task.isCancelled, review.begin() else { return }
        await start(review)
      }
      .onChange(of: review?.active) { _, active in
        if active == false, review?.completed != true {
          presented = false
          cancel()
        }
      }
      .onDisappear {
        if !presented { review?.cancel() }
      }
  }
}

extension View {
  func reviewComputers(
    _ hosts: [AccountHost], cancel: @escaping () -> Void,
    start: @escaping (PairingLinks.ComputerReview) async -> Void
  ) -> some View {
    modifier(ComputerReviewCover(hosts: hosts, cancel: cancel, start: start))
  }
}
