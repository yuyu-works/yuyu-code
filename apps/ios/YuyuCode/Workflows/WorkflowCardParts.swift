import SwiftUI
import YuyuKit

extension View {
  /// Sets text of `size` points in lines `height` high, with the room of a line shared above and
  /// below its words. SwiftUI's own spacing leaves none over the first line and under the last.
  func lines(_ height: CGFloat, of size: CGFloat) -> some View {
    let room = max(0, height - size * 1.193)
    return lineSpacing(room).padding(.vertical, room / 2)
  }
}

/// The square a workflow's mark stands on: gray on a card, white on the gray page.
struct WorkflowTile<Mark: View>: View {
  let side: CGFloat
  let raised: Bool
  let mark: Mark

  init(side: CGFloat = 32, raised: Bool = false, @ViewBuilder mark: () -> Mark) {
    self.side = side
    self.raised = raised
    self.mark = mark()
  }

  var body: some View {
    let side = Typography.iconSpace(side)
    let shape = RoundedRectangle(cornerRadius: (side * 0.28).rounded(), style: .continuous)
    mark
      .frame(width: side, height: side)
      .background {
        if raised { Color.clear.raised(.card, in: shape) } else { shape.fill(Palette.subtle) }
      }
      .accessibilityHidden(true)
  }
}

/// The dotted ground a workflow's steps are drawn on.
struct DottedGround: View {
  var step: CGFloat = 14
  var dot: CGFloat = 1.6
  var ground = Palette.desk

  var body: some View {
    Canvas { context, size in
      guard GeometrySafety.isValidSize(size), size.width > 0, size.height > 0 else { return }
      // One path for all the dots keeps the draw calls few.
      var dots = Path()
      for y in stride(from: step / 2, to: size.height, by: step) {
        for x in stride(from: step / 2, to: size.width, by: step) {
          dots.addEllipse(in: CGRect(x: x - dot / 2, y: y - dot / 2, width: dot, height: dot))
        }
      }
      context.fill(dots, with: .color(Palette.lineStrong))
    }
    .background(ground)
    .accessibilityHidden(true)
  }
}

/// A workflow's card in a conversation: what it is and where it stands, then what there is to do.
struct WorkflowCard<Mark: View, End: View, Content: View>: View {
  let title: Text
  let detail: Text?
  /// The most lines the title and the words under it take each.
  let lines: Int
  let mark: Mark
  let end: End
  let content: Content
  @Environment(\.dynamicTypeSize) private var type

  init(
    _ title: Text, detail: Text? = nil, lines: Int = 1, @ViewBuilder mark: () -> Mark,
    @ViewBuilder end: () -> End = { EmptyView() }, @ViewBuilder content: () -> Content = { EmptyView() }
  ) {
    self.title = title
    self.detail = detail
    self.lines = lines
    self.mark = mark()
    self.end = end()
    self.content = content()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if type.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 8) {
          HStack(spacing: 10) {
            WorkflowTile { mark }
            words
          }
          end
        }
      } else {
        HStack(spacing: 10) {
          WorkflowTile { mark }
          words
          end
        }
      }
      content
    }
    .padding(EdgeInsets(top: 13, leading: 14, bottom: 14, trailing: 14))
    .frame(maxWidth: .infinity, alignment: .leading)
    .hairlineCard(radius: 18)
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 1) {
      title.threadFont(16, .semibold, relativeTo: .callout).foregroundStyle(Palette.ink).lines(20, of: 16)
        .lineLimit(type.isAccessibilitySize ? 3 : max(2, lines))
        .accessibilityAddTraits(.isHeader)
      detail?.threadFont(13.5, relativeTo: .footnote).foregroundStyle(Palette.ink3).lines(18, of: 13.5)
    }
    .lineLimit(type.isAccessibilitySize ? max(3, lines) : lines)
    .monospacedDigit()
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A card's answers side by side, or one under the other once they are too large for that.
struct WorkflowAnswers<Content: View>: View {
  var gap: CGFloat = 10
  @ViewBuilder let content: Content
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let row = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: gap))
    row { content }
  }
}

/// The label at the end of a card's head: the step at work with its progress.
struct WorkflowPill<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    HStack(spacing: 6) { content }
      .threadFont(13, .medium, relativeTo: .footnote)
      .monospacedDigit()
      .foregroundStyle(Palette.ink2)
      .lineLimit(1)
      .padding(.horizontal, 9)
      .frame(minHeight: 26)
      .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
      .fixedSize(horizontal: true, vertical: false)
  }
}

/// Words alone as a button of a card, a line high with the reach of a full one.
struct WorkflowTextButtonStyle: ButtonStyle {
  var quiet = false
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .threadFont(15.5, .medium, relativeTo: .callout)
      .foregroundStyle(quiet ? Palette.ink2 : Palette.primaryInk)
      .lineLimit(1)
      .frame(minHeight: 38)
      .contentShape(Rectangle().inset(by: -3))
      .opacity(configuration.isPressed ? 0.55 : isEnabled ? 1 : 0.45)
  }
}

/// Words with the arrow of what opens a page.
struct WorkflowGoLabel: View {
  let title: Text

  var body: some View {
    HStack(spacing: 4) {
      title
      Image(icon: .chevronRight).font(Typography.icon(13)).opacity(0.7).accessibilityHidden(true)
    }
  }
}

/// One thing a workflow made, as a row shows it.
struct WorkflowOutput: Identifiable {
  struct File: Identifiable, Hashable {
    let id: String
  }

  enum Target: Hashable {
    case document(id: String, version: Int), link(URL), file(File)
  }

  let id: Int
  let icon: ImageResource
  var color = Palette.ink2
  let title: String
  var detail: String?
  /// What a tap opens; a branch is only named.
  var target: Target?

  static func list(
    _ items: [TaskDeliveryEntry.Deliverable], branch: String?, on host: HostModel?
  ) -> [WorkflowOutput] {
    var out = items.enumerated().map { index, item -> WorkflowOutput in
      switch item {
      case .document(let id, let version, let title):
        return WorkflowOutput(
          id: index, icon: .doc, title: title, detail: String(localized: "Version \(version)", table: "Yuyu"),
          target: .document(id: id, version: version))
      case .pullRequest(let url):
        let link = URL(string: url)
        let reference = link.flatMap(GitHubReference.init(link:))
        var found: PullRequest?
        if let reference, case .pull(let pull) = host?.references.found[reference.url] { found = pull }
        let number = reference.map { "\($0.owner)/\($0.repo) #\($0.number)" }
        let state = found.map { PullRequestLook.stateName($0.state.rawValue) }
        return WorkflowOutput(
          id: index, icon: PullRequestLook.icon(found?.state.rawValue ?? "open"),
          color: found.map { PullRequestLook.color($0.state.rawValue) } ?? Palette.ink2,
          title: found?.title ?? String(localized: "Pull request"),
          detail: [number ?? url, state].compactMap(\.self).joined(separator: " \u{00B7} "),
          target: link.map(Target.link))
      case .file(let title, let detail, let path):
        let shown = TaskDeliverableDisplay.file(title: title, detail: detail, path: path)
        return WorkflowOutput(
          id: index, icon: .file, title: shown.title, detail: shown.subtitle, target: .file(File(id: path)))
      case .link(let title, let detail, let url):
        let shown = TaskDeliverableDisplay.link(title: title, detail: detail, url: url)
        return WorkflowOutput(
          id: index, icon: .link, title: shown.title, detail: shown.subtitle, target: URL(string: url).map(Target.link))
      }
    }
    if let branch {
      out.append(WorkflowOutput(id: out.count, icon: .branch, title: branch, detail: String(localized: "Branch")))
    }
    return out
  }
}

/// What a workflow made, a row each on the card's gray ground; a card of its own on a gray page.
struct WorkflowOutputRows: View {
  let outputs: [WorkflowOutput]
  var raised = false
  let open: (WorkflowOutput.Target) -> Void
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: raised ? 20 : 14, style: .continuous)
    VStack(spacing: 0) {
      ForEach(outputs) { output in
        Group {
          if let target = output.target {
            Button {
              open(target)
            } label: {
              row(output)
            }
            .buttonStyle(WorkflowOutputStyle())
          } else {
            row(output).accessibilityElement(children: .combine)
          }
        }
        .overlay(alignment: .top) {
          if output.id != outputs.first?.id {
            Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 52)
          }
        }
      }
    }
    .background(raised ? Color.clear : Palette.subtle)
    .clipShape(shape)
    .background { if raised { Color.clear.raised(.card, in: shape) } }
  }

  private func row(_ output: WorkflowOutput) -> some View {
    HStack(spacing: 11) {
      Image(icon: output.icon).font(Typography.icon(18)).foregroundStyle(output.color)
        .frame(width: Typography.iconSpace(31), height: Typography.iconSpace(31))
        .background(raised ? Palette.subtle : Palette.card, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: output.title).threadFont(15.5, .medium, relativeTo: .callout).foregroundStyle(Palette.ink)
          .truncationMode(output.icon == .branch ? .middle : .tail)
          .lines(20, of: 15.5)
        if let detail = output.detail, !detail.isEmpty {
          Text(verbatim: detail).threadFont(13, relativeTo: .footnote).foregroundStyle(Palette.ink3).monospacedDigit()
            .lines(17, of: 13)
        }
      }
      .lineLimit(type.isAccessibilitySize ? 3 : 1)
      .frame(maxWidth: .infinity, alignment: .leading)
      if output.target != nil {
        Image(icon: .chevronRight).font(Typography.icon(13)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      }
    }
    .padding(.leading, 10)
    .padding(.trailing, 13)
    .padding(.vertical, 6)
    .frame(minHeight: 51)
    .contentShape(Rectangle())
  }
}

private struct WorkflowOutputStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(configuration.isPressed ? Palette.selected : .clear)
  }
}
