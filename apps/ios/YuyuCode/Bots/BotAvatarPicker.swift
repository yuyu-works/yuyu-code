import PhotosUI
import SwiftUI
import UIKit
import YuyuKit

/// The built-in characters, one group per set, monograms and uploaded photos.
struct BotAvatarPicker: View {
  enum Mode: String, CaseIterable {
    case animal
    case monogram
    case photo

    var title: Text {
      switch self {
      case .animal: Text("Characters", tableName: "Yuyu")
      case .monogram: Text("Letters")
      case .photo: Text("Photo")
      }
    }
  }

  let initialAvatar: BotAvatar
  let botName: String
  /// Given for a Bot that exists already, which can also take a photo.
  var host: HostModel? = nil
  var botId: String? = nil
  let onPicked: (BotAvatar) -> Void

  @Environment(\.putAway) private var putAway
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @State private var previewPokeToken = 0
  @State private var mode: Mode
  /// The character, set and outfit are kept as stored, ids only a newer app draws included, until
  /// another character is picked. The outfit stays through that too: plush is drawn without it.
  @State private var preset: BotAvatarPreset
  @State private var set: String?
  @State private var outfit: String?
  @State private var palette: BotAvatarPalette
  @State private var monogramText: String
  @State private var selectedPhotoItem: PhotosPickerItem?
  @State private var photoPickerPresented = false
  @State private var uploadedAvatar: BotAvatar?
  @State private var pendingUpload: BotAvatarImage.Encoded?
  @State private var pendingPreview: UIImage?
  @State private var keepingInitialPack: Bool
  @State private var uploadGate = BotAvatarUploadGate()
  @State private var uploadTask: Task<Void, Never>?
  @State private var uploadError: String?

  private var uploading: Bool { uploadGate.inFlight }
  private var canDone: Bool {
    !uploadGate.blocksDone(isPhotoMode: mode == .photo, hasPendingUpload: pendingUpload != nil)
  }

  init(
    initialAvatar: BotAvatar,
    botName: String,
    host: HostModel? = nil,
    botId: String? = nil,
    onPicked: @escaping (BotAvatar) -> Void
  ) {
    self.initialAvatar = initialAvatar
    self.botName = botName
    self.host = host
    self.botId = botId
    self.onPicked = onPicked
    switch initialAvatar {
    case .preset(let p, let pal, let set, let outfit):
      _mode = State(initialValue: .animal)
      _preset = State(initialValue: p)
      _set = State(initialValue: set)
      _outfit = State(initialValue: outfit)
      _palette = State(initialValue: pal)
      _monogramText = State(initialValue: String(botName.prefix(2)).uppercased())
      _keepingInitialPack = State(initialValue: false)
    case .monogram(let text, let pal):
      _mode = State(initialValue: .monogram)
      _preset = State(initialValue: .fox)
      _palette = State(initialValue: pal)
      _monogramText = State(initialValue: text)
      _keepingInitialPack = State(initialValue: false)
    case .image:
      _mode = State(initialValue: host != nil && botId != nil ? .photo : .animal)
      _preset = State(initialValue: .fox)
      _palette = State(initialValue: .fox)
      _monogramText = State(initialValue: String(botName.prefix(2)).uppercased())
      _keepingInitialPack = State(initialValue: false)
    case .pack(let pack):
      _mode = State(initialValue: host != nil && botId != nil ? .photo : .animal)
      _preset = State(initialValue: .fox)
      _palette = State(initialValue: pack.palette ?? .fox)
      _monogramText = State(initialValue: String(botName.prefix(2)).uppercased())
      _keepingInitialPack = State(initialValue: true)
    }
  }

  private var previewAvatar: BotAvatar {
    if keepingInitialPack {
      return initialAvatar
    }
    switch mode {
    case .animal:
      return .preset(preset: preset, palette: palette, set: set, outfit: outfit)
    case .monogram:
      return .monogram(
        text: monogramText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "B" : monogramText,
        palette: palette)
    case .photo:
      return uploadedAvatar ?? initialAvatar
    }
  }

  private var canPokePreview: Bool {
    guard mode == .animal, !keepingInitialPack else { return false }
    return BotAvatarMotionPolicy(
      size: 84,
      surface: .hero,
      interactive: true,
      reduceMotion: reduceMotion,
      isVisible: true,
      isAppActive: scenePhase == .active
    ).allowsInteraction
  }

  private var previewAccessibilityLabel: String {
    switch keepingInitialPack ? .photo : mode {
    case .animal:
      return "\(preset.displayLabel(in: shown.drawnSet)), \(palette.displayLabel)"
    case .monogram:
      let letters = monogramText.trimmingCharacters(in: .whitespacesAndNewlines)
      return "\(letters.isEmpty ? "B" : letters), \(palette.displayLabel)"
    case .photo:
      return botName.isEmpty
        ? String(localized: "Photo", bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
        : botName
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Picture"), canClose: !uploading) {
        Button("Done") {
          guard canDone else { return }
          onPicked(previewAvatar)
          putAway()
        }
        .fontWeight(.semibold)
        .disabled(!canDone)
      }
      ScrollView {
        VStack(spacing: 18) {
          Group {
            if mode == .photo, let pendingPreview {
              Image(uiImage: pendingPreview)
                .resizable()
                .scaledToFill()
                .frame(width: 84, height: 84)
                .clipShape(RoundedRectangle(cornerRadius: 84 * 0.265, style: .continuous))
            } else {
              BotAvatarView(
                avatar: previewAvatar,
                size: 84,
                host: host,
                botId: botId,
                fallbackName: botName,
                ground: Palette.app,
                surface: .hero,
                interactive: true,
                pokeTrigger: previewPokeToken,
                accessibilityHidden: false
              )
            }
          }
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: previewAccessibilityLabel))
          .accessibilityAddTraits(.isImage)
          .modifier(
            BotPokeAccessibilityActionModifier(enabled: canPokePreview) {
              previewPokeToken &+= 1
            }
          )
          .padding(.top, 4)

          Segmented(
            selection: $mode,
            options: host != nil && botId != nil ? [.animal, .monogram, .photo] : [.animal, .monogram]
          ) { $0.title }
          .disabled(uploading)
          .padding(.horizontal, 16)

          switch mode {
          case .animal:
            palettePicker
            characterGroups
          case .monogram:
            palettePicker
            monogramEditor
          case .photo:
            photoUploader
          }
        }
        .padding(.bottom, 24)
      }
    }
    .drawerHeight(.half(560, tall: 700), dragLocked: uploading, fill: Palette.app)
    .drawerDismissDisabled(uploading)
    .interactiveDismissDisabled(uploading)
    .onDisappear {
      uploadGate.cancelInFlight()
      uploadTask?.cancel()
      uploadTask = nil
    }
    .onChange(of: mode) { _, newMode in
      if newMode == .monogram { keepingInitialPack = false }
      uploadError = nil
    }
    .onChange(of: selectedPhotoItem) { _, item in
      if let item {
        selectedPhotoItem = nil
        uploadPhoto(item)
      }
    }
  }

  private var palettePicker: some View {
    HStack(spacing: 0) {
      ForEach(BotAvatarPalette.allCases, id: \.self) { pal in
        let selected = pal == palette
        Button {
          keepingInitialPack = false
          palette = pal
        } label: {
          Circle()
            .fill(pal.swatchColor)
            .frame(width: 28, height: 28)
            .overlay {
              if selected {
                Circle().strokeBorder(.white, lineWidth: 2).padding(2)
              }
            }
            .overlay {
              if selected {
                Circle().strokeBorder(pal.swatchColor, lineWidth: 1.5).padding(-2)
              }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: pal.displayLabel))
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
    .padding(.horizontal, 16)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: lookLabel(BotAvatarPalette.groupLabelKey)))
  }

  /// What Done saves draws in; an id only a newer app draws shows as a geometric monster.
  private var shown: BotAvatar { .preset(preset: preset, palette: palette, set: set, outfit: outfit) }

  private func lookLabel(_ key: String) -> String {
    ShownLanguage.resources(of: .main).localizedString(forKey: key, value: nil, table: "Yuyu")
  }

  private func sectionTitle(_ key: String) -> some View {
    Text(verbatim: lookLabel(key))
      .font(Typography.scaled(13, .medium, relativeTo: .footnote))
      .foregroundStyle(Palette.ink2)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 20)
      .accessibilityAddTraits(.isHeader)
  }

  private var characterGroups: some View {
    VStack(spacing: 22) {
      ForEach(BotAvatarSet.allCases, id: \.self) { group in
        VStack(spacing: 12) {
          sectionTitle(group.labelKey)
          characterGrid(group)
        }
      }
    }
  }

  private func characterGrid(_ group: BotAvatarSet) -> some View {
    let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: 4)
    return LazyVGrid(columns: columns, spacing: 14) {
      ForEach(BotAvatarPreset.allPresets, id: \.rawValue) { item in
        let selected = !keepingInitialPack && group == shown.drawnSet && item == preset.resolvedAnimal
        Button {
          keepingInitialPack = false
          guard !selected else { return }
          preset = item
          set = group.rawValue
        } label: {
          VStack(spacing: 5) {
            BotAvatarView(
              avatar: .preset(preset: item, palette: palette, set: group.rawValue, outfit: outfit),
              size: 56,
              ground: Palette.app,
              quiet: true
            )
            .overlay {
              if selected {
                RoundedRectangle(cornerRadius: 56 * 0.265, style: .continuous)
                  .strokeBorder(Palette.control, lineWidth: 2.2)
              }
            }
            Text(verbatim: item.displayLabel(in: group))
              .font(Typography.scaled(11.5, selected ? .semibold : .regular, relativeTo: .caption2))
              .foregroundStyle(selected ? Palette.primaryInk : Palette.ink2)
              .lineLimit(1)
              .minimumScaleFactor(0.8)
          }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
    .padding(.horizontal, 16)
  }

  private var monogramEditor: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("1 or 2 letters")
        .font(Typography.scaled(13, .medium, relativeTo: .footnote))
        .foregroundStyle(Palette.ink2)
      TextField("DV", text: $monogramText)
        .textInputAutocapitalization(.characters)
        .autocorrectionDisabled()
        .font(Typography.scaled(20, .bold, relativeTo: .title3))
        .padding(12)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
        }
        .onChange(of: monogramText) { _, val in
          let trimmed = String(val.prefix(2))
          if trimmed != val { monogramText = trimmed }
        }
    }
    .padding(.horizontal, 20)
  }

  private var photoUploader: some View {
    VStack(spacing: 12) {
      if let uploadError {
        Text(verbatim: uploadError)
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.danger)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 24)
      }

      if pendingUpload != nil {
        Button {
          retryPendingUpload()
        } label: {
          HStack(spacing: 8) {
            if uploading {
              DotMatrix(phase: .chase, size: 15, tint: Palette.primaryInk)
            }
            Text(uploading ? "Uploading photo…" : "Retry")
              .font(Typography.scaled(15, .semibold, relativeTo: .callout))
              .foregroundStyle(Palette.primaryInk)
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 13)
          .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(uploading)
        .padding(.horizontal, 20)
      }

      Button {
        photoPickerPresented = true
      } label: {
        HStack(spacing: 8) {
          if uploading && pendingUpload == nil {
            DotMatrix(phase: .chase, size: 15, tint: Palette.primaryInk)
          } else {
            Image(icon: .image).font(Typography.icon(17))
          }
          Text(uploading && pendingUpload == nil ? "Uploading photo…" : "Choose photo from library")
            .font(Typography.scaled(15, .semibold, relativeTo: .callout))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 13)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
        }
      }
      .buttonStyle(.plain)
      .disabled(uploading)
      .padding(.horizontal, 20)
      .photosPicker(isPresented: $photoPickerPresented, selection: $selectedPhotoItem, matching: .images)

      let fallbackComputer = String(
        localized: "the Bot's computer", table: "Yuyu",
        bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
      Text("Photos are cropped to a square and stored on \(host?.displayName ?? fallbackComputer).")
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 24)
    }
  }

  private func uploadPhoto(_ item: PhotosPickerItem) {
    guard let host, let botId, let token = uploadGate.begin() else { return }
    uploadError = nil
    pendingUpload = nil
    pendingPreview = nil
    uploadTask = Task {
      defer {
        uploadGate.finish(token)
        if uploadGate.sequence == token { uploadTask = nil }
      }
      do {
        let transferred = try await item.loadTransferable(type: PickedImageTransfer.self)
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        guard let transferred else {
          uploadError = String(localized: "This picture can't be read.")
          return
        }
        let raw: Data
        switch transferred.outcome {
        case .data(let data):
          raw = data
        case .tooLarge:
          uploadError = RemoteChannel.tooLarge
          return
        case .unreadable:
          uploadError = String(localized: "This picture can't be read.")
          return
        case .failed(let message):
          uploadError = message
          return
        }
        let encoded = try await Task.detached(priority: .userInitiated) {
          try BotAvatarImage.prepare(raw)
        }.value
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        let preview = UIImage(data: encoded.data)
        pendingUpload = encoded
        pendingPreview = preview
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        let updated = try await host.uploadBotAvatar(
          botId, mimeType: encoded.mimeType, dataBase64: encoded.dataBase64)
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        keepingInitialPack = false
        pendingUpload = nil
        pendingPreview = nil
        uploadedAvatar = updated.avatar
      } catch is CancellationError {
        return
      } catch BotAvatarImage.Failure.tooLarge {
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        uploadError = String(localized: "This picture is too large to send, even scaled down.")
      } catch BotAvatarImage.Failure.unreadable {
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        uploadError = String(localized: "This picture can't be read.")
      } catch {
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        uploadError = host.words(for: error)
      }
    }
  }

  private func retryPendingUpload() {
    guard let host, let botId, let encoded = pendingUpload, let token = uploadGate.begin() else { return }
    uploadError = nil
    uploadTask = Task {
      defer {
        uploadGate.finish(token)
        if uploadGate.sequence == token { uploadTask = nil }
      }
      do {
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        let updated = try await host.uploadBotAvatar(
          botId, mimeType: encoded.mimeType, dataBase64: encoded.dataBase64)
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        keepingInitialPack = false
        pendingUpload = nil
        pendingPreview = nil
        uploadedAvatar = updated.avatar
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, uploadGate.isCurrent(token) else { return }
        uploadError = host.words(for: error)
      }
    }
  }
}
