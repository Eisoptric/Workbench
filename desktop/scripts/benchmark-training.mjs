// Run with node desktop/scripts/benchmark-training.mjs. Compare pure chart preparation on
// identical pages, excluding I/O, SVG rendering and event generation. Times are informational.
import assert from "node:assert/strict";
import { plotPoints } from "../src/domain/research.ts";
import { TrainingSeries } from "../src/domain/training-series.ts";

const pages = Array.from({ length: 500 }, (_, page) => ({
  items: Array.from({ length: 200 }, (_, row) => {
    const step = page * 200 + row;
    return { step, values: { loss: Math.sin(step / 50), accuracy: step / 100000 } };
  }),
  next: null,
  end: page + 1,
}));

/** Previous chart preparation for a live refresh of ten pages. */
function historyChart() {
  let events = [];
  for (const page of pages) {
    events = [...events, ...page.items];
    if (page.end % 10) continue;
    const names = [...new Set(events.flatMap((event) => Object.keys(event.values)))];
    const points = events.filter((event) => names[0] in event.values).map((event) => ({ step: event.step, value: event.values[names[0]] }));
    let minimum = Infinity;
    let maximum = -Infinity;
    for (const point of points) {
      minimum = Math.min(minimum, point.value);
      maximum = Math.max(maximum, point.value);
    }
    assert.ok(maximum > minimum);
    assert.equal(plotPoints(points).at(-1).step, events.length - 1);
  }
}

/** The same ten pages per refresh with incremental statistics. */
async function incrementalChart() {
  const series = new TrainingSeries();
  for (let turn = 0; turn < pages.length; turn += 10) {
    await series.read(async (index) => ({ ...pages[index], next: index + 1 }), "live", () => true);
    const curve = series.metrics.get("loss");
    assert.ok(curve.maximum > curve.minimum);
    assert.equal(curve.points().at(-1).step, series.count - 1);
  }
  assert.equal(series.count, 100000);
}

/** Report medians to reduce sensitivity to a single garbage collection. */
for (const prepare of [historyChart, incrementalChart]) {
  const times = [];
  for (let trial = 0; trial < 5; trial++) {
    const start = performance.now();
    await prepare();
    times.push(performance.now() - start);
  }
  console.log(prepare.name, times.sort((a, b) => a - b)[2].toFixed(1), "ms");
}
