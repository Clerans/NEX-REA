import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { buildSandboxedPreviewHtml, validateArtifactPayload, type ArtifactKind } from "@nexvision/artifacts";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import { assertPermission, resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });
const versionParamsSchema = z.object({
  id: z.string().uuid(),
  versionNumber: z.coerce.number().int().positive(),
});

const artifactKindSchema = z.enum(["HTML", "REACT", "MARKDOWN", "CODE", "DATA"]);

const createArtifactSchema = z.object({
  kind: artifactKindSchema,
  title: z.string().trim().min(1).max(200),
  content: z.string().min(1),
  language: z.string().trim().max(64).optional(),
  projectId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
  messageId: z.string().uuid().optional(),
  changeSummary: z.string().trim().max(240).optional(),
});

const createVersionSchema = z.object({
  content: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  language: z.string().trim().max(64).optional(),
  changeSummary: z.string().trim().max(240).optional(),
});

export const createArtifactsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
}): Router => {
  const { prisma, authenticate } = params;
  const router = Router();

  router.use(authenticate);

  router.get(
    "/workspaces/:workspaceId/artifacts",
    requireWorkspacePermission(prisma, "artifact:read"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const conversationId =
        typeof req.query.conversationId === "string" && z.string().uuid().safeParse(req.query.conversationId).success
          ? req.query.conversationId
          : undefined;
      const projectId =
        typeof req.query.projectId === "string" && z.string().uuid().safeParse(req.query.projectId).success
          ? req.query.projectId
          : undefined;

      const artifacts = await prisma.artifact.findMany({
        where: {
          workspaceId,
          ...(conversationId ? { conversationId } : {}),
          ...(projectId ? { projectId } : {}),
        },
        include: {
          versions: {
            orderBy: { versionNumber: "desc" },
            take: 1,
          },
        },
        orderBy: { updatedAt: "desc" },
      });

      res.status(200).json({ artifacts });
    },
  );

  router.post(
    "/workspaces/:workspaceId/artifacts",
    requireWorkspacePermission(prisma, "artifact:write"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const userId = req.principal!.userId;
      const input = createArtifactSchema.parse(req.body);

      validateArtifactPayload({
        kind: input.kind as ArtifactKind,
        title: input.title,
        content: input.content,
        language: input.language ?? null,
      });

      if (input.projectId) {
        const proj = await resolveProjectAccess(prisma, userId, input.projectId);
        if (proj.project.workspaceId !== workspaceId || !proj.canWrite) {
          throw appError("FORBIDDEN", "Cannot create artifact inside this project.", 403);
        }
      }

      if (input.conversationId) {
        const conv = await prisma.conversation.findUnique({ where: { id: input.conversationId } });
        if (!conv || conv.workspaceId !== workspaceId) {
          throw appError("FORBIDDEN", "Conversation does not belong to this workspace.", 403);
        }
      }

      const created = await prisma.$transaction(async (tx) => {
        const artifact = await tx.artifact.create({
          data: {
            workspaceId,
            projectId: input.projectId ?? null,
            conversationId: input.conversationId ?? null,
            messageId: input.messageId ?? null,
            createdById: userId,
            kind: input.kind,
            title: input.title,
            language: input.language ?? null,
            latestVersionNumber: 1,
          },
        });

        const version = await tx.artifactVersion.create({
          data: {
            artifactId: artifact.id,
            versionNumber: 1,
            content: input.content,
            language: input.language ?? null,
            changeSummary: input.changeSummary ?? "Initial version",
            createdById: userId,
          },
        });

        return { artifact, version };
      });

      const sandbox = buildSandboxedPreviewHtml({
        kind: created.artifact.kind as ArtifactKind,
        title: created.artifact.title,
        content: created.version.content,
        language: created.version.language,
      });

      res.status(201).json({
        artifact: created.artifact,
        versions: [created.version],
        sandbox,
      });
    },
  );

  router.get("/artifacts/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const artifact = await prisma.artifact.findUnique({
      where: { id },
      include: {
        versions: { orderBy: { versionNumber: "desc" } },
      },
    });
    if (!artifact) {
      throw appError("NOT_FOUND", "Artifact not found.", 404);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, artifact.workspaceId);
    assertPermission(access.permissions, "artifact:read");

    const requestedVersion = Number(req.query.version);
    const selected =
      Number.isInteger(requestedVersion) && requestedVersion > 0
        ? artifact.versions.find((v) => v.versionNumber === requestedVersion) ?? artifact.versions[0]
        : artifact.versions[0];

    const sandbox = selected
      ? buildSandboxedPreviewHtml({
          kind: artifact.kind as ArtifactKind,
          title: artifact.title,
          content: selected.content,
          language: selected.language ?? artifact.language,
        })
      : null;

    res.status(200).json({ artifact, versions: artifact.versions, sandbox });
  });

  router.post("/artifacts/:id/versions", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const existing = await prisma.artifact.findUnique({ where: { id } });
    if (!existing) {
      throw appError("NOT_FOUND", "Artifact not found.", 404);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, existing.workspaceId);
    assertPermission(access.permissions, "artifact:write");

    const input = createVersionSchema.parse(req.body);
    const title = input.title ?? existing.title;
    const language = input.language ?? existing.language;

    validateArtifactPayload({
      kind: existing.kind as ArtifactKind,
      title,
      content: input.content,
      language,
    });

    const result = await prisma.$transaction(async (tx) => {
      const latest = await tx.artifactVersion.findFirst({
        where: { artifactId: id },
        orderBy: { versionNumber: "desc" },
      });
      const nextVersion = (latest?.versionNumber ?? existing.latestVersionNumber) + 1;

      const version = await tx.artifactVersion.create({
        data: {
          artifactId: id,
          versionNumber: nextVersion,
          content: input.content,
          language,
          changeSummary: input.changeSummary ?? `Version ${nextVersion}`,
          createdById: req.principal!.userId,
        },
      });

      const artifact = await tx.artifact.update({
        where: { id },
        data: {
          title,
          language,
          latestVersionNumber: nextVersion,
        },
      });

      const versions = await tx.artifactVersion.findMany({
        where: { artifactId: id },
        orderBy: { versionNumber: "desc" },
      });

      return { artifact, version, versions };
    });

    const sandbox = buildSandboxedPreviewHtml({
      kind: result.artifact.kind as ArtifactKind,
      title: result.artifact.title,
      content: result.version.content,
      language: result.version.language ?? result.artifact.language,
    });

    res.status(201).json({ ...result, sandbox });
  });

  router.get("/artifacts/:id/versions/:versionNumber/preview", async (req, res) => {
    const { id, versionNumber } = versionParamsSchema.parse(req.params);
    const artifact = await prisma.artifact.findUnique({ where: { id } });
    if (!artifact) {
      throw appError("NOT_FOUND", "Artifact not found.", 404);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, artifact.workspaceId);
    assertPermission(access.permissions, "artifact:read");

    const version = await prisma.artifactVersion.findUnique({
      where: { artifactId_versionNumber: { artifactId: id, versionNumber } },
    });
    if (!version) {
      throw appError("NOT_FOUND", "Artifact version not found.", 404);
    }

    const sandbox = buildSandboxedPreviewHtml({
      kind: artifact.kind as ArtifactKind,
      title: artifact.title,
      content: version.content,
      language: version.language ?? artifact.language,
    });

    res.setHeader(
      "Content-Security-Policy",
      `${sandbox.csp}; sandbox allow-scripts; frame-ancestors 'self'`,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.status(200).send(sandbox.html);
  });

  router.delete("/artifacts/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const artifact = await prisma.artifact.findUnique({ where: { id } });
    if (!artifact) {
      throw appError("NOT_FOUND", "Artifact not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, artifact.workspaceId);
    assertPermission(access.permissions, "artifact:write");
    if (
      artifact.createdById !== req.principal!.userId &&
      access.workspaceType !== "PERSONAL" &&
      access.roleKey !== "OWNER" &&
      access.roleKey !== "ADMIN"
    ) {
      throw appError("FORBIDDEN", "Only the creator or workspace admin can delete this artifact.", 403);
    }

    await prisma.artifact.delete({ where: { id } });
    res.status(204).send();
  });

  return router;
};
