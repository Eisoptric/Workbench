import { useEffect, useState } from "react";
import { desktop } from "../application/desktop";
import { t } from "../domain/i18n";
import { askToConfirm } from "../infrastructure/confirm.js";
import type { FileChange, Run, RunChanges } from "../domain/model";
import { activateOnKey } from "./keyboard";
import { Badge } from "./ui/base/Badge.js";
import { Button } from "./ui/base/Button.js";
import { classes } from "./ui/base/classes.js";
import { Input } from "./ui/base/Input.js";
import { Notice } from "./ui/base/Notice.js";
import { ChevronMark } from "./ui/Icons.js";

/** Sent after any revert or restore, so every card (chat and Changes tab) reloads its files. */
const CHANGED_EVENT = "workbench:run-changes";

/** True when the run left a reviewable change in its project folder. */
export function hasFileChanges(run: Run): boolean {
  return Boolean(run.checkpoint?.files.some((file) => file.before !== file.after));
}

function busy(run: Run): boolean {
  return run.status === "running" || run.status === "queued" || run.status === "waiting_approval";
}

/**
 * Cursor-style review under a finished run: "N files changed" with +/- counts, a diff per file, and
 * Revert file / Revert all / Keep, plus "Restore to before this turn" for the whole chat from here on.
 */
export function RunChangesCard(props: { run: Run; defaultOpen?: boolean; onComment?: (text: string) => void }) {
  const { run } = props;
  /** Comments on diff lines, keyed "path:lineIndex", until they are sent to the agent as one message. */
  const [comments, setComments] = useState<Record<string, string>>({});
  const commentCount = Object.values(comments).filter((text) => text.trim()).length;

  function sendComments() {
    if (!changes || !props.onComment) return;
    const lines: string[] = [];
    for (const [key, text] of Object.entries(comments)) {
      if (!text.trim()) continue;
      const at = key.lastIndexOf(":");
      const file = key.slice(0, at);
      const index = Number(key.slice(at + 1));
      const diffLine = changes.files.find((item) => item.path === file)?.diff.split("\n")[index] ?? "";
      lines.push(`- \`${file}\` at \`${diffLine.trim().slice(0, 120)}\`: ${text.trim()}`);
    }
    props.onComment(`About your changes:\n${lines.join("\n")}\n\nPlease address these.`);
    setComments({});
  }
  const [changes, setChanges] = useState<RunChanges | null>(null);
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [error, setError] = useState("");
  const signature = JSON.stringify(run.checkpoint?.files ?? []);
  const show = hasFileChanges(run) && !busy(run);

  useEffect(() => {
    if (!show) return;
    let live = true;
    const load = () =>
      desktop.runs
        .changes(run.id)
        .then((next) => live && setChanges(next))
        .catch((reason: unknown) => live && setError(reason instanceof Error ? reason.message : t("Could not load the changes")));
    void load();
    window.addEventListener(CHANGED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(CHANGED_EVENT, load);
    };
  }, [run.id, show, signature]);

  if (!show || !changes || !changes.files.length) return null;
  const files = changes.files;
  const pending = files.filter((file) => file.review === "pending");
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const allReverted = files.every((file) => file.review === "reverted");

  async function act(work: () => Promise<unknown>) {
    setWorking(true);
    setError("");
    try {
      const result = await work();
      if (result && typeof result === "object" && "files" in result && "runId" in result) setChanges(result as RunChanges);
      window.dispatchEvent(new Event(CHANGED_EVENT));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("That did not work"));
    } finally {
      setWorking(false);
      setConfirmRestore(false);
    }
  }

  /** Takes back the turn's changes, or one file's. What was written in a file after the turn goes with them, so that is asked about. */
  async function revert(path?: string) {
    const now = await desktop.runs.changes(run.id).catch(() => changes);
    const later = (now?.files ?? []).filter((file) => file.modifiedSince && file.review !== "reverted" && (!path || file.path === path));
    const question = t("These files were changed again after this turn: {paths}. Reverting puts back how they were before it, and what was written since is lost.", { paths: later.map((file) => file.path).join(", ") });
    if (later.length && !(await askToConfirm(question))) return;
    await act(() => desktop.runs.revertChanges(run.id, path));
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-lg bg-card text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 p-1.5">
        <Button variant="ghost" size="small" className={ROW_BUTTON} onClick={() => setOpen(!open)} aria-expanded={open}>
          <Chevron down={open} />
          <span className="truncate">{files.length === 1 ? t("1 file changed") : t("{count} files changed", { count: files.length })}</span>
          <Counts additions={additions} deletions={deletions} />
          {allReverted ? <Badge size="small">{t("Reverted")}</Badge> : !pending.length ? <Badge size="small">{t("Kept")}</Badge> : null}
        </Button>
        {pending.length ? (
          <div className="ml-auto flex shrink-0 gap-1">
            <Button variant="ghost" size="small" className="text-muted-foreground" disabled={working} onClick={() => void revert()}>
              {t("Revert all")}
            </Button>
            <Button variant="outline" size="small" disabled={working} onClick={() => void act(() => desktop.runs.keepChanges(run.id))}>
              {t("Keep")}
            </Button>
          </div>
        ) : null}
      </div>

      {open ? (
        <div className="divide-y divide-border border-t border-border">
          {files.map((file) => (
            <FileRow
              key={file.path}
              file={file}
              open={expanded === file.path}
              working={working}
              onToggle={() => setExpanded(expanded === file.path ? null : file.path)}
              onRevert={() => void revert(file.path)}
              comments={props.onComment ? Object.fromEntries(Object.entries(comments).filter(([key]) => key.startsWith(`${file.path}:`)).map(([key, text]) => [key.slice(file.path.length + 1), text])) : undefined}
              onCommentChange={props.onComment ? (lineIndex, text) => setComments((current) => ({ ...current, [`${file.path}:${lineIndex}`]: text })) : undefined}
            />
          ))}
          {confirmRestore ? (
            <div className="flex flex-wrap items-center gap-1 px-3 py-2.5 text-muted-foreground">
              <span className="mb-1 basis-full">{t("Put every file this chat changed back to how it was before this turn? Later turns are reverted too; messages stay.")}</span>
              <Button variant="danger" size="small" disabled={working} onClick={() => void act(() => desktop.runs.restoreTo(run.id))}>
                {t("Restore")}
              </Button>
              <Button variant="ghost" size="small" disabled={working} onClick={() => setConfirmRestore(false)}>
                {t("Cancel")}
              </Button>
            </div>
          ) : (
            <div className="px-1.5 py-1">
              <Button variant="ghost" size="small" className="h-6 px-1.5 font-normal text-muted-foreground" disabled={working} onClick={() => setConfirmRestore(true)}>
                {t("Restore to before this turn")}
              </Button>
            </div>
          )}
        </div>
      ) : null}
      {error ? <Notice tone="bad" className="rounded-none">{error}</Notice> : null}
      {commentCount && props.onComment ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-1.5 pr-1.5 pl-3">
          <span className="text-muted-foreground">{commentCount === 1 ? t("1 comment on the diff") : t("{count} comments on the diff", { count: commentCount })}</span>
          <Button variant="outline" size="small" onClick={sendComments}>{t("Send to agent")}</Button>
        </div>
      ) : null}
    </div>
  );
}

/** The words of the card and of each file in it, which open what is under them. */
const ROW_BUTTON = "min-w-0 shrink justify-start gap-1.5 px-1.5 [&>*:not(.truncate)]:shrink-0";

/** The letter in front of a file: how it changed. Only one that came or went is colored. */
const STATUS_COLORS: Record<FileChange["status"], string> = { added: "text-good", deleted: "text-destructive", modified: "text-muted-foreground" };

/** A file's path that gives up its folders before its name when there is no room for all of it: "data/te…/prompts.jsonl".
 * What it stands in has the whole path as its title. */
export function FilePath(props: { path: string; className?: string }) {
  const name = Math.max(props.path.lastIndexOf("/"), props.path.lastIndexOf("\\"), 0);
  return (
    <span className={classes("inline-flex max-w-full min-w-0 font-mono whitespace-nowrap", props.className)}>
      {name ? <span className="min-w-4 shrink-[1000000] truncate text-muted-foreground">{props.path.slice(0, name)}</span> : null}
      <span className="min-w-0 truncate">{name ? <span className="text-muted-foreground">{props.path[name]}</span> : null}{props.path.slice(name && name + 1)}</span>
    </span>
  );
}

/** One changed file: its name and counts, a Revert button, and its diff when opened. */
function FileRow(props: { file: FileChange; open: boolean; working: boolean; onToggle: () => void; onRevert: () => void; comments?: Record<string, string>; onCommentChange?: (lineIndex: number, text: string) => void }) {
  const { file } = props;
  const reverted = file.review === "reverted";
  return (
    <div>
      <div className="flex items-center justify-between gap-2 px-1.5 py-0.5">
        <Button variant="ghost" size="small" className={classes(ROW_BUTTON, "font-normal")} title={file.path} onClick={props.onToggle} aria-expanded={props.open}>
          <Chevron down={props.open} />
          <span className={classes("w-3 text-center font-mono", STATUS_COLORS[file.status])}>{file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M"}</span>
          <FilePath path={file.path} className={classes("truncate", reverted && "text-muted-foreground")} />
          {file.binary ? <Badge size="small">{t("binary")}</Badge> : <Counts additions={file.additions} deletions={file.deletions} />}
        </Button>
        {reverted ? (
          <Badge size="small" className="mr-1.5">{t("Reverted")}</Badge>
        ) : (
          <Button variant="ghost" size="small" className="h-6 px-2 text-muted-foreground" disabled={props.working} onClick={props.onRevert}>
            {t("Revert")}
          </Button>
        )}
      </div>
      {/* Under the name and level with it: beside it, the name would pay for the room. */}
      {file.modifiedSince ? (
        <p className="pb-1.5 pl-[51px] text-2xs text-wait" title={t("The file was changed again after this turn; reverting puts back the version from before this turn.")}>
          {t("changed since")}
        </p>
      ) : null}
      {props.open ? <DiffBlock diff={file.diff} truncated={file.truncated} comments={props.comments} onCommentChange={props.onCommentChange} /> : null}
    </div>
  );
}

/** How a line of a diff stands: tinted when it came or went, plain when it is there to show where that was. */
function lineLook(line: string): { row: string; sign: string } {
  if (/^(\+\+\+|---|@@|\\)/.test(line)) return { row: "text-muted-foreground", sign: "" };
  if (line.startsWith("+")) return { row: "bg-(--ok-bg) text-foreground", sign: "text-good" };
  if (line.startsWith("-")) return { row: "bg-(--off-bg) text-foreground", sign: "text-destructive" };
  return { row: "text-muted-foreground", sign: "" };
}

/** A diff's lines: additions and deletions tinted, and, when `onCommentChange` is given, a comment under any line. */
export function DiffBlock(props: { diff: string; truncated?: boolean; comments?: Record<string, string>; onCommentChange?: (lineIndex: number, text: string) => void }) {
  const lines = props.diff.replace(/\n$/, "").split("\n");
  const [commenting, setCommenting] = useState<number | null>(null);
  const commentable = Boolean(props.onCommentChange);
  // One column as wide as the longest line, so that a tint does not stop where the pane does.
  return (
    <pre className="m-0 grid max-h-[420px] grid-cols-[minmax(100%,max-content)] overflow-auto border-t border-border py-2 font-mono text-2xs leading-[1.6]">
      {lines.map((line, index) => {
        const comment = props.comments?.[String(index)];
        const open = commenting === index || Boolean(comment);
        const { row, sign } = lineLook(line);
        return (
          <div key={index}>
            <div
              className={classes("px-3 whitespace-pre", row, commentable && "cursor-pointer hover:shadow-[inset_2px_0_0_var(--subtle)] focus-visible:-outline-offset-2", comment && "shadow-[inset_2px_0_0_var(--wait)] hover:shadow-[inset_2px_0_0_var(--wait)]")}
              title={commentable && !open ? t("Click to comment on this line") : undefined}
              role={commentable ? "button" : undefined}
              tabIndex={commentable ? 0 : undefined}
              aria-expanded={commentable ? open : undefined}
              onKeyDown={commentable ? activateOnKey : undefined}
              onClick={commentable ? () => setCommenting((current) => (current === index ? null : index)) : undefined}
            >
              {sign ? <><span className={sign}>{line[0]}</span>{line.slice(1)}</> : line || " "}
            </div>
            {open && commentable ? (
              <div className="sticky left-0 w-fit max-w-full py-1.5 pr-3 pl-5 whitespace-normal">
                <Input
                  className="h-7 w-[min(18rem,calc(100cqw-4rem))] font-sans text-xs"
                  autoFocus={commenting === index}
                  aria-label={t("Comment for the agent")}
                  placeholder={t("Comment for the agent…")}
                  value={comment ?? ""}
                  onChange={(event) => props.onCommentChange?.(index, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setCommenting(null);
                  }}
                />
              </div>
            ) : null}
          </div>
        );
      })}
      {props.truncated ? <div className="sticky left-0 px-3 pt-1 font-sans whitespace-normal text-muted-foreground">{t("… diff cut short; reverting still restores the whole file")}</div> : null}
    </pre>
  );
}

/** How many lines a change added and removed. */
function Counts(props: { additions: number; deletions: number }) {
  return (
    <span className="inline-flex shrink-0 gap-1 font-medium tabular-nums">
      {props.additions ? <span className="text-good">+{props.additions}</span> : null}
      {props.deletions ? <span className="text-destructive">−{props.deletions}</span> : null}
    </span>
  );
}

/** An arrow that turns down when what it opens is open. */
function Chevron(props: { down: boolean }) {
  return <ChevronMark className={classes("size-3.5 text-(--subtle) transition-transform", props.down && "rotate-90")} />;
}
