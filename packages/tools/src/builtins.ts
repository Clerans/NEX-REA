import { z } from "zod";
import type { BuiltinToolPorts, ToolDefinition, ToolExecutionContext } from "./types.js";

export interface RegisteredBuiltinTool {
  readonly definition: ToolDefinition;
  readonly handler: (args: unknown, ctx: ToolExecutionContext) => Promise<unknown>;
}

export const createBuiltinTools = (ports: BuiltinToolPorts): readonly RegisteredBuiltinTool[] => {
  const searchProjectDocsInput = z
    .object({
      projectId: z.string().uuid(),
      query: z.string().trim().min(1).max(400),
      limit: z.number().int().min(1).max(10).default(5),
    })
    .strict();

  const docSectionsInput = z
    .object({
      documentId: z.string().uuid(),
      startChunk: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(20).default(8),
    })
    .strict();

  const searchMemoryInput = z
    .object({
      projectId: z.string().uuid(),
      query: z.string().trim().min(1).max(300),
      limit: z.number().int().min(1).max(15).default(6),
    })
    .strict();

  const projectIdInput = z
    .object({
      projectId: z.string().uuid(),
    })
    .strict();

  const conversationCtxInput = z
    .object({
      conversationId: z.string().uuid(),
      limit: z.number().int().min(1).max(30).default(12),
    })
    .strict();

  const workspaceInfoInput = z.object({}).strict();

  return [
    {
      definition: {
        id: "builtin:search_project_documents",
        name: "search_project_documents",
        description: "Search authorized project documents using hybrid full-text and semantic vector retrieval.",
        version: "1.0.0",
        category: "knowledge_management",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 10_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: searchProjectDocsInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: {
            projectId: { type: "string" },
            query: { type: "string" },
            limit: { type: "integer" },
          },
          required: ["projectId", "query"],
        },
        expectedImpact: "Read-only retrieval of authorized document chunks and citations.",
      },
      handler: (raw, ctx) => {
        const input = searchProjectDocsInput.parse(raw);
        return ports.searchProjectDocuments({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          projectId: input.projectId,
          query: input.query,
          limit: input.limit,
        });
      },
    },
    {
      definition: {
        id: "builtin:get_document_sections",
        name: "get_document_sections",
        description: "Retrieve ordered text sections from an authorized project document.",
        version: "1.0.0",
        category: "knowledge_management",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 10_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: docSectionsInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: {
            documentId: { type: "string" },
            startChunk: { type: "integer" },
            limit: { type: "integer" },
          },
          required: ["documentId"],
        },
        expectedImpact: "Read-only retrieval of document sections within caller workspace.",
      },
      handler: (raw, ctx) => {
        const input = docSectionsInput.parse(raw);
        return ports.getDocumentSections({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          documentId: input.documentId,
          startChunk: input.startChunk,
          limit: input.limit,
        });
      },
    },
    {
      definition: {
        id: "builtin:search_project_memory",
        name: "search_project_memory",
        description: "Search approved project-scoped memory entries inside an authorized project.",
        version: "1.0.0",
        category: "knowledge_management",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 8_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: searchMemoryInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: {
            projectId: { type: "string" },
            query: { type: "string" },
            limit: { type: "integer" },
          },
          required: ["projectId", "query"],
        },
        expectedImpact: "Read-only query over approved project knowledge items.",
      },
      handler: (raw, ctx) => {
        const input = searchMemoryInput.parse(raw);
        return ports.searchProjectMemory({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          projectId: input.projectId,
          query: input.query,
          limit: input.limit,
        });
      },
    },
    {
      definition: {
        id: "builtin:get_project_instructions",
        name: "get_project_instructions",
        description: "Read authorized custom system instructions configured on a project.",
        version: "1.0.0",
        category: "information_retrieval",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 5_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: projectIdInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: { projectId: { type: "string" } },
          required: ["projectId"],
        },
        expectedImpact: "Read-only access to authorized project instructions.",
      },
      handler: (raw, ctx) => {
        const input = projectIdInput.parse(raw);
        return ports.getProjectInstructions({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          projectId: input.projectId,
        });
      },
    },
    {
      definition: {
        id: "builtin:get_conversation_context",
        name: "get_conversation_context",
        description: "Retrieve recent messages from an authorized workspace conversation.",
        version: "1.0.0",
        category: "information_retrieval",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 8_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: conversationCtxInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: {
            conversationId: { type: "string" },
            limit: { type: "integer" },
          },
          required: ["conversationId"],
        },
        expectedImpact: "Read-only message inspection within authorized conversation.",
      },
      handler: (raw, ctx) => {
        const input = conversationCtxInput.parse(raw);
        return ports.getConversationContext({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          conversationId: input.conversationId,
          limit: input.limit,
        });
      },
    },
    {
      definition: {
        id: "builtin:summarize_conversation",
        name: "summarize_conversation",
        description: "Build a structured chronological digest of an authorized conversation.",
        version: "1.0.0",
        category: "productivity",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 8_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: conversationCtxInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: {
            conversationId: { type: "string" },
            limit: { type: "integer" },
          },
          required: ["conversationId"],
        },
        expectedImpact: "Read-only synthesis of conversation turns.",
      },
      handler: (raw, ctx) => {
        const input = conversationCtxInput.parse(raw);
        return ports.summarizeConversation({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          conversationId: input.conversationId,
          maxMessages: input.limit,
        });
      },
    },
    {
      definition: {
        id: "builtin:read_workspace_info",
        name: "read_workspace_info",
        description: "Inspect metadata of the currently active workspace.",
        version: "1.0.0",
        category: "productivity",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 5_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: workspaceInfoInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: {},
          required: [],
        },
        expectedImpact: "Read-only inspection of active workspace identity.",
      },
      handler: (_raw, ctx) => {
        return ports.readWorkspaceInfo({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
        });
      },
    },
    {
      definition: {
        id: "builtin:get_project_metadata",
        name: "get_project_metadata",
        description: "Retrieve metadata and counts for an authorized project.",
        version: "1.0.0",
        category: "information_retrieval",
        source: "BUILTIN",
        riskLevel: "LOW",
        executionMode: "SYNC",
        permissionPolicy: "AUTO",
        timeoutMs: 5_000,
        enabled: true,
        sideEffecting: false,
        inputSchema: projectIdInput,
        outputSchema: z.any(),
        inputJsonSchema: {
          type: "object",
          properties: { projectId: { type: "string" } },
          required: ["projectId"],
        },
        expectedImpact: "Read-only metadata retrieval for an authorized project.",
      },
      handler: (raw, ctx) => {
        const input = projectIdInput.parse(raw);
        return ports.getProjectMetadata({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          projectId: input.projectId,
        });
      },
    },
  ];
};
