# kettu-mcp-bridge

Carries an MCP client that speaks only stdio, such as an ACP agent, to a server Yuyu Code runs.
Yuyu Code hands the client one bridge per server:

```text
kettu-mcp-bridge mcp connect <server> --agent <agent>
```

with `KETTU_MCP_URL` (Yuyu Code's loopback MCP service, `http://127.0.0.1:<port>`) and
`KETTU_MCP_TOKEN` (the caller's own token) in its environment. The bridge sends one HTTP request
to `/bridge/<server>` asking to upgrade to `kettu-mcp`, with the token, the folder it was started
in and the agent; after Yuyu Code answers `101 Switching Protocols`, the connection carries the
client's newline-separated JSON-RPC both ways, unchanged. The binary, the variables and the
upgrade keep Kettu's names, which the MCP configurations agents already have name.

A terminal's agent starts it without them; the bridge then reads the port and token from a file in
the `Yuyu Code` folder where Electron keeps the app's data, or in the folder `--data` names.

It connects only to a loopback address. When Yuyu Code is not running, or refuses the connection,
it writes one line to stderr and exits with status 1; it never starts Yuyu Code.

`kettu-mcp-bridge agents <subcommand>` is the desktop app's `yuyu agents`: it runs
`out/main/agents-cli.js` of the app it ships in on the app's own Electron, as Node.js. The app shows
the whole command once Command line is on; nothing is added to `PATH`.

`node native/mcp-bridge/build.mjs <folder>` builds it for this computer with Cargo and copies it
into the folder; `tools/install/device-helpers.mjs` puts it among the app's helpers.
