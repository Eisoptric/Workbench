import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import type { ResearchBundleExport, ResearchBundlePreview } from "../../domain/research.js";
import type { Screen } from "../shell/navigation.js";
import { Button } from "../ui/base/Button.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf, type Notify } from "../ui/Parts.js";

/** Portable evidence never restores permissions or starts an imported command, notebook or model. */
export function ResearchBundle(props: { projectId: string; notify: Notify; go: (screen: Screen) => void; onImported: () => void }) {
  const [locks, setLocks] = useState(false);
  const [output, setOutput] = useState("");
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState<ResearchBundlePreview | null>(null);
  const [exported, setExported] = useState<ResearchBundleExport | null>(null);
  const [imported, setImported] = useState(false);
  const [busy, setBusy] = useState(false);
  async function act(action: "export" | "preview" | "import") {
    setBusy(true);
    try {
      if (action === "export") setExported(await desktop.research.exportBundle(props.projectId, output.trim() || undefined, locks));
      else if (action === "preview") setPreview(await desktop.research.previewBundle(props.projectId, input.trim()));
      else if (preview) {
        const result = await desktop.research.importBundle(props.projectId, input.trim(), preview.sha256);
        props.notify(t("Imported {imported} evidence files; reused {reused}. Execution contexts are archived, and no permissions or remote settings were restored.", { imported: result.imported, reused: result.reused }), "good");
        setPreview(null);
        props.onImported();
        setImported(true);
      }
    } catch (error) { props.notify(messageOf(error)); }
    finally { setBusy(false); }
  }
  return (
    <details>
      <summary>{t("Portable project research bundle")}</summary>
      <p className="text-xs text-muted-foreground">{t("Includes this project's research records, raw samples, labels, logs, metrics, inside results, saved source objects and analysis snapshots. Original weights, datasets, scorers and environments remain explicit external dependencies. This is evidence portability, not a promise that training can be reproduced on another machine.")}</p>
      <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-3">
        <Field label={t("Export path in project (optional)")} className="min-w-48 flex-1">
          <Input value={output} placeholder={t("exports/study.workbench.json (generated if empty)")} onChange={(event) => setOutput(event.target.value)} />
        </Field>
        <Button variant="outline" disabled={busy} onClick={() => void act("export")}>
          {t("Export project bundle and reports")}
        </Button>
        <CheckboxField className="w-full text-xs" checked={locks} onCheckedChange={setLocks}>
          {t("Include declared dependency manifests after checking them for credentials (requirements.lock, requirements.txt, uv.lock, poetry.lock)")}
        </CheckboxField>
      </div>
      {exported ? (
        <Notice tone="good" className="mt-3 max-w-[46rem]">
          <div>{t("Saved {path}, {markdown}, and {html}. {files} files; {external} external references; {unavailable} unavailable saved files.", { path: exported.path, markdown: exported.markdownPath, html: exported.htmlPath, files: exported.files, external: exported.external.length, unavailable: exported.unavailable.length })}</div>
          <Button
            variant="ghost"
            size="small"
            className="mt-1 -ml-2.75"
            onClick={() => {
              desktop.research.open(props.projectId, { kind: "file", path: exported.markdownPath });
              props.go("Workspace");
            }}
          >
            {t("Open Markdown report source")}
          </Button>
        </Notice>
      ) : null}
      <div className="mt-5 flex max-w-[46rem] flex-wrap items-end gap-3">
        <Field label={t("Bundle file inside this project")} className="min-w-48 flex-1">
          <Input
            value={input}
            placeholder="incoming/study.workbench.json"
            onChange={(event) => {
              setInput(event.target.value);
              setPreview(null);
            }}
          />
        </Field>
        <Button variant="outline" disabled={busy || !input.trim()} onClick={() => void act("preview")}>
          {t("Validate and preview import")}
        </Button>
        {preview ? (
          <Button disabled={busy} onClick={() => void act("import")}>
            {t("Import evidence without overwriting")}
          </Button>
        ) : null}
      </div>
      {imported ? (
        <Button variant="outline" className="mt-3" onClick={() => props.go("Experiments")}>
          {t("Review imported experiments and rebuild")}
        </Button>
      ) : null}
      {preview ? (
        <div className="mt-3 flex max-w-[46rem] flex-col gap-2 text-xs">
          <p>{t("{files} files; {active} active jobs will become archived interrupted evidence. External dependencies: {external}; unavailable saved evidence: {unavailable}.", { files: preview.files, active: preview.activeRuns, external: preview.external.length, unavailable: preview.unavailable.length })}</p>
          <p>{t("Package SHA-256: {sha}", { sha: preview.sha256 })}</p>
          <Notice tone="wait">{t("Import runs no commands, notebooks or models. Imported versions and inspection contexts are read-only; create a new local version or session to compute. Conflicts are rejected; a fresh project is recommended.")}</Notice>
          <details>
            <summary>{t("External and unavailable dependencies")}</summary>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{JSON.stringify({ external: preview.external, unavailable: preview.unavailable }, null, 2).slice(0, 50_000)}</pre>
          </details>
        </div>
      ) : null}
    </details>
  );
}
