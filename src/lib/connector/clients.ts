// How MCP apps are given Casefile Jobs' address: the commands and configs that
// Settings → MCP connector and the setup guide's AI step both show.

/** `--scope user`: without it Claude Code keeps the connection to the folder the command ran in. */
export const claudeCodeAdd = (address: string) => `claude mcp add --transport http --scope user casefile-jobs ${address}`;
export const CLAUDE_CODE_LOGIN = "claude mcp login casefile-jobs";

export const opencodeAdd = (address: string) => `opencode mcp add casefile-jobs --url ${address}`;
export const OPENCODE_LOGIN = "opencode mcp auth casefile-jobs";

export const codexAdd = (address: string) => `codex mcp add casefile-jobs --url ${address}`;
export const CODEX_LOGIN = "codex mcp login casefile-jobs";
export const codexConfig = (address: string) => `[mcp_servers.casefile-jobs]\nurl = "${address}"`;

export const ANTIGRAVITY_CONFIG_FILE = "~/.gemini/config/mcp_config.json";
export const antigravityConfig = (address: string) => JSON.stringify({ mcpServers: { "casefile-jobs": { serverUrl: address } } }, null, 2);
