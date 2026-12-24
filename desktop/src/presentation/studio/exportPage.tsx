import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { desktop } from "../../application/desktop.js";
import { whenFull } from "../../application/when.js";
import { analysisStatus } from "../../domain/audit.js";
import { chartOf } from "../../domain/figure.js";
import { t } from "../../domain/i18n.js";
import { estimatesSvg, pageScores, reportPage, withoutTitle, type PagePicture, type PageRun } from "../../domain/report-page.js";
import { outputView, runStatusLabel, scoreText, type ExperimentRun } from "../../domain/research.js";
import type { Entry } from "../../domain/studio.js";
import { FormattedOutput, MathAsMarkup } from "../FormattedOutput.js";
import { versionTitle, type StudioProps } from "./shared.js";

const service = desktop.research;
/** How many runs, scores of one and pictures a page tells of, and how large one picture and all of them may be. */
const RUNS = 40;
const SCORES = 6;
const PICTURES = 16;
const PICTURE_BYTES = 3 * 1024 * 1024;
const ALL_BYTES = 16 * 1024 * 1024;

/** A report's text as plain markup, without the classes and buttons it has in the app. */
function markupOf(text: string): string {
  const holder = document.createElement("div");
  const root = createRoot(holder);
  flushSync(() => root.render(<MathAsMarkup value={true}><FormattedOutput text={text} /></MathAsMarkup>));
  // Over a piece of code stand its language and a button to copy it.
  for (const code of holder.querySelectorAll("pre")) code.previousElementSibling?.remove();
  for (const button of holder.querySelectorAll("button")) button.remove();
  for (const element of holder.querySelectorAll("*")) for (const name of ["class", "style"]) element.removeAttribute(name);
  const markup = holder.innerHTML;
  root.unmount();
  return markup;
}

/** The pictures the cited runs wrote, as they are, up to the page's limits, and how many files of figures were left out. */
async function picturesOf(project: string, runs: ExperimentRun[], records: StudioProps["records"]): Promise<{ pictures: PagePicture[]; left: number }> {
  const pictures: PagePicture[] = [];
  let left = 0;
  let room = ALL_BYTES;
  for (const run of runs) {
    const files = await service.runFiles(project, run.id).then((found) => found.files, () => []);
    for (const file of files) {
      const view = outputView(file.path);
      if ((view !== "picture" && view !== "paper") || file.link) continue;
      if (view === "paper" || file.here === false || pictures.length >= PICTURES || (file.size ?? 0) > Math.min(PICTURE_BYTES, room)) {
        left += 1;
        continue;
      }
      // A drawing in SVG may hold a script or an address. As an image it runs nothing and loads nothing.
      const { mime, data, size } = await service.runFile(project, run.id, file.path);
      room -= size;
      pictures.push({ image: `data:${mime};base64,${data}`, caption: `${file.path} · ${versionTitle(records, run.versionId)} · ${run.id}` });
    }
  }
  return { pictures, left };
}

/** What a page says of one run it rests on. */
async function rowOf(project: string, run: ExperimentRun, records: StudioProps["records"]): Promise<PageRun> {
  const [summary, evidence] = await Promise.all([service.summary(project, run.id).catch(() => null), service.evidence(project, run.id).catch(() => null)]);
  const models = summary?.models ?? [];
  const { shown, more } = pageScores(models, SCORES);
  const scores = shown.map(({ model, name, mean }) => `${name}${models.length > 1 && model.modelId ? ` (${model.modelId})` : ""}: ${scoreText(mean)}`);
  const inputs = evidence?.verdicts?.inputs;
  const checks = [
    run.imported ? { text: t("Imported from a file; the app did not run it"), ok: false } : run.archived ? { text: t("From an imported archive"), ok: false } : null,
    run.sealIntact === false
      ? { text: t("Samples changed after sealing"), ok: false }
      : !run.samplesSha256
        ? null
        : run.sealIntact !== true
          ? { text: t("Samples are missing"), ok: false }
          : run.imported
            ? { text: t("Samples as imported"), ok: true }
            : { text: t("Samples as sealed"), ok: true },
    inputs === "verified" ? { text: t("All inputs verified"), ok: true } : inputs === "partial" ? { text: t("Inputs partly controlled"), ok: false } : inputs === "changed" ? { text: t("Inputs changed"), ok: false } : null,
    run.analysisCheck || records.versions.find((version) => version.id === run.versionId)?.evaluation?.analysis ? { text: analysisStatus(run, records.findings), ok: run.analysisCheck?.state === "matched" } : null,
  ];
  return {
    id: run.id,
    name: versionTitle(records, run.versionId),
    status: runStatusLabel(run.status),
    samples: run.samples ? run.samples.toLocaleString("en-US") : "—",
    scores: more ? [...scores, t("and {count} more", { count: more })] : scores,
    checks: checks.filter((check) => check !== null),
  };
}

/** A report with its figures and the runs behind it, as one page that opens without the app. */
export async function pageOf(project: string, report: Entry, body: string, records: StudioProps["records"], cited: ExperimentRun[]): Promise<string> {
  // As they are now, and not as they were when the screen was opened: whoever gets the page cannot look again.
  const runs = await Promise.all(cited.slice(0, RUNS).map((run) => service.run(project, run.id)));
  const ids = new Set(cited.map((run) => run.id));
  // The newest version of each figure that was saved of a cited run.
  const saved = new Map(records.entries.filter((entry) => entry.kind === "figure").flatMap((entry) => {
    const chart = chartOf(entry.content);
    return chart && ids.has(chart.runId) ? [[`${chart.runId} ${entry.title}`, chart] as const] : [];
  }));
  const drawings = [...saved.values()].flatMap((chart) => {
    const svg = estimatesSvg(chart);
    return svg ? [{ svg, caption: [chart.caption, versionTitle(records, chart.versionId), chart.runId].filter(Boolean).join(" · ") }] : [];
  });
  const written = await picturesOf(project, runs, records);
  const left = [
    cited.length > runs.length ? t("Runs that the report cites and this table leaves out: {count}.", { count: cited.length - runs.length }) : "",
    written.left ? t("Figures that these runs wrote and this page leaves out: {count}. They are PDF files, are too large, or are not on the computer the page was made on.", { count: written.left }) : "",
  ];
  return reportPage({
    title: report.title,
    date: whenFull(report.createdAt),
    body: markupOf(withoutTitle(body, report.title)),
    pictures: [...drawings, ...written.pictures],
    runs: await Promise.all(runs.map((run) => rowOf(project, run, records))),
    words: {
      language: document.documentElement.lang || "en",
      kind: t("Report"),
      figures: t("Figures"),
      runs: t("The runs behind it"),
      runsNote: [
        runs.some((run) => !run.imported && !run.archived) ? t("Each run that the app made comes from a frozen version of its code, data and settings. Its samples were sealed when it ended, and were checked against that seal when this page was made.") : "",
        runs.some((run) => run.archived && !run.imported) ? t("Runs from an imported archive were made elsewhere. The seal shows that their samples are those the archive came with.") : "",
        runs.some((run) => run.imported) ? t("Imported results come from a file. How they were measured is not on record.") : "",
        ...left,
      ].filter(Boolean).join(" "),
      columns: { run: t("Run"), status: t("Execution"), samples: t("Samples"), scores: t("Mean scores"), checks: t("Checks") },
      footer: t("Made with Eisoptric Workbench on {date}. This page loads nothing from the network.", { date: whenFull(new Date().toISOString()) }),
    },
  });
}
