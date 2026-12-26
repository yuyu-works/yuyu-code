import SwiftUI
import YuyuKit

struct BotChatsDrawer: View {
  let host: HostModel
  let botId: String
  let open: (String) -> Void
  @State private var actions = BotChatActions()
  @Environment(\.putAway) private var putAway

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Chats"))
      if let bot = host.bot(botId) {
        let list = BotChatList(bot, on: host)
        let item = HostBot(host: host, bot: bot)
        Form {
          ForEach(list.chats) { chat in
            let target = BotChatTarget(item: item, chat: chat)
            Button {
              putAway()
              open(chat.id)
            } label: {
              BotChatRowLabel(target: target, main: chat.id == list.mainId, spacing: 11)
                .frame(minHeight: 48).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .modifier(BotChatRowActions(target: target, actions: actions))
          }
        }
        .deskForm()
      }
    }
    .modifier(BotChatAlerts(actions: actions))
    .drawerHeight(.full)
  }
}
