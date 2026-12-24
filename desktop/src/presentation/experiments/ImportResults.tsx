import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import type { ResearchImportPreview, ResearchImportRequest } from "../../domain/research.js";
import { Button } from "../ui/base/Button.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf, type Notify } from "../ui/Parts.js";

/** Brings a completed study in without requiring a question, hypothesis or a change to its training code. */
export function ImportResults(props: { projectId: string; onImported: (experiment: string) => void; notify: Notify }) {
  const [path, setPath] = useState("");
  const [format, setFormat] = useState("auto");
  const [identity, setIdentity] = useState("sampleId");
  const [input, setInput] = useState("input");
  const [output, setOutput] = useState("output");
  const [scores, setScores] = useState("");
  const [preview, setPreview] = useState<ResearchImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const request: ResearchImportRequest = { path, ...(format === "auto" ? {} : { format: format as ResearchImportRequest["format"] }), columns: { sampleId: identity, input, output }, scoreColumns: scores.split(",").map((name) => name.trim()).filter(Boolean) };
  const changed = (set: (value: string) => void) => (value: string) => { set(value); setPreview(null); };

  async function act(importing: boolean) {
    setBusy(true);
    try {
      if (importing && preview) {
        const made = await desktop.research.importResults(props.projectId, { ...request, expectedSha256: preview.provenance.sha256 });
        setPreview(null);
        props.onImported(made.experiment.id);
        props.notify(t("Imported. The original file was left unchanged; unstated provenance remains unknown."), "good");
      } else setPreview(await desktop.research.previewImport(props.projectId, request));
    } catch (error) { props.notify(messageOf(error)); }
    finally { setBusy(false); }
  }

  return (
    <details>
      <summary>{t("Import existing results")}</summary>
      <p className="text-xs text-muted-foreground">{t("Read a file inside this project. No hypothesis or training-code change is required. Unknown model, environment and evaluation settings stay unknown.")}</p>
      <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-3">
        <Field label={t("Project file")} className="min-w-48 flex-1">
          <Input value={path} placeholder="results/old.jsonl" onChange={(event) => changed(setPath)(event.target.value)} />
        </Field>
        <Choice
          label={t("Format")}
          className="w-48"
          value={format}
          options={[
            { value: "auto", label: t("From extension") },
            ...["jsonl", "json", "csv", "tsv", "trainer"].map((value) => ({ value, label: value === "trainer" ? t("Trainer state JSON") : value.toUpperCase() })),
          ]}
          onChange={changed(setFormat)}
        />
      </div>
      {format !== "trainer" ? (
        <div className="mt-3 grid max-w-[46rem] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] items-end gap-3">
          <Field label={t("Stable ID column")}>
            <Input value={identity} onChange={(event) => changed(setIdentity)(event.target.value)} />
          </Field>
          <Field label={t("Input column")}>
            <Input value={input} onChange={(event) => changed(setInput)(event.target.value)} />
          </Field>
          <Field label={t("Output column")}>
            <Input value={output} onChange={(event) => changed(setOutput)(event.target.value)} />
          </Field>
          <Field label={t("Numeric score columns (comma separated)")} className="col-span-full">
            <Input value={scores} placeholder="accuracy, loss" onChange={(event) => changed(setScores)(event.target.value)} />
          </Field>
        </div>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button variant="outline" disabled={busy || !path.trim()} onClick={() => void act(false)}>
          {t("Preview")}
        </Button>
        {preview ? (
          <Button disabled={busy} onClick={() => void act(true)}>
            {t("Import as new records")}
          </Button>
        ) : null}
      </div>
      {preview ? (
        <div className="mt-3 text-xs">
          <p>
            {t("{samples} samples; {metrics} training events. Source SHA-256:", { samples: preview.samples, metrics: preview.metrics })}{" "}
            <code className="break-all">{preview.provenance.sha256}</code>.
          </p>
          {preview.provenance.identity === "row_number" ? (
            <Notice tone="wait" className="mt-2">{t("Some IDs come from row positions. They do not establish identity across files.")}</Notice>
          ) : null}
          {preview.preview.length ? <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap">{JSON.stringify(preview.preview, null, 2)}</pre> : null}
        </div>
      ) : null}
    </details>
  );
}
