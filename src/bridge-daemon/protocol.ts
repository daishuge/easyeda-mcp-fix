import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

// State directory layout (overridable via EDA_BRIDGE_STATE_DIR).
// Matches the existing ~/.easyeda-mcp-backup convention used by backup.ts.
export function stateDir(): string {
	return process.env.EDA_BRIDGE_STATE_DIR || join(homedir(), '.easyeda-mcp');
}

// Production pipe name used by every fork release before 1.7.0. Keeping it
// for the default state dir means a 1.7.0 proxy finds (and the singleton gate
// sees) a still-running older daemon instead of starting a second one that
// would fight it for the WebSocket port.
export const LEGACY_WINDOWS_PIPE = '\\\\.\\pipe\\easyeda-bridge';

/**
 * True where the daemon's local socket is a Windows named pipe rather than a
 * file. Pipes have no file to chmod, stat, watch or unlink, and vanish when
 * their owning process exits, so the file-based safety nets are skipped there.
 */
export function usesNamedPipe(platform: NodeJS.Platform = process.platform): boolean {
	return platform === 'win32';
}

// On Windows, Node's AF_UNIX support against filesystem paths is broken
// (`net.Server.listen` returns EACCES on user-owned paths in Node 22+), so the
// daemon listens on a named pipe. EDA_BRIDGE_SOCKET_PATH overrides everything
// (per-test isolation, #12). Otherwise the default state dir keeps the legacy
// production pipe name, and any other state dir (EDA_BRIDGE_STATE_DIR) gets
// its own pipe keyed on the dir, so a test can never bind the production pipe
// even if it forgets the explicit override.
export function socketPath(dir: string = stateDir(), platform: NodeJS.Platform = process.platform): string {
	const override = process.env.EDA_BRIDGE_SOCKET_PATH;
	if (override) return override;
	if (usesNamedPipe(platform)) {
		// Windows paths are case-insensitive, so fold case before comparing/hashing.
		if (dir.toLowerCase() === join(homedir(), '.easyeda-mcp').toLowerCase()) return LEGACY_WINDOWS_PIPE;
		const key = createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 16);
		return `\\\\.\\pipe\\easyeda-mcp-bridge-${key}`;
	}
	return join(dir, 'bridge.sock');
}

export function pidPath(): string {
	return join(stateDir(), 'bridge.pid');
}

export function logPath(): string {
	return join(stateDir(), 'bridge.log');
}

// Per-run WS auth token (C4). Written 0600 by the daemon at startup; the
// extension proves it runs as the same user by reading it back when challenged.
export function wsTokenPath(): string {
	return join(stateDir(), 'ws-token');
}

// Browser-extension WS port. Single port now; no more scanning.
// Picked at 16168 (one above the legacy 15168-15207 scan range) so the
// new daemon doesn't collide with any stale processes from the old
// port-scanning architecture during migration.
export const DEFAULT_WS_PORT = 16168;
export function wsPort(): number {
	return Number(process.env.EDA_WS_PORT) || DEFAULT_WS_PORT;
}

// Timeout for a single extension RPC round-trip inside the daemon.
// Multi-page netlist queries on large schematics can exceed the default;
// override with EDA_REQUEST_TIMEOUT_MS (EASYEDA_REQUEST_TIMEOUT_MS is
// accepted as an alias). Shared here so the MCP-server proxy can size its
// own call_tool timeout to STRICTLY EXCEED the daemon's worst-case budget —
// if the proxy gave up first, the daemon would still complete the (possibly
// destructive) operation and a model retry would execute it twice.
export const DEFAULT_EXTENSION_REQUEST_TIMEOUT_MS = 45000;
export const DEFAULT_DRC_REQUEST_TIMEOUT_MS = 180000;

function parsePositiveTimeout(raw: string | undefined, fallback: number): number {
	if (!raw) return fallback;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
	return parsed;
}

export function extensionRequestTimeoutMs(method?: string): number {
	const defaultRaw = process.env.EDA_REQUEST_TIMEOUT_MS ?? process.env.EASYEDA_REQUEST_TIMEOUT_MS;
	const defaultTimeout = parsePositiveTimeout(defaultRaw, DEFAULT_EXTENSION_REQUEST_TIMEOUT_MS);
	if (method !== 'pcb.drc.check') return defaultTimeout;

	// A dense 4-layer board can legitimately take well over 45 seconds to run
	// full DRC. Keep the ordinary RPC budget short, but give this one read-only
	// analysis call enough time to return its real result instead of timing out
	// while EasyEDA continues calculating in the background.
	return parsePositiveTimeout(
		process.env.EDA_DRC_REQUEST_TIMEOUT_MS,
		Math.max(defaultTimeout, DEFAULT_DRC_REQUEST_TIMEOUT_MS),
	);
}

// Worst case for one tool call daemon-side: up to three extension RPCs
// (e.g. document_set_source: context fetch + backup fetch + write) plus git
// work. The proxy must outlast that.
export function callToolTimeoutMs(): number {
	const worstCaseExtensionTimeout = Math.max(
		extensionRequestTimeoutMs(),
		extensionRequestTimeoutMs('pcb.drc.check'),
	);
	return worstCaseExtensionTimeout * 3 + 30000;
}

// Idle exit: daemon exits this many seconds after the last MCP client and
// registered extension disconnect. Keeping the daemon alive for a connected
// extension avoids severing its socket between short-lived MCP proxy sessions.
export function idleExitSeconds(): number {
	const v = process.env.EDA_BRIDGE_IDLE_EXIT_SEC;
	if (v === undefined || v === '') return 5;
	const n = Number(v);
	return Number.isFinite(n) && n >= 0 ? n : 5;
}

// -----------------------------------------------------------------------------
// MCP tool surface — what the daemon advertises to MCP clients.
//
// Schemas travel as JSON Schema (the only serializable representation) and
// are re-hydrated to zod on the MCP-server side for registerTool. To keep
// wire bytes consistent with what the MCP SDK would have produced internally,
// daemon-side serialization uses target=draft-7, io=input, unrepresentable=any.
// -----------------------------------------------------------------------------
export interface ToolDescriptor {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>; // JSON Schema for the tool's arguments
	// MCP tool annotations (Q3): readOnlyHint / destructiveHint /
	// idempotentHint / openWorldHint. Optional so an older daemon paired with
	// a newer proxy (or vice versa) keeps working.
	annotations?: {
		title?: string;
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
}

// MCP `CallToolResult` shape, returned by every tool handler verbatim.
export interface CallToolResult {
	content: Array<
		| { type: 'text'; text: string }
		| { type: 'image'; data: string; mimeType: string }
		| Record<string, unknown> // forward-compat
	>;
	isError?: boolean;
	structuredContent?: Record<string, unknown>;
}

// -----------------------------------------------------------------------------
// NDJSON messages over the UDS, MCP client <-> daemon.
// One JSON object per line. JSON.stringify always escapes literal newlines,
// so newline-as-delimiter is safe.
// -----------------------------------------------------------------------------

// MCP client → daemon
export interface ListToolsRequest {
	kind: 'list_tools';
	id: string;
}

export interface CallToolRequest {
	kind: 'call_tool';
	id: string;
	name: string;
	arguments: Record<string, unknown>;
}

// Daemon → MCP client
export interface ListToolsResult {
	kind: 'list_tools_result';
	id: string;
	tools: ToolDescriptor[];
}

export interface CallToolResultMsg {
	kind: 'call_tool_result';
	id: string;
	result?: CallToolResult;
	error?: string;
}

// Note: there's no daemon → client "tools changed" notification. The tool set
// is static once the daemon starts; the only way it changes is via daemon
// restart, and the MCP server detects that via socket disconnect → reconnect
// → re-list. That path is already wired up in proxy-client.scheduleReconnect.

export type ClientToDaemon = ListToolsRequest | CallToolRequest;
export type DaemonToClient = ListToolsResult | CallToolResultMsg;
