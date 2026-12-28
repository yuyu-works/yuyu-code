import SwiftUI
import UIKit
import YuyuKit

/// A vector preset, monogram, uploaded photo or avatar pack picture, with status and privacy badges.
struct BotAvatarView: View {
  let avatar: BotAvatar
  var size: CGFloat = 44
  var status: BotStatus? = nil
  var unread: Bool = false
  var isPrivate: Bool = false
  var offline: Bool = false
  var host: HostModel? = nil
  var botId: String? = nil
  var fallbackName: String = ""
  /// 状态圆点外圈切割色，应与所在容器背景色保持一致。
  var ground: Color = Palette.app
  /// 空闲但在线活跃 Bot 是否显示右下角绿色就绪圆点。
  var showReadyDot: Bool = false
  /// 是否由头像内部绘制右下角状态圆点（当外层卡片自行叠加状态徽标时可置为 false）。
  var showStatusDot: Bool = true
  /// 安静模式（如头像选择宫格中仅静态展示，不循环播放动画）。
  var quiet: Bool = false
  /// Surface governing motion restraint: list rows play one quiet cycle per state change with no
  /// ambient fidgets or bursts; hero headers play full loops, ambient fidgets, and bursts.
  var surface: BotFigureSurface = .list
  /// Enables tap, triple-tap, and hold reactions on standalone hero avatars with no conflicting tap action.
  var interactive: Bool = false
  /// Incrementing trigger forwarded from an enclosing header's VoiceOver "Poke" action.
  var pokeTrigger: Int = 0
  /// Keeps decorative avatars hidden from VoiceOver; standalone preview surfaces opt out to attach
  /// their own labeled accessibility element and custom actions.
  var accessibilityHidden: Bool = true

  @Environment(\.displayScale) private var displayScale
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @State private var particleStore = BotFigureParticleStore()
  @State private var isInViewport = true

  private var cornerRadius: CGFloat { size * 0.265 }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    ZStack {
      content(shape: shape)
        .frame(width: size, height: size)
        .clipShape(shape)
        .saturation(offline ? 0 : 1)
        .opacity(offline ? 0.62 : 1)
        .overlay {
          shape.strokeBorder(Palette.line, lineWidth: 0.5)
        }
    }
    .overlay {
      if !reduceMotion, scenePhase == .active, isInViewport, !particleStore.particles.isEmpty {
        BotFigureParticlesView(
          particles: particleStore.particles,
          size: size,
          paused: reduceMotion || scenePhase != .active || !isInViewport
        )
      }
    }
    .overlay(alignment: .bottomTrailing) {
      if showStatusDot {
        statusOverlay
      }
    }
    .overlay(alignment: .topTrailing) {
      if isPrivate && size >= 28 {
        privateLockBadge
      }
    }
    .onChange(of: reduceMotion) { _, reduced in
      if reduced { particleStore.clear() }
    }
    .onChange(of: scenePhase) { _, phase in
      if phase != .active { particleStore.clear() }
    }
    .onScrollVisibilityChange(threshold: 0.01) { visible in
      isInViewport = visible
      if !visible { particleStore.clear() }
    }
    .onDisappear {
      particleStore.clear()
    }
    .accessibilityHidden(accessibilityHidden)
  }

  private func assetKey(_ file: String?) -> AvatarKey? {
    guard let host, let botId, let file, !file.isEmpty else { return nil }
    let version = AvatarKey.botVersion(updatedAt: host.bot(botId)?.updatedAt)
    return .bot(hostId: host.id, botId: botId, file: file, version: version)
  }

  @ViewBuilder private func content(shape: RoundedRectangle) -> some View {
    switch avatar {
    case .preset(let preset, let palette, _, _):
      ZStack {
        palette.tileBackground
        BotFigureView(
          preset: preset,
          palette: palette,
          set: avatar.drawnSet,
          outfit: avatar.drawnOutfit,
          size: size,
          status: offline ? nil : status,
          unread: unread,
          botId: botId,
          surface: offline || quiet ? .still : surface,
          interactive: interactive && !offline && !quiet,
          quiet: quiet || offline,
          pokeTrigger: pokeTrigger,
          onEmitParticles: { kind in
            particleStore.emit(kind, size: size)
          },
          onClearParticles: {
            particleStore.clear()
          }
        )
      }
    case .monogram(let text, let palette):
      monogramTile(text: text, palette: palette)
    case .image(_, let crop):
      let cropScale = max(1.0, min(4.0, crop?.scale ?? 1.0))
      let maxPixelSize = AvatarImageDecoder.targetPixelSize(
        displayPoints: size, displayScale: displayScale, cropScale: cropScale)
      let isConnecting = host?.state == .connecting || host?.state == .reconnecting
      AvatarPicture(
        key: assetKey(avatar.primaryAssetFile),
        pending: isConnecting,
        canLoad: host?.state.isConnected ?? false,
        maxPixelSize: maxPixelSize,
        shape: shape,
        loader: botLoader()
      ) { uiImage in
        let offsetX = (crop?.x ?? 0) * size
        let offsetY = (crop?.y ?? 0) * size
        Image(uiImage: uiImage)
          .resizable()
          .interpolation(.high)
          .scaledToFill()
          .scaleEffect(cropScale)
          .offset(x: offsetX, y: offsetY)
      } fallback: {
        monogramTile(text: fallbackInitials, palette: .slate)
      }
    case .pack(let pack):
      packPicture(pack, shape: shape)
    }
  }

  /// The pack's picture for what the Bot is doing. While that one loads, or when the pack has none,
  /// its main picture stays, so a change of state never blinks.
  private func packPicture(_ pack: BotAvatar.Pack, shape: RoundedRectangle) -> some View {
    let still = offline || quiet
    let stateFile = pack.assetFile(for: still ? nil : status, unread: still ? false : unread)
    let stateKey = assetKey(stateFile)
    let hasState = stateKey.map { AvatarImageStore.shared.hasImage(for: $0) } ?? false
    let shownFile = hasState ? stateFile : pack.primaryFile
    let connected = host?.state.isConnected ?? false
    let maxPixelSize = AvatarImageDecoder.targetPixelSize(
      displayPoints: size, displayScale: displayScale, cropScale: 1)
    return ZStack {
      pack.tilePalette.tileBackground
      AvatarPicture(
        key: assetKey(shownFile),
        pending: host?.state == .connecting || host?.state == .reconnecting,
        canLoad: connected,
        maxPixelSize: maxPixelSize,
        shape: shape,
        loader: botLoader(packFile: shownFile)
      ) { uiImage in
        Image(uiImage: uiImage)
          .resizable()
          .interpolation(.high)
          .scaledToFill()
      } fallback: {
        monogramTile(text: fallbackInitials, palette: pack.tilePalette)
      }
    }
    .task(
      id: PackLoad(
        key: stateKey, canLoad: connected, maxPixelSize: maxPixelSize,
        reloadToken: stateKey.map { AvatarImageStore.shared.reloadToken(for: $0) } ?? 0)
    ) {
      guard let stateKey, stateFile != pack.primaryFile else { return }
      await AvatarImageStore.shared.loadCustom(
        for: stateKey, maxPixelSize: maxPixelSize, canFetch: connected, fetch: botLoader(packFile: stateFile))
    }
  }

  private struct PackLoad: Equatable {
    let key: AvatarKey?
    let canLoad: Bool
    let maxPixelSize: Int
    let reloadToken: Int
  }

  private func botLoader(packFile: String? = nil) -> (@Sendable () async -> AvatarFetchResult)? {
    guard let host, let botId else { return nil }
    let expected = packFile ?? avatar.primaryAssetFile
    return { await host.readBotAvatarResult(botId, packFile: packFile, expected: expected) }
  }

  private func monogramTile(text: String, palette: BotAvatarPalette) -> some View {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let display = trimmed.isEmpty ? fallbackInitials : String(trimmed.prefix(2)).uppercased()
    return ZStack {
      palette.tileBackground
      Text(verbatim: display)
        .font(.system(size: size * (display.count > 1 ? 0.36 : 0.44), weight: .bold, design: .rounded))
        .foregroundStyle(palette.ink)
        .minimumScaleFactor(0.7)
        .lineLimit(1)
    }
  }

  private var fallbackInitials: String {
    let trimmed = fallbackName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let first = trimmed.first else { return "B" }
    return String(first).uppercased()
  }

  @ViewBuilder private var statusOverlay: some View {
    if offline {
      dot(color: Palette.disabled)
    } else if let status {
      switch status {
      case .needsYou:
        dot(color: Palette.attDot)
      case .running:
        dot(color: Palette.online)
      case .paused:
        dot(color: Palette.disabled)
      case .idle:
        if unread {
          dot(color: Palette.control)
        } else if showReadyDot {
          dot(color: Palette.online)
        }
      }
    } else if unread {
      dot(color: Palette.control)
    }
  }

  private func dot(color: Color) -> some View {
    let dotSize = max(8, min(11, size * 0.24))
    let offset = max(1.5, size * 0.045)
    return Circle()
      .fill(color)
      .frame(width: dotSize, height: dotSize)
      .padding(2)
      .background(ground, in: Circle())
      .offset(x: offset, y: offset)
  }

  private var privateLockBadge: some View {
    let badgeSize = max(14, min(18, size * 0.34))
    let offset = max(2, size * 0.06)
    return ZStack {
      Circle().fill(ground)
      Circle()
        .fill(Palette.ink3.opacity(0.16))
        .padding(1.5)
      Image(systemName: "lock.fill")
        .font(.system(size: badgeSize * 0.48, weight: .semibold))
        .foregroundStyle(Palette.ink2)
    }
    .frame(width: badgeSize, height: badgeSize)
    .offset(x: offset, y: -offset)
  }
}

/// Attaches a localized VoiceOver "Poke" action to an enclosing header element without adding a
/// separate focus stop for the decorative avatar itself.
struct BotPokeAccessibilityActionModifier: ViewModifier {
  let enabled: Bool
  let onPoke: () -> Void

  func body(content: Content) -> some View {
    if enabled {
      let label = ShownLanguage.resources(of: .main).localizedString(
        forKey: "Poke", value: nil, table: "Yuyu")
      content.accessibilityAction(named: Text(verbatim: label), onPoke)
    } else {
      content
    }
  }
}

extension BotAvatarPalette {
  /// 与桌面端 `tokens.css` 完全对齐的浅/深色卡片背景色。
  var tileBackground: Color {
    switch self {
    case .fox: Color(light: 0xFFF0E8, dark: 0x362219)
    case .slate: Color(light: 0xEFF1F5, dark: 0x252A32)
    case .sage: Color(light: 0xEAF4EE, dark: 0x1C2E24)
    case .indigo: Color(light: 0xEEF0FF, dark: 0x22253A)
    case .amber: Color(light: 0xFDF5E4, dark: 0x312819)
    case .rose: Color(light: 0xFDEEF2, dark: 0x361F27)
    case .cyan: Color(light: 0xE8F5F8, dark: 0x192D33)
    case .plum: Color(light: 0xF5EFFA, dark: 0x2C2136)
    }
  }

  /// 兼容旧代码的柔和渐变色板属性。
  var gradient: LinearGradient {
    LinearGradient(colors: [topColor, bottomColor], startPoint: .topLeading, endPoint: .bottomTrailing)
  }

  var topColor: Color { tileBackground }
  var bottomColor: Color { tileBackground }

  /// 字母单字与图标使用的前景色（与桌面端 `--bot-avatar-*-fg` 完全一致）。
  var ink: Color {
    switch self {
    case .fox: Color(light: 0xC2410C, dark: 0xFF9A6C)
    case .slate: Color(light: 0x3B4656, dark: 0xC2CBD6)
    case .sage: Color(light: 0x266945, dark: 0x7FD4A0)
    case .indigo: Color(light: 0x3E47B8, dark: 0x9CA8FF)
    case .amber: Color(light: 0x8C5C00, dark: 0xEBBD62)
    case .rose: Color(light: 0xAB2E52, dark: 0xF08CA9)
    case .cyan: Color(light: 0x146375, dark: 0x72CFE0)
    case .plum: Color(light: 0x6B3D96, dark: 0xCCA2F0)
    }
  }

  /// Both the body and the palette picker use the desktop's paper colors.
  var swatchColor: Color {
    switch self {
    case .fox: Color(red: 0xFA / 255, green: 0x56 / 255, blue: 0x15 / 255)
    case .slate: Color(red: 0x5D / 255, green: 0x6E / 255, blue: 0x84 / 255)
    case .sage: Color(red: 0x2E / 255, green: 0x9E / 255, blue: 0x64 / 255)
    case .indigo: Color(red: 0x4F / 255, green: 0x5B / 255, blue: 0xE6 / 255)
    case .amber: Color(red: 0xF2 / 255, green: 0xA5 / 255, blue: 0x16 / 255)
    case .rose: Color(red: 0xE8 / 255, green: 0x45 / 255, blue: 0x7A / 255)
    case .cyan: Color(red: 0x16 / 255, green: 0x9C / 255, blue: 0xB8 / 255)
    case .plum: Color(red: 0x94 / 255, green: 0x55 / 255, blue: 0xD0 / 255)
    }
  }
}
