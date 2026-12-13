export interface DependencyProbe {
  readonly name: string;
  readonly critical: boolean;
  readonly check: () => Promise<void>;
}

export interface ProbeResult {
  readonly name: string;
  readonly status: "up" | "down";
  readonly latencyMs: number;
  readonly error?: string;
}

export interface HealthReport {
  readonly status: "ok" | "degraded" | "down";
  readonly timestamp: string;
  readonly uptimeSeconds: number;
  readonly checks: Record<string, ProbeResult>;
}

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, name: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Health check '${name}' timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });

export const runHealthChecks = async (
  probes: readonly DependencyProbe[],
  timeoutMs = 2000,
): Promise<HealthReport> => {
  const checks: Record<string, ProbeResult> = {};
  let anyCriticalDown = false;
  let anyNonCriticalDown = false;

  await Promise.all(
    probes.map(async (probe) => {
      const start = performance.now();
      try {
        await withTimeout(probe.check(), timeoutMs, probe.name);
        checks[probe.name] = {
          name: probe.name,
          status: "up",
          latencyMs: Math.round((performance.now() - start) * 100) / 100,
        };
      } catch (error) {
        if (probe.critical) {
          anyCriticalDown = true;
        } else {
          anyNonCriticalDown = true;
        }
        checks[probe.name] = {
          name: probe.name,
          status: "down",
          latencyMs: Math.round((performance.now() - start) * 100) / 100,
          error: error instanceof Error ? error.message : "Probe failed",
        };
      }
    }),
  );

  const status = anyCriticalDown ? "down" : anyNonCriticalDown ? "degraded" : "ok";
  return {
    status,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    checks,
  };
};
