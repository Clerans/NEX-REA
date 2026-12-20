export type AlertSeverity = "INFO" | "WARNING" | "CRITICAL";
export type AlertState = "FIRING" | "RESOLVED";

export interface AlertRule {
  readonly id: string;
  readonly name: string;
  readonly severity: AlertSeverity;
  readonly service: string;
  readonly threshold: number;
  readonly cooldownMs: number;
  readonly evaluate: () => Promise<{ readonly triggered: boolean; readonly observedValue: number }>;
}

export interface AlertRecord {
  readonly id: string;
  readonly ruleId: string;
  readonly name: string;
  readonly severity: AlertSeverity;
  readonly service: string;
  readonly state: AlertState;
  readonly observedValue: number;
  readonly threshold: number;
  readonly firstDetectedAt: string;
  readonly lastDetectedAt: string;
  readonly resolvedAt?: string;
}

export interface AlertNotificationAdapter {
  notify(alert: AlertRecord): Promise<void>;
}

export const noopAlertNotificationAdapter: AlertNotificationAdapter = {
  async notify() {
    // Explicit no-op when no external Slack/PagerDuty/email webhook is configured
  },
};

export class AlertEngine {
  private readonly activeByRule = new Map<string, AlertRecord>();
  private readonly history: AlertRecord[] = [];
  private readonly lastNotifiedAt = new Map<string, number>();

  constructor(
    private readonly rules: readonly AlertRule[],
    private readonly notifier: AlertNotificationAdapter = noopAlertNotificationAdapter,
  ) {}

  public async evaluateAll(nowMs = Date.now()): Promise<readonly AlertRecord[]> {
    const nowIso = new Date(nowMs).toISOString();

    for (const rule of this.rules) {
      const { triggered, observedValue } = await rule.evaluate();
      const existing = this.activeByRule.get(rule.id);

      if (triggered) {
        const record: AlertRecord = existing
          ? { ...existing, observedValue, lastDetectedAt: nowIso }
          : {
              id: `${rule.id}-${nowMs}`,
              ruleId: rule.id,
              name: rule.name,
              severity: rule.severity,
              service: rule.service,
              state: "FIRING",
              observedValue,
              threshold: rule.threshold,
              firstDetectedAt: nowIso,
              lastDetectedAt: nowIso,
            };
        this.activeByRule.set(rule.id, record);

        const lastSent = this.lastNotifiedAt.get(rule.id) ?? 0;
        if (!existing || nowMs - lastSent >= rule.cooldownMs) {
          this.lastNotifiedAt.set(rule.id, nowMs);
          await this.notifier.notify(record).catch(() => undefined);
        }
      } else if (existing) {
        const resolved: AlertRecord = {
          ...existing,
          state: "RESOLVED",
          observedValue,
          lastDetectedAt: nowIso,
          resolvedAt: nowIso,
        };
        this.activeByRule.delete(rule.id);
        this.history.unshift(resolved);
        if (this.history.length > 200) this.history.pop();
        await this.notifier.notify(resolved).catch(() => undefined);
      }
    }

    return Array.from(this.activeByRule.values());
  }

  public getAlerts() {
    return {
      active: Array.from(this.activeByRule.values()),
      resolvedHistory: this.history,
    };
  }
}
