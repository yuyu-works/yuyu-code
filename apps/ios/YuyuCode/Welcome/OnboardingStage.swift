import SwiftUI
import YuyuKit

// The onboarding's stage: a sea illustration filling the card, and a picture of what the step
// means. The pictures are illustrations, not screens to use: words are bars, buttons are blocks of
// color, and only icons, marks and the site's address are drawn as they are.

enum OnboardingInk {
  static let page = Palette.app
  static let paper = Color(light: 0xFFFFFF, dark: 0x24252B)
  static let card = Color(light: 0xFFFFFF, dark: 0x1C1C1F)
  static let edge = Color(light: 0x000000, 0.08, dark: 0xFFFFFF, 0.1)
  static let bar = Color(light: 0x000000, 0.09, dark: 0xFFFFFF, 0.13)
  static let barStrong = Color(light: 0x000000, 0.55, dark: 0xFFFFFF, 0.6)
  static let shadow = Color(light: 0x1E325A, 0.2, dark: 0x000000, 0.45)
  static let snowTile = Color(light: 0xE6EEF9, dark: 0x1D2A3E)
  static let snowIcon = Color(light: 0x4F74A8, dark: 0xA3BEE6)
  static let foxTile = Color(light: 0xFDEEE3, dark: 0x3B2519)
  static let foxIcon = Color(light: 0xD4561E, dark: 0xFF9C6B)
  static let grayTile = Color(light: 0x000000, 0.05, dark: 0xFFFFFF, 0.08)
  static let warnFill = Color(light: 0xFFF5E8, dark: 0x33260F)
  static let warn = Color(light: 0xA95A0A, dark: 0xF4B262)
}

private extension OnboardingSea {
  var imageResource: ImageResource {
    switch self {
    case .arrive: .onboardingSeaArrive
    case .light: .onboardingSeaLight
    case .calm: .onboardingSeaCalm
    case .harbor: .onboardingSeaHarbor
    }
  }
}

/// One of the sea scenes filling its stage without showing the page behind it.
private struct OnboardingSeaBackdrop: View {
  let sea: OnboardingSea

  var body: some View {
    GeometryReader { proxy in
      let place = sea.placement(in: proxy.size)
      Image(sea.imageResource)
        .resizable()
        .interpolation(.high)
        .frame(width: place.width, height: place.height)
        .position(x: place.midX, y: place.midY)
    }
  }
}

/// The stage of a step, in the card above its words. Its backdrop is a sea illustration; its
/// foreground is either a responsive sky overlay or a 402 pt board scaled to the card.
struct OnboardingStage<Picture: View>: View {
  let sea: OnboardingSea
  let design: CGFloat?
  var headroom: CGFloat = 0
  let picture: Picture

  init(sea: OnboardingSea, @ViewBuilder picture: () -> Picture) {
    self.sea = sea
    self.design = nil
    self.headroom = 0
    self.picture = picture()
  }

  init(sea: OnboardingSea, design: CGFloat, headroom: CGFloat = 0, @ViewBuilder picture: () -> Picture) {
    self.sea = sea
    self.design = design
    self.headroom = headroom
    self.picture = picture()
  }

  var body: some View {
    GeometryReader { proxy in
      ZStack(alignment: .top) {
        OnboardingSeaBackdrop(sea: sea)
        if let design {
          let scale = min(1.2, proxy.size.height / (design - headroom), proxy.size.width / 402)
          picture
            .frame(width: 402, height: design, alignment: .top)
            .scaleEffect(scale, anchor: .bottom)
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .bottom)
        } else {
          picture
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
      }
      .clipped()
    }
    .accessibilityHidden(true)
  }
}

/// A step's picture, which the welcome page hands to the step to show above its words.
struct OnboardingPictureSlot {
  var height: CGFloat
  var picture: () -> AnyView
}

extension EnvironmentValues {
  @Entry var onboardingPicture: OnboardingPictureSlot?
}

// MARK: Picture parts

struct OnboardingBar: View {
  var width: CGFloat
  var height: CGFloat = 6
  var strong = false

  var body: some View {
    Capsule().fill(strong ? OnboardingInk.barStrong : OnboardingInk.bar).frame(width: width, height: height)
  }
}

/// A sheet of paper from the site or the app, tilted over the sea.
struct OnboardingPaper<Content: View>: View {
  var url: String?
  var window = false
  var width: CGFloat
  @ViewBuilder var content: Content

  var body: some View {
    VStack(spacing: 0) {
      if let url {
        HStack(spacing: 4) {
          Image(icon: .lock).font(.system(size: 8.5))
          Text(verbatim: url).font(.system(size: 9.5, weight: .medium))
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 10)
        .frame(height: 18)
        .background(Color.primary.opacity(0.06), in: Capsule())
        .frame(maxWidth: .infinity)
        .padding(.vertical, 7)
        .background(Color.primary.opacity(0.025))
        Rectangle().fill(OnboardingInk.edge).frame(height: 0.5)
      } else if window {
        HStack(spacing: 4) {
          ForEach(0..<3, id: \.self) { _ in Circle().fill(Color.primary.opacity(0.14)).frame(width: 6, height: 6) }
          Spacer()
        }
        .padding(.horizontal, 9)
        .frame(height: 20)
      }
      content
    }
    .frame(width: width)
    .background(OnboardingInk.paper, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(OnboardingInk.edge, lineWidth: 0.5))
    .shadow(color: Color(light: 0x2B3A55, 0.16, dark: 0x000000, 0.5), radius: 20, y: 12)
  }
}

/// A card tile with a symbol or a mark on it, floating in the sky (`.stage > .tile`).
struct OnboardingTile<Content: View>: View {
  var size: CGFloat = 48
  var angle: Double = 0
  @ViewBuilder var content: Content

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: size * 0.29, style: .continuous)
    content
      .frame(width: size, height: size)
      .background { shape.fill(Palette.card).shadow(color: OnboardingInk.shadow, radius: 9, y: 8) }
      .raised(.card, in: shape)
      .rotationEffect(.degrees(angle))
  }
}

/// The marks of the agents in the onboarding. GitHub Copilot and Pi are drawn here, since
/// the app has no other place for them yet.
struct OnboardingAgentMark: View {
  let agent: String
  let size: CGFloat
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    switch agent {
    case "copilot":
      VectorShape(path: Self.copilot, viewBox: CGRect(x: 0, y: 0, width: 16, height: 16))
        .fill(scheme == .dark ? Color.white : Color(hex: 0x1F2328), style: FillStyle(eoFill: true))
        .frame(width: size, height: size)
    case "pi":
      ZStack {
        VectorShape(path: Self.piCoral, viewBox: Self.piBox).fill(Color(hex: 0xF26B5B))
        VectorShape(path: Self.piBlue, viewBox: Self.piBox).fill(Color(hex: 0x3D7BF7))
        VectorShape(path: Self.piYellow, viewBox: Self.piBox).fill(Color(hex: 0xF5B83D))
      }
      .frame(width: size, height: size)
    default:
      AgentMark(agent, size: size)
    }
  }

  // Pi's mark: https://pi.dev/logo-auto.svg (MIT); GitHub Copilot's: the ACP Registry (Apache-2.0).
  private static let piBox = CGRect(x: 0, y: 0, width: 800, height: 800)
  private static let piCoral = SVGPath.parse("M165.29 165.29H517.36V400H400V282.65H165.29Z")
  private static let piBlue = SVGPath.parse("M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z")
  private static let piYellow = SVGPath.parse("M517.36 400H634.72V634.72H517.36Z")
  private static let copilot = SVGPath.parse(
    "M7.99816 14.2779C12.0678 14.2779 14.9997 11.6274 14.9997 10.9574V9.3189C14.939 8.77306 14.4165 7.82349 13.6074 7.48636C13.5959 7.42498 13.5859 7.36153 13.5756 7.29542C13.5506 7.13548 13.5231 6.95977 13.4649 6.75954C13.6409 6.31508 13.6873 5.81187 13.6873 5.31135C13.6873 4.54947 13.5757 3.76321 13.0811 3.13712C12.5745 2.4959 11.7737 2.15372 10.6972 2.03411C9.64215 1.91688 8.71828 2.06409 8.12157 2.70342C8.07827 2.74981 8.0345 2.79812 7.99655 2.84746C7.95861 2.79812 7.91805 2.74981 7.87475 2.70342C7.27804 2.06409 6.35416 1.91688 5.29908 2.03411C4.22263 2.15372 3.42181 2.4959 2.91521 3.13712C2.42057 3.76321 2.30905 4.54947 2.30905 5.31135C2.30905 5.81187 2.35539 6.31508 2.53142 6.75954C2.47323 6.95977 2.44574 7.13542 2.42072 7.29536C2.41037 7.3615 2.40044 7.42496 2.38893 7.48636C1.57983 7.82349 1.05728 8.77306 0.996582 9.3189V10.9574C0.996582 11.6274 3.92849 14.2779 7.99816 14.2779ZM10.5523 3.33859C9.63863 3.23707 9.25001 3.41798 9.0811 3.59896C8.90273 3.79007 8.76738 4.19254 8.86971 5.0112C8.94909 5.64627 9.13423 6.08757 9.41018 6.36929C9.67188 6.63645 10.0966 6.8426 10.8435 6.8426C11.6506 6.8426 11.9631 6.66867 12.1051 6.51046C12.2619 6.33577 12.3748 6.00462 12.3748 5.31135C12.3748 4.64141 12.2675 4.22455 12.0513 3.95077C11.8469 3.69214 11.4446 3.43773 10.5523 3.33859ZM6.91639 3.59896C6.74748 3.41798 6.35886 3.23707 5.44518 3.33859C4.55289 3.43773 4.15058 3.69214 3.94624 3.95077C3.72994 4.22455 3.62271 4.64141 3.62271 5.31135C3.62271 6.00462 3.73563 6.33577 3.89239 6.51046C4.03436 6.66867 4.34693 6.8426 5.15396 6.8426C5.90092 6.8426 6.32561 6.63645 6.58731 6.36929C6.86326 6.08757 7.0484 5.64627 7.12778 5.0112C7.23011 4.19254 7.09476 3.79007 6.91639 3.59896ZM7.99818 12.9788C9.99307 12.9788 12.0088 12.0076 12.3748 11.7248V8.00133L12.3546 7.90026C11.9257 8.08369 11.4142 8.1551 10.8435 8.1551C9.84049 8.1551 9.04148 7.86851 8.47257 7.28773C8.28092 7.09208 8.12536 6.87308 7.99978 6.6378C7.8742 6.87308 7.71544 7.09208 7.52378 7.28773C6.95488 7.86851 6.15587 8.1551 5.15283 8.1551C4.58212 8.1551 4.07068 8.08369 3.6418 7.90026L3.62158 8.00133V11.7248C3.98755 12.0076 6.00329 12.9788 7.99818 12.9788Z M6.46854 9.0301C6.83097 9.0301 7.12479 9.32391 7.12479 9.68635V10.9988C7.12479 11.3613 6.83097 11.6551 6.46854 11.6551C6.1061 11.6551 5.81229 11.3613 5.81229 10.9988V9.68635C5.81229 9.32391 6.1061 9.0301 6.46854 9.0301Z M10.1873 9.68635C10.1873 9.32391 9.89347 9.0301 9.53104 9.0301C9.1686 9.0301 8.87479 9.32391 8.87479 9.68635V10.9988C8.87479 11.3613 9.1686 11.6551 9.53104 11.6551C9.89347 11.6551 10.1873 11.3613 10.1873 10.9988V9.68635Z"
  )
}

/// GitHub's mark (octicons, MIT).
let githubMark = SVGPath.parse(
  "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38C13.71 14.53 16 11.53 16 8c0-4.42-3.58-8-8-8z"
)

// MARK: Pictures

/// Agent tiles and the greeting bubble in the sky above the orange-sail boat.
struct WelcomePicture: View {
  var body: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      let height = proxy.size.height
      let tile = min(50, max(24, min(width * 0.135, height * 0.14)))
      let icon = tile * 0.5
      let font = min(14.5, max(10.5, height * 0.042))
      let bubbleX = max(width * 0.258, width * 0.137 + tile / 2 + 10)
      let bubbleSpace = max(0, width - bubbleX - 12)
      let bubbleShape = UnevenRoundedRectangle(
        topLeadingRadius: font, bottomLeadingRadius: 4, bottomTrailingRadius: font, topTrailingRadius: font,
        style: .continuous)
      ZStack(alignment: .topLeading) {
        agent("claude-code", -7, tile: tile, icon: icon).position(x: width * 0.142, y: height * 0.153)
        agent("opencode", 5, tile: tile, icon: icon).position(x: width * 0.406, y: height * 0.123)
        agent("gemini", 4, tile: tile, icon: icon).position(x: width * 0.137, y: height * 0.410)
        agent("codex", 6, tile: tile, icon: icon).position(x: width * 0.847, y: height * 0.178)
        Text("Hi, I'm Kettu")
          .font(.system(size: font, weight: .medium))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .minimumScaleFactor(0.8)
          .padding(.horizontal, font * 0.9)
          .padding(.vertical, font * 0.52)
          .background { bubbleShape.fill(Palette.card).shadow(color: OnboardingInk.shadow, radius: 8, y: 8) }
          .raised(.card, in: bubbleShape)
          .frame(width: bubbleSpace, alignment: .leading)
          .position(x: bubbleX + bubbleSpace / 2, y: height * 0.378)
      }
      .frame(width: width, height: height, alignment: .topLeading)
    }
    .dynamicTypeSize(.large)
  }

  private func agent(_ id: String, _ angle: Double, tile: CGFloat, icon: CGFloat) -> some View {
    OnboardingTile(size: tile, angle: angle) { OnboardingAgentMark(agent: id, size: icon) }
  }
}

/// A laptop and a server in the sky above the lighthouse and sailboat: either way reaches both.
struct ChoosePicture: View {
  var body: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      let height = proxy.size.height
      let tile = min(48, max(24, height * 0.24))
      let icon = tile * 0.46
      let padX = max(12, min(22, width * 0.055))
      let padY = max(8, min(20, height * 0.095))
      ZStack(alignment: .topLeading) {
        OnboardingTile(size: tile, angle: -6) {
          Image(icon: .laptop).font(.system(size: icon)).foregroundStyle(Palette.iconInk)
        }
        .position(x: padX + tile / 2, y: padY + tile / 2)
        OnboardingTile(size: tile, angle: 5) {
          Image(icon: .server).font(.system(size: icon)).foregroundStyle(Palette.iconInk)
        }
        .position(x: width - padX - tile / 2, y: padY + 3 + tile / 2)
      }
      .frame(width: width, height: height, alignment: .topLeading)
    }
    .dynamicTypeSize(.large)
  }
}

/// The sign-in page: its title, the email field and Continue, and the other ways under a hairline.
struct SignInPicture: View {
  var body: some View {
    OnboardingPaper(url: YuyuBrand.host, width: 232) {
      VStack(spacing: 0) {
        FoxMark(size: 30)
        Text("Sign in").font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.ink).padding(.top, 8)
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .strokeBorder(OnboardingInk.bar, lineWidth: 1)
          .frame(width: 184, height: 30)
          .overlay(alignment: .leading) {
            Text("Email").font(.system(size: 11.5)).foregroundStyle(Palette.ink3).padding(.leading, 10)
          }
          .padding(.top, 12)
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Palette.ink)
          .frame(width: 184, height: 30)
          .overlay { Text("Continue").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.onFill) }
          .padding(.top, 7)
        HStack(spacing: 8) {
          Rectangle().fill(OnboardingInk.bar).frame(height: 1)
          Circle().fill(OnboardingInk.bar).frame(width: 4, height: 4)
          Rectangle().fill(OnboardingInk.bar).frame(height: 1)
        }
        .frame(width: 184)
        .padding(.top, 13)
        HStack(spacing: 14) {
          circle {
            VectorShape(path: githubMark, viewBox: CGRect(x: 0, y: 0, width: 16, height: 16)).fill(Palette.ink)
              .frame(width: 15, height: 15)
          }
          circle {
            Text(verbatim: "G").font(.system(size: 15, weight: .bold, design: .rounded)).foregroundStyle(
              Color(hex: 0x4285F4))
          }
          circle { DownloadPicture.logo("macOS", size: 16).foregroundStyle(Palette.ink) }
        }
        .padding(.top, 13)
      }
      .padding(.top, 16)
      .padding(.bottom, 20)
    }
    .dynamicTypeSize(.large)
    .rotationEffect(.degrees(-3))
    .padding(.top, 12)
  }

  private func circle(@ViewBuilder _ icon: () -> some View) -> some View {
    icon()
      .frame(width: 34, height: 34)
      .background(OnboardingInk.paper, in: Circle())
      .overlay(Circle().strokeBorder(OnboardingInk.bar, lineWidth: 1))
  }
}

/// The account's devices, one of them to sign out.
struct DevicesPicture: View {
  var body: some View {
    OnboardingPaper(url: YuyuBrand.sitePage("/account/devices/"), width: 236) {
      VStack(alignment: .leading, spacing: 0) {
        HStack {
          OnboardingBar(width: 70, height: 8, strong: true)
          Spacer()
          Capsule().fill(Palette.warning.opacity(0.16)).frame(width: 34, height: 14)
            .overlay { Capsule().fill(Palette.warning.opacity(0.8)).frame(width: 18, height: 4) }
        }
        .padding(.bottom, 12)
        row(.phone, out: false)
        row(.laptop, out: true)
        row(.tablet, out: false)
      }
      .padding(16)
    }
    .rotationEffect(.degrees(3))
    .padding(.top, 14)
  }

  private func row(_ icon: ImageResource, out: Bool) -> some View {
    HStack(spacing: 10) {
      Image(icon: icon).font(.system(size: 15)).foregroundStyle(.secondary)
        .frame(width: 26, height: 26)
        .background(OnboardingInk.grayTile, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      VStack(alignment: .leading, spacing: 5) {
        OnboardingBar(width: 66, height: 6, strong: true)
        OnboardingBar(width: 44, height: 5)
      }
      Spacer()
      Capsule()
        .strokeBorder(out ? Palette.dangerStrong.opacity(0.7) : OnboardingInk.bar, lineWidth: 1)
        .frame(width: 38, height: 18)
        .overlay {
          Capsule().fill(out ? Palette.dangerStrong.opacity(0.7) : OnboardingInk.bar).frame(width: 20, height: 4)
        }
    }
    .padding(.vertical, 6)
  }
}

/// Kettu linked to the account's computers: one paired, one pairing, one offline.
struct ComputersPicture: View {
  var body: some View {
    ZStack(alignment: .topLeading) {
      link(to: CGPoint(x: 112, y: 128), Palette.online)
      link(to: CGPoint(x: 201, y: 124), Palette.control)
      link(to: CGPoint(x: 290, y: 128), Palette.faint)
      AppIconChoice.current.preview.resizable()
        .frame(width: 50, height: 50)
        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
        .shadow(color: Color(red: 20 / 255, green: 30 / 255, blue: 60 / 255).opacity(0.3), radius: 11, y: 10)
        .offset(x: 176, y: 54)
      computer("Linux", dot: .online).offset(x: 88, y: 122)
      computer("macOS", dot: .pairing).offset(x: 177, y: 126)
      computer("Windows", dot: .offline).opacity(0.6).offset(x: 266, y: 122)
    }
    .frame(width: 402, height: 180, alignment: .topLeading)
  }

  private enum Dot { case online, pairing, offline }

  private func link(to end: CGPoint, _ color: Color) -> some View {
    Path { path in
      path.move(to: CGPoint(x: 201, y: 90))
      path.addLine(to: end)
    }
    .stroke(color, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, dash: [1, 6]))
  }

  private func computer(_ system: String, dot: Dot) -> some View {
    OnboardingTile {
      HostIcon(HostInfo(id: system, name: system, kind: .desktop, system: system), size: system == "Windows" ? 20 : 22)
        .foregroundStyle(Palette.ink2)
    }
    .overlay(alignment: .bottomTrailing) {
      Group {
        switch dot {
        case .online: Circle().fill(Palette.online)
        case .pairing:
          Circle().fill(Palette.control).background(Circle().fill(Palette.control.opacity(0.18)).padding(-3))
        case .offline: Circle().strokeBorder(Palette.faint, lineWidth: 1.5).background(Circle().fill(Palette.card))
        }
      }
      .frame(width: 8, height: 8)
      .background(Circle().fill(Palette.card).padding(-2))
      .offset(x: 3, y: 3)
    }
  }
}

/// The download page.
struct DownloadPicture: View {
  var body: some View {
    OnboardingPaper(url: YuyuBrand.sitePage("/download/"), width: 250) {
      VStack(spacing: 0) {
        FoxMark(size: 28).dynamicTypeSize(.large)
        OnboardingBar(width: 130, height: 9, strong: true).padding(.top, 10)
        OnboardingBar(width: 96).padding(.top, 7)
        RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Palette.ink)
          .frame(width: 150, height: 30)
          .overlay {
            HStack(spacing: 6) {
              Image(icon: .arrowDown).font(.system(size: 13))
              Capsule().frame(width: 56, height: 5)
            }
            .foregroundStyle(Palette.onFill.opacity(0.85))
          }
          .padding(.top, 16)
        HStack(spacing: 14) {
          system("macOS")
          system("Windows")
          system("Linux")
        }
        .padding(.top, 14)
      }
      .padding(.top, 16)
      .padding(.bottom, 24)
    }
    .rotationEffect(.degrees(-3))
    .padding(.top, 14)
  }

  private func system(_ name: String) -> some View {
    HStack(spacing: 4) {
      Self.logo(name, size: 11).foregroundStyle(.secondary)
      OnboardingBar(width: 24, height: 4)
    }
  }

  /// A system's logo, as a computer of that system is drawn.
  static func logo(_ system: String, size: CGFloat) -> some View {
    HostIcon(HostInfo(id: system, name: system, kind: .desktop, system: system), size: size)
  }
}

/// The top of a phone rising over the sea, a request to answer on its Lock Screen.
struct LockScreenPicture: View {
  var body: some View {
    ZStack(alignment: .topLeading) {
      UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24, style: .continuous)
        .fill(
          LinearGradient(
            stops: [
              .init(color: Color(hex: 0xC9D7EE), location: 0), .init(color: Color(hex: 0xE9EEF8), location: 0.7),
            ], startPoint: .top, endPoint: .bottom)
        )
        .overlay(alignment: .top) {
          ZStack(alignment: .top) {
            Capsule().fill(.black).frame(width: 62, height: 18).padding(.top, 9)
            Capsule().fill(.white.opacity(0.88)).frame(width: 92, height: 26).padding(.top, 36)
            notification.padding(.horizontal, 10).padding(.top, 74)
          }
        }
        .padding([.top, .horizontal], 7)
        .background(
          UnevenRoundedRectangle(topLeadingRadius: 30, topTrailingRadius: 30, style: .continuous)
            .fill(Color(hex: 0x16181D))
            .shadow(color: Color(red: 20 / 255, green: 30 / 255, blue: 60 / 255).opacity(0.3), radius: 20, y: 20)
        )
        .frame(width: 210, height: 170)
        .offset(x: 96, y: 52)
    }
    .frame(width: 402, height: 200, alignment: .topLeading)
  }

  private var notification: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 7) {
        AppIconChoice.current.preview.resizable()
          .frame(width: 20, height: 20)
          .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        VStack(alignment: .leading, spacing: 6) {
          Capsule().fill(Color.black.opacity(0.72)).frame(height: 6)
          Capsule().fill(Color.black.opacity(0.22)).frame(height: 6)
        }
        .frame(width: 76)
      }
      HStack(spacing: 6) {
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.black.opacity(0.07)).frame(height: 22)
          .overlay { Image(icon: .close).font(.system(size: 12)).foregroundStyle(Color(hex: 0xDC3F3A)) }
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color(hex: 0x0060E2).opacity(0.14)).frame(height: 22)
          .overlay { Image(icon: .check).font(.system(size: 12)).foregroundStyle(Color(hex: 0x0A59CC)) }
      }
    }
    .padding(10)
    .background(
      RoundedRectangle(cornerRadius: 16, style: .continuous).fill(.white.opacity(0.92))
        .shadow(color: .black.opacity(0.2), radius: 9, y: 8))
  }
}

/// A computer and this iPhone on the same network.
struct NetworkPicture: View {
  var body: some View {
    ZStack {
      Path { path in
        path.move(to: CGPoint(x: 152, y: 206))
        path.addQuadCurve(to: CGPoint(x: 268, y: 206), control: CGPoint(x: 210, y: 176))
      }
      .stroke(Palette.lineStrong, style: StrokeStyle(lineWidth: 1.2, lineCap: .round, dash: [2, 5]))
      Image(icon: .wifi)
        .font(.system(size: 21))
        .foregroundStyle(OnboardingInk.snowIcon)
        .frame(width: 44, height: 44)
        .background(OnboardingInk.snowTile, in: Circle())
        .overlay(Circle().strokeBorder(OnboardingInk.edge, lineWidth: 0.5))
        .shadow(color: OnboardingInk.shadow, radius: 8, y: 4)
        .position(x: 210, y: 150)
      device(.laptop, width: 112, height: 84, icon: 46).rotationEffect(.degrees(-5)).position(x: 112, y: 240)
      device(UIDevice.current.userInterfaceIdiom == .pad ? .tablet : .phone, width: 58, height: 96, icon: 40)
        .rotationEffect(.degrees(6)).position(x: 300, y: 236)
    }
    .frame(width: 402, height: 330)
  }

  private func device(_ image: ImageResource, width: CGFloat, height: CGFloat, icon: CGFloat) -> some View {
    Image(icon: image)
      .font(.system(size: icon))
      .foregroundStyle(Palette.ink)
      .frame(width: width, height: height)
      .background(OnboardingInk.paper, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(OnboardingInk.edge, lineWidth: 0.5))
      .shadow(color: OnboardingInk.shadow, radius: 12, y: 6)
  }
}

/// Kettu's window on the computer at Settings › Remote access, its pairing code shown.
struct AddDevicePicture: View {
  private static let widths: [CGFloat] = [34, 28, 38, 40, 26, 32]

  var body: some View {
    OnboardingPaper(window: true, width: 268) {
      HStack(alignment: .top, spacing: 0) {
        VStack(alignment: .leading, spacing: 9) {
          ForEach(0..<6, id: \.self) { index in
            HStack(spacing: 5) {
              RoundedRectangle(cornerRadius: 2).fill(index == 3 ? Palette.control.opacity(0.7) : OnboardingInk.bar)
                .frame(width: 8, height: 8)
              Capsule().fill(index == 3 ? Palette.control.opacity(0.5) : OnboardingInk.bar)
                .frame(width: Self.widths[index], height: 5)
            }
          }
        }
        .padding(.leading, 12)
        .padding(.top, 6)
        .frame(width: 76, alignment: .leading)
        Rectangle().fill(OnboardingInk.edge).frame(width: 0.5)
        VStack(spacing: 0) {
          OnboardingBar(width: 72, height: 8, strong: true)
          Image(icon: .scan)
            .font(.system(size: 50))
            .foregroundStyle(Palette.ink)
            .padding(8)
            .background(OnboardingInk.paper, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(OnboardingInk.bar, lineWidth: 1)
            )
            .padding(.top, 12)
          OnboardingBar(width: 96, height: 5).padding(.top, 12)
          OnboardingBar(width: 70, height: 5).padding(.top, 6)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
      }
      .fixedSize(horizontal: false, vertical: true)
      .padding(.bottom, 18)
    }
    .rotationEffect(.degrees(-3))
    .padding(.top, 14)
  }
}

/// The computer just added, in the sky above the fleet entering harbor.
struct AddedPicture: View {
  let info: HostInfo
  var topInset: CGFloat = 0

  var body: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      let height = proxy.size.height
      let tile = min(72, max(32, min(width * 0.18, height * 0.24)))
      let padRight = max(16, width * 0.075)
      let x = width - padRight - tile / 2
      let minY = topInset + 8 + tile / 2
      let maxY = max(tile / 2 + 8, height - tile / 2 - 14)
      let y = min(max(height * 0.16 + tile / 2, minY), maxY)
      let badge = max(18, tile * 0.33)
      let badgeOffset = badge * 0.25
      OnboardingTile(size: tile, angle: 6) {
        HostIcon(info, size: tile * 0.42).foregroundStyle(Palette.ink)
      }
      .overlay(alignment: .bottomTrailing) {
        Image(icon: .check)
          .font(.system(size: badge * 0.58))
          .foregroundStyle(.white)
          .frame(width: badge, height: badge)
          .background(Palette.ok, in: Circle())
          .overlay(Circle().stroke(OnboardingInk.paper, lineWidth: max(1.8, badge * 0.10)))
          .offset(x: badgeOffset, y: badgeOffset)
      }
      .position(x: x, y: y)
    }
    .dynamicTypeSize(.large)
  }
}
