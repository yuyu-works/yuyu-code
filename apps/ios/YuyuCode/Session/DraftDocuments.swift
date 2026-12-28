import SwiftUI
import YuyuKit

/// The artifacts that go with a draft, side by side over its text; a tap opens one or leaves it out.
struct DraftDocuments: View {
  let attachments: DraftAttachments
  @Environment(AppModel.self) private var app

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 7) {
        ForEach(attachments.documents, id: \.link) { document in
          PopButton(items: { menu(document) }) { DraftDocumentChip(title: document.title) }
            .buttonStyle(.plain)
        }
      }
    }
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
  }

  private func menu(_ document: (link: String, title: String)) -> [PopItem] {
    [
      .row(String(localized: "Open"), icon: .doc) {
        if let link = URL(string: document.link).flatMap(ArtifactLink.init) {
          app.openArtifact(link, on: attachments.host)
        }
      },
      .line,
      .row(String(localized: "Remove"), icon: .trash, danger: true) { attachments.removeDocument(document.link) },
    ]
  }
}

struct DraftDocumentChip: View {
  let title: String

  var body: some View {
    HStack(spacing: 6) {
      Image(icon: .doc).font(Typography.icon(15)).foregroundStyle(Palette.iconInk).accessibilityHidden(true)
      Text(verbatim: title).font(Typography.scaled(14, relativeTo: .footnote, largest: 1.4))
        .foregroundStyle(Palette.ink)
        .lineLimit(1)
    }
    .padding(.horizontal, 11)
    .frame(maxWidth: 170, minHeight: 32, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .contentShape(Rectangle().inset(by: -6))
  }
}

/// At the end of a composer's tray, while it holds words the app wrote and the user has not sent.
struct WrittenNotSent: View {
  var body: some View {
    Text("Written, not sent yet", tableName: "Yuyu")
      .fontWeight(.medium)
      .foregroundStyle(Palette.ink)
      .lineLimit(1)
      .fixedSize()
  }
}
