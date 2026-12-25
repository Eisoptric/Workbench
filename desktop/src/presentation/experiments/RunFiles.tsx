import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { bytesText, outputView, type RunFile } from "../../domain/research.js";
import { Loading, Rows } from "../data/Rows.js";
import { FormattedOutput } from "../FormattedOutput.js";
import { Button } from "../ui/base/Button.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf, type Notify } from "../ui/Parts.js";
import { DocumentView } from "../workspace/DocumentView.js";

const service = desktop.research;
const MUTED = "text-xs text-muted-foreground";
/** What the program printed, listed before its files. */
const PRINTED = { stdout: t("What it printed"), stderr: t("Errors it printed") } as const;
type Chosen = { stream: keyof typeof PRINTED } | { file: RunFile };

/** Text as it is, in a box that scrolls. */
function Plain(props: { text: string; label: string }) {
  return <pre className="max-h-96 w-full overflow-auto text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" aria-label={props.label}>{props.text}</pre>;
}

/** One file, or what was printed, read once it is chosen. */
function Shown(props: { projectId: string; runId: string; chosen: Chosen }) {
  const { projectId, runId, chosen } = props;
  const [text, setText] = useState<{ text: string; note?: string } | null>(null);
  const [document, setDocument] = useState<{ mime: string; data: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stream = "stream" in chosen ? chosen.stream : null;
  const path = "file" in chosen ? chosen.file.path : "";
  const view = stream ? "text" : outputView(path);

  useEffect(() => {
    let wanted = true;
    const load = async () => {
      if (stream) {
        const { text } = await service.log(projectId, runId, stream);
        if (wanted) setText({ text, note: text ? undefined : t("Nothing.") });
      } else if (view === "picture" || view === "paper") {
        const found = await service.runFile(projectId, runId, path);
        if (wanted) setDocument(found);
      } else if (view !== "table") {
        const found = await service.runFileText(projectId, runId, path);
        const note = found.binary ? t("This is not text, so it is not shown here. Save it to open it elsewhere.") : found.truncated ? t("The first {size} of {whole}.", { size: bytesText(256 * 1024), whole: bytesText(found.size) }) : undefined;
        if (wanted) setText({ text: found.text ?? "", note });
      }
    };
    load().catch((error: unknown) => { if (wanted) setProblem(messageOf(error)); });
    return () => { wanted = false; };
  }, [projectId, runId, stream, path, view]);

  if (problem) return <Notice tone="bad">{problem}</Notice>;
  if (view === "table") {
    return <div className="max-h-[32rem] w-full min-w-0 overflow-auto px-2.5"><Rows path={path} version={`${runId} ${path}`} read={(cursor) => service.runTable(projectId, runId, path, cursor)} reading={t("Reading the first rows…")} problem={(message) => <Notice tone="bad">{message}</Notice>} /></div>;
  }
  if (document) {
    return <div className={classes("flex min-h-0 w-full flex-col overflow-hidden rounded-md border border-border", document.mime === "application/pdf" ? "h-[32rem]" : "max-h-[32rem]")}><DocumentView path={path} mime={document.mime} data={document.data} /></div>;
  }
  if (!text) return <Loading>{t("Loading…")}</Loading>;
  return (
    <>
      {text.text ? view === "markdown" ? <div className="max-h-96 w-full overflow-auto text-sm"><FormattedOutput text={text.text} /></div> : <Plain text={text.text} label={stream ? PRINTED[stream] : path} /> : null}
      {text.note ? <p className={MUTED}>{text.note}</p> : null}
    </>
  );
}

/** What a run's program wrote and printed: its files, and the one that is open beside them. They are read where they lie and never changed. */
export function RunFiles(props: { projectId: string; runId: string; asked: boolean; onClose: () => void; notify: Notify }) {
  const { projectId, runId, asked, notify } = props;
  const [list, setList] = useState<{ files: RunFile[]; truncated: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, choose] = useState<Chosen | null>(null);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const ready = Boolean(problem || (list && chosen));
  // It opens under the list of runs, which may be long. Files that nobody asked for leave the page where it is.
  useEffect(() => { if (ready && asked) box.current?.scrollIntoView({ block: "nearest" }); }, [ready, asked]);

  useEffect(() => {
    let wanted = true;
    service.runFiles(projectId, runId)
      .then((found) => {
        if (!wanted) return;
        const files = found.files.filter((file) => !file.link);
        setList({ ...found, files });
        const first = files.find((file) => file.here !== false);
        choose(first ? { file: first } : { stream: "stdout" });
      })
      .catch((error: unknown) => { if (wanted) setProblem(messageOf(error)); });
    return () => { wanted = false; };
  }, [projectId, runId]);

  /** Saves a file as the window saves any: into the Downloads folder, where the app says that it is. */
  async function save(path: string) {
    setSaving(true);
    try {
      const { data, mime } = await service.runFile(projectId, runId, path);
      const address = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (character) => character.charCodeAt(0))], { type: mime }));
      const link = window.document.createElement("a");
      link.href = address;
      link.download = path.split("/").at(-1) ?? path;
      link.click();
      setTimeout(() => URL.revokeObjectURL(address), 10_000);
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setSaving(false);
    }
  }

  if (problem || !list || !chosen) return <div ref={box} className="mt-3">{problem ? <Notice tone="bad">{problem}</Notice> : <Loading>{t("Loading…")}</Loading>}</div>;
  const open = "file" in chosen ? chosen.file.path : chosen.stream;
  const entry = (key: string, target: Chosen, name: string, detail: string) => (
    <button
      type="button"
      key={key}
      aria-pressed={open === key}
      title={name}
      className={classes("flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-sm px-2 py-1 text-left text-xs focus-visible:-outline-offset-2", open === key ? CHOSEN_ROW : "hover:bg-muted")}
      onClick={() => choose(target)}
    >
      <span className={classes("min-w-0 flex-1 truncate", "file" in target && "font-mono")}>{name}</span>
      <span className="flex-none text-muted-foreground tabular-nums">{detail}</span>
    </button>
  );
  return (
    <div ref={box} className="@container mt-3 rounded-lg bg-card p-4" role="region" aria-label={t("Files of the run")}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="min-w-0 truncate text-xs font-medium">{t("Files of the run")} <code className="font-normal text-muted-foreground" title={runId}>{runId.slice(-8)}</code></h3>
        <Button variant="ghost" size="small" className="flex-none text-muted-foreground" onClick={props.onClose}>{t("Close")}</Button>
      </div>
      <div className="flex flex-col gap-4 @min-[640px]:flex-row">
        <div className="flex max-h-56 min-w-0 flex-none flex-col gap-px overflow-auto @min-[640px]:max-h-[32rem] @min-[640px]:w-60">
          {(["stdout", "stderr"] as const).map((stream) => entry(stream, { stream }, PRINTED[stream], ""))}
          {list.files.map((file) => entry(file.path, { file }, file.path, file.here === false ? t("not here") : bytesText(file.size)))}
          {list.files.length ? null : <p className={classes(MUTED, "px-2 pt-2")}>{t("The program wrote no files of its own.")}</p>}
          {list.truncated ? <p className={classes(MUTED, "px-2 pt-2")}>{t("There are more files than are listed here.")}</p> : null}
        </div>
        <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
          <Shown key={open} projectId={projectId} runId={runId} chosen={chosen} />
          {"file" in chosen ? (
            <Button variant="outline" size="small" disabled={saving} onClick={() => void save(chosen.file.path)}>
              {saving ? t("Saving…") : t("Save to Downloads")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
