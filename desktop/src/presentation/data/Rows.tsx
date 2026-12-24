import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { cellOf, cellText, rowColumns, type DataPage, type DataRowItem } from "../../domain/data.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { ChevronMark } from "../ui/Icons.js";
import { messageOf } from "../ui/Parts.js";

const MUTED = "text-xs text-muted-foreground";
/** What a row is opened with. Its row is marked while it is open, so the words are ink and do not wear what a chosen value in a table does. */
export const OPENER = "aria-pressed:m-0! aria-pressed:bg-transparent! aria-pressed:p-0! aria-pressed:text-foreground!";

/** A table like the list of runs: its rows reach a little past their words, so that these keep the page's edge. */
export function Sheet(props: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className="-mx-2.5 overflow-x-auto">
      <table className={classes("study-table text-left!", props.className)} aria-label={props.label}>
        {props.children}
      </table>
    </div>
  );
}

/** Something slow under way, said where the answer will be. */
export function Loading(props: { children: ReactNode }) {
  return <p role="status" className={MUTED}>{props.children}</p>;
}

/** A file's rows, a page at a time. Whatever is in them is shown as plain text. */
export function Rows(props: {
  path: string;
  /** What the file is read by: another value reads it again. */
  version: string;
  read: (cursor: number) => Promise<DataPage>;
  /** Said while the first rows are read. */
  reading: string;
  /** What stands above the rows, such as the choice of a split. */
  above?: (page: DataPage) => ReactNode;
  problem: (message: string) => ReactNode;
}) {
  const [page, setPage] = useState<DataPage | null>(null);
  const [items, setItems] = useState<DataRowItem[]>([]);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const { version } = props;
  // The page's owner makes it anew each time it draws; what it reads changes with the version alone.
  const read = useRef(props.read);
  read.current = props.read;

  // A slow first page for a file no longer chosen is dropped.
  useEffect(() => {
    let wanted = true;
    read.current(0)
      .then((first) => {
        if (!wanted) return;
        setPage(first);
        setItems(first.items);
      })
      .catch((error: unknown) => { if (wanted) setProblem(messageOf(error)); })
      .finally(() => { if (wanted) setBusy(false); });
    return () => { wanted = false; };
  }, [version]);

  async function more() {
    if (page?.next === null || page?.next === undefined) return;
    setBusy(true);
    try {
      const next = await read.current(page.next);
      setPage(next);
      setItems((held) => [...held, ...next.items]);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  if (problem) return props.problem(problem);
  if (!page) return <Loading>{props.reading}</Loading>;
  const columns = rowColumns({ columns: page.columns, items });
  return (
    <>
      {props.above?.(page)}
      {items.length ? (
        <Sheet label={t("Rows of {path}", { path: props.path })} className="[&_td]:align-baseline">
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
