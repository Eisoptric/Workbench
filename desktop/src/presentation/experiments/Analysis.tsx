import { useState } from "react";
import type { ExperimentRun, Finding } from "../../domain/research.js";
import { analysisStatus } from "../../domain/audit.js";
import { t } from "../../domain/i18n.js";
import { Input } from "../ui/base/Input.js";
import { Button } from "../ui/base/Button.js";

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
  return (
    <div className="my-3 rounded-md border border-border p-3 text-sm wrap-anywhere">
      <strong>{t("Statistical review")}</strong> · <code>{run.id}</code> · {analysisStatus(run, findings)}
      {run.analysisCheck?.ci && (
        <details open={run.analysisCheck.state === "mismatch"}>
          <summary>{t("Original estimate and review")}</summary>
          <p>
            {t("Reported mean and interval")} · {JSON.stringify(run.analysisCheck.reported)}
          </p>
          <p>{t("Only the sealed scores were recomputed. Review methods and sampling separately.")}</p>
          {!run.archived && run.sealIntact !== false && (
            <div className="my-2 flex flex-wrap gap-2">
              <Input placeholder={t("Reviewer name")} value={name} onChange={(e) => setName(e.target.value)} />
              <Input placeholder={t("Decision and correction reason")} value={note} onChange={(e) => setNote(e.target.value)} />
              <Button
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
    </div>
  );
}
