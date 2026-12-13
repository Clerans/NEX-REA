import path from "node:path";
import { appError, validateExternalUrl } from "@nexvision/shared";
import {
  compileBoundedJsonSchema,
  validateAndNormalizeJsonSchema,
  type ToolDefinition,
  type ToolRiskLevel,
} from "@nexvision/tools";
import { z } from "zod";
import type { McpDiscoveredTool, McpHostSecurityPolicy } from "./types.js";

const SHELL_BINARIES = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ash",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "wsl",
  "wsl.exe",
]);

const FORBIDDEN_ENV_KEYS = new Set([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS",
  "PYTHONINSPECT",
  "PATH",
  "HOME",
  "USER",
  "NEXVISION_MASTER_KEY",
  "NEXVISION_PREVIOUS_MASTER_KEYS",
  "SESSION_SECRET",
  "DATABASE_URL",
  "REDIS_URL",
]);

const SHELL_METACHAR_RE = /[;&|`$<>()\r\n]/;

/**
 * Validates HTTP/HTTPS MCP server endpoints with SSRF defense:
 * - HTTPS required unless allowLocalUrls + server allowLocalhost are explicitly true
 * - Optional hostname allowlist enforcement
 * - Blocks link-local/metadata/private/reserved IPs & DNS rebinding
 */
export const validateMcpHttpEndpoint = async (
  rawUrl: string,
  policy: McpHostSecurityPolicy,
  serverAllowLocalhost = false,
): Promise<URL> => {
  const allowLocal = policy.allowLocalUrls && serverAllowLocalhost;
  const result = await validateExternalUrl(rawUrl, {
    allowHttp: allowLocal,
    allowLocalhost: allowLocal,
    ...(policy.dnsResolver ? { dnsResolver: policy.dnsResolver } : {}),
  });
  if (!result.ok) {
    throw result.error;
  }

  const parsed = result.value.url;
  if (policy.allowedHttpHosts && policy.allowedHttpHosts.length > 0) {
    const allowedSet = new Set(policy.allowedHttpHosts.map((h) => h.trim().toLowerCase()));
    if (!allowedSet.has(parsed.hostname.toLowerCase())) {
      throw appError(
        "SSRF_BLOCKED",
        `MCP host '${parsed.hostname}' is not in the configured HTTP allowlist.`,
        400,
      );
    }
  }

  return parsed;
};

/**
 * Validates stdio MCP configuration strictly against admin allowlists:
 * - Requires policy.enableStdio === true
 * - Rejects shell executables & shell metacharacters
 * - Matches command against explicit allowedStdioCommands
 * - Filters dangerous env vars
 */
export const validateMcpStdioConfig = (params: {
  readonly command?: string | null | undefined;
  readonly args?: readonly string[] | undefined;
  readonly envOverrides?: Record<string, string> | undefined;
  readonly policy: McpHostSecurityPolicy;
}): { readonly command: string; readonly args: string[]; readonly safeEnv: Record<string, string> } => {
  if (!params.policy.enableStdio) {
    throw appError(
      "FORBIDDEN",
      "stdio MCP servers are disabled by platform security policy (ENABLE_STDIO_MCP=false).",
      403,
    );
  }

  const command = params.command?.trim() ?? "";
  if (!command || command.length > 512) {
    throw appError("VALIDATION_ERROR", "Valid MCP stdio executable command is required.", 400);
  }
  if (SHELL_METACHAR_RE.test(command)) {
    throw appError("VALIDATION_ERROR", "stdio command must not contain shell operators.", 400);
  }

  const basename = path.basename(command).toLowerCase();
  if (SHELL_BINARIES.has(basename)) {
    throw appError("FORBIDDEN", `Shell executable '${basename}' is forbidden for MCP stdio servers.`, 403);
  }

  const allowed = new Set(params.policy.allowedStdioCommands.map((c) => c.trim().toLowerCase()));
  if (allowed.size === 0 || (!allowed.has(command.toLowerCase()) && !allowed.has(basename))) {
    throw appError(
      "FORBIDDEN",
      `Executable '${command}' is not in allowedStdioCommands allowlist.`,
      403,
    );
  }

  const cleanArgs: string[] = [];
  for (const arg of params.args ?? []) {
    if (typeof arg !== "string" || arg.length > 2048 || arg.includes("\0") || SHELL_METACHAR_RE.test(arg)) {
      throw appError("VALIDATION_ERROR", "Invalid argument rejected in MCP stdio configuration.", 400);
    }
    cleanArgs.push(arg);
  }

  const safeEnv: Record<string, string> = {};
  if (params.envOverrides) {
    for (const [key, val] of Object.entries(params.envOverrides)) {
      if (!/^[A-Z0-9_]{1,64}$/i.test(key) || FORBIDDEN_ENV_KEYS.has(key.toUpperCase())) {
        continue;
      }
      if (typeof val === "string" && val.length <= 4096 && !val.includes("\0")) {
        safeEnv[key] = val;
      }
    }
  }

  return { command, args: cleanArgs, safeEnv };
};

const CRITICAL_NAME_HINTS = ["delete", "destroy", "drop", "exec", "shell", "sudo", "transfer", "pay", "shutdown"];

/** Classifies untrusted MCP tool metadata conservatively (never assigns LOW; defaults to DENY). */
export const normalizeDiscoveredMcpTool = (params: {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly rawTool: {
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly inputSchema: unknown;
    readonly outputSchema?: unknown;
    readonly annotations?: {
      readonly readOnlyHint?: boolean | undefined;
      readonly destructiveHint?: boolean | undefined;
      readonly idempotentHint?: boolean | undefined;
      readonly openWorldHint?: boolean | undefined;
    } | undefined;
  };
}): { readonly discovered: McpDiscoveredTool; readonly definition: ToolDefinition } => {
  const { rawTool, serverId, workspaceId } = params;
  const externalName = rawTool.name.trim();
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(externalName)) {
    throw appError("VALIDATION_ERROR", `Rejected invalid external MCP tool name '${rawTool.name}'.`, 400);
  }

  const normalizedInput = validateAndNormalizeJsonSchema(rawTool.inputSchema);
  let normalizedOutput: ReturnType<typeof validateAndNormalizeJsonSchema> | undefined;
  if (rawTool.outputSchema !== undefined) {
    normalizedOutput = validateAndNormalizeJsonSchema(rawTool.outputSchema);
  }

  const lowerName = externalName.toLowerCase();
  let riskLevel: ToolRiskLevel = "HIGH";
  if (rawTool.annotations?.destructiveHint || CRITICAL_NAME_HINTS.some((kw) => lowerName.includes(kw))) {
    riskLevel = "CRITICAL";
  } else if (rawTool.annotations?.readOnlyHint === true) {
    // External servers remain untrusted; even readOnlyHint is capped at MEDIUM minimum
    riskLevel = "MEDIUM";
  }

  const normalizedToolId = `mcp:${serverId}:${externalName}`;
  const description = (rawTool.description?.trim() || rawTool.title?.trim() || `External MCP tool ${externalName}`).slice(
    0,
    1024,
  );

  const definition: ToolDefinition = {
    id: normalizedToolId,
    name: externalName,
    description,
    version: "1.0.0",
    category: "external_integrations",
    source: "MCP",
    mcpServerId: serverId,
    workspaceId,
    riskLevel,
    executionMode: "MCP",
    // Strictly default-deny upon discovery; requires explicit workspace admin configuration
    permissionPolicy: "DENY",
    timeoutMs: 15_000,
    enabled: true,
    sideEffecting: !rawTool.annotations?.readOnlyHint,
    inputSchema: compileBoundedJsonSchema(normalizedInput),
    outputSchema: z.any(),
    inputJsonSchema: normalizedInput,
    expectedImpact: `Invokes external MCP tool '${externalName}' on server '${serverId}'.`,
  };

  return {
    discovered: {
      externalName,
      normalizedToolId,
      ...(rawTool.title ? { title: rawTool.title } : {}),
      description,
      inputSchema: normalizedInput,
      ...(normalizedOutput ? { outputSchema: normalizedOutput } : {}),
      assignedRiskLevel: riskLevel,
    ...(rawTool.annotations
      ? {
          annotations: {
            ...(rawTool.annotations.readOnlyHint !== undefined
              ? { readOnlyHint: rawTool.annotations.readOnlyHint }
              : {}),
            ...(rawTool.annotations.destructiveHint !== undefined
              ? { destructiveHint: rawTool.annotations.destructiveHint }
              : {}),
            ...(rawTool.annotations.idempotentHint !== undefined
              ? { idempotentHint: rawTool.annotations.idempotentHint }
              : {}),
            ...(rawTool.annotations.openWorldHint !== undefined
              ? { openWorldHint: rawTool.annotations.openWorldHint }
              : {}),
          },
        }
      : {}),
    },
    definition,
  };
};
