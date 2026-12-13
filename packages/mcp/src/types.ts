import type { DnsResolver } from "@nexvision/shared";
import type { JsonSchemaObject, ToolDefinition, ToolRiskLevel } from "@nexvision/tools";

export type McpTransportType = "STREAMABLE_HTTP" | "STDIO";

export type McpConnectionState = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "ERROR";

export interface McpHostSecurityPolicy {
  /** Allow HTTP/loopback URLs (false in production unless explicitly permitted). */
  readonly allowLocalUrls: boolean;
  /** Whether stdio child-process transports are allowed at all (default false). */
  readonly enableStdio: boolean;
  /** Explicit allowlist of permitted executable basenames/paths for stdio servers. */
  readonly allowedStdioCommands: readonly string[];
  /** Optional allowlist of allowed hostnames for STREAMABLE_HTTP servers. */
  readonly allowedHttpHosts?: readonly string[];
  /** Default request/call timeout in milliseconds. */
  readonly defaultTimeoutMs?: number;
  /** Max HTTP/MCP response payload size in bytes. */
  readonly maxResponseBytes?: number;
  /** Optional deterministic DNS resolver for testing. */
  readonly dnsResolver?: DnsResolver;
}

export interface McpServerConfig {
  readonly id: string;
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly name: string;
  readonly transportType: McpTransportType;
  readonly endpointUrl?: string | null;
  readonly command?: string | null;
  readonly args?: readonly string[];
  readonly envOverrides?: Record<string, string>;
  readonly allowLocalhost?: boolean;
  readonly enabled: boolean;
  readonly timeoutMs?: number;
  /** Decrypted auth headers supplied strictly at runtime from ProviderVault / EnvelopeVault. */
  readonly authHeaders?: Record<string, string>;
}

export interface McpDiscoveredTool {
  readonly externalName: string;
  readonly normalizedToolId: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
  readonly outputSchema?: JsonSchemaObject;
  readonly assignedRiskLevel: ToolRiskLevel;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
}

export interface McpConnectedSessionInfo {
  readonly serverId: string;
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly protocolCapabilities: Record<string, unknown>;
  readonly discoveredTools: readonly McpDiscoveredTool[];
  readonly registeredDefinitions: readonly ToolDefinition[];
  readonly connectedAt: string;
}
