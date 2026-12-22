import SwiftUI
import UIKit
import YuyuKit

/// Full-page TLS certificate verification and inspection screen for company servers.
/// Uses `.yuyuProtectedSurface()` so custom themes cannot alter security colors or typography.
/// Both first-time unrecognized certificates and changed certificates require matching the
/// fingerprint provided by IT — there is no bypass checkbox.
struct CertificateVerifyView: View {
  enum Mode {
    case firstTrust(
      origin: String,
      host: String,
      serverName: String?,
      certificate: X509CertificateInfo,
      initialExpectedFingerprint: String = "",
      onTrust: (PinnedCertificate) -> Void,
      onCancel: () -> Void
    )
    case changedPin(
      origin: String,
      host: String,
      serverName: String,
      previous: PinnedCertificate,
      presented: X509CertificateInfo,
      initialExpectedFingerprint: String = "",
      onTrust: (PinnedCertificate) -> Void,
      onCancel: () -> Void
    )
    case rejected(
      origin: String,
      host: String,
      serverName: String?,
      reason: CertificateRejectionReason,
      certificate: X509CertificateInfo?,
      onRetry: (() -> Void)?,
      onClose: () -> Void
    )
    case inspect(
      instance: ServerInstance,
      certificate: X509CertificateInfo?,
      onReverify: (() -> Void)?
    )
  }

  let mode: Mode

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var expectedFingerprint: String
  @FocusState private var fingerprintFocused: Bool
  @State private var showDetails = false
  @State private var showNoFingerprintHelp = false
  @State private var copiedDetails = false
  @State private var scanningQR = false
  @State private var cameraAccess: CameraAccess = .checking
  @State private var scanCount = 0

  init(mode: Mode) {
    self.mode = mode
    switch mode {
    case .firstTrust(_, _, _, _, let initial, _, _):
      _expectedFingerprint = State(initialValue: initial)
    case .changedPin(_, _, _, _, _, let initial, _, _):
      _expectedFingerprint = State(initialValue: initial)
    case .rejected, .inspect:
      _expectedFingerprint = State(initialValue: "")
    }
  }

  private var certificate: X509CertificateInfo? {
    switch mode {
    case .firstTrust(_, _, _, let cert, _, _, _): cert
    case .changedPin(_, _, _, _, let presented, _, _, _): presented
    case .rejected(_, _, _, _, let cert, _, _): cert
    case .inspect(_, let cert, _): cert
    }
  }

  private var pinnedRecord: PinnedCertificate? {
    switch mode {
    case .changedPin(_, _, _, let previous, _, _, _, _): previous
    case .inspect(let instance, _, _): instance.pinnedCertificate
    case .firstTrust, .rejected: nil
    }
  }

  private var hostName: String {
    switch mode {
    case .firstTrust(_, let host, _, _, _, _, _): host
    case .changedPin(_, let host, _, _, _, _, _, _): host
    case .rejected(_, let host, _, _, _, _, _): host
    case .inspect(let instance, _, _): instance.displayHost
    }
  }

  private var displayServerName: String {
    switch mode {
    case .firstTrust(_, let host, let name, _, _, _, _): name ?? host
    case .changedPin(_, _, let name, _, _, _, _, _): name
    case .rejected(_, let host, let name, _, _, _, _): name ?? host
    case .inspect(let instance, _, _): instance.name
    }
  }

  private var originString: String {
    switch mode {
    case .firstTrust(let origin, _, _, _, _, _, _): origin
    case .changedPin(let origin, _, _, _, _, _, _, _): origin
    case .rejected(let origin, _, _, _, _, _, _): origin
    case .inspect(let instance, _, _): instance.origin
    }
  }

  private var decision: CertificateTrustDecision? {
    switch mode {
    case .firstTrust(_, let host, _, let cert, _, _, _):
      CertificateVerifier.evaluate(presented: cert, forHost: host, systemTrusted: false, previousPin: nil)
    case .changedPin(_, let host, _, let previous, let presented, _, _, _):
      CertificateVerifier.evaluate(presented: presented, forHost: host, systemTrusted: false, previousPin: previous)
    case .rejected(_, _, _, let reason, let cert, _, _):
      .rejected(reason, cert)
    case .inspect:
      nil
    }
  }

  private var fingerprintComparison: FingerprintComparison {
    guard let serverHex = certificate?.sha256Fingerprint ?? pinnedRecord?.sha256Fingerprint else {
      return .empty
    }
    return CertificateVerifier.compareFingerprints(serverHex: serverHex, userInput: expectedFingerprint)
  }

  private var canConfirm: Bool {
    guard let decision else { return false }
    return CertificateVerifier.canUserConfirmTrust(
      decision: decision,
      pastedFingerprintComparison: fingerprintComparison)
  }

  /// Whether the fingerprint shown was compared with one from IT, now or when the server was added.
  private var isChecked: Bool {
    switch mode {
    case .firstTrust, .changedPin: fingerprintComparison == .matched
    case .rejected: false
    case .inspect: true
    }
  }

  private var isInteractiveTrustFlow: Bool {
    switch mode {
    case .firstTrust, .changedPin: true
    case .rejected, .inspect: false
    }
  }

  private var isChangedMode: Bool {
    if case .changedPin = mode { return true }
    return false
  }

  var body: some View {
    Form {
      headerBannerSection

      if case .changedPin(_, _, _, let previous, let presented, _, _, _) = mode {
        changedFingerprintsSection(previous: previous, presented: presented)
        itComparisonSection
        detailsDisclosureSection(
          issuer: presented.issuerSummary,
          notBefore: presented.notBefore,
          notAfter: presented.notAfter,
          hex: presented.sha256Fingerprint,
          dnsNames: presented.dnsNames + presented.ipAddresses)
      } else if let cert = certificate {
        fingerprintSection(cert: cert)
        if isInteractiveTrustFlow {
          itComparisonSection
        }
        summaryValiditySection(
          host: hostName,
          notAfter: cert.notAfter,
          validity: CertificateVerifier.validity(of: cert),
          hostMatches: CertificateVerifier.matchesHost(cert, host: hostName))
        detailsDisclosureSection(
          issuer: cert.issuerSummary,
          notBefore: cert.notBefore,
          notAfter: cert.notAfter,
          hex: cert.sha256Fingerprint,
          dnsNames: cert.dnsNames + cert.ipAddresses)
      } else if let pin = pinnedRecord {
        inspectPinnedSection(pin: pin)
        detailsDisclosureSection(
          issuer: pin.issuerSummary,
          notBefore: pin.notBefore,
          notAfter: pin.notAfter,
          hex: pin.sha256Fingerprint,
          dnsNames: [pin.host])
      } else if case .inspect(let instance, nil, _) = mode {
        Section {
          HStack(spacing: 12) {
            Tile(icon: .shieldCheck, tone: .ok, size: .regular)
            VStack(alignment: .leading, spacing: 2) {
              Text("Trusted by this phone", tableName: "Yuyu")
                .font(Typography.scaled(16, .medium, relativeTo: .callout))
                .foregroundStyle(Palette.ink)
              Text(verbatim: instance.origin)
                .font(Typography.facts)
                .foregroundStyle(Palette.ink3)
            }
          }
          .padding(.vertical, 4)
        }
      }

      if case .inspect(_, _, let onReverify?) = mode {
        Section {
          Button(action: onReverify) {
            Label {
              Text("Check again", tableName: "Yuyu")
            } icon: {
              Image(icon: .refresh)
            }
          }
          .labelStyle(TintedLabelStyle())
        }
      }
    }
    .formPage(pageTitle)
    .yuyuProtectedSurface()
    .scrollDismissesKeyboard(.interactively)
    .interactiveDismissDisabled(isInteractiveTrustFlow)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      dockBar
    }
    .sheet(isPresented: $scanningQR) {
      qrScannerSheet
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: fingerprintComparison)
    .onChange(of: fingerprintComparison) { _, next in
      announceComparison(next)
    }
  }

  private var pageTitle: Text {
    switch mode {
    case .firstTrust: Text("Check the certificate", tableName: "Yuyu")
    case .changedPin: Text("Certificate changed", tableName: "Yuyu")
    case .rejected: Text("Certificate problem", tableName: "Yuyu")
    case .inspect: Text("Certificate", tableName: "Yuyu")
    }
  }

  // MARK: - Header Banner

  @ViewBuilder private var headerBannerSection: some View {
    switch mode {
    case .changedPin(_, _, let serverName, _, _, _, _, _):
      Section {
        Banner(tone: .bad, icon: .alert) {
          VStack(alignment: .leading, spacing: 4) {
            Text("\(serverName)’s certificate changed", tableName: "Yuyu")
              .fontWeight(.semibold)
            Text(
              "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
              tableName: "Yuyu"
            )
            .fixedSize(horizontal: false, vertical: true)
            Text(
              "Get the new fingerprint from IT. You can go on only if it matches.",
              tableName: "Yuyu"
            )
            .fontWeight(.medium)
            .padding(.top, 2)
            .fixedSize(horizontal: false, vertical: true)
          }
          .lineSpacing(2)
        }
        .padding(.top, 8)
        .formBareRow()
        .accessibilityElement(children: .combine)
      }

    case .rejected(_, let host, let serverName, let reason, _, _, _):
      Section {
        Banner(tone: .bad, icon: .xCircle) {
          VStack(alignment: .leading, spacing: 4) {
            rejectionTitle(for: reason, serverName: serverName ?? host)
              .fontWeight(.semibold)
            Text(verbatim: rejectionBody(for: reason, expectedHost: host))
              .fixedSize(horizontal: false, vertical: true)
            Text("Your own computers and sessions aren’t affected.", tableName: "Yuyu")
              .padding(.top, 2)
              .fixedSize(horizontal: false, vertical: true)
          }
          .lineSpacing(2)
        }
        .padding(.top, 8)
        .formBareRow()
        .accessibilityElement(children: .combine)
      }

    case .firstTrust:
      Section {
        Banner(tone: .warn, icon: .shield) {
          VStack(alignment: .leading, spacing: 4) {
            Text("Check the certificate", tableName: "Yuyu")
              .fontWeight(.semibold)
            Text(
              "This server uses your company’s own certificate, which this phone doesn’t know yet. Check it once to be sure it’s really your company’s server.",
              tableName: "Yuyu"
            )
            .fixedSize(horizontal: false, vertical: true)
          }
          .lineSpacing(2)
        }
        .padding(.top, 8)
        .formBareRow()
        .accessibilityElement(children: .combine)
      }

    case .inspect:
      EmptyView()
    }
  }

  // MARK: - Fingerprints

  private func fingerprintSection(cert: X509CertificateInfo) -> some View {
    Section {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .center, spacing: 10) {
          Image(icon: .fingerprint)
            .font(Typography.icon(19))
            .foregroundStyle(Palette.iconInk)
            .accessibilityHidden(true)
          Text("Fingerprint from the server", tableName: "Yuyu")
            .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
        }

        phoneFingerprintBox(lines: cert.formattedPhoneFingerprintLines, border: Palette.codeBlockRing)
          .accessibilityElement(children: .combine)
          .accessibilityLabel(Text("Fingerprint from the server", tableName: "Yuyu"))
          .accessibilityValue(Text(verbatim: CertificateVerifier.voiceOverFingerprintLabel(cert.sha256Fingerprint)))
      }
      .padding(.vertical, 4)
    }
  }

  private func changedFingerprintsSection(
    previous: PinnedCertificate,
    presented: X509CertificateInfo
  ) -> some View {
    let oldLines = CertificateVerifier.formatFingerprintPhoneLines(previous.sha256Fingerprint)
    let diffGroups = CertificateVerifier.diffFingerprintGroups(
      previousHex: previous.sha256Fingerprint,
      presentedHex: presented.sha256Fingerprint)
    return Section {
      VStack(alignment: .leading, spacing: 8) {
        Text("Fingerprint you trusted", tableName: "Yuyu")
          .font(Typography.scaled(14.5, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
        phoneFingerprintBox(lines: oldLines, border: Palette.line, textColor: Palette.ink3)
          .accessibilityElement(children: .combine)
          .accessibilityLabel(Text("Fingerprint you trusted", tableName: "Yuyu"))
          .accessibilityValue(Text(verbatim: CertificateVerifier.voiceOverFingerprintLabel(previous.sha256Fingerprint)))
      }
      .padding(.vertical, 4)

      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) {
          Image(icon: .fingerprint)
            .font(Typography.icon(18))
            .foregroundStyle(Palette.danger)
            .accessibilityHidden(true)
          Text("Fingerprint received now", tableName: "Yuyu")
            .font(Typography.scaled(15, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
        }

        VStack(alignment: .leading, spacing: 5) {
          ForEach(0..<4, id: \.self) { row in
            let slice = diffGroups.dropFirst(row * 4).prefix(4)
            HStack(spacing: 8) {
              ForEach(Array(slice.enumerated()), id: \.offset) { _, item in
                Text(verbatim: item.group)
                  .font(Typography.mono(14, relativeTo: .footnote))
                  .fontWeight(item.changed ? .semibold : .regular)
                  .foregroundStyle(item.changed ? Palette.danger : Palette.ink)
              }
            }
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.codeBlock, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(Palette.dangerBorder, lineWidth: 1)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("Fingerprint received now", tableName: "Yuyu"))
        .accessibilityValue(Text(verbatim: CertificateVerifier.voiceOverFingerprintLabel(presented.sha256Fingerprint)))
      }
      .padding(.vertical, 4)
    }
  }

  private func inspectPinnedSection(pin: PinnedCertificate) -> some View {
    Section {
      HStack(spacing: 12) {
        Tile(icon: .shieldCheck, tone: .ok, size: .regular)
        VStack(alignment: .leading, spacing: 2) {
          let checkedDate = pin.trustedAt.formatted(date: .abbreviated, time: .omitted)
          Text("Checked · \(checkedDate)", tableName: "Yuyu")
            .font(Typography.scaled(16, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
          let expiryDate = pin.notAfter.formatted(date: .abbreviated, time: .omitted)
          Text("Issued to \(pin.host), valid until \(expiryDate).", tableName: "Yuyu")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
        }
      }
      .padding(.vertical, 4)
    }
  }

  private func phoneFingerprintBox(
    lines: [String],
    border: Color,
    textColor: Color = Palette.ink
  ) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      ForEach(lines, id: \.self) { line in
        Text(verbatim: line)
          .font(Typography.mono(14, relativeTo: .footnote))
          .foregroundStyle(textColor)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.codeBlock, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(border, lineWidth: 1)
    )
  }

  // MARK: - IT Fingerprint Comparison (Required; No Checkbox Bypass)

  private var itComparisonSection: some View {
    Section {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .center, spacing: 8) {
          Image(icon: .shieldCheck)
            .font(Typography.icon(19))
            .foregroundStyle(comparisonIconColor)
            .accessibilityHidden(true)
          if isChangedMode {
            Text("New fingerprint from IT", tableName: "Yuyu")
              .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
          } else {
            Text("Fingerprint from IT", tableName: "Yuyu")
              .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
          }
          Spacer(minLength: 4)
          comparisonPill
        }

        Text(
          "Get it in person, by phone or in a ticket, not from this page.",
          tableName: "Yuyu"
        )
        .font(Typography.facts)
        .foregroundStyle(Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)

        TextField(
          String(localized: "Paste the fingerprint from IT", table: "Yuyu"),
          text: $expectedFingerprint,
          axis: .vertical
        )
        .font(Typography.mono(13.5, relativeTo: .footnote))
        .focused($fingerprintFocused)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .lineLimit(2...4)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(comparisonBorderColor, lineWidth: fingerprintComparison == .empty ? 0.5 : 1.5)
        )

        HStack(spacing: 8) {
          Button {
            if let pasted = UIPasteboard.general.string {
              let extracted = CertificateVerifier.extractSetupInput(pasted)
              if let fp = extracted.fingerprint {
                expectedFingerprint = CertificateVerifier.formatFingerprintPhoneLines(fp).joined(separator: "\n")
              } else {
                expectedFingerprint = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
              }
            }
          } label: {
            Label {
              Text("Paste", tableName: "Yuyu")
            } icon: {
              Image(icon: .copy)
            }
          }
          .buttonStyle(.secondary(.small))

          Button {
            openScanner()
          } label: {
            Label {
              Text("Scan QR", tableName: "Yuyu")
            } icon: {
              Image(icon: .scan)
            }
          }
          .buttonStyle(.secondary(.small))

          if !expectedFingerprint.isEmpty {
            Button {
              expectedFingerprint = ""
            } label: {
              Text("Clear", tableName: "Yuyu")
            }
            .buttonStyle(.ghost(.small))
          }
        }

        if fingerprintComparison == .mismatched {
          Text(
            "Don’t go on. This may not be your company’s server. Check with IT.",
            tableName: "Yuyu"
          )
          .font(Typography.facts)
          .foregroundStyle(Palette.danger)
          .fixedSize(horizontal: false, vertical: true)
        } else if fingerprintComparison == .copiedFromPage {
          Text(
            "That’s the fingerprint from this page. Use the one IT gave you.",
            tableName: "Yuyu"
          )
          .font(Typography.facts)
          .foregroundStyle(Palette.warning)
          .fixedSize(horizontal: false, vertical: true)
        } else if fingerprintComparison == .invalidFormat {
          Text(
            "Paste the full fingerprint from IT.",
            tableName: "Yuyu"
          )
          .font(Typography.facts)
          .foregroundStyle(Palette.warning)
          .fixedSize(horizontal: false, vertical: true)
        }

        if !isChangedMode {
          DisclosureGroup(isExpanded: $showNoFingerprintHelp) {
            Text(
              "Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked.",
              tableName: "Yuyu"
            )
            .font(Typography.facts)
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 4)
          } label: {
            Text("Don’t have a fingerprint?", tableName: "Yuyu")
              .font(Typography.scaled(14, .medium, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
          }
          .padding(.top, 2)
        }
      }
      .padding(.vertical, 4)
    }
  }

  // MARK: - Domain & Validity Summary + Collapsed Details

  private func summaryValiditySection(
    host: String,
    notAfter: Date?,
    validity: CertificateValidity,
    hostMatches: Bool
  ) -> some View {
    Section {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        if let notAfter {
          let expiryDate = notAfter.formatted(date: .abbreviated, time: .omitted)
          Text("Issued to \(host), valid until \(expiryDate).", tableName: "Yuyu")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
        } else {
          Text(verbatim: host)
            .font(Typography.facts)
            .foregroundStyle(Palette.ink2)
        }
        Spacer(minLength: 6)
        if case .valid = validity, hostMatches {
          Pill(Text("OK", tableName: "Yuyu"), tone: .ok)
        } else {
          Pill(Text("Problem", tableName: "Yuyu"), tone: .bad)
        }
      }
      .padding(.vertical, 2)
      .accessibilityElement(children: .combine)
    }
  }

  private func detailsDisclosureSection(
    issuer: String,
    notBefore: Date?,
    notAfter: Date?,
    hex: String,
    dnsNames: [String]
  ) -> some View {
    Section {
      DisclosureGroup(isExpanded: $showDetails) {
        LabeledContent {
          Text(verbatim: issuer)
            .foregroundStyle(Palette.ink2)
            .multilineTextAlignment(.trailing)
        } label: {
          Text("Issuer", tableName: "Yuyu")
        }

        if let notBefore, let notAfter {
          let start = notBefore.formatted(date: .abbreviated, time: .omitted)
          let end = notAfter.formatted(date: .abbreviated, time: .omitted)
          LabeledContent {
            Text(verbatim: "\(start) – \(end)")
              .foregroundStyle(Palette.ink2)
          } label: {
            Text("Valid", tableName: "Yuyu")
          }
        }

        if !dnsNames.isEmpty {
          LabeledContent {
            Text(verbatim: dnsNames.prefix(3).joined(separator: ", "))
              .font(Typography.mono(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink2)
              .multilineTextAlignment(.trailing)
          } label: {
            Text("Address", tableName: "Yuyu")
          }
        }

        VStack(alignment: .leading, spacing: 4) {
          Text("Full fingerprint (SHA-256)", tableName: "Yuyu")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
          let fingerprint = Text(verbatim: CertificateVerifier.formatFingerprintPhoneLines(hex).joined(separator: "\n"))
            .font(Typography.mono(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
          // Copied before it was checked, it could be pasted back as the one from IT.
          if isChecked { fingerprint.textSelection(.enabled) } else { fingerprint }
        }
        .padding(.vertical, 2)

        Button {
          copyDetails(issuer: issuer, notBefore: notBefore, notAfter: notAfter, hex: hex)
        } label: {
          Label {
            if copiedDetails {
              Text("Copied", tableName: "Yuyu")
            } else {
              Text("Copy details", tableName: "Yuyu")
            }
          } icon: {
            Image(icon: copiedDetails ? .check : .copy)
          }
        }
        .labelStyle(TintedLabelStyle())
      } label: {
        Text("Details", tableName: "Yuyu")
          .foregroundStyle(Palette.ink)
      }
    }
  }

  // MARK: - Dock Bar

  @ViewBuilder private var dockBar: some View {
    switch mode {
    case .firstTrust(let origin, let host, _, let cert, _, let onTrust, let onCancel):
      trustDock(
        secondaryTitle: Text("Cancel"),
        primaryTitle: Text("Trust and continue", tableName: "Yuyu"),
        onCancel: onCancel,
        onConfirm: {
          if let pin = cert.pinned(forOrigin: origin, host: host) {
            onTrust(pin)
          }
        })
    case .changedPin(let origin, let host, _, _, let presented, _, let onTrust, let onCancel):
      trustDock(
        secondaryTitle: Text("Not now", tableName: "Yuyu"),
        primaryTitle: Text("Trust new certificate", tableName: "Yuyu"),
        onCancel: onCancel,
        onConfirm: {
          if let pin = presented.pinned(forOrigin: origin, host: host) {
            onTrust(pin)
          }
        })
    case .rejected(_, _, _, let reason, let cert, let onRetry, let onClose):
      VStack(spacing: 8) {
        if let onRetry, case .expired = reason {
          Button(action: onRetry) {
            Text("Try again").lineLimit(nil).fixedSize(horizontal: false, vertical: true)
          }
          .buttonStyle(.primary(.large, fill: true))
        } else if let onRetry, case .notYetValid = reason {
          Button(action: onRetry) {
            Text("Try again").lineLimit(nil).fixedSize(horizontal: false, vertical: true)
          }
          .buttonStyle(.primary(.large, fill: true))
        }

        let stacked = dynamicTypeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
          if let cert {
            Button {
              copyDetails(
                issuer: cert.issuerSummary,
                notBefore: cert.notBefore,
                notAfter: cert.notAfter,
                hex: cert.sha256Fingerprint)
            } label: {
              if copiedDetails {
                Text("Copied", tableName: "Yuyu")
              } else {
                Text("Copy details", tableName: "Yuyu")
              }
            }
            .buttonStyle(.secondary(.large, fill: true))
          }
          Button(action: onClose) {
            if case .hostnameMismatch = reason {
              Text("Change address", tableName: "Yuyu")
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
            } else {
              Text("Back", tableName: "Yuyu")
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .buttonStyle(.secondary(.large, fill: true))
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .padding(.bottom, 12)
      .background(.ultraThinMaterial)
      .overlay(alignment: .top) { Palette.line.frame(height: 0.5) }
    case .inspect:
      EmptyView()
    }
  }

  private func trustDock(
    secondaryTitle: Text,
    primaryTitle: Text,
    onCancel: @escaping () -> Void,
    onConfirm: @escaping () -> Void
  ) -> some View {
    VStack(spacing: 8) {
      Text(
        "Nothing about your account is sent until you confirm.",
        tableName: "Yuyu"
      )
      .font(Typography.scaled(12.5, relativeTo: .caption))
      .foregroundStyle(Palette.ink3)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)

      let stacked = dynamicTypeSize.isAccessibilitySize
      let layout = stacked ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
      layout {
        Button(action: onCancel) {
          secondaryTitle
            .lineLimit(nil)
            .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(.secondary(.large, fill: true))

        Button(action: onConfirm) {
          primaryTitle
            .lineLimit(nil)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(.primary(.large, fill: true))
        .disabled(!canConfirm)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 10)
    .padding(.bottom, 12)
    .background(.ultraThinMaterial)
    .overlay(alignment: .top) { Palette.line.frame(height: 0.5) }
  }

  // MARK: - QR Scanner for IT Fingerprint

  private func openScanner() {
    scanningQR = true
    cameraAccess = .checking
    Task { cameraAccess = await CameraAccess.request() }
  }

  private var qrScannerSheet: some View {
    NavigationStack {
      Group {
        switch cameraAccess {
        case .checking:
          ProgressView()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .ready:
          QRScanner(scans: scanCount) { payload in
            let extracted = CertificateVerifier.extractSetupInput(payload)
            if let fp = extracted.fingerprint {
              expectedFingerprint = CertificateVerifier.formatFingerprintPhoneLines(fp).joined(separator: "\n")
              scanningQR = false
            } else {
              scanCount += 1
            }
          }
          .ignoresSafeArea()
        case .denied, .unsupported:
          VStack(spacing: 16) {
            ContentUnavailableView(
              verbatim: String(localized: "No camera access", table: "Yuyu"),
              image: .scan,
              description: Text(
                "No camera access. You can paste the setup text from IT instead.",
                tableName: "Yuyu"))
            Button {
              if let pasted = UIPasteboard.general.string {
                let extracted = CertificateVerifier.extractSetupInput(pasted)
                if let fp = extracted.fingerprint {
                  expectedFingerprint = CertificateVerifier.formatFingerprintPhoneLines(fp).joined(separator: "\n")
                } else {
                  expectedFingerprint = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
                }
              }
              scanningQR = false
            } label: {
              Text("Paste", tableName: "Yuyu")
            }
            .buttonStyle(.primary(.regular))
          }
          .padding()
        }
      }
      .navigationTitle(Text("Scan QR", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { scanningQR = false }
        }
      }
    }
  }

  // MARK: - Helpers

  @ViewBuilder private var comparisonPill: some View {
    switch fingerprintComparison {
    case .empty:
      EmptyView()
    case .matched:
      Pill(Text("They match", tableName: "Yuyu"), tone: .ok)
    case .mismatched:
      Pill(Text("They don’t match", tableName: "Yuyu"), tone: .bad)
    case .invalidFormat, .copiedFromPage:
      Pill(Text("Check format", tableName: "Yuyu"), tone: .warn)
    }
  }

  private var comparisonIconColor: Color {
    switch fingerprintComparison {
    case .matched: Palette.success
    case .mismatched: Palette.danger
    case .invalidFormat, .copiedFromPage: Palette.warning
    case .empty: Palette.iconInk
    }
  }

  private var comparisonBorderColor: Color {
    switch fingerprintComparison {
    case .matched: Palette.success
    case .mismatched: Palette.danger
    case .invalidFormat, .copiedFromPage: Palette.warning
    case .empty: Palette.lineStrong
    }
  }

  private func announceComparison(_ next: FingerprintComparison) {
    let message: String? =
      switch next {
      case .matched: String(localized: "They match", table: "Yuyu")
      case .mismatched: String(localized: "They don’t match", table: "Yuyu")
      case .empty, .invalidFormat, .copiedFromPage: nil
      }
    if let message {
      UIAccessibility.post(notification: .announcement, argument: message)
    }
  }

  private func copyDetails(issuer: String, notBefore: Date?, notAfter: Date?, hex: String) {
    UIPasteboard.general.string = CertificateVerifier.details(
      origin: originString, issuer: issuer, notBefore: notBefore, notAfter: notAfter, sha256: hex, checked: isChecked)
    copiedDetails = true
    Task {
      try? await Task.sleep(for: .seconds(2))
      copiedDetails = false
    }
  }

  @ViewBuilder private func rejectionTitle(for reason: CertificateRejectionReason, serverName: String) -> some View {
    switch reason {
    case .hostnameMismatch, .originHostMismatch:
      Text("This certificate isn’t for this address", tableName: "Yuyu")
    case .expired:
      Text("\(serverName)’s certificate has expired", tableName: "Yuyu")
    case .notYetValid:
      Text("\(serverName)’s certificate isn’t valid yet", tableName: "Yuyu")
    case .unreadableValidity, .unreadableCertificate:
      Text("Couldn’t read this certificate", tableName: "Yuyu")
    case .managedCertificateMismatch:
      Text("This certificate doesn’t match your company’s settings", tableName: "Yuyu")
    }
  }

  private func rejectionBody(for reason: CertificateRejectionReason, expectedHost: String) -> String {
    switch reason {
    case .hostnameMismatch(let expected, let presented):
      let certHost = presented.first ?? "?"
      return String(
        localized:
          "It’s issued to \(certHost), but you’re connecting to \(expected). This may be the wrong server, so Yuyu Code stopped and sent nothing.",
        table: "Yuyu")
    case .originHostMismatch:
      return String(
        localized: "This may be the wrong server, so Yuyu Code stopped and sent nothing.",
        table: "Yuyu")
    case .expired(let date):
      let dateText = date.formatted(date: .abbreviated, time: .omitted)
      return String(
        localized: "It expired on \(dateText). Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing.",
        table: "Yuyu")
    case .notYetValid:
      return String(
        localized: "This phone’s clock may be wrong. Check the date and time, then try again.",
        table: "Yuyu")
    case .unreadableValidity, .unreadableCertificate:
      return String(
        localized: "Yuyu Code couldn’t read the server’s certificate and stopped before sending anything.",
        table: "Yuyu")
    case .managedCertificateMismatch:
      return String(
        localized:
          "This phone is locked to a specific certificate by your company. Yuyu Code stopped and sent nothing. Ask IT for help.",
        table: "Yuyu")
    }
  }
}
