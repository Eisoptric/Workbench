import type { ReactNode } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { lockedPathOf, type ResearchEvent } from "../../domain/research.js";
import { Heading, Table } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf, Page } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";

const service = desktop.research;
const MUTED = "text-xs text-muted-foreground";

/** A changed file: how big it was and when it was last written, then what was found. Null for one that is not there. */
interface Difference {
  path: string;
  before: string | null;
  after: string | null;
}

/** A file's size and time as the record keeps them ("2561 B @ nanoseconds"), in words, neither broken in the middle; as they stand when
 * they are not that. */
function SizeAndTime({ kept }: { kept: string | null }) {
  if (kept === null) return t("Missing");
  const [, bytes, nanoseconds] = /^(\d+) B @ (\d+)$/.exec(kept) ?? [];
  if (!nanoseconds) return kept;
  return (
    <>
      <span className="whitespace-nowrap">{Number(bytes).toLocaleString("en-US")} B ·</span> <span className="whitespace-nowrap">{whenFull(Number(nanoseconds) / 1_000_000)}</span>
    </>
  );
}

/** The files that changed with nobody known to have changed them, each as it was and as it was found. */
function Differences(props: { items: Difference[] }) {
  return (
    <details className="mt-1.5">
      <summary className="text-xs">{t("Before and after · bytes and modification time")}</summary>
      <div className="mt-1.5 text-xs [&_td]:py-1.5! [&_td]:text-xs">
        <Table label={t("Before and after · bytes and modification time")}>
          <thead>
            <tr>
              <th scope="col">{t("File")}</th>
              <th scope="col">{t("Before")}</th>
              <th scope="col">{t("After")}</th>
            </tr>
          </thead>
          <tbody>
            {props.items.map((item) => (
              <tr key={item.path}>
                <td className="font-mono">{item.path}</td>
                <td title={item.before ?? undefined}><SizeAndTime kept={item.before} /></td>
                <td title={item.after ?? undefined}><SizeAndTime kept={item.after} /></td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </details>
  );
}

/** What agents were refused and what changed, and plainly what each backend can and cannot enforce. */
export function Protection(props: ScreenProps) {
  const projectId = props.project.id;
  const { value, refresh } = useRecords(async () => ({ events: (await service.events(projectId)).items, policy: await service.policy(projectId) }), props.notify);
  const events = [...(value?.events ?? [])].reverse();
  const released = value?.policy.released ?? [];

  async function release(path: string) {
    if (!value) return;
    try {
      await service.releaseLock(projectId, value.policy, path);
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  return (
    <Page title={t("Protection")} lead={t("Modes and locks keep an agent to how you want to work. They are not a security boundary: a shell or another program can still write a file, and that is only noticed afterwards.")}>
      {released.length ? (
        <Notice tone="wait" className="mt-6 max-w-[46rem]">
          {t("Released until the next version is frozen: {paths}. Freezing a version, as a run does, locks what it uses again.", { paths: released.join(", ") })}
        </Notice>
      ) : null}

      <Heading data-tour="protection-events">{t("What has happened")}</Heading>
      {value && events.length === 0 ? <p className={MUTED}>{t("Nothing yet.")}</p> : null}
      {events.length ? (
        <div className="border-t border-border">
          {events.map((event, index) => {
            const locked = lockedPathOf(event);
            const releasable = locked && !released.includes(locked) ? locked : null;
            return (
              <EventRow key={`${event.at}-${index}`} at={event.at} mark={markOf(event, Boolean(releasable))}>
                {event.kind === "refused" ? <p>{t("Refused: {reason}", { reason: event.reason })}</p> : null}
                {releasable ? (
                  <Button variant="outline" size="small" className="mt-2" aria-label={t("Let it change {path} for the next version", { path: releasable })} title={t("The current version keeps its results. The next run freezes a new version with the changed file.")} onClick={() => void release(releasable)}>
                    {t("Let it change for the next version")}
                  </Button>
                ) : null}
                {event.kind === "integrity_changed" ? <p>{t("Changed, by someone or something: {paths} (noticed after {tool})", { paths: event.paths.join(", "), tool: event.afterTool })}</p> : null}
                {event.kind === "integrity_changed" && event.differences?.length ? <Differences items={event.differences as Difference[]} /> : null}
                {event.kind === "assisted" && !event.recordRevision ? <p>{t("You accepted a change to {path}", { path: event.path })}</p> : null}
                {event.kind === "assisted" && event.recordRevision ? (
                  <>
                    <p>{t("The assistant wrote {path}, now revision {revision}", { path: event.path, revision: event.recordRevision })}</p>
                    <p className={classes(MUTED, "font-mono")}>{event.tool} · {event.changeSha256}</p>
                  </>
                ) : null}
              </EventRow>
            );
          })}
        </div>
      ) : null}

      <Heading>{t("What each backend can enforce")}</Heading>
      <Table label={t("What each backend can enforce")}>
        <thead>
          <tr>
            <th scope="col" className="w-1/4">{t("Backend")}</th>
            <th scope="col" className="w-5/12">{t("File tools")}</th>
            <th scope="col">{t("Anything else")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>{t("API and local models")}</td>
            <td>{t("Refused before writing")}</td>
            <td>{t("Compared afterwards")}</td>
          </tr>
          <tr>
            <td>Claude Code</td>
            <td>{t("Refused for the tools it asks about")}</td>
            <td>{t("Compared afterwards")}</td>
          </tr>
          <tr>
            <td>Codex</td>
            <td>{t("Cannot be refused per file")}</td>
            <td>{t("Compared after its turn")}</td>
          </tr>
          <tr>
            <td>{t("MCP tools")}</td>
            <td>{t("The app cannot tell what they write")}</td>
            <td>{t("Compared afterwards")}</td>
          </tr>
        </tbody>
      </Table>
    </Page>
  );
}

/** The color of an event's dot: a change nobody accounts for stands out, a refusal waits only while its lock can be lifted. */
function markOf(event: ResearchEvent, releasable: boolean): string {
  if (event.kind === "integrity_changed") return "bg-destructive";
  if (event.kind === "refused") return releasable ? "bg-wait" : "bg-(--subtle)";
  return event.recordRevision ? "bg-violet" : "bg-good";
}

/** One thing that happened: a dot, what it was, and when. */
function EventRow(props: { at: string; mark: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 border-b border-border py-(--cell-y) text-sm">
      <span className={classes("size-1.5 flex-none -translate-y-px rounded-full", props.mark)} aria-hidden="true" />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{props.children}</div>
      <time className={classes(MUTED, "flex-none pl-4")} dateTime={props.at} title={whenFull(props.at)}>
        {when(props.at)}
      </time>
    </div>
  );
}
