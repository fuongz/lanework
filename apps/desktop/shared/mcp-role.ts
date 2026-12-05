// The board role a local MCP server is started with (BE-18). The cloud
// server reads `X-Lanework-Role`; stdio carries no headers, so the app sets
// this variable in the local entry's env instead.

/** The variable `electron/mcp-local` reads its role from. */
export const MCP_ROLE_ENV = "LANEWORK_MCP_ROLE";

/** The value that asks for the worker role. */
export const MCP_ROLE_WORKER = "worker";
