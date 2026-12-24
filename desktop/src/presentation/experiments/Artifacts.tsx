import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import type { ArtifactContent, ResearchArtifact } from "../../domain/research.js";
import { artifactsInContext } from "../../domain/research.js";
import type { Screen } from "../shell/navigation.js";
import { Button } from "../ui/base/Button.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { messageOf, type Notify } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";
import { FormattedOutput } from "../FormattedOutput.js";
import { PdfView } from "../workspace/PdfView.js";

/** What each kind of output is called. */
const KIND_LABELS: Record<ResearchArtifact["kind"], string> = { json: t("Analysis JSON"), figure: "PNG / JPEG / WebP", notebook: t("Notebook snapshot"), document: t("Document (PDF, Markdown, text)"), reference: t("External or large-file reference") };

/** Analysis outputs from scripts and notebooks are kept beside their sources, without executing previews. */
export function Artifacts(props: { projectId: string; runId?: string; inspectionId?: string; notify: Notify; go: (screen: Screen) => void }) {
  const { value, refresh } = useRecords(() => desktop.research.artifacts(props.projectId), props.notify);
  const [path, setPath] = useState("");
  const [kind, setKind] = useState<ResearchArtifact["kind"]>("json");
  const [uri, setUri] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ResearchArtifact | null>(null);
  const [content, setContent] = useState<ArtifactContent | null>(null);
  const [all, setAll] = useState(false);
  const items = artifactsInContext(value?.items ?? [], props.runId, props.inspectionId, all);
  async function register(manifest: boolean) {
    setBusy(true);
    try {
      if (manifest && props.runId) await desktop.research.importArtifactManifest(props.projectId, props.runId);
      else await desktop.research.registerArtifact(props.projectId, { kind, ...(path ? { path } : {}), ...(uri ? { uri } : {}), ...(props.runId ? { runId: props.runId } : {}), ...(props.inspectionId ? { inspectionId: props.inspectionId } : {}) });
      await refresh(); props.notify(t("Analysis outputs recorded. Original files were left unchanged."), "good");
    } catch (error) { props.notify(messageOf(error)); }
    finally { setBusy(false); }
  }
  async function preview(item: ResearchArtifact) {
    setBusy(true); setSelected(item); setContent(null);
    try { if (item.packaged) setContent(await desktop.research.artifactContent(props.projectId, item.id)); }
    catch (error) { props.notify(messageOf(error)); }
    finally { setBusy(false); }
  }
  let shown = "";
  let pdf: Uint8Array | null = null;
  if (content && selected?.kind !== "figure") {
    const bytes = Uint8Array.from(atob(content.data), (character) => character.charCodeAt(0));
    if (content.mime === "application/pdf") pdf = bytes;
    else shown = new TextDecoder().decode(bytes).slice(0, 100_000);
  }
  return (
    <details>
      <summary>
        {t("Analysis outputs")} <small className="ml-1.5 font-normal text-muted-foreground">{items.length}</small>
      </summary>
      <p className="mt-1.5 text-xs text-muted-foreground">{t("Keep figures, JSON from TransformerLens/NNsight/SAELens, notebooks, or documents (a PDF, a model card, a paper) with a content hash. Snapshots are limited to 16 MiB; large activation stores and weights remain references. Previews do not run code or HTML.")}</p>
      <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-3">
        <Choice
          label={t("Output kind")}
          className="flex-[1_1_180px]"
          value={kind}
          options={(Object.keys(KIND_LABELS) as ResearchArtifact["kind"][]).map((value) => ({ value, label: KIND_LABELS[value] }))}
          onChange={(value) => setKind(value as ResearchArtifact["kind"])}
        />
        <Field label={t("Project file")} className="flex-[2_1_220px]">
          <Input value={path} placeholder="analysis/results.json" onChange={(event) => setPath(event.target.value)} />
        </Field>
        {kind === "reference" ? (
          <Field label={t("External URI instead of a file")} className="flex-[2_1_220px]">
            <Input value={uri} placeholder="s3://bucket/activations" onChange={(event) => setUri(event.target.value)} />
          </Field>
        ) : null}
        <Button variant="outline" disabled={busy || (!path && !uri)} onClick={() => void register(false)}>
          {t("Keep output")}
        </Button>
        {props.runId ? (
          <Button variant="outline" disabled={busy} onClick={() => void register(true)}>
            {t("Import run artifact manifest")}
          </Button>
        ) : null}
      </div>
      {props.runId || props.inspectionId ? (
        <div className="mt-4">
          <Choice
            label={t("Browse outputs")}
            className="w-60"
            value={all ? "all" : "context"}
            options={[
              { value: "context", label: t("This run or session") },
              { value: "all", label: t("All project outputs") },
            ]}
            onChange={(value) => {
              setAll(value === "all");
              setSelected(null);
              setContent(null);
            }}
          />
          {all ? <p className="mt-1 text-xs text-muted-foreground">{t("New outputs are still linked to the current run or session.")}</p> : null}
        </div>
      ) : null}
      {items.length ? (
        <div className="mt-2 flex flex-col gap-0.5">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={busy}
              aria-pressed={selected?.id === item.id}
              className={classes("-mx-2.5 flex cursor-pointer flex-wrap items-baseline gap-x-3 rounded-sm px-2.5 py-1.5 text-left text-sm hover:bg-muted", selected?.id === item.id && CHOSEN_ROW)}
              onClick={() => void preview(item)}
            >
              <span className="font-medium">{item.title}</span>
              <span className="text-xs text-muted-foreground">{KIND_LABELS[item.kind] ?? item.kind}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">{t("None yet")}</p>
      )}
      {selected ? (
        <section className="mt-3 flex flex-col items-start gap-2 rounded-lg bg-card p-4">
          <div>
            <h3 className="text-sm font-semibold">{selected.title}</h3>
            <p className="text-xs break-all text-muted-foreground">
              {selected.sourcePath || selected.uri} · SHA-256 {selected.sha256 || t("not supplied")} · {selected.hashVerified ? t("verified at registration") : t("external contents unverified")}
            </p>
          </div>
          {!selected.packaged ? <Notice tone="wait">{t("Reference only. Its data has not been copied or downloaded.")}</Notice> : null}
          {content?.sourceChanged ? <Notice tone="wait">{t("The original source changed or is unavailable. This preview is the saved snapshot.")}</Notice> : null}
          {content && content.sourceChanged === null ? <Notice>{t("Copied from the remote host. Its source there is not compared again.")}</Notice> : null}
          {content && selected.kind === "figure" ? <img className="max-h-96 max-w-full object-contain" alt={selected.title} src={`data:${content.mime};base64,${content.data}`} /> : null}
          {pdf && selected.kind === "document" ? (
            <div className="flex h-96 min-h-0 w-full flex-col overflow-hidden rounded-md border border-border">
              <PdfView path={selected.title} bytes={pdf} />
            </div>
          ) : null}
          {shown && content?.mime === "text/markdown" ? (
            <div className="max-h-96 w-full overflow-auto text-sm">
              <FormattedOutput text={shown} />
            </div>
          ) : shown ? (
            <pre className="max-h-80 w-full overflow-auto text-xs whitespace-pre-wrap">{shown}</pre>
          ) : null}
          {content && selected.kind !== "figure" ? <p className="text-xs text-muted-foreground">{t("Text preview shows at most 100,000 characters; the saved snapshot keeps all bytes.")}</p> : null}
          {selected.kind === "notebook" && selected.sourcePath && selected.sourceScope === "project" ? (
            <Button
              variant="outline"
              onClick={() => {
                desktop.research.open(props.projectId, { kind: "file", path: selected.sourcePath! });
                props.go("Workspace");
              }}
            >
              {t("Open original notebook in Workspace")}
            </Button>
          ) : null}
        </section>
      ) : null}
    </details>
  );
}
