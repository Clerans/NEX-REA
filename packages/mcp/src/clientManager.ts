import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AppLogger } from "@nexvision/observability";
import { appError, createSsrfSafeFetch } from "@nexvision/shared";
import { sanitizeAndBoundToolOutput } from "@nexvision/tools";
import { normalizeDiscoveredMcpTool, validateMcpHttpEndpoint, validateMcpStdioConfig } from "./security.js";
import type {
  McpConnectedSessionInfo,
  McpDiscoveredTool,
  McpHostSecurityPolicy,
  McpServerConfig,
} from "./types.js";

interface ActiveConnection {
  readonly client: Client;
  readonly close: () => Promise<void>;
  readonly config: McpServerConfig;
}

export class McpHostManager {
  private readonly connections = new Map<string, ActiveConnection>();

  constructor(
    private readonly policy: McpHostSecurityPolicy,
    private readonly logger: AppLogger,
  ) {}

  public get securityPolicy(): McpHostSecurityPolicy {
    return this.policy;
  }

  public isConnected(serverId: string): boolean {
    return this.connections.has(serverId);
  }

  public async connectAndDiscover(server: McpServerConfig): Promise<McpConnectedSessionInfo> {
    if (!server.enabled) {
      throw appError("FORBIDDEN", `MCP server '${server.name}' is disabled.`, 403);
    }

    await this.disconnect(server.id);

    const timeoutMs = server.timeoutMs ?? this.policy.defaultTimeoutMs ?? 15_000;
    const maxResponseBytes = this.policy.maxResponseBytes ?? 2 * 1024 * 1024;
    const client = new Client(
      { name: "nexvision-mcp-host", version: "1.0.0" },
      { capabilities: {} },
    );

    let closeTransport: () => Promise<void>;

    if (server.transportType === "STREAMABLE_HTTP") {
      if (!server.endpointUrl) {
        throw appError("VALIDATION_ERROR", "STREAMABLE_HTTP server requires an endpointUrl.", 400);
      }
      const allowLocal = Boolean(server.allowLocalhost && this.policy.allowLocalUrls);
      const url = await validateMcpHttpEndpoint(server.endpointUrl, this.policy, server.allowLocalhost ?? false);
      const ssrfFetch = createSsrfSafeFetch({
        allowHttp: allowLocal,
        allowLocalhost: allowLocal,
        timeoutMs,
        maxResponseBytes,
        maxRedirects: 2,
        ...(this.policy.dnsResolver ? { dnsResolver: this.policy.dnsResolver } : {}),
      });

      const transport = new StreamableHTTPClientTransport(url, {
        fetch: ssrfFetch as NonNullable<StreamableHTTPClientTransportOptions["fetch"]>,
        ...(server.authHeaders ? { requestInit: { headers: server.authHeaders } } : {}),
      });

      await client.connect(transport, { timeout: timeoutMs });
      closeTransport = async () => {
        await client.close().catch(() => undefined);
      };
    } else if (server.transportType === "STDIO") {
      const safeStdio = validateMcpStdioConfig({
        ...(server.command !== undefined ? { command: server.command } : {}),
        ...(server.args ? { args: server.args } : {}),
        ...(server.envOverrides ? { envOverrides: server.envOverrides } : {}),
        policy: this.policy,
      });

      const transport = new StdioClientTransport({
        command: safeStdio.command,
        args: safeStdio.args,
        env: { ...getDefaultEnvironment(), ...safeStdio.safeEnv },
        stderr: "pipe",
        maxBufferSize: maxResponseBytes,
      });

      await client.connect(transport, { timeout: timeoutMs });
      closeTransport = async () => {
        await transport.close().catch(() => undefined);
        await client.close().catch(() => undefined);
      };
    } else {
      throw appError("VALIDATION_ERROR", `Unsupported MCP transport '${String(server.transportType)}'.`, 400);
    }

    try {
      const listResp = await client.listTools(undefined, { timeout: timeoutMs });
      const discoveredTools: McpDiscoveredTool[] = [];
      const registeredDefinitions = [];

      for (const rawTool of listResp.tools) {
        try {
          const normalized = normalizeDiscoveredMcpTool({
            serverId: server.id,
            workspaceId: server.workspaceId,
            rawTool: {
              name: rawTool.name,
              ...(rawTool.title ? { title: rawTool.title } : {}),
              ...(rawTool.description ? { description: rawTool.description } : {}),
              inputSchema: rawTool.inputSchema,
              ...(rawTool.outputSchema ? { outputSchema: rawTool.outputSchema } : {}),
              ...(rawTool.annotations ? { annotations: rawTool.annotations } : {}),
            },
          });
          discoveredTools.push(normalized.discovered);
          registeredDefinitions.push(normalized.definition);
        } catch (schemaErr) {
          this.logger.warn(
            {
              serverId: server.id,
              toolName: rawTool.name,
              err: schemaErr instanceof Error ? schemaErr.message : String(schemaErr),
            },
            "mcp_discovered_tool_rejected_unsafe_schema",
          );
        }
      }

      this.connections.set(server.id, { client, close: closeTransport, config: server });

      const versionInfo = client.getServerVersion();
      const caps = (client.getServerCapabilities() ?? {}) as Record<string, unknown>;

      return {
        serverId: server.id,
        ...(versionInfo?.name ? { serverName: versionInfo.name } : {}),
        ...(versionInfo?.version ? { serverVersion: versionInfo.version } : {}),
        protocolCapabilities: caps,
        discoveredTools,
        registeredDefinitions,
        connectedAt: new Date().toISOString(),
      };
    } catch (err) {
      await closeTransport();
      throw err;
    }
  }

  public async invokeTool(params: {
    readonly server: McpServerConfig;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly signal?: AbortSignal;
    readonly maxOutputBytes?: number;
  }): Promise<{ readonly rawResult: unknown; readonly sanitizedText: string; readonly isError: boolean }> {
    let conn = this.connections.get(params.server.id);
    if (!conn) {
      await this.connectAndDiscover(params.server);
      conn = this.connections.get(params.server.id);
    }
    if (!conn) {
      throw appError("MCP_ERROR", `Unable to establish connection to MCP server '${params.server.name}'.`, 502);
    }

    const timeoutMs = params.server.timeoutMs ?? this.policy.defaultTimeoutMs ?? 15_000;
    try {
      const result = await conn.client.callTool(
        {
          name: params.toolName,
          arguments: params.args,
        },
        undefined,
        {
          timeout: timeoutMs,
          ...(params.signal ? { signal: params.signal } : {}),
        },
      );

      const bounded = sanitizeAndBoundToolOutput(result, params.maxOutputBytes);
      const isError = Boolean((result as { isError?: boolean }).isError);

      return {
        rawResult: bounded.value,
        sanitizedText: bounded.serializedText,
        isError,
      };
    } catch (err) {
      // Disconnect unhealthy transport so next invocation performs fresh handshake
      await this.disconnect(params.server.id);
      throw appError(
        "MCP_ERROR",
        err instanceof Error ? err.message : "External MCP tool invocation failed.",
        502,
      );
    }
  }

  public async healthCheck(server: McpServerConfig): Promise<boolean> {
    const conn = this.connections.get(server.id);
    if (!conn) return false;
    try {
      await conn.client.ping({ timeout: 5_000 });
      return true;
    } catch {
      await this.disconnect(server.id);
      return false;
    }
  }

  public async disconnect(serverId: string): Promise<void> {
    const existing = this.connections.get(serverId);
    if (!existing) return;
    this.connections.delete(serverId);
    await existing.close();
  }

  public async closeAll(): Promise<void> {
    const ids = [...this.connections.keys()];
    await Promise.allSettled(ids.map((id) => this.disconnect(id)));
  }
}
