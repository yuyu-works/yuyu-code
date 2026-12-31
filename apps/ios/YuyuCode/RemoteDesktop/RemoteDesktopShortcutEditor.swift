import SwiftUI
import YuyuKit

/// Every change in the list is immediately reflected in the strip and sent to its owner.
struct RemoteDesktopShortcutEditor: View {
  private typealias Shortcut = RemoteDesktopShortcut
  let stream: RemoteDesktopStream
  @Environment(\.dismiss) private var dismiss
  @State private var making = false
  @State private var draft = RemoteDesktopShortcutDraft()
  @State private var name = ""
  @State private var typed = ""
  @FocusState private var focus: Field?

  private enum Field { case key, name }

  private var store: RemoteDesktopShortcutStore { stream.shortcuts }
  private var mac: Bool { stream.hostIsMacOS }
  private var full: Bool { store.items.count >= Shortcut.limit }
  private var available: [Shortcut] {
    Shortcut.presets.filter { preset in !store.items.contains(where: { $0.id == preset.id }) }
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      if !store.isReady {
        Button { store.reload() } label: {
          Text("Retry").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        Spacer()
      } else if let order = store.unsaved {
        recovery(order)
      } else if making {
        composer
      } else {
        list
      }
    }
    .padding(.top, 12)
    .tint(Color(red: 0.44, green: 0.65, blue: 1))
    .preferredColorScheme(.dark)
    .presentationBackground(Color(white: 0.11))
    .presentationCornerRadius(26)
    .presentationDragIndicator(.visible)
    .presentationDetents([.fraction(0.88), .large])
    .presentationCompactAdaptation(.sheet)
    .onChange(of: stream.shortcutInput.enabled) { if !stream.shortcutInput.enabled { dismiss() } }
    .onChange(of: stream.connectionState) { if !stream.connectionState.isConnected { dismiss() } }
    .onChange(of: mac) { dismiss() }
    .onChange(of: store.unsaved) { if store.unsaved != nil { making = false } }
  }

  private func recovery(_ order: [Shortcut]) -> some View {
    ScrollView {
      VStack(spacing: 12) {
        Text("Couldn’t update shortcuts. Try again.", tableName: "Yuyu")
          .font(.desktop(16, .medium))
        ForEach(order) { item in
          VStack(spacing: 2) { description(item, title: item.title(mac: mac)) }
        }
        Button { store.retryUnsaved() } label: { largeButton(Text("Retry")) }
        Button { store.discardUnsaved() } label: { largeButton(Text("Discard")) }
      }
      .buttonStyle(RemoteDesktopPressStyle())
      .padding(16)
    }
  }

  private var header: some View {
    HStack(spacing: 4) {
      if making {
        Button { making = false } label: {
          Image(icon: .arrowLeft).font(Typography.icon(22)).frame(width: 52, height: 44)
        }
        .accessibilityLabel(Text("Back"))
      } else {
        Color.clear.frame(width: 52, height: 1)
      }
      Group {
        if making { Text("Make your own", tableName: "Yuyu") } else { Text("Shortcuts") }
      }
      .font(.desktop(17, .semibold))
      .foregroundStyle(.white)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .accessibilityAddTraits(.isHeader)
      if making {
        Button(action: addCustom) {
          Text("Add (shortcut)", tableName: "Yuyu").frame(minWidth: 52, minHeight: 44)
        }
        .disabled(full || draft.key == nil)
      } else {
        Button { dismiss() } label: { Text("Done").frame(minWidth: 52, minHeight: 44) }
      }
    }
    .font(.desktop(16, .medium))
    .padding(.horizontal, 10)
    .frame(minHeight: 50)
  }

  private var list: some View {
    List {
      if !store.items.isEmpty {
        Section {
          ForEach(store.items) { item in
            entry(item)
              .listRowInsets(EdgeInsets(top: 0, leading: 2, bottom: 0, trailing: 6))
              .listRowBackground(Color(white: 0.17))
          }
          .onMove { indices, destination in
            var next = store.items
            guard indices.allSatisfy({ next.indices.contains($0) }), (0...next.count).contains(destination) else { return }
            next.move(fromOffsets: indices, toOffset: destination)
            store.replace(next)
          }
        }
      }
      Section {
        VStack(alignment: .leading, spacing: 8) {
          if full {
            Text("Up to 24 shortcuts", tableName: "Yuyu")
              .font(.desktop(13, .medium))
              .foregroundStyle(.secondary)
          } else {
            if !available.isEmpty {
              Text("Tap to add", tableName: "Yuyu")
                .font(.desktop(13, .medium))
                .foregroundStyle(.secondary)
                .padding(.leading, 4)
              BotChipFlow(spacing: 8) {
                ForEach(available) { item in chip(item) }
              }
            }
            Button {
              draft = RemoteDesktopShortcutDraft()
              typed = ""
              name = ""
              making = true
            } label: {
              largeButton(Text("Make your own", tableName: "Yuyu"))
            }
            .buttonStyle(RemoteDesktopPressStyle())
            .padding(.top, 8)
          }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
      }
    }
    .environment(\.editMode, .constant(.active))
    .listStyle(.insetGrouped)
    .listSectionSpacing(18)
    .contentMargins(.top, 4, for: .scrollContent)
    .contentMargins(.horizontal, 16, for: .scrollContent)
    .scrollContentBackground(.hidden)
  }

  private func entry(_ item: Shortcut) -> some View {
    let title = item.title(mac: mac)
    return HStack(spacing: 4) {
      Button {
        store.replace(store.items.filter { $0.id != item.id })
      } label: {
        Image(icon: .minusCircle)
          .font(Typography.icon(22))
          .foregroundStyle(Palette.dangerStrong)
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text("Remove"))
      .accessibilityValue(Text(verbatim: title))
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) { description(item, title: title) }.fixedSize(horizontal: true, vertical: false)
        VStack(alignment: .leading, spacing: 3) { description(item, title: title) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.vertical, 6)
    }
    .frame(minHeight: 50)
  }

  @ViewBuilder private func description(_ item: Shortcut, title: String) -> some View {
    Text(verbatim: title).font(.desktop(16))
    if item.name != nil || item.titleKey(isMac: mac) != nil {
      Text(verbatim: item.symbol(mac: mac)).font(.desktop(15)).foregroundStyle(.secondary)
    }
  }

  private func chip(_ item: Shortcut) -> some View {
    Button { append(item) } label: {
      HStack(spacing: 6) {
        Image(icon: .plus).font(Typography.icon(18)).foregroundStyle(.tint)
        Text(verbatim: item.title(mac: mac)).font(.desktop(15))
        Text(verbatim: item.symbol(mac: mac)).font(.desktop(14)).foregroundStyle(.secondary)
      }
      .padding(.horizontal, 12)
      .frame(minHeight: 44)
      .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 12))
    }
    .buttonStyle(RemoteDesktopPressStyle())
  }

  private func append(_ item: Shortcut) {
    guard !full, store.isReady, !store.items.contains(where: { $0.id == item.id }) else { return }
    store.replace(store.items + [item])
  }

  private func addCustom() {
    guard let key = draft.key, let item = Shortcut.custom(name: name, key: key), !full else { return }
    append(item)
    making = false
  }

  private func largeButton(_ text: Text) -> some View {
    text.font(.desktop(16, .medium))
      .foregroundStyle(.white)
      .frame(maxWidth: .infinity, minHeight: 50)
      .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))
      .contentShape(Rectangle())
  }

  private var composer: some View {
    ScrollView {
      VStack(spacing: 10) {
        preview
        HStack(spacing: 8) {
          ForEach(RemoteDesktopShortcutDraft.order, id: \.self) { modifier($0) }
        }
        specials
        HStack(spacing: 14) {
          Text("Name (shortcut)", tableName: "Yuyu").foregroundStyle(.secondary)
          TextField("", text: $name)
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityLabel(Text("Name (shortcut)", tableName: "Yuyu"))
            .focused($focus, equals: .name)
            .submitLabel(.done)
            .onChange(of: name) { _, text in
              let clean = text.unicodeScalars.filter { $0.properties.generalCategory != .control }
              let limited = String(String.UnicodeScalarView(clean.prefix(Shortcut.nameLimit)))
              if limited != text { name = limited }
            }
        }
        .font(.desktop(16))
        .contentShape(Rectangle())
        .onTapGesture { focus = .name }
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14))
        Button {
          guard let key = draft.key, stream.tryShortcut(key) else { return }
          UIImpactFeedbackGenerator(style: .light).impactOccurred()
        } label: {
          largeButton(Text("Try on the computer", tableName: "Yuyu"))
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .disabled(draft.key == nil || !stream.shortcutInput.enabled)
        .opacity(draft.key == nil || !stream.shortcutInput.enabled ? 0.45 : 1)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 4)
    }
    .scrollDismissesKeyboard(.interactively)
    .onAppear { focus = .key }
  }

  private var preview: some View {
    Button { focus = .key } label: {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) { keycaps }.fixedSize()
        BotChipFlow(spacing: 8) { keycaps }
      }
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, minHeight: 92)
      .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
    }
    .buttonStyle(.plain)
    .background { keyboardField }
  }

  @ViewBuilder private var keycaps: some View {
    ForEach(draft.modifiers, id: \.self) { mod in
      cap(mod.shortcutSymbol(isMac: mac))
    }
    if let code = draft.code {
      cap(Shortcut.Key(code: code).symbol(isMac: mac, space: RemoteDesktopText.string("Space")))
    } else {
      Text("Press a key", tableName: "Yuyu")
        .font(.desktop(14))
        .padding(.horizontal, 10)
        .frame(minHeight: 48)
        .overlay {
          RoundedRectangle(cornerRadius: 11)
            .strokeBorder(.white.opacity(0.3), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
        }
    }
  }

  private var keyboardField: some View {
    TextField("", text: $typed)
      .keyboardType(.asciiCapable)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.done)
      .focused($focus, equals: .key)
      .onChange(of: typed) { _, text in
        guard !text.isEmpty else { return }
        draft.type(text)
        typed = ""
      }
      .frame(width: 1, height: 1)
      .opacity(0.02)
      .accessibilityHidden(true)
  }

  private func cap(_ title: String) -> some View {
    Text(verbatim: title)
      .font(.desktop(20, .medium))
      .padding(.horizontal, 10)
      .frame(minWidth: 48, minHeight: 48)
      .background(Color(white: 0.23), in: RoundedRectangle(cornerRadius: 11))
      .shadow(color: .black.opacity(0.45), radius: 1, y: 1)
  }

  private func modifier(_ mod: RemoteDesktopModifier) -> some View {
    let on = draft.modifiers.contains(mod)
    let title: String = switch mod {
    case .ctrl: "Control"
    case .alt: "Option"
    case .shift: "Shift"
    case .meta: "Command"
    }
    return Button { draft.toggle(mod) } label: {
      VStack(spacing: 1) {
        Text(verbatim: mod.shortcutSymbol(isMac: mac)).font(.desktop(18, .medium))
        if mac { Text(verbatim: title).font(.desktop(11.5)).foregroundStyle(.white.opacity(on ? 0.9 : 0.58)) }
      }
      .foregroundStyle(.white)
      .frame(maxWidth: .infinity, minHeight: 56)
      .background(on ? Palette.switchOn : .white.opacity(0.08), in: RoundedRectangle(cornerRadius: 13))
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private var specials: some View {
    let keys = ["Escape", "Tab", "Space", "Enter", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
      + (1...12).map { "F\($0)" }
    return ScrollView(.horizontal) {
      HStack(spacing: 6) {
        ForEach(keys, id: \.self) { code in
          let on = draft.code == code
          Button { draft.select(code) } label: {
            special(code)
              .font(.desktop(15))
              .foregroundStyle(.white)
              .padding(.horizontal, 12)
              .frame(minWidth: 46, minHeight: 44)
              .background(on ? Palette.switchOn : .white.opacity(0.08), in: RoundedRectangle(cornerRadius: 11))
          }
          .buttonStyle(RemoteDesktopPressStyle())
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
    }
    .scrollIndicators(.hidden)
  }

  private func special(_ code: String) -> Text {
    switch code {
    case "Escape": Text(verbatim: "Esc")
    case "Space": Text("Space", tableName: "Yuyu")
    case "Enter": Text("Return")
    case "Backspace": Text("Delete")
    default: Text(verbatim: Shortcut.Key(code: code).symbol(isMac: mac, space: ""))
    }
  }
}
