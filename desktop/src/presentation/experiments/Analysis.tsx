import { useState } from "react";
import { scoreCell, type ExperimentRun, type Finding } from "../../domain/research.js";
import { analysisStatus, intervalText } from "../../domain/audit.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";

/** Human review appends a signed-off estimate, never edits the program or its historical claim. */
export function Analysis({
  run,
  findings,
  approve,
}: {
  run: ExperimentRun;
  findings: Finding[];
  approve: (name: string, note: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const reported = run.analysisCheck?.reported;
  return (
    <section className="rounded-lg bg-card px-4 py-3.5 text-sm wrap-anywhere">
      <h2 className="text-sm font-semibold">{t("Statistical review")}</h2>
      <p className="text-xs text-muted-foreground" title={analysisStatus(run, findings, true)}>
        {analysisStatus(run, findings)} · <code>{run.id}</code>
      </p>
      {run.analysisCheck?.ci && (
        <details className="mt-2" open={run.analysisCheck.state === "mismatch"}>
          <summary>{t("Original estimate and review")}</summary>
          <p className="mt-1 text-xs">
            <span className="text-muted-foreground">{t("Reported mean and interval")}: </span>
            <span className="tabular-nums" title={reported?.some((value) => value !== null) ? reported.map((value) => value ?? "—").join(", ") : undefined}>
              {reported?.some((value) => value !== null)
                ? [scoreCell(reported[0]), intervalText(run.analysisCheck.spec, [reported[1] ?? null, reported[2] ?? null])].join(" · ")
                : t("none")}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">{t("Only the sealed scores were recomputed. Review methods and sampling separately.")}</p>
          {!run.archived && run.sealIntact !== false && (
            <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-3">
              <Field label={t("Reviewer name")} className="flex-[1_1_180px]">
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label={t("Decision and correction reason")} className="flex-[2_1_260px]">
                <Input value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button
                variant="outline"
                disabled={busy || !name.trim() || !note.trim()}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await approve(name, note);
                    setNote("");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t("Confirm recomputed estimate")}
              </Button>
            </div>
          )}
        </details>
      )}
    </section>
  );
}
