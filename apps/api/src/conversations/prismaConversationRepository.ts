import { randomUUID } from "node:crypto";
import type {
  BranchRecord,
  ConversationRecord,
  ConversationRepository,
  CreateTurnInput,
  GenerationEventRecord,
  GenerationRecord,
  MessageRecord,
} from "@nexvision/conversations";
import type { ContentBlock, ProviderSlug } from "@nexvision/providers";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

const toConversation = (row: {
  id: string;
  workspaceId: string;
  projectId: string | null;
  createdById: string;
  title: string;
  systemPrompt: string | null;
  activeBranchId: string | null;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}): ConversationRecord => ({ ...row });

const toBranch = (row: {
  id: string;
  conversationId: string;
  name: string;
  headMessageId: string | null;
  parentBranchId: string | null;
  forkFromMessageId: string | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}): BranchRecord => ({ ...row });

const toMessage = (row: {
  id: string;
  conversationId: string;
  branchId: string | null;
  parentId: string | null;
  sequenceNumber: number;
  role: "SYSTEM" | "USER" | "ASSISTANT" | "TOOL";
  status: "PENDING" | "STREAMING" | "COMPLETED" | "STOPPED" | "FAILED";
  contentBlocksJson: unknown;
  textContent: string;
  providerSlug: string | null;
  modelId: string | null;
  finishReason: string | null;
  isEdited: boolean;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}): MessageRecord => ({
  id: row.id,
  conversationId: row.conversationId,
  branchId: row.branchId,
  parentId: row.parentId,
  sequenceNumber: row.sequenceNumber,
  role: row.role,
  status: row.status,
  contentBlocks: Array.isArray(row.contentBlocksJson) ? (row.contentBlocksJson as ContentBlock[]) : [],
  textContent: row.textContent,
  providerSlug: row.providerSlug,
  modelId: row.modelId,
  finishReason: row.finishReason,
  isEdited: row.isEdited,
  createdById: row.createdById,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const toGeneration = (row: {
  id: string;
  workspaceId: string;
  conversationId: string;
  branchId: string | null;
  userMessageId: string;
  assistantMessageId: string;
  requestedById: string;
  idempotencyKey: string;
  status: "QUEUED" | "STREAMING" | "COMPLETED" | "STOPPED" | "FAILED";
  providerSlug: string | null;
  modelId: string | null;
  credentialId: string | null;
  finishReason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}): GenerationRecord => ({ ...row });

export class PrismaConversationRepository implements ConversationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  public async createConversation(input: {
    readonly workspaceId: string;
    readonly projectId?: string | null;
    readonly createdById: string;
    readonly title: string;
    readonly systemPrompt?: string | null;
  }): Promise<{ readonly conversation: ConversationRecord; readonly mainBranch: BranchRecord }> {
    const convId = randomUUID();
    const branchId = randomUUID();

    return this.prisma.$transaction(async (tx) => {
      const conv = await tx.conversation.create({
        data: {
          id: convId,
          workspaceId: input.workspaceId,
          projectId: input.projectId ?? null,
          createdById: input.createdById,
          title: input.title,
          systemPrompt: input.systemPrompt ?? null,
          activeBranchId: branchId,
        },
      });

      const branch = await tx.conversationBranch.create({
        data: {
          id: branchId,
          conversationId: convId,
          name: "main",
          headMessageId: null,
          parentBranchId: null,
          forkFromMessageId: null,
          createdById: input.createdById,
        },
      });

      return { conversation: toConversation(conv), mainBranch: toBranch(branch) };
    });
  }

  public async getConversation(workspaceId: string, conversationId: string): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
    });
    return row ? toConversation(row) : null;
  }

  public async getConversationByIdUnscoped(conversationId: string): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    return row ? toConversation(row) : null;
  }

  public async getGenerationByIdUnscoped(generationId: string): Promise<GenerationRecord | null> {
    const row = await this.prisma.generation.findUnique({ where: { id: generationId } });
    return row ? toGeneration(row) : null;
  }

  public async listConversations(
    workspaceId: string,
    filters?: { readonly projectId?: string; readonly search?: string },
  ): Promise<readonly ConversationRecord[]> {
    const rows = await this.prisma.conversation.findMany({
      where: {
        workspaceId,
        isArchived: false,
        ...(filters?.projectId ? { projectId: filters.projectId } : {}),
        ...(filters?.search?.trim()
          ? { title: { contains: filters.search.trim(), mode: "insensitive" } }
          : {}),
      },
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(toConversation);
  }

  public async listBranches(conversationId: string): Promise<readonly BranchRecord[]> {
    const rows = await this.prisma.conversationBranch.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(toBranch);
  }

  public async getBranch(conversationId: string, branchId: string): Promise<BranchRecord | null> {
    const row = await this.prisma.conversationBranch.findFirst({
      where: { id: branchId, conversationId },
    });
    return row ? toBranch(row) : null;
  }

  public async listMessages(conversationId: string): Promise<readonly MessageRecord[]> {
    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { sequenceNumber: "asc" },
    });
    return rows.map(toMessage);
  }

  public async createBranch(input: {
    readonly conversationId: string;
    readonly name: string;
    readonly headMessageId: string | null;
    readonly parentBranchId: string | null;
    readonly forkFromMessageId: string | null;
    readonly createdById: string;
    readonly setActive?: boolean;
  }): Promise<BranchRecord> {
    return this.prisma.$transaction(async (tx) => {
      const branch = await tx.conversationBranch.create({
        data: {
          conversationId: input.conversationId,
          name: input.name,
          headMessageId: input.headMessageId,
          parentBranchId: input.parentBranchId,
          forkFromMessageId: input.forkFromMessageId,
          createdById: input.createdById,
        },
      });
      if (input.setActive) {
        await tx.conversation.update({
          where: { id: input.conversationId },
          data: { activeBranchId: branch.id },
        });
      }
      return toBranch(branch);
    });
  }

  public async setActiveBranch(conversationId: string, branchId: string): Promise<ConversationRecord> {
    const row = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { activeBranchId: branchId },
    });
    return toConversation(row);
  }

  public async findGenerationByIdempotency(
    workspaceId: string,
    idempotencyKey: string,
  ): Promise<GenerationRecord | null> {
    const row = await this.prisma.generation.findUnique({
      where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey } },
    });
    return row ? toGeneration(row) : null;
  }

  public async getGeneration(workspaceId: string, generationId: string): Promise<GenerationRecord | null> {
    const row = await this.prisma.generation.findFirst({
      where: { id: generationId, workspaceId },
    });
    return row ? toGeneration(row) : null;
  }

  public async createTurnAndGeneration(input: CreateTurnInput): Promise<{
    readonly userMessage: MessageRecord;
    readonly assistantMessage: MessageRecord;
    readonly generation: GenerationRecord;
    readonly deduplicated: boolean;
  }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingGen = await tx.generation.findUnique({
          where: {
            workspaceId_idempotencyKey: {
              workspaceId: input.workspaceId,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (existingGen) {
          const [uMsg, aMsg] = await Promise.all([
            tx.message.findUniqueOrThrow({ where: { id: existingGen.userMessageId } }),
            tx.message.findUniqueOrThrow({ where: { id: existingGen.assistantMessageId } }),
          ]);
          return {
            userMessage: toMessage(uMsg),
            assistantMessage: toMessage(aMsg),
            generation: toGeneration(existingGen),
            deduplicated: true,
          };
        }

        const maxSeq = await tx.message.aggregate({
          where: { conversationId: input.conversationId },
          _max: { sequenceNumber: true },
        });
        let nextSeq = (maxSeq._max.sequenceNumber ?? 0) + 1;

        const userMsg = input.reuseUserMessageId
          ? await tx.message.findUniqueOrThrow({ where: { id: input.reuseUserMessageId } })
          : await tx.message.create({
              data: {
                conversationId: input.conversationId,
                branchId: input.branchId,
                parentId: input.userMessageParentId,
                sequenceNumber: nextSeq++,
                role: "USER",
                status: "COMPLETED",
                contentBlocksJson: input.userContentBlocks as unknown as Prisma.InputJsonValue,
                textContent: input.userTextContent,
                isEdited: input.isEdited ?? false,
                createdById: input.requestedById,
              },
            });

        const assistantMsg = await tx.message.create({
          data: {
            conversationId: input.conversationId,
            branchId: input.branchId,
            parentId: userMsg.id,
            sequenceNumber: nextSeq++,
            role: "ASSISTANT",
            status: "PENDING",
            contentBlocksJson: [],
            textContent: "",
          },
        });

        await tx.conversationBranch.update({
          where: { id: input.branchId },
          data: { headMessageId: assistantMsg.id },
        });

        await tx.conversation.update({
          where: { id: input.conversationId },
          data: { updatedAt: new Date() },
        });

        const gen = await tx.generation.create({
          data: {
            workspaceId: input.workspaceId,
            conversationId: input.conversationId,
            branchId: input.branchId,
            userMessageId: userMsg.id,
            assistantMessageId: assistantMsg.id,
            requestedById: input.requestedById,
            idempotencyKey: input.idempotencyKey,
            status: "QUEUED",
          },
        });

        return {
          userMessage: toMessage(userMsg),
          assistantMessage: toMessage(assistantMsg),
          generation: toGeneration(gen),
          deduplicated: false,
        };
      });
    } catch (err) {
      // Handle race on unique (workspaceId, idempotencyKey)
      if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
        const existingGen = await this.prisma.generation.findUnique({
          where: {
            workspaceId_idempotencyKey: {
              workspaceId: input.workspaceId,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (existingGen) {
          const [uMsg, aMsg] = await Promise.all([
            this.prisma.message.findUniqueOrThrow({ where: { id: existingGen.userMessageId } }),
            this.prisma.message.findUniqueOrThrow({ where: { id: existingGen.assistantMessageId } }),
          ]);
          return {
            userMessage: toMessage(uMsg),
            assistantMessage: toMessage(aMsg),
            generation: toGeneration(existingGen),
            deduplicated: true,
          };
        }
      }
      throw err;
    }
  }

  public async markGenerationStreaming(params: {
    readonly generationId: string;
    readonly assistantMessageId: string;
    readonly providerSlug: ProviderSlug;
    readonly modelId: string;
    readonly credentialId: string;
  }): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.generation.update({
        where: { id: params.generationId },
        data: {
          status: "STREAMING",
          providerSlug: params.providerSlug,
          modelId: params.modelId,
          credentialId: params.credentialId,
          startedAt: new Date(),
        },
      }),
      this.prisma.message.update({
        where: { id: params.assistantMessageId },
        data: {
          status: "STREAMING",
          providerSlug: params.providerSlug,
          modelId: params.modelId,
        },
      }),
    ]);
  }

  public async appendGenerationEvent(params: {
    readonly generationId: string;
    readonly sequence: number;
    readonly eventType: string;
    readonly payload: Record<string, unknown>;
  }): Promise<GenerationEventRecord> {
    const row = await this.prisma.generationEvent.create({
      data: {
        generationId: params.generationId,
        sequence: params.sequence,
        eventType: params.eventType,
        payloadJson: params.payload as Prisma.InputJsonValue,
      },
    });
    return {
      id: row.id,
      generationId: row.generationId,
      sequence: row.sequence,
      eventType: row.eventType,
      payload: row.payloadJson as Record<string, unknown>,
      createdAt: row.createdAt,
    };
  }

  public async listGenerationEvents(
    generationId: string,
    afterSequence = 0,
  ): Promise<readonly GenerationEventRecord[]> {
    const rows = await this.prisma.generationEvent.findMany({
      where: {
        generationId,
        sequence: { gt: afterSequence },
      },
      orderBy: { sequence: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      generationId: row.generationId,
      sequence: row.sequence,
      eventType: row.eventType,
      payload: row.payloadJson as Record<string, unknown>,
      createdAt: row.createdAt,
    }));
  }

  public async finalizeGeneration(params: {
    readonly generationId: string;
    readonly assistantMessageId: string;
    readonly status: "COMPLETED" | "STOPPED" | "FAILED";
    readonly messageStatus: "COMPLETED" | "STOPPED" | "FAILED";
    readonly contentBlocks: readonly ContentBlock[];
    readonly textContent: string;
    readonly providerSlug: string | null;
    readonly modelId: string | null;
    readonly finishReason: string | null;
    readonly errorCode?: string | null;
    readonly errorMessage?: string | null;
  }): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.generation.update({
        where: { id: params.generationId },
        data: {
          status: params.status,
          providerSlug: params.providerSlug,
          modelId: params.modelId,
          finishReason: params.finishReason,
          errorCode: params.errorCode ?? null,
          errorMessage: params.errorMessage ?? null,
          completedAt: new Date(),
        },
      }),
      this.prisma.message.update({
        where: { id: params.assistantMessageId },
        data: {
          status: params.messageStatus,
          contentBlocksJson: params.contentBlocks as unknown as Prisma.InputJsonValue,
          textContent: params.textContent,
          providerSlug: params.providerSlug,
          modelId: params.modelId,
          finishReason: params.finishReason,
        },
      }),
    ]);
  }
}
