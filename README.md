# TS-MCP

A TypeScript implementation of an MCP (Model Context Protocol) server.

## Features

This MCP server provides the following tools for TypeScript development:

- `hover`: Get hover information (types, documentation) for a specific position.
- `definition`: Find the definition location for a symbol.
- `diagnostics`: Get TypeScript errors and warnings for a file.
- `references`: Find all references to a symbol.
- `completions`: Get code completion suggestions.
- `format`: Format a TypeScript file.
- `update_file`: Update file content in memory (useful for unsaved changes).

## Installation in Claude

To add this MCP server to your Claude project, run the following command in your project's root directory:

```bash
claude mcp add --scope project --transport stdio -- ts-agent tsx ../ts-mcp/index.ts
```


