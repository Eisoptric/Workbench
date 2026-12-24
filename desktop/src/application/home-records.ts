import type { ResearchService } from "./research.js";
import { isResult, reviewProgress, runHasResults } from "../domain/research.ts";

/** Read independent lists together. A failed review or environment check must not hide the project's records. */
export async function homeRecords(
  service: ResearchService,
  project: string,
  scope?: ReturnType<typeof import("../domain/study-scope.ts").indexStudy>,
) {
  const [questions, hypotheses, history, findings, events, experiments, environment] = await Promise.all([
    scope ? { items: scope.questions } : service.questions(project),
    scope ? { items: scope.hypotheses } : service.hypotheses(project),
    // A paper that was compiled is a run by its record, and no result to look at.
    scope ? { items: scope.runs.filter(isResult) } : service.runs(project).then(({ items }) => ({ items: items.filter(isResult) })),
    scope ? { items: scope.findings } : service.findings(project),
    service.events(project),
    scope ? { items: scope.experiments } : service.experiments(project),
    service.environment(project).catch(() => null),
  ]);
  const last = [...history.items].reverse().find((run) => runHasResults(run.status)) ?? null;
  const review = last
    ? await Promise.all([service.summary(project, last.id), service.labels(project, last.id)])
        .then(([summary, labels]) => reviewProgress(summary, labels))
        .catch(() => null)
    : null;
  return {
    questions: questions.items,
    hypotheses: hypotheses.items,
    runs: history.items,
    findings: findings.items,
    events: events.items,
    experiments: experiments.items,
    environment,
    review,
    lastWithResults: last,
  };
}

/** Clear only the text that was actually submitted. The next question may already be in progress. */
export function afterSubmission(current: string, submitted: string) {
  return current === submitted ? "" : current;
}
