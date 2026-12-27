import type {
  ConnectStart,
  HeldMarketKeys,
  MarketCatalog,
  MarketConnectParams,
  MarketConnections,
  MarketKeyState,
  MarketSearch,
  McpOAuth,
} from './marketplace'
import type { McpCheck, McpDiscovery, McpDiscoveryRow, McpImportChoice } from './mcp-discovery'
import type {
  McpTerminalBackup,
  McpTerminalChoice,
  McpTerminalDrift,
  McpTerminalOffPlan,
  McpTerminalPlan,
  McpTerminalRow,
  McpTerminalTarget,
} from './mcp-terminal'

/** Host requests for finding, installing and connecting MCP servers in the Marketplace. */
export interface MarketMcpSetupContract {
  // The Marketplace's catalog of MCP servers from the registry, cached for a day; refresh skips the
  // cache, and cached answers from it however old, unless there is none.
  'market.catalog': { params: { refresh?: boolean; cached?: boolean }; result: MarketCatalog }
  // The registry's servers whose name has `query` in it, for the Marketplace's search.
  'market.search': { params: { query: string }; result: MarketSearch }
  // Which inputs of the servers Kettu keeps have a value it sends them; never the values.
  'market.keys': { params: void; result: MarketKeyState }
  // The servers whose saved keys wait to be confirmed, by id; never the keys. Only the window of
  // this computer reads the other inputs of a command. Both answers change with
  // `market.keysChanged`.
  'market.heldKeys': { params: void; result: Record<string, HeldMarketKeys> }
  'market.confirmPluginKeys': { params: { serverId: string; now: string[] }; result: void }
  'market.discoverMcp': { params: void; result: McpDiscovery }
  'market.dismissMcpNotice': { params: { id: string }; result: void }
  'market.importMcp': { params: { choices: McpImportChoice[] }; result: string[] }
  'market.mcpTerminal': { params: void; result: McpTerminalRow[] }
  'market.mcpTerminalPlan': { params: { target: McpTerminalTarget }; result: McpTerminalPlan }
  'market.mcpTerminalOn': { params: { target: McpTerminalTarget; planId: string }; result: void }
  'market.mcpTerminalOffPlan': { params: { target: McpTerminalTarget }; result: McpTerminalOffPlan }
  'market.mcpTerminalOff': { params: { target: McpTerminalTarget }; result: void }
  'market.mcpTerminalDrift': { params: { target: McpTerminalTarget }; result: McpTerminalDrift[] }
  'market.mcpTerminalResolve': {
    params: { target: McpTerminalTarget; choices: Record<string, McpTerminalChoice> }
    result: void
  }
  'market.mcpTerminalBackups': {
    params: { target: McpTerminalTarget }
    result: McpTerminalBackup[]
  }
  'market.mcpTerminalRestore': {
    params: { target: McpTerminalTarget; backupId: string }
    result: void
  }
  'market.previewMcp': { params: { text: string }; result: McpDiscoveryRow[] }
  'market.addMcp': { params: { choices: McpImportChoice[] }; result: string[] }
  'market.checkMcp': { params: { serverId: string }; result: void }
  'market.mcpChecks': { params: void; result: Record<string, McpCheck> }
  // Signs in to a server Kettu keeps that uses OAuth; it must already be in the settings. The window
  // opens the browser page or shows the code; `market.connectionChanged` tells how it ended.
  // With `openOnHost: true`, the host tries to open the page for a remote client and reports
  // whether it did in `openedOnHost`.
  'market.connect': { params: MarketConnectParams; result: ConnectStart }
  // Reopen the page for an active login ID on the host. Never accept a URL from the client.
  'market.openConnect': { params: { loginId: string }; result: { opened: boolean } }
  // How a URL the user is adding by hand signs in, asked with the headers they typed: an OAuth flow
  // Kettu can do, or null when it needs none or offers none Kettu can do.
  'market.detectSignIn': {
    params: { url: string; headers: { name: string; value: string }[] }
    result: { oauth: McpOAuth | null }
  }
  // A rollback also works before Connect returns a login ID and only affects its own install.
  'market.cancelConnect': {
    params: { loginId: string } | { serverId: string; installId: string }
    result: void
  }
  // Clears a server's tokens and keeps the server; every agent loses it at once.
  'market.disconnect': { params: { serverId: string }; result: void }
  'market.connections': { params: void; result: MarketConnections }
}
