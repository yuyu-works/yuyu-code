import SwiftUI
import YuyuKit

/// A single access selector, with the host's last confirmed audience above it.
struct SharePageView<Thumbnail: View>: View {
  let data: SharePageData
  let act: (SharePage.Action) -> Void
  let selectTarget: (SharingTarget) -> Void
  let open: () -> Void
  let settings: () -> Void
  @ViewBuilder var thumbnail: Thumbnail

  @Environment(\.putAway) private var putAway
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.verticalSizeClass) private var vertical
  @Environment(\.drawerRoom) private var room
  @State private var width: CGFloat = 390
  @State private var makingPublic = false
  @State private var unpublishing = false
  @State private var copied: UUID?

  private var plan: SharePage { data.plan }
  private var narrow: Bool { width < 400 }
  private var inset: CGFloat { narrow ? 16 : 20 }
  private var english: Bool { ShownLanguage.locale.language.languageCode?.identifier != "zh" }
  private var picture: Bool {
    plan.scene != nil && !type.isAccessibilitySize && vertical != .compact && room >= 560 && width <= 800
  }

  var body: some View {
    let plan = data.plan
    VStack(spacing: 0) {
      if let scene = plan.scene, let head = plan.head {
        header(scene, head)
        controls(plan)
          .padding(.horizontal, inset)
          .padding(.top, picture ? (plan.link ? -26 : -4) : 0)
          .padding(.bottom, 8)
      } else {
        ProgressView().frame(maxWidth: .infinity, minHeight: 152)
      }
    }
    .overlay(alignment: .topLeading) { close }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
    .drawerHeight(.fit, fill: Palette.card)
    .environment(\.drawerHandleColor, picture ? Color.white.opacity(0.85) : nil)
    .animation(still ? nil : .spring(duration: 0.36, bounce: 0.1), value: plan.code)
    .animation(still ? nil : .spring(duration: 0.36, bounce: 0.1), value: plan.notice)
    .confirmationDialog(
      Text("Let anyone with the link open this page?", tableName: "Yuyu"), isPresented: $makingPublic,
      titleVisibility: .visible
    ) {
      Button {
        act(.access(.public))
      } label: {
        Text("Make public", tableName: "Yuyu")
      }
    } message: {
      Text(
        "Anyone who gets the link can open it, with no sign-in or access code. You can change this later.",
        tableName: "Yuyu")
    }
    .confirmationDialog(Text("Unpublish “\(data.title)”?"), isPresented: $unpublishing, titleVisibility: .visible) {
      Button("Unpublish", role: .destructive) { act(.unpublish) }
    } message: {
      Text("Its link stops working for everyone who has it. The artifact stays here.")
    }
    .onChange(of: data.page) {
      makingPublic = false
      unpublishing = false
      copied = nil
    }
    .task(id: copied) {
      guard copied != nil else { return }
      try? await Task.sleep(for: .seconds(plan.code ? 4 : 2))
      if !Task.isCancelled { copied = nil }
    }
  }

  private var close: some View {
    Button(action: putAway) {
      Image(icon: .close)
        .font(Typography.icon(20))
        .foregroundStyle(picture ? Color(white: 31.0 / 255) : Palette.ink)
        .frame(width: 44, height: 44)
        .background(picture ? Color.white.opacity(0.92) : Palette.subtle, in: Circle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Close")
    .padding(.leading, 16)
    .padding(.top, 18)
    .accessibilitySortPriority(1)
  }

  @ViewBuilder private func header(_ scene: SharePage.Scene, _ head: SharePage.Head) -> some View {
    if picture {
      let white = scheme == .dark || scene == .private || scene == .public
      Color.clear.aspectRatio(1.5, contentMode: .fit)
        .overlay { SharePicture(scene: scene) }
        .overlay(alignment: .topLeading) {
          caption(head, ink: white ? Color.white : Color(red: 28.0 / 255, green: 39.0 / 255, blue: 80.0 / 255))
            .frame(width: width * (scene == .public ? 0.79 : 0.61), alignment: .leading)
            .padding(.top, narrow ? 62 : 66)
            .padding(.leading, narrow ? 20 : 24)
            .id(head)
            .transition(.opacity)
        }
        .animation(still ? nil : .easeInOut(duration: 0.45), value: head)
    } else {
      caption(head, ink: Palette.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, inset)
        .padding(.top, 74)
        .padding(.bottom, 18)
    }
  }

  private func caption(_ head: SharePage.Head, ink: Color) -> some View {
    let size: CGFloat = english ? (head == .public ? 23 : 26) : narrow ? (head == .public ? 21 : 23) : 27
    let line: CGFloat = english ? 33 : narrow ? 30 : 35
    let scale = min(1.25, Typography.system(17, like: .body).pointSize / 17)
    let title = data.heading(head)
    let rows = plan.sub
    return VStack(alignment: .leading, spacing: narrow ? 4 : 6) {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(title.components(separatedBy: "\n"), id: \.self) { part in
          Text(verbatim: part)
            .font(Typography.scaled(picture ? size : 26, .bold, relativeTo: .body, largest: picture ? 1.25 : nil))
            .lineLimit(picture ? 1 : nil)
            .minimumScaleFactor(0.74)
            .frame(minHeight: picture ? line * scale : nil, alignment: .leading)
        }
      }
      .foregroundStyle(ink)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: title))
      .accessibilityAddTraits(.isHeader)
      if !rows.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(rows, id: \.self) { row in
            HStack(spacing: 12) {
              ForEach(row, id: \.self) { part in
                HStack(spacing: 5) {
                  if part == .watching {
                    Image(icon: .eye).font(Typography.icon(16))
                  }
                  Text(verbatim: data.subtitle(part))
                    .lineLimit(picture && head == .public ? 1 : nil)
                    .minimumScaleFactor(0.75)
                }
              }
            }
            .frame(minHeight: picture ? (narrow ? 19 : 20) * scale : nil)
          }
        }
        .font(
          Typography.scaled(picture ? (narrow ? 13.5 : 14.5) : 15, relativeTo: .body, largest: picture ? 1.25 : nil)
        )
        .foregroundStyle(picture ? ink : Palette.ink2)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private func controls(_ plan: SharePage) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if plan.link, let page = data.page { address(page) }
      if let notice = plan.notice { message(notice).padding(.top, 16) }
      if plan.publishTo, let destination = data.destination { targets(destination).padding(.top, 4) }
      if let selected = plan.selected {
        levels(selected).padding(.top, 22)
      }
      if plan.code, let code = data.page?.code { password(code).padding(.top, 6) }
      if let note = plan.note, note != .cdn {
        data.explanation(note)
          .font(Typography.scaled(plan.link || plan.publishTo ? 15 : 16, relativeTo: .callout))
          .foregroundStyle(Palette.ink2)
          .lineSpacing(4)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, plan.link || plan.publishTo ? 18 : 0)
      }
      if let first = plan.buttons.first {
        actions(first).padding(.top, plan.code ? 18 : 22)
      }
      if plan.note == .cdn || plan.note == .cloudflarePublic {
        data.explanation(.cdn)
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
          .padding(.top, 12)
      }
      if plan.unpublish != .none {
        Button {
          unpublishing = true
        } label: {
          Text("Unpublish")
            .font(Typography.scaled(15, relativeTo: .subheadline))
            .foregroundStyle(Palette.danger)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(plan.unpublish != .on)
        .opacity(plan.unpublish == .on ? 1 : 0.42)
        .padding(.top, 4)
      }
    }
  }

  private func address(_ page: PublishedArtifact) -> some View {
    HStack(spacing: 12) {
      thumbnail
        .frame(width: 46, height: 46)
        .clipShape(RoundedRectangle(cornerRadius: 11))
        .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(Palette.line, lineWidth: 0.5) }
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: data.title)
          .font(Typography.scaled(17, .semibold, relativeTo: .headline))
          .foregroundStyle(Palette.ink)
          .lineLimit(type.isAccessibilitySize ? 2 : 1)
        Text(verbatim: page.shortURL)
          .font(Typography.scaled(14, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
          .truncationMode(.middle)
          .contextMenu {
            if plan.open {
              Button("Copy link") { copy(page.url) }
            }
          }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if plan.open {
        Button("Open", action: open)
          .buttonStyle(.quiet(.small))
          .accessibilityLabel("Open in Safari")
          .fixedSize()
      }
    }
  }

  private func message(_ notice: SharePage.Notice) -> some View {
    let words = data.notice(notice)
    let content = VStack(alignment: .leading, spacing: 1) {
      Text(verbatim: words.title)
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink)
      if let detail = words.detail {
        Text(verbatim: detail)
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    return Group {
      if type.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 10) {
          content
          noticeButton(notice)
        }
      } else {
        HStack(spacing: 12) {
          content
          noticeButton(notice)
        }
      }
    }
    .padding(.vertical, 11)
    .padding(.leading, 14)
    .padding(.trailing, 12)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 14))
  }

  @ViewBuilder private func noticeButton(_ notice: SharePage.Notice) -> some View {
    if notice == .newer || notice == .failed {
      Button {
        if notice == .newer { act(.update) } else { retry() }
      } label: {
        if data.doing == .update {
          ProgressView().controlSize(.small)
        } else if notice == .newer {
          Text("Update")
        } else {
          Text("Try again", tableName: "Yuyu")
        }
      }
      .buttonStyle(.ink(.small))
      .fixedSize()
      .disabled(plan.unpublish != .on)
    }
  }

  private func targets(_ selected: SharingTarget) -> some View {
    let options: [SharingTarget] = [.kettu, .cloudflare]
    let picker = Segmented(
      selection: Binding(get: { selected }, set: { selectTarget($0) }), options: options, small: true,
      height: 34
    ) { target in
      Text(verbatim: target == .kettu ? YuyuBrand.shownName : "Cloudflare")
    }
    .disabled(data.doing != nil)
    let label = Text("Publish to")
      .font(Typography.scaled(15, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
    return ViewThatFits(in: .horizontal) {
      HStack {
        label.fixedSize()
        Spacer()
        picker.frame(width: max(184, Typography.iconSpace(184)))
      }
      VStack(alignment: .leading) {
        label
        picker
      }
    }
  }

  private func levels(_ selected: ShareAccess) -> some View {
    let selection = Binding<ShareAccess>(
      get: { selected },
      set: { level in
        guard plan.levels == .on, level != selected, !makingPublic else { return }
        if plan.link, level == .public { makingPublic = true } else { act(.access(level)) }
      })
    let font = Typography.system(15, .medium, like: .subheadline)
    let textWidth = (ArtifactViewer.level(.code) as NSString).size(withAttributes: [.font: font]).width
    let icons =
      !type.isAccessibilitySize && font.pointSize < 18
      && textWidth + Typography.iconSpace(17) + 18 <= (width - 2 * inset - 4) / 3
    return VStack(alignment: .leading, spacing: 9) {
      Text("Who can open it", tableName: "Yuyu")
        .font(Typography.scaled(14, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink3)
        .accessibilityAddTraits(.isHeader)
      Segmented(selection: selection, options: ShareAccess.allCases, large: true, height: max(44, font.pointSize * 2.7))
      {
        level in
        HStack(spacing: 6) {
          if plan.spinner == level {
            ProgressView().controlSize(.small).frame(width: 17, height: 17)
          } else if icons {
            Image(icon: ArtifactViewer.symbol(level)).font(Typography.icon(17))
          }
          Text(verbatim: ArtifactViewer.level(level))
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .lineLimit(type.isAccessibilitySize ? 2 : 1)
            .multilineTextAlignment(.center)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: ArtifactViewer.level(level)))
        .accessibilityHint(levelNote(level))
      }
      .disabled(plan.levels != .on)
      .opacity(plan.levels == .on || plan.spinner != nil ? 1 : 0.42)
    }
  }

  private func levelNote(_ level: ShareAccess) -> Text {
    switch level {
    case .private: Text("Only you can open it, signed in to your Kettu account.")
    case .code: Text("Anyone with the link and its access code can open it.")
    case .public: Text("Anyone with the link can open it.")
    }
  }

  private func password(_ code: String) -> some View {
    let label = Text("Access code")
      .font(Typography.scaled(15, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
    let value = Button {
      copy(code, expires: true)
    } label: {
      Text(verbatim: code.uppercased())
        .font(Typography.scaled(20, .semibold, relativeTo: .title3))
        .tracking(4)
        .monospacedDigit()
        .foregroundStyle(Palette.ink)
        .privacySensitive()
    }
    .accessibilityLabel(Text("Access code \(code.map(String.init).joined(separator: " "))"))
    .accessibilityHint("Copies the access code")
    let change = Button {
      act(.newCode)
    } label: {
      if data.doing == .newCode {
        ProgressView().controlSize(.small)
      } else {
        Text("share.changeCode", tableName: "Yuyu")
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.control)
      }
    }
    .disabled(plan.levels != .on)
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 14) {
        label.fixedSize()
        Spacer(minLength: 0)
        value.fixedSize()
        change.fixedSize()
      }
      VStack(alignment: .leading, spacing: 6) {
        label
        value
        change
      }
    }
    .buttonStyle(.plain)
    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
  }

  @ViewBuilder private func actions(_ first: SharePage.Button) -> some View {
    switch first {
    case .publish, .publishing, .retry:
      Button {
        if first == .retry { retry() } else { act(.publish) }
      } label: {
        if first == .publishing {
          HStack {
            ProgressView().controlSize(.small)
            Text("Publishing", tableName: "Yuyu")
          }
        } else if first == .retry {
          Text("Try again", tableName: "Yuyu")
        } else {
          Text("Publish")
        }
      }
      .buttonStyle(.ink(.large, fill: true))
      .disabled(data.doing != nil || data.head == nil)
    case .openSharingSettings:
      Button(action: settings) {
        Text("Open Settings › Sharing", tableName: "Yuyu").lineLimit(2).multilineTextAlignment(.center)
      }
      .buttonStyle(.ink(.large, fill: true))
    case .copyLink, .copyLinkAndCode:
      if let page = data.page { sharing(page, withCode: first == .copyLinkAndCode) }
    case .send: EmptyView()
    }
  }

  @ViewBuilder private func sharing(_ page: PublishedArtifact, withCode: Bool) -> some View {
    let item =
      if withCode, let code = page.code {
        String(localized: "\(page.url)\nAccess code: \(code)")
      } else { page.url }
    let label = withCode ? yuyuText("Copy link and code") : String(localized: "Copy link")
    let primary = Button {
      copy(item, expires: withCode)
      copied = UUID()
    } label: {
      if copied != nil {
        Label {
          Text(verbatim: withCode ? yuyuText("Copied, clears in 60 seconds") : String(localized: "Copied"))
            .minimumScaleFactor(0.7)
            .lineLimit(2)
        } icon: {
          Image(icon: .check)
        }
      } else {
        Text(verbatim: label).lineLimit(2)
      }
    }
    .buttonStyle(.ink(.large, fill: true))
    let send = ShareLink(item: item) { Text("Send", tableName: "Yuyu") }
      .buttonStyle(.quiet(.large, fill: true))
    if plan.buttons.contains(.send) {
      let primaryWidth = max(0, width - 2 * inset - 10) * 5 / 9
      let font = Typography.system(16, .semibold, like: .callout)
      let needed = (label as NSString).size(withAttributes: [.font: font]).width + 12
      if type.isAccessibilitySize || font.pointSize >= 20 || needed > primaryWidth {
        VStack(spacing: 10) {
          primary
          send
        }
      } else {
        HStack(spacing: 10) {
          primary.frame(width: primaryWidth)
          send
        }
      }
    } else {
      primary
    }
  }

  private func retry() {
    guard let action = data.failed?.what else { return }
    switch action {
    case .access(.public): makingPublic = true
    case .unpublish: unpublishing = true
    default: act(action)
    }
  }

  private func copy(_ text: String, expires: Bool = false) {
    if expires {
      UIPasteboard.general.setItems(
        [["public.utf8-plain-text": text]],
        options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(60)])
    } else {
      UIPasteboard.general.string = text
    }
    UINotificationFeedbackGenerator().notificationOccurred(.success)
  }
}
