#if DEBUG
  import SwiftUI
  import YuyuKit

  /// Offline examples with a thumbnail from the in-memory artifact host.
  struct ShareGallery: View {
    @State private var host = ArtifactsGallery.hosts().first
    @State private var artifact: ArtifactSummary?
    @State private var shown = false
    @State private var data = ShareGallery.example(UserDefaults.standard.string(forKey: "KettuShare") ?? "code")
    @State private var tapped = false

    var body: some View {
      Palette.desk.ignoresSafeArea()
        .overlay {
          if let host, let artifact {
            ArtifactThumbnail(host: host, artifact: artifact)
          }
        }
        .onTapGesture { shown = true }
        .drawer(isPresented: $shown) {
          SharePageView(
            data: data, perform: act, confirmed: { act($0) },
            selectTarget: {
              data.target = $0; data.failed = nil
            },
            open: {}, settings: {}, currentItem: { data.page.flatMap { data.plan.item(for: $0) } }
          ) {
            if let host, let artifact {
              ArtifactThumbnail(host: host, artifact: artifact)
            } else {
              Palette.subtle
            }
          }
          .task { await tapOnce() }
        }
        .task {
          shown = true
          if let host, let summaries = try? await host.client.artifacts() {
            artifact = summaries.first { $0.id == "art_report" }
          }
        }
    }

    private func tapOnce() async {
      let levels: [String: ShareAccess] = ["c": .code, "p": .private, "g": .public]
      guard !tapped, let key = UserDefaults.standard.string(forKey: "KettuShareTap"), let next = levels[key] else {
        return
      }
      try? await Task.sleep(for: .seconds(1))
      guard !Task.isCancelled, data.plan.levels == .on, data.plan.selected != next else { return }
      tapped = true
      act(.access(next))
    }

    private func act(_ action: SharePage.Action) {
      guard data.doing == nil else { return }
      data.failed = nil
      if case .access(let access) = action, data.page == nil {
        data.choice = access
        return
      }
      data.doing = action
      Task {
        try? await Task.sleep(for: .milliseconds(400))
        defer { data.doing = nil }
        switch action {
        case .access(let access):
          data.page?.access = access
          data.page?.code = access == .code ? "7k4m" : nil
          data.page?.codeLocked = false
        case .update:
          let version = data.head ?? 12
          data.page?.version = version
          data.publishedAt = Date.now.timeIntervalSince1970 * 1000
        case .newCode:
          data.page?.code = ShareAccessCode.random()
          data.page?.codeLocked = false
        case .publish:
          let name = data.destination == .cloudflare ? "cloudflare" : data.choice.rawValue
          data = Self.example(name)
        case .unpublish: data = Self.example("new")
        }
      }
    }

    private static func example(_ id: String) -> SharePageData {
      let now = Date.now.timeIntervalSince1970 * 1000
      var access: ShareAccess? = .public
      var choice = ShareAccess.private
      var target = SharingTarget.kettu
      var head = 11
      var auto = false
      var visitors = 0
      var doing: SharePage.Action?
      var failed: SharePage.Failure?

      func failure(_ what: SharePage.Action, _ reason: String = "network") -> SharePage.Failure {
        SharePage.Failure(what: what, error: SharingFailure(reason: reason, message: nil))
      }

      switch id {
      case "private-auto":
        access = .private
        auto = true
        visitors = 2
      case "private": access = .private
      case "code", "code-locked": access = .code
      case "code-watch":
        access = .code
        auto = true
        visitors = 3
      case "public", "closed", "cloud-off", "nearly-full", "taken-down": break
      case "public-auto": auto = true
      case "public-auto-watch":
        auto = true
        visitors = 3
      case "newer":
        head = 12
        visitors = 3
      case "auto-newer":
        head = 12
        auto = true
      case "newer-over-full", "other-account": head = 12
      case "changing":
        access = .private
        doing = .access(.code)
      case "change-failed":
        access = .private
        head = 12
        failed = failure(.access(.code))
      case "update-failed", "update-failed-long":
        head = 12
        failed = failure(.update, id == "update-failed" ? "network" : "unsupported_file")
      case "cloudflare", "cloudflare-newer":
        target = .cloudflare
        if id == "cloudflare-newer" { head = 12 } else { visitors = 3 }
      case "new", "loading", "nowhere", "nowhere-closed", "nowhere-cloud-off": access = nil
      case "new-two":
        access = nil
        choice = .code
      case "new-to-cloudflare", "new-only-cloudflare":
        access = nil
        target = .cloudflare
      case "publishing":
        access = nil
        choice = .public
        doing = .publish
      case "publish-failed", "publish-failed-long":
        access = nil
        if id == "publish-failed" { choice = .code }
        failed = failure(.publish, id == "publish-failed" ? "network" : "storage_full")
      default: access = .code
      }

      let cloudflare = target == .cloudflare || id == "new-two"
      let full = id == "nearly-full" || id == "newer-over-full"
      let email: JSONValue = "lin@example.com"
      let published: [JSONValue] =
        access.map { access in
          [
            [
              "id": "art_report", "version": 11, "publishedAt": .double(now - 30_000),
              "url": target == .cloudflare
                ? "https://home-list.lin-demo.workers.dev/" : "https://k3m8tq2hva.yuyupage.com/",
              "target": .string(target.rawValue), "access": .string(access.rawValue),
              "otherAccount": .bool(id == "other-account" || id == "cloud-off"),
              "accountEmail": id == "other-account" ? email : .null,
              "code": access == .code ? "7k4m" : .null, "codeLocked": .bool(id == "code-locked"),
              "takenDown": .bool(id == "taken-down"),
            ]
          ]
        } ?? []
      let raw: JSONValue = [
        "kettu": [
          "account": id == "nowhere" ? .null : ["email": email],
          "offered": id == "new-only-cloudflare" ? .null : .bool(id != "closed" && id != "nowhere-closed"),
          "storage": ["used": .double(full ? 10.83e9 : 4.56e9), "limit": 11.4e9],
        ],
        "cloudflare": cloudflare ? ["accountId": "demo", "subdomain": "lin-demo"] : .null,
        "published": .array(published), "auto": ["enabled": .bool(auto)],
      ]
      let status: SharingStatus? = id == "loading" ? nil : try? raw.decode(as: SharingStatus.self)
      let page = status?.page("art_report")
      let title =
        ShownLanguage.locale.language.languageCode?.identifier == "zh"
        ? "iPhone 首页会话列表 新稿" : "iPhone Home session list"
      return SharePageData(
        title: title, computer: "MacBook Pro", page: page, status: status, head: head,
        publishedAt: page?.publishedAt, cloudEnabled: id != "cloud-off" && id != "nowhere-cloud-off",
        visitors: visitors, doing: doing, failed: failed, target: target, choice: choice)
    }
  }
#endif
