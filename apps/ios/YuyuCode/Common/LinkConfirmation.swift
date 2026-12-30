import YuyuKit
import Observation
import SwiftUI
import UIKit

/// A web link tapped in a reply, asked about before it opens: the site large, the whole address
/// under it with the site in bold. Only http and https ask; the page names where it really goes when
/// text before an @ makes it look like another site.
///
/// It also decides where every other link goes, since a company server may keep public ones in.
@MainActor
@Observable
final class LinkConfirmation {
  static let shared = LinkConfirmation()

  fileprivate var pending: PendingLink?
  /// The pages that can show the question, the one in front last.
  fileprivate var hosts: [UUID] = []
  private var instance = ServerInstance.official()
  private var policy = InstancePolicy.evaluate(instance: .official(), appVersion: "1.0.0")

  struct PendingLink: Identifiable {
    let id = UUID()
    let url: URL
  }

  /// Takes the server in use, whose rules say which links may leave the app.
  func update(instance: ServerInstance, policy: InstancePolicy) {
    self.instance = instance
    self.policy = policy
  }

  /// Whether a link may leave the app at all.
  func mayOpen(_ url: URL) -> Bool {
    InstanceEgressGuard.opensDirectly(url, instance: instance, policy: policy)
  }

  /// Whether a web link has a host and can be shown for confirmation.
  static func isWebLink(_ url: URL) -> Bool {
    ReplyLinkSafety.isConfirmableWebLink(url)
  }

  /// Asks about a web link; anything else is not for this page.
  func ask(_ url: URL) -> Bool {
    guard Self.isWebLink(url) else { return false }
    pending = PendingLink(url: url)
    return true
  }

  /// Where a link goes that no page of the app takes: to the system, or to the page saying why it stays.
  func route(_ url: URL) -> OpenURLAction.Result {
    if mayOpen(url) { return .systemAction }
    return ask(url) ? .handled : .discarded
  }
}

extension View {
  /// Shows the confirmation for a link: at the root, and in a sheet with links of its own, since a page
  /// can show nothing over a sheet it has up.
  func linkConfirmation() -> some View {
    modifier(LinkConfirmationHost())
  }
}

private struct LinkConfirmationHost: ViewModifier {
  @State private var confirmation = LinkConfirmation.shared
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .sheet(item: link) { link in
        LinkConfirmationSheet(url: link.url)
      }
      .onAppear { confirmation.hosts.append(id) }
      .onDisappear { confirmation.hosts.removeAll { $0 == id } }
  }

  /// The link asked about, while this page is the one in front.
  private var link: Binding<LinkConfirmation.PendingLink?> {
    Binding(
      get: { confirmation.hosts.last == id ? confirmation.pending : nil },
      set: { confirmation.pending = $0 })
  }
}

private struct LinkConfirmationSheet: View {
  let url: URL
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @State private var height: CGFloat = 260
  @ScaledMetric(relativeTo: .title2) private var domainSize: CGFloat = 22

  /// Whether the company server in use keeps public links from opening.
  private var blockedByPrivateServer: Bool { !LinkConfirmation.shared.mayOpen(url) }

  /// The site, without a leading www.
  private var site: String {
    let host = url.host(percentEncoded: false) ?? ""
    return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
  }

  /// What a reader takes for the site when the address has a user part, as in
  /// `https://github.com@example.net`.
  private var lookalike: String? {
    guard let user = url.user(percentEncoded: false), !user.isEmpty else { return nil }
    return user
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 12) {
        Group {
          if let icon = SiteIcons.shared.icon(for: url) {
            Image(uiImage: icon).resizable().frame(width: 20, height: 20)
          } else {
            Image(icon: .globe).font(Typography.icon(16, .medium)).accessibilityHidden(true)
              .foregroundStyle(Palette.ink2)
          }
        }
        .frame(width: 40, height: 40)
        .background(Palette.codeBlock, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: site)
            .font(.system(size: domainSize, weight: .semibold))
            .tracking(-0.4)
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
            .truncationMode(.middle)
          if blockedByPrivateServer {
            Text("This is a public link, so it wasn’t opened.", tableName: "Yuyu")
              .font(.footnote)
              .foregroundStyle(Palette.ink3)
          } else {
            Text("Open this link?")
              .font(.footnote)
              .foregroundStyle(Palette.ink3)
          }
        }
      }
      Text(address)
        .font(Typography.mono(12.5, relativeTo: .footnote))
        .foregroundStyle(Palette.ink2)
        .lineSpacing(2)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Palette.codeBlock, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .padding(.top, 14)
      if let lookalike {
        HStack(alignment: .top, spacing: 8) {
          Image(icon: .alert).font(Typography.icon(13, .medium)).accessibilityHidden(
            true)
          Text("This link goes to \(site), not \(lookalike).")
        }
        .font(.footnote)
        .foregroundStyle(Palette.warning)
        .padding(.top, 10)
      }
      HStack(spacing: 10) {
        Button("Cancel") { dismiss() }
          .buttonStyle(.secondary(.large, fill: true))
        if blockedByPrivateServer {
          Button {
            UIPasteboard.general.string = url.absoluteString
            dismiss()
          } label: {
            Text("Copy link", tableName: "Yuyu")
          }
          .buttonStyle(.primary(.large, fill: true))
        } else {
          Button("Open") {
            dismiss()
            openURL(url)
          }
          .buttonStyle(.primary(.large, fill: true))
        }
      }
      .padding(.top, 16)
    }
    .padding(.horizontal, 18)
    .padding(.top, 24)
    .padding(.bottom, 12)
    .onGeometryChange(for: CGFloat.self) {
      GeometrySafety.nonNegativeFinite($0.size.height)
    } action: { measured in
      guard measured > 0, GeometrySafety.valueChangedMeaningfully(from: height, to: measured) else { return }
      height = measured
    }
    .presentationDetents([.height(GeometrySafety.detentHeight(height, fallback: 260))])
    .presentationDragIndicator(.visible)
    .presentationBackground(Palette.card)
  }

  /// The whole address, the site in bold.
  private var address: AttributedString {
    var text = AttributedString(url.absoluteString)
    if let host = url.host(percentEncoded: true), let range = text.range(of: host) {
      text[range].font = Typography.mono(12.5, relativeTo: .footnote).weight(.semibold)
      text[range].foregroundColor = Palette.ink
    }
    return text
  }
}
