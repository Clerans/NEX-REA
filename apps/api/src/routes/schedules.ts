import { Router, type RequestHandler } from "express";
import type { Redis } from "ioredis";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import {
  computeNextRunAt,
  computeScheduleSlotKey,
  parseCronExpression,
  validateTimezone,
  type ScheduleTriggerType,
} from "@nexvision/workflows";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createScheduleSchema = z.object({
  workspaceId: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  targetType: z.enum(["AGENT_RUN", "WORKFLOW"]),
  workflowId: z.string().uuid().optional(),
  agentProfileId: z.string().uuid().optional(),
  taskPrompt: z.string().trim().max(4000).optional(),
  triggerType: z.enum(["ONE_TIME", "DAILY", "WEEKLY", "MONTHLY", "CRON"]),
  cronExpression: z.string().trim().max(120).optional(),
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  maxRetries: z.number().int().min(0).max(5).default(2),
  maxCostPicoUsd: z.string().regex(/^\d+$/).default("250000000000"),
});

const serializeSchedule = (s: {
  id: string;
  workspaceId: string;
  organizationId: string | null;
  createdById: string;
  name: string;
  targetType: string;
  workflowId: string | null;
  agentProfileId: string | null;
  taskPrompt: string | null;
  triggerType: string;
  cronExpression: string | null;
  timezone: string;
  status: string;
  maxRetries: number;
  maxCostPicoUsd: bigint;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  executions?: unknown[];
}) => ({
  ...s,
  maxCostPicoUsd: s.maxCostPicoUsd.toString(),
  nextRunAt: s.nextRunAt?.toISOString() ?? null,
  lastRunAt: s.lastRunAt?.toISOString() ?? null,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

export const triggerScheduleSafely = async (params: {
  readonly prisma: PrismaClient;
  readonly redis: Redis;
  readonly logger: AppLogger;
  readonly scheduleId: string;
  readonly now?: Date;
}): Promise<{ status: string; executionId?: string }> => {
  const { prisma, redis, logger, scheduleId } = params;
  const now = params.now ?? new Date();
  const schedule = await prisma.automationSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule || schedule.status !== "ACTIVE") {
    return { status: "SKIPPED_INACTIVE" };
  }

  const slotKey = computeScheduleSlotKey(schedule.id, now);
  // Distributed Redis slot lock prevents duplicate triggers across workers
  const lockAcquired = await redis.set(`schedule:lock:${slotKey}`, "1", "EX", 120, "NX");
  if (!lockAcquired) {
    return { status: "SKIPPED_DUPLICATE" };
  }

  // Revalidate creator & workspace RBAC at execution time
  try {
    const access = await resolveWorkspaceAccess(prisma, schedule.createdById, schedule.workspaceId);
    const reqPerm = schedule.targetType === "WORKFLOW" ? "workflow:run" : "agent:run";
    assertPermission(access.permissions, reqPerm);

    const exec = await prisma.scheduleExecution.create({
      data: {
        scheduleId: schedule.id,
        workspaceId: schedule.workspaceId,
        slotKey,
        status: "SUCCEEDED",
        completedAt: new Date(),
      },
    });

    const nextRunAt =
      schedule.triggerType === "ONE_TIME"
        ? null
        : computeNextRunAt({
            triggerType: schedule.triggerType as ScheduleTriggerType,
            cronExpression: schedule.cronExpression,
            timezone: schedule.timezone,
            fromDate: now,
          });

    await prisma.automationSchedule.update({
      where: { id: schedule.id },
      data: {
        lastRunAt: now,
        nextRunAt,
        ...(schedule.triggerType === "ONE_TIME" ? { status: "PAUSED" } : {}),
      },
    });

    return { status: "SUCCEEDED", executionId: exec.id };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Schedule permission validation failed";
    logger.warn({ scheduleId, err: msg }, "schedule_execution_denied_or_failed");
    await prisma.scheduleExecution
      .create({
        data: {
          scheduleId: schedule.id,
          workspaceId: schedule.workspaceId,
          slotKey,
          status: "DENIED_POLICY",
          errorMessage: msg,
          completedAt: new Date(),
        },
      })
      .catch(() => {});
    return { status: "DENIED_POLICY" };
  }
};

export const tickDueSchedules = async (
  prisma: PrismaClient,
  redis: Redis,
  logger: AppLogger,
): Promise<number> => {
  const now = new Date();
  const due = await prisma.automationSchedule.findMany({
    where: {
      status: "ACTIVE",
      nextRunAt: { lte: now },
    },
    take: 25,
  });
  let count = 0;
  for (const s of due) {
    await triggerScheduleSafely({ prisma, redis, logger, scheduleId: s.id, now });
    count += 1;
  }
  return count;
};

export const createSchedulesRouter = (params: {
  readonly prisma: PrismaClient;
  readonly redis: Redis;
  readonly authenticate: RequestHandler;
  readonly config: AppConfig;
  readonly logger: AppLogger;
}): Router => {
  const { prisma, redis, authenticate, config, logger } = params;
  const router = Router();
  router.use(authenticate);

  router.get("/schedules", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "schedule:read");

    const schedules = await prisma.automationSchedule.findMany({
      where: { workspaceId: access.workspaceId },
      include: { executions: { orderBy: { triggeredAt: "desc" }, take: 5 } },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ schedules: schedules.map(serializeSchedule) });
  });

  router.post("/schedules", async (req, res) => {
    const input = createScheduleSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "schedule:manage");

    const existingCount = await prisma.automationSchedule.count({
      where: { workspaceId: access.workspaceId },
    });
    if (existingCount >= config.maxSchedulesPerWorkspace) {
      throw appError(
        "RATE_LIMITED",
        `Workspace schedule limit (${config.maxSchedulesPerWorkspace}) reached.`,
        429,
      );
    }

    validateTimezone(input.timezone);
    if (input.triggerType === "CRON") {
      if (!input.cronExpression) {
        throw appError("VALIDATION_ERROR", "cronExpression is required for CRON triggers.", 400);
      }
      parseCronExpression(input.cronExpression);
    }

    const nextRunAt = computeNextRunAt({
      triggerType: input.triggerType,
      cronExpression: input.cronExpression ?? null,
      timezone: input.timezone,
    });

    const created = await prisma.automationSchedule.create({
      data: {
        workspaceId: access.workspaceId,
        organizationId: access.organizationId,
        createdById: req.principal!.userId,
        name: input.name,
        targetType: input.targetType,
        workflowId: input.workflowId ?? null,
        agentProfileId: input.agentProfileId ?? null,
        taskPrompt: input.taskPrompt ?? null,
        triggerType: input.triggerType,
        cronExpression: input.cronExpression ?? null,
        timezone: input.timezone,
        status: "ACTIVE",
        maxRetries: input.maxRetries,
        maxCostPicoUsd: BigInt(input.maxCostPicoUsd),
        nextRunAt,
      },
    });

    res.status(201).json({ schedule: serializeSchedule(created) });
  });

  router.post("/schedules/:id/pause", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const schedule = await prisma.automationSchedule.findUnique({ where: { id } });
    if (!schedule) throw appError("NOT_FOUND", "Schedule not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, schedule.workspaceId);
    assertPermission(access.permissions, "schedule:manage");

    const updated = await prisma.automationSchedule.update({
      where: { id },
      data: { status: "PAUSED" },
    });
    res.status(200).json({ schedule: serializeSchedule(updated) });
  });

  router.post("/schedules/:id/resume", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const schedule = await prisma.automationSchedule.findUnique({ where: { id } });
    if (!schedule) throw appError("NOT_FOUND", "Schedule not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, schedule.workspaceId);
    assertPermission(access.permissions, "schedule:manage");

    const nextRunAt = computeNextRunAt({
      triggerType: schedule.triggerType as ScheduleTriggerType,
      cronExpression: schedule.cronExpression,
      timezone: schedule.timezone,
    });

    const updated = await prisma.automationSchedule.update({
      where: { id },
      data: { status: "ACTIVE", nextRunAt },
    });
    res.status(200).json({ schedule: serializeSchedule(updated) });
  });

  router.post("/schedules/:id/trigger-now", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const schedule = await prisma.automationSchedule.findUnique({ where: { id } });
    if (!schedule) throw appError("NOT_FOUND", "Schedule not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, schedule.workspaceId);
    assertPermission(access.permissions, "schedule:manage");

    const result = await triggerScheduleSafely({ prisma, redis, logger, scheduleId: id });
    res.status(200).json(result);
  });

  router.delete("/schedules/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const schedule = await prisma.automationSchedule.findUnique({ where: { id } });
    if (!schedule) throw appError("NOT_FOUND", "Schedule not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, schedule.workspaceId);
    assertPermission(access.permissions, "schedule:manage");

    await prisma.automationSchedule.delete({ where: { id } });
    res.status(200).json({ deleted: true });
  });

  return router;
};
