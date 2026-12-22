import SwiftUI
import UIKit
import YuyuKit

// The parts of the pages that add a company server and check its certificate: the page with its buttons on the
// bottom edge, a fact of the server, the certificate's comparison, how to install one, and the code scanner.

/// A button on the bottom edge of a step.
struct StepButton {
  let title: String
  var enabled = true
  var kind = YuyuButtonStyle.Kind.primary
  let action: () -> Void
}

/// A step of adding or checking a company server: its rows, and its buttons on the bottom edge under one or two
/// small lines. With larger text the lines scroll with the rows, so the edge never covers the page.
struct CompanyStepPage<Content: View>: View {
  let title: String
  var lines: [String] = []
  /// The way out, at the left.
  var cancel: StepButton?
  var next: StepButton?
  @ViewBuilder var content: Content
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ScrollViewReader { scroll in
      page.environment(\.showsWhole) { id in
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { scroll.scrollTo(id, anchor: .bottom) }
      }
    }
  }

  private var page: some View {
    let scrolls = textSize > .xLarge
    return Form {
      content
      if scrolls && !lines.isEmpty {
        Section {
          smallPrint(.leading).padding(.horizontal, 16).formBareRow()
        }
      }
    }
    .formPage(Text(verbatim: title))
    .yuyuProtectedSurface()
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 10) {
        if !scrolls && !lines.isEmpty { smallPrint(.center) }
        buttons
      }
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .padding(.bottom, 12)
      .frame(maxWidth: 560)
      .frame(maxWidth: .infinity)
      .dynamicTypeSize(...DynamicTypeSize.accessibility3)
      .background(.ultraThinMaterial)
      .overlay(alignment: .top) { Palette.line.frame(height: 0.5) }
    }
  }

  private func smallPrint(_ alignment: HorizontalAlignment) -> some View {
    VStack(alignment: alignment, spacing: 6) {
      ForEach(lines, id: \.self) { line in
        Text(verbatim: line)
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(alignment == .center ? .center : .leading)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: Alignment(horizontal: alignment, vertical: .center))
  }

  @ViewBuilder private var buttons: some View {
    if textSize.isAccessibilitySize {
      VStack(spacing: 8) {
        button(next)
        button(cancel, kind: .secondary)
      }
    } else {
      HStack(spacing: 8) {
        button(cancel, kind: .secondary)
        button(next)
      }
    }
  }

  @ViewBuilder private func button(_ choice: StepButton?, kind: YuyuButtonStyle.Kind? = nil) -> some View {
    if let choice {
      WideButton(title: choice.title, kind: kind ?? choice.kind, action: choice.action).disabled(!choice.enabled)
    }
  }
}

extension EnvironmentValues {
  /// Scrolls a step until the row with this id shows down to its end, over the keyboard and the buttons.
  @Entry fileprivate var showsWhole: @MainActor (String) -> Void = { _ in }
}

extension View {
  /// Keeps the row of a step that is typed in above the keyboard and the buttons, also as it grows.
  func keptInSight(id: String, while typing: Bool, growing size: [AnyHashable] = []) -> some View {
    modifier(KeptInSight(row: id, typing: typing, size: size))
  }
}

private struct KeptInSight: ViewModifier {
  let row: String
  let typing: Bool
  let size: [AnyHashable]
  @Environment(\.showsWhole) private var showsWhole

  func body(content: Content) -> some View {
    content
      .id(row)
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
        if typing { showsWhole(row) }
      }
      .onChange(of: size) { if typing { showsWhole(row) } }
  }
}

/// A fact of a server on a card: its name with a small line under it, and its value at the row's end, or under
/// the name at the largest text sizes. Nothing of it is cut.
struct CompanyFact<Value: View>: View {
  let title: Text
  var note: String?
  @ViewBuilder var value: Value
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let stacked = textSize.isAccessibilitySize
    let layout =
      stacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
    VStack(alignment: .leading, spacing: 2) {
      layout {
        title.foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
        if !stacked { Spacer(minLength: 8) }
        value
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .multilineTextAlignment(stacked ? .leading : .trailing)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let note {
        Text(verbatim: note)
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.vertical, 3)
    .accessibilityElement(children: .contain)
  }
}

extension CompanyFact where Value == Text {
  /// A value read letter by letter, such as an address or an id, in the code face.
  init(_ title: Text, code: String, note: String? = nil) {
    self.init(title: title, note: note) {
      Text(verbatim: code).font(Typography.mono(13, relativeTo: .footnote))
    }
  }

  init(_ title: Text, _ value: String, note: String? = nil) {
    self.init(title: title, note: note) { Text(verbatim: value) }
  }
}

/// A card's title with what it comes to at its end, or under it at the largest text sizes.
struct CompanyFactHeader: View {
  let title: Text
  let pill: Pill
  @Environment(\.dynamicTypeSize) private var textSize

  init(_ title: Text, _ pill: Pill) {
    self.title = title
    self.pill = pill
  }

  var body: some View {
    if textSize.isAccessibilitySize {
      VStack(alignment: .leading, spacing: 6) {
        title.fixedSize(horizontal: false, vertical: true)
        pill
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } else {
      HStack {
        title
        Spacer()
        pill
      }
    }
  }
}

// MARK: - A certificate

/// A certificate's facts under Details, with its whole fingerprint, which can be copied only once it was checked.
struct CertificateFacts: View {
  let issuer: String
  let notBefore: Date?
  let notAfter: Date?
  let sha256: String
  let checked: Bool

  init(_ certificate: X509CertificateInfo, checked: Bool) {
    issuer = certificate.issuerSummary
    notBefore = certificate.notBefore
    notAfter = certificate.notAfter
    sha256 = certificate.sha256Fingerprint
    self.checked = checked
  }

  init(_ pin: PinnedCertificate) {
    issuer = pin.issuerSummary
    notBefore = pin.notBefore
    notAfter = pin.notAfter
    sha256 = pin.sha256Fingerprint
    checked = true
  }

  var body: some View {
    CompanyFact(Text("Issuer", tableName: "Yuyu"), issuer)
    if let notBefore, let notAfter {
      CompanyFact(Text("Valid", tableName: "Yuyu"), "\(notBefore.companyDay) – \(notAfter.companyDay)")
    }
    VStack(alignment: .leading, spacing: 4) {
      Text("Full fingerprint (SHA-256)", tableName: "Yuyu")
      let fingerprint = Text(verbatim: CertificateVerifier.formatFingerprintPhoneLines(sha256).joined(separator: "\n"))
        .font(Typography.mono(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink2)
      // Copied before it was checked, it could be pasted back as the one from IT.
      if checked { fingerprint.textSelection(.enabled) } else { fingerprint }
    }
    .padding(.vertical, 3)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(Text("Full fingerprint (SHA-256)", tableName: "Yuyu"))
    .accessibilityValue(Text(verbatim: CertificateVerifier.voiceOverFingerprintLabel(sha256)))
  }
}

/// Puts a text on the clipboard and says so for a moment.
struct CopyRow: View {
  let title: Text
  let text: () -> String
  @State private var copied = false

  var body: some View {
    Button {
      UIPasteboard.general.string = text()
      copied = true
      Task {
        try? await Task.sleep(for: .seconds(2))
        copied = false
      }
    } label: {
      Label {
        if copied { Text("Copied", tableName: "Yuyu") } else { title }
      } icon: {
        Image(icon: copied ? .check : .copy)
      }
    }
    .labelStyle(TintedLabelStyle())
  }
}

/// Compares the certificate a server sent with the fingerprint from IT; there is no way around it. `previous` is
/// the one trusted before, when the server has another now.
struct CertificateCheck: View {
  let certificate: X509CertificateInfo
  var previous: PinnedCertificate?
  let server: String
  let origin: String
  @Binding var fingerprint: String
  /// Goes back to the address, while the server is being added.
  var changeAddress: (() -> Void)?
  /// What the page's button does, for the keyboard's.
  let submit: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize
  @FocusState private var typing: Bool
  @State private var paused = false
  @State private var scanning = false

  private var comparison: FingerprintComparison {
    CertificateVerifier.compareFingerprints(serverHex: certificate.sha256Fingerprint, userInput: fingerprint)
  }

  /// What the page says of the text so far. One that is not whole yet is no mistake while it is typed.
  private var shown: FingerprintComparison {
    comparison == .invalidFormat && typing && !paused ? .empty : comparison
  }

  var body: some View {
    Section {
      if previous != nil {
        Banner(tone: .bad, icon: .alert) {
          VStack(alignment: .leading, spacing: 4) {
            let words = CompanyTrouble.certificateChanged(previous: previous, presented: certificate)
              .words(server: server, host: host)
            Text(verbatim: words.title).fontWeight(.semibold)
            Text(verbatim: words.text ?? "")
            Text("Get the new fingerprint from IT. You can go on only if it matches.", tableName: "Yuyu")
              .fontWeight(.medium)
          }
          .fixedSize(horizontal: false, vertical: true)
        }
        .formBareRow()
      } else {
        Banner(tone: .warn, icon: .shield) {
          Text(verbatim: CompanyTrouble.unknownCertificate).fixedSize(horizontal: false, vertical: true)
        }
        .formBareRow()
      }
    }

    Section {
      CompanyFact(title: Text("Address", tableName: "Yuyu")) {
        VStack(alignment: textSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
          Text(verbatim: origin).font(Typography.mono(13, relativeTo: .footnote)).foregroundStyle(Palette.ink)
          if let changeAddress { ChangeAddressButton(action: changeAddress) }
        }
      }
    }

    fingerprints
    fromIT

    Section {
      CompanyFact(
        title: Text("Domain & validity", tableName: "Yuyu"),
        note: certificate.notAfter.map { yuyuText("Issued to \(host), valid until \($0.companyDay).") }
      ) {
        let fits = CertificateVerifier.matchesHost(certificate, host: host)
        if case .valid = CertificateVerifier.validity(of: certificate), fits {
          Pill(Text("OK", tableName: "Yuyu"), tone: .ok)
        } else {
          Pill(Text("Problem", tableName: "Yuyu"), tone: .bad)
        }
      }
      DisclosureGroup {
        CertificateFacts(certificate, checked: comparison == .matched)
        CopyRow(title: Text("Copy details", tableName: "Yuyu")) {
          certificate.details(origin: origin, checked: comparison == .matched)
        }
      } label: {
        Text("Details", tableName: "Yuyu").foregroundStyle(Palette.ink)
      }
    }
  }

  private var host: String { CanonicalOrigin.host(of: origin) ?? origin }

  @ViewBuilder private var fingerprints: some View {
    Section {
      if let previous {
        fingerprintBox(
          Text("Fingerprint you trusted", tableName: "Yuyu"),
          groups: CertificateVerifier.fingerprintGroups(previous.sha256Fingerprint).map { ($0, false) },
          hex: previous.sha256Fingerprint, old: true)
        fingerprintBox(
          Text("Fingerprint received now", tableName: "Yuyu"),
          groups: CertificateVerifier.diffFingerprintGroups(
            previousHex: previous.sha256Fingerprint, presentedHex: certificate.sha256Fingerprint),
          hex: certificate.sha256Fingerprint)
      } else {
        fingerprintBox(
          Text("Fingerprint from the server", tableName: "Yuyu"),
          groups: CertificateVerifier.fingerprintGroups(certificate.sha256Fingerprint).map { ($0, false) },
          hex: certificate.sha256Fingerprint)
      }
    }
  }

  /// A fingerprint in four lines of four groups, the ones that changed in red.
  private func fingerprintBox(
    _ title: Text, groups: [(group: String, changed: Bool)], hex: String, old: Bool = false
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      title.foregroundStyle(old ? Palette.ink2 : Palette.ink)
      VStack(alignment: .leading, spacing: 5) {
        ForEach(0..<4, id: \.self) { row in
          HStack(spacing: 8) {
            ForEach(Array(groups.dropFirst(row * 4).prefix(4).enumerated()), id: \.offset) { _, item in
              Text(verbatim: item.group)
                .font(Typography.mono(14, relativeTo: .footnote))
                .fontWeight(item.changed ? .semibold : .regular)
                .foregroundStyle(item.changed ? Palette.danger : old ? Palette.ink3 : Palette.ink)
            }
          }
        }
      }
      .lineLimit(1)
      .minimumScaleFactor(0.5)
      .modifier(FingerprintFrame(edge: groups.contains(where: \.changed) ? Palette.dangerBorder : Palette.line))
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityValue(Text(verbatim: CertificateVerifier.voiceOverFingerprintLabel(hex)))
  }

  private var fromIT: some View {
    Section {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 8) {
          Group {
            if previous == nil {
              Text("Fingerprint from IT", tableName: "Yuyu")
            } else {
              Text("New fingerprint from IT", tableName: "Yuyu")
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 4)
          pill
        }

        Text("Get it in person, by phone or in a ticket, not from this page.", tableName: "Yuyu")
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)

        TextField(
          text: $fingerprint, prompt: Text("Paste the fingerprint from IT", tableName: "Yuyu"), axis: .vertical
        ) {
          Text("Fingerprint from IT", tableName: "Yuyu")
        }
        .font(Typography.mono(14, relativeTo: .footnote))
        // As far apart as the server's own above, to compare them line by line.
        .lineSpacing(5)
        .focused($typing)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .submitLabel(.next)
        .lineLimit(2...6)
        .modifier(FingerprintFrame(edge: edge, width: shown == .empty ? 0.5 : 1.5, fill: Palette.subtle))

        SetupInputButtons(isEmpty: fingerprint.isEmpty, paste: { read($0) }, scan: { scanning = true }) {
          fingerprint = ""
        }

        if let advice {
          Text(verbatim: advice.text)
            .font(Typography.facts)
            .foregroundStyle(advice.tone.ink)
            .fixedSize(horizontal: false, vertical: true)
            .transition(.opacity)
        }

        if previous == nil {
          DisclosureGroup {
            Text("Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked.", tableName: "Yuyu")
              .font(Typography.facts)
              .foregroundStyle(Palette.ink2)
              .fixedSize(horizontal: false, vertical: true)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.top, 4)
          } label: {
            Text("Don’t have a fingerprint?", tableName: "Yuyu")
              .font(Typography.scaled(14, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
          }
        }
      }
      .padding(.vertical, 4)
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: shown)
      .onChange(of: fingerprint) { old, new in typed(old, new) }
      .onChange(of: shown) { announce(shown) }
      .task(id: fingerprint) {
        paused = false
        try? await Task.sleep(for: .seconds(1.2))
        if !Task.isCancelled { paused = true }
      }
      .sheet(isPresented: $scanning) {
        SetupScannerSheet(found: { read($0, scanned: true) }) { read($0) }
      }
      // The field grows a line at a time, and what comes of the text is said under it.
      .keptInSight(id: "fingerprint", while: typing, growing: [fingerprint.count { $0 == "\n" }, shown])
    }
  }

  @ViewBuilder private var pill: some View {
    switch shown {
    case .matched: Pill(Text("They match", tableName: "Yuyu"), tone: .ok).transition(.opacity)
    case .mismatched: Pill(Text("They don’t match", tableName: "Yuyu"), tone: .bad).transition(.opacity)
    case .invalidFormat: Pill(Text("Invalid format", tableName: "Yuyu"), tone: .warn).transition(.opacity)
    case .empty, .copiedFromPage: EmptyView()
    }
  }

  private var edge: Color {
    switch shown {
    case .empty: Palette.lineStrong
    case .matched: Palette.success
    case .mismatched: Palette.danger
    case .invalidFormat, .copiedFromPage: Palette.warning
    }
  }

  private var advice: (text: String, tone: Tone)? {
    switch shown {
    case .empty, .matched: nil
    case .mismatched: (yuyuText("Don’t go on. This may not be your company’s server. Check with IT."), .bad)
    case .copiedFromPage: (yuyuText("That’s the fingerprint from this page. Use the one IT gave you."), .warn)
    case .invalidFormat: (yuyuText("Paste the full fingerprint from IT."), .warn)
    }
  }

  /// Takes the fingerprint in a text from IT; false when there is none. What was pasted shows anyway, with what is
  /// wrong with it.
  @discardableResult
  private func read(_ text: String, scanned: Bool = false) -> Bool {
    if let found = CertificateVerifier.extractSetupInput(text).fingerprint {
      fingerprint = CertificateVerifier.formatFingerprintPhoneLines(found).joined(separator: "\n")
      typing = false
      return true
    }
    if !scanned { fingerprint = text.trimmingCharacters(in: .whitespacesAndNewlines) }
    return false
  }

  /// Sets typed text in groups of four, as the page shows the server's, and takes the return key as the page's
  /// button.
  private func typed(_ old: String, _ new: String) {
    // Only at the end of the text, where the cursor stays put.
    guard new.count == old.count + 1, new.hasPrefix(old), let last = new.last else { return }
    if last.isNewline {
      fingerprint = old
      if comparison == .matched { submit() } else { typing = false }
      return
    }
    let digits = new.filter(\.isHexDigit)
    guard last.isHexDigit, digits.count <= 64, new.allSatisfy({ $0.isHexDigit || $0.isWhitespace }) else { return }
    var text = ""
    for (index, digit) in digits.enumerated() {
      if index > 0 && index % 16 == 0 { text += "\n" } else if index > 0 && index % 4 == 0 { text += " " }
      text.append(digit)
    }
    if text != new { fingerprint = text }
  }

  private func announce(_ result: FingerprintComparison) {
    let text: String? =
      switch result {
      case .matched: yuyuText("They match")
      case .mismatched: yuyuText("They don’t match")
      case .invalidFormat: yuyuText("Invalid format")
      case .copiedFromPage: advice?.text
      case .empty: nil
      }
    if let text { AccessibilityNotification.Announcement(text).post() }
  }
}

private struct FingerprintFrame: ViewModifier {
  var edge: Color
  var width: CGFloat = 0.5
  var fill = Palette.codeBlock

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
    content
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(fill, in: shape)
      .overlay(shape.strokeBorder(edge, lineWidth: width))
  }
}

/// Under the address on a page that can go back to change it.
struct ChangeAddressButton: View {
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Text("Change", tableName: "Yuyu")
        .font(Typography.scaled(14, .medium, relativeTo: .footnote))
        .foregroundStyle(Palette.primaryInk)
        .contentShape(Rectangle().inset(by: -10))
    }
    .buttonStyle(.plain)
  }
}

// MARK: - Installing one

/// How to put the company's certificate on this device, step by step, for a server whose certificate iOS does not
/// know and refuses whatever the user confirms.
struct InstallCertificate: View {
  let certificate: X509CertificateInfo
  let origin: String
  /// It was tried again, and iOS still does not know it.
  var stillUnknown = false

  var body: some View {
    Section {
      CompanyMessageHead(words: CompanyTrouble.certificateNotInstalled(certificate).words(server: "", host: ""))
        .padding(.vertical, 12)
        .formBareRow(inset: 0)
      if stillUnknown {
        Banner(tone: .warn, icon: .alert) {
          Text(
            "This certificate still isn’t recognized. Check that the switch in step 3 is on.", tableName: "Yuyu"
          )
          .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.bottom, 12)
        .formBareRow()
        .transition(.opacity)
      }
    }
    Section {
      step(1, yuyuText("Ask IT for your company’s configuration profile and open it on this \(device)."))
      step(2, yuyuText("Open Settings, tap Profile Downloaded near the top, then tap Install."))
      step(
        3,
        yuyuText(
          "In Settings › General › About › Certificate Trust Settings, turn on your company’s certificate."))
    }
    Section {
      CopyRow(title: Text("Copy a note for IT", tableName: "Yuyu")) { note }
    }
  }

  private var device: String { UIDevice.current.model }

  private func step(_ number: Int, _ text: String) -> some View {
    OnboardingNumbered(number: number, text: Text(verbatim: text).foregroundStyle(Palette.ink))
      .padding(.vertical, 4)
      .accessibilityElement(children: .combine)
  }

  /// What IT needs to make the profile, with what iOS asks of a certificate.
  private var note: String {
    [
      yuyuText("This \(device) can’t connect to \(origin) because it doesn’t know the server’s certificate."),
      yuyuText(
        "Send a configuration profile with the root certificate that issued it, or install it through device management."
      ),
      yuyuText(
        "iOS also asks that the certificate is valid for 825 days or less, lists the server’s name under Subject Alternative Name, allows server authentication, uses RSA of at least 2048 bits or ECC of at least 256 bits, and is signed with SHA-256 or stronger."
      ),
      certificate.details(origin: origin, checked: false),
    ].joined(separator: "\n\n")
  }
}

// MARK: - Text from IT

/// The ways besides typing to fill in what IT sent: paste it, or scan its code.
struct SetupInputButtons: View {
  let isEmpty: Bool
  let paste: (String) -> Void
  let scan: () -> Void
  let clear: () -> Void

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { buttons }
      VStack(alignment: .leading, spacing: 8) { buttons }
    }
  }

  @ViewBuilder private var buttons: some View {
    SetupPasteButton(paste: paste).buttonBorderShape(.roundedRectangle(radius: 9)).controlSize(.small)
    Button(action: scan) {
      Label {
        Text("Scan QR", tableName: "Yuyu")
      } icon: {
        Image(icon: .scan)
      }
    }
    .buttonStyle(.secondary(.small))
    if !isEmpty {
      Button(action: clear) { Text("Clear", tableName: "Yuyu") }.buttonStyle(.ghost(.small))
    }
  }
}

/// The system's own button, so nobody is asked whether Yuyu Code may paste.
private struct SetupPasteButton: View {
  let paste: (String) -> Void

  var body: some View {
    PasteButton(payloadType: String.self) { texts in
      Task { @MainActor in paste(texts.first ?? "") }
    }
    .labelStyle(.titleAndIcon)
    .tint(Palette.control)
  }
}

/// Scans the code IT made for a server. `found` takes its text and answers whether it was one; without a camera
/// the text is pasted instead.
struct SetupScannerSheet: View {
  let found: (String) -> Bool
  let paste: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var access = CameraAccess.checking
  @State private var scans = 0
  @State private var notFromIT = false

  var body: some View {
    NavigationStack {
      Group {
        switch access {
        case .checking: Color.clear
        case .ready: scanner
        case .denied: noCamera(yuyuText("No camera access"))
        case .unsupported: noCamera(yuyuText("This device can’t scan codes"))
        }
      }
      .navigationTitle(Text("Scan QR", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
      }
    }
    .yuyuProtectedSurface()
    .yuyuSheet()
    .task { access = await CameraAccess.request() }
  }

  private var scanner: some View {
    QRScanner(scans: scans) { text in
      if found(text) {
        dismiss()
      } else {
        notFromIT = true
        scans += 1
      }
    }
    .ignoresSafeArea()
    .overlay(alignment: .bottom) {
      if notFromIT {
        Text("That isn’t the QR code from your IT.", tableName: "Yuyu")
          .font(.subheadline)
          .foregroundStyle(ViewerPalette.text)
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .yuyuGlass(in: RoundedRectangle(cornerRadius: 20, style: .continuous), fallback: .darkOverlay)
          .padding(24)
      }
    }
    .onChange(of: notFromIT) {
      AccessibilityNotification.Announcement(yuyuText("That isn’t the QR code from your IT.")).post()
    }
  }

  private func noCamera(_ title: String) -> some View {
    ScrollView {
      CompanyMessage(
        words: CompanyWords(
          icon: .camera, tone: .warn, title: title, text: yuyuText("You can paste the setup text from IT instead."))
      ) {
        SetupPasteButton { text in
          paste(text)
          dismiss()
        }
        .buttonBorderShape(.capsule)
        .controlSize(.large)
      }
    }
  }
}
