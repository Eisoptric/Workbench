import { askAssistant } from "../../application/assistant-requests.js";
import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { compilePaper, type BuildTarget } from "../../application/paper.js";
import { when } from "../../application/when.js";
import { nearest, savedAfterInsert, validTexPath } from "../../domain/paper.js";
import { tableFromFigure } from "../../domain/workflow.js";
import { missingCitations, texText } from "../../domain/studio.js";
import { t } from "../../domain/i18n.js";
import { SourceEditor } from "../workspace/SourceEditor.js";
import { PdfView } from "../workspace/PdfView.js";
import { ChevronMark } from "../ui/Icons.js";
import { Button } from "../ui/base/Button.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { classes } from "../ui/base/classes.js";
import { Input } from "../ui/base/Input.js";
import { Field } from "../ui/base/Field.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/base/Menu.js";
import { papersOf, type StudioProps } from "./shared.js";

const service = desktop.research;
const blank = "\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n";
/** A box to tick over the editor, in its bar's smaller type. */
const OPTION = "items-center text-xs *:data-[slot=checkbox]:mt-0";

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
  const figures = props.records.entries.filter((e) => e.kind === "figure");
  const dirty = saved.content !== source;
  const current = built?.path === path && built.source === source;
  function replace(text: string, next: typeof saved) {
    target.current = null;
    setAuto(false);
    setSource(text);
    setSaved(next);
    reset((v) => v + 1);
    setError("");
    setJump(undefined);
  }
  async function load() {
    setBusy(true);
    try {
      const view = await service.readSource(project, path);
      if (view.kind === "file" && latest.current === source) replace(view.content, { path, revision: view.revision, content: view.content });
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
      savedAfterInsert(saved, path),
    );
  }
  /** The numbers of a saved figure as a TeX table, before the end of the document. */
  function insertTable(entry: (typeof figures)[number]) {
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
  }
  return (
    <div className="paper-desk">
      <div className="flex flex-wrap items-end gap-2">
        <Field className="min-w-48 flex-1 @max-[640px]:basis-full" label={t("Project source")}>
          <Input
            className="font-mono text-xs"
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
        {report || figures.length ? (
          <Menu>
            <MenuTrigger render={<Button variant="outline" disabled={busy} />}>
              {t("Insert")}
              <ChevronMark className="size-3.5 rotate-90 text-muted-foreground" />
            </MenuTrigger>
            <MenuContent className="max-w-80">
              {report ? (
                <MenuItem disabled={dirty} onClick={fromReport}>
                  {t("Insert latest report")}
                </MenuItem>
              ) : null}
              {figures.length ? <div className="px-2.5 pt-2 pb-1 text-xs text-muted-foreground">{t("Insert a table from a saved figure")}</div> : null}
              {figures.map((entry) => (
                <MenuItem key={entry.id} title={entry.id} onClick={() => insertTable(entry)}>
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                  <span className="flex-none text-xs text-muted-foreground">{when(entry.createdAt)}</span>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        ) : null}
        {run ? (
          <Button variant="danger" onClick={() => void service.stopRun(project, run).catch((e) => props.notify(String(e)))}>
            {t("Stop")}
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy || !validTexPath(path)} onClick={() => void build(false)}>
          {t("Save")}
        </Button>
        <Button disabled={busy || !validTexPath(path)} onClick={() => void build(true)}>
          {t("Save and compile")}
        </Button>
      </div>
      <div className="paper-panes">
        <section className="flex min-h-0 min-w-0 flex-col">
          <div className="paper-bar">
            <CheckboxField
              className={OPTION}
              disabled={busy}
              checked={engine === "xelatex"}
              onCheckedChange={(on) => {
                setAuto(false);
                setEngine(on ? "xelatex" : "pdflatex");
              }}
            >
              XeLaTeX
            </CheckboxField>
            <CheckboxField className={OPTION} checked={auto} onCheckedChange={setAuto}>
              {t("Auto-save and compile after 2 s")}
            </CheckboxField>
            <span role="status" className="ml-auto text-muted-foreground">
              {busy ? t("Working") : dirty ? t("Not saved") : built && !current ? t("Preview is out of date") : built ? <code>{built.run}</code> : null}
            </span>
          </div>
          <div className="relative flex min-h-0 flex-1 flex-col">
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
            {selection ? (
              <Button
                variant="outline"
                size="small"
                className="absolute right-4 bottom-9 z-10 border-transparent bg-popover shadow-md enabled:hover:bg-popover enabled:hover:text-primary"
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
            ) : null}
          </div>
          {/* Under the source: over it, a key half typed would push the line away from whoever is typing it. */}
          {missing.length ? (
            <p className="flex-none border-t border-border px-3 py-1.5 text-xs text-wait">
              {t("Missing references")} · {missing.join(", ")}
            </p>
          ) : null}
        </section>
        <section className="flex min-h-0 min-w-0 flex-col">
          {/* What went wrong stands where the result would, so the source does not move under whoever is typing it. */}
          {error ? (
            <pre
              role="alert"
              className={classes("flex-none overflow-auto bg-(--off-bg) px-4 py-3 text-xs leading-normal whitespace-pre-wrap", built ? "max-h-[45%]" : "max-h-[75%]")}
            >
              {error}
            </pre>
          ) : null}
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
            <p className="m-auto p-6 text-center text-muted-foreground">{t("The compiled PDF will appear here.")}</p>
          )}
        </section>
      </div>
      <p className="studio-note">
        {t(
          "Requires sh, Python 3 and pdflatex or xelatex. Each build runs a frozen experiment with the network disabled. Only compile trusted sources. Select a line or click a PDF page to navigate.",
        )}
      </p>
    </div>
  );
}
