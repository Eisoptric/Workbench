import { Fragment, useEffect, useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { cellOf, cellText, dataFileState, distinctText, isReadable, overlapLeftOut, overlapText, parseColumns, rowColumns, sideName, spanText, testReadSummary, testReadText, usesHelper, type DataFile, type DataOverlap, type DataPage, type DataProfile, type DataRowItem } from "../../domain/data.js";
import { t } from "../../domain/i18n.js";
import { bytesText, isRunActive, runStatusLabel, type RunStatus } from "../../domain/research.js";
import { Heading } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { useStudy } from "../shell/StudyContext.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { ChevronMark } from "../ui/Icons.js";
import { Empty, messageOf, Page, Tabs } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";

const service = desktop.research;
const VIEWS = ["Rows", "Profile", "Reads"] as const;
type View = (typeof VIEWS)[number];
/** Each view's name, as it is shown. */
const VIEW_LABELS: Record<View, string> = { Rows: t("Rows"), Profile: t("Profile"), Reads: t("Reads") };
/** What a column holds, in a word. */
const KIND_LABELS: Record<string, string> = { number: t("number"), text: t("text"), other: t("other"), mixed: t("mixed"), empty: t("empty") };
const MUTED = "text-xs text-muted-foreground";
/** A file's state by the color its word has: a gray dot when there is nothing to look at. A block, so that it stands level in its cell. */
const STATE_MARKS = { neutral: "health-none flex!", wait: "health-wait flex!", bad: "health-warning flex!" } as const;
/** What a row is opened with. Its row is marked while it is open, so the words are ink and do not wear what a chosen value in a table does. */
const OPENER = "aria-pressed:m-0! aria-pressed:bg-transparent! aria-pressed:p-0! aria-pressed:text-foreground!";
const LEAD = t("What your experiments read: which files, as frozen and as they are now, who used them, and what is in them.");

/** A table like the list of runs: its rows reach a little past their words, so that these keep the page's edge. */
function Sheet(props: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className="-mx-2.5 overflow-x-auto">
      <table className={classes("study-table text-left!", props.className)} aria-label={props.label}>
        {props.children}
      </table>
    </div>
  );
}

/** Something slow under way, said where the answer will be. */
function Loading(props: { children: ReactNode }) {
  return <p role="status" className={MUTED}>{props.children}</p>;
}

/** What a read could not do. When it needs the project's Python, it offers the way there. */
function Problem(props: { message: string; file?: DataFile; go: ScreenProps["go"] }) {
  const needsPython = props.file && usesHelper(props.file.format) && /Environment/.test(props.message);
  return (
    <>
      <Notice tone="bad" className="max-w-[46rem]">{props.message}</Notice>
      {needsPython ? (
        <Button variant="outline" className="mt-3" onClick={() => props.go("Environment")}>
          {t("Open Environment")}
        </Button>
      ) : null}
    </>
  );
}

/** The input data: every file an experiment named, then one file's rows and columns, and what two files share. */
export function Data(props: ScreenProps) {
  const { scope } = useStudy();
  const projectId = props.project.id;
  const { value } = useRecords(
    async () => {
      try {
        return { list: await service.dataList(projectId), problem: null };
      } catch (error) {
        return { list: null, problem: messageOf(error) };
      }
    },
    props.notify,
  );
  const [chosen, setChosen] = useState<string | null>(null);
  // Under a question, only what its own experiments, versions and runs did with a file counts.
  const files = (value?.list?.items ?? []).flatMap((item) => {
    if (!scope.questionId) return [item];
    const runs = item.runs.filter((run) => scope.runIds.has(run.id));
    const experiments = item.experiments.filter((draft) => scope.experimentIds.has(draft.id));
    const frozenBy = item.frozenBy.filter((version) => scope.versionIds.has(version.versionId));
    if (!runs.length && !experiments.length && !frozenBy.length) return [];
    const frozen = frozenBy.at(-1) ?? null;
    return [{ ...item, runs, experiments, frozenBy, frozen, changed: frozen?.versionId === item.frozen?.versionId ? item.changed : null, testReads: runs.filter((run) => run.testRead).length }];
  });
  const file = files.find((item) => item.path === chosen) ?? null;

  if (!value) {
    return (
      <Page title={t("Data")} lead={LEAD}>
        <div className="mt-6">
          <Loading>{t("Reading the data files. A large file is hashed once when it changes, which can take a while.")}</Loading>
        </div>
      </Page>
    );
  }
  if (value.problem) {
    return (
      <Page title={t("Data")} lead={LEAD}>
        <Notice tone="bad" className="mt-6 max-w-[46rem]">{value.problem}</Notice>
      </Page>
    );
  }
  if (!files.length) {
    return (
      <Page title={t("Data")} lead={LEAD}>
        <Empty inPage title={t("No data inputs yet")} action={<Button variant="outline" onClick={() => props.go("Experiments")}>{t("Experiments")}</Button>}>
          {t("Name a file under an experiment's data inputs, and it is listed here with who used it. Files you never name are not known here.")}
        </Empty>
      </Page>
    );
  }

  return (
    <Page title={t("Data")} lead={LEAD}>
      <section className="min-w-0" data-tour="data-files">
        <Heading>{t("Files named as data")}</Heading>
        <Sheet label={t("Data files")}>
          <thead>
            <tr>
              <th scope="col">{t("File")}</th>
              <th scope="col" className="text-right">{t("Size")}</th>
              <th scope="col">{t("State")}</th>
              <th scope="col" className="text-right">{t("Experiments")}</th>
              <th scope="col" className="text-right">{t("Runs")}</th>
              <th scope="col">{t("Read as test")}</th>
            </tr>
          </thead>
          <tbody>
            {files.map((item) => {
              const state = dataFileState(item);
              const open = item.path === chosen;
              const read = testReadSummary(item);
              return (
                <tr key={item.path} data-selected={open || undefined}>
                  <td className="min-w-40 whitespace-normal!">
                    <button type="button" className={classes("run-link font-mono! text-xs!", OPENER)} aria-pressed={open} onClick={() => setChosen(open ? null : item.path)}>
                      {item.path}
                    </button>
                  </td>
                  <td className="text-right">{bytesText(item.size)}</td>
                  <td>
                    <span className={STATE_MARKS[state.tone]} title={item.problem ?? undefined}>{state.label}</span>
                  </td>
                  <td className="text-right">{item.experiments.length}</td>
                  <td className="text-right">{item.runs.length}</td>
                  <td>{read ? <span className={STATE_MARKS[item.testReads > 0 ? "wait" : "neutral"]}>{read}</span> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </Sheet>
        {value.list?.filesCapped ? (
          <Notice tone="wait" className="mt-4 max-w-[46rem]">{t("A declared folder holds more files than are listed here. Name its parts to see them.")}</Notice>
        ) : null}
        <p className={classes(MUTED, "mt-3")}>{t("Only files an experiment names are known here: a program can read a file it never names. “Read as test” counts runs whose version declared a test split, or whose file's name looks like one, which is not proof.")}</p>
      </section>
      {file ? <FileDetail key={file.path} projectId={projectId} file={file} go={props.go} /> : null}
      <OverlapCheck projectId={projectId} files={files} go={props.go} />
    </Page>
  );
}

/** One file: its rows, its columns, and the runs that read it. */
function FileDetail(props: { projectId: string; file: DataFile; go: ScreenProps["go"] }) {
  const { file } = props;
  const [view, setView] = useState<View>("Rows");
  const [split, setSplit] = useState("");
  const readable = isReadable(file);
  return (
    <section className="mt-11 min-w-0 border-t border-border pt-7" data-tour="data-rows">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 className="min-w-0 font-mono text-base font-medium [overflow-wrap:anywhere]">{file.path}</h2>
        <Tabs label={t("What to read")} tabs={VIEWS} labels={VIEW_LABELS} current={view} onChoose={setView} />
      </div>
      {file.problem ? <Notice tone="bad" className="max-w-[46rem]">{file.problem}</Notice> : null}
      {!file.problem && !file.exists ? (
        <Notice tone="bad" className="max-w-[46rem]">{t("This file is not in the project's folder now.")}{file.frozen ? ` ${t("A version froze it, so a run of that version will refuse to start.")}` : ""}</Notice>
      ) : null}
      {file.exists && !file.problem && file.format === "other" && view !== "Reads" ? (
        <Notice className="max-w-[46rem]">{t("The app reads .jsonl, .json arrays, .csv and .tsv itself, and .parquet, .arrow and Hugging Face dataset folders through the project's Python. This file is none of these.")}</Notice>
      ) : null}
      {view === "Rows" && readable ? <RowsView key={split} projectId={props.projectId} file={file} split={split} onSplit={setSplit} go={props.go} /> : null}
      {view === "Profile" && readable ? <ProfileView key={split} projectId={props.projectId} file={file} split={split} onSplit={setSplit} go={props.go} /> : null}
      {view === "Reads" ? <ReadsView file={file} /> : null}
    </section>
  );
}

/** Which split of a dataset folder to read, when it has more than one. */
function SplitChoice(props: { splits: string[]; current: string | null; onSplit: (split: string) => void }) {
  if (props.splits.length < 2) return null;
  return <Choice label={t("Split")} className="mb-3 w-44" value={props.current ?? ""} options={props.splits.map((split) => ({ value: split, label: split }))} onChange={props.onSplit} />;
}

/** A file's rows, a page at a time. Whatever is in them is shown as plain text. */
function RowsView(props: { projectId: string; file: DataFile; split: string; onSplit: (split: string) => void; go: ScreenProps["go"] }) {
  const [page, setPage] = useState<DataPage | null>(null);
  const [items, setItems] = useState<DataRowItem[]>([]);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const { projectId, file, split } = props;

  // A slow first page for a file no longer chosen is dropped.
  useEffect(() => {
    let wanted = true;
    service.dataPreview(projectId, file.path, 0, split || undefined)
      .then((first) => {
        if (!wanted) return;
        setPage(first);
        setItems(first.items);
      })
      .catch((error: unknown) => { if (wanted) setProblem(messageOf(error)); })
      .finally(() => { if (wanted) setBusy(false); });
    return () => { wanted = false; };
  }, [projectId, file.path, file.modifiedAt, split]);

  async function more() {
    if (page?.next === null || page?.next === undefined) return;
    setBusy(true);
    try {
      const next = await service.dataPreview(projectId, file.path, page.next, split || undefined);
      setPage(next);
      setItems((held) => [...held, ...next.items]);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  if (problem) return <Problem message={problem} file={file} go={props.go} />;
  if (!page) return <Loading>{usesHelper(file.format) ? t("Asking the project's Python to open it…") : t("Reading the first rows…")}</Loading>;
  const columns = rowColumns({ columns: page.columns, items });
  return (
    <>
      <SplitChoice splits={page.splits} current={page.split} onSplit={props.onSplit} />
      {items.length ? (
        <Sheet label={t("Rows of {path}", { path: file.path })} className="[&_td]:align-baseline">
          <thead>
            <tr>
              <th scope="col" className="w-px">{t("Row")}</th>
              {columns.map((column) => (
                <th scope="col" key={column}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => {
              const whole = open === index;
              return (
                <Fragment key={item.offset}>
                  <tr data-selected={whole || undefined}>
                    <td className="text-right!">
                      {/* The number and not the arrow stands on the row's line. */}
                      <button type="button" className={classes("flex w-full items-center justify-between gap-1 text-muted-foreground no-underline! hover:text-foreground", OPENER)} aria-pressed={whole} aria-label={t("Show row {row} whole", { row: index + 1 })} onClick={() => setOpen(whole ? null : index)}>
                        <ChevronMark className={classes("size-3.5 transition-transform duration-150", whole && "rotate-90")} />
                        <span className="self-baseline">{index + 1}</span>
                      </button>
                    </td>
                    {item.problem ? (
                      <td colSpan={Math.max(columns.length, 1)} className="whitespace-normal! text-muted-foreground">
                        <span className="health-wait mr-2">{t("Left out")}</span>
                        {item.problem}
                      </td>
                    ) : (
                      columns.map((column) => (
                        <td key={column} className="min-w-24 whitespace-pre-wrap!">{cellText(cellOf(item.row, column))}</td>
                      ))
                    )}
                  </tr>
                  {/* Whole, right under the row it belongs to. */}
                  {whole ? (
                    <tr className="[&>td]:bg-transparent!">
                      <td colSpan={columns.length + 1} className="whitespace-normal!">
                        <pre className="max-h-80 overflow-auto rounded-lg bg-card px-4 py-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" aria-label={t("Row {row}, whole", { row: index + 1 })}>{item.problem ? `${item.problem}\n\n${item.raw ?? ""}` : JSON.stringify(item.row, null, 2)}</pre>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </Sheet>
      ) : (
        <p className={MUTED}>{t("This file has no rows.")}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {page.next !== null ? (
          <Button variant="outline" size="small" disabled={busy} onClick={() => void more()}>
            {busy ? t("Reading…") : t("More rows")}
          </Button>
        ) : null}
        <span className={MUTED}>{page.next === null ? t("{count} shown, the end of the file.", { count: items.length.toLocaleString("en-US") }) : t("{count} shown.", { count: items.length.toLocaleString("en-US") })} {page.note}</span>
      </div>
    </>
  );
}

/** What a file's columns hold, read through once and remembered until it changes. */
function ProfileView(props: { projectId: string; file: DataFile; split: string; onSplit: (split: string) => void; go: ScreenProps["go"] }) {
  const [profile, setProfile] = useState<DataProfile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { projectId, file, split } = props;

  useEffect(() => {
    let wanted = true;
    service.dataProfile(projectId, file.path, split || undefined)
      .then((answer) => { if (wanted) setProfile(answer); })
      .catch((error: unknown) => { if (wanted) setProblem(messageOf(error)); });
    return () => { wanted = false; };
  }, [projectId, file.path, file.modifiedAt, split]);

  if (problem) return <Problem message={problem} file={file} go={props.go} />;
  if (!profile) return <Loading>{t("Reading the whole file, which takes as long as its size says. The answer is kept until it changes.")}</Loading>;
  const leftOut = [profile.malformed ? t("{count} malformed", { count: profile.malformed.toLocaleString("en-US") }) : "", profile.tooLong ? t("{count} too long", { count: profile.tooLong.toLocaleString("en-US") }) : ""].filter(Boolean).join(", ");
  return (
    <>
      <SplitChoice splits={profile.splits} current={profile.split} onSplit={props.onSplit} />
      <p className="mb-1 text-sm">
        {profile.columnsCapped ? t("{rows} rows, {columns} columns described, and more not.", { rows: profile.rows.toLocaleString("en-US"), columns: profile.columns.length }) : t("{rows} rows, {columns} columns.", { rows: profile.rows.toLocaleString("en-US"), columns: profile.columns.length })}
        {leftOut ? <span className={MUTED}> {t("Left out: {parts}.", { parts: leftOut })}</span> : null}
      </p>
      <Sheet label={t("Columns of {path}", { path: file.path })} className="[&_td]:align-baseline">
        <thead>
          <tr>
            <th scope="col">{t("Column")}</th>
            <th scope="col">{t("Holds")}</th>
            <th scope="col" className="text-right">{t("Missing")}</th>
            <th scope="col" className="text-right">{t("Different")}</th>
            <th scope="col">{t("Range")}</th>
            <th scope="col">{t("Most common")}</th>
          </tr>
        </thead>
        <tbody>
          {profile.columns.map((column) => (
            <tr key={column.name}>
              <td className="font-mono text-xs">{column.name}</td>
              <td>{KIND_LABELS[column.kind] ?? column.kind}</td>
              <td className="text-right">{column.missing.toLocaleString("en-US")}</td>
              <td className="text-right">{distinctText(column)}</td>
              <td className="whitespace-normal!">{spanText(column)}</td>
              <td className="whitespace-pre-wrap!">
                {column.common.map((common, index) => (
                  <div key={index}>
                    {cellText(common.value, 60)} <span className="text-muted-foreground">({common.count.toLocaleString("en-US")})</span>
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </Sheet>
      <p className={classes(MUTED, "mt-3")}>{profile.note}{profile.columns.some((column) => column.distinctCapped) ? ` ${t("Where the count of different values is “at least”, the most common are among those seen before the limit.")}` : ""}</p>
    </>
  );
}

/** How a run that read a file is marked: as it is in the list of runs, by what its status alone says. */
function runMark(status: RunStatus): string {
  return status === "completed" ? "health-done" : isRunActive(status) ? "health-active" : "health-warning";
}

/** Which runs read a file, and when: how a person checks how often test data was touched. */
function ReadsView(props: { file: DataFile }) {
  const { file } = props;
  const titleOf = (id: string | undefined) => file.experiments.find((experiment) => experiment.id === id)?.title;
  return (
    <>
      <p className={classes(MUTED, "mb-1")} title={file.frozen ? `${whenFull(file.frozen.frozenAt)} · ${file.frozen.sha256}` : undefined}>
        {file.frozen ? t("Frozen last by version {number} of {experiment} on {when}, SHA-256 {sha}…", { number: file.frozen.number, experiment: titleOf(file.frozen.experimentId) || t("its experiment"), when: when(file.frozen.frozenAt), sha: file.frozen.sha256.slice(0, 16) }) : t("No version has frozen this file.")}
        {file.looksLikeTest ? ` ${t("Its name looks like a test split, which is not proof.")}` : ""}
      </p>
      {file.runs.length ? (
        <Sheet label={t("Runs that read {path}", { path: file.path })}>
          <thead>
            <tr>
              <th scope="col">{t("Run")}</th>
              <th scope="col">{t("Status")}</th>
              <th scope="col">{t("When")}</th>
              <th scope="col">{t("Is it test data?")}</th>
            </tr>
          </thead>
          <tbody>
            {file.runs.map((run) => (
              <tr key={run.id}>
                <td className="whitespace-normal!" title={run.id}>
                  {titleOf(run.experimentId)} <code className="text-xs text-muted-foreground">{run.id.slice(-8)}</code>
                </td>
                <td>
                  <span className={classes(runMark(run.status as RunStatus), "flex!")}>{runStatusLabel(run.status as RunStatus) ?? run.status}</span>
                </td>
                <td title={whenFull(run.at)}>{when(run.at)}</td>
                <td className="whitespace-normal!">{testReadText(run)}</td>
              </tr>
            ))}
          </tbody>
        </Sheet>
      ) : (
        <p className={MUTED}>{t("No run has read this file.")}</p>
      )}
      {file.experiments.length ? <p className={classes(MUTED, "mt-3")}>{t("Named by {experiments}.", { experiments: file.experiments.map((experiment) => experiment.title || experiment.id).join(", ") })}</p> : null}
    </>
  );
}

/** Counts the rows two files share, to find leakage between splits. */
function OverlapCheck(props: { projectId: string; files: DataFile[]; go: ScreenProps["go"] }) {
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [columns, setColumns] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<DataOverlap | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const options = props.files.filter(isReadable).map((file) => ({ value: file.path, label: file.path }));

  async function run() {
    setBusy(true);
    setProblem(null);
    setAnswer(null);
    try {
      setAnswer(await service.dataOverlap(props.projectId, left, right, parseColumns(columns)));
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  const leftOut = answer ? overlapLeftOut(answer) : "";
  const shared = Boolean(answer && (answer.left.inBoth || answer.right.inBoth));
  return (
    <section className="min-w-0" data-tour="data-overlap">
      <Heading>{t("Do two files share rows?")}</Heading>
      <p className={MUTED}>{t("Counts rows identical in both, to find leakage between splits. It finds exact duplicates only: paraphrases and reformatted text are not found.")}</p>
      <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-3">
        <Choice label={t("One of them")} className="flex-[1_1_180px]" placeholder={t("Choose a file")} value={left} options={options} onChange={setLeft} />
        <Choice label={t("The other")} className="flex-[1_1_180px]" placeholder={t("Choose a file")} value={right} options={options} onChange={setRight} />
        <Field label={t("Only these columns, if any")} className="flex-[1_1_220px]">
          <Input value={columns} placeholder="prompt, answer" onChange={(event) => setColumns(event.target.value)} />
        </Field>
        <Button variant="outline" disabled={busy || !left || !right} onClick={() => void run()}>
          {busy ? t("Comparing…") : t("Compare")}
        </Button>
      </div>
      <div className="mt-3 empty:hidden">
        {busy ? <Loading>{t("Reading both files through, which takes as long as their size says.")}</Loading> : null}
        {problem ? <Problem message={problem} file={props.files.find((file) => usesHelper(file.format) && (file.path === left || file.path === right))} go={props.go} /> : null}
        {answer ? (
          <>
            <Notice tone={shared ? "wait" : "neutral"} className="max-w-[46rem]">{overlapText(answer)}</Notice>
            {leftOut ? <p className={classes(MUTED, "mt-2")}>{leftOut}</p> : null}
            <p className={classes(MUTED, "mt-2")}>{t("{left} against {right}.", { left: sideName(answer.left), right: sideName(answer.right) })} {answer.note}</p>
          </>
        ) : null}
      </div>
    </section>
  );
}
