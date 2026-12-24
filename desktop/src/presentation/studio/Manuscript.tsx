import { askAssistant } from "../../application/assistant-requests.js";
import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { compilePaper, type BuildTarget } from "../../application/paper.js";
import { nearest, validTexPath } from "../../domain/paper.js";
import { tableFromFigure } from "../../domain/workflow.js";
import { missingCitations, texText } from "../../domain/studio.js";
import { t } from "../../domain/i18n.js";
import { SourceEditor } from "../workspace/SourceEditor.js";
import { PdfView } from "../workspace/PdfView.js";
import { Button } from "../ui/base/Button.js";
import { Input } from "../ui/base/Input.js";
import { Field } from "../ui/base/Field.js";
import { papersOf, type StudioProps } from "./shared.js";

const service = desktop.research;
const blank = "\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n";

/** Save with revision checks and show the last successful PDF while editing. Auto build is per visit and opt-in. */
export function Manuscript(props: StudioProps) {
  const project = props.project.id;
  const target = useRef<BuildTarget | null>(null);
  const [engine, setEngine] = useState<"pdflatex" | "xelatex">("pdflatex");
  const [path, setPath] = useState("paper/main.tex");
  const [selection, selectText] = useState<{ text: string; line: number } | null>(null);
  const [source, setSource] = useState(blank);
  const [saved, setSaved] = useState({ path: "", revision: null as string | null, content: blank });
  const [generation, reset] = useState(0);
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const latest = useRef(source);
  latest.current = source;
  const [run, setRun] = useState("");
  const [error, setError] = useState("");
  const [line, setLine] = useState(1);
  const [jump, setJump] = useState<{ line: number }>();
  const [built, setBuilt] = useState<Awaited<ReturnType<typeof compilePaper>> & { source: string; path: string }>();
  const last = useRef("");
  const papers = papersOf(props.records).map((p) => p.paper);
  const missing = missingCitations(source, papers);
  const report = props.records.entries.filter((e) => e.kind === "report").at(-1);
  const dirty = saved.content !== source;
  const current = built?.path === path && built.source === source;
  function replace(text: string, revision: string | null) {
    target.current = null;
    setAuto(false);
    setSource(text);
    setSaved({ path, revision, content: revision ? text : "" });
    reset((v) => v + 1);
    setError("");
    setJump(undefined);
  }
  async function load() {
    setBusy(true);
    try {
      const view = await service.readSource(project, path);
      if (view.kind === "file" && latest.current === source) replace(view.content, view.revision);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function build(compile: boolean) {
    if (busy || !validTexPath(path)) return;
    const key = path + "\n" + source;
    setBusy(true);
    setError("");
    try {
      let revision = saved.revision;
      if (dirty || path !== saved.path || !saved.revision) {
        const written = await service.writeSource(project, path, source, path === saved.path ? saved.revision : null);
        revision = written.revision;
        setSaved({ path, content: source, revision });
      }
      if (compile) {
        last.current = key;
        const next = await compilePaper(service, project, path, revision!, engine, target, setRun);
        setBuilt({ ...next, path, source });
        await props.refresh();
      }
    } catch (e) {
      setAuto(false);
      setError(String(e));
    } finally {
      setBusy(false);
      setRun("");
    }
  }
  useEffect(() => {
    if (!auto || busy || !validTexPath(path) || last.current === path + "\n" + source) return;
    const timer = setTimeout(() => void build(true), 2000);
    return () => clearTimeout(timer);
  }, [source, path, busy, auto]);
  function fromReport() {
    if (!report) return;
    const references = papers
      .map((p) => "\\bibitem{" + p.key + "} " + texText(p.authors + " " + p.title + " " + p.year + " " + p.doi))
      .join("\n");
    const cjk = /[\u3400-\u9fff]/.test(report.content + references);
    if (cjk) setEngine("xelatex");
    const skeleton = cjk ? blank.replace("{article}", "[fontset=fandol]{ctexart}") : blank;
    replace(
      skeleton.replace(
        "\n\n",
        () =>
          "\n" +
          texText(report.content) +
          "\n" +
          (references ? "\\begin{thebibliography}{99}\n" + references + "\n\\end{thebibliography}\n" : ""),
      ),
      null,
    );
  }
  return (
    <div className="studio-stack">
      <div className="studio-row">
        <Field className="flex-1" label={t("Project source")}>
          <Input
            value={path}
            disabled={busy}
            onChange={(e) => {
              setAuto(false);
              setPath(e.target.value);
            }}
          />
        </Field>
        <Button variant="outline" disabled={busy || dirty || !validTexPath(path)} onClick={() => void load()}>
          {t("Open TeX source")}
        </Button>
        {report ? (
          <Button variant="outline" disabled={busy || dirty} onClick={fromReport}>
            {t("Insert latest report")}
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy || !validTexPath(path)} onClick={() => void build(false)}>
          {t("Save")}
        </Button>
        <Button disabled={busy || !validTexPath(path)} onClick={() => void build(true)}>
          {t("Save and compile")}
        </Button>
        {run ? (
          <Button variant="danger" onClick={() => void service.stopRun(project, run).catch((e) => props.notify(String(e)))}>
            {t("Stop")}
          </Button>
        ) : null}
      </div>
      {props.records.entries.some((e) => e.kind === "figure") && (
        <details>
          <summary>{t("Insert a table from a saved figure")}</summary>
          {props.records.entries
            .filter((e) => e.kind === "figure")
            .map((entry) => (
              <Button
                key={entry.id}
                disabled={busy}
                variant="outline"
                onClick={() => {
                  try {
                    const body = tableFromFigure(entry, props.records.runs);
                    const end = source.lastIndexOf("\\end{document}");
                    if (end < 0) throw Error(t("Missing document end"));
                    setAuto(false);
                    setSource(source.slice(0, end) + "\n" + body + "\n" + source.slice(end));
                    reset((v) => v + 1);
                  } catch (e) {
                    setError(String(e));
                  }
                }}
              >
                {entry.title} · {entry.id}
              </Button>
            ))}
        </details>
      )}
      <p className="studio-note">
        {t(
          "Requires sh, Python 3 and pdflatex or xelatex. Each build runs a frozen experiment with the network disabled. Only compile trusted sources. Select a line or click a PDF page to navigate.",
        )}
      </p>
      <div className="studio-row">
        <label>
          <input
            type="checkbox"
            disabled={busy}
            checked={engine === "xelatex"}
            onChange={(e) => {
              setAuto(false);
              setEngine(e.target.checked ? "xelatex" : "pdflatex");
            }}
          />{" "}
          XeLaTeX
        </label>
        <label>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> {t("Auto-save and compile after 2 s")}
        </label>
        <span role="status">
          {busy ? t("Working") : dirty ? t("Not saved") : built && !current ? t("Preview is out of date") : run || built?.run}
        </span>
        {missing.length ? (
          <span className="text-wait">
            {t("Missing references")} · {missing.join(", ")}
          </span>
        ) : null}
      </div>
      {error ? (
        <pre role="alert" className="max-h-36 overflow-auto whitespace-pre-wrap text-destructive">
          {error}
        </pre>
      ) : null}
      <div className="studio-grid">
        <section className="flex h-[63vh] min-w-0 flex-col overflow-hidden rounded-lg border border-border">
          {selection && (
            <Button
              onClick={() =>
                askAssistant(
                  t("Check this passage against the evidence and draft a reviewer response.") +
                    "\n" +
                    JSON.stringify({ path, ...selection }),
                )
              }
            >
              {t("Ask about passage")}
            </Button>
          )}
          <SourceEditor
            documentKey={String(generation)}
            initialContent={source}
            language="tex"
            onChange={setSource}
            onSave={() => void build(false)}
            onLine={setLine}
            onSelection={selectText}
            jump={jump}
          />
        </section>
        <section className="flex h-[63vh] min-w-0 flex-col overflow-hidden rounded-lg border border-border">
          {built ? (
            <PdfView
              bytes={built.pdf}
              path={built.path}
              page={current ? nearest(built.rows, line)?.[1] : undefined}
              onLocate={(page, y) => {
                const item = nearest(built.rows, y, page);
                if (current && item) setJump({ line: item[0] });
              }}
            />
          ) : (
            <p className="m-auto text-muted-foreground">{t("The compiled PDF will appear here.")}</p>
          )}
        </section>
      </div>
    </div>
  );
}
