/** The name of Kettu's MCP server, as agents list it among theirs. */
export const SERVICE_NAME = 'kettu'

/**
 * What a session's stdio bridge asks for that server by. A project's own file may declare a server
 * of the same name, which keeps the plain one.
 */
export const SERVICE_BRIDGE_NAME = `${SERVICE_NAME}:session`
