import { appError } from "@nexvision/shared";

export type ScheduleTriggerType = "ONE_TIME" | "DAILY" | "WEEKLY" | "MONTHLY" | "CRON";

const CRON_FIELD_BOUNDS: ReadonlyArray<{ name: string; min: number; max: number }> = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "dayOfMonth", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "dayOfWeek", min: 0, max: 6 },
];

const parseCronField = (token: string, min: number, max: number, name: string): Set<number> => {
  const result = new Set<number>();
  for (const part of token.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) throw appError("VALIDATION_ERROR", `Empty cron token in ${name}.`, 400);

    const [rangePart, stepPart] = trimmed.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1 || step > max) {
      throw appError("VALIDATION_ERROR", `Invalid cron step '${stepPart}' in ${name}.`, 400);
    }

    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart!.includes("-")) {
        const [a, b] = rangePart!.split("-").map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a! < min || b! > max || a! > b!) {
          throw appError("VALIDATION_ERROR", `Invalid cron range '${rangePart}' in ${name}.`, 400);
        }
        start = a!;
        end = b!;
      } else {
        const val = Number(rangePart);
        if (!Number.isInteger(val) || val < min || val > max) {
          throw appError("VALIDATION_ERROR", `Invalid cron value '${rangePart}' in ${name}.`, 400);
        }
        start = val;
        end = stepPart ? max : val;
      }
    }

    for (let v = start; v <= end; v += step) {
      result.add(v);
    }
  }
  return result;
};

export interface ParsedCron {
  readonly minutes: Set<number>;
  readonly hours: Set<number>;
  readonly daysOfMonth: Set<number>;
  readonly months: Set<number>;
  readonly daysOfWeek: Set<number>;
}

export const validateTimezone = (timezone: string): void => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw appError("VALIDATION_ERROR", `Invalid IANA timezone '${timezone}'.`, 400);
  }
};

export const parseCronExpression = (expr: string): ParsedCron => {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw appError("VALIDATION_ERROR", "Cron expression must have exactly 5 fields (min hour dom month dow).", 400);
  }
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  return {
    minutes: parseCronField(min, CRON_FIELD_BOUNDS[0]!.min, CRON_FIELD_BOUNDS[0]!.max, "minute"),
    hours: parseCronField(hour, CRON_FIELD_BOUNDS[1]!.min, CRON_FIELD_BOUNDS[1]!.max, "hour"),
    daysOfMonth: parseCronField(dom, CRON_FIELD_BOUNDS[2]!.min, CRON_FIELD_BOUNDS[2]!.max, "dayOfMonth"),
    months: parseCronField(month, CRON_FIELD_BOUNDS[3]!.min, CRON_FIELD_BOUNDS[3]!.max, "month"),
    daysOfWeek: parseCronField(dow, CRON_FIELD_BOUNDS[4]!.min, CRON_FIELD_BOUNDS[4]!.max, "dayOfWeek"),
  };
};

const getZonedParts = (date: Date, timezone: string) => {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    minute: Number(parts.minute ?? 0),
    hour: Number(parts.hour === "24" ? 0 : (parts.hour ?? 0)),
    dayOfMonth: Number(parts.day ?? 1),
    month: Number(parts.month ?? 1),
    dayOfWeek: dowMap[parts.weekday ?? "Sun"] ?? 0,
  };
};

export const computeNextRunAt = (params: {
  readonly triggerType: ScheduleTriggerType;
  readonly cronExpression?: string | null;
  readonly timezone: string;
  readonly fromDate?: Date;
}): Date | null => {
  validateTimezone(params.timezone);
  const from = params.fromDate ? new Date(params.fromDate.getTime()) : new Date();

  if (params.triggerType === "ONE_TIME") {
    return new Date(from.getTime() + 60_000);
  }

  const effectiveCron =
    params.triggerType === "DAILY"
      ? "0 9 * * *"
      : params.triggerType === "WEEKLY"
        ? "0 9 * * 1"
        : params.triggerType === "MONTHLY"
          ? "0 9 1 * *"
          : (params.cronExpression ?? "0 * * * *");

  const parsed = parseCronExpression(effectiveCron);

  // Advance minute-by-minute up to 35 days (50,400 minutes) to find the next zoned match
  const startMinuteMs = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000;
  for (let i = 0; i < 50_400; i++) {
    const candidate = new Date(startMinuteMs + i * 60_000);
    const z = getZonedParts(candidate, params.timezone);
    if (
      parsed.minutes.has(z.minute) &&
      parsed.hours.has(z.hour) &&
      parsed.daysOfMonth.has(z.dayOfMonth) &&
      parsed.months.has(z.month) &&
      parsed.daysOfWeek.has(z.dayOfWeek)
    ) {
      return candidate;
    }
  }
  return null;
};

export const computeScheduleSlotKey = (scheduleId: string, triggerTime: Date): string => {
  const minuteBucket = Math.floor(triggerTime.getTime() / 60_000);
  return `${scheduleId}:${minuteBucket}`;
};
