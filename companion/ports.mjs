// The browser CSP admits only these WebSocket destinations. The first
// remains the default for standalone MCP clients and source checkouts.
export const mcpPorts=[5867,15867,25867,35867,45867]
// app.sh runs one editor per assistant. Each port is a separate browser
// origin, so pairings and settings never mix.
export const editorPorts=[5848,15848,25848,35848,45848]
