import type { TrainingMetric, TrainingMetricsPage } from "./research.js";

type Point = { step: number; value: number; index: number };

/** Round numbers for an axis, about `count` steps of them: the first is not above `low`, the last not below `high`. */
export function axisTicks(low: number, high: number, count = 4): number[] {
  // A range that twelve digits cannot show is only rounding: the axis is then the one of the value itself.
  const size = Math.max(Math.abs(low), Math.abs(high));
  const rough = (high - low > size * 1e-9 ? high - low : size || 1) / count;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = unit * ([1, 2, 2.5, 5].find((times) => unit * times >= rough) ?? 10);
  const first = Math.floor(low / step);
  const last = Math.max(Math.ceil(high / step), first + 1);
  // Twelve digits: a multiple of a step such as 0.2 is not left as 0.6000000000000001.
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}

/** Keep both extremes of each consecutive bucket in source order. Doubling the bucket size
 * merges old buckets without rereading events. The endpoints stay visible even in a flat series. */
export class MetricSeries {
  minimum = Infinity;
  maximum = -Infinity;
  first = Infinity;
  last = -Infinity;
  private width = 1;
  private count = 0;
  private buckets: { low: Point; high: Point }[] = [];
  private start?: Point;
  private end?: Point;

  append(step: number, value: number) {
    this.minimum = Math.min(this.minimum, value);
    this.maximum = Math.max(this.maximum, value);
    this.first = Math.min(this.first, step);
    this.last = Math.max(this.last, step);
    const point = { step, value, index: this.count++ };
    this.start ??= point;
    this.end = point;
    if (point.index === this.width * 998) {
      this.width *= 2;
      const previous = this.buckets;
      this.buckets = [];
      for (const bucket of previous) {
        this.include(bucket.low);
        this.include(bucket.high);
      }
    }
    this.include(point);
  }

  private include(point: Point) {
    const index = Math.floor(point.index / this.width);
    const bucket = this.buckets[index] ??= { low: point, high: point };
    if (point.value < bucket.low.value) bucket.low = point;
    if (point.value > bucket.high.value) bucket.high = point;
  }

  /** At most 1,998 points, independent of the duration of training. */
  points() {
    const points: Point[] = [];
    const add = (point: Point) => {
      if (points.at(-1) !== point) points.push(point);
    };
    if (this.start) add(this.start);
    for (const { low, high } of this.buckets) {
      add(low.index <= high.index ? low : high);
      add(low.index <= high.index ? high : low);
    }
    if (this.end) add(this.end);
    return points;
  }
}

/** One cursor for initial, live, final and manual reads. A final read queues behind any live
 * read already in flight, and drains the remaining whole lines even after a large burst. */
export class TrainingSeries {
  readonly metrics = new Map<string, MetricSeries>();
  count = 0;
  next: number | null = null;
  private end = 0;
  private pending?: Promise<void>;

  private append(event: TrainingMetric) {
    this.count++;
    for (const [name, value] of Object.entries(event.values)) {
      let series = this.metrics.get(name);
      if (!series) {
        series = new MetricSeries();
        this.metrics.set(name, series);
      }
      series.append(event.step, value);
    }
  }

  async read(load: (cursor: number) => Promise<TrainingMetricsPage>, mode: "page" | "live" | "finish", current: () => boolean) {
    if (this.pending) {
      if (mode !== "finish") return this.pending;
      await this.pending.catch(() => {});
      if (!current()) return;
    }
    const limit = mode === "finish" ? Infinity : mode === "live" ? 10 : 1;
    const drain = async () => {
      for (let page = 0; page < limit && current(); page++) {
        const result = await load(this.end);
        if (!current()) return;
        for (const event of result.items) this.append(event);
        this.next = result.next;
        this.end = result.end;
        if (result.next === null) break;
      }
    };
    this.pending = drain().finally(() => { this.pending = undefined; });
    await this.pending;
  }
}
