import YuyuHighlight
import YuyuKit
import SwiftUI
import UniformTypeIdentifiers

/// One file: code colored by its language, Markdown rendered as a reply is with a switch to its
/// source, other text as it is, with a floating glass capsule for viewing uncommitted changes and
/// editing UTF-8 text files (up to 1 MB).
struct FilePreview: View {
  let host: HostModel
  let projectPath: String
  let target: FileTarget
  let change: ChangeStatus?
  let changedFile: ChangedFile?
  @State private var state: Loaded = .loading
  @State private var text: String?
  /// SHA-256 version from `files.read` / `files.write` for optimistic save conflict detection.
  @State private var version: String?
  /// Whether the host marked this text file as UTF-8 editable.
  @State private var editable = false
  /// Size of the loaded text file in bytes.
  @State private var fileSize = 0
  /// A Markdown file's blocks, for reading it rendered.
  @State private var blocks: [MarkdownBlock]?
  /// Incremented when external project file updates arrive so inline Markdown images revalidate.
  @State private var mediaGeneration: UInt64 = 0
  /// Opened at a line, which only the source has.
  @State private var atLine: Bool
  /// Whether the file editor sheet is presented.
  @State private var editing = false
  /// Whether we already honored `target.editOnOpen`.
  @State private var openedInitialEdit = false
  /// Pushes this single file's diff when `Changes` in the floating capsule is tapped.
  @State private var showingChanges = false
  /// A picture or video opened from a link or inline image inside a Markdown preview.
  @State private var viewingMedia: MediaTarget?
  /// Another project file opened from a link inside a Markdown preview.
  @State private var linkedFile: FileTarget?
  /// Downloaded local copy of a document/binary/audio file for QuickLook preview or Share sheet.
  @State private var downloadedFile: URL?
  @State private var downloading = false
  @State private var downloadProgress: Double?
  @State private var downloadError: String?
  /// The file changed on the host while it was read, for the page or to share.
  @State private var retry: Retry?
  @State private var sharingFile: SharedFileItem?
  /// Retries the initial load under the structured `.task` lifecycle when "Try again" is tapped.
  @State private var loadAttempt = 0
  /// Coordinates two-phase body/diff rendering and cancels stale work on reload, switch, or exit.
  @State private var renderCoordinator = FilePreviewRenderCoordinator()
  /// The choice between rendered and source holds for every Markdown file.
  @AppStorage("files.markdownSource") private var markdownSource = false

  init(
    host: HostModel, projectPath: String, target: FileTarget, change: ChangeStatus?,
    changedFile: ChangedFile? = nil
  ) {
    self.host = host
    self.projectPath = projectPath
    self.target = target
    self.change = change
    self.changedFile = changedFile
    _atLine = State(initialValue: target.line != nil)
  }

  private struct LoadKey: Equatable {
    let target: FileTarget
    let attempt: Int
  }

  private struct Retry {
    let sharing: Bool
    let message: String
  }

  private nonisolated struct RenderedPreviewBody: Sendable {
    let code: CodeLines
    let blocks: [MarkdownBlock]?
    let newFileChanges: CodeChanges?
  }

  private enum Loaded {
    case loading
    case code(CodeLines, CodeChanges?, size: Int)
    case quickLook(URL, size: Int)
    case downloadable(icon: ImageResource, title: Text, detail: Text, size: Int?, openViewer: Bool)
    case failed(String)
  }

  private var currentCodeChanges: CodeChanges? {
    if case .code(_, let changes, _) = state { return changes }
    return nil
  }

  private var isOffline: Bool {
    switch host.state {
    case .hostOffline, .unreachable: true
    default: false
    }
  }

  private var canEdit: Bool {
    guard case .code = state, !isOffline else { return false }
    return editable && fileSize <= FileWriteLimits.limit(for: target.path)
  }

  private var hasUncommittedChanges: Bool {
    if change != nil { return true }
    if case .code(_, let changes?, _) = state {
      return !changes.changed.isEmpty || !changes.removedBefore.isEmpty
    }
    return false
  }

  private var readOnlyReason: Text? {
    guard case .code = state, !isOffline else { return nil }
    if !editable {
      return Text("Read-only · not valid UTF-8")
    }
    if fileSize > FileWriteLimits.limit(for: target.path) {
      return Text("Read-only · over 1 MB")
    }
    return nil
  }

  var body: some View {
    content
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .overlay(alignment: .bottomTrailing) {
        if hasUncommittedChanges || canEdit {
          floatingCapsule
            .padding(.trailing, 16)
            .padding(.bottom, 12)
        }
      }
      .ignoresSafeArea(.keyboard, edges: .bottom)
      .panelPage(Text(verbatim: FilePath.name(target.path)), subtitle: folderLine, gradient: false)
      .toolbar {
        if blocks != nil {
          ToolbarItem(placement: .topBarTrailing) { viewPicker }
          YuyuToolbarSpacer(placement: .topBarTrailing)
        }
        if let downloadedFile {
          ToolbarItem(placement: .topBarTrailing) {
            ShareLink(item: downloadedFile, preview: SharePreview(FilePath.name(target.path))) {
              Label("Share", image: .share)
            }
          }
        } else if let text {
          // The system's share sheet stands in for the desktop's copy and save as.
          ToolbarItem(placement: .topBarTrailing) {
            ShareLink(
              item: TextFileExport(name: FilePath.name(target.path), text: text),
              preview: SharePreview(FilePath.name(target.path))
            ) {
              Label("Share", image: .share)
            }
          }
        } else if case .downloadable = state {
          ToolbarItem(placement: .topBarTrailing) {
            Button {
              Task { await downloadAndShare() }
            } label: {
              if downloading {
                ProgressView()
              } else {
                Label("Download", image: .download)
              }
            }
            .disabled(downloading)
          }
        }
      }
      .task(id: LoadKey(target: target, attempt: loadAttempt)) { await load() }
      .task(id: target.path) { await followExternalUpdates() }
      .onDisappear {
        if !editing && !showingChanges && viewingMedia == nil && linkedFile == nil {
          renderCoordinator.cancel()
        }
        cleanupDownloadedFile()
      }
      .sheet(item: $sharingFile) { item in
        ActivityShareSheet(url: item.url)
      }
      .fullScreenCover(isPresented: $editing) {
        FileEditorView(
          host: host, projectPath: projectPath, path: target.path,
          initialText: text ?? "", initialVersion: version, changes: currentCodeChanges
        ) { savedText, written in
          self.text = savedText
          self.version = written.version
          self.fileSize = written.size
          startRerender(text: savedText, size: written.size)
        }
        .progressViewStyle(.dots)
      }
      .failureAlert($downloadError)
      .alert(
        "Couldn't read file",
        isPresented: Binding(get: { retry != nil }, set: { if !$0 { retry = nil } }),
        presenting: retry
      ) { retry in
        Button("Retry") {
          if retry.sharing { Task { await downloadAndShare() } } else { loadAttempt &+= 1 }
        }
        Button("Cancel", role: .cancel) {}
      } message: { retry in
        Text(retry.message)
      }
      .navigationDestination(isPresented: $showingChanges) {
        SingleFileDiffDestination(
          host: host, projectPath: projectPath, path: target.path,
          status: change ?? .modified, changedFile: changedFile)
      }
      .navigationDestination(item: $linkedFile) { next in
        FilePreview(host: host, projectPath: projectPath, target: next, change: nil)
      }
      .fullScreenCover(item: $viewingMedia) { media in
        MediaViewer(host: host, items: media.items, start: media.index)
      }
  }

  /// Floating glass capsule (`fpill` in `g6-workbench`): `Changes` (when modified) and `Edit` (for UTF-8 text).
  private var floatingCapsule: some View {
    HStack(spacing: 4) {
      if hasUncommittedChanges {
        Button {
          showingChanges = true
        } label: {
          HStack(spacing: 6) {
            Image(icon: .gitCompare).font(Typography.icon(17))
            Text("Changes")
          }
          .font(Typography.scaled(14.5, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .padding(.horizontal, 14)
          .frame(height: 40)
          .contentShape(Capsule())
        }
        .buttonStyle(.plain)
      }
      if canEdit {
        Button {
          editing = true
        } label: {
          HStack(spacing: 6) {
            Image(icon: .edit).font(Typography.icon(17))
            Text("Edit")
          }
          .font(Typography.scaled(14.5, .semibold, relativeTo: .subheadline))
          .foregroundStyle(Palette.primaryInk)
          .padding(.horizontal, 16)
          .frame(height: 40)
          .background(Palette.primaryBg, in: Capsule())
          .contentShape(Capsule())
        }
        .buttonStyle(.plain)
      }
    }
    .padding(4)
    .yuyuGlass(in: Capsule(), fallback: .surface)
    .shadow(color: .black.opacity(0.08), radius: 12, y: 4)
  }

  @ViewBuilder private var content: some View {
    switch state {
    case .loading:
      ProgressView()
    case .code(let code, let changes, let size):
      if code.lines.isEmpty {
        Text("This file is empty.").font(.subheadline).foregroundStyle(.secondary)
      } else if let blocks, !showsSource {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            MarkdownText(
              markdown: "", projectPath: projectPath, blocks: blocks,
              mediaUnder: { references in
                AnyView(
                  ProjectMarkdownMedia(
                    references: references, filePath: target.path, projectPath: projectPath, host: host,
                    mediaGeneration: mediaGeneration
                  ) { item in
                    viewingMedia = MediaTarget(items: [item], index: 0)
                  })
              }
            )
            .environment(\.openFileLink, OpenFileLinkAction { url in openPreviewLink(url) })
            let facts = facts(code, changes, size: size)
            facts.dropFirst().reduce(facts[0]) { line, fact in
              Text("\(line)\(Text(verbatim: "  ·  ").foregroundStyle(.tertiary))\(fact)")
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.top, 20)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 20)
          .padding(.top, 8)
          .padding(.bottom, 84)
        }
      } else {
        CodeView(code: code, marked: target.line, changes: changes, facts: facts(code, changes, size: size))
          .safeAreaPadding(.bottom, 64)
      }
    case .quickLook(let url, _):
      QuickLookPreview(url: url)
        .ignoresSafeArea(edges: .bottom)
    case .downloadable(let icon, let title, let detail, _, let openViewer):
      PanelEmpty(icon: icon, title: title, detail: detail) {
        VStack(spacing: 10) {
          if openViewer,
            let mediaItem = MediaItem(path: target.path, projectPath: projectPath, sessionId: nil)
          {
            Button {
              viewingMedia = MediaTarget(items: [mediaItem], index: 0)
            } label: {
              Label("Open in viewer", image: .fileView)
            }
            .buttonStyle(.borderedProminent)
          }
          if downloading {
            HStack(spacing: 8) {
              ProgressView()
              if let downloadProgress {
                Text("\(Int(downloadProgress * 100))%").monospacedDigit()
              } else {
                Text("Downloading…")
              }
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
          } else {
            Button {
              Task { await downloadAndShare() }
            } label: {
              Label("Download & Share", image: .download)
            }
            .buttonStyle(.bordered)
          }
        }
      }
      .frame(maxHeight: .infinity, alignment: .top)
    case .failed(let message):
      PanelEmpty(icon: .alert, title: Text("Couldn't open this file"), detail: Text(message)) {
        Button("Try again") { loadAttempt &+= 1 }
      }
      .frame(maxHeight: .infinity, alignment: .top)
    }
  }

  private var showsSource: Bool { markdownSource || atLine }

  /// Reading view or source, two marks in one capsule.
  private var viewPicker: some View {
    HStack(spacing: 2) {
      viewChoice(source: false, icon: .bookOpen, label: "Reading view")
      viewChoice(source: true, icon: .sourceCode, label: "Source view")
    }
    .sensoryFeedback(.selection, trigger: showsSource)
  }

  private func viewChoice(source: Bool, icon: ImageResource, label: LocalizedStringKey) -> some View {
    let on = showsSource == source
    return Button {
      markdownSource = source
      atLine = false
    } label: {
      Image(icon: icon)
        .font(Typography.icon(19))
        .foregroundStyle(on ? Palette.ink : Palette.iconInk)
        .frame(width: 34, height: 34)
        .background(on ? Palette.selected : .clear, in: Circle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(label))
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// As the desktop tells a Markdown file.
  private nonisolated static func isMarkdown(_ path: String) -> Bool {
    ["md", "markdown", "mdx"].contains((path as NSString).pathExtension.lowercased())
  }

  /// The file's folder in the project, or the project for a file at its top.
  private var folderLine: String {
    let folder = FilePath.folder(target.path)
    return folder.isEmpty ? host.projectName(projectPath) : folder + "/"
  }

  /// The line under the code: the language, how long and how large the file is, and how much of
  /// it changed since the last commit.
  private func facts(_ code: CodeLines, _ changes: CodeChanges?, size: Int) -> [Text] {
    var facts = [
      Text(
        verbatim: CodeLanguage(path: target.path)?.displayName
          ?? (Self.isMarkdown(target.path) ? "Markdown" : String(localized: "Plain text"))),
      Text("^[\(code.lines.count) line](inflect: true)"),
      Text(verbatim: Self.bytes(size)),
    ]
    if let changed = changes?.changed.count, changed > 0 {
      facts.append(Text("^[\(changed) line](inflect: true) changed since the last commit"))
    }
    if let readOnlyReason {
      facts.append(readOnlyReason)
    }
    return facts
  }

  private func load() async {
    let path = target.path
    renderCoordinator.reset(path: path)
    state = .loading
    blocks = nil
    retry = nil
    do {
      switch try await host.client.readFile(projectPath, path: path) {
      case .text(_, let size, let text, let version, let editable):
        guard !Task.isCancelled else { return }
        self.text = text
        self.version = version
        self.editable = editable
        self.fileSize = size
        let diffTask = await rerender(
          text: text,
          size: size,
          resetChanges: true,
          canRunPendingExternalReload: { !editing },
          runPendingExternalReload: { token in
            await reloadPendingExternalUpdate(path: path, token: token)
          }
        )
        guard !Task.isCancelled else {
          diffTask?.cancel()
          return
        }
        // A file left with unsaved edits opens in the editor again, which shows them.
        let currentText = self.text ?? text
        let currentEditable = self.editable
        let currentSize = self.fileSize
        let unsaved = host.unsavedFileDraft(projectPath, path: path, current: currentText) != nil
        if target.editOnOpen || unsaved, !openedInitialEdit, currentEditable,
          !isOffline, currentSize <= FileWriteLimits.limit(for: path)
        {
          openedInitialEdit = true
          editing = true
        }
        if let diffTask {
          await withTaskCancellationHandler {
            await diffTask.value
          } onCancel: {
            diffTask.cancel()
          }
        }
      case .media(_, let media):
        switch media.kind {
        case .document:
          // PDF / Office / iWork documents download to a temp file and preview natively via QuickLook (ios#102).
          if let url = await fetchDocumentForQuickLook(media: media) {
            downloadedFile = url
            state = .quickLook(url, size: media.size)
          } else {
            state = .downloadable(
              icon: .pdf,
              title: Text(verbatim: media.name),
              detail: Text("\(Self.bytes(media.size)) · Download to preview or open in another app."),
              size: media.size, openViewer: false)
          }
        case .audio:
          if let url = await fetchDocumentForQuickLook(media: media) {
            downloadedFile = url
            state = .quickLook(url, size: media.size)
          } else {
            state = .downloadable(
              icon: .music,
              title: Text(verbatim: media.name),
              detail: Text("\(Self.bytes(media.size)) · Download to play or share."),
              size: media.size, openViewer: false)
          }
        case .image, .video:
          state = .downloadable(
            icon: media.kind == .video ? .video : .image,
            title: Text(verbatim: media.name),
            detail: Text("\(Self.bytes(media.size)) · Open in the full-screen viewer or download."),
            size: media.size, openViewer: true)
        case .other:
          state = .downloadable(
            icon: .file,
            title: Text(verbatim: media.name),
            detail: Text("\(Self.bytes(media.size)) · Download to preview or share."),
            size: media.size, openViewer: false)
        }
      case .binary(_, let size):
        if FilePath.isDocument(path) {
          do {
            let url = try await host.client.downloadFileToTemp(path: target.path, projectPath: projectPath).url
            downloadedFile = url
            state = .quickLook(url, size: size)
          } catch let error as HostRequestError where error.unknownMethod {
            state = .failed(host.words(for: error) ?? error.localizedDescription)
          } catch {
            offerRetry(after: error, sharing: false)
            state = .downloadable(
              icon: .pdf,
              title: Text(verbatim: FilePath.name(path)),
              detail: Text("\(Self.bytes(size)) · Download to preview or open in another app."),
              size: size, openViewer: false)
          }
        } else {
          state = .downloadable(
            icon: .file,
            title: Text("Binary file"),
            detail: Text("\(Self.bytes(size)) · Download to open or share."),
            size: size, openViewer: false)
        }
      case .tooLarge(_, let size, let limit):
        state = .downloadable(
          icon: .file,
          title: Text("Too large for text preview"),
          detail: Text(
            "\(Self.bytes(size)); inline text preview supports up to \(Self.bytes(limit)). You can still download the full file."
          ),
          size: size, openViewer: false)
      case .unsupported:
        state = .downloadable(
          icon: .file,
          title: Text("Preview unavailable"),
          detail: Text("Download this file to open it in another app."),
          size: nil, openViewer: false)
      }
    } catch is CancellationError {
      return
    } catch {
      guard !Task.isCancelled else { return }
      state = .failed(host.words(for: error) ?? error.localizedDescription)
    }
  }

  /// Auto-downloads a document or audio file up to 64 MiB for instant native QuickLook preview.
  private func fetchDocumentForQuickLook(media: MediaFile) async -> URL? {
    let limit = 64 * 1024 * 1024
    guard (0...limit).contains(media.size), !Task.isCancelled else { return nil }
    do {
      if let url = try await host.client.downloadUnlessLegacy(
        path: target.path, projectPath: projectPath, limit: limit)
      {
        return url
      }
    } catch {
      offerRetry(after: error, sharing: false)
      return nil
    }
    guard !Task.isCancelled else { return nil }
    let reader = MediaRangeReader(client: host.client, projectPath: projectPath, path: target.path)
    guard let data = try? await reader.readContents(size: media.size, chunkSize: 2 * 1024 * 1024),
      !Task.isCancelled, !data.isEmpty, data.count == media.size
    else { return nil }
    let name = FilePath.name(target.path)
    guard !name.isEmpty, name != ".", name != "..", !name.utf8.contains(0) else { return nil }
    let folder = FileManager.default.temporaryDirectory.appending(
      path: "kettu-ql-\(UUID().uuidString)", directoryHint: .isDirectory)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let url = folder.appending(component: name)
      try data.write(to: url)
      return url
    } catch {
      try? FileManager.default.removeItem(at: folder)
      return nil
    }
  }

  private func downloadAndShare() async {
    downloading = true
    downloadProgress = 0
    defer {
      downloading = false
      downloadProgress = nil
    }
    do {
      let downloaded = try await host.client.downloadFileToTemp(
        path: target.path, projectPath: projectPath
      ) { received, total in
        guard total > 0 else { return }
        let ratio = min(1, Double(received) / Double(total))
        Task { @MainActor in self.downloadProgress = ratio }
      }
      cleanupDownloadedFile()
      downloadedFile = downloaded.url
      sharingFile = SharedFileItem(url: downloaded.url, name: downloaded.name)
    } catch {
      guard !offerRetry(after: error, sharing: true) else { return }
      downloadError = host.words(for: error) ?? error.localizedDescription
    }
  }

  /// Only a file that changed while it was read can be read again at once.
  @discardableResult
  private func offerRetry(after error: any Error, sharing: Bool) -> Bool {
    guard !Task.isCancelled, let error = error as? HostRequestError, error.isFileConflict else { return false }
    retry = Retry(sharing: sharing, message: error.localizedDescription)
    return true
  }

  private func cleanupDownloadedFile() {
    guard let url = downloadedFile else { return }
    downloadedFile = nil
    let folder = url.deletingLastPathComponent()
    Task.detached(priority: .utility) { try? FileManager.default.removeItem(at: folder) }
  }

  static func bytes(_ count: Int) -> String {
    Int64(count).formatted(.byteCount(style: .file))
  }

  /// Opens a local link inside a rendered Markdown file relative to `target.path`.
  private func openPreviewLink(_ url: URL) -> Bool {
    guard let rawTarget = LocalFileLink.unwrap(url),
      let action = LocalFileLink.classify(rawTarget, projectPath: projectPath, relativeToFile: target.path)
    else { return false }
    switch action {
    case .media(let path, _):
      guard
        let resolved = LocalFileLink.resolveRelativeMedia(path, relativeToFile: target.path, projectPath: projectPath),
        let item = MediaItem(path: resolved, projectPath: projectPath, sessionId: nil)
      else { return true }
      viewingMedia = MediaTarget(items: [item], index: 0)
      return true
    case .projectFile(let relativePath, let line):
      linkedFile = FileTarget(path: relativePath, line: line)
      return true
    case .audio, .unreadable:
      return true
    }
  }

  private nonisolated static func renderPreviewBody(
    text: String, path: String, isNew: Bool
  ) -> RenderedPreviewBody {
    let code = CodeLines(text, language: CodeLanguage(path: path))
    let blocks = Self.isMarkdown(path) ? MarkdownBlock.parse(text) : nil
    let newFileChanges =
      isNew ? CodeChanges(LineDiff(old: nil, new: text), lineCount: code.lines.count) : nil
    return RenderedPreviewBody(code: code, blocks: blocks, newFileChanges: newFileChanges)
  }

  private nonisolated static func loadPreviewChanges(
    client: HostClient,
    projectPath: String,
    path: String,
    text: String,
    knownChange: ChangedFile?,
    lineCount: Int
  ) async -> CodeChanges? {
    let diff = await FilePreviewDiffTarget.loadDiff(
      projectRelativePath: path,
      knownChange: knownChange,
      fetchDiff: { diffTarget in
        try? await client.fileDiff(projectPath, path: diffTarget.path, oldPath: diffTarget.oldPath)
      },
      fetchStatus: {
        try? await client.gitStatus(projectPath)
      },
      fetchChanges: {
        (try? await client.gitChanges(projectPath)) ?? []
      }
    )
    guard !Task.isCancelled else { return nil }
    let old = diff?.oldText
    let patch = diff?.tooLarge == true ? diff?.patch : nil
    if old != nil {
      return CodeChanges(LineDiff(old: old, new: text), lineCount: lineCount)
    }
    if let patch, let parsed = LineDiff(unifiedPatch: patch) {
      return CodeChanges(parsed, lineCount: lineCount)
    }
    return nil
  }

  private func makeChangesLoader(
    path: String, text: String, isNew: Bool
  ) -> (@Sendable (RenderedPreviewBody) async -> CodeChanges?)? {
    if isNew { return nil }
    let client = host.client
    let projectPath = projectPath
    let knownChange = changedFile
    return { body in
      await Self.loadPreviewChanges(
        client: client,
        projectPath: projectPath,
        path: path,
        text: text,
        knownChange: knownChange,
        lineCount: body.code.lines.count
      )
    }
  }

  @discardableResult
  private func rerender(
    text: String,
    size: Int,
    resetChanges: Bool = false,
    canRunPendingExternalReload: (@MainActor () -> Bool)? = nil,
    runPendingExternalReload: (@MainActor (FilePreviewRenderCoordinator.Token) async -> Task<Void, Never>?)? = nil
  ) async -> Task<Void, Never>? {
    let path = target.path
    let isNew = change?.isNew == true
    let loadChanges = makeChangesLoader(path: path, text: text, isNew: isNew)
    return await renderCoordinator.render(
      path: path,
      text: text,
      resetChanges: resetChanges,
      renderBody: {
        Self.renderPreviewBody(text: text, path: path, isNew: isNew)
      },
      applyBody: { body, keepExistingChanges in
        blocks = body.blocks
        let initialChanges: CodeChanges? =
          isNew ? body.newFileChanges : (keepExistingChanges ? currentCodeChanges : nil)
        state = .code(body.code, initialChanges, size: size)
      },
      loadChanges: loadChanges,
      applyChanges: { body, changes in
        state = .code(body.code, changes, size: size)
      },
      canRunPendingExternalReload: canRunPendingExternalReload,
      runPendingExternalReload: runPendingExternalReload
    )
  }

  private func reloadPendingExternalUpdate(
    path: String,
    token: FilePreviewRenderCoordinator.Token
  ) async -> Task<Void, Never>? {
    guard
      case .text(_, let latestSize, let latest, let latestVersion, let latestEditable) =
        try? await host.client.readFile(projectPath, path: path),
      !Task.isCancelled,
      !editing,
      renderCoordinator.isCurrent(token),
      latestVersion != version
    else {
      return nil
    }
    MediaLoading.invalidateProject(hostId: host.id, projectPath: projectPath)
    mediaGeneration &+= 1
    self.text = latest
    self.version = latestVersion
    self.editable = latestEditable
    self.fileSize = latestSize
    return await rerender(text: latest, size: latestSize)
  }

  private func startRerender(text: String, size: Int) {
    let path = target.path
    let isNew = change?.isNew == true
    let loadChanges = makeChangesLoader(path: path, text: text, isNew: isNew)
    renderCoordinator.startRender(
      path: path,
      text: text,
      resetChanges: false,
      renderBody: {
        Self.renderPreviewBody(text: text, path: path, isNew: isNew)
      },
      applyBody: { body, keepExistingChanges in
        blocks = body.blocks
        let initialChanges: CodeChanges? =
          isNew ? body.newFileChanges : (keepExistingChanges ? currentCodeChanges : nil)
        state = .code(body.code, initialChanges, size: size)
      },
      loadChanges: loadChanges,
      applyChanges: { body, changes in
        state = .code(body.code, changes, size: size)
      }
    )
  }

  /// Seamlessly reloads when the file changes on the host while viewing without unsaved edits.
  private func followExternalUpdates() async {
    let watch = GitWatch(client: host.client, projectPath: projectPath, watcher: "file-preview")
    defer { Task { try? await watch.stop() } }
    for await update in host.updates() {
      guard !editing else { continue }
      switch state {
      case .loading, .code:
        break
      case .quickLook, .downloadable, .failed:
        continue
      }
      guard (try? await watch.status(after: update)) != nil else { continue }
      guard !Task.isCancelled else { return }
      guard !editing else { continue }
      let canReloadNow: Bool
      switch state {
      case .code:
        canReloadNow = true
      case .loading:
        canReloadNow = false
      case .quickLook, .downloadable, .failed:
        continue
      }
      guard renderCoordinator.recordExternalChange(for: target.path, canReloadNow: canReloadNow) else {
        continue
      }
      MediaLoading.invalidateProject(hostId: host.id, projectPath: projectPath)
      mediaGeneration &+= 1
      if case .text(_, let size, let latest, let latestVersion, let latestEditable) =
        try? await host.client.readFile(projectPath, path: target.path),
        !Task.isCancelled,
        !editing,
        latestVersion != version
      {
        self.text = latest
        self.version = latestVersion
        self.editable = latestEditable
        self.fileSize = size
        _ = await rerender(text: latest, size: size)
      }
    }
  }
}

/// Pushes a single file's unified diff from `FilePreview`'s `Changes` floating button.
private struct SingleFileDiffDestination: View {
  let host: HostModel
  let projectPath: String
  let path: String
  let status: ChangeStatus
  @State private var diffSet: DiffSet

  init(
    host: HostModel, projectPath: String, path: String, status: ChangeStatus,
    changedFile: ChangedFile? = nil
  ) {
    self.host = host
    self.projectPath = projectPath
    self.path = changedFile?.path ?? path
    self.status = status
    let set = DiffSet(host: host, projectPath: projectPath)
    set.replace([changedFile ?? ChangedFile(path: path, status: status, insertions: nil, deletions: nil)])
    _diffSet = State(initialValue: set)
  }

  var body: some View {
    DiffPage(changes: diffSet, path: path)
      .task {
        if let list = try? await host.client.gitChanges(projectPath),
          list.contains(where: { $0.path == path })
        {
          diffSet.replace(list)
          if let file = list.first(where: { $0.path == path }) {
            diffSet.open(file)
          }
        }
      }
  }
}

/// Renders inline Markdown images inside a previewed project Markdown file via `media.read`.
private struct ProjectMarkdownMedia: View {
  let references: [MediaReference]
  let filePath: String
  let projectPath: String
  let host: HostModel
  let mediaGeneration: UInt64
  let onOpen: (MediaItem) -> Void

  var body: some View {
    let items: [MediaItem] = references.compactMap { ref in
      guard ref.origin == .image,
        let resolved = LocalFileLink.resolveRelativeMedia(ref.path, relativeToFile: filePath, projectPath: projectPath)
      else { return nil }
      return MediaItem(path: resolved, projectPath: projectPath, sessionId: nil)
    }
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(items) { item in
          ProjectInlinePicture(item: item, host: host, mediaGeneration: mediaGeneration, onOpen: onOpen)
        }
      }
      .padding(.top, 10)
    }
  }
}

private struct ProjectInlinePicture: View {
  let item: MediaItem
  let host: HostModel
  let mediaGeneration: UInt64
  let onOpen: (MediaItem) -> Void
  @State private var image: UIImage?
  @State private var loadedSource: MediaItem.Source?
  @State private var loadedScale: CGFloat?
  @State private var loadedRevision: UInt64?
  @State private var failure: (MediaFailure?, String)?
  @State private var attempt = 0
  @State private var refreshGeneration: UInt64 = 0
  @Environment(\.displayScale) private var displayScale

  private struct LoadKey: Equatable {
    let id: MediaItem.Source
    let attempt: Int
    let scale: CGFloat
    let refreshGeneration: UInt64
  }

  var body: some View {
    Group {
      if let image {
        Button {
          onOpen(item)
        } label: {
          Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.lineStrong, lineWidth: 0.5)
            )
            .frame(maxWidth: min(image.size.width, InlineMedia.largest.width), maxHeight: InlineMedia.largest.height)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(item.name))
        .accessibilityAddTraits(.isImage)
      } else if let (kind, message) = failure {
        InlineMedia.FailureCard(name: item.name, message: message, retries: kind?.retries ?? true) {
          MediaLoading.invalidateItem(item, host: host)
          failure = nil
          loadedSource = nil
          loadedScale = nil
          loadedRevision = nil
          attempt += 1
        }
      } else {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .fill(Palette.subtle)
          .frame(width: 220, height: 160)
          .overlay { ProgressView() }
      }
    }
    .task(
      id: LoadKey(id: item.id, attempt: attempt, scale: displayScale, refreshGeneration: refreshGeneration)
    ) {
      if image != nil,
        loadedSource == item.source,
        loadedScale == displayScale,
        let currentRevision = loadedRevision,
        item.isMutableFile
      {
        do {
          if let updated = try await MediaLoading.revalidateFitted(
            item, host: host, fitting: InlineMedia.largest, scale: displayScale, currentRevision: currentRevision)
          {
            guard !Task.isCancelled else { return }
            image = updated.image
            loadedSource = item.source
            loadedScale = displayScale
            loadedRevision = updated.revision
            failure = nil
          }
        } catch is CancellationError {
        } catch let mediaFailure as MediaFailure {
          guard !Task.isCancelled else { return }
          image = nil
          loadedSource = nil
          loadedScale = nil
          loadedRevision = nil
          failure = (mediaFailure, mediaFailure.localizedDescription)
        } catch {
        }
        return
      }
      image = nil
      loadedSource = nil
      loadedScale = nil
      loadedRevision = nil
      failure = nil
      do {
        let fitted = try await MediaLoading.picture(item, host: host, fitting: InlineMedia.largest, scale: displayScale)
        guard !Task.isCancelled else { return }
        image = fitted.image
        loadedSource = item.source
        loadedScale = displayScale
        loadedRevision = fitted.revision
      } catch is CancellationError {
      } catch {
        guard !Task.isCancelled else { return }
        failure = (error as? MediaFailure, error.localizedDescription)
      }
    }
    .onChange(of: mediaGeneration) { _, _ in
      guard item.isMutableFile else { return }
      refreshGeneration &+= 1
    }
    .onReceive(NotificationCenter.default.publisher(for: MediaLoading.didChangeFileNotification)) { notification in
      guard item.isMutableFile,
        let changedKey = MediaLoading.changedCacheKey(from: notification),
        changedKey == item.cacheKey(hostId: host.id)
      else { return }
      refreshGeneration &+= 1
    }
  }
}

/// A text file to hand to the share sheet, under its own name.
private struct TextFileExport: Transferable {
  let name: String
  let text: String

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .plainText) { file in
      let folder = FileManager.default.temporaryDirectory.appending(
        path: UUID().uuidString, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let url = folder.appending(path: file.name)
      try Data(file.text.utf8).write(to: url)
      return SentTransferredFile(url)
    }
  }
}
