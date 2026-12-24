import { useStudy } from "../shell/StudyContext.js";
import { t } from "../../domain/i18n.js";
import { isResult, runStatusLabel, type ExperimentRun } from "../../domain/research.js";
import { Heading, Row } from "../home/Row.js";
import { Button } from "../ui/base/Button.js";
import { Notice } from "../ui/base/Notice.js";
import { ResearchBundle } from "../experiments/ResearchBundle.js";
import { rebuildComparison, notesOf } from "../../domain/workflow.js";
import { runTitle, shortId, type StudioProps } from "./shared.js";
import { runHealth } from "../../domain/study-scope.js";
import { RebuiltSamples } from "./Cycle.js";

/** What about a run should be looked at before the project is passed on. */
function concern(run: ExperimentRun): string {
  if (run.sealIntact === false) return t("Outputs changed after sealing");
  if (run.inputsChanged?.length) return t("Inputs changed");
  if (run.analysisCheck?.state === "mismatch") return t("Reported interval or mean differs");
  return run.status === "completed" ? t("Check execution and seal") : runStatusLabel(run.status);
}

/** Project-wide sharing never implies that filtering the visible question redacts the archive. */
export function Handoff(props: StudioProps) {
  const { scope, navigate, inspect } = useStudy();
  const { runs, versions, entries } = props.records;
  const notes = notesOf(entries);
  const pending = notes.filter(
    (i) => i.type === "issue" && notes.filter((n) => n.type === "response" && n.parent === i.id).at(-1)?.state !== "resolved",
  );
  const reviewed = runs.filter((r) => r.sealIntact === true);
  // An analysis that wrote files alone has no samples to seal.
  const sealed = runs.filter(isResult);
  const flagged = runs.filter((r) => runHealth(r) !== "done" || (isResult(r) && r.sealIntact !== true));
  const comparisons = rebuildComparison(runs, versions);
  return (
    <>
      <Notice tone="wait" className="w-fit text-sm">
        {t("The export includes all questions. Check unpublished work, raw data and permissions before sharing.")}
      </Notice>
      <div className="study-totals mt-7">
        <div>
          <strong>
            {reviewed.length}/{sealed.length}
          </strong>
          {t("Intact seals")}
        </div>
        <div>
          <strong>{pending.length}</strong>
          {t("Unresolved")}
        </div>
        <div>
          <strong>{entries.filter((e) => e.kind === "report").length}</strong>
          {t("Reports")}
        </div>
        <div>
          <strong>{comparisons.filter((c) => c.match === true).length}</strong>
          {t("Identical sample hashes")}
        </div>
      </div>
      <div className="study-actions mt-5">
        <Button variant="outline" onClick={() => props.show("peer")}>
          {t("Review outstanding comments")}
        </Button>
        <Button variant="outline" onClick={() => navigate("Experiments")}>
          {t("Review imported experiments and rebuild")}
        </Button>
      </div>
      {flagged.length ? (
        <>
          <Heading>{t("Needs attention")}</Heading>
          <div className="border-t border-border">
            {flagged.map((r) => (
              <Row key={r.id}>
                <div title={r.id}>
                  {runTitle(props.records, r.id)} <code className="ml-1.5 text-xs text-muted-foreground">{shortId(r.id)}</code>
                </div>
                <span className={"text-xs health-" + (runHealth(r) === "active" ? "active" : "warning")}>{concern(r)}</span>
                {scope.runIds.has(r.id) ? (
                  <button type="button" className="run-evidence w-20 text-right!" onClick={() => inspect({ runId: r.id })}>
                    {t("Evidence")}
                  </button>
                ) : (
                  <span className="w-20" />
                )}
              </Row>
            ))}
          </div>
        </>
      ) : null}
      <Heading>{t("Import and export")}</Heading>
      <div className="setup">
        <ResearchBundle projectId={props.project.id} notify={props.notify} go={props.go} onImported={() => void props.refresh()} />
      </div>
      <Heading>{t("Rebuilt sample files")}</Heading>
      {comparisons.length ? (
        <RebuiltSamples {...props} />
      ) : (
        <p className="text-xs text-muted-foreground">{t("Import an archive and independently rerun a restored version to compare hashes.")}</p>
      )}
    </>
  );
}
