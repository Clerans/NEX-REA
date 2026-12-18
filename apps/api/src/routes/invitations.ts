import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { TenancyService } from "../tenancy/tenancyService.js";

const tokenParamSchema = z.object({ token: z.string().trim().min(16).max(256) });

export const createInvitationsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly tenancyService: TenancyService;
}): Router => {
  const { prisma, authenticate, tenancyService } = params;
  const router = Router();

  router.use(authenticate);

  router.get("/invitations/:token", async (req, res) => {
    const { token } = tokenParamSchema.parse(req.params);
    const invitation = await tenancyService.inspectInvitation(token);
    res.status(200).json({ invitation });
  });

  router.post("/invitations/:token/accept", async (req, res) => {
    const { token } = tokenParamSchema.parse(req.params);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: req.principal!.userId },
      select: { id: true, email: true },
    });
    const result = await tenancyService.acceptInvitation({
      rawToken: token,
      userId: user.id,
      userEmail: user.email,
      audit: {
        actorUserId: user.id,
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
      },
    });
    res.status(200).json(result);
  });

  return router;
};
