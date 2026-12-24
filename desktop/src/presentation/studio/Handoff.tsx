import { useStudy } from "../shell/StudyContext.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { ResearchBundle } from "../experiments/ResearchBundle.js";
import { rebuildComparison, notesOf } from "../../domain/workflow.js";
import { type StudioProps } from "./shared.js";
import { runHealth } from "../../domain/study-scope.js";

/** Project-wide sharing never implies that filtering the visible question redacts the archive. */
export function Handoff(props: StudioProps) {
  const { scope, navigate, inspect } = useStudy();
  const { runs, versions, entries } = props.records;
  const notes = notesOf(entries);
  const pending = notes.filter(
    (i) => i.type === "issue" && notes.filter((n) => n.type === "response" && n.parent === i.id).at(-1)?.state !== "resolved",
  );
  const reviewed = runs.filter((r) => r.sealIntact === true);
  const flagged = runs.filter((r) => runHealth(r) !== "done" || r.sealIntact !== true);
  const comparisons = rebuildComparison(runs, versions);
  return (
    <div className="studio-stack">
      <h2 className="study-heading">{t("Project handoff")}</h2>
      <p className="study-note">
        {t("The export includes all questions. Check unpublished work, raw data and permissions before sharing.")}
      </p>
      <div className="study-totals">
        <div>
          <strong>
            {reviewed.length}/{runs.length}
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
      {flagged.map((r) => (
        <div key={r.id}>
          {r.id} · {r.status}{" "}
          {scope.runIds.has(r.id) && (
            <button className="scope-link" onClick={() => inspect({ runId: r.id })}>
              {t("Evidence")}
            </button>
          )}
        </div>
      ))}
      <div className="study-actions">
        <Button onClick={() => props.show("peer")}>{t("Review outstanding comments")}</Button>
        <Button variant="outline" onClick={() => navigate("Experiments")}>
          {t("Review imported experiments and rebuild")}
        </Button>
      </div>
      <ResearchBundle projectId={props.project.id} notify={props.notify} go={props.go} onImported={() => void props.refresh()} />
      <h2>{t("Rebuilt sample files")}</h2>
      {comparisons.length === 0 && <p>{t("Import an archive and independently rerun a restored version to compare hashes.")}</p>}
      {comparisons.map((c) => (
        <div className="study-note" key={c.source + c.run}>
          {c.source} → {c.run}
          <br />
          <strong>{c.match === null ? t("Not comparable") : c.match ? t("Identical sample hashes") : t("Different sample hashes")}</strong>
        </div>
      ))}
    </div>
  );
}
