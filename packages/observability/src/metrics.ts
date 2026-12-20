const FORBIDDEN_UNBOUNDED_LABELS = new Set([
  "userId",
  "user_id",
  "organizationId",
  "organization_id",
  "workspaceId",
  "workspace_id",
  "rawUrl",
  "email",
]);

const DEFAULT_HISTOGRAM_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

export type MetricLabels = Readonly<Record<string, string>>;

interface CounterEntry {
  readonly name: string;
  readonly help: string;
  readonly values: Map<string, { labels: MetricLabels; value: number }>;
}

interface GaugeEntry {
  readonly name: string;
  readonly help: string;
  readonly values: Map<string, { labels: MetricLabels; value: number }>;
}

interface HistogramEntry {
  readonly name: string;
  readonly help: string;
  readonly buckets: readonly number[];
  readonly values: Map<
    string,
    { labels: MetricLabels; count: number; sum: number; bucketCounts: number[] }
  >;
}

const sanitizeLabels = (labels: MetricLabels): MetricLabels => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(labels).sort(([a], [b]) => a.localeCompare(b))) {
    if (FORBIDDEN_UNBOUNDED_LABELS.has(k)) continue;
    out[k] = String(v).slice(0, 80);
  }
  return out;
};

const labelKey = (labels: MetricLabels): string =>
  Object.entries(labels)
    .map(([k, v]) => `${k}=${v}`)
    .join(",");

const formatPrometheusLabels = (labels: MetricLabels): string => {
  const entries = Object.entries(labels);
  if (entries.length === 0) return "";
  return `{${entries.map(([k, v]) => `${k}="${v.replace(/"/g, '\\"')}"`).join(",")}}`;
};

export class MetricsRegistry {
  private readonly counters = new Map<string, CounterEntry>();
  private readonly gauges = new Map<string, GaugeEntry>();
  private readonly histograms = new Map<string, HistogramEntry>();
  private readonly maxSeriesPerMetric = 500;

  public incCounter(name: string, help: string, labels: MetricLabels = {}, delta = 1): void {
    const clean = sanitizeLabels(labels);
    const key = labelKey(clean);
    let entry = this.counters.get(name);
    if (!entry) {
      entry = { name, help, values: new Map() };
      this.counters.set(name, entry);
    }
    const existing = entry.values.get(key);
    if (existing) {
      existing.value += delta;
    } else if (entry.values.size < this.maxSeriesPerMetric) {
      entry.values.set(key, { labels: clean, value: delta });
    }
  }

  public setGauge(name: string, help: string, value: number, labels: MetricLabels = {}): void {
    const clean = sanitizeLabels(labels);
    const key = labelKey(clean);
    let entry = this.gauges.get(name);
    if (!entry) {
      entry = { name, help, values: new Map() };
      this.gauges.set(name, entry);
    }
    if (entry.values.has(key) || entry.values.size < this.maxSeriesPerMetric) {
      entry.values.set(key, { labels: clean, value });
    }
  }

  public observeHistogram(
    name: string,
    help: string,
    value: number,
    labels: MetricLabels = {},
    buckets: readonly number[] = DEFAULT_HISTOGRAM_BUCKETS,
  ): void {
    const clean = sanitizeLabels(labels);
    const key = labelKey(clean);
    let entry = this.histograms.get(name);
    if (!entry) {
      entry = { name, help, buckets, values: new Map() };
      this.histograms.set(name, entry);
    }
    let series = entry.values.get(key);
    if (!series) {
      if (entry.values.size >= this.maxSeriesPerMetric) return;
      series = {
        labels: clean,
        count: 0,
        sum: 0,
        bucketCounts: new Array<number>(entry.buckets.length).fill(0),
      };
      entry.values.set(key, series);
    }
    series.count += 1;
    series.sum += value;
    for (let i = 0; i < entry.buckets.length; i++) {
      if (value <= entry.buckets[i]!) {
        series.bucketCounts[i]! += 1;
      }
    }
  }

  public getCounterTotal(name: string, filter?: (labels: MetricLabels) => boolean): number {
    const entry = this.counters.get(name);
    if (!entry) return 0;
    let total = 0;
    for (const s of entry.values.values()) {
      if (!filter || filter(s.labels)) total += s.value;
    }
    return total;
  }

  public getHistogramPercentileMs(name: string, percentile: number): number | null {
    const entry = this.histograms.get(name);
    if (!entry) return null;
    let totalCount = 0;
    const aggBuckets = new Array<number>(entry.buckets.length).fill(0);
    for (const s of entry.values.values()) {
      totalCount += s.count;
      for (let i = 0; i < entry.buckets.length; i++) {
        aggBuckets[i]! += s.bucketCounts[i]!;
      }
    }
    if (totalCount === 0) return null;
    const target = Math.ceil((percentile / 100) * totalCount);
    for (let i = 0; i < entry.buckets.length; i++) {
      if (aggBuckets[i]! >= target) return entry.buckets[i]!;
    }
    return entry.buckets[entry.buckets.length - 1] ?? null;
  }

  public getSnapshot() {
    return {
      counters: Array.from(this.counters.values()).map((c) => ({
        name: c.name,
        help: c.help,
        series: Array.from(c.values.values()),
      })),
      gauges: Array.from(this.gauges.values()).map((g) => ({
        name: g.name,
        help: g.help,
        series: Array.from(g.values.values()),
      })),
      histograms: Array.from(this.histograms.values()).map((h) => ({
        name: h.name,
        help: h.help,
        series: Array.from(h.values.values()).map((s) => ({
          labels: s.labels,
          count: s.count,
          sum: s.sum,
        })),
      })),
    };
  }

  public formatPrometheusText(): string {
    const lines: string[] = [];
    for (const c of this.counters.values()) {
      lines.push(`# HELP ${c.name} ${c.help}`, `# TYPE ${c.name} counter`);
      for (const s of c.values.values()) {
        lines.push(`${c.name}${formatPrometheusLabels(s.labels)} ${s.value}`);
      }
    }
    for (const g of this.gauges.values()) {
      lines.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`);
      for (const s of g.values.values()) {
        lines.push(`${g.name}${formatPrometheusLabels(s.labels)} ${s.value}`);
      }
    }
    for (const h of this.histograms.values()) {
      lines.push(`# HELP ${h.name} ${h.help}`, `# TYPE ${h.name} histogram`);
      for (const s of h.values.values()) {
        for (let i = 0; i < h.buckets.length; i++) {
          lines.push(
            `${h.name}_bucket${formatPrometheusLabels({ ...s.labels, le: String(h.buckets[i]!) })} ${s.bucketCounts[i]!}`,
          );
        }
        lines.push(`${h.name}_bucket${formatPrometheusLabels({ ...s.labels, le: "+Inf" })} ${s.count}`);
        lines.push(`${h.name}_sum${formatPrometheusLabels(s.labels)} ${s.sum}`);
        lines.push(`${h.name}_count${formatPrometheusLabels(s.labels)} ${s.count}`);
      }
    }
    return `${lines.join("\n")}\n`;
  }
}
