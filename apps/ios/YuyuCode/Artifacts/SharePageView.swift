import SwiftUI
import YuyuKit

/// A single access selector, with the host's last confirmed audience above it.
struct SharePageView<Thumbnail: View>: View {
  let data: SharePageData
  let perform: (SharePage.Action) -> Void
  let confirmed: @MainActor (SharePage.Action) async -> Void
  let selectTarget: (SharingTarget) -> Void
  let open: () -> Void
  let settings: () -> Void
  let currentItem: () -> SharePage.Item?
  var publishID: ShareSession.Snapshot.ID?
  var refresh: () -> Void = {}
  @ViewBuilder var thumbnail: Thumbnail

  @Environment(\.putAway) private var putAway
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.yuyuProtectedSurface) private var protectedSurface
  @Environment(\.verticalSizeClass) private var vertical
  @Environment(\.drawerRoom) private var room
  @Environment(\.scenePhase) private var scenePhase
  @State private var width: CGFloat = 390
  @State private var presenter = SharePagePresenter()
  @State private var copied: UUID?

  private var gate: SharePageGate { presenter.gate }
  private var plan: SharePage {
    var current = data
    if current.doing == nil { current.doing = gate.changing }
    return current.plan
  }
  private var narrow: Bool { width < 400 }
  private var inset: CGFloat { narrow ? 16 : 20 }
  private var english: Bool { ShownLanguage.locale.language.languageCode?.identifier != "zh" }
  private var type: DynamicTypeSize {
    Typography.sizeTraits.flatMap { DynamicTypeSize($0.preferredContentSizeCategory) } ?? dynamicTypeSize
  }
  private var textScale: CGFloat { Typography.system(17, like: .body, at: type).pointSize / 17 }
  private var smallButtonFont: Font {
    Typography.scaled(13.5, .medium, relativeTo: .footnote, protected: protectedSurface, at: type)
  }
  private var actionFont: UIFont {
    Typography.system(16, .semibold, like: .callout, protected: protectedSurface, at: type)
  }
  private var largeButtonFont: Font { Font(actionFont) }
  private var captionLeft: CGFloat { narrow ? 20 : 24 }
  private var captionTop: CGFloat { narrow ? 62 : 66 }
  private var picture: Bool {
    plan.scene != nil && textScale <= 1.25 && !type.isAccessibilitySize && vertical != .compact && room >= 560
      && width <= 800
  }

  var body: some View {
    let plan = self.plan
    VStack(spacing: 0) {
      if let scene = plan.scene, let head = plan.head {
        header(scene, head)
        controls(plan)
          .padding(.horizontal, inset)
          .padding(.top, picture ? (plan.link ? -26 : -4) : 0)
          .padding(.bottom, 8)
      } else if let problem = data.readProblem {
        VStack(spacing: 16) {
          Text(verbatim: problem)
            .font(Typography.scaled(16, relativeTo: .body, at: type))
            .foregroundStyle(Palette.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
          if data.availability.canRefresh {
            Button(action: refresh) { Text("Refresh").font(largeButtonFont) }
              .buttonStyle(.ink(.large, fill: true))
          }
        }
        .padding(.horizontal, inset)
        .padding(.top, 78)
        .padding(.bottom, 18)
      } else {
        ProgressView().loadingInk(Palette.ink).frame(maxWidth: .infinity, minHeight: 152)
      }
    }
    .overlay(alignment: .topLeading) { close }
    .accessibilityHidden(gate.asking)
    .overlay {
      if gate.asking { Color.clear.contentShape(Rectangle()).onTapGesture {}.accessibilityHidden(true) }
    }
    .background(SharePagePresenter.Anchor(presenter: presenter).allowsHitTesting(false))
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
    .drawerHeight(.fit, fill: Palette.card)
    .environment(\.drawerHandleColor, picture ? Color.white.opacity(0.85) : nil)
    .onDisappear { presenter.cancel() }
    .onChange(of: scenePhase) { if scenePhase != .active { presenter.cancel() } }
    .onChange(of: publishID) { presenter.cancel() }
    .onChange(of: data.availability) { presenter.cancel() }
    .onChange(of: data.doing) { presenter.cancel() }
    .onChange(of: data.page) {
      presenter.cancel()
      copied = nil
    }
    .onChange(of: plan.buttons.first) { copied = nil }
    .task(id: copied) {
      guard copied != nil else { return }
      try? await Task.sleep(for: .seconds(plan.buttons.first == .copyLinkAndCode ? 4 : 2))
      if !Task.isCancelled { copied = nil }
    }
  }

  private var close: some View {
    Button {
      if !gate.asking { putAway() }
    } label: {
      Image(icon: .close)
        .font(Typography.icon(20, at: type))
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
        .overlay {
          if scheme == .dark, scene == .code, plan.sub.count > 1 { sunsetShade }
          if scheme == .light, scene == .public { skyShade }
        }
        .overlay(alignment: .topLeading) {
          caption(head, ink: white ? Color.white : Color(red: 28.0 / 255, green: 39.0 / 255, blue: 80.0 / 255))
            .frame(width: max(0, width * 0.61 - (scene == .public ? captionLeft : 0)), alignment: .leading)
            .padding(.top, captionTop)
            .padding(.leading, captionLeft)
            .id(head)
            .transition(.opacity)
        }
        .animation(still ? nil : .easeInOut(duration: 0.45), value: head)
    } else {
      ShareSection {
        caption(head, ink: Palette.ink)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, inset)
          .padding(.top, 74)
          .padding(.bottom, 18)
      }
    }
  }

  // The last words can reach the brighter sky just above the scarf and left of the fin.
  private var skyShade: some View {
    LinearGradient(
      stops: [
        .init(color: .clear, location: 0.30), .init(color: .black.opacity(0.08), location: 0.47),
        .init(color: .black.opacity(0.08), location: 0.56), .init(color: .clear, location: 0.58),
      ], startPoint: .leading, endPoint: .trailing
    )
    .mask {
      LinearGradient(
        stops: [
          .init(color: .clear, location: 0.26), .init(color: .black, location: 0.34),
          .init(color: .black, location: 0.42), .init(color: .clear, location: 0.44),
        ], startPoint: .top, endPoint: .bottom)
    }
    .allowsHitTesting(false)
  }

  // The sun is under the third line. Fade out before reaching the scarf and the lantern.
  private var sunsetShade: some View {
    LinearGradient(
      stops: [.init(color: .black.opacity(0.58), location: 0.29), .init(color: .clear, location: 0.46)],
      startPoint: .leading, endPoint: .trailing
    )
    .mask {
      LinearGradient(
        stops: [
          .init(color: .clear, location: 0.28), .init(color: .black, location: 0.54),
          .init(color: .black, location: 0.88), .init(color: .clear, location: 0.98),
        ], startPoint: .top, endPoint: .bottom)
    }
    .allowsHitTesting(false)
  }

  private func caption(_ head: SharePage.Head, ink: Color) -> some View {
    let size: CGFloat = english ? (head == .public ? 23 : 26) : narrow ? (head == .public ? 21 : 23) : 27
    let line: CGFloat = english ? 33 : narrow ? 30 : 35
    let title = data.heading(head)
    let parts = title.components(separatedBy: "\n")
    let rows = !picture && type.isAccessibilitySize ? plan.sub.flatMap { $0.map { [$0] } } : plan.sub
    let overSky = picture && head == .public
    // The scarf starts just below 30% of the image width. Reserve room for both lines.
    let sky = max(0, width * 0.294 - captionTop)
    let titleHeight = overSky ? min(line * textScale, sky * 0.60) : line * textScale
    let rowHeight = (narrow ? 19.0 : 20.0) * textScale
    let gap: CGFloat = narrow ? 4 : 6
    let spacing = overSky ? max(1, min(gap, sky - titleHeight - rowHeight)) : gap
    return VStack(alignment: .leading, spacing: spacing) {
      VStack(alignment: .leading, spacing: 0) {
        if !picture, parts.count > 1 {
          // Keep the illustration's line breaks only while each line fits at full size.
          ViewThatFits(in: .horizontal) {
            Text(verbatim: title).fixedSize(horizontal: true, vertical: false)
            Text(verbatim: parts.joined(separator: english ? " " : ""))
          }
        } else {
          ForEach(parts, id: \.self) { part in
            Text(verbatim: part)
              .lineLimit(picture ? 1 : nil)
              .minimumScaleFactor(overSky ? 0.65 : 0.74)
              .frame(
                minHeight: picture ? titleHeight : nil, maxHeight: overSky ? titleHeight : nil, alignment: .leading)
          }
        }
      }
      .font(Typography.scaled(picture ? size : 26, .bold, relativeTo: .body, at: type))
      .foregroundStyle(ink)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: title))
      .accessibilityAddTraits(.isHeader)
      if !rows.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(rows, id: \.self) { row in
            if overSky {
              // The fin reaches farther left than the head. Never wrap into the scarf.
              fittedRow(row)
                .frame(
                  width: max(0, width * 0.56 - captionLeft),
                  height: max(0, min(rowHeight, sky - titleHeight - spacing)), alignment: .leading)
            } else if picture, head == .code {
              fittedRow(row)
                .frame(width: max(0, width * 0.38 - captionLeft), height: rowHeight, alignment: .leading)
            } else {
              HStack(spacing: 12) {
                ForEach(row, id: \.self) { part in subtitle(part, compact: false) }
              }
              .frame(minHeight: picture ? rowHeight : nil)
            }
          }
        }
        .font(Typography.scaled(picture ? (narrow ? 13.5 : 14.5) : 15, relativeTo: .body, at: type))
        .foregroundStyle(picture ? ink : Palette.ink2)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private func fittedRow(_ row: [SharePage.Sub]) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        ForEach(row, id: \.self) { part in subtitle(part, compact: false) }
      }
      .fixedSize(horizontal: true, vertical: false)
      HStack(spacing: 6) {
        ForEach(row, id: \.self) { part in subtitle(part, compact: true) }
      }
      .allowsTightening(true)
      .minimumScaleFactor(0.65)
    }
    .lineLimit(1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: row.map { data.subtitle($0) }.joined(separator: ", ")))
  }

  private func subtitle(_ part: SharePage.Sub, compact: Bool) -> some View {
    HStack(spacing: 4) {
      if part == .watching {
        Image(icon: .eye).font(Typography.icon(16, at: type))
      }
      Text(verbatim: data.subtitle(part, compact: compact))
    }
  }

  @ViewBuilder private func controls(_ plan: SharePage) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if plan.link, let page = data.page { address(page) }
      ShareSection {
        if let notice = plan.notice {
          message(notice).id(notice).padding(.top, 16)
        }
      }
      if plan.publishTo, let destination = data.destination { targets(destination).padding(.top, 4) }
      ShareSection {
        if let selected = plan.selected {
          levels(selected).padding(.top, 22)
        }
      }
      ShareSection(bottom: plan.buttons.isEmpty ? 0 : plan.code ? 18 : 22) {
        if plan.code, let page = data.page, let code = page.code, let item = plan.item(for: page) {
          password(code, item: item).id(item).id(gate.generation).padding(.top, 6)
        }
        if let note = plan.note, note != .cdn {
          data.explanation(note)
            .font(Typography.scaled(plan.link || plan.publishTo ? 15 : 16, relativeTo: .callout, at: type))
            .foregroundStyle(Palette.ink2)
            .lineSpacing(4)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, plan.link || plan.publishTo ? 18 : 0)
        }
      }
      ShareSection {
        if let first = plan.buttons.first { actions(first) }
      }
      if plan.note == .cdn || plan.note == .cloudflarePublic {
        data.explanation(.cdn)
          .font(Typography.scaled(13, relativeTo: .footnote, at: type))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
          .padding(.top, 12)
      }
      if plan.unpublish != .none {
        Button {
          ask(.unpublish)
        } label: {
          Text("Unpublish")
            .font(Typography.scaled(15, relativeTo: .subheadline, at: type))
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
          .font(Typography.scaled(17, .semibold, relativeTo: .headline, at: type))
          .foregroundStyle(Palette.ink)
          .lineLimit(type.isAccessibilitySize ? 2 : 1)
        Text(verbatim: page.shortURL)
          .font(Typography.scaled(14, relativeTo: .subheadline, at: type))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
          .truncationMode(.middle)
          .contextMenu {
            if plan.open {
              Button("Copy link") {
                guard !gate.asking else { return }
                copy(page.url)
              }
            }
          }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if plan.open {
        Button {
          if !gate.asking { open() }
        } label: {
          Text("Open").font(smallButtonFont)
        }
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
        .font(Typography.scaled(15, relativeTo: .subheadline, at: type))
        .foregroundStyle(Palette.ink)
      if let detail = words.detail {
        Text(verbatim: detail)
          .font(Typography.scaled(13, relativeTo: .footnote, at: type))
          .foregroundStyle(Palette.ink3)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    return Group {
      if type.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 10) {
          content
          noticeButtons(notice)
        }
      } else {
        HStack(spacing: 12) {
          content
          noticeButtons(notice)
        }
      }
    }
    .padding(.vertical, 11)
    .padding(.leading, 14)
    .padding(.trailing, 12)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 14))
  }

  @ViewBuilder private func noticeButtons(_ notice: SharePage.Notice) -> some View {
    let hasAction = notice == .newer || notice == .failed
    if hasAction || plan.canRefresh {
      VStack(spacing: 8) {
        if hasAction {
          Button {
            if notice == .newer { act(.update) } else { retry() }
          } label: {
            if data.doing == .update {
              ProgressView().controlSize(.small)
            } else if notice == .newer {
              Text("Update").font(smallButtonFont)
            } else {
              Text("Try again", tableName: "Yuyu").font(smallButtonFont)
            }
          }
          .disabled(plan.unpublish != .on)
        }
        if plan.canRefresh {
          Button {
            if !gate.asking { refresh() }
          } label: {
            Text("Refresh").font(smallButtonFont)
          }
          .disabled(data.doing != nil || gate.changing != nil)
        }
      }
      .buttonStyle(.ink(.small))
      .fixedSize()
    }
  }

  private func targets(_ selected: SharingTarget) -> some View {
    let options: [SharingTarget] = [.kettu, .cloudflare]
    func name(_ target: SharingTarget) -> String { target == .kettu ? YuyuBrand.shownName : "Cloudflare" }
    let font = Typography.system(13, .medium, like: .subheadline, protected: protectedSurface, at: type)
    let widest = options.map { (name($0) as NSString).size(withAttributes: [.font: font]).width }.max() ?? 0
    // Two equal slots, six points on each side of the words and two around the track.
    let needed = 2 * (ceil(widest) + 12) + 4
    let picker = Segmented(
      selection: Binding(get: { selected }, set: { selectTarget($0) }), options: options, small: true,
      height: max(34, ceil(font.lineHeight) + 8)
    ) { target in
      Text(verbatim: name(target)).font(Font(font))
    }
    let label = Text("Publish to")
      .font(Typography.scaled(15, relativeTo: .subheadline, at: type))
      .foregroundStyle(Palette.ink2)
    return ViewThatFits(in: .horizontal) {
      HStack {
        label.fixedSize()
        Spacer()
        picker.frame(width: max(184, Typography.iconSpace(184, at: type), needed))
      }
      VStack(alignment: .leading) {
        label
        if needed <= width - 2 * inset {
          picker
        } else {
          ForEach(options, id: \.self) { target in
            Button {
              selectTarget(target)
            } label: {
              HStack {
                Text(verbatim: name(target))
                  .font(Font(font))
                  .lineLimit(nil)
                  .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if selected == target { Image(icon: .check).font(Typography.icon(17, at: type)) }
              }
              .foregroundStyle(Palette.ink)
            }
            .buttonStyle(OptionStyle(selected: selected == target))
            .accessibilityLabel(Text(verbatim: name(target)))
            .accessibilityAddTraits(selected == target ? .isSelected : [])
          }
        }
      }
    }
    .disabled(data.doing != nil || data.failed?.error.reason == "unconfirmed")
  }

  private func levels(_ selected: ShareAccess) -> some View {
    let choose: (ShareAccess, Bool) -> Void = { level, ended in
      guard let action = plan.accessChange(to: level, ended: ended) else { return }
      if plan.link, level == .public { ask(action) } else { act(action) }
    }
    let selection = Binding<ShareAccess>(get: { selected }, set: { choose($0, true) })
    let drag: ((ShareAccess, Bool) -> Void)? = plan.link ? choose : nil
    let font = Typography.system(15, .medium, like: .subheadline, at: type)
    let textWidth = (ArtifactViewer.level(.code) as NSString).size(withAttributes: [.font: font]).width
    let available = (width - 2 * inset - 4) / 3 - 12
    let icons =
      !type.isAccessibilitySize && font.pointSize < 18
      && textWidth + Typography.iconSpace(17, at: type) + 6 <= available
    let labelFont = levelFont(font, available: available)
    let picker = Segmented(
      selection: selection, options: ShareAccess.allCases, large: true, height: max(44, font.pointSize * 2.7),
      dragSelection: drag
    ) { level in
      levelLabel(level, icons: icons, font: labelFont)
    }
    return VStack(alignment: .leading, spacing: 9) {
      Text("Who can open it", tableName: "Yuyu")
        .font(Typography.scaled(14, relativeTo: .subheadline, at: type))
        .foregroundStyle(Palette.ink3)
        .accessibilityAddTraits(.isHeader)
      picker
        // A draft drag selects locally. Never carry it into a newly published page's release handler.
        .id(data.page)
        .disabled(plan.levels != .on)
        .opacity(plan.levels == .on || plan.spinner != nil ? 1 : 0.42)
    }
  }

  // Keep whole English words together where possible. Longer labels can still wrap freely.
  private func levelFont(_ font: UIFont, available: CGFloat) -> Font {
    guard english, type.isAccessibilitySize else { return Font(font) }
    let words = ShareAccess.allCases.flatMap { ArtifactViewer.level($0).components(separatedBy: " ") }
    func longest(_ face: UIFont) -> CGFloat {
      words.map { ($0 as NSString).size(withAttributes: [.font: face]).width }.max() ?? 0
    }
    guard longest(font) > available else { return Font(font) }
    let condensed = UIFont.systemFont(ofSize: font.pointSize, weight: .medium, width: .condensed)
    let scale = min(1, max(0.8, (available - 1) / max(1, longest(condensed))))
    return Font(condensed.withSize(font.pointSize * scale))
  }

  private func levelLabel(_ level: ShareAccess, icons: Bool, font: Font) -> some View {
    let waiting = plan.spinner == level
    let name = ArtifactViewer.level(level)
    let words = Text(verbatim: name)
      .font(font)
      .lineLimit(nil)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
    return Group {
      if icons {
        HStack(spacing: 6) {
          if waiting {
            ProgressView().controlSize(.small).frame(width: Typography.iconSpace(17, at: type))
          } else {
            Image(icon: ArtifactViewer.symbol(level)).font(Typography.icon(17, at: type))
          }
          words
        }
      } else {
        VStack(spacing: 4) {
          if waiting { ProgressView().controlSize(.small) }
          words
        }
        .padding(.vertical, 2)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: name))
    .accessibilityValue(waiting ? Text("Loading") : Text(verbatim: ""))
    .accessibilityHint(levelNote(level))
  }

  private func levelNote(_ level: ShareAccess) -> Text {
    switch level {
    case .private: Text("Only you can open it, signed in to your Kettu account.")
    case .code: Text("Anyone with the link and its access code can open it.")
    case .public: Text("Anyone with the link can open it.")
    }
  }

  private func password(_ code: String, item: SharePage.Item) -> some View {
    let generation = gate.generation
    let label = Text("Access code")
      .font(Typography.scaled(15, relativeTo: .subheadline, at: type))
      .foregroundStyle(Palette.ink2)
    let value = Button {
      guard let live = gate.item(currentItem(), from: generation), live == item, let code = live.code else { return }
      copy(code, expires: true)
    } label: {
      Text(verbatim: code.uppercased())
        .font(Typography.scaled(20, .semibold, relativeTo: .title3, at: type))
        .tracking(4)
        .monospacedDigit()
        .foregroundStyle(Palette.ink)
        .privacySensitive()
    }
    .accessibilityLabel(Text("Access code \(code.map(String.init).joined(separator: " "))"))
    .accessibilityHint(item.code == nil ? Text(verbatim: "") : Text("Copies the access code"))
    .disabled(item.code == nil)
    let change = Button {
      act(.newCode)
    } label: {
      Text("share.changeCode", tableName: "Yuyu")
        .font(Typography.scaled(15, relativeTo: .subheadline, at: type))
        .foregroundStyle(Palette.control)
        .opacity(data.doing == .newCode ? 0 : 1)
        .overlay {
          if data.doing == .newCode { ProgressView().controlSize(.small) }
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
    case .publishing:
      HStack {
        ProgressView().controlSize(.small).loadingInk(Palette.onFill)
        Text(verbatim: data.heading(.publishing)).font(largeButtonFont)
      }
      .foregroundStyle(Palette.onFill)
      .frame(maxWidth: .infinity, minHeight: 48)
      .background(Palette.inkFill, in: RoundedRectangle(cornerRadius: 15))
      .accessibilityElement(children: .combine)
    case .publish, .retry:
      Button {
        if first == .retry { retry() } else { act(.publish) }
      } label: {
        if first == .retry, data.failed?.error.reason == "unconfirmed" {
          Text("Refresh").font(largeButtonFont)
        } else if first == .retry {
          Text("Try again", tableName: "Yuyu").font(largeButtonFont)
        } else {
          Text("Publish").font(largeButtonFont)
        }
      }
      // Cancel a held press when a different selection or retry takes its place.
      .id(publishID)
      .buttonStyle(.ink(.large, fill: true))
      .disabled(
        data.doing != nil || data.head == nil
          || (first == .publish && data.destination == .kettu && plan.refreshProblem == .unreached))
    case .openSharingSettings:
      Button(action: settings) {
        Text("Open Settings › Sharing", tableName: "Yuyu")
          .font(largeButtonFont).lineLimit(2).multilineTextAlignment(.center)
      }
      .buttonStyle(.ink(.large, fill: true))
    case .copyLink, .copyLinkAndCode:
      if let page = data.page, let item = plan.item(for: page) {
        // The page itself stays unchanged until the computer answers.
        sharing(item).id(item).id(page).id(gate.generation)
      }
    case .send: EmptyView()
    }
  }

  private func shareText(_ item: SharePage.Item) -> String {
    guard let code = item.code else { return item.url }
    return String(localized: "\(item.url)\nAccess code: \(code)")
  }

  @ViewBuilder private func sharing(_ item: SharePage.Item) -> some View {
    let generation = gate.generation
    let withCode = item.code != nil
    let label = withCode ? yuyuText("Copy link and code") : String(localized: "Copy link")
    let primary = Button {
      guard let live = gate.item(currentItem(), from: generation), live == item else { return }
      copy(shareText(live), expires: withCode)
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
        .font(largeButtonFont)
      } else {
        Text(verbatim: label).font(largeButtonFont).lineLimit(2)
      }
    }
    .buttonStyle(.ink(.large, fill: true))
    let send = Button {
      guard let live = gate.item(currentItem(), from: generation), live == item, live.canSend else { return }
      presenter.send(shareText(live))
    } label: {
      Text("Send", tableName: "Yuyu").font(largeButtonFont)
    }
    .buttonStyle(.quiet(.large, fill: true))
    .disabled(!item.canSend)
    if plan.buttons.contains(.send) {
      let primaryWidth = max(0, width - 2 * inset - 10) * 5 / 9
      let fullLabel = plan.code ? yuyuText("Copy link and code") : label
      let needed = (fullLabel as NSString).size(withAttributes: [.font: actionFont]).width + 12
      if type.isAccessibilitySize || actionFont.pointSize >= 20 || needed > primaryWidth {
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

  private func ask(_ action: SharePage.Action) {
    presenter.ask(action, title: data.title, perform: confirmed)
  }

  private func act(_ action: SharePage.Action) {
    guard !gate.asking, gate.changing == nil else { return }
    perform(action)
  }

  private func retry() {
    guard let action = data.failed?.what else { return }
    switch action {
    case .access(.public), .unpublish: ask(action)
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

/// Replace controls immediately and animate only the space they occupy.
private struct ShareSection<Content: View>: View {
  var bottom: CGFloat = 0
  @ViewBuilder let content: () -> Content
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var height: CGFloat?

  var body: some View {
    VStack(alignment: .leading, spacing: 0, content: content)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.bottom, bottom)
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: { next in
        let animate = height != nil && !still
        withAnimation(animate ? .spring(duration: 0.36, bounce: 0.1) : nil) { height = next }
      }
      .modifier(ShareSectionHeight(height: height))
  }
}

/// The fit drawer measures layout, so give it each intermediate height instead of the endpoint.
private struct ShareSectionHeight: ViewModifier, Animatable {
  var height: CGFloat?

  var animatableData: CGFloat {
    get { height ?? 0 }
    set { height = max(0, newValue) }
  }

  func body(content: Content) -> some View {
    content
      .frame(height: height, alignment: .top)
      .clipped()
      .contentShape(Rectangle())
  }
}
