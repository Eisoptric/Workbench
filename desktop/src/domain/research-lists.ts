import type { Conversation } from "./model.js";
import type { RunLabels, SampleLine } from "./research.js";

/** Match words across the task's visible name and branch, independent of order. */
export function filterTasks(tasks: Conversation[], query: string, prefix: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tasks.filter((task) => {
    const text = [task.title.slice(prefix.length), task.worktree?.branch].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** One row for each loaded sample, in file order. Count trials and human labels in two linear passes. */
export function sampleIndex(lines: SampleLine[], labels: RunLabels | null) {
  const rows = new Map<string, { sampleId: string; errors: number; labeled: number }>();
  for (const line of lines) {
    let row = rows.get(line.sampleId);
    if (!row) {
      row = { sampleId: line.sampleId, errors: 0, labeled: 0 };
      rows.set(line.sampleId, row);
    }
    if (line.error) row.errors++;
  }
  for (const label of Object.values(labels?.labels ?? {})) {
    const row = rows.get(label.sampleId);
    if (row) row.labeled++;
  }
  return [...rows.values()];
}
